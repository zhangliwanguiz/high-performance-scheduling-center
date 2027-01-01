#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""调度引擎：多协议上游适配 + 限额调度 + 失败切换 + 统计日志。

- 协议：OpenAI 兼容（覆盖绝大多数平台与中转站）、Anthropic 原生、Gemini 原生
- 调度：RPM / TPM / RPD / 并发 / 冷却 五道闸，按 priority 与实时占用打分选模型
- 预占-回填：先按估算占额度，成功后用上游返回的实际 usage 回填
- 失败分流：429/503/5xx 冷却换模型；401/403 冷却整个服务商；400/422 换服务商；网络失败先切出口再重试
"""
import copy
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import deque
from datetime import datetime, timedelta, timezone

from store import (ConfigStore, mask_secret, DEFAULT_SCHED_WEIGHTS, AUTO_ALIASES,  # noqa: F401
                   DEFAULT_MODEL_CATEGORY, MODEL_CATEGORIES, CROSS_FALLBACK_CATEGORY,
                   category_label, category_strategy, category_strategy_custom)

_DROP_FIELDS = ("thinking", "response_format_extra", "opencode")
_RESET_RE = re.compile(r"(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})\s*UTC\s*([+-]\d{2}:\d{2})?")
_RETRY_RE = re.compile(r"retry in\s*([0-9]+(?:\.[0-9]+)?)\s*s", re.I)

# 能力探测：请求里带 tools / tool_calls / tool 角色时，就要求候选模型支持函数调用。
# 上游明确报「不支持工具调用」的模型会被临时降级，避免同一错误反复出现。
CAP_DOWNGRADE_TTL = 6 * 3600
_TOOL_CAP_ERRORS = (
    "function call is not supported", "function calling is not supported",
    "does not support function call", "does not support tool call",
    "function_call is not supported", "tool_calls is not supported",
    "tools is not supported", "tools are not supported",
    "不支持工具调用", "不支持函数调用",
)

# 请求日志：内存保留最近 500 条，落盘 logs.jsonl；单条请求/返回内容做字符上限截断
LOG_KEEP = 500
LOG_FILE_MAX = 1200
MAX_LOG_REQ_CHARS = 32768
MAX_LOG_RESP_CHARS = 65536


def _clip_log_text(text, limit):
    text = str(text or "")
    if len(text) <= limit:
        return text, False
    return text[:limit] + "\n…（内容过长，已截断；完整共 %d 字符）" % len(text), True


def _log_resp_fields(raw, limit=MAX_LOG_RESP_CHARS):
    """把上游/本服务返回的原始响应转成可存储的文本（消息体/错误体/SSE 原文）。"""
    if raw is None:
        return "", False, 0
    if isinstance(raw, (bytes, bytearray)):
        text = bytes(raw).decode("utf-8", "replace")
        total = len(raw)
    else:
        text = str(raw)
        total = len(text)
    clipped, trunc = _clip_log_text(text, limit)
    return clipped, trunc, total


class ProviderError(Exception):
    pass


# ---------------- 通用工具 ----------------
def _now():
    return time.time()


def _err_bytes(message, etype="router_error", code=None):
    err = {"message": str(message), "type": etype}
    if code is not None:
        err["code"] = code
    return json.dumps({"error": err}, ensure_ascii=False).encode("utf-8")


def _safe_read(obj):
    try:
        return obj.read() or b""
    except Exception:
        return b""


def _url_base(base, default_suffix):
    base = str(base or "").strip().rstrip("/")
    if not base:
        return ""
    parts = urllib.parse.urlsplit(base)
    if parts.path in ("", "/"):
        base = base + default_suffix
    return base


def _content_text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        out = []
        for part in content:
            if isinstance(part, dict):
                if part.get("type") in (None, "text", "input_text") and part.get("text") is not None:
                    out.append(str(part.get("text")))
            elif isinstance(part, str):
                out.append(part)
        return "\n".join(out)
    if content is None:
        return ""
    return str(content)


def _text_tokens(text):
    cjk = sum(1 for ch in text if ord(ch) > 127)
    return int(cjk + (len(text) - cjk) / 4.0) + 4


def estimate_tokens(payload):
    total = 0
    for msg in payload.get("messages") or []:
        if not isinstance(msg, dict):
            continue
        total += _text_tokens(_content_text(msg.get("content")))
        # 历史 tool_calls 与工具定义同样占输入 token，漏算会误判 TPM 余量并触发上游 429
        if msg.get("tool_calls"):
            total += _text_tokens(json.dumps(msg["tool_calls"], ensure_ascii=False))
    tools = payload.get("tools")
    if tools:
        total += _text_tokens(json.dumps(tools, ensure_ascii=False))
    try:
        mt = int(payload.get("max_tokens") or 200)
    except (TypeError, ValueError):
        mt = 200
    out_est = max(24, min(mt, 512))
    return total + out_est + 12


def _request_capabilities(payload):
    """返回本次请求必须满足的模型能力集合（当前只有 tools：函数/工具调用）。"""
    caps = set()
    if not isinstance(payload, dict):
        return caps
    if payload.get("tools") or payload.get("tool_choice") or payload.get("toolConfig"):
        caps.add("tools")
    for msg in payload.get("messages") or []:
        if not isinstance(msg, dict):
            continue
        if msg.get("tool_calls") or msg.get("role") == "tool" or msg.get("tool_call_id"):
            caps.add("tools")
            break
    if "tools" not in caps:
        # Gemini 原生 contents 中的 functionCall / functionResponse
        for c in payload.get("contents") or []:
            if not isinstance(c, dict):
                continue
            parts = c.get("parts") or []
            if any(isinstance(p, dict) and ("functionCall" in p or "functionResponse" in p) for p in parts):
                caps.add("tools")
                break
    return caps


def _model_has_capability(spec, cap, downgraded=None):
    """模型是否满足某项能力：优先看显式配置，再兼容标签/备注推断，最后看运行时降级。"""
    if cap == "tools":
        if downgraded and spec.get("id") in downgraded:
            return False
        if "tools" in spec:
            return bool(spec.get("tools"))
        tags = spec.get("tags") or []
        note = str(spec.get("note") or "").lower()
        if "不支持工具调用" in note or "function call is not supported" in note or "不支持 function call" in note:
            return False
        if "工具调用" in tags or "function calling" in note:
            return True
    return True


def _is_capability_error(raw, cap="tools"):
    """上游是否明确拒绝了该能力（例如 Function call is not supported for this model）。"""
    if cap != "tools":
        return False
    text = extract_error(raw).lower()
    return any(marker in text for marker in _TOOL_CAP_ERRORS)


def extract_error(raw):
    text = ""
    if isinstance(raw, (bytes, bytearray)):
        text = bytes(raw).decode("utf-8", "ignore")
    elif raw is not None:
        text = str(raw)
    text = text.strip()
    if not text:
        return "(empty response)"
    try:
        d = json.loads(text)
        if isinstance(d, dict):
            err = d.get("error")
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])[:400]
            if isinstance(err, str) and err:
                return err[:400]
            for key in ("message", "msg", "detail", "error_msg"):
                if d.get(key):
                    return str(d[key])[:400]
        return json.dumps(d, ensure_ascii=False)[:300]
    except ValueError:
        return " ".join(text.split())[:300]


def _extract_completion(norm_bytes):
    """从 OpenAI 格式响应中取回复文本与 usage。"""
    try:
        d = json.loads(norm_bytes.decode("utf-8", "ignore") if isinstance(norm_bytes, (bytes, bytearray)) else norm_bytes)
        ch = (d.get("choices") or [{}])[0]
        msg = ch.get("message") or {}
        content = msg.get("content")
        if isinstance(content, list):
            content = _content_text(content)
        return content or "", (d.get("usage") if isinstance(d.get("usage"), dict) else {})
    except Exception:
        return "", {}


extract_completion = _extract_completion


def _extract_total_tokens(raw):
    try:
        d = json.loads(raw.decode("utf-8", "ignore") if isinstance(raw, (bytes, bytearray)) else raw)
        u = d.get("usage") if isinstance(d, dict) else None
        if not isinstance(u, dict):
            return None
        tot = u.get("total_tokens")
        if tot is None:
            tot = int(u.get("prompt_tokens") or 0) + int(u.get("completion_tokens") or 0)
        tot = int(tot)
        return tot if tot > 0 else None
    except Exception:
        return None


def _norm_usage(u):
    """把 usage 字典归一化为 {prompt_tokens, completion_tokens, total_tokens}；无效返回 {}。"""
    if not isinstance(u, dict):
        return {}
    try:
        pt = int(u.get("prompt_tokens") or u.get("input_tokens") or 0)
        ct = int(u.get("completion_tokens") or u.get("output_tokens") or 0)
        tt = int(u.get("total_tokens") or (pt + ct) or 0)
    except (TypeError, ValueError):
        return {}
    if pt <= 0 and ct <= 0 and tt <= 0:
        return {}
    return {"prompt_tokens": pt, "completion_tokens": ct, "total_tokens": tt or (pt + ct)}


def _extract_stream_usage(raw_bytes):
    """从流式响应（SSE 原文）里提取最后一次有效的 usage。

    兼容三种形态：
    - OpenAI 兼容 SSE：data 行带 usage（Gemini OpenAI 兼容层每个 chunk 都会带，取最后/最大）
    - Anthropic SSE：message_start.usage.input_tokens + message_delta.usage.output_tokens
    - Gemini 原生 SSE：usageMetadata（promptTokenCount / candidatesTokenCount / totalTokenCount）
    """
    if not raw_bytes:
        return {}
    try:
        text = raw_bytes.decode("utf-8", "replace") if isinstance(raw_bytes, (bytes, bytearray)) else str(raw_bytes)
    except Exception:
        return {}
    best, best_total = {}, -1
    anth_in = anth_out = 0

    def consider(obj):
        nonlocal best, best_total, anth_in, anth_out
        if not isinstance(obj, dict):
            return
        u = _norm_usage(obj.get("usage"))
        if u and u["total_tokens"] >= best_total:
            best, best_total = u, u["total_tokens"]
        um = obj.get("usageMetadata")
        if isinstance(um, dict):
            try:
                pt = int(um.get("promptTokenCount") or 0)
                ct = int(um.get("candidatesTokenCount") or 0)
                th = int(um.get("thoughtsTokenCount") or 0)
                tt = int(um.get("totalTokenCount") or (pt + ct + th))
            except (TypeError, ValueError):
                tt = 0
            if tt > 0 and tt >= best_total:
                best = {"prompt_tokens": pt, "completion_tokens": max(0, tt - pt), "total_tokens": tt}
                best_total = tt
        typ = obj.get("type")
        if typ == "message_start" and isinstance(obj.get("message"), dict):
            uu = obj["message"].get("usage") or {}
            try:
                anth_in = int(uu.get("input_tokens") or 0)
            except (TypeError, ValueError):
                pass
        elif typ == "message_delta" and isinstance(obj.get("usage"), dict):
            try:
                anth_out = int(obj["usage"].get("output_tokens") or anth_out or 0)
            except (TypeError, ValueError):
                pass

    for line in text.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("data:"):
            payload = s[5:].strip()
        elif s.startswith("{"):
            payload = s
        else:
            continue
        if not payload or payload == "[DONE]":
            continue
        try:
            consider(json.loads(payload))
        except Exception:
            continue

    if not best and text.lstrip().startswith("{"):
        try:
            consider(json.loads(text))
        except Exception:
            pass
    if anth_in or anth_out:
        tt = anth_in + anth_out
        if tt > best_total:
            best = {"prompt_tokens": anth_in, "completion_tokens": anth_out, "total_tokens": tt}
    return best


def _extract_norm_usage(norm_bytes):
    """从归一化后的 OpenAI 格式响应体里取 usage（prompt/completion/total）。"""
    try:
        d = json.loads(norm_bytes.decode("utf-8", "ignore") if isinstance(norm_bytes, (bytes, bytearray)) else str(norm_bytes or ""))
    except Exception:
        return {}
    return _norm_usage(d.get("usage")) if isinstance(d, dict) else {}


def _extract_stream_text(raw_bytes):
    """从 SSE 文本里累计 delta.content，仅用于上游没回 usage 时的估算兜底。"""
    if not raw_bytes:
        return ""
    try:
        text = raw_bytes.decode("utf-8", "replace") if isinstance(raw_bytes, (bytes, bytearray)) else str(raw_bytes)
    except Exception:
        return ""
    out = []
    for line in text.splitlines():
        s = line.strip()
        if not s.startswith("data:"):
            continue
        payload = s[5:].strip()
        if not payload or payload == "[DONE]":
            continue
        try:
            obj = json.loads(payload)
        except Exception:
            continue
        choices = obj.get("choices") if isinstance(obj, dict) else None
        if not isinstance(choices, list):
            continue
        for ch in choices:
            if not isinstance(ch, dict):
                continue
            delta = ch.get("delta")
            if not isinstance(delta, dict):
                continue
            c = delta.get("content")
            if isinstance(c, str):
                out.append(c)
            elif isinstance(c, list):
                out.append(_content_text(c))
    return "".join(out)


def _fallback_usage(est_prompt, completion_text):
    """上游未返回 usage 时的估算值：保证每条成功对话仍带 token 记录（estimated=True）。"""
    pt = max(1, int(est_prompt or 0))
    ct = max(1, _text_tokens(str(completion_text or "")) - 4)
    return {"prompt_tokens": pt, "completion_tokens": ct, "total_tokens": pt + ct, "estimated": True}


_GEMINI_THOUGHT_SIG_PLACEHOLDER = "skip_thought_signature_validator"


def _is_gemini_openai(provider):
    """判断服务商是否为 Gemini 官方 OpenAI 兼容端点。"""
    base = str((provider or {}).get("base_url") or "").lower()
    return "generativelanguage.googleapis.com" in base and "/openai" in base


def _sanitize_gemini_openai_payload(body):
    """清洗发往 Gemini OpenAI 兼容层的请求体。

    - 去掉顶层和消息里 Gemini 不认识的 reasoning 类字段（否则 400 Unknown name "reasoning"）
    - 历史 assistant.tool_calls 缺少 thought_signature 时，给该步第一个 tool_call 补占位签名
      （Gemini 3/4 强制校验，客户端如 WorkBuddy 会丢弃 extra_content；官方允许占位值跳过校验）
    """
    out = dict(body)
    out.pop("reasoning", None)
    out.pop("reasoning_effort", None)
    msgs = out.get("messages")
    if not isinstance(msgs, list):
        return out
    new_msgs = []
    for msg in msgs:
        if not isinstance(msg, dict):
            new_msgs.append(msg)
            continue
        m = dict(msg)
        m.pop("reasoning", None)
        m.pop("reasoning_content", None)
        tcs = m.get("tool_calls")
        if isinstance(tcs, list) and tcs:
            new_tcs = []
            has_sig = False
            for tc in tcs:
                if not isinstance(tc, dict):
                    new_tcs.append(tc)
                    continue
                tc2 = dict(tc)
                ec = tc2.get("extra_content")
                if isinstance(ec, dict) and isinstance(ec.get("google"), dict) \
                        and ec["google"].get("thought_signature"):
                    has_sig = True
                new_tcs.append(tc2)
            if not has_sig and isinstance(new_tcs[0], dict):
                first = dict(new_tcs[0])
                ec = dict(first.get("extra_content") or {}) if isinstance(first.get("extra_content"), dict) else {}
                g = dict(ec.get("google") or {}) if isinstance(ec.get("google"), dict) else {}
                g["thought_signature"] = _GEMINI_THOUGHT_SIG_PLACEHOLDER
                ec["google"] = g
                first["extra_content"] = ec
                new_tcs[0] = first
            m["tool_calls"] = new_tcs
        new_msgs.append(m)
    out["messages"] = new_msgs
    return out


def _auth_headers(provider):
    ptype = provider.get("type") or "openai"
    key = str(provider.get("api_key") or "")
    headers = {}
    if ptype == "openai":
        if key:
            headers["Authorization"] = "Bearer " + key
    elif ptype == "anthropic":
        if key:
            headers["x-api-key"] = key
        headers["anthropic-version"] = "2023-06-01"
    elif ptype == "gemini":
        if key:
            headers["x-goog-api-key"] = key
    extra = provider.get("headers") or {}
    if isinstance(extra, dict):
        for k, v in extra.items():
            if str(k).strip() and str(v).strip():
                headers[str(k)] = str(v)
    return headers


_VER_PATH_RE = re.compile(r"/v\d+[A-Za-z0-9.]*$")


def _versioned_base(base, suffix):
    """Anthropic / Gemini 的 Base URL 允许只写到域名或路径前缀，缺版本段时自动补 /v1 或 /v1beta。"""
    base = str(base or "").strip().rstrip("/")
    if not base:
        return ""
    path = urllib.parse.urlsplit(base).path.rstrip("/")
    if _VER_PATH_RE.search(path):
        return base
    return base + suffix


def provider_chat_url(provider, remote):
    ptype = provider.get("type") or "openai"
    base = str(provider.get("base_url") or "").rstrip("/")
    if ptype == "openai":
        return _url_base(base, "/v1") + "/chat/completions"
    if ptype == "anthropic":
        return _versioned_base(base, "/v1") + "/messages"
    return _versioned_base(base, "/v1beta") + "/models/" + urllib.parse.quote(str(remote), safe="") + ":generateContent"


def provider_models_url(provider):
    ptype = provider.get("type") or "openai"
    base = str(provider.get("base_url") or "").rstrip("/")
    if ptype == "anthropic":
        return _versioned_base(base, "/v1") + "/models"
    if ptype == "gemini":
        return _versioned_base(base, "/v1beta") + "/models"
    return _url_base(base, "/v1") + "/models"


# ---------------- 协议转换 ----------------
def _to_anthropic_payload(payload, remote):
    system_parts = []
    msgs = []
    for msg in payload.get("messages") or []:
        if not isinstance(msg, dict):
            continue
        role = str(msg.get("role") or "user").lower()
        text = _content_text(msg.get("content"))
        if role == "system":
            if text:
                system_parts.append(text)
            continue
        if role == "tool":
            role = "user"
            text = "[工具结果] " + text if text else "[工具结果]"
        if role not in ("user", "assistant"):
            role = "user"
        if not text:
            text = "…"
        if msgs and msgs[-1]["role"] == role:
            msgs[-1]["content"] = msgs[-1]["content"] + "\n\n" + text
        else:
            msgs.append({"role": role, "content": text})
    if not msgs:
        msgs = [{"role": "user", "content": "你好"}]
    if msgs[0]["role"] != "user":
        msgs.insert(0, {"role": "user", "content": "继续"})
    try:
        max_tokens = int(payload.get("max_tokens") or 1024)
    except (TypeError, ValueError):
        max_tokens = 1024
    body = {"model": remote, "messages": msgs, "max_tokens": max(1, max_tokens)}
    if system_parts:
        body["system"] = "\n\n".join(system_parts)
    for key in ("temperature", "top_p"):
        if payload.get(key) is not None:
            body[key] = payload[key]
    stop = payload.get("stop")
    if stop:
        body["stop_sequences"] = stop if isinstance(stop, list) else [stop]
    return body


def _to_gemini_payload(payload, remote):
    contents = []
    system_parts = []
    for msg in payload.get("messages") or []:
        if not isinstance(msg, dict):
            continue
        role = str(msg.get("role") or "user").lower()
        text = _content_text(msg.get("content"))
        if role == "system":
            if text:
                system_parts.append(text)
            continue
        gem_role = "model" if role == "assistant" else "user"
        if not text:
            text = "…"
        if contents and contents[-1]["role"] == gem_role:
            contents[-1]["parts"].append({"text": text})
        else:
            contents.append({"role": gem_role, "parts": [{"text": text}]})
    if not contents:
        contents = [{"role": "user", "parts": [{"text": "你好"}]}]
    if contents[0]["role"] != "user":
        contents.insert(0, {"role": "user", "parts": [{"text": "继续"}]})
    body = {"contents": contents}
    if system_parts:
        body["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}
    gc = {}
    if payload.get("max_tokens") is not None:
        try:
            gc["maxOutputTokens"] = max(1, int(payload.get("max_tokens")))
        except (TypeError, ValueError):
            pass
    for src, dst in (("temperature", "temperature"), ("top_p", "topP")):
        if payload.get(src) is not None:
            try:
                gc[dst] = float(payload.get(src))
            except (TypeError, ValueError):
                pass
    stop = payload.get("stop")
    if stop:
        gc["stopSequences"] = stop if isinstance(stop, list) else [stop]
    rf = payload.get("response_format")
    if isinstance(rf, dict) and rf.get("type") in ("json_object", "json_schema"):
        gc["responseMimeType"] = "application/json"
    if gc:
        body["generationConfig"] = gc
    return body


def _openai_envelope(public_id, text, finish_reason, usage, raw_id=None, created=None):
    prompt_tokens = int(usage.get("prompt_tokens") or 0)
    completion_tokens = int(usage.get("completion_tokens") or 0)
    total_tokens = int(usage.get("total_tokens") or (prompt_tokens + completion_tokens))
    return {
        "id": raw_id or ("chatcmpl-" + uuid.uuid4().hex[:16]),
        "object": "chat.completion",
        "created": int(created or time.time()),
        "model": public_id,
        "choices": [{
            "index": 0,
            "message": {"role": "assistant", "content": text},
            "finish_reason": finish_reason or "stop",
        }],
        "usage": {
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            "total_tokens": total_tokens,
        },
    }


def _anthropic_to_openai(data, public_id):
    blocks = data.get("content") or []
    text = "".join(str(b.get("text") or "") for b in blocks if isinstance(b, dict) and b.get("type") == "text")
    stop = data.get("stop_reason")
    finish = {"end_turn": "stop", "stop_sequence": "stop", "max_tokens": "length",
              "tool_use": "tool_calls", "refusal": "content_filter"}.get(stop, "stop")
    u = data.get("usage") or {}
    usage = {"prompt_tokens": int(u.get("input_tokens") or 0),
             "completion_tokens": int(u.get("output_tokens") or 0)}
    usage["total_tokens"] = usage["prompt_tokens"] + usage["completion_tokens"]
    env = _openai_envelope(public_id, text, finish, usage, raw_id=data.get("id"))
    return json.dumps(env, ensure_ascii=False).encode("utf-8")


def _gemini_to_openai(data, public_id):
    cand = (data.get("candidates") or [{}])[0]
    parts = ((cand.get("content") or {}).get("parts")) or []
    text = "".join(str(p.get("text") or "") for p in parts
                   if isinstance(p, dict) and not p.get("thought") and p.get("text") is not None)
    finish = {"STOP": "stop", "MAX_TOKENS": "length", "SAFETY": "content_filter",
              "RECITATION": "content_filter", "BLOCKLIST": "content_filter", "OTHER": "stop"}.get(cand.get("finishReason"), "stop")
    um = data.get("usageMetadata") or {}
    prompt_tokens = int(um.get("promptTokenCount") or 0)
    candidates_tokens = int(um.get("candidatesTokenCount") or 0)
    thoughts = int(um.get("thoughtsTokenCount") or 0)
    total = int(um.get("totalTokenCount") or (prompt_tokens + candidates_tokens + thoughts))
    completion = max(0, total - prompt_tokens) if total > prompt_tokens else (candidates_tokens + thoughts)
    usage = {"prompt_tokens": prompt_tokens, "completion_tokens": completion, "total_tokens": total or (prompt_tokens + completion)}
    env = _openai_envelope(public_id, text, finish, usage, raw_id=data.get("responseId"))
    return json.dumps(env, ensure_ascii=False).encode("utf-8")


def normalize_ok(provider_type, raw, public_id):
    """把上游 200 响应统一成 OpenAI Chat Completions 格式（字节）。"""
    if provider_type == "openai" or not provider_type:
        try:
            d = json.loads(raw.decode("utf-8", "ignore") if isinstance(raw, (bytes, bytearray)) else raw)
            if isinstance(d, dict):
                d["model"] = public_id
                return json.dumps(d, ensure_ascii=False).encode("utf-8")
        except Exception:
            pass
        return raw
    try:
        d = json.loads(raw.decode("utf-8", "ignore") if isinstance(raw, (bytes, bytearray)) else raw)
        if not isinstance(d, dict):
            raise ValueError("invalid json")
    except Exception:
        return raw
    if provider_type == "anthropic":
        if isinstance(d.get("choices"), list):
            return raw  # 中转站虽然标了 anthropic 却回了 OpenAI 格式，原样放行
        return _anthropic_to_openai(d, public_id)
    if provider_type == "gemini":
        if isinstance(d.get("choices"), list):
            return raw
        return _gemini_to_openai(d, public_id)
    return raw


def _synth_sse(norm_bytes):
    """把一份完整的 OpenAI 响应合成 SSE 流（用于非流式上游或中转站忽略 stream 的场景）。"""
    try:
        d = json.loads(norm_bytes.decode("utf-8", "ignore") if isinstance(norm_bytes, (bytes, bytearray)) else norm_bytes)
        ch = (d.get("choices") or [{}])[0]
        msg = ch.get("message") or {}
        content = msg.get("content") or ""
        finish = ch.get("finish_reason") or "stop"
        base = {"id": d.get("id") or ("chatcmpl-" + uuid.uuid4().hex[:12]),
                "object": "chat.completion.chunk",
                "created": d.get("created") or int(time.time()), "model": d.get("model") or ""}
        c1 = dict(base)
        c1["choices"] = [{"index": 0, "delta": {"role": "assistant", "content": content}, "finish_reason": None}]
        c2 = dict(base)
        c2["choices"] = [{"index": 0, "delta": {}, "finish_reason": finish}]
        out = ["data: " + json.dumps(c1, ensure_ascii=False) + "\n\n",
               "data: " + json.dumps(c2, ensure_ascii=False) + "\n\n"]
        if d.get("usage"):
            c3 = dict(base)
            c3["choices"] = []
            c3["usage"] = d["usage"]
            out.append("data: " + json.dumps(c3, ensure_ascii=False) + "\n\n")
        out.append("data: [DONE]\n\n")
        return "".join(out).encode("utf-8")
    except Exception:
        return b'data: {"error":{"message":"stream synthesis failed"}}\n\ndata: [DONE]\n\n'


class StreamBody:
    """统一的流式响应体：read(n) 逐段读出，close() 释放连接。"""
    def __init__(self, resp=None, data=None):
        self.resp = resp
        self.data = bytes(data or b"")
        self.pos = 0

    def read(self, n=4096):
        if self.resp is not None:
            return self.resp.read(n)
        if self.pos >= len(self.data):
            return b""
        chunk = self.data[self.pos:self.pos + n]
        self.pos += len(chunk)
        return chunk

    def close(self):
        if self.resp is not None:
            try:
                self.resp.close()
            except Exception:
                pass


class _TeeStreamBody(StreamBody):
    """流式响应旁路采集：透传给客户端的同时记录响应正文（最多 limit 字节），结束时回调。"""

    def __init__(self, inner, on_done, char_limit=MAX_LOG_RESP_CHARS, pass_tail=False):
        self.resp = None
        self.data = b""
        self.pos = 0
        self.inner = inner
        self.on_done = on_done
        self.pass_tail = bool(pass_tail)
        self.byte_limit = max(4096, int(char_limit) * 4)
        self.buf = bytearray()
        # 另外始终保留原始 SSE 最后 64KB：usage 往往只在末尾的 chunk 里，
        # 长回复时正文采样（byte_limit）早被截满，只有尾部还能拿到用量。
        self.tail = bytearray()
        self.tail_limit = 65536
        self.total = 0
        self.done = False

    def read(self, n=4096):
        chunk = self.inner.read(n)
        if chunk:
            self.total += len(chunk)
            room = self.byte_limit - len(self.buf)
            if room > 0:
                self.buf.extend(chunk[:room])
            self.tail.extend(chunk)
            if len(self.tail) > self.tail_limit:
                del self.tail[:len(self.tail) - self.tail_limit]
        elif not self.done:
            self._finish(True)
        return chunk

    def _finish(self, completed):
        if self.done:
            return
        self.done = True
        try:
            if self.pass_tail:
                self.on_done(bytes(self.buf), self.total, bool(completed), bytes(self.tail))
            else:
                self.on_done(bytes(self.buf), self.total, bool(completed))
        except Exception:
            pass

    def close(self):
        try:
            self.inner.close()
        except Exception:
            pass
        finally:
            # 未读到 EOF 就被关闭：客户端中途断开，回调据此把日志标注为返回不完整
            self._finish(False)


# ---------------- 出口代理 ----------------
def _normalize_proxy(value):
    value = str(value or "").strip()
    if not value:
        return ""
    if value.lower().startswith("socks"):
        return ""  # 标准库 urllib 不支持 socks
    if "://" not in value:
        value = "http://" + value
    return value.rstrip("/")


def _make_opener(proxy):
    if proxy:
        return urllib.request.build_opener(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


class RouterEngine:
    def __init__(self, store):
        self.store = store
        self._lock = threading.RLock()
        self._rt_lock = threading.Lock()
        self._log_lock = threading.Lock()
        self._state = {}
        self._cooldown = {}
        self._rt = {}
        self.logs = deque(maxlen=LOG_KEEP)
        # 日志代次：每次清空日志 +1。流式日志在流结束才写回，回调会带上创建时的代次，
        # 若代次已变化说明期间清空过日志，旧流不再写回，避免清空后又被复活。
        self._log_generation = 0
        self.usage_path = store.data_dir / "usage.json"
        self.stats_path = store.data_dir / "stats.json"
        self.proxy_cache_path = store.data_dir / "proxy_cache.json"
        self.cap_path = store.data_dir / "capabilities.json"
        self.log_path = store.data_dir / "logs.jsonl"
        self._log_file_lines = 0
        self._cap_downgrade = self._load_cap_downgrade()
        self._usage = {"day": None, "rpd": {}, "rpm": {}, "daily": {}}
        self._totals = {"requests": 0, "ok": 0, "failovers": 0,
                        "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0}
        # AI 智能调度运行时状态：最近一次决策（按类别）与当日统计
        self._ai_last = {}
        self._ai_stats = {"day": None, "calls": 0, "ok": 0, "direct": 0, "fallback": 0,
                          "tokens": 0, "ms_total": 0}
        # 指挥模型健康度：最近成功调用延迟 EWMA + 连续失败次数，用于优先挑快且稳的指挥官
        self._cmd_health = {}
        self._load_usage()
        self._load_logs()
        if not getattr(self, "_token_usage_seeded", True):
            self._seed_token_used_from_logs()
        self._load_totals()
        store.add_listener(self.reload)

    # ---------------- 持久化 ----------------
    def _read_json(self, path, default):
        try:
            if path.exists():
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return data
        except (OSError, ValueError):
            pass
        return default

    def _load_cap_downgrade(self):
        """读取运行时探测到的模型能力降级（只保存仍在有效期内的记录）。"""
        data = self._read_json(self.cap_path, {})
        out = {}
        now = time.time()
        for mid, exp in (data.get("tools") or {}).items():
            try:
                if float(exp) > now:
                    out[str(mid)] = float(exp)
            except (TypeError, ValueError):
                pass
        return out

    def _save_cap_downgrade(self):
        with self._lock:
            data = {"tools": dict(self._cap_downgrade)}
        try:
            self._atomic_write(self.cap_path, json.dumps(data, ensure_ascii=False, indent=2))
        except (OSError, ValueError):
            pass

    def _load_usage(self):
        data = self._read_json(self.usage_path, {})
        # 首次升级：usage.json 还没有 token_used 时，从历史日志回填，避免已有消耗被当成 0
        self._token_usage_seeded = isinstance(data.get("token_used"), dict)
        raw_tokens = data.get("token_used") if isinstance(data.get("token_used"), dict) else {}
        self._usage = {
            "day": data.get("day"),
            "rpd": data.get("rpd") if isinstance(data.get("rpd"), dict) else {},
            "rpm": data.get("rpm") if isinstance(data.get("rpm"), dict) else {},
            "daily": data.get("daily") if isinstance(data.get("daily"), dict) else {},
            # 生命周期累计 token：不随配额日清零，用于「总 Token 额度」剩余统计
            "token_used": {str(k): max(0, int(v or 0)) for k, v in raw_tokens.items()
                           if isinstance(v, (int, float)) or str(v).isdigit()},
        }

    # ---------------- 请求日志持久化 ----------------
    def _load_logs(self):
        try:
            if not self.log_path.exists():
                return
            raw_lines = self.log_path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            return
        entries = []
        for line in raw_lines[-LOG_FILE_MAX:]:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if isinstance(obj, dict) and "ts" in obj:
                obj.setdefault("lid", uuid.uuid4().hex[:10])
                entries.append(obj)
        for item in entries[-LOG_KEEP:]:
            self.logs.append(item)
        self._log_file_lines = len(raw_lines)

    def _seed_token_used_from_logs(self):
        """首次启用「总 Token 额度」时，从历史成功日志回填每个模型已消耗的 token。"""
        seeded = {}
        with self._lock:
            for item in self.logs:
                if int(item.get("code") or 0) != 200:
                    continue
                mid = str(item.get("model") or "").strip()
                tok = int(item.get("tokens") or 0)
                if not mid or tok <= 0:
                    continue
                seeded[mid] = seeded.get(mid, 0) + tok
            current = self._usage.setdefault("token_used", {})
            for mid, tok in seeded.items():
                current[mid] = max(int(current.get(mid) or 0), tok)
            self._token_usage_seeded = True
            self._persist_usage_locked()

    # ---------------- 累计用量账本（data/stats.json，跨日不清零） ----------------
    _TOTAL_KEYS = ("requests", "ok", "failovers", "prompt_tokens", "completion_tokens", "total_tokens")

    def _load_totals(self):
        data = self._read_json(self.stats_path, {})
        totals = data.get("totals") if isinstance(data, dict) else None
        if isinstance(totals, dict) and totals.get("seeded_at"):
            self._totals = {k: int(totals.get(k) or 0) for k in self._TOTAL_KEYS}
            self._totals["seeded_at"] = totals.get("seeded_at")
            return
        # 首次启用累计账本：从现有日志一次性回填，保证概览数字从历史记录续上
        self._totals = self._seed_totals_from_logs()
        self._persist_stats_locked()

    def _seed_totals_from_logs(self):
        totals = {k: 0 for k in self._TOTAL_KEYS}
        by_rid = {}
        for e in self.logs:
            rid = e.get("rid") or e.get("lid") or ""
            rec = by_rid.setdefault(rid, {"ok": False, "attempts": 0})
            rec["attempts"] += 1
            if e.get("code") != 200:
                continue
            rec["ok"] = True
            tok = int(e.get("tokens") or 0)
            if tok <= 0:
                continue
            u = e.get("usage") if isinstance(e.get("usage"), dict) else {}
            if not u:
                u = _extract_norm_usage(e.get("resp") or "")
            pt = int(u.get("prompt_tokens") or 0) if u else 0
            ct = int(u.get("completion_tokens") or 0) if u else 0
            if pt + ct <= 0:
                pt, ct = tok, 0
            tt = max(tok, pt + ct)
            totals["prompt_tokens"] += pt
            totals["completion_tokens"] += ct
            totals["total_tokens"] += tt
        for rec in by_rid.values():
            totals["requests"] += 1
            if rec["ok"]:
                totals["ok"] += 1
            totals["failovers"] += max(0, rec["attempts"] - 1)
        totals["seeded_at"] = time.time()
        return totals

    def _persist_stats_locked(self):
        try:
            self._atomic_write(self.stats_path, json.dumps({"totals": self._totals}, ensure_ascii=False))
        except Exception:
            pass

    def _add_usage_tokens_locked(self, usage):
        """只记 token（不重复计请求次数）：流式收尾拿到真实 usage 后调用。"""
        pt = int(usage.get("prompt_tokens") or 0)
        ct = int(usage.get("completion_tokens") or 0)
        tt = int(usage.get("total_tokens") or (pt + ct))
        daily = self._usage["daily"]
        daily["tokens"] = int(daily.get("tokens") or 0) + tt
        daily["prompt_tokens"] = int(daily.get("prompt_tokens") or 0) + pt
        daily["completion_tokens"] = int(daily.get("completion_tokens") or 0) + ct
        t = self._totals
        t["prompt_tokens"] = int(t.get("prompt_tokens") or 0) + pt
        t["completion_tokens"] = int(t.get("completion_tokens") or 0) + ct
        t["total_tokens"] = int(t.get("total_tokens") or 0) + tt
        self._persist_stats_locked()

    def get_totals(self):
        with self._lock:
            t = self._totals
            req = int(t.get("requests") or 0)
            ok = int(t.get("ok") or 0)
            return {"requests": req, "ok": ok, "fail": max(0, req - ok),
                    "failovers": int(t.get("failovers") or 0),
                    "prompt_tokens": int(t.get("prompt_tokens") or 0),
                    "completion_tokens": int(t.get("completion_tokens") or 0),
                    "total_tokens": int(t.get("total_tokens") or 0)}

    def _compact_log_file_locked(self):
        try:
            tmp = self.log_path.with_suffix(".jsonl.tmp")
            with open(tmp, "w", encoding="utf-8") as fh:
                for item in self.logs:
                    fh.write(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n")
            os.replace(tmp, self.log_path)
            self._log_file_lines = len(self.logs)
        except OSError:
            pass

    def _persist_log_locked(self, entry):
        try:
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            with open(self.log_path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")
            self._log_file_lines += 1
            if self._log_file_lines > LOG_FILE_MAX:
                self._compact_log_file_locked()
        except OSError:
            pass

    def _append_log(self, entry):
        with self._log_lock:
            self.logs.append(entry)
            self._persist_log_locked(entry)
        return entry

    def _atomic_write(self, path, text):
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, path)
        except Exception:
            pass

    def _persist_usage_locked(self):
        now = time.time()
        day = self._usage.get("day")
        merged_tokens = {str(k): int(v or 0) for k, v in (self._usage.get("token_used") or {}).items()}
        for mid, st in self._state.items():
            used = int(st.get("token_used") or 0)
            if used > 0:
                merged_tokens[mid] = used
        data = {
            "day": day,
            "rpd": {mid: int(st.get("rpd_used") or 0) for mid, st in self._state.items() if st.get("day") == day},
            "rpm": {mid: [t for t in list(st.get("rpm") or []) if now - t < 60]
                    for mid, st in self._state.items() if st.get("day") == day},
            "token_used": merged_tokens,
            "daily": self._usage.get("daily") or {},
        }
        self._usage["token_used"] = dict(merged_tokens)
        self._atomic_write(self.usage_path, json.dumps(data, ensure_ascii=False))

    def _day_key(self):
        offset = float(self.store.get_settings().get("day_offset_hours", -8.0))
        return time.strftime("%Y-%m-%d", time.gmtime(time.time() + offset * 3600))

    def _quota_window(self, now=None, settings=None):
        """当前配额日与下次刷新时间。默认偏移 -8 小时 → 每天 UTC 08:00（北京时间 16:00）换日。"""
        if now is None:
            now = time.time()
        if settings is None:
            settings = self.store.get_settings()
        try:
            offset = float(settings.get("day_offset_hours", -8.0))
        except (TypeError, ValueError):
            offset = -8.0
        shifted = now + offset * 3600.0
        day = time.strftime("%Y-%m-%d", time.gmtime(shifted))
        next_reset = (int(shifted // 86400) + 1) * 86400.0 - offset * 3600.0
        return day, next_reset, max(0.0, next_reset - now), offset

    def _ensure_day_locked(self, day):
        if self._usage.get("day") != day:
            keep_tokens = dict(self._usage.get("token_used") or {})
            self._usage = {"day": day, "rpd": {}, "rpm": {}, "daily": {}, "token_used": keep_tokens}
        daily = self._usage.get("daily")
        if not isinstance(daily, dict):
            daily = {}
        for key in ("requests", "ok", "tokens", "failovers", "prompt_tokens", "completion_tokens"):
            daily.setdefault(key, 0)
        self._usage["daily"] = daily

    # ---------------- 热重载 ----------------
    def reload(self):
        try:
            model_ids = {m["id"] for m in self.store.models_snapshot()}
        except Exception:
            return
        with self._lock:
            for mid in list(self._state.keys()):
                if mid not in model_ids:
                    self._state.pop(mid, None)
            for mid in list(self._cooldown.keys()):
                if mid not in model_ids:
                    self._cooldown.pop(mid, None)
        with self._rt_lock:
            self._rt.clear()

    # ---------------- 状态与限额 ----------------
    def _st_locked(self, mid, spec):
        now = time.time()
        day = self._day_key()
        self._ensure_day_locked(day)
        st = self._state.get(mid)
        if st is None:
            saved_rpm = self._usage.get("rpm", {}).get(mid) if self._usage.get("day") == day else None
            saved_rpd = self._usage.get("rpd", {}).get(mid, 0) if self._usage.get("day") == day else 0
            rpm = deque()
            if isinstance(saved_rpm, list):
                rpm = deque(float(t) for t in saved_rpm if isinstance(t, (int, float)) and 0 <= now - float(t) < 60)
            st = {"rpm": rpm, "tpm": deque(), "rpd_used": int(saved_rpd or 0), "day": day,
                  "inflight": 0, "lat": float(spec.get("latency") or 1.0), "last_used": 0.0,
                  "token_used": int((self._usage.get("token_used") or {}).get(mid) or 0)}
            self._state[mid] = st
        elif st.get("day") != day:
            st["day"] = day
            st["rpd_used"] = 0
            st["token_used"] = int((self._usage.get("token_used") or {}).get(mid) or 0)
            st["rpm"].clear()
            st["tpm"].clear()
            st["inflight"] = 0
        return st

    @staticmethod
    def _prune(st, now):
        q = st["rpm"]
        while q and q[0] <= now - 60:
            q.popleft()
        ev = st["tpm"]
        while ev and ev[0][0] <= now - 60:
            ev.popleft()

    @staticmethod
    def _rpm_effective(rpm, settings):
        """RPM 有效上限：默认预留 10% 安全余量（至少 1 个），设为 0% 则不预留。"""
        rpm = int(rpm or 0)
        if rpm <= 0:
            return 0
        try:
            pct = int(float(settings.get("rpm_margin_pct", 10)))
        except (TypeError, ValueError):
            pct = 10
        if pct <= 0:
            return rpm
        reserve = max(1, int(rpm * pct / 100.0))
        return max(1, rpm - reserve)

    def _model_wait_locked(self, mid, spec, est, now, settings=None):
        if settings is None:
            settings = self.store.get_settings()
        cd = self._cooldown.get(mid, 0)
        if cd > now:
            return cd - now
        st = self._st_locked(mid, spec)
        self._prune(st, now)
        rpd = int(spec.get("rpd") or 0)
        if rpd > 0 and st["rpd_used"] >= rpd:
            return 1e9
        quota = int(spec.get("token_quota") or 0)
        if quota > 0 and int(st.get("token_used") or 0) >= quota:
            return 1e9
        wait = 0.0
        rpm = int(spec.get("rpm") or 0)
        if rpm > 0:
            eff = self._rpm_effective(rpm, settings)
            if len(st["rpm"]) >= eff:
                excess = len(st["rpm"]) - eff + 1
                ts = st["rpm"][excess - 1]
                wait = max(wait, 60.0 - (now - ts) + 0.03)
        tpm = int(spec.get("tpm") or 0)
        if tpm > 0:
            used = sum(e[1] for e in st["tpm"])
            if used + est > tpm:
                if est > tpm:
                    return 1e9
                need = used + est - tpm
                acc = 0
                w_tpm = 1e9
                for ts, tok in st["tpm"]:
                    acc += tok
                    if acc >= need:
                        w_tpm = 60.0 - (now - ts) + 0.03
                        break
                if w_tpm >= 1e8:
                    return 1e9
                wait = max(wait, w_tpm)
        if st["inflight"] >= int(spec.get("max_inflight") or 4):
            wait = max(wait, 0.12)
        return wait

    def _reserve(self, mid, spec, est, settings=None):
        with self._lock:
            now = time.time()
            if self._model_wait_locked(mid, spec, est, now, settings) > 0:
                return None
            st = self._st_locked(mid, spec)
            st["rpm"].append(now)
            entry = [now, int(est)]
            st["tpm"].append(entry)
            st["inflight"] += 1
            st["rpd_used"] += 1
            st["last_used"] = now
            self._persist_usage_locked()
            return {"model": mid, "entry": entry, "est": int(est), "t0": now}

    @staticmethod
    def _token_quota_view(spec, st):
        """总 Token 额度视图：0 表示不设上限，剩余为 None 表示不限。"""
        quota = int(spec.get("token_quota") or 0)
        used = int((st or {}).get("token_used") or 0)
        return {
            "token_quota": quota,
            "token_used": used,
            "token_remaining": None if quota <= 0 else max(0, quota - used),
            "token_exhausted": bool(quota > 0 and used >= quota),
        }

    def _count_model_tokens_locked(self, mid, total):
        """累计单个模型的生命周期 token 用量（不随日切清零），用于总 Token 额度剩余统计。"""
        total = max(0, int(total or 0))
        if not mid or not total:
            return
        st = self._state.get(mid)
        if st is None:
            st = self._st_locked(mid, {"latency": 1.0})
        st["token_used"] = int(st.get("token_used") or 0) + total
        self._usage.setdefault("token_used", {})[mid] = st["token_used"]
        self._persist_usage_locked()

    def _commit(self, mid, spec, res, code, actual_tokens, elapsed):
        with self._lock:
            st = self._st_locked(mid, spec)
            st["inflight"] = max(0, st["inflight"] - 1)
            if actual_tokens:
                res["entry"][1] = max(int(actual_tokens), 1)
            if code == 200:
                if elapsed is not None:
                    st["lat"] = round(0.7 * float(st["lat"]) + 0.3 * float(elapsed), 3)
                self._count_model_tokens_locked(mid, actual_tokens)
            else:
                st["rpd_used"] = max(0, st["rpd_used"] - 1)
                # 失败请求没有真正消耗上游 TPM，撤销本地预占，避免失败重试把额度虚耗掉
                entry = (res or {}).get("entry")
                if entry is not None:
                    try:
                        st["tpm"].remove(entry)
                    except ValueError:
                        pass
            self._persist_usage_locked()

    def _mark_cooldown(self, mid, seconds):
        with self._lock:
            self._cooldown[mid] = time.time() + float(seconds)

    def _cooldown_seconds(self, code, raw, settings):
        if code == 429:
            text = bytes(raw).decode("utf-8", "ignore") if isinstance(raw, (bytes, bytearray)) else str(raw or "")
            cap = int(settings.get("rate_cooldown_max") or 90)
            m = _RESET_RE.search(text)
            if m:
                try:
                    tz = timezone.utc
                    if m.group(2):
                        sign = 1 if m.group(2)[0] == "+" else -1
                        hh, mm = int(m.group(2)[1:3]), int(m.group(2)[4:6])
                        tz = timezone(sign * timedelta(hours=hh, minutes=mm))
                    reset = datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S").replace(tzinfo=tz)
                    secs = (reset - datetime.now(timezone.utc)).total_seconds() + 2
                    if 0 < secs <= cap:
                        return secs
                except (ValueError, OverflowError):
                    pass
            m2 = _RETRY_RE.search(text)
            if m2:
                try:
                    secs = float(m2.group(1)) + 1.0
                    if 0 < secs <= cap:
                        return secs
                except (TypeError, ValueError):
                    pass
            return max(3, min(cap, 60 - int(time.time()) % 60 + 2))
        if code == 503:
            return max(1, int(settings.get("overload_cooldown") or 45))
        if isinstance(code, int) and 500 <= code < 600:
            return min(120, int(settings.get("cooldown") or 300))
        return int(settings.get("cooldown") or 300)

    # ---------------- 出口代理运行时 ----------------
    def _load_proxy_cache(self):
        data = self._read_json(self.proxy_cache_path, {})
        return data if isinstance(data, dict) else {}

    def _save_proxy_cache(self, pid, proxy):
        if not pid or pid == "__test__":
            return
        cache = self._load_proxy_cache()
        if cache.get(pid) == proxy:
            return
        cache[pid] = proxy
        self._atomic_write(self.proxy_cache_path, json.dumps(cache, ensure_ascii=False))

    def _auto_candidates(self, saved, fixed=""):
        """自动探测 = 只在「固定代理地址」与「直连」之间切换。

        候选最多两个：固定代理地址（已配置时）与直连（空串）。
        上次成功的出口排第一位（缓存里记的是 "" 或代理 URL，只认这两个之一），
        失败后自动换另一个；从未成功过时按「固定代理地址 → 直连」的顺序试。
        """
        fixed = _normalize_proxy(fixed)
        pair = [fixed, ""] if fixed else [""]
        if saved is None:
            return pair
        saved = _normalize_proxy(saved)
        if saved in pair:
            return [saved] + [p for p in pair if p != saved]
        return pair

    def _provider_effective_proxy(self, provider, settings):
        mode = provider.get("proxy") or "inherit"
        url = provider.get("proxy_url") or ""
        if mode == "inherit":
            mode = settings.get("proxy_mode") or "auto"
            url = settings.get("proxy_url") or ""
        elif mode == "auto":
            # 服务商级「自动探测」：固定地址优先用服务商自己的，未填则沿用全局固定地址
            url = provider.get("proxy_url") or settings.get("proxy_url") or ""
        if mode == "auto":
            return "auto", _normalize_proxy(url)
        if mode == "direct":
            return "direct", ""
        return "url", _normalize_proxy(url)

    def _build_rt(self, provider, settings):
        pid = provider.get("id") or "__test__"
        eff_mode, eff_url = self._provider_effective_proxy(provider, settings)
        sig = (pid, provider.get("type"), provider.get("base_url"), bool(provider.get("api_key")),
               provider.get("no_key"), provider.get("proxy"), provider.get("proxy_url"),
               eff_mode, eff_url, settings.get("proxy_mode"), settings.get("proxy_url"),
               json.dumps(provider.get("headers") or {}, sort_keys=True))
        with self._rt_lock:
            rt = self._rt.get(pid)
            if rt is not None and rt["sig"] == sig:
                return rt
            if eff_mode == "auto":
                # 没有缓存记录（None）与“上次直连成功”（""）要区分开
                saved = self._load_proxy_cache().get(pid) if pid != "__test__" else None
                cands = self._auto_candidates(saved, eff_url)
            elif eff_mode == "url":
                cands = [eff_url]
            else:
                cands = [""]
            rt = {"sig": sig, "mode": eff_mode, "cands": cands, "idx": 0,
                  "proxy": cands[0], "opener": _make_opener(cands[0]),
                  "alive_until": 0.0, "lock": threading.Lock()}
            self._rt[pid] = rt
            return rt

    def _probe(self, opener, provider, timeout):
        base = str(provider.get("base_url") or "").strip()

        def attempt(url):
            headers = dict(_auth_headers(provider))
            headers["Accept"] = "application/json"
            req = urllib.request.Request(url, headers=headers, method="GET")
            try:
                resp = opener.open(req, timeout=timeout)
                resp.read(64)
                resp.close()
                return True
            except urllib.error.HTTPError:
                return True  # 收到任意 HTTP 响应即证明网络可达
            except Exception:
                return False

        if base and attempt(base):
            return True
        list_url = provider_models_url(provider) if base else ""
        if list_url and list_url != base and attempt(list_url):
            return True
        return False

    def provider_alive(self, provider, settings):
        """检查服务商当前能否接单：返回 (ok, 说明)。出口探测结果按 probe_ttl 缓存。"""
        if not provider.get("enabled", True):
            return False, "服务商已停用"
        key = str(provider.get("api_key") or "")
        if not key and not provider.get("no_key"):
            return False, "未配置 API Key"
        rt = self._build_rt(provider, settings)
        now = time.time()
        ttl = float(settings.get("probe_ttl") or 0)
        if now < rt.get("alive_until", 0):
            return True, rt.get("proxy", "") or "direct"
        with rt["lock"]:
            if now < rt.get("alive_until", 0):
                return True, rt.get("proxy", "") or "direct"
            if now < rt.get("dead_until", 0):
                return False, "出口不可达"
            timeout = float(settings.get("probe_timeout") or 3.0)
            start = rt.get("idx", 0)
            for step in range(len(rt["cands"])):
                i = (start + step) % len(rt["cands"])
                opener = _make_opener(rt["cands"][i])
                if self._probe(opener, provider, timeout):
                    rt["idx"] = i
                    rt["proxy"] = rt["cands"][i]
                    rt["opener"] = opener
                    rt["alive_until"] = time.time() + ttl
                    if rt["mode"] == "auto":
                        self._save_proxy_cache(provider.get("id"), rt["proxy"])
                    return True, rt["proxy"] or "direct"
            rt["dead_until"] = time.time() + min(3.0, max(0.5, ttl or 1.0))
            return False, "出口不可达"

    def _extend_alive(self, provider, settings):
        pid = provider.get("id") or "__test__"
        with self._rt_lock:
            rt = self._rt.get(pid)
        if rt is not None:
            rt["alive_until"] = time.time() + float(settings.get("probe_ttl") or 0)
            rt["dead_until"] = 0.0

    def _rotate_proxy(self, provider, settings):
        """网络层失败时切到下一个候选出口；可用返回 True。"""
        rt = self._build_rt(provider, settings)
        with rt["lock"]:
            timeout = float(settings.get("probe_timeout") or 3.0)
            n = len(rt["cands"])
            if n <= 1:
                if self._probe(rt["opener"], provider, timeout):
                    rt["alive_until"] = time.time() + float(settings.get("probe_ttl") or 0)
                    return True
                return False
            start = rt.get("idx", 0)
            for step in range(1, n + 1):
                i = (start + step) % n
                opener = _make_opener(rt["cands"][i])
                if self._probe(opener, provider, timeout):
                    rt["idx"] = i
                    rt["proxy"] = rt["cands"][i]
                    rt["opener"] = opener
                    rt["alive_until"] = time.time() + float(settings.get("probe_ttl") or 0)
                    if rt["mode"] == "auto":
                        self._save_proxy_cache(provider.get("id"), rt["proxy"])
                    return True
            return False

    # ---------------- 请求构造与上游调用 ----------------
    def _timeout_for(self, spec, payload, settings):
        try:
            own = float(spec.get("timeout") or 0)
        except (TypeError, ValueError):
            own = 0
        if own > 0:
            return own
        base = float(settings.get("call_timeout") or 18)
        cap = float(settings.get("max_call_timeout") or 120)
        try:
            mt = float(payload.get("max_tokens") or 0)
        except (TypeError, ValueError):
            mt = 0
        if mt <= 300:
            return base
        return max(base, min(cap, 15.0 + mt / 60.0))

    def _call_model(self, provider, spec, payload, stream, settings):
        """调用上游：返回 (http_code, bytes | StreamBody)。网络层失败返回 code=0。"""
        ptype = provider.get("type") or "openai"
        rt = self._build_rt(provider, settings)
        opener = rt["opener"]
        timeout = self._timeout_for(spec, payload, settings)
        headers = {"Content-Type": "application/json"}
        headers.update(_auth_headers(provider))
        try:
            if ptype == "openai":
                body = {k: v for k, v in payload.items() if k not in _DROP_FIELDS}
                if _is_gemini_openai(provider):
                    body = _sanitize_gemini_openai_payload(body)
                body["model"] = spec["remote_name"]
                if stream:
                    body["stream"] = True
                    headers["Accept"] = "text/event-stream"
                else:
                    body.pop("stream", None)
                url = provider_chat_url(provider, spec["remote_name"])
                req = urllib.request.Request(url, data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
                                             headers=headers, method="POST")
                if stream:
                    try:
                        resp = opener.open(req, timeout=timeout)
                        ctype = (resp.headers.get("Content-Type") or "").lower()
                        if "text/event-stream" in ctype:
                            return 200, StreamBody(resp=resp)
                        data = resp.read()
                        resp.close()
                        return 200, data
                    except urllib.error.HTTPError as exc:
                        return exc.code, _safe_read(exc)
                resp = opener.open(req, timeout=timeout)
                data = resp.read()
                resp.close()
                return resp.status, data
            if ptype == "anthropic":
                body = _to_anthropic_payload(payload, spec["remote_name"])
            elif ptype == "gemini":
                body = _to_gemini_payload(payload, spec["remote_name"])
            else:
                body = dict(payload)
                body["model"] = spec["remote_name"]
            url = provider_chat_url(provider, spec["remote_name"])
            req = urllib.request.Request(url, data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
                                         headers=headers, method="POST")
            resp = opener.open(req, timeout=timeout)
            data = resp.read()
            resp.close()
            return resp.status, data
        except urllib.error.HTTPError as exc:
            return exc.code, _safe_read(exc)
        except Exception as exc:
            return 0, _err_bytes("network error: %s" % exc, etype="network_error")

    # ---------------- 选模型 ----------------
    def _score_components(self, spec, st, now, settings):
        """按当前调度设置计算单个模型的得分与各项扣分（_pick 与策略预览共用同一套公式）。"""
        priority = float(spec.get("priority") or 0)
        rpm = int(spec.get("rpm") or 0)
        tpm = int(spec.get("tpm") or 0)
        inflight = int(st.get("inflight") or 0)
        inflight_max = max(1, int(spec.get("max_inflight") or 4))
        tpm_used = int(sum(e[1] for e in st["tpm"]))
        eff = self._rpm_effective(rpm, settings) if rpm > 0 else 0
        rpm_used = len(st["rpm"])
        rpm_ratio = (rpm_used / float(eff)) if rpm > 0 and eff > 0 else 0.0
        tpm_ratio = (tpm_used / float(tpm)) if tpm > 0 else 0.0
        inflight_ratio = inflight / float(inflight_max)
        lat = float(st.get("lat") or 0.0)
        recent = bool(st.get("last_used") and (now - st["last_used"]) < 0.05)
        w_rpm = float(settings.get("w_rpm", 8.0))
        w_tpm = float(settings.get("w_tpm", 4.0))
        w_inflight = float(settings.get("w_inflight", 2.0))
        w_latency = float(settings.get("w_latency", 5.0))
        w_recent = float(settings.get("w_recent", 1.0))
        penalties = {"rpm": w_rpm * rpm_ratio, "tpm": w_tpm * tpm_ratio,
                     "inflight": w_inflight * inflight_ratio, "latency": w_latency * lat,
                     "recent": w_recent if recent else 0.0}
        penalty_total = sum(penalties.values())
        mode = str(settings.get("sched_mode") or "score")
        applied = mode != "priority"
        score = priority - penalty_total if applied else priority
        return {"priority": priority, "score": score, "penalty_applied": applied,
                "penalties": penalties, "penalty_total": penalty_total if applied else 0.0,
                "rpm_used": rpm_used, "rpm_limit": rpm, "rpm_eff": eff, "rpm_ratio": rpm_ratio,
                "tpm_used": tpm_used, "tpm_limit": tpm, "tpm_ratio": tpm_ratio,
                "inflight": inflight, "max_inflight": inflight_max,
                "latency_sec": lat, "recent_used": recent}

    def _cat_settings(self, settings, category=None):
        """把某类别的独立调度策略覆盖到全局设置上，返回供评分 / 等待 / 预留复用的设置副本。"""
        merged = dict(settings or {})
        merged.update(category_strategy(settings or {}, category))
        return merged

    def _pick(self, exclude, blocked_providers, est, prefer, candidates, settings):
        with self._lock:
            now = time.time()
            strat_cache = {}

            def _cs(spec):
                cat = int(spec.get("category") or DEFAULT_MODEL_CATEGORY)
                if cat not in strat_cache:
                    strat_cache[cat] = self._cat_settings(settings, cat)
                return strat_cache[cat]

            if prefer and prefer in candidates and prefer not in exclude:
                spec = candidates[prefer]
                if spec.get("provider_id") not in blocked_providers and \
                        self._model_wait_locked(prefer, spec, est, now, _cs(spec)) <= 0:
                    return prefer, 0.0
            best, best_score, min_wait = None, -1e18, 1e9
            for mid, spec in candidates.items():
                pid = spec.get("provider_id")
                if mid in exclude or pid in blocked_providers:
                    continue
                st = self._st_locked(mid, spec)
                cs = _cs(spec)
                w = self._model_wait_locked(mid, spec, est, now, cs)
                if w <= 0:
                    self._prune(st, now)
                    score = self._score_components(spec, st, now, cs)["score"]
                    if score > best_score:
                        best, best_score = mid, score
                elif w < min_wait:
                    min_wait = w
            return best, min_wait

    # ---------------- AI 智能调度（指挥官模型选模） ----------------
    AI_DEFAULT_GOAL = ("综合任务类型、回答质量、响应速度与实时额度，选出最合适的模型；"
                       "额度、RPM、TPM 或并发紧张的模型尽量避开，把请求均衡分摊到能力匹配的模型上。")

    AI_SYSTEM_PROMPT = (
        "你是本地 AI 模型调度器 ROUTE DECK 的「调度指挥官」。你的唯一任务是：根据本次请求与候选模型的实时额度/负载，"
        "从【可接单候选模型】里选出最适合处理本次请求的一个模型。\n"
        "决策规则：\n"
        "1. 只能选择候选列表里出现的模型，必须原样输出它的 id，禁止编造或选择列表外的模型。\n"
        "2. 先看任务类型/复杂度与模型名称、标签是否匹配：代码、复杂推理、长文写作优先能力更强的模型；"
        "简单问答、分类、抽取、改写等优先轻量快速且额度充足的模型；需要工具调用时只考虑支持工具的候选。\n"
        "3. 再看实时配额与负载：rpd_remaining 少（尤其接近 0）、rpm_used 接近 rpm_limit、tpm_used 接近 tpm_limit、"
        "inflight 接近 max_inflight、latency_ms 高的模型应尽量避开；优先选择额度充裕、当前并发低且能力匹配的模型，实现负载均衡。"
        "0 表示该项不限。\n"
        "4. 若给出了【调度目标】，以调度目标为最高优先级，但仍只能在候选列表内选择。\n"
        "5. 只输出一行合法 JSON，不要 markdown 代码块、不要解释、不要输出其它任何文字：\n"
        '{"model":"候选模型id","reason":"不超过40字的中文理由"}'
    )

    _AI_UNSUITABLE_RE = re.compile(
    r"(ocr|embed|rerank|tts|asr|whisper|speech|audio|image|video|flux|kolors|stable|diffusion|"
    r"translate|translation|翻译|(^|[-_/])mt([-_]|$))", re.I)
    _AI_HEAVY_REASON_RE = re.compile(r"((^|[-_/])r1([-_]|$)|glm-z1|-z1-|reasoner|thinking|深度思考|深度推理)", re.I)

    @staticmethod
    def _ai_is_siliconflow(provider):
        if not isinstance(provider, dict):
            return False
        text = "%s %s" % (provider.get("name") or "", provider.get("base_url") or "")
        return bool(re.search(r"硅基|siliconflow|silicon", text, re.I))

    @classmethod
    def _ai_model_flags(cls, spec, provider):
        """给 UI 标注：是否硅基流动模型、是否适合当指挥、是否推荐（硅基流动的轻量对话模型）。"""
        text = "%s %s %s" % (spec.get("id") or "", " ".join(str(t) for t in (spec.get("tags") or [])),
                             spec.get("note") or "")
        enabled = bool(spec.get("enabled"))
        provider_ok = bool(provider and provider.get("enabled"))
        unsuitable = bool(cls._AI_UNSUITABLE_RE.search(text))
        heavy_reason = bool(cls._AI_HEAVY_REASON_RE.search(text))
        sf = cls._ai_is_siliconflow(provider)
        eligible = enabled and provider_ok and not unsuitable
        recommended = eligible and sf and not heavy_reason
        return {"ai_siliconflow": sf, "ai_commander_eligible": eligible, "ai_recommended": recommended}

    @staticmethod
    def _ai_text_of_content(content):
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            parts = []
            for item in content:
                if isinstance(item, str):
                    parts.append(item)
                elif isinstance(item, dict):
                    if isinstance(item.get("text"), str):
                        parts.append(item["text"])
                    elif item.get("type") in ("image_url", "image", "input_image"):
                        parts.append("[图片]")
                    elif item.get("type") in ("input_audio", "audio"):
                        parts.append("[音频]")
                    elif item.get("type") in ("file", "input_file"):
                        parts.append("[文件]")
            return " ".join(parts)
        return ""

    def _ai_brief_payload(self, payload, est):
        """提取用于指挥决策的请求摘要：尽量短，只保留任务判断必需的信息，降低指挥模型延迟与 token 消耗。"""
        msgs = payload.get("messages") if isinstance(payload, dict) else None
        snippets = []
        last_user = ""
        if isinstance(msgs, list):
            for m in msgs[-8:]:
                if not isinstance(m, dict):
                    continue
                role = str(m.get("role") or "user")
                text = self._ai_text_of_content(m.get("content")).strip()
                if not text:
                    continue
                if role == "user":
                    last_user = text
                if role in ("system", "user", "assistant"):
                    snippets.append("%s: %s" % (role, text[:220] + ("…" if len(text) > 220 else "")))
        if not last_user and snippets:
            last_user = snippets[-1][:1200]
        if len(last_user) > 1400:
            last_user = last_user[:1400] + "…"
        if len(snippets) > 6:
            snippets = snippets[-6:]
        tools = []
        if isinstance(payload, dict) and isinstance(payload.get("tools"), list):
            for t in payload["tools"]:
                if isinstance(t, dict):
                    fn = t.get("function") if isinstance(t.get("function"), dict) else t
                    name = fn.get("name") if isinstance(fn, dict) else ""
                    if name:
                        tools.append(str(name)[:40])
        brief = {
            "last_user": last_user or "（无文本内容，请结合上下文判断）",
            "context": snippets,
            "needs_tools": bool(tools),
            "tool_names": tools[:8],
            "est_tokens": int(est or 0),
            "stream": bool(payload.get("stream")) if isinstance(payload, dict) else False,
        }
        return brief

    def _ai_ready_candidates(self, candidates, exclude, blocked, est, settings, now=None):
        """返回此刻真正可接单的候选模型快照（已通过冷却/RPD/RPM/TPM/并发闸门），供指挥模型参考。"""
        if now is None:
            now = time.time()
        ready = []
        with self._lock:
            for mid, spec in candidates.items():
                if mid in exclude or spec.get("provider_id") in blocked:
                    continue
                cs = self._cat_settings(settings, spec.get("category"))
                st = self._st_locked(mid, spec)
                self._prune(st, now)
                if self._model_wait_locked(mid, spec, est, now, cs) > 0:
                    continue
                comp = self._score_components(spec, st, now, cs)
                rpd_limit = int(spec.get("rpd") or 0)
                rpd_used = int(st.get("rpd_used") or 0)
                ready.append({
                    "id": mid,
                    "name": (spec.get("display_name") or mid)[:60],
                    "tags": [str(t)[:16] for t in (spec.get("tags") or [])[:5]],
                    "note": str(spec.get("note") or "")[:90],
                    "tools": bool(spec.get("tools", True)),
                    "priority": round(comp["priority"], 2),
                    "score": round(comp["score"], 3),
                    "provider": spec.get("provider_id") or "",
                    "rpm_used": comp["rpm_used"], "rpm_limit": comp["rpm_limit"], "rpm_eff": comp["rpm_eff"],
                    "tpm_used": comp["tpm_used"], "tpm_limit": comp["tpm_limit"],
                    "rpd_used": rpd_used, "rpd_limit": rpd_limit,
                    "rpd_remaining": None if rpd_limit <= 0 else max(0, rpd_limit - rpd_used),
                    "inflight": comp["inflight"], "max_inflight": comp["max_inflight"],
                    "latency_ms": int(round(comp["latency_sec"] * 1000)),
                })
        ready.sort(key=lambda r: (-r["score"], -r["priority"], r["id"]))
        return ready

    def _ai_prompt(self, brief, ready, goal):
        compact = []
        for r in ready:
            compact.append({
                "id": r["id"], "name": r["name"], "tags": r["tags"],
                "provider": r["provider"], "priority": r["priority"],
                "rpm_used": r["rpm_used"], "rpm_limit": r["rpm_limit"], "rpm_eff": r["rpm_eff"],
                "tpm_used": r["tpm_used"], "tpm_limit": r["tpm_limit"],
                "rpd_used": r["rpd_used"], "rpd_limit": r["rpd_limit"], "rpd_remaining": r["rpd_remaining"],
                "inflight": r["inflight"], "max_inflight": r["max_inflight"],
                "latency_ms": r["latency_ms"],
            })
            if r.get("note"):
                compact[-1]["note"] = r["note"]
        goal_text = (goal or "").strip() or self.AI_DEFAULT_GOAL
        user_msg = (
            "【调度目标】\n" + goal_text + "\n\n"
            "【本次请求摘要】\n" + json.dumps(brief, ensure_ascii=False, separators=(",", ":")) + "\n\n"
            "【可接单候选模型】\n" + json.dumps(compact, ensure_ascii=False, separators=(",", ":")) + "\n\n"
            "请只返回一行 JSON：{\"model\":\"候选模型id\",\"reason\":\"不超过40字的中文理由\"}"
        )
        return [
            {"role": "system", "content": self.AI_SYSTEM_PROMPT},
            {"role": "user", "content": user_msg},
        ]

    @staticmethod
    def _parse_ai_decision(text, ready):
        """从指挥模型回复中解析 {model, reason}，并把模型名归一化为候选列表内的 id。
        解析失败或候选外模型一律返回 None（调用方会尝试下一个指挥官或回退综合评分）。"""
        raw_text = str(text or "")
        if not raw_text.strip():
            return None
        cleaned = re.sub(r"<think>[\s\S]*?</think>", "", raw_text, flags=re.I).strip()
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.I).strip()
        obj = None
        try:
            obj = json.loads(cleaned)
        except Exception:
            m = re.search(r"\{[\s\S]*\}", cleaned)
            if m:
                try:
                    obj = json.loads(m.group(0))
                except Exception:
                    obj = None
        by_key = {}
        for r in ready:
            for key in (r["id"], r["name"]):
                if key:
                    by_key.setdefault(str(key).strip().lower(), r["id"])
        if isinstance(obj, dict):
            raw_pick = obj.get("model") or obj.get("model_id") or obj.get("id") or obj.get("choice") or obj.get("selected")
            reason = obj.get("reason") or obj.get("why") or obj.get("explanation") or ""
        else:
            raw_pick = None
            reason = ""
            mm = re.search(r'"model(?:_id)?"\s*:\s*"([^"]+)"', cleaned)
            if mm:
                raw_pick = mm.group(1)
        if raw_pick is not None:
            key = str(raw_pick).strip().strip('"\'`').lower()
            if key in by_key:
                return {"model": by_key[key], "reason": str(reason or "").strip()[:120]}
            # 去掉 models/ 前缀等常见包装后再匹配
            key2 = key.replace("models/", "", 1)
            if key2 in by_key:
                return {"model": by_key[key2], "reason": str(reason or "").strip()[:120]}
        # 兜底：文本中明确出现唯一候选 id（兼容小模型不按格式输出）
        hits = []
        low = cleaned.lower()
        for r in ready:
            tok = str(r["id"]).lower()
            if tok and re.search(r"(?<![A-Za-z0-9._\-])" + re.escape(tok) + r"(?![A-Za-z0-9._\-])", low):
                hits.append(r["id"])
        if len(hits) == 1:
            return {"model": hits[0], "reason": str(reason or "").strip()[:120]}
        return None

    def _ai_commander_pool(self, stg, models_all, providers_all, settings):
        """按配置顺序整理可用的指挥模型，并把当前可接单/负载更低的排在前面。"""
        ids = []
        for mid in (stg.get("ai_commander_models") or []):
            mid = str(mid or "").strip()
            if mid and mid not in ids:
                ids.append(mid)
        pool = []
        now = time.time()
        with self._lock:
            for order, mid in enumerate(ids):
                spec = models_all.get(mid)
                if not spec or not spec.get("enabled"):
                    continue
                provider = providers_all.get(spec.get("provider_id")) or {}
                if not provider or not provider.get("enabled"):
                    continue
                cs = self._cat_settings(settings, spec.get("category"))
                st = self._st_locked(mid, spec)
                self._prune(st, now)
                wait = self._model_wait_locked(mid, spec, 120, now, cs)
                comp = self._score_components(spec, st, now, cs)
                h = self._cmd_health.get(mid) or {}
                base_lat = float(h.get("lat") if h.get("lat") else (spec.get("latency") or 1.0))
                health_lat = max(0.05, base_lat + min(30.0, int(h.get("fails") or 0) * 3.0))
                pool.append({"id": mid, "spec": spec, "provider": provider, "wait": wait,
                             "score": comp["score"], "order": order, "health_lat": health_lat})
        out = []
        for item in pool:
            ok, _info = self.provider_alive(item["provider"], settings)
            if not ok:
                continue
            out.append(item)
        ready = [x for x in out if x["wait"] <= 0]
        not_ready = [x for x in out if x["wait"] > 0]
        # 优先挑近期响应最快且稳定的指挥官；延迟相近时再按模型实时评分与配置顺序
        ready.sort(key=lambda x: (round(x["health_lat"], 3), -x["score"], x["order"]))
        not_ready.sort(key=lambda x: (x["wait"], round(x["health_lat"], 3), x["order"]))
        return ready + not_ready

    def _cmd_record(self, mid, ok, elapsed, timeout_s=6.0):
        """记录指挥模型调用健康度：成功更新延迟 EWMA 并清零连续失败；失败累计惩罚。"""
        with self._lock:
            h = self._cmd_health.setdefault(str(mid), {"lat": None, "fails": 0, "ok": 0, "fail": 0})
            if ok:
                prev = h.get("lat")
                h["lat"] = round((0.6 * float(prev) + 0.4 * float(elapsed)), 3) if prev else round(float(elapsed), 3)
                h["fails"] = 0
                h["ok"] = int(h.get("ok") or 0) + 1
            else:
                h["fails"] = int(h.get("fails") or 0) + 1
                h["fail"] = int(h.get("fail") or 0) + 1
                if elapsed >= float(timeout_s) * 0.85:
                    # 超时通常最慢：把延迟基线抬高，避免下一次又先撞上同一个慢指挥官
                    h["lat"] = round(max(float(h.get("lat") or 0), float(timeout_s)), 3)

    def _ensure_ai_stats_day_locked(self):
        day = self._day_key()
        if self._ai_stats.get("day") != day:
            self._ai_stats = {"day": day, "calls": 0, "ok": 0, "direct": 0, "fallback": 0,
                              "tokens": 0, "ms_total": 0}
        return day

    def _ai_record(self, category, info):
        try:
            day = self._day_key()
        except Exception:
            day = None
        now = time.time()
        record = {
            "ts": round(now, 3), "time": time.strftime("%H:%M:%S", time.localtime(now)),
            "category": int(category),
            "ok": bool(info.get("ok")),
            "direct": bool(info.get("direct")),
            "fallback": bool(info.get("fallback")),
            "pick": info.get("pick") or "",
            "pick_name": info.get("pick_name") or "",
            "commander": info.get("commander") or "",
            "commander_name": info.get("commander_name") or "",
            "reason": str(info.get("reason") or "")[:160],
            "error": str(info.get("error") or "")[:180],
            "ms": int(info.get("ms") or 0),
            "tokens": int(info.get("tokens") or 0),
            "tried": int(info.get("tried") or 0),
        }
        with self._lock:
            self._ai_last[str(category)] = record
            if self._ai_stats.get("day") != day:
                self._ai_stats = {"day": day, "calls": 0, "ok": 0, "direct": 0, "fallback": 0,
                                  "tokens": 0, "ms_total": 0}
            st = self._ai_stats
            st["tokens"] = int(st.get("tokens") or 0) + record["tokens"]
            st["ms_total"] = int(st.get("ms_total") or 0) + record["ms"]
            if record["direct"]:
                st["direct"] = int(st.get("direct") or 0) + 1
                st["ok"] = int(st.get("ok") or 0) + 1
            elif record["ok"]:
                st["ok"] = int(st.get("ok") or 0) + 1
            elif record["fallback"]:
                st["fallback"] = int(st.get("fallback") or 0) + 1

    def _ai_stats_public(self):
        with self._lock:
            st = dict(self._ai_stats)
            try:
                day = self._day_key()
            except Exception:
                day = st.get("day")
            if st.get("day") != day:
                st = {"day": day, "calls": 0, "ok": 0, "direct": 0, "fallback": 0,
                      "tokens": 0, "ms_total": 0}
            calls = int(st.get("calls") or 0)
            st["avg_ms"] = int(st["ms_total"] / calls) if calls > 0 else 0
            return st

    def _ai_decide(self, category, stg, payload, candidates, exclude, blocked, est, settings,
                   providers_all, models_all):
        """AI 智能选模：硬约束（可接单/能力/冷却/额度）先过滤，再让指挥官模型从候选中选一个。
        任何失败都返回 ok=False（调用方回退综合评分），绝不阻断主请求。

        返回值：{ok, pick, pick_name, commander, commander_name, reason, direct, fallback, error, ms, tokens, tried}
        """
        t0 = time.time()
        ready = self._ai_ready_candidates(candidates, exclude, blocked, est, settings)
        if not ready:
            return {"ok": False, "fallback": False, "pick": "", "error": "当前没有可接单的候选模型",
                    "tried": 0, "ms": 0, "tokens": 0}
        if len(ready) == 1:
            r = ready[0]
            info = {"ok": True, "direct": True, "pick": r["id"], "pick_name": r["name"],
                    "reason": "仅 1 个可接单模型，直接选择", "commander": "", "commander_name": "",
                    "fallback": False, "error": "", "tried": 0,
                    "ms": int((time.time() - t0) * 1000), "tokens": 0}
            self._ai_record(category, info)
            return info

        commanders = self._ai_commander_pool(stg, models_all, providers_all, settings)
        if not commanders:
            info = {"ok": False, "fallback": True, "pick": "", "error": "未配置可用的 AI 指挥模型（或全部已停用/冷却/额度用尽）",
                    "direct": False, "tried": 0, "ms": int((time.time() - t0) * 1000), "tokens": 0}
            self._ai_record(category, info)
            return info

        brief = self._ai_brief_payload(payload, est)
        messages = self._ai_prompt(brief, ready, stg.get("ai_goal") or "")
        cmd_payload = {"messages": messages, "temperature": 0, "max_tokens": 220, "stream": False}
        cmd_est = max(80, estimate_tokens(cmd_payload))
        timeout_s = int(stg.get("ai_timeout_s") or 6)
        ready_ids = {r["id"]: r for r in ready}
        errors = []
        tried = 0
        total_tokens = 0
        last_err = ""

        for item in commanders:
            cmid = item["id"]
            cspec = item["spec"]
            cprovider = item["provider"]
            cname = cspec.get("display_name") or cmid
            csettings = self._cat_settings(settings, cspec.get("category"))
            res = self._reserve(cmid, cspec, cmd_est, csettings)
            if not res:
                errors.append("%s: 当前不可接单" % cmid)
                continue
            tried += 1
            with self._lock:
                self._ensure_ai_stats_day_locked()
                self._ai_stats["calls"] = int(self._ai_stats.get("calls") or 0) + 1
            call_spec = dict(cspec)
            call_spec["timeout"] = timeout_s
            tc = time.time()
            code, raw = self._call_model(cprovider, call_spec, cmd_payload, False, settings)
            dt = time.time() - tc
            if code != 200:
                self._cmd_record(cmid, False, dt, timeout_s)
                self._commit(cmid, cspec, res, code, None, dt)
                if code == 0:
                    self._mark_cooldown(cmid, int(settings.get("net_cooldown") or 30))
                elif code in (401, 403, 429, 503) or 500 <= code < 600:
                    self._mark_cooldown(cmid, self._cooldown_seconds(code, raw, csettings))
                try:
                    emsg = extract_error(raw)[:100]
                except Exception:
                    emsg = ""
                errors.append("%s: HTTP %s %s" % (cmid, code, emsg))
                last_err = errors[-1]
                continue
            norm = normalize_ok(cprovider.get("type") or "openai", raw, cmid)
            text, raw_usage = _extract_completion(norm)
            usage = _extract_norm_usage(norm) or _fallback_usage(cmd_est, text)
            actual = int(usage.get("total_tokens") or 0)
            total_tokens += actual
            self._commit(cmid, cspec, res, 200, actual, dt)
            self._extend_alive(cprovider, settings)
            parsed = self._parse_ai_decision(text, ready)
            if parsed and parsed.get("model") in ready_ids:
                self._cmd_record(cmid, True, dt, timeout_s)
                pick = parsed["model"]
                info = {"ok": True, "direct": False, "pick": pick,
                        "pick_name": ready_ids[pick]["name"],
                        "reason": (parsed.get("reason") or "指挥官模型选择").strip()[:120],
                        "commander": cmid, "commander_name": cname,
                        "fallback": False, "error": "", "tried": tried,
                        "ms": int((time.time() - t0) * 1000), "tokens": total_tokens}
                self._ai_record(category, info)
                return info
            # 模型正常返回但格式/候选不合法：不冷却，直接尝试下一个指挥官
            self._cmd_record(cmid, False, dt, timeout_s)
            last_err = "%s: 输出不符合要求（未返回候选内的合法 JSON）" % cmid
            errors.append(last_err)

        info = {"ok": False, "fallback": True, "pick": "", "direct": False,
                "error": (last_err or (errors[-1] if errors else "AI 指挥官决策失败"))[:180],
                "detail": "；".join(errors)[:300], "tried": tried,
                "ms": int((time.time() - t0) * 1000), "tokens": total_tokens}
        self._ai_record(category, info)
        return info

    @staticmethod
    def _ai_public_decision(dec):
        if not dec:
            return None
        keys = ("ok", "direct", "fallback", "pick", "pick_name", "commander", "commander_name",
                "reason", "error", "ms", "tokens", "tried")
        return {k: dec.get(k) for k in keys if k in dec}

    # ---------------- 主调度入口 ----------------
    def _make_log_entry(self, rid, kind, model, pid, pname, code, dt, tokens, stream, note,
                        req=None, resp=None):
        now = time.time()
        entry = {"lid": uuid.uuid4().hex[:10], "ts": round(now, 3), "time": time.strftime("%H:%M:%S", time.localtime(now)),
                 "rid": rid, "kind": kind, "model": model or "-", "provider": pid or "-",
                 "provider_name": pname or "-", "code": int(code), "ms": int(dt * 1000),
                 "tokens": int(tokens or 0), "stream": bool(stream), "note": (note or "")[:240],
                 "req": "", "req_trunc": False, "resp": "", "resp_trunc": False, "resp_chars": 0}
        if req is not None:
            entry["req"], entry["req_trunc"] = _clip_log_text(req, MAX_LOG_REQ_CHARS)
        if resp is not None:
            entry["resp"], entry["resp_trunc"], entry["resp_chars"] = _log_resp_fields(resp)
        return entry

    def _log(self, rid, kind, model, pid, pname, code, dt, tokens, stream, note, req=None, resp=None):
        entry = self._make_log_entry(rid, kind, model, pid, pname, code, dt, tokens, stream, note,
                                     req=req, resp=resp)
        return self._append_log(entry)

    def _apply_stream_usage(self, entry, usage, account):
        """流式收尾时把上游返回的真实 usage 写回日志，并补记每日用量、累计账本与 TPM 账本。"""
        total = int(usage.get("total_tokens") or 0)
        if total <= 0:
            return
        entry["tokens"] = total
        entry["usage"] = {"prompt_tokens": int(usage.get("prompt_tokens") or 0),
                          "completion_tokens": int(usage.get("completion_tokens") or 0),
                          "total_tokens": total}
        if usage.get("estimated"):
            entry["tokens_estimated"] = True
        if not account:
            return
        mid = account.get("mid")
        spec = account.get("spec")
        res = account.get("res")
        with self._lock:
            try:
                self._ensure_day_locked(self._day_key())
                self._add_usage_tokens_locked(entry["usage"])
                # 请求开始时按预估 tokens 占的 TPM 账本，拿到真实值后回填为该条目的实际总量
                if isinstance(res, dict) and isinstance(res.get("entry"), list):
                    res["entry"][1] = max(total, 1)
                # 流式：真实 usage 到流末尾才拿到，在这里补记该模型的生命周期 token；
                # 回调只会执行一次，token_counted 防止同一条流重复累计。
                if not account.get("token_counted"):
                    self._count_model_tokens_locked(mid, total)
                    account["token_counted"] = True
                self._persist_usage_locked()
            except Exception:
                pass

    def _finish_stream_log(self, entry, raw_bytes, total_bytes, generation=None, completed=True,
                           tail_bytes=b"", account=None):
        if account is not None:
            usage = _extract_stream_usage(tail_bytes) or _extract_stream_usage(raw_bytes)
            if not usage:
                # 上游未回 usage：用预估 tokens + 流式正文估算兜底，保证每条成功对话都带 token 数
                comp_text = _extract_stream_text(raw_bytes) or _extract_stream_text(tail_bytes)
                usage = _fallback_usage(account.get("est") or 0, comp_text)
            self._apply_stream_usage(entry, usage, account)
        text = raw_bytes.decode("utf-8", "replace")
        clipped, trunc = _clip_log_text(text, MAX_LOG_RESP_CHARS)
        entry["resp"] = clipped
        entry["resp_trunc"] = bool(trunc)
        entry["resp_chars"] = len(raw_bytes) if len(raw_bytes) == total_bytes else int(total_bytes)
        # 流式内容超过采集上限时，即便字符数未超也要标注截断
        if total_bytes > len(raw_bytes):
            entry["resp_trunc"] = True
            if not clipped.endswith("字符）"):
                entry["resp"] += "\n…（内容过长，已截断；完整共约 %d 字节）" % int(total_bytes)
        if not completed:
            note = str(entry.get("note") or "")
            if "客户端中断" not in note:
                entry["note"] = (note + "（客户端中断，返回内容可能不完整）")[:240]
        # 代次校验与写回必须在同一把锁内完成：若流传输期间日志被清空过，
        # 这条旧流日志就不再写回，避免"清空后又被复活一条"。
        with self._log_lock:
            if generation is not None and generation != self._log_generation:
                return
            self.logs.append(entry)
            self._persist_log_locked(entry)

    def _add_daily(self, ok, tokens, failovers, prompt_tokens=0, completion_tokens=0):
        with self._lock:
            day = self._day_key()
            self._ensure_day_locked(day)
            daily = self._usage["daily"]
            pt = int(prompt_tokens or 0)
            ct = int(completion_tokens or 0)
            tt = int(tokens or 0)
            if tt <= 0 and (pt or ct):
                tt = pt + ct
            fo = max(0, int(failovers or 0))
            daily["requests"] = int(daily.get("requests") or 0) + 1
            if ok:
                daily["ok"] = int(daily.get("ok") or 0) + 1
            daily["tokens"] = int(daily.get("tokens") or 0) + tt
            daily["prompt_tokens"] = int(daily.get("prompt_tokens") or 0) + pt
            daily["completion_tokens"] = int(daily.get("completion_tokens") or 0) + ct
            daily["failovers"] = int(daily.get("failovers") or 0) + fo
            t = self._totals
            t["requests"] = int(t.get("requests") or 0) + 1
            if ok:
                t["ok"] = int(t.get("ok") or 0) + 1
            t["prompt_tokens"] = int(t.get("prompt_tokens") or 0) + pt
            t["completion_tokens"] = int(t.get("completion_tokens") or 0) + ct
            t["total_tokens"] = int(t.get("total_tokens") or 0) + tt
            t["failovers"] = int(t.get("failovers") or 0) + fo
            self._persist_stats_locked()
            self._persist_usage_locked()

    def _meta(self, rid, model, pid, attempts, tokens, t_start, stream,
              trace=None, requested=None, strict=False):
        meta = {"request_id": rid, "model": model or "none", "provider": pid or "none",
                "attempts": int(attempts), "tokens": int(tokens or 0),
                "elapsed_ms": int((time.time() - t_start) * 1000), "stream": bool(stream)}
        if requested is not None:
            meta["requested"] = str(requested or "auto")
        if trace is not None:
            meta["trace"] = list(trace)
        if strict:
            meta["strict"] = True
        return meta

    @staticmethod
    def _trace_reason(code, raw):
        if code == 0:
            return "网络失败"
        if code in (400, 422):
            return "请求参数被拒"
        if code in (401, 403):
            return "密钥或权限异常"
        if code == 429:
            return "429 限流"
        if code == 503:
            return "503 过载"
        return "上游异常（%s）" % code

    def _trace_item(self, pick, spec, code, dt, raw):
        """记录一次上游尝试，供前端展示「所选 / 实际」不一致的具体原因。"""
        ok = int(code) == 200
        item = {"model": pick, "name": spec.get("display_name") or pick,
                "code": int(code or 0), "ok": ok, "ms": int(max(0.0, dt) * 1000)}
        if not ok:
            item["reason"] = self._trace_reason(code, raw)
            try:
                item["detail"] = extract_error(raw)[:160]
            except Exception:
                item["detail"] = ""
        return item

    def _finish_error(self, rid, kind, code, raw, pick, pid, pname, attempts, t_start, stream, settings,
                      trace=None, requested=None, strict=False):
        """把上游最后一次错误包装成统一 OpenAI 错误格式，并记账。"""
        msg = extract_error(raw)
        etype = "upstream_error"
        if not strict and code in (400, 422) and _is_capability_error(raw, "tools"):
            # 候选池耗尽且最后是「不支持工具调用」：不要再把上游原始 400 直接丢给客户端
            # （WorkBuddy 会显示成自定义模型错误），改成明确的网关错误与可操作提示。
            code = 502
            etype = "router_error"
            msg = ("所有候选模型都不支持本次请求所需的工具调用（Function Calling）能力；"
                   "最后上游返回：%s。请在「模型路由」中启用支持工具调用的模型，或检查 model 别名对应的类别。" % msg)
        elif strict:
            msg = "所选模型「%s」调用失败：%s（已开启严格使用所选模型，不会自动切换到其他模型）" % (pick, msg)
        err_raw = _err_bytes(msg, etype=etype, code=code)
        self._add_daily(False, 0, max(0, attempts - 1))
        return code, err_raw, self._meta(rid, pick, pid, attempts, 0, t_start, stream,
                                         trace=trace, requested=requested, strict=strict)

    def _route_manual(self, rid, kind, manual_id, payload, stream, settings, providers_all, models_all, req_text, t_start, alias="auto"):
        """固定模型模式：model=<alias> 的请求跳过评分路由，直接固定调用 manual_id；失败不自动切换其他模型。"""
        spec = models_all.get(manual_id)
        provider = (providers_all.get(spec.get("provider_id")) or {}) if spec else {}
        pid = provider.get("id")
        pname = provider.get("name")

        def unavailable(code, message, human, model_name=manual_id, p_id=pid, p_name=pname):
            raw = _err_bytes(message)
            self._add_daily(False, 0, 0)
            self._log(rid, kind, model_name, p_id, p_name, code, 0, 0, stream, human,
                      req=req_text, resp=raw)
            meta = self._meta(rid, model_name, p_id, 0, 0, t_start, stream)
            meta["manual"] = True
            meta["requested"] = alias
            return code, raw, meta

        if not spec:
            return unavailable(503, "model=%s 已固定使用模型「%s」，但该模型不存在；请到「调度策略」页重新选择或取消固定" % (alias, manual_id),
                               "固定模型失败：模型不存在")
        if not spec.get("enabled"):
            return unavailable(503, "model=%s 已固定使用模型「%s」，但该模型已停用；请到「调度策略」页改选其他模型或取消固定" % (alias, manual_id),
                               "固定模型失败：模型已停用")
        if not provider or not provider.get("enabled"):
            return unavailable(503, "model=%s 已固定使用模型「%s」，但其服务商已停用" % (alias, manual_id),
                               "固定模型失败：服务商已停用")
        ok, info = self.provider_alive(provider, settings)
        if not ok:
            code = 503 if "API Key" in str(info) else 502
            return unavailable(code, "model=%s 已固定使用模型「%s」，但服务商不可用：%s" % (alias, manual_id, info),
                               "固定模型失败：" + str(info))
        # 固定模型不允许切换；若它不支持本次请求的工具调用，提前给出明确原因，
        # 而不是把上游 400「Function call is not supported」原样抛给客户端。
        caps = _request_capabilities(payload)
        if "tools" in caps and not _model_has_capability(spec, "tools", self._cap_downgrade):
            return unavailable(400,
                               "model=%s 已固定使用模型「%s」，但该模型不支持工具调用；本次请求包含 tools/tool_calls。"
                               "请到「调度策略」页改选支持工具调用的模型，或取消固定" % (alias, manual_id),
                               "固定模型不支持工具调用（不自动切换）")

        est = estimate_tokens(payload)
        m_settings = self._cat_settings(settings, spec.get("category"))
        deadline = time.time() + float(m_settings.get("max_queue_wait") or 0)
        res = None
        while True:
            res = self._reserve(manual_id, spec, est, m_settings)
            if res:
                break
            now = time.time()
            wait = self._model_wait_locked(manual_id, spec, est, now, m_settings)
            if wait >= 1e8:
                rpd_lim = int(spec.get("rpd") or 0)
                tpm_lim = int(spec.get("tpm") or 0)
                with self._lock:
                    mst = self._st_locked(manual_id, spec)
                    used = int(mst["rpd_used"])
                    tq = int(spec.get("token_quota") or 0)
                    tused = int(mst.get("token_used") or 0)
                if tq > 0 and tused >= tq:
                    return unavailable(429, "model=%s 已固定使用模型「%s」，总 Token 额度已用完（%s/%s）；"
                                       "固定模型不会自动切换，请到「模型路由」页重置该模型的 Token 用量或改选其他模型"
                                       % (alias, manual_id, format(tused, ","), format(tq, ",")),
                                       "固定模型总 Token 已用完（不自动切换）",
                                       p_id=provider.get("id"), p_name=provider.get("name"))
                if rpd_lim > 0 and used >= rpd_lim:
                    return unavailable(429, "model=%s 已固定使用模型「%s」，今日额度已用完（%d/%d）；固定模型不会自动切换，请改选其他模型或等待配额刷新"
                                       % (alias, manual_id, used, rpd_lim), "固定模型今日 RPD 已用完（不自动切换）",
                                       p_id=provider.get("id"), p_name=provider.get("name"))
                if tpm_lim > 0 and est > tpm_lim:
                    return unavailable(400, "本次请求预估 tokens（%d）超过 model=%s 固定模型「%s」的 TPM 上限（%d）"
                                       % (est, alias, manual_id, tpm_lim), "固定模型无法承载本次请求",
                                       p_id=provider.get("id"), p_name=provider.get("name"))
                return unavailable(429, "model=%s 已固定使用模型「%s」，当前不可接单；固定模型不会自动切换其他模型" % (alias, manual_id),
                                   "固定模型暂不可用", p_id=provider.get("id"), p_name=provider.get("name"))
            remain = deadline - time.time()
            if remain <= 0 or wait > remain:
                return unavailable(429, "model=%s 已固定使用模型「%s」，当前冷却/限流/并发已满，约 %.1f 秒后可用；固定模型不会自动切换其他模型"
                                   % (alias, manual_id, max(0.0, min(wait, 999.0))), "固定模型等待超时（不自动切换）",
                                   p_id=provider.get("id"), p_name=provider.get("name"))
            time.sleep(min(max(wait, 0.05), remain, 0.4))

        t0 = time.time()
        code, raw = self._call_model(provider, spec, payload, stream, settings)
        dt = time.time() - t0
        if code == 200:
            usage = {}
            if isinstance(raw, StreamBody):
                norm, actual, final_body, relayed = None, None, raw, True
            else:
                norm = normalize_ok(provider.get("type") or "openai", raw, manual_id)
                usage = _extract_norm_usage(norm)
                if not usage:
                    reply_text, _ = _extract_completion(norm)
                    usage = _fallback_usage(est, reply_text)
                actual = int(usage.get("total_tokens") or 0)
                final_body = StreamBody(data=_synth_sse(norm)) if stream else norm
                relayed = False
            self._commit(manual_id, spec, res, 200, actual, dt)
            self._extend_alive(provider, settings)
            self._add_daily(True, int(actual or 0), 0,
                            usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0))
            entry = self._make_log_entry(rid, kind, manual_id, provider.get("id"), provider.get("name"), 200, dt,
                                         actual or 0, stream,
                                         "OK（固定模型，不参与路由）" + ("（流式）" if stream else ""),
                                         req=req_text,
                                         resp=None if isinstance(final_body, StreamBody) else final_body)
            if usage:
                entry["usage"] = {k: int(usage.get(k) or 0) for k in ("prompt_tokens", "completion_tokens", "total_tokens")}
                if usage.get("estimated"):
                    entry["tokens_estimated"] = True
            if isinstance(final_body, StreamBody):
                gen = self._log_generation
                ac = {"mid": manual_id, "spec": spec, "res": res, "est": est} if relayed else None
                final_body = _TeeStreamBody(final_body,
                                            lambda text, total, done, tail=b"", e=entry, g=gen, ac=ac: self._finish_stream_log(
                                                e, text, total, generation=g, completed=done,
                                                tail_bytes=tail, account=ac),
                                            pass_tail=True)
            else:
                self._append_log(entry)
            meta = self._meta(rid, manual_id, provider.get("id"), 1, int(actual or 0), t_start, stream)
            meta["manual"] = True
            meta["requested"] = alias
            return 200, final_body, meta

        # 失败：记账/冷却，但不切换到其他模型
        self._commit(manual_id, spec, res, code, None, dt)
        if code == 0:
            self._mark_cooldown(manual_id, int(settings.get("net_cooldown") or 30))
            label = "网络失败"
        elif code in (400, 422):
            label = "请求参数被拒"
        elif code in (401, 403):
            cool = int(settings.get("cooldown") or 300)
            self._mark_cooldown(manual_id, cool)
            label = "密钥/权限异常"
        else:
            wait_s = self._cooldown_seconds(code, raw, settings)
            self._mark_cooldown(manual_id, wait_s)
            label = "429 限流" if code == 429 else ("过载" if code == 503 else "上游异常")
        msg = extract_error(raw)
        final_code = code if (code and code >= 400) else 502
        err_raw = _err_bytes("model=%s 已固定使用模型「%s」，%s，固定模型不会自动切换其他模型：%s"
                             % (alias, manual_id, label, msg), etype="upstream_error", code=final_code)
        self._add_daily(False, 0, 0)
        self._log(rid, kind, manual_id, provider.get("id"), provider.get("name"), code, dt, 0, stream,
                  "固定模型失败（不自动切换）· %s：%s" % (label, msg[:140]), req=req_text, resp=raw)
        meta = self._meta(rid, manual_id, provider.get("id"), 1, 0, t_start, stream)
        meta["manual"] = True
        meta["requested"] = alias
        return final_code, err_raw, meta

    def route(self, payload, requested_model=None, stream=False, kind="chat", strict_model=False):
        """调度并调用上游：返回 (http_code, bytes | StreamBody, meta)。

        strict_model=True 且显式指定了具体模型 ID 时，只调用该模型：
        不可用 / 冷却 / 失败都直接返回错误，绝不自动切换到其他模型（默认 False 保持原有自动切换）。
        """
        t_start = time.time()
        rid = uuid.uuid4().hex[:8]
        settings = self.store.get_settings()
        providers_all = {p["id"]: p for p in self.store.providers_snapshot()}
        models_all = {m["id"]: m for m in self.store.models_snapshot()}
        try:
            req_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        except Exception:
            req_text = str(payload)

        req_model = str(requested_model or "").strip()
        req_lower = req_model.lower()
        # model=auto/autof/autom（或不传）都是类别自动调度别名；其它值按具体模型 ID 处理
        alias_cat = AUTO_ALIASES.get(req_lower or "auto")
        alias_key = req_lower or "auto"
        requested_meta = alias_key if alias_cat is not None else (req_model or "auto")
        trace = []
        # 固定模型：按别名各自独立（model=auto 用 manual_models.auto / 旧字段 manual_model，model=autof → autof，model=autom → autom）
        manual_id = ""
        if alias_cat is not None:
            mm_all = settings.get("manual_models") if isinstance(settings.get("manual_models"), dict) else {}
            manual_id = str(mm_all.get(alias_key) or "").strip()
            if not manual_id and alias_key == "auto":
                manual_id = str(settings.get("manual_model") or "").strip()
        if manual_id and alias_cat is not None:
            return self._route_manual(rid, kind, manual_id, payload, stream, settings,
                                      providers_all, models_all, req_text, t_start, alias=alias_key)

        # 运行时能力降级：过期记录自动失效，避免一次误判永久屏蔽模型
        with self._lock:
            for _mid, _exp in list(self._cap_downgrade.items()):
                if _exp <= time.time():
                    self._cap_downgrade.pop(_mid, None)
        caps = _request_capabilities(payload)
        need_tools = "tools" in caps

        def _capable(spec):
            return _model_has_capability(spec, "tools", self._cap_downgrade) if need_tools else True

        prefer = None
        if alias_cat is None and req_model:
            req = req_model
            m = models_all.get(req)
            if m and m.get("enabled") and providers_all.get(m.get("provider_id"), {}).get("enabled"):
                prefer = req
            else:
                for mid, mm in models_all.items():
                    if mm.get("remote_name") == req and mm.get("enabled") and \
                            providers_all.get(mm.get("provider_id"), {}).get("enabled"):
                        prefer = mid
                        break
        strict_active = bool(strict_model and alias_cat is None and req_model and prefer)
        if strict_active and need_tools and not _capable(models_all[prefer]):
            code_s = 400
            pid_s = models_all[prefer].get("provider_id")
            pname_s = (providers_all.get(pid_s) or {}).get("name")
            msg_s = ("所选模型「%s」不支持工具调用，但本次请求包含 tools/tool_calls；"
                     "已开启严格使用所选模型，不会自动切换到其他模型" % prefer)
            raw = _err_bytes(msg_s, etype="invalid_request_error", code=code_s)
            human = "严格模式：所选模型不支持工具调用（不切换）"
            self._add_daily(False, 0, 0)
            self._log(rid, kind, prefer, pid_s, pname_s, code_s, 0, 0, stream, human,
                      req=req_text, resp=raw)
            return code_s, raw, self._meta(rid, prefer, pid_s, 0, 0, t_start, stream,
                                           trace=[], requested=requested_meta, strict=True)
        if strict_model and alias_cat is None and req_model and not prefer:
            # 严格模式：所选模型不存在 / 已停用 / 服务商未启用时直接报错，不改用其他模型
            exists = req_model in models_all or any(mm.get("remote_name") == req_model for mm in models_all.values())
            code_s = 503 if exists else 400
            msg_s = ("所选模型「%s」已停用或其服务商未启用；已开启严格使用所选模型，不会自动切换到其他模型" % req_model
                     if exists else
                     "所选模型「%s」不存在；已开启严格使用所选模型，不会自动切换到其他模型" % req_model)
            raw = _err_bytes(msg_s, etype="invalid_request_error", code=code_s)
            human = "严格模式：所选模型不可用（不自动切换）"
            self._add_daily(False, 0, 0)
            self._log(rid, kind, req_model, None, None, code_s, 0, 0, stream, human,
                      req=req_text, resp=raw)
            return code_s, raw, self._meta(rid, None, None, 0, 0, t_start, stream,
                                           trace=[], requested=requested_meta, strict=True)
        fallback_pool = {}
        cross_category = False
        if alias_cat is not None:
            # 类别自动调度：候选池只包含对应类别、且满足本次请求能力的已启用模型
            cat_enabled = [m for m in models_all.values()
                           if m.get("enabled") and int(m.get("category") or DEFAULT_MODEL_CATEGORY) == alias_cat]
            candidates = {mid: m for mid, m in models_all.items()
                          if m.get("enabled") and int(m.get("category") or DEFAULT_MODEL_CATEGORY) == alias_cat
                          and _capable(m)}
            # 跨类别兜底仅允许落到类别 3（autom，低成本免费小模型）：auto / autof 本类别
            # 无可用候选时只在类别 3 内寻找替代，绝不静默升级到付费类别；类别 3 自身不再向外兜底。
            # 类别本身没有任何已启用模型时直接返回 503。
            if cat_enabled and alias_cat != CROSS_FALLBACK_CATEGORY:
                fallback_pool = {mid: m for mid, m in models_all.items()
                                 if m.get("enabled")
                                 and int(m.get("category") or DEFAULT_MODEL_CATEGORY) == CROSS_FALLBACK_CATEGORY
                                 and _capable(m)}
        elif strict_active:
            # 严格模式：候选池只有所选模型，不参与评分也不回退
            candidates = {prefer: models_all[prefer]}
        else:
            candidates = {mid: m for mid, m in models_all.items() if m.get("enabled") and _capable(m)}
        if not candidates and fallback_pool:
            candidates = dict(fallback_pool)
            fallback_pool = {}
            cross_category = True
        # AI 智能调度：指挥官模型默认不当目标候选（避免既当裁判又当选手、白耗小模型额度）；
        # 若该类别除指挥官外没有其他可用模型，则保留它们兜底，不让请求失败。
        if alias_cat is not None and candidates:
            _ai_cfg = category_strategy(settings, alias_cat)
            if _ai_cfg.get("sched_mode") == "ai":
                _cmd_set = set(_ai_cfg.get("ai_commander_models") or [])
                if _cmd_set:
                    _non_cmd = {mid: m for mid, m in candidates.items() if mid not in _cmd_set}
                    if _non_cmd:
                        candidates = _non_cmd
        if not candidates:
            if alias_cat is not None:
                cname = category_label(alias_cat)
                if need_tools:
                    raw = _err_bytes("调度中心类别 %d「%s」下没有支持工具调用的模型（model=%s），"
                                     "请到「模型路由」页启用支持工具调用的模型"
                                     % (alias_cat, cname, req_lower or "auto"))
                    human = "类别 %d「%s」没有支持工具调用的模型" % (alias_cat, cname)
                else:
                    raw = _err_bytes("调度中心类别 %d「%s」下没有启用的模型（model=%s），请到「模型路由」页把模型归入该类别并启用"
                                     % (alias_cat, cname, req_lower or "auto"))
                    human = "类别 %d「%s」没有启用的模型" % (alias_cat, cname)
            else:
                raw = _err_bytes("调度中心没有启用的模型，请先在「模型路由」页添加并启用模型")
                human = "没有启用的模型"
            self._add_daily(False, 0, 0)
            self._log(rid, kind, None, None, None, 503, 0, 0, stream, human,
                      req=req_text, resp=raw)
            return 503, raw, self._meta(rid, None, None, 0, 0, t_start, stream,
                                        trace=[], requested=requested_meta)

        est = estimate_tokens(payload)
        # 排队预算按请求所属类别的策略计算；显式模型 ID（可跨类别回退）取候选类别中的最大排队时间
        if alias_cat is not None:
            wait_budget = float(self._cat_settings(settings, alias_cat).get("max_queue_wait") or 0)
        elif strict_active:
            wait_budget = 0.0  # 严格模式不排队等待所选模型，立即给出明确原因
        else:
            wait_budget = max([float(self._cat_settings(settings, m.get("category")).get("max_queue_wait") or 0)
                               for m in candidates.values()] or [float(settings.get("max_queue_wait") or 0)])
        strict_id = prefer if strict_active else None
        deadline = time.time() + wait_budget
        exclude = set()
        dead_providers = {}
        net_fail = 0
        redetected = set()
        attempts = 0
        last = None
        total_tokens = 0

        # AI 智能调度：仅对别名自动调度生效（固定模型 / 显式指定模型 / 严格模式走原有逻辑）
        ai_stg = self._cat_settings(settings, alias_cat) if alias_cat is not None else None
        ai_mode = bool(alias_cat is not None and ai_stg and ai_stg.get("sched_mode") == "ai")
        ai_disabled_req = False
        ai_decisions = 0
        ai_last_dec = None

        while True:
            # 服务商可用性（带 TTL 缓存）
            for pid, p in providers_all.items():
                if pid in dead_providers:
                    continue
                ok, info = self.provider_alive(p, settings)
                if not ok:
                    dead_providers[pid] = info

            ai_pref = None
            if ai_mode and prefer is None and not ai_disabled_req and ai_decisions < 2:
                dec = self._ai_decide(alias_cat, ai_stg, payload, candidates, exclude, dead_providers,
                                      est, settings, providers_all, models_all)
                if dec.get("tried"):
                    ai_decisions += 1
                if dec.get("ok") or dec.get("fallback") or dec.get("tried"):
                    ai_last_dec = dec
                if dec.get("ok") and dec.get("pick") in candidates \
                        and dec["pick"] not in exclude \
                        and candidates[dec["pick"]].get("provider_id") not in dead_providers:
                    ai_pref = dec["pick"]
                elif dec.get("fallback"):
                    # 指挥官全部失败/输出不合法：本次请求后续不再重复调用，直接按综合评分走
                    ai_disabled_req = True
            pick, wait = self._pick(exclude, dead_providers, est, prefer or ai_pref, candidates, settings)
            prefer = None

            if not pick and fallback_pool:
                # 类别内候选已全部被排除 / 冷却，且没有可等待的候选 → 跨类别兜底
                primary_left = any(mid not in exclude and candidates[mid].get("provider_id") not in dead_providers
                                   for mid in candidates)
                if not primary_left:
                    candidates.update(fallback_pool)
                    fallback_pool = {}
                    cross_category = True
                    deadline = max(deadline, time.time() + wait_budget)
                    continue

            if not pick and strict_active:
                # 严格模式：要么刚尝试失败（last 有值），要么所选模型一开始就不可用
                if last is not None:
                    code, raw, pick_mid, pid = last
                    pname = (providers_all.get(pid) or {}).get("name")
                    return self._finish_error(rid, kind, code, raw, pick_mid, pid, pname,
                                              attempts, t_start, stream, settings,
                                              trace=trace, requested=requested_meta, strict=True)
                spec_s = models_all[strict_id]
                pid_s = spec_s.get("provider_id")
                pname_s = (providers_all.get(pid_s) or {}).get("name")
                dead = dead_providers.get(pid_s)
                if dead:
                    code_s = 503 if "API Key" in str(dead) else 502
                    msg_s = "所选模型「%s」的服务商不可用：%s；已开启严格使用所选模型，不会自动切换到其他模型" % (strict_id, dead)
                    human = "严格模式：所选模型服务商不可用（不切换）"
                else:
                    rpd_lim = int(spec_s.get("rpd") or 0)
                    tpm_lim = int(spec_s.get("tpm") or 0)
                    with self._lock:
                        sst = self._st_locked(strict_id, spec_s)
                        used = int(sst["rpd_used"])
                        tq = int(spec_s.get("token_quota") or 0)
                        tused = int(sst.get("token_used") or 0)
                    if tq > 0 and tused >= tq:
                        code_s = 429
                        msg_s = "所选模型「%s」总 Token 额度已用完（%s/%s）；已开启严格使用所选模型，不会自动切换到其他模型。请到「模型路由」页重置该模型的 Token 用量" % (
                            strict_id, format(tused, ","), format(tq, ","))
                        human = "严格模式：所选模型总 Token 已用完（不切换）"
                    elif rpd_lim > 0 and used >= rpd_lim:
                        code_s = 429
                        msg_s = "所选模型「%s」今日额度已用完（%d/%d）；已开启严格使用所选模型，不会自动切换到其他模型" % (strict_id, used, rpd_lim)
                        human = "严格模式：所选模型今日 RPD 已用完（不切换）"
                    elif tpm_lim > 0 and est > tpm_lim:
                        code_s = 400
                        msg_s = "本次请求预估 tokens（%d）超过所选模型「%s」的 TPM 上限（%d）；已开启严格使用所选模型，不会自动切换到其他模型" % (est, strict_id, tpm_lim)
                        human = "严格模式：所选模型无法承载本次请求（不切换）"
                    else:
                        code_s = 429
                        wait_s = max(0.0, min(wait, 999.0)) if wait < 1e8 else 0.0
                        msg_s = "所选模型「%s」当前冷却、限流或并发已满，约 %.1f 秒后可用；已开启严格使用所选模型，不会自动切换到其他模型" % (strict_id, wait_s)
                        human = "严格模式：所选模型暂不可用（不切换）"
                raw = _err_bytes(msg_s, etype="rate_limit_error" if code_s == 429 else "upstream_error", code=code_s)
                self._add_daily(False, 0, 0)
                self._log(rid, kind, strict_id, pid_s, pname_s, code_s, 0, 0, stream, human,
                          req=req_text, resp=raw)
                return code_s, raw, self._meta(rid, strict_id, pid_s, 0, 0, t_start, stream,
                                               trace=trace, requested=requested_meta, strict=True)

            if not pick:
                waitable = wait < 1e8 and any(
                    mid not in exclude and candidates[mid].get("provider_id") not in dead_providers
                    for mid in candidates)
                if not waitable:
                    if last is not None:
                        code, raw, pick_mid, pid = last
                        pname = (providers_all.get(pid) or {}).get("name")
                        return self._finish_error(rid, kind, code, raw, pick_mid, pid, pname,
                                                  attempts, t_start, stream, settings,
                                                  trace=trace, requested=requested_meta)
                    relevant = {m.get("provider_id") for m in candidates.values()}
                    exhausted = any(mid not in exclude and candidates[mid].get("provider_id") not in dead_providers
                                    for mid in candidates)
                    code = 503
                    human = ""
                    if exhausted:
                        code = 429
                        with self._lock:
                            live = [mid for mid in candidates
                                    if mid not in exclude and candidates[mid].get("provider_id") not in dead_providers]
                            token_dead = [mid for mid in live
                                          if int(candidates[mid].get("token_quota") or 0) > 0
                                          and int(self._st_locked(mid, candidates[mid]).get("token_used") or 0)
                                          >= int(candidates[mid].get("token_quota") or 0)]
                        if live and len(token_dead) == len(live):
                            human = "全部模型总 Token 额度已用完，请到「模型路由」页重置额度或改选其他模型"
                            raw = _err_bytes("所有候选模型的总 Token 额度已用完；请到调度中心「模型路由」页"
                                             "重置对应模型的 Token 用量（充值后），或换用其他模型",
                                             etype="rate_limit_error")
                        else:
                            human = "全部模型今日额度已用完（RPD），等待配额日重置"
                            raw = _err_bytes("rate limited: all models have exhausted their daily quota (RPD); "
                                             "retry after quota day reset", etype="rate_limit_error")
                    else:
                        missing = sorted({providers_all[pid]["name"] for pid, r in dead_providers.items()
                                          if r == "未配置 API Key" and pid in relevant})
                        dead = sorted({providers_all[pid]["name"] for pid, r in dead_providers.items()
                                       if r == "出口不可达" and pid in relevant})
                        if missing:
                            human = "未填写 API Key：" + "、".join(missing)
                            raw = _err_bytes("服务商「%s」尚未填写 API Key，请打开调度中心「服务商」页完成配置" % "、".join(missing))
                        elif dead:
                            code = 502
                            human = "上游不可达：" + "、".join(dead)
                            raw = _err_bytes("上游不可达：出口代理未启动或网络不通（%s）" % "、".join(dead))
                        else:
                            reasons = sorted({dead_providers[pid] for pid in relevant if pid in dead_providers}) or ["服务商已停用"]
                            human = "没有可用模型：" + "、".join(reasons)
                            raw = _err_bytes("没有可用模型：%s" % "、".join(reasons))
                    self._add_daily(False, 0, 0)
                    self._log(rid, kind, None, None, None, code, 0, 0, stream, human,
                              req=req_text, resp=raw)
                    return code, raw, self._meta(rid, None, None, attempts, 0, t_start, stream,
                                                 trace=trace, requested=requested_meta)
                remain = deadline - time.time()
                if remain <= 0 or wait > remain:
                    wait_s = max(0.0, min(wait, 999.0))
                    raw = _err_bytes("rate limited across all models; retry in %.1fs" % wait_s,
                                     etype="rate_limit_error")
                    self._add_daily(False, 0, max(0, attempts - 1))
                    self._log(rid, kind, None, None, None, 429, 0, 0, stream,
                              "全部模型冷却/排队超时，最早可重试 %.1fs 后" % wait_s,
                              req=req_text, resp=raw)
                    return 429, raw, self._meta(rid, None, None, attempts, 0, t_start, stream,
                                                trace=trace, requested=requested_meta)
                time.sleep(min(max(wait, 0.05), remain, 0.4))
                continue

            spec = candidates[pick]
            pid = spec.get("provider_id")
            provider = providers_all.get(pid) or {}
            pname = provider.get("name") or pid
            res = self._reserve(pick, spec, est, self._cat_settings(settings, spec.get("category")))
            if not res:
                continue
            attempts += 1
            t0 = time.time()
            code, raw = self._call_model(provider, spec, payload, stream, settings)
            dt = time.time() - t0
            trace.append(self._trace_item(pick, spec, code, dt, raw))

            if code == 200:
                usage = {}
                if isinstance(raw, StreamBody):
                    norm, actual, final_body, relayed = None, None, raw, True
                else:
                    norm = normalize_ok(provider.get("type") or "openai", raw, pick)
                    usage = _extract_norm_usage(norm)
                    if not usage:
                        reply_text, _ = _extract_completion(norm)
                        usage = _fallback_usage(est, reply_text)
                    actual = int(usage.get("total_tokens") or 0)
                    final_body = StreamBody(data=_synth_sse(norm)) if stream else norm
                    relayed = False
                self._commit(pick, spec, res, 200, actual, dt)
                total_tokens += int(actual or 0)
                self._extend_alive(provider, settings)
                self._add_daily(True, int(actual or 0), max(0, attempts - 1),
                                usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0))
                ai_note = ""
                if ai_last_dec and ai_last_dec.get("ok") and ai_last_dec.get("pick") == pick:
                    if ai_last_dec.get("direct"):
                        ai_note = "（AI 调度·仅 1 个可接单模型，直接选择）"
                    else:
                        ai_note = "（AI 调度·指挥官 %s：%s）" % (
                            ai_last_dec.get("commander_name") or ai_last_dec.get("commander") or "指挥官",
                            (ai_last_dec.get("reason") or "")[:60])
                elif ai_last_dec and ai_last_dec.get("ok") and ai_last_dec.get("pick"):
                    ai_note = "（AI 建议 %s 当时不可接单，已按综合评分改选）" % ai_last_dec.get("pick")
                elif ai_last_dec and ai_last_dec.get("fallback"):
                    ai_note = "（AI 指挥官未成功，已回退综合评分）"
                ok_note = "OK" + ("（跨类别兜底）" if cross_category else "") + ai_note + ("（流式）" if stream else "")
                entry = self._make_log_entry(rid, kind, pick, pid, pname, 200, dt, actual or 0, stream,
                                             ok_note,
                                             req=req_text,
                                             resp=None if isinstance(final_body, StreamBody) else final_body)
                if usage:
                    entry["usage"] = {k: int(usage.get(k) or 0) for k in ("prompt_tokens", "completion_tokens", "total_tokens")}
                    if usage.get("estimated"):
                        entry["tokens_estimated"] = True
                if isinstance(final_body, StreamBody):
                    gen = self._log_generation
                    ac = {"mid": pick, "spec": spec, "res": res, "est": est} if relayed else None
                    final_body = _TeeStreamBody(
                        final_body, lambda text, total, done, tail=b"", e=entry, g=gen, ac=ac: self._finish_stream_log(
                            e, text, total, generation=g, completed=done,
                            tail_bytes=tail, account=ac),
                        pass_tail=True)
                else:
                    self._append_log(entry)
                meta = self._meta(rid, pick, pid, attempts, total_tokens, t_start, stream,
                                  trace=trace, requested=requested_meta, strict=strict_active)
                if cross_category:
                    meta["cross_category"] = True
                ai_meta = self._ai_public_decision(ai_last_dec)
                if ai_meta:
                    meta["ai"] = ai_meta
                return 200, final_body, meta

            # ---- 失败分流 ----
            self._commit(pick, spec, res, code, None, dt)

            if code in (400, 422):
                if _is_capability_error(raw, "tools"):
                    # 模型实际上不支持工具调用：只降级该模型，不误伤同服务商其他模型
                    with self._lock:
                        self._cap_downgrade[pick] = time.time() + CAP_DOWNGRADE_TTL
                    self._save_cap_downgrade()
                    exclude.add(pick)
                    human = "模型不支持工具调用 → 临时降级，换其他模型：" + extract_error(raw)[:100]
                else:
                    for mid, mm in candidates.items():
                        if mm.get("provider_id") == pid:
                            exclude.add(mid)
                    human = "请求不兼容或参数被拒，换服务商：" + extract_error(raw)[:120]
                last = (code, raw, pick, pid)
                self._log(rid, kind, pick, pid, pname, code, dt, 0, stream, human,
                          req=req_text, resp=raw)
                continue

            if code in (401, 403):
                cool = int(settings.get("cooldown") or 300)
                with self._lock:
                    for mid, mm in candidates.items():
                        if mm.get("provider_id") == pid:
                            exclude.add(mid)
                            self._cooldown[mid] = time.time() + cool
                last = (code, raw, pick, pid)
                self._log(rid, kind, pick, pid, pname, code, dt, 0, stream,
                          "密钥或权限异常 → 冷却服务商 %ds：%s" % (cool, extract_error(raw)[:100]),
                          req=req_text, resp=raw)
                continue

            if code == 0:
                if pid not in redetected:
                    redetected.add(pid)
                    if self._rotate_proxy(provider, settings):
                        with self._lock:
                            self._cooldown.pop(pick, None)
                        self._log(rid, kind, pick, pid, pname, 0, dt, 0, stream,
                                  "网络失败 → 已切换出口重试：" + extract_error(raw)[:100],
                                  req=req_text, resp=raw)
                        continue
                net_fail += 1
                self._mark_cooldown(pick, int(settings.get("net_cooldown") or 30))
                exclude.add(pick)
                last = (502, raw, pick, pid)
                self._log(rid, kind, pick, pid, pname, 0, dt, 0, stream,
                          "网络失败 → 短冷却 %ds：%s" % (int(settings.get("net_cooldown") or 30),
                                                   extract_error(raw)[:100]),
                          req=req_text, resp=raw)
                if net_fail >= int(settings.get("max_net_tries") or 2):
                    return self._finish_error(rid, kind, 502, raw, pick, pid, pname,
                                              attempts, t_start, stream, settings,
                                              trace=trace, requested=requested_meta, strict=strict_active)
                continue

            wait_s = self._cooldown_seconds(code, raw, settings)
            self._mark_cooldown(pick, wait_s)
            exclude.add(pick)
            last = (code, raw, pick, pid)
            label = "限流" if code == 429 else ("过载" if code == 503 else "上游异常")
            self._log(rid, kind, pick, pid, pname, code, dt, 0, stream,
                      "%s → 冷却 %ds，切换下一模型：%s" % (label, int(wait_s), extract_error(raw)[:100]),
                      req=req_text, resp=raw)
            continue

    # ---------------- 测试 / 拉取模型 ----------------
    def fetch_remote_models(self, provider):
        settings = self.store.get_settings()
        ok, info = self.provider_alive(provider, settings)
        if not ok:
            raise ProviderError("无法连接服务商：%s" % info)
        rt = self._build_rt(provider, settings)
        opener = rt["opener"]
        url = provider_models_url(provider)
        headers = dict(_auth_headers(provider))
        headers["Accept"] = "application/json"
        req = urllib.request.Request(url, headers=headers, method="GET")
        try:
            resp = opener.open(req, timeout=12)
            raw = resp.read()
            resp.close()
        except urllib.error.HTTPError as exc:
            code = exc.code
            msg = extract_error(_safe_read(exc))
            if code in (401, 403):
                raise ProviderError("密钥无效或无权限（HTTP %d）：%s" % (code, msg[:160]))
            if code == 404:
                return {"models": [], "warning": "该服务商未提供模型列表接口（HTTP 404），可手工填写上游模型名"}
            raise ProviderError("获取模型列表失败（HTTP %d）：%s" % (code, msg[:160]))
        except Exception as exc:
            raise ProviderError("连接失败：%s" % exc)
        try:
            data = json.loads(raw.decode("utf-8", "ignore"))
        except ValueError:
            raise ProviderError("模型列表响应不是合法 JSON")
        ptype = provider.get("type") or "openai"
        ids = []
        if ptype == "gemini":
            for item in (data.get("models") or []) if isinstance(data, dict) else []:
                if not isinstance(item, dict):
                    continue
                name = str(item.get("name") or "").replace("models/", "", 1)
                methods = item.get("supportedGenerationMethods")
                if methods and "generateContent" not in methods:
                    continue
                if name:
                    ids.append(name)
        else:
            rows = data.get("data") if isinstance(data, dict) else None
            if not isinstance(rows, list) and isinstance(data, dict):
                rows = data.get("models") if isinstance(data.get("models"), list) else []
            for item in rows or []:
                if isinstance(item, dict):
                    name = item.get("id") or item.get("name") or item.get("model")
                else:
                    name = item
                if name:
                    ids.append(str(name).replace("models/", "", 1))
        uniq = sorted(set(ids), key=lambda x: x.lower())
        return {"models": uniq, "warning": ""}

    def test_provider(self, provider):
        t0 = time.time()
        key = str(provider.get("api_key") or "")
        if not key and not provider.get("no_key"):
            return {"ok": False, "latency_ms": 0, "error": "尚未填写 API Key", "models": [], "count": 0}
        try:
            data = self.fetch_remote_models(provider)
            models = data.get("models") or []
            return {"ok": True, "latency_ms": int((time.time() - t0) * 1000),
                    "models": models[:120], "count": len(models), "warning": data.get("warning") or ""}
        except ProviderError as exc:
            return {"ok": False, "latency_ms": int((time.time() - t0) * 1000),
                    "error": str(exc), "models": [], "count": 0}

    def test_model(self, mid):
        spec = self.store.get_model_raw(mid)
        if not spec:
            raise KeyError("模型不存在：%s" % mid)
        provider = self.store.get_provider_raw(spec.get("provider_id"))
        if not provider:
            raise KeyError("模型绑定的服务商不存在")
        settings = self.store.get_settings()
        rid = "t" + uuid.uuid4().hex[:6]
        payload = {"messages": [{"role": "user", "content": "请只回复两个字：收到"}],
                   "max_tokens": 16, "temperature": 0}
        req_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        if not provider.get("enabled"):
            self._log(rid, "test", mid, provider.get("id"), provider.get("name"), 503, 0, 0, False,
                      "服务商已停用", req=req_text)
            return {"ok": False, "code": 0, "error": "服务商已停用，请先启用", "latency_ms": 0}
        ok, info = self.provider_alive(provider, settings)
        if not ok:
            self._log(rid, "test", mid, provider.get("id"), provider.get("name"), 0, 0, 0, False,
                      "测试失败：" + info, req=req_text)
            return {"ok": False, "code": 0, "error": "无法连接：%s" % info, "latency_ms": 0}
        t0 = time.time()
        code, raw = self._call_model(provider, spec, payload, False, settings)
        dt = time.time() - t0
        if code == 200:
            norm = normalize_ok(provider.get("type") or "openai", raw, mid)
            reply, usage = _extract_completion(norm)
            self._extend_alive(provider, settings)
            self._log(rid, "test", mid, provider.get("id"), provider.get("name"), 200, dt,
                      int(usage.get("total_tokens") or 0) if isinstance(usage, dict) else 0, False,
                      "模型测试通过", req=req_text, resp=norm)
            return {"ok": True, "code": 200, "latency_ms": int(dt * 1000), "reply": reply[:300],
                    "usage": usage, "model": mid}
        msg = extract_error(raw)
        self._log(rid, "test", mid, provider.get("id"), provider.get("name"), code, dt, 0, False,
                  "测试失败：" + msg[:160], req=req_text, resp=raw)
        prefix = ("HTTP %d：" % code) if code else "网络失败："
        return {"ok": False, "code": code, "latency_ms": int(dt * 1000), "error": prefix + msg[:300]}

    # ---------------- 统计 / 维护 ----------------
    def get_daily(self):
        with self._lock:
            day = self._day_key()
            self._ensure_day_locked(day)
            return {"day": day, **{k: int(v or 0) for k, v in self._usage["daily"].items()}}

    def router_stats(self):
        settings = self.store.get_settings()
        models = self.store.models_snapshot()
        providers = {p["id"]: p for p in self.store.providers_snapshot()}
        now = time.time()
        day, next_reset, reset_in, offset_hours = self._quota_window(now, settings)
        out = []
        with self._lock:
            self._ensure_day_locked(day)
            ordered = sorted(models, key=lambda m: (-float(m.get("priority") or 0), m["id"]))
            for spec in ordered:
                mid = spec["id"]
                p = providers.get(spec.get("provider_id")) or {}
                st = self._st_locked(mid, spec)
                self._prune(st, now)
                tpm_used = int(sum(e[1] for e in st["tpm"]))
                rpm = int(spec.get("rpm") or 0)
                tpm = int(spec.get("tpm") or 0)
                rpd = int(spec.get("rpd") or 0)
                cooling = max(0.0, self._cooldown.get(mid, 0) - now)
                if not spec.get("enabled"):
                    status = "disabled"
                elif not p or not p.get("enabled"):
                    status = "provider_off"
                elif not (p.get("api_key") or p.get("no_key")):
                    status = "nokey"
                elif cooling > 0:
                    status = "cooling"
                elif rpd > 0 and st["rpd_used"] >= rpd:
                    status = "exhausted"
                elif int(spec.get("token_quota") or 0) > 0 and int(st.get("token_used") or 0) >= int(spec["token_quota"]):
                    status = "token_exhausted"
                else:
                    status = "ready"
                w = self._model_wait_locked(mid, spec, 0, now, settings)
                out.append({
                    "id": mid, "remote_name": spec.get("remote_name"),
                    "display_name": spec.get("display_name") or mid,
                    "provider_id": spec.get("provider_id"),
                    "provider_name": p.get("name") or "未绑定服务商",
                    "provider_type": p.get("type") or "openai",
                    "provider_enabled": bool(p.get("enabled", False)),
                    "enabled": bool(spec.get("enabled")), "status": status,
                    "rpm_used": len(st["rpm"]), "rpm_limit": rpm,
                    "rpm_effective": self._rpm_effective(rpm, settings) if rpm > 0 else 0,
                    "tpm_used": tpm_used, "tpm_limit": tpm,
                    "rpd_used": int(st["rpd_used"]), "rpd_limit": rpd,
                    "rpd_remaining": None if rpd <= 0 else max(0, rpd - int(st["rpd_used"])),
                    **self._token_quota_view(spec, st),
                    "inflight": int(st["inflight"]), "max_inflight": int(spec.get("max_inflight") or 4),
                    "latency_ms": int(round(float(st["lat"]) * 1000)),
                    "cooling_sec": int(cooling) + (1 if cooling > 0 else 0) if cooling > 0 else 0,
                    "next_free_sec": None if w >= 1e9 else round(min(w, 9999.0), 2),
                    "priority": float(spec.get("priority") or 0),
                    "timeout": int(spec.get("timeout") or 0),
                    "tags": list(spec.get("tags") or []),
                    "note": spec.get("note") or "",
                })
        return {"now": int(now), "day": day,
                "manual_model": str(settings.get("manual_model") or ""),
                "quota": {"day": day, "next_reset_at": int(next_reset),
                          "reset_in_sec": int(reset_in), "offset_hours": offset_hours},
                "settings": {
            "max_queue_wait": settings.get("max_queue_wait"),
            "call_timeout": settings.get("call_timeout"),
            "max_call_timeout": settings.get("max_call_timeout"),
            "day_offset_hours": settings.get("day_offset_hours"),
        }, "models": out}

    def strategy_snapshot(self, est_tokens=1000, overrides=None, category=None):
        """调度策略实时快照：按类别各自生效的策略（类别独立设置优先，未设置沿用全局），
        给出此刻每个模型的状态、扣分、得分、类别内排名，以及 auto / autof / autom 三个别名的实时结果。"""
        settings = dict(self.store.get_settings())
        est_tokens = max(1, int(est_tokens or 1000))
        mm_raw = settings.get("manual_models") if isinstance(settings.get("manual_models"), dict) else {}
        legacy_raw = str(settings.get("manual_model") or "").strip()
        models = self.store.models_snapshot()
        providers = {p["id"]: p for p in self.store.providers_snapshot()}
        model_ids = {m.get("id") for m in models}
        # 按别名各自独立的固定模型：{"auto": id, "autof": id, "autom": id}，空串表示不固定（按策略自动选）
        pin_by_alias = {}
        for _cid, _cname, _alias in MODEL_CATEGORIES:
            mid = str(mm_raw.get(_alias) or "").strip()
            if not mid and _alias == "auto":
                mid = legacy_raw
            pin_by_alias[_alias] = mid if mid in model_ids else ""
        manual_model = pin_by_alias.get("auto") or ""
        alias_by_cat = {c[0]: c[2] for c in MODEL_CATEGORIES}
        now = time.time()
        day, next_reset, reset_in, offset_hours = self._quota_window(now, settings)

        cat_ids = [c[0] for c in MODEL_CATEGORIES]
        auto_cat = AUTO_ALIASES.get("auto", DEFAULT_MODEL_CATEGORY)
        try:
            focal_cat = int(category) if category is not None and str(category).strip() != "" else auto_cat
        except (TypeError, ValueError):
            focal_cat = auto_cat
        if focal_cat not in cat_ids:
            focal_cat = auto_cat

        # 每个类别各自生效的调度策略；预览参数只叠加到当前查看的类别（focal）上
        strategies = {}
        for cat_id, _cat_name, _alias in MODEL_CATEGORIES:
            stg = category_strategy(settings, cat_id)
            if cat_id == focal_cat and overrides:
                for key in ("w_rpm", "w_tpm", "w_inflight", "w_latency", "w_recent", "max_queue_wait"):
                    if key in overrides:
                        stg[key] = float(overrides[key])
                if "rpm_margin_pct" in overrides:
                    stg["rpm_margin_pct"] = int(overrides["rpm_margin_pct"])
                if "ai_timeout_s" in overrides:
                    stg["ai_timeout_s"] = int(overrides["ai_timeout_s"])
                if "sched_mode" in overrides:
                    stg["sched_mode"] = str(overrides["sched_mode"])
            strategies[cat_id] = stg

        rows = []
        with self._lock:
            ordered = sorted(models, key=lambda m: (int(m.get("category") or DEFAULT_MODEL_CATEGORY),
                                                    -float(m.get("priority") or 0), m["id"]))
            for spec in ordered:
                mid = spec["id"]
                cat = int(spec.get("category") or DEFAULT_MODEL_CATEGORY)
                if cat not in strategies:
                    cat = DEFAULT_MODEL_CATEGORY
                cs = dict(settings)
                cs.update(strategies[cat])
                p = providers.get(spec.get("provider_id")) or {}
                st = self._st_locked(mid, spec)
                self._prune(st, now)
                comp = self._score_components(spec, st, now, cs)
                cool = max(0.0, self._cooldown.get(mid, 0) - now)
                rpm = comp["rpm_limit"]
                tpm = comp["tpm_limit"]
                rpd = int(spec.get("rpd") or 0)
                inflight = comp["inflight"]
                inflight_max = comp["max_inflight"]
                if not spec.get("enabled"):
                    status = "disabled"
                elif not p or not p.get("enabled"):
                    status = "provider_off"
                elif not (p.get("api_key") or p.get("no_key")):
                    status = "nokey"
                elif cool > 0:
                    status = "cooling"
                elif rpd > 0 and st["rpd_used"] >= rpd:
                    status = "exhausted"
                elif int(spec.get("token_quota") or 0) > 0 and int(st.get("token_used") or 0) >= int(spec["token_quota"]):
                    status = "token_exhausted"
                elif rpm > 0 and comp["rpm_used"] >= comp["rpm_eff"]:
                    status = "rpm_limit"
                elif tpm > 0 and comp["tpm_used"] + est_tokens > tpm:
                    status = "too_large" if est_tokens > tpm else "tpm_limit"
                elif inflight >= inflight_max:
                    status = "inflight_limit"
                else:
                    status = "ready"
                wait = self._model_wait_locked(mid, spec, est_tokens, now, cs) \
                    if status not in ("disabled", "provider_off", "nokey") else 0.0
                eligible = (status == "ready" and wait <= 0)
                rpd_used = int(st["rpd_used"])
                rpd_remaining = None if rpd <= 0 else max(0, rpd - rpd_used)
                rows.append({
                    "id": mid, "remote_name": spec.get("remote_name") or mid,
                    "display_name": spec.get("display_name") or mid,
                    "provider_id": spec.get("provider_id"),
                    "provider_name": p.get("name") or "未绑定服务商",
                    **self._ai_model_flags(spec, p),
                    "enabled": bool(spec.get("enabled")),
                    "category": cat,
                    "tags": list(spec.get("tags") or []),
                    "note": spec.get("note") or "",
                    "priority": comp["priority"], "score": round(comp["score"], 3),
                    "penalty_applied": comp["penalty_applied"],
                    "penalty_total": round(comp["penalty_total"], 3),
                    "penalties": {k: round(v, 3) for k, v in comp["penalties"].items()},
                    "rpm_used": comp["rpm_used"], "rpm_limit": rpm, "rpm_eff": comp["rpm_eff"],
                    "tpm_used": comp["tpm_used"], "tpm_limit": tpm,
                    "rpd_used": rpd_used, "rpd_limit": rpd, "rpd_remaining": rpd_remaining,
                    **self._token_quota_view(spec, st),
                    "inflight": inflight, "max_inflight": inflight_max,
                    "latency_ms": int(round(comp["latency_sec"] * 1000)),
                    "cooling_sec": int(cool + 0.999) if cool > 0 else 0,
                    "wait_sec": None if wait >= 1e9 or status in ("disabled", "provider_off", "nokey")
                                 else round(max(0.0, wait), 2),
                    "status": status, "eligible": eligible,
                    "pinned": bool(pin_by_alias.get(alias_by_cat.get(cat, "auto")) == mid),
                    "rank": None, "selected": False,
                })

        # 每个类别各自排名：auto / autof / autom 只在本类别内比较得分与接单，跨类别不互相排名
        rows_by_id = {r["id"]: r for r in rows}
        ai_stats = self._ai_stats_public()
        with self._lock:
            ai_last_all = copy.deepcopy(self._ai_last)
        categories = {}
        aliases = []
        for cat_id, cat_name, alias in MODEL_CATEGORIES:
            stg = strategies[cat_id]
            c_rows = [r for r in rows if r["category"] == cat_id]
            c_ranked = sorted([r for r in c_rows if r["eligible"]],
                              key=lambda r: (-r["score"], -r["priority"], r["id"]))
            for idx, row in enumerate(c_ranked, 1):
                row["rank"] = idx
            c_rest = sorted([r for r in c_rows if not r["eligible"]], key=lambda r: (-r["priority"], r["id"]))
            c_models = c_ranked + c_rest
            pin_id = pin_by_alias.get(alias) or ""
            pinned_here = bool(pin_id)
            top_id = c_ranked[0]["id"] if c_ranked else None
            sel_id = pin_id or top_id
            sel_row = next((r for r in rows if r["id"] == sel_id), None) if sel_id else None
            for r in c_models:
                r["selected"] = bool(sel_id and r["id"] == sel_id)
            weights = {k: float(stg.get(k, v)) for k, v in DEFAULT_SCHED_WEIGHTS.items()}
            cmd_ids = list(stg.get("ai_commander_models") or [])
            eff_cmds = []
            for cid in cmd_ids:
                cr = rows_by_id.get(cid)
                if cr:
                    eff = {k: cr.get(k) for k in (
                        "id", "display_name", "provider_name", "provider_id", "category",
                        "ai_siliconflow", "ai_recommended", "enabled", "eligible", "status",
                        "tags", "rpd_used", "rpd_limit", "rpd_remaining",
                        "token_quota", "token_used", "token_remaining", "token_exhausted",
                        "rpm_used", "rpm_eff", "rpm_limit", "tpm_used", "tpm_limit",
                        "inflight", "max_inflight", "latency_ms", "cooling_sec")}
                    eff["available"] = bool(cr.get("eligible"))
                    eff_cmds.append(eff)
                else:
                    eff_cmds.append({"id": cid, "display_name": cid, "provider_name": "模型不存在或已移除",
                                     "enabled": False, "eligible": False, "available": False,
                                     "status": "missing"})
            ai_bundle = {
                "configured_mode": stg["sched_mode"],
                "commanders": cmd_ids,
                "goal": stg.get("ai_goal") or "",
                "timeout_s": int(stg.get("ai_timeout_s") or 6),
                "effective_commanders": eff_cmds,
                "last": ai_last_all.get(str(cat_id)),
                "stats": ai_stats,
                "candidate_count": sum(1 for r in c_rows
                                       if r.get("enabled") and r["id"] not in cmd_ids),
            }
            bundle = {
                "category": cat_id, "alias": alias, "name": cat_name,
                "mode": stg["sched_mode"], "weights": weights,
                "rpm_margin_pct": int(stg["rpm_margin_pct"]),
                "max_queue_wait": float(stg["max_queue_wait"]),
                "custom": category_strategy_custom(settings, cat_id),
                "selected": sel_id, "routed_selected": top_id,
                "selected_name": (sel_row or {}).get("display_name"),
                "selected_provider": (sel_row or {}).get("provider_name"),
                "selected_category": (sel_row or {}).get("category"),
                "selected_score": (sel_row or {}).get("score"),
                "pinned": pinned_here,
                "manual_model": pin_id,
                "ai": ai_bundle,
                "counts": {"models": len(c_rows),
                           "enabled": sum(1 for r in c_rows if r["enabled"]),
                           "eligible": len(c_ranked)},
                "models": c_models,
            }
            categories[str(cat_id)] = bundle
            aliases.append({
                "alias": alias, "category": cat_id, "name": cat_name,
                "models_total": len(c_rows),
                "models_enabled": bundle["counts"]["enabled"],
                "models_eligible": len(c_ranked),
                "selected": sel_id,
                "selected_name": bundle["selected_name"],
                "selected_provider": bundle["selected_provider"],
                "selected_category": bundle["selected_category"],
                "selected_score": bundle["selected_score"],
                "pinned": pinned_here,
                "manual_model": pin_id,
                "mode": bundle["mode"], "weights": weights,
                "rpm_margin_pct": bundle["rpm_margin_pct"],
                "max_queue_wait": bundle["max_queue_wait"],
                "ai_commanders": len(cmd_ids),
                "custom": bundle["custom"],
            })

        focal = categories[str(focal_cat)]
        return {
            "now": int(now), "day": day, "est_tokens": est_tokens,
            "category": focal_cat, "alias": focal["alias"],
            # 顶层 manual_model / pinned 指向当前查看类别的别名；manual_models 给出三个别名各自的固定模型
            "manual_model": focal["manual_model"] or "",
            "manual_models": pin_by_alias,
            "pinned": focal["pinned"],
            "selected": focal["selected"], "routed_selected": focal["routed_selected"],
            "aliases": aliases,
            "categories": categories,
            "mode": focal["mode"], "weights": focal["weights"],
            "rpm_margin_pct": focal["rpm_margin_pct"],
            "max_queue_wait": focal["max_queue_wait"],
            "ai": focal.get("ai"),
            "custom": focal["custom"],
            "quota": {"day": day, "next_reset_at": int(next_reset),
                      "reset_in_sec": int(reset_in), "offset_hours": offset_hours},
            "defaults": {"sched_mode": "score", "weights": dict(DEFAULT_SCHED_WEIGHTS),
                         "rpm_margin_pct": 10, "max_queue_wait": 15.0,
                         "ai_commander_models": [], "ai_goal": "",
                         "ai_timeout_s": 6},
            "counts": focal["counts"],
            "models": focal["models"],
        }

    def recent_logs(self, limit=100):
        """日志列表（不含请求/返回正文，正文通过 get_log 按 lid 单独取，避免列表刷新过大）。"""
        limit = max(1, min(int(limit), LOG_KEEP))
        with self._log_lock:
            items = list(self.logs)[-limit:]
        out = []
        for item in items[::-1]:
            row = {k: v for k, v in item.items() if k not in ("req", "resp")}
            row["has_detail"] = bool(item.get("req") or item.get("resp"))
            out.append(row)
        return out

    def get_log(self, lid):
        with self._log_lock:
            for item in reversed(self.logs):
                if item.get("lid") == lid:
                    return dict(item)
        return None

    def overview(self):
        stats = self.router_stats()
        models = stats["models"]
        providers = self.store.providers_snapshot()
        settings = self.store.get_settings()
        counts = {
            "models": len(models),
            "enabled_models": sum(1 for m in models if m["enabled"]),
            "ready_models": sum(1 for m in models if m["status"] == "ready"),
            "cooling": sum(1 for m in models if m["status"] == "cooling"),
            "providers": len(providers),
            "enabled_providers": sum(1 for p in providers if p.get("enabled")),
            "configured_providers": sum(1 for p in providers if p.get("enabled") and (p.get("api_key") or p.get("no_key"))),
        }
        return {"now": int(time.time()), "day": stats["day"], "quota": stats["quota"],
                "manual_model": stats.get("manual_model", ""), "daily": self.get_daily(),
                "totals": self.get_totals(), "counts": counts,
                "models": models, "recent": self.recent_logs(40),
                "gateway": {"has_key": bool(settings.get("gateway_key"))}}

    def reset_model(self, mid, token=False):
        """重置模型运行时状态；token=True 时额外清零总 Token 已用量（充值后使用）。"""
        with self._lock:
            spec = next((m for m in self.store.models_snapshot() if m["id"] == mid), None)
            if spec is None:
                raise KeyError("模型不存在：%s" % mid)
            st = self._state.get(mid)
            if st is not None:
                st["rpd_used"] = 0
                if token:
                    st["token_used"] = 0
            if token:
                self._usage.setdefault("token_used", {}).pop(mid, None)
            self._cooldown.pop(mid, None)
            self._persist_usage_locked()
        return {"ok": True, "model": mid, "token_reset": bool(token)}

    def reset_usage(self):
        with self._lock:
            for st in self._state.values():
                st["rpd_used"] = 0
            self._cooldown.clear()
            day = self._day_key()
            # 总 Token 额度是生命周期额度，不随「重置今日用量」清零；需要清零请用单模型 Token 重置
            keep_tokens = dict(self._usage.get("token_used") or {})
            self._usage = {"day": day, "rpd": {}, "rpm": self._usage.get("rpm") or {},
                           "daily": {}, "token_used": keep_tokens}
            self._ensure_day_locked(day)
            self._persist_usage_locked()
        return {"ok": True}

    def clear_logs(self):
        with self._log_lock:
            # 递增代次，使清空前已在途、结束才写回的流式日志失效
            self._log_generation += 1
            self.logs.clear()
            self._log_file_lines = 0
            try:
                if self.log_path.exists():
                    self.log_path.unlink()
            except OSError:
                pass
        return {"ok": True}
