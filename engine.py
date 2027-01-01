"""engine.py — 多服务商协议适配 + 调度引擎

职责：
1. 三家协议的服务商（OpenAI 兼容 / Anthropic 原生 / Gemini 原生）统一转成 OpenAI 格式返回
2. 调度：冷却 / RPM / TPM / RPD / 并发 五道闸 + 综合评分 + 失败自动切换 + 排队等待
3. 用量与日志统计（每模型 RPM/TPM/RPD、延迟 EWMA、切换原因）

只依赖标准库。为兼容本机代理环境，所有上游请求显式绕过系统代理（ProxyHandler({})）。
"""
from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
import uuid

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

# 自动调度别名 -> 类别（1 免费/日常，2 付费主力，3 备用小模型）
ALIAS_CAT = {"auto": 1, "autof": 2, "autom": 3}
CATEGORY_INFO = {
    1: {"alias": "auto", "name": "免费 / 日常模型"},
    2: {"alias": "autof", "name": "付费主力模型"},
    3: {"alias": "autom", "name": "备用小模型"},
}
# 每个类别可独立覆盖的调度参数
CAT_KEYS = ("sched_mode", "w_rpm", "w_tpm", "w_inflight", "w_latency", "w_recent",
            "rpm_margin_pct", "max_queue_wait")


# ----------------------------------------------------------------------------- utils
def _now() -> float:
    return time.time()


def _json_or_none(raw: bytes):
    try:
        return json.loads(raw.decode("utf-8", errors="replace"))
    except Exception:
        return None


def _content_text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for p in content:
            if isinstance(p, dict):
                parts.append(str(p.get("text", "")))
            elif isinstance(p, str):
                parts.append(p)
        return "".join(parts)
    return ""


def estimate_tokens(payload: dict) -> int:
    """粗估：字符数 / 4 + 固定开销。只用于事前占位，成功后用上游 usage 回填。"""
    chars = 0
    for m in payload.get("messages") or []:
        if isinstance(m, dict):
            chars += len(_content_text(m.get("content")))
    chars += len(str(payload.get("system") or ""))
    return max(16, int(chars / 4) + 32)


def _mask_key(k: str) -> str:
    if not k:
        return ""
    if len(k) <= 8:
        return "***"
    return k[:4] + "***" + k[-3:]


# ----------------------------------------------------------------------------- engine
class RouterEngine:
    def __init__(self, store):
        self.store = store
        self.lock = threading.RLock()
        self.cfg = store.load_config()
        self.state: dict[str, dict] = {}
        self.day = None
        self.logs: list[dict] = []
        self._load_usage()
        self._ensure_day()

    # ---------------------------------------------------------------- config
    def reload(self) -> dict:
        with self.lock:
            self.cfg = self.store.load_config()
            self._ensure_day()
            return self.cfg

    def save_config(self, cfg: dict) -> dict:
        """全量保存配置（前端整份提交）。只做最小校验。"""
        if not isinstance(cfg, dict) or "settings" not in cfg:
            raise ValueError("invalid config")
        with self.lock:
            cfg = self.store._normalize_config(cfg)
            ids = set()
            for m in cfg["models"]:
                mid = str(m.get("id") or "").strip()
                if not mid:
                    raise ValueError("模型 id 不能为空")
                if mid in ids:
                    raise ValueError(f"模型 id 重复: {mid}")
                ids.add(mid)
            self.store.save_config(cfg)
            self.cfg = cfg
            return cfg

    # ---------------------------------------------------------------- usage / state
    def _load_usage(self):
        u = self.store.load_usage() or {}
        self._usage = {
            "day": u.get("day"),
            "models": u.get("models") or {},
            "totals": u.get("totals") or {},
            "daily": u.get("daily") or {},
        }
        self.day = self._usage.get("day")

    def _persist_usage(self):
        self.store.save_usage(self._usage)

    def _blank_count(self) -> dict:
        return {"requests": 0, "ok": 0, "fail": 0, "failovers": 0,
                "prompt_tokens": 0, "completion_tokens": 0}

    def _record_request(self, ok: bool, pt: int = 0, ct: int = 0, failovers: int = 0):
        """按次累计总量与当日量。"""
        with self.lock:
            self._ensure_day()
            for bucket in (self._usage["totals"], self._usage["daily"]):
                bucket["requests"] = bucket.get("requests", 0) + 1
                if ok:
                    bucket["ok"] = bucket.get("ok", 0) + 1
                    bucket["failovers"] = bucket.get("failovers", 0) + failovers
                    bucket["prompt_tokens"] = bucket.get("prompt_tokens", 0) + int(pt or 0)
                    bucket["completion_tokens"] = bucket.get("completion_tokens", 0) + int(ct or 0)
                else:
                    bucket["fail"] = bucket.get("fail", 0) + 1
            self._persist_usage()

    def _day_key(self, now=None) -> int:
        off = float(self.cfg["settings"].get("day_offset_hours", -8.0))
        return int((now if now is not None else _now()) + off * 3600) // 86400

    def _ensure_day(self):
        d = self._day_key()
        if self.day != d:
            self.day = d
            self._usage["day"] = d
            for st in self._usage["models"].values():
                st["rpd_used"] = 0
            self._usage["daily"] = {}
            self._persist_usage()

    def _settings_for(self, cat: int | None) -> dict:
        """合并全局设置与类别覆盖；cat=None 时返回全局设置。"""
        s = dict(self.cfg["settings"])
        if cat:
            ov = (s.get("cat_overrides") or {}).get(str(cat)) or {}
            for k in CAT_KEYS:
                if k in ov and ov[k] is not None:
                    s[k] = ov[k]
        return s

    def _st(self, mid: str) -> dict:
        st = self.state.get(mid)
        if st is None:
            st = {
                "rpm": [],  # [(ts, token)]
                "tpm": [],  # [(ts, tokens, token)]
                "inflight": 0,
                "cooldown_until": 0.0,
                "latency": 0.0,
                "last_used": 0.0,
                "cooldown_reason": "",
            }
            self.state[mid] = st
        return st

    def _u(self, mid: str) -> dict:
        u = self._usage["models"].get(mid)
        if u is None:
            u = {"rpd_used": 0, "calls": 0, "ok": 0, "fail": 0, "tokens": 0}
            self._usage["models"][mid] = u
        return u

    def _prune(self, st: dict, now: float):
        cut = now - 60.0
        if st["rpm"] and st["rpm"][0][0] < cut:
            st["rpm"] = [x for x in st["rpm"] if x[0] >= cut]
        if st["tpm"] and st["tpm"][0][0] < cut:
            st["tpm"] = [x for x in st["tpm"] if x[0] >= cut]

    @staticmethod
    def _rpm_effective(rpm: int, pct: float) -> int:
        if rpm <= 0:
            return 0
        margin = max(1, int(round(rpm * pct / 100.0)))
        return max(1, rpm - margin)

    # ---------------------------------------------------------------- gates & score
    def _blocked(self, spec: dict, st: dict, est: int, now: float, s: dict | None = None) -> str:
        """返回阻塞原因；空串表示此刻可以接单。"""
        if s is None:
            s = self.cfg["settings"]
        if st["cooldown_until"] > now:
            return "cooldown"
        rpd = int(spec.get("rpd") or 0)
        if rpd > 0 and self._u(spec["id"])["rpd_used"] >= rpd:
            return "rpd"
        rpm = int(spec.get("rpm") or 0)
        if rpm > 0:
            eff = self._rpm_effective(rpm, float(s.get("rpm_margin_pct", 5)))
            if len(st["rpm"]) >= eff:
                return "rpm"
        tpm = int(spec.get("tpm") or 0)
        if tpm > 0:
            used = sum(t for _, t, _ in st["tpm"])
            if used + est > tpm:
                return "tpm"
        if st["inflight"] >= max(1, int(spec.get("max_inflight") or 1)):
            return "inflight"
        return ""

    def _score(self, spec: dict, st: dict, now: float, s: dict | None = None) -> float:
        if s is None:
            s = self.cfg["settings"]
        rpm = int(spec.get("rpm") or 0)
        tpm = int(spec.get("tpm") or 0)
        max_inf = max(1, int(spec.get("max_inflight") or 1))
        ratio_rpm = (len(st["rpm"]) / rpm) if rpm > 0 else 0.0
        ratio_tpm = (sum(t for _, t, _ in st["tpm"]) / tpm) if tpm > 0 else 0.0
        ratio_inf = st["inflight"] / max_inf
        recent = 1.0 if (now - st["last_used"]) < 0.05 else 0.0
        return (
            float(spec.get("priority") or 0)
            - float(s.get("w_rpm", 2)) * ratio_rpm
            - float(s.get("w_tpm", 2)) * ratio_tpm
            - float(s.get("w_inflight", 20)) * ratio_inf
            - float(s.get("w_latency", 1)) * st["latency"]
            - float(s.get("w_recent", 5)) * recent
        )

    # ---------------------------------------------------------------- picking
    def _eligible(self, cat: int | None = None) -> list[dict]:
        provs = {p.get("id"): p for p in self.cfg.get("providers", []) if p.get("enabled", True)}
        out = []
        for m in self.cfg.get("models", []):
            if not m.get("enabled", True) or m.get("provider_id") not in provs:
                continue
            if cat is not None and int(m.get("category") or 1) != cat:
                continue
            out.append(m)
        return out

    def _pick(self, pool: list[dict], est: int, now: float, prefer: str | None, strict: bool, s: dict | None = None):
        """从 pool 中选一个可接单的模型；返回 (spec, st) 或 None。"""
        if strict:
            pool = [m for m in pool if m["id"] == prefer]
        else:
            prefer_ok = prefer and any(m["id"] == prefer for m in pool)
            if prefer_ok:
                p = next(m for m in pool if m["id"] == prefer)
                st = self._st(p["id"])
                if not self._blocked(p, st, est, now, s):
                    return p, st
        ready = []
        for m in pool:
            st = self._st(m["id"])
            if self._blocked(m, st, est, now, s):
                continue
            ready.append((m, st))
        if not ready:
            return None
        mode = (s or self.cfg["settings"]).get("sched_mode", "score")
        if mode == "priority":
            return max(ready, key=lambda x: (float(x[0].get("priority") or 0), x[0]["id"]))
        return max(ready, key=lambda x: (self._score(x[0], x[1], now, s), x[0]["id"]))

    def _reserve(self, spec: dict, st: dict, est: int, now: float, token: str):
        st["rpm"].append((now, token))
        st["tpm"].append((now, est, token))
        st["inflight"] += 1
        st["last_used"] = now
        self._u(spec["id"])["calls"] += 1

    def _rollback(self, spec: dict, st: dict, token: str):
        st["rpm"] = [x for x in st["rpm"] if x[1] != token]
        st["tpm"] = [x for x in st["tpm"] if x[2] != token]
        st["inflight"] = max(0, st["inflight"] - 1)

    # ---------------------------------------------------------------- provider call
    def _call_model(self, provider: dict, spec: dict, payload: dict) -> dict:
        ptype = str(provider.get("type") or "openai").lower()
        timeout = float(self.cfg["settings"].get("call_timeout") or 60)
        try:
            if ptype == "anthropic":
                return self._call_anthropic(provider, spec, payload, timeout)
            if ptype == "gemini":
                return self._call_gemini(provider, spec, payload, timeout)
            return self._call_openai(provider, spec, payload, timeout)
        except Exception as e:  # 兜底：任何未知异常都当成网络错误处理，避免拖垮线程
            return {"ok": False, "status": 0, "error": f"{type(e).__name__}: {e}", "raw": ""}

    @staticmethod
    def _post(url: str, headers: dict, body: dict, timeout: float):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(url, data=data, headers=headers, method="POST")
        try:
            with OPENER.open(req, timeout=timeout) as resp:
                return resp.status, resp.read()
        except urllib.error.HTTPError as e:
            try:
                return e.code, e.read()
            except Exception:
                return e.code, b""
        except Exception as e:
            return 0, str(e).encode("utf-8", errors="replace")

    @staticmethod
    def _err_text(status: int, raw: bytes) -> str:
        obj = _json_or_none(raw)
        if isinstance(obj, dict):
            err = obj.get("error")
            if isinstance(err, dict):
                return str(err.get("message") or err)[:300]
            if err:
                return str(err)[:300]
            if obj.get("message"):
                return str(obj["message"])[:300]
        return f"HTTP {status}: {raw[:200].decode('utf-8', errors='replace')}"

    # ---- OpenAI 兼容 -------------------------------------------------------
    def _call_openai(self, provider: dict, spec: dict, payload: dict, timeout: float) -> dict:
        base = str(provider.get("base_url") or "").rstrip("/")
        url = base + "/chat/completions"
        key = str(provider.get("api_key") or "")
        headers = {"Content-Type": "application/json", **(provider.get("headers") or {})}
        if key:
            headers["Authorization"] = "Bearer " + key
        body = {k: v for k, v in payload.items() if k not in ("strict_model",)}
        body["model"] = spec.get("remote_name") or spec["id"]
        body.pop("stream", None)
        status, raw = self._post(url, headers, body, timeout)
        if status != 200:
            return {"ok": False, "status": status, "error": self._err_text(status, raw), "raw": raw[:500].decode("utf-8", "replace")}
        obj = _json_or_none(raw) or {}
        try:
            choice = (obj.get("choices") or [{}])[0]
            text = _content_text((choice.get("message") or {}).get("content"))
            usage = obj.get("usage") or {}
            return {
                "ok": True,
                "status": 200,
                "content": text,
                "finish_reason": choice.get("finish_reason") or "stop",
                "prompt_tokens": int(usage.get("prompt_tokens") or 0),
                "completion_tokens": int(usage.get("completion_tokens") or 0),
                "total_tokens": int(usage.get("total_tokens") or 0),
            }
        except Exception as e:
            return {"ok": False, "status": 502, "error": f"bad upstream response: {e}", "raw": raw[:300].decode("utf-8", "replace")}

    # ---- Anthropic 原生 ----------------------------------------------------
    @staticmethod
    def _to_anthropic(payload: dict, remote: str) -> dict:
        system_parts, msgs = [], []
        for m in payload.get("messages") or []:
            if not isinstance(m, dict):
                continue
            role = m.get("role")
            text = _content_text(m.get("content"))
            if role == "system":
                system_parts.append(text)
            elif role in ("user", "assistant"):
                msgs.append({"role": role, "content": text})
        body = {
            "model": remote,
            "max_tokens": int(payload.get("max_tokens") or 1024),
            "messages": msgs or [{"role": "user", "content": ""}],
        }
        if payload.get("system"):
            system_parts.insert(0, str(payload["system"]))
        if system_parts:
            body["system"] = "\n".join(system_parts)
        if payload.get("temperature") is not None:
            body["temperature"] = payload["temperature"]
        return body

    @staticmethod
    def _anthropic_to_openai(obj: dict) -> dict:
        blocks = obj.get("content") or []
        text = "".join(str(b.get("text") or "") for b in blocks if isinstance(b, dict) and b.get("type") == "text")
        u = obj.get("usage") or {}
        stop = obj.get("stop_reason") or "stop"
        fr = {"end_turn": "stop", "max_tokens": "length", "stop_sequence": "stop"}.get(stop, "stop")
        return {
            "content": text,
            "finish_reason": fr,
            "prompt_tokens": int(u.get("input_tokens") or 0),
            "completion_tokens": int(u.get("output_tokens") or 0),
            "total_tokens": int(u.get("input_tokens") or 0) + int(u.get("output_tokens") or 0),
        }

    def _call_anthropic(self, provider: dict, spec: dict, payload: dict, timeout: float) -> dict:
        base = str(provider.get("base_url") or "").rstrip("/")
        url = base + "/v1/messages"
        headers = {
            "Content-Type": "application/json",
            "anthropic-version": "2023-06-01",
            **(provider.get("headers") or {}),
        }
        if provider.get("api_key"):
            headers["x-api-key"] = str(provider["api_key"])
        body = self._to_anthropic(payload, spec.get("remote_name") or spec["id"])
        status, raw = self._post(url, headers, body, timeout)
        if status != 200:
            return {"ok": False, "status": status, "error": self._err_text(status, raw), "raw": raw[:500].decode("utf-8", "replace")}
        obj = _json_or_none(raw) or {}
        if "content" not in obj:
            return {"ok": False, "status": 502, "error": "bad anthropic response", "raw": raw[:300].decode("utf-8", "replace")}
        res = self._anthropic_to_openai(obj)
        res.update({"ok": True, "status": 200})
        return res

    # ---- Gemini 原生 -------------------------------------------------------
    @staticmethod
    def _to_gemini(payload: dict, remote: str) -> dict:
        contents = []
        sys_parts = []
        if payload.get("system"):
            sys_parts.append(str(payload["system"]))
        for m in payload.get("messages") or []:
            if not isinstance(m, dict):
                continue
            role = m.get("role")
            text = _content_text(m.get("content"))
            if role == "system":
                sys_parts.append(text)
            elif role in ("user", "assistant"):
                contents.append({"role": "model" if role == "assistant" else "user", "parts": [{"text": text}]})
        body = {"contents": contents or [{"role": "user", "parts": [{"text": ""}]}]}
        if sys_parts:
            body["systemInstruction"] = {"parts": [{"text": "\n".join(sys_parts)}]}
        cfg = {}
        if payload.get("temperature") is not None:
            cfg["temperature"] = payload["temperature"]
        if payload.get("max_tokens"):
            cfg["maxOutputTokens"] = int(payload["max_tokens"])
        if cfg:
            body["generationConfig"] = cfg
        return body

    @staticmethod
    def _gemini_to_openai(obj: dict) -> dict:
        cand = (obj.get("candidates") or [{}])[0]
        parts = ((cand.get("content") or {}).get("parts") or [])
        text = "".join(str(p.get("text") or "") for p in parts if isinstance(p, dict))
        um = obj.get("usageMetadata") or {}
        prompt = int(um.get("promptTokenCount") or 0)
        comp = int(um.get("candidatesTokenCount") or 0)
        return {
            "content": text,
            "finish_reason": "stop",
            "prompt_tokens": prompt,
            "completion_tokens": comp,
            "total_tokens": int(um.get("totalTokenCount") or prompt + comp),
        }

    def _call_gemini(self, provider: dict, spec: dict, payload: dict, timeout: float) -> dict:
        base = str(provider.get("base_url") or "").rstrip("/")
        remote = spec.get("remote_name") or spec["id"]
        key = str(provider.get("api_key") or "")
        url = f"{base}/v1beta/models/{remote}:generateContent"
        if key:
            url += f"?key={key}"
        headers = {"Content-Type": "application/json", **(provider.get("headers") or {})}
        body = self._to_gemini(payload, remote)
        status, raw = self._post(url, headers, body, timeout)
        if status != 200:
            return {"ok": False, "status": status, "error": self._err_text(status, raw), "raw": raw[:500].decode("utf-8", "replace")}
        obj = _json_or_none(raw) or {}
        if "candidates" not in obj:
            return {"ok": False, "status": 502, "error": "bad gemini response", "raw": raw[:300].decode("utf-8", "replace")}
        res = self._gemini_to_openai(obj)
        res.update({"ok": True, "status": 200})
        return res

    # ---------------------------------------------------------------- routing
    @staticmethod
    def _openai_envelope(model_id: str, text: str, finish_reason: str, pt: int, ct: int, tt: int, rid: str) -> dict:
        return {
            "id": rid,
            "object": "chat.completion",
            "created": int(_now()),
            "model": model_id,
            "choices": [{"index": 0, "message": {"role": "assistant", "content": text}, "finish_reason": finish_reason or "stop"}],
            "usage": {"prompt_tokens": pt, "completion_tokens": ct, "total_tokens": tt or (pt + ct)},
        }

    @staticmethod
    def _sse(envelope: dict) -> str:
        """把完整响应合成为 OpenAI 风格的 SSE 分片。"""
        rid = envelope["id"]
        model = envelope["model"]
        text = envelope["choices"][0]["message"]["content"]
        usage = envelope.get("usage") or {}
        fr = envelope["choices"][0].get("finish_reason") or "stop"
        chunks = []
        base = {"id": rid, "object": "chat.completion.chunk", "created": envelope["created"], "model": model}

        def frame(delta, finish=None, u=None):
            obj = dict(base)
            obj["choices"] = [{"index": 0, "delta": delta, "finish_reason": finish}]
            if u is not None:
                obj["usage"] = u
            return "data: " + json.dumps(obj, ensure_ascii=False) + "\n\n"

        chunks.append(frame({"role": "assistant"}, None))
        step = 24
        for i in range(0, len(text), step):
            chunks.append(frame({"content": text[i : i + step]}, None))
        chunks.append(frame({}, fr, usage))
        chunks.append("data: [DONE]\n\n")
        return "".join(chunks)

    def _error(self, message: str, etype: str = "router_error", code: str = None) -> dict:
        return {"error": {"message": message, "type": etype, "code": code}} if code else {"error": {"message": message, "type": etype}}

    def _set_cooldown(self, st: dict, seconds: float, reason: str, now: float):
        st["cooldown_until"] = max(st["cooldown_until"], now + max(0.0, seconds))
        st["cooldown_reason"] = reason

    def _log(self, entry: dict):
        self.logs.append(entry)
        del self.logs[:-200]
        try:
            self.store.append_log(entry)
        except Exception:
            pass

    def handle_chat(self, payload: dict, stream: bool = False) -> dict:
        """返回 {'status': int, 'json': dict} 或 {'status': int, 'sse': str}"""
        with self.lock:
            self._ensure_day()
            req_model = str(payload.get("model") or "auto").strip()
            strict = bool(payload.get("strict_model")) or req_model.startswith("strict:")
            if req_model.startswith("strict:"):
                req_model = req_model[len("strict:"):].strip()
            if req_model in ("", "any"):
                req_model = "auto"
            cat = ALIAS_CAT.get(req_model.lower())
            alias = cat is not None
            if alias:
                strict = False
                s = self._settings_for(cat)
                fm = str((s.get("fixed_model") or {}).get(str(cat)) or "")
                if fm and any(m["id"] == fm for m in self._eligible(cat)):
                    strict = True
                    req_model = fm
            else:
                s = self.cfg["settings"]
            eligible = self._eligible(cat)
            if not alias and not any(m["id"] == req_model for m in self._eligible()):
                return {"status": 404, "json": self._error(f"model not found: {req_model}", "invalid_request_error", "model_not_found")}
            if not eligible:
                return {"status": 503, "json": self._error("no enabled model", "router_error", "no_model")}

        est = estimate_tokens(payload)
        rid = "chatcmpl-" + uuid.uuid4().hex[:12]
        deadline = _now() + float(s.get("max_queue_wait") or 0)
        tried: set[str] = set()
        attempts: list[dict] = []
        t0 = _now()

        while True:
            now = _now()
            with self.lock:
                self._prune_all(now)
                pool = [m for m in self.cfg["models"] if m.get("enabled", True)
                        and m.get("provider_id") in {p.get("id") for p in self.cfg["providers"] if p.get("enabled", True)}
                        and m["id"] not in tried
                        and (cat is None or int(m.get("category") or 1) == cat)]
                pick = self._pick(pool, est, now, None if (alias and not strict) else req_model, strict, s)
                if pick is not None:
                    spec, st = pick
                    token = uuid.uuid4().hex
                    self._reserve(spec, st, est, now, token)
                else:
                    spec = None

            if spec is None:
                # 没有可接单模型：要么全试过了，要么都在冷却/限流中排队
                with self.lock:
                    remaining = [m for m in self.cfg["models"] if m.get("enabled", True)
                                 and (cat is None or int(m.get("category") or 1) == cat)
                                 and m["id"] not in tried]
                if not remaining or _now() >= deadline:
                    if tried:
                        self._record_request(False)
                        return self._all_failed(rid, attempts, est, t0, stream)
                    self._record_request(False)
                    return {"status": 429, "json": self._error("all models are rate-limited or cooling down", "rate_limit_error", "queue_timeout")}
                time.sleep(0.05)
                continue

            provider = next((p for p in self.cfg["providers"] if p.get("id") == spec.get("provider_id")), None)
            if provider is None:  # 服务商在调用前被移除：回滚并标记该模型已试过
                with self.lock:
                    self._rollback(spec, st, token)
                tried.add(spec["id"])
                continue
            res = self._call_model(provider, spec, payload)

            with self.lock:
                if res.get("ok"):
                    total = int(res.get("total_tokens") or 0) or (int(res.get("prompt_tokens") or 0) + int(res.get("completion_tokens") or 0)) or est
                    # 回填真实 tokens
                    st["tpm"] = [x for x in st["tpm"] if x[2] != token] + [(_now(), total, token)]
                    st["inflight"] = max(0, st["inflight"] - 1)
                    st["latency"] = (0.7 * st["latency"] + 0.3 * (_now() - now)) if st["latency"] > 0 else (_now() - now)
                    st["cooldown_until"] = 0.0
                    st["cooldown_reason"] = ""
                    u = self._u(spec["id"])
                    u["ok"] += 1
                    u["rpd_used"] += 1
                    u["tokens"] += total
                    self._persist_usage()
                else:
                    self._rollback(spec, st, token)
                    u = self._u(spec["id"])
                    u["fail"] += 1
                    self._persist_usage()

            if res.get("ok"):
                attempts.append({"model": spec["id"], "status": 200, "ms": int((_now() - now) * 1000)})
                env = self._openai_envelope(
                    spec["id"], res.get("content", ""), res.get("finish_reason", "stop"),
                    int(res.get("prompt_tokens") or 0), int(res.get("completion_tokens") or 0), int(res.get("total_tokens") or 0), rid,
                )
                self._record_request(True, env["usage"]["prompt_tokens"], env["usage"]["completion_tokens"],
                                     failovers=max(0, len(attempts) - 1))
                note = f"自动切换 {len(attempts) - 1} 次" if len(attempts) > 1 else ""
                self._log({"ts": int(_now()), "rid": rid, "ok": True, "code": 200, "model": spec["id"],
                           "provider_name": provider.get("name"),
                           "requested": req_model, "stream": stream, "attempts": attempts,
                           "tokens": env["usage"]["total_tokens"], "ms": int((_now() - t0) * 1000), "note": note})
                if stream:
                    return {"status": 200, "sse": self._sse(env), "rid": rid}
                return {"status": 200, "json": env}

            # 失败：决定冷却时长
            code = int(res.get("status") or 0)
            err = res.get("error") or "upstream error"
            with self.lock:
                if code in (429,):
                    self._set_cooldown(st, float(s.get("rate_cooldown_max") or 90), "rate_limit", _now())
                elif code in (401, 403):
                    self._set_cooldown(st, float(s.get("cooldown") or 60), f"auth:{code}", _now())
                elif code in (500, 502, 503, 504):
                    self._set_cooldown(st, float(s.get("overload_cooldown") or 45), f"http:{code}", _now())
                elif code == 0:
                    self._set_cooldown(st, float(s.get("net_cooldown") or 30), "network", _now())
                else:
                    self._set_cooldown(st, 0, "", _now())

            attempts.append({"model": spec["id"], "status": code, "error": err[:160]})
            tried.add(spec["id"])

            # 严格模式：只试指定模型，失败即返回
            if strict:
                self._record_request(False)
                self._log({"ts": int(_now()), "rid": rid, "ok": False, "code": code or 0, "model": spec["id"],
                           "provider_name": provider.get("name"), "requested": req_model,
                           "stream": stream, "attempts": attempts, "error": err[:300],
                           "note": err[:160], "ms": int((_now() - t0) * 1000)})
                return {"status": code or 502, "json": self._error(err, "upstream_error", str(code))}

            # 客户端错误（其余 4xx）不切换，直接把上游错误返回
            if code not in (0, 401, 403, 429, 500, 502, 503, 504):
                self._record_request(False)
                self._log({"ts": int(_now()), "rid": rid, "ok": False, "code": code or 0, "model": spec["id"],
                           "provider_name": provider.get("name"), "requested": req_model,
                           "stream": stream, "attempts": attempts, "error": err[:300],
                           "note": err[:160], "ms": int((_now() - t0) * 1000)})
                return {"status": code or 502, "json": self._error(err, "upstream_error", str(code))}

    def _prune_all(self, now: float):
        for st in self.state.values():
            self._prune(st, now)

    def _all_failed(self, rid: str, attempts: list[dict], est: int, t0: float, stream: bool) -> dict:
        msg = "; ".join(f"{a['model']}: {a.get('error', a.get('status'))}" for a in attempts) or "all models failed"
        last = attempts[-1] if attempts else {}
        self._log({"ts": int(_now()), "rid": rid, "ok": False, "code": int(last.get("status") or 0),
                   "model": last.get("model", ""), "attempts": attempts, "error": msg[:300],
                   "note": msg[:160], "ms": int((_now() - t0) * 1000)})
        return {"status": 429, "json": self._error(f"all models failed: {msg}", "router_error", "all_failed")}

    # ---------------------------------------------------------------- admin helpers
    def _model_rows(self, now: float) -> list[dict]:
        provs = {p.get("id"): p for p in self.cfg.get("providers", [])}
        rows = []
        for m in sorted(self.cfg.get("models", []), key=lambda x: (-(float(x.get("priority") or 0)), x.get("id", ""))):
            st = self._st(m["id"])
            u = self._u(m["id"])
            p = provs.get(m.get("provider_id")) or {}
            rpd = int(m.get("rpd") or 0)
            rpd_used = u["rpd_used"]
            # 状态：与原版语义一致
            if not p or not p.get("enabled", True):
                status = "provider_off"
            elif not m.get("enabled", True):
                status = "disabled"
            elif not str(p.get("api_key") or "") and not p.get("no_key"):
                status = "nokey"
            elif rpd > 0 and rpd_used >= rpd:
                status = "exhausted"
            elif st["cooldown_until"] > now:
                status = "cooling"
            else:
                status = "ready"
            rows.append({
                "id": m["id"],
                "display_name": m.get("display_name") or m["id"],
                "provider_id": m.get("provider_id"),
                "provider_name": p.get("name") or "未绑定",
                "provider_type": str(p.get("type") or "openai"),
                "category": int(m.get("category") or 1),
                "enabled": bool(m.get("enabled", True)),
                "priority": float(m.get("priority") or 0),
                "max_inflight": int(m.get("max_inflight") or 1),
                "tags": m.get("tags") or [],
                "note": m.get("note") or "",
                "rpm_used": len(st["rpm"]),
                "rpm_limit": int(m.get("rpm") or 0),
                "tpm_used": sum(t for _, t, _ in st["tpm"]),
                "tpm_limit": int(m.get("tpm") or 0),
                "rpd_used": rpd_used,
                "rpd_limit": rpd,
                "rpd_remaining": max(0, rpd - rpd_used) if rpd > 0 else None,
                "inflight": st["inflight"],
                "cooldown_sec": max(0, int(st["cooldown_until"] - now)),
                "cooldown_reason": st.get("cooldown_reason") or "",
                "latency_ms": int(st["latency"] * 1000),
                "status": status,
            })
        return rows

    def stats(self) -> dict:
        now = _now()
        with self.lock:
            self._prune_all(now)
            return {"sched_mode": self.cfg["settings"].get("sched_mode"), "models": self._model_rows(now),
                    "totals": self._usage.get("totals") or {}, "daily": self._usage.get("daily") or {}}

    def overview(self) -> dict:
        now = _now()
        with self.lock:
            self._prune_all(now)
            rows = self._model_rows(now)
        counts = {
            "providers": len(self.cfg.get("providers", [])),
            "configured_providers": sum(1 for p in self.cfg.get("providers", [])
                                        if p.get("enabled", True) and (str(p.get("api_key") or "") or p.get("no_key"))),
            "enabled_models": sum(1 for r in rows if r["enabled"] and r["status"] != "provider_off"),
            "ready_models": sum(1 for r in rows if r["status"] == "ready"),
            "cooling": sum(1 for r in rows if r["status"] == "cooling"),
            "exhausted": sum(1 for r in rows if r["status"] == "exhausted"),
            "disabled": sum(1 for r in rows if r["status"] in ("disabled", "provider_off", "nokey")),
        }
        logs = list(reversed(self.logs[-12:]))
        recent = [{
            "time": time.strftime("%H:%M:%S", time.localtime(l.get("ts") or 0)),
            "model": l.get("model") or "-",
            "provider_name": l.get("provider_name") or "",
            "code": int(l.get("code") or (200 if l.get("ok") else 0)),
            "ms": int(l.get("ms") or 0),
            "tokens": int(l.get("tokens") or 0),
            "note": l.get("note") or "",
        } for l in logs]
        return {"counts": counts, "totals": self._usage.get("totals") or {},
                "daily": self._usage.get("daily") or {},
                "models": [{k: r[k] for k in ("id", "display_name", "provider_name", "provider_type", "category", "enabled",
                                              "priority", "tags", "note", "rpm_used", "rpm_limit", "tpm_used", "tpm_limit",
                                              "rpd_used", "rpd_limit", "rpd_remaining", "inflight", "max_inflight",
                                              "latency_ms", "status", "cooldown_sec")} for r in rows],
                "recent": recent}

    def health_check(self) -> dict:
        now = _now()
        with self.lock:
            rows = self._model_rows(now)
        items = []
        provs = self.cfg.get("providers", [])
        if not any(p.get("enabled", True) for p in provs):
            items.append({"level": "error", "title": "没有已启用的服务商", "detail": "到「服务商」页添加并启用至少一个服务商。", "page": "providers"})
        for p in provs:
            if p.get("enabled", True) and not str(p.get("api_key") or "") and not p.get("no_key"):
                items.append({"level": "warn", "title": f"服务商「{p.get('name')}」未配置密钥",
                              "detail": "该服务商名下的模型会标记为「未配置密钥」，不会被调度。", "page": "providers"})
        if not any(r["enabled"] for r in rows):
            items.append({"level": "error", "title": "没有启用的模型", "detail": "到「模型路由」新建或启用模型。", "page": "models"})
        exhausted = [r["display_name"] for r in rows if r["status"] == "exhausted"]
        if exhausted:
            items.append({"level": "warn", "title": f"{len(exhausted)} 个模型今日额度已用尽",
                          "detail": "、".join(exhausted[:6]) + ("…" if len(exhausted) > 6 else ""), "page": "models"})
        cooling = sum(1 for r in rows if r["status"] == "cooling")
        if cooling:
            items.append({"level": "info", "title": f"{cooling} 个模型冷却中", "detail": "冷却到期后会自动恢复接单。", "page": "models"})
        if not str(self.cfg["settings"].get("gateway_key") or ""):
            items.append({"level": "info", "title": "未设置网关密钥",
                          "detail": "任何能访问本机端口的程序都可以调用 /v1/* 接口；本机自用可忽略。", "page": "settings"})
        score = 100 - 18 * sum(1 for i in items if i["level"] == "error") - 6 * sum(1 for i in items if i["level"] == "warn") - 1 * sum(1 for i in items if i["level"] == "info")
        return {"ok": not any(i["level"] == "error" for i in items), "score": max(0, min(100, score)), "items": items}

    def strategy_preview(self, cat: int, est: int = 1000) -> dict:
        """模拟一次 model=<alias> 请求：给出类别内候选与实时得分。"""
        now = _now()
        with self.lock:
            self._prune_all(now)
            s = self._settings_for(cat)
            pool = self._eligible(cat)
            fixed = str((s.get("fixed_model") or {}).get(str(cat)) or "")
            cands = []
            for m in pool:
                st = self._st(m["id"])
                blocked = self._blocked(m, st, est, now, s)
                row = {"id": m["id"], "display_name": m.get("display_name") or m["id"],
                       "provider_id": m.get("provider_id"), "priority": float(m.get("priority") or 0),
                       "blocked": blocked or None, "score": None}
                if not blocked:
                    row["score"] = round(self._score(m, st, now, s), 2) if s.get("sched_mode", "score") == "score" else None
                cands.append(row)
            cands.sort(key=lambda x: (x["blocked"] is not None, -(x["score"] if x["score"] is not None else -1e18), -x["priority"]))
            nxt = fixed or next((c["id"] for c in cands if not c["blocked"]), "")
            return {"cat": cat, "alias": CATEGORY_INFO.get(cat, {}).get("alias", "auto"),
                    "cat_name": CATEGORY_INFO.get(cat, {}).get("name", ""),
                    "sched_mode": s.get("sched_mode", "score"),
                    "w_rpm": s.get("w_rpm"), "w_tpm": s.get("w_tpm"), "w_inflight": s.get("w_inflight"),
                    "w_latency": s.get("w_latency"), "w_recent": s.get("w_recent"),
                    "rpm_margin_pct": s.get("rpm_margin_pct"), "max_queue_wait": s.get("max_queue_wait"),
                    "fixed_model": fixed, "candidates": cands, "next": nxt,
                    "models": [m["id"] for m in self._eligible(cat)]}

    def set_settings(self, patch: dict) -> dict:
        """部分更新全局设置（管理页保存）。返回 {restart_required}。"""
        restart_keys = {"host", "port"}
        with self.lock:
            s = self.cfg["settings"]
            restart = False
            for k, v in (patch or {}).items():
                if k in ("cat_overrides", "fixed_model"):
                    continue
                if k == "gateway_key" and str(v) == "__CLEAR__":
                    v = ""
                old = s.get(k)
                s[k] = v
                if k in restart_keys and v != old:
                    restart = True
            self.store.save_config(self.cfg)
            return {"restart_required": restart}

    def provider_test(self, provider: dict) -> dict:
        """连通性测试：列出上游模型。"""
        ptype = str(provider.get("type") or "openai").lower()
        base = str(provider.get("base_url") or "").rstrip("/")
        key = str(provider.get("api_key") or "")
        t0 = _now()
        try:
            if ptype == "anthropic":
                url, headers = base + "/v1/models", {"x-api-key": key, "anthropic-version": "2023-06-01"}
            elif ptype == "gemini":
                url, headers = f"{base}/v1beta/models?key={key}", {}
            else:
                url, headers = base + "/models", {"Authorization": "Bearer " + key} if key else {}
            req = urllib.request.Request(url, headers=headers, method="GET")
            with OPENER.open(req, timeout=15) as resp:
                raw = resp.read()
            obj = _json_or_none(raw) or {}
            ids = []
            for it in obj.get("data") or obj.get("models") or []:
                if isinstance(it, dict):
                    ids.append(str(it.get("id") or it.get("name") or ""))
            ids = [i for i in ids if i]
            return {"ok": True, "latency_ms": int((_now() - t0) * 1000), "count": len(ids), "models": ids[:30]}
        except urllib.error.HTTPError as e:
            return {"ok": False, "latency_ms": int((_now() - t0) * 1000), "error": f"HTTP {e.code}: {self._err_text(e.code, e.read() if hasattr(e, 'read') else b'')}"}
        except Exception as e:
            return {"ok": False, "latency_ms": int((_now() - t0) * 1000), "error": f"{type(e).__name__}: {e}"}

    def delete_provider(self, pid: str) -> dict:
        with self.lock:
            before_p = len(self.cfg["providers"])
            before_m = len(self.cfg["models"])
            self.cfg["providers"] = [p for p in self.cfg["providers"] if p.get("id") != pid]
            removed = [m["id"] for m in self.cfg["models"] if m.get("provider_id") == pid]
            self.cfg["models"] = [m for m in self.cfg["models"] if m.get("provider_id") != pid]
            self.store.save_config(self.cfg)
            return {"deleted": before_p - len(self.cfg["providers"]),
                    "deleted_models": removed, "deleted_models_count": before_m - len(self.cfg["models"])}

    def public_models(self) -> dict:
        provs = {p.get("id"): p for p in self.cfg.get("providers", []) if p.get("enabled", True)}
        data = []
        for m in self.cfg.get("models", []):
            if m.get("enabled", True) and m.get("provider_id") in provs:
                data.append({"id": m["id"], "object": "model", "created": 0,
                             "owned_by": provs[m["provider_id"]].get("name") or "route-deck"})
        return {"object": "list", "data": data}

    def reset_usage(self):
        with self.lock:
            self._usage = {"day": self.day, "models": {}, "totals": {}, "daily": {}}
            self._persist_usage()
            for st in self.state.values():
                st.update({"rpm": [], "tpm": [], "inflight": 0, "cooldown_until": 0.0, "cooldown_reason": ""})

    def clear_logs(self):
        with self.lock:
            self.logs = []
        self.store.clear_logs()
