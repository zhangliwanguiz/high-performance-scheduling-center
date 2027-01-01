"""tests/test_core.py — 核心链路自测（不联网、不需要真实 API Key）

起一个 mock 上游（模拟 OpenAI 协议），再起网关，验证：
  1. /v1/models 暴露启用模型
  2. model=auto 时按评分选中 busy → 429 → 自动切换 ok 成功
  3. 失败的模型进入冷却（/api/stats 可见）
  4. 指定模型且 strict → 不切换直接报错
  5. 400 类客户端错误不切换，直接透传
  6. RPD 用完 → 429
  7. SSE 流式输出格式
  8. 配置保存可持久化
  9. Anthropic / Gemini 协议转换（单元级）

运行：python tests/test_core.py
"""
import json
import os
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import server as srv  # noqa: E402
from engine import RouterEngine  # noqa: E402
from store import Store  # noqa: E402

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
PASS = 0


def check(name, cond, extra=""):
    global PASS
    if not cond:
        raise AssertionError(f"FAIL: {name} {extra}")
    PASS += 1
    print(f"  [PASS] {name}")


# --------------------------------------------------------------------- mock upstream
class MockUpstream(BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b"{}"
        try:
            body = json.loads(raw)
        except Exception:
            body = {}
        model = body.get("model")
        if model == "busy-model":
            return self._json(429, {"error": {"message": "rate limited (mock)", "type": "rate_limit_error"}})
        if model == "bad-req":
            return self._json(400, {"error": {"message": "bad request (mock)", "type": "invalid_request_error"}})
        return self._json(200, {
            "id": "mock-" + str(model), "object": "chat.completion", "model": model,
            "choices": [{"index": 0, "message": {"role": "assistant", "content": "hello from " + str(model)},
                         "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 5, "completion_tokens": 7, "total_tokens": 12},
        })

    def do_GET(self):
        # 服务商连通性测试走 GET {base}/models
        if self.path.endswith("/models"):
            return self._json(200, {"data": [{"id": "ok-model"}, {"id": "busy-model"}, {"id": "bad-req"}]})
        return self._json(404, {"error": {"message": "not found (mock)"}})

    def _json(self, code, obj):
        data = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


def http_json(url, body=None, headers=None, timeout=15):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", **(headers or {})},
                                 method="POST" if body is not None else "GET")
    try:
        with OPENER.open(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8") or "{}")


def http_text(url, body=None, timeout=15):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"},
                                 method="POST" if body is not None else "GET")
    with OPENER.open(req, timeout=timeout) as r:
        return r.status, r.read().decode("utf-8")


def main():
    # 1) mock 上游
    up = ThreadingHTTPServer(("127.0.0.1", 0), MockUpstream)
    up.daemon_threads = True
    threading.Thread(target=up.serve_forever, daemon=True).start()
    up_port = up.server_address[1]
    up_base = f"http://127.0.0.1:{up_port}/v1"
    print(f"mock upstream: {up_base}")

    # 2) 临时目录 + 配置
    tmp = tempfile.mkdtemp(prefix="rdc_test_")
    os.makedirs(os.path.join(tmp, "config"), exist_ok=True)
    cfg = {
        "version": 1,
        "settings": {
            "host": "127.0.0.1", "port": 0, "gateway_key": "",
            "max_queue_wait": 0.4, "call_timeout": 10,
            "cooldown": 5, "rate_cooldown_max": 5, "overload_cooldown": 5, "net_cooldown": 3,
            "day_offset_hours": -8.0, "sched_mode": "score",
            "w_rpm": 2.0, "w_tpm": 2.0, "w_inflight": 20.0, "w_latency": 1.0, "w_recent": 5.0,
            "rpm_margin_pct": 5,
        },
        "providers": [{
            "id": "p1", "name": "mock", "type": "openai", "base_url": up_base,
            "api_key": "k", "headers": {}, "enabled": True,
        }],
        "models": [
            {"id": "busy", "provider_id": "p1", "remote_name": "busy-model", "rpm": 60, "tpm": 0, "rpd": 0,
             "priority": 100, "max_inflight": 4, "tags": [], "enabled": True},
            {"id": "ok", "provider_id": "p1", "remote_name": "ok-model", "rpm": 60, "tpm": 0, "rpd": 0,
             "priority": 10, "max_inflight": 4, "tags": [], "enabled": True},
            {"id": "badreq", "provider_id": "p1", "remote_name": "bad-req", "rpm": 60, "tpm": 0, "rpd": 0,
             "priority": 5, "max_inflight": 4, "tags": [], "enabled": True},
        ],
    }
    with open(os.path.join(tmp, "config", "router.json"), "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)

    store = Store(tmp)
    engine = RouterEngine(store)
    srv.STATE["engine"] = engine
    srv.STATE["started"] = time.time()

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.Handler)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{httpd.server_address[1]}"
    print("gateway:", base)

    try:
        print("\n[1] /v1/models")
        st, body = http_json(base + "/v1/models")
        ids = [x["id"] for x in body["data"]]
        check("models 列表含三个启用模型", st == 200 and set(ids) == {"busy", "ok", "badreq"}, str(body))

        print("\n[2] model=auto 失败自动切换")
        st, body = http_json(base + "/v1/chat/completions", {
            "model": "auto", "messages": [{"role": "user", "content": "hi"}],
        })
        check("返回 200", st == 200, str(body))
        check("命中切换后的 ok 模型", body.get("model") == "ok", str(body))
        check("内容来自 ok-model", "hello from ok-model" in body["choices"][0]["message"]["content"])
        check("usage token 正确", body["usage"]["total_tokens"] == 12)

        print("\n[3] 失败模型进入冷却（/api/stats）")
        st, stats = http_json(base + "/api/stats")
        sm = {m["id"]: m for m in stats["models"]}
        check("busy 处于冷却", sm["busy"]["cooldown_sec"] > 0, str(sm["busy"]))
        check("ok 正常无冷却", sm["ok"]["cooldown_sec"] == 0)
        check("ok 的 RPD 计数 +1", sm["ok"]["rpd_used"] == 1)

        print("\n[4] 指定模型 + strict：不切换直接报错")
        t0 = time.time()
        st, body = http_json(base + "/v1/chat/completions", {
            "model": "busy", "strict_model": True, "messages": [{"role": "user", "content": "hi"}],
        })
        check("返回错误（非 200）", st != 200, str(body))
        check("严格模式未切换到 ok", body.get("model") is None or body.get("model") != "ok")

        print("\n[5] 400 客户端错误不切换")
        st, body = http_json(base + "/v1/chat/completions", {
            "model": "badreq", "messages": [{"role": "user", "content": "hi"}],
        })
        check("直接返回 400", st == 400, f"{st} {body}")
        check("错误信息透传", "bad request" in json.dumps(body, ensure_ascii=False))

        print("\n[6] RPD 用完 → 429")
        # 只留 ok 一个模型、rpd=1
        cfg2 = json.loads(json.dumps(cfg))
        cfg2["models"] = [m for m in cfg2["models"] if m["id"] == "ok"]
        cfg2["models"][0]["rpd"] = 1
        st, r = http_json(base + "/api/config", cfg2)
        check("配置保存成功", st == 200 and r.get("ok"), str(r)[:200])
        http_json(base + "/api/reset-usage", {})
        st, b1 = http_json(base + "/v1/chat/completions", {"model": "auto", "messages": [{"role": "user", "content": "a"}]})
        check("第 1 次成功", st == 200, str(b1))
        st, b2 = http_json(base + "/v1/chat/completions", {"model": "auto", "messages": [{"role": "user", "content": "b"}]})
        check("第 2 次被 RPD 拦下（429）", st == 429, f"{st} {b2}")

        print("\n[7] SSE 流式")
        http_json(base + "/api/config", cfg)  # 恢复
        http_json(base + "/api/reset-usage", {})
        st, text = http_text(base + "/v1/chat/completions", {
            "model": "ok", "stream": True, "messages": [{"role": "user", "content": "hi"}],
        })
        check("返回 200", st == 200)
        check("是 SSE 帧", text.startswith("data: ") and "chat.completion.chunk" in text, text[:120])
        check("以 [DONE] 结尾", text.strip().endswith("data: [DONE]"))

        print("\n[8] 配置落盘")
        with open(os.path.join(tmp, "config", "router.json"), "r", encoding="utf-8") as f:
            saved = json.load(f)
        check("文件里的模型数为 3", len(saved["models"]) == 3, str(len(saved["models"])))

        print("\n[9] 协议转换单元测试")
        anth = engine._to_anthropic({"messages": [
            {"role": "system", "content": "sys"}, {"role": "user", "content": "hi"}]}, "claude-x")
        check("anthropic 请求转换：system 提取", anth.get("system") == "sys" and anth["messages"][0]["content"] == "hi")
        check("anthropic 请求转换：max_tokens 默认", anth.get("max_tokens") == 1024)
        ao = engine._anthropic_to_openai({"content": [{"type": "text", "text": "hello"}],
                                          "usage": {"input_tokens": 3, "output_tokens": 4},
                                          "stop_reason": "end_turn"})
        check("anthropic 响应转换", ao["content"] == "hello" and ao["total_tokens"] == 7 and ao["finish_reason"] == "stop")
        gm = engine._to_gemini({"messages": [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "yo"}],
                                "system": "s", "temperature": 0.2}, "gemini-x")
        check("gemini 请求转换", gm["contents"][1]["role"] == "model" and gm["systemInstruction"]["parts"][0]["text"] == "s")
        go = engine._gemini_to_openai({"candidates": [{"content": {"parts": [{"text": "ok"}]}}],
                                        "usageMetadata": {"promptTokenCount": 2, "candidatesTokenCount": 3, "totalTokenCount": 5}})
        check("gemini 响应转换", go["content"] == "ok" and go["total_tokens"] == 5)

        print("\n[10] 网关密钥鉴权（可选）")
        cfg3 = json.loads(json.dumps(cfg))
        cfg3["settings"]["gateway_key"] = "secret123"
        http_json(base + "/api/config", cfg3)
        st, body = http_json(base + "/v1/models")
        check("无密钥 401", st == 401, f"{st} {body}")
        st, body = http_json(base + "/v1/models", headers={"Authorization": "Bearer secret123"})
        check("带密钥 200", st == 200)
        st, body = http_json(base + "/v1/models", headers={"X-API-Key": "secret123"})
        check("X-API-Key 鉴权 200", st == 200)
        # 清除网关密钥（__CLEAR__ 语义），后续测试不再需要鉴权
        st, r = http_json(base + "/api/settings", {"gateway_key": "__CLEAR__"})
        check("清除网关密钥成功", st == 200 and r.get("ok"), str(r)[:120])
        st, body = http_json(base + "/v1/models")
        check("清除后无需鉴权", st == 200, f"{st} {body}")

        print("\n[11] 掩码读取与写回不丢密钥")
        st, masked = http_json(base + "/api/config")
        p0 = masked["providers"][0]
        check("provider 密钥被掩码", p0.get("has_key") is True and "api_key" not in p0 and "k***" not in str(p0), str(p0))
        st, r = http_json(base + "/api/config", masked)
        check("掩码配置写回成功", st == 200 and r.get("ok"), str(r)[:200])
        with open(os.path.join(tmp, "config", "router.json"), "r", encoding="utf-8") as f:
            on_disk = json.load(f)
        check("磁盘上的 api_key 仍是原值", on_disk["providers"][0]["api_key"] == "k")

        print("\n[12] 类别与自动调度别名 auto / autof / autom")
        cfg4 = json.loads(json.dumps(cfg))
        cfg4["models"][0]["category"] = 1   # busy -> 类别1
        cfg4["models"][1]["category"] = 2   # ok   -> 类别2
        cfg4["models"][2]["category"] = 3   # badreq -> 类别3
        http_json(base + "/api/config", cfg4)
        http_json(base + "/api/reset-usage", {})
        st, body = http_json(base + "/v1/chat/completions", {"model": "auto", "messages": [{"role": "user", "content": "hi"}]})
        check("auto 只在类别1（全是 busy）→ 全部失败 429", st == 429, f"{st} {body}")
        st, body = http_json(base + "/v1/chat/completions", {"model": "autof", "messages": [{"role": "user", "content": "hi"}]})
        check("autof 只在类别2 → 命中 ok", st == 200 and body.get("model") == "ok", f"{st} {body}")
        st, body = http_json(base + "/v1/chat/completions", {"model": "autom", "messages": [{"role": "user", "content": "hi"}]})
        check("autom 只在类别3（全是 badreq）→ 400 透传", st == 400, f"{st} {body}")
        st, body = http_json(base + "/v1/chat/completions", {"model": "badreq", "messages": [{"role": "user", "content": "hi"}]})
        check("指定具体模型不受类别限制", st == 400, f"{st} {body}")

        print("\n[13] 调度策略预览与固定模型")
        st, pv = http_json(base + "/api/strategy?cat=2&est=1000")
        check("策略预览返回类别与候选", st == 200 and pv["cat"] == 2 and any(c["id"] == "ok" for c in pv["candidates"]), str(pv)[:200])
        check("预览的 next 是 ok", pv.get("next") == "ok")
        st, r = http_json(base + "/api/strategy", {"cat": 2, "fixed_model": "ok"})
        check("固定模型保存成功", st == 200 and r.get("ok"), str(r)[:200])
        st, body = http_json(base + "/v1/chat/completions", {"model": "autof", "messages": [{"role": "user", "content": "hi"}]})
        check("固定后 autof 直接命中 ok", st == 200 and body.get("model") == "ok", f"{st} {body}")
        st, pv = http_json(base + "/api/strategy?cat=2")
        check("预览显示已固定", pv.get("fixed_model") == "ok", str(pv.get("fixed_model")))
        st, r = http_json(base + "/api/strategy", {"cat": 2, "fixed_model": ""})
        check("取消固定成功", st == 200)
        st, r = http_json(base + "/api/strategy", {"cat": 2, "overrides": {"sched_mode": "priority", "w_rpm": 3}})
        check("类别覆盖保存成功", st == 200)
        st, pv = http_json(base + "/api/strategy?cat=2")
        check("覆盖生效 sched_mode=priority", pv.get("sched_mode") == "priority", str(pv.get("sched_mode")))
        st, r = http_json(base + "/api/strategy", {"cat": 2, "overrides": {}})
        check("恢复跟随全局", st == 200)

        print("\n[14] 概览 / 体检 / 日志字段")
        st, ov = http_json(base + "/api/overview")
        check("overview 返回 counts", st == 200 and "counts" in ov and "ready_models" in ov["counts"], str(ov)[:120])
        check("totals 有请求计数", ov.get("totals", {}).get("requests", 0) > 0, str(ov.get("totals")))
        st, hc = http_json(base + "/api/health-check")
        check("health-check 返回分数", st == 200 and isinstance(hc.get("score"), int) and "ok" in hc, str(hc)[:120])
        st, lg = http_json(base + "/api/logs?limit=10")
        entry = (lg.get("logs") or [{}])[0]
        check("日志含 code / provider_name / note 字段", "code" in entry and "provider_name" in entry and "note" in entry, str(entry)[:160])

        print("\n[15] /api/settings 部分更新与供应商删除")
        st, r = http_json(base + "/api/settings", {"max_queue_wait": 20})
        check("settings 更新成功", st == 200 and r.get("ok"), str(r)[:120])
        st, masked = http_json(base + "/api/config")
        check("settings 已落为 20", masked["settings"]["max_queue_wait"] == 20, str(masked["settings"].get("max_queue_wait")))
        st, r = http_json(base + "/api/providers/p1/test", {})
        check("供应商连通测试可达 mock", st == 200 and r.get("ok") is True, str(r)[:200])
        st, r = http_json(base + "/api/providers/nope/test", {})
        check("测试不存在的供应商 404", st == 404)
        # DELETE 供应商
        req = urllib.request.Request(base + "/api/providers/p1", method="DELETE")
        try:
            with OPENER.open(req, timeout=15) as resp:
                r = json.loads(resp.read().decode("utf-8")); st = resp.status
        except urllib.error.HTTPError as e:
            st = e.code; r = json.loads(e.read().decode("utf-8") or "{}")
        check("删除供应商成功并连带模型", st == 200 and r.get("deleted") == 1 and len(r.get("deleted_models", [])) == 3, str(r)[:200])
        st, body = http_json(base + "/v1/models")
        check("删除后模型列表为空", st == 200 and body["data"] == [], str(body)[:120])

    finally:
        httpd.shutdown()
        up.shutdown()
        print(f"\n全部通过：{PASS} 项断言")


if __name__ == "__main__":
    main()
