"""server.py — 入口：OpenAI 兼容接口 + 本地管理页面/接口

只用标准库，启动：python server.py [--port 2701] [--host 127.0.0.1] [--open] [--lan]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from engine import RouterEngine
from store import Store

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(BASE_DIR, "web")

STATE = {"engine": None, "started": time.time()}

# 管理接口读取配置时对密钥做掩码；保存时留空 = 保持不变，"__CLEAR__" = 清除
MASK = "••••"


def mask_key(k: str) -> str:
    k = str(k or "")
    if not k:
        return ""
    if len(k) <= 8:
        return MASK
    return "••••" + k[-4:]


class Handler(BaseHTTPRequestHandler):
    server_version = "RouteDeckCore/1.1"

    # ---------- helpers ----------
    def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, status: int, obj, extra: dict | None = None):
        self._send(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", extra)

    def _body(self) -> dict:
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        raw = self.rfile.read(n) if n > 0 else b""
        if not raw:
            return {}
        try:
            obj = json.loads(raw.decode("utf-8", errors="replace"))
            return obj if isinstance(obj, dict) else {}
        except Exception:
            return {}

    @property
    def engine(self) -> RouterEngine:
        return STATE["engine"]

    def _is_local(self) -> bool:
        host = self.client_address[0]
        return host in ("127.0.0.1", "::1", "localhost")

    def _gateway_ok(self) -> bool:
        key = str(self.engine.cfg["settings"].get("gateway_key") or "")
        if not key:
            return True
        h = (self.headers.get("Authorization") or "").strip()
        if h == f"Bearer {key}":
            return True
        return (self.headers.get("X-API-Key") or "").strip() == key

    # ---------- verbs ----------
    def do_OPTIONS(self):
        self._send(204, b"", "text/plain", {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Requested-With, X-API-Key",
            "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        })

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        # ---- 静态文件（白名单） ----
        if path in ("/", "/index.html"):
            return self._serve_file("index.html")
        m = re.fullmatch(r"/(style\.css|playground\.css|app\.js|favicon\.svg)", path)
        if m:
            return self._serve_file(m.group(1), static=True)
        m = re.fullmatch(r"/js/([a-z0-9._-]+\.js)", path)
        if m:
            return self._serve_file(os.path.join("js", m.group(1)), static=True)

        if path == "/health":
            return self._json(200, {
                "ok": True,
                "uptime_s": int(time.time() - STATE["started"]),
                "models": len([m for m in self.engine.cfg.get("models", []) if m.get("enabled", True)]),
                "providers": len(self.engine.cfg.get("providers", [])),
            })

        if path == "/v1/models":
            if not self._gateway_ok():
                return self._json(401, {"error": {"message": "invalid api key", "type": "authentication_error"}})
            return self._json(200, self.engine.public_models())

        # -------- admin (local only) --------
        if path.startswith("/api/"):
            if not self._is_local():
                return self._json(403, {"error": {"message": "admin api is local only"}})
            qs = urllib.parse.parse_qs(parsed.query)
            if path == "/api/config":
                return self._json(200, self._masked_config())
            if path == "/api/stats":
                return self._json(200, self.engine.stats())
            if path == "/api/overview":
                return self._json(200, self.engine.overview())
            if path == "/api/health-check":
                return self._json(200, self.engine.health_check())
            if path == "/api/strategy":
                try:
                    cat = int((qs.get("cat") or ["1"])[0])
                    est = int((qs.get("est") or ["1000"])[0])
                except ValueError:
                    return self._json(400, {"error": {"message": "cat/est must be int"}})
                return self._json(200, self.engine.strategy_preview(cat, max(1, min(est, 2000000))))
            if path == "/api/logs":
                limit = int((qs.get("limit") or ["100"])[0] or 100)
                return self._json(200, {"logs": self.engine.store.read_logs(limit)})
            return self._json(404, {"error": {"message": "not found"}})

        return self._json(404, {"error": {"message": "not found"}})

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self._body()

        if path == "/v1/chat/completions":
            if not self._gateway_ok():
                return self._json(401, {"error": {"message": "invalid api key", "type": "authentication_error"}})
            if not body.get("messages"):
                return self._json(400, {"error": {"message": "messages is required", "type": "invalid_request_error"}})
            stream = bool(body.get("stream"))
            res = self.engine.handle_chat(body, stream=stream)
            if stream and "sse" in res:
                data = res["sse"].encode("utf-8")
                return self._send(200, data, "text/event-stream; charset=utf-8", {
                    "Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*",
                })
            return self._json(res.get("status", 500), res.get("json", {"error": {"message": "unknown"}}),
                              {"Access-Control-Allow-Origin": "*"})

        # -------- admin (local only) --------
        if path.startswith("/api/"):
            if not self._is_local():
                return self._json(403, {"error": {"message": "admin api is local only"}})

            if path == "/api/config":
                cfg = dict(body if "settings" in body else (body.get("config") or {}))
                self._merge_keys_back(cfg)
                try:
                    saved = self.engine.save_config(cfg)
                except Exception as e:
                    return self._json(400, {"error": {"message": f"save failed: {e}"}})
                STATE["engine"].reload()
                return self._json(200, {"ok": True, "config": self._masked_config(saved)})

            if path == "/api/settings":
                try:
                    res = self.engine.set_settings(body)
                except Exception as e:
                    return self._json(400, {"error": {"message": f"save failed: {e}"}})
                return self._json(200, {"ok": True, **res})

            if path == "/api/strategy":
                # 保存某个类别的策略：{cat, sched_mode?, overrides?, fixed_model?}
                try:
                    cat = int(body.get("cat") or 1)
                except (TypeError, ValueError):
                    return self._json(400, {"error": {"message": "cat must be int"}})
                if cat not in (1, 2, 3):
                    return self._json(400, {"error": {"message": "cat must be 1/2/3"}})
                s = self.engine.cfg["settings"]
                ov = s.setdefault("cat_overrides", {"1": {}, "2": {}, "3": {}}).setdefault(str(cat), {})
                if isinstance(body.get("overrides"), dict):
                    for k, v in body["overrides"].items():
                        if k in ("sched_mode", "w_rpm", "w_tpm", "w_inflight", "w_latency", "w_recent",
                                 "rpm_margin_pct", "max_queue_wait"):
                            ov[k] = v
                if "fixed_model" in body:
                    fm = s.setdefault("fixed_model", {"1": "", "2": "", "3": {}})
                    fm[str(cat)] = str(body.get("fixed_model") or "")
                self.engine.store.save_config(self.engine.cfg)
                return self._json(200, {"ok": True})

            if path in ("/api/reset-usage", "/api/usage/reset"):
                self.engine.reset_usage()
                return self._json(200, {"ok": True})

            if path == "/api/logs/clear":
                self.engine.clear_logs()
                return self._json(200, {"ok": True})

            if path == "/api/test":
                mid = str(body.get("model_id") or body.get("id") or "").strip()
                if not mid:
                    return self._json(400, {"error": {"message": "model_id required"}})
                payload = {"model": mid, "strict_model": True, "max_tokens": 16,
                           "messages": [{"role": "user", "content": "ping, reply with OK"}]}
                res = self.engine.handle_chat(payload, stream=False)
                if res.get("status") == 200:
                    content = res.get("json", {}).get("choices", [{}])[0].get("message", {}).get("content")
                    return self._json(200, {"ok": True, "status": 200, "result": content})
                err = res.get("json", {}).get("error", {})
                return self._json(200, {"ok": False, "status": res.get("status"),
                                        "result": err.get("message") if isinstance(err, dict) else str(err)})

            m = re.fullmatch(r"/api/providers/([^/]+)/test", path)
            if m:
                pid = urllib.parse.unquote(m.group(1))
                p = next((x for x in self.engine.cfg["providers"] if x.get("id") == pid), None)
                if not p:
                    return self._json(404, {"error": {"message": f"provider not found: {pid}"}})
                return self._json(200, self.engine.provider_test(p))

            return self._json(404, {"error": {"message": "not found"}})

        return self._json(404, {"error": {"message": "not found"}})

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path.startswith("/api/"):
            if not self._is_local():
                return self._json(403, {"error": {"message": "admin api is local only"}})
            m = re.fullmatch(r"/api/providers/([^/]+)", path)
            if m:
                pid = urllib.parse.unquote(m.group(1))
                if not any(x.get("id") == pid for x in self.engine.cfg["providers"]):
                    return self._json(404, {"error": {"message": f"provider not found: {pid}"}})
                res = self.engine.delete_provider(pid)
                return self._json(200, {"ok": True, **res})
        return self._json(404, {"error": {"message": "not found"}})

    # ---------- config masking ----------
    def _masked_config(self, cfg: dict | None = None) -> dict:
        cfg = cfg if cfg is not None else self.engine.cfg
        out = json.loads(json.dumps(cfg, ensure_ascii=False))  # deep copy
        provs_out = []
        for p in out.get("providers") or []:
            key = str(p.pop("api_key", "") or "")
            p["has_key"] = bool(key)
            p["api_key_masked"] = mask_key(key)
            p.pop("no_key", None)
            provs_out.append(p)
        out["providers"] = provs_out
        s = out.get("settings") or {}
        gw = str(s.pop("gateway_key", "") or "")
        s["has_gateway_key"] = bool(gw)
        s["gateway_key_masked"] = mask_key(gw)
        out["paths"] = {"config": os.path.join("config", "router.json"),
                        "usage": os.path.join("data", "usage.json"),
                        "logs": os.path.join("data", "logs.jsonl")}
        return out

    def _merge_keys_back(self, cfg: dict) -> None:
        """把前端掩码后的密钥还原：留空/掩码 = 保持不变；__CLEAR__ = 清除。"""
        old = {p.get("id"): p for p in self.engine.cfg.get("providers", [])}
        for p in cfg.get("providers") or []:
            if not isinstance(p, dict):
                continue
            raw = str(p.get("api_key") or "")
            old_p = old.get(p.get("id")) or {}
            old_key = str(old_p.get("api_key") or "")
            if raw == "__CLEAR__":
                p["api_key"] = ""
            elif raw and raw != mask_key(old_key):
                p["api_key"] = raw
            else:
                p["api_key"] = old_key
            p.pop("has_key", None)
            p.pop("api_key_masked", None)
        s = cfg.get("settings")
        if isinstance(s, dict):
            gw = str(s.get("gateway_key") or "")
            old_gw = str(self.engine.cfg["settings"].get("gateway_key") or "")
            if gw == "__CLEAR__":
                s["gateway_key"] = ""
            elif gw and gw != mask_key(old_gw):
                s["gateway_key"] = gw
            else:
                s["gateway_key"] = old_gw
            s.pop("has_gateway_key", None)
            s.pop("gateway_key_masked", None)

    # ---------- static ----------
    def _serve_file(self, rel: str, static: bool = False):
        p = os.path.normpath(os.path.join(WEB_DIR, rel))
        if not p.startswith(WEB_DIR) or not os.path.isfile(p):
            return self._json(404, {"error": {"message": "not found"}})
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".svg": "image/svg+xml",
        }.get(os.path.splitext(p)[1], "application/octet-stream")
        with open(p, "rb") as f:
            self._send(200, f.read(), ctype, {"X-Content-Type-Options": "nosniff"})

    def log_message(self, fmt, *args):  # 不刷屏，写文件
        try:
            with open(os.path.join(BASE_DIR, "data", "server.log"), "a", encoding="utf-8") as f:
                f.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))
        except OSError:
            pass


def _lan_ip() -> str:
    """取一个本机局域网 IPv4（仅用于横幅展示）。"""
    try:
        sck = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sck.connect(("8.8.8.8", 80))
        ip = sck.getsockname()[0]
        sck.close()
        if ip and not ip.startswith("127."):
            return ip
    except Exception:
        pass
    return "<本机局域网IP>"


def _port_occupant(port: int) -> tuple[str, str]:
    """返回占用端口的 (PID, 进程名)，找不到返回 ("", "")。"""
    try:
        out = subprocess.run(["netstat", "-ano"], capture_output=True, text=True,
                             encoding="gbk", errors="replace", timeout=10).stdout
        pid = ""
        for line in out.splitlines():
            parts = line.split()
            # TCP    0.0.0.0:2701    0.0.0.0:0    LISTENING    1234
            if len(parts) >= 5 and parts[3].upper() == "LISTENING" and parts[1].rsplit(":", 1)[-1] == str(port):
                pid = parts[4]
                break
        if not pid or pid == "0":
            return "", ""
        tl = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                            capture_output=True, text=True, encoding="gbk", errors="replace", timeout=10).stdout
        name = tl.split(",")[0].strip().strip('"') if tl.strip() else ""
        return pid, name or "未知进程"
    except Exception:
        return "", ""


def main():
    ap = argparse.ArgumentParser(description="Route Deck Core — 多模型网关")
    ap.add_argument("--host", default=None)
    ap.add_argument("--port", type=int, default=None)
    ap.add_argument("--open", action="store_true")
    ap.add_argument("--lan", action="store_true", help="监听 0.0.0.0，允许局域网设备调用 /v1 接口（管理台仍仅限本机）")
    args = ap.parse_args()

    store = Store(BASE_DIR)
    engine = RouterEngine(store)
    STATE["engine"] = engine
    s = engine.cfg["settings"]
    if args.lan:
        host = "0.0.0.0"
    else:
        host = args.host or s.get("host") or "127.0.0.1"
    port = int(args.port or s.get("port") or 2701)

    data_dir = os.path.join(BASE_DIR, "data")
    os.makedirs(data_dir, exist_ok=True)
    pid_path = os.path.join(data_dir, "server.pid")
    stop_path = os.path.join(data_dir, ".stop_requested")
    for p in (stop_path,):
        try:
            if os.path.exists(p):
                os.remove(p)
        except OSError:
            pass

    # Windows 下 SO_REUSEADDR 允许双重绑定已监听端口，必须先主动检测占用者
    opid, oname = _port_occupant(port)
    if opid:
        print(f"[错误] 端口 {port} 已被占用 → {oname} (PID={opid})")
        if oname.lower().find("python") >= 0:
            print("占用者很可能是之前启动的本服务：请先运行「关闭代理调度中心.bat」。")
        else:
            print(f"处理办法：在任务管理器结束 {oname}（PID={opid}），或改用其他端口。")
        input("按回车键关闭…")
        return 1

    class _Srv(ThreadingHTTPServer):
        allow_reuse_address = False  # 防止 Windows 双重绑定

    try:
        httpd = _Srv((host, port), Handler)
    except OSError as e:
        print(f"[错误] 无法监听 {host}:{port} —— {e}")
        opid, oname = _port_occupant(port)
        if opid:
            print(f"原因：端口 {port} 已被进程占用 → {oname} (PID={opid})")
            print("处理办法：先关闭占用该端口的程序（任务管理器结束对应进程），再重新启动。")
        else:
            print("常见原因：端口被占用（任务管理器结束旧的 python 进程，或换一个端口）。")
        input("按回车键关闭…")
        return 1
    httpd.daemon_threads = True

    with open(pid_path, "w", encoding="utf-8") as f:
        f.write(str(os.getpid()))

    # 关闭脚本通过创建 data/.stop_requested 通知本进程优雅退出
    def _watch_stop():
        while True:
            if os.path.exists(stop_path):
                threading.Thread(target=httpd.shutdown, daemon=True).start()
                return
            time.sleep(0.4)

    threading.Thread(target=_watch_stop, daemon=True).start()

    show_host = "127.0.0.1" if host in ("0.0.0.0", "") else host
    print("=" * 58)
    print(" Route Deck Core 已启动（代理调度中心）")
    if host == "0.0.0.0":
        print(f"  管理台（仅本机）  http://127.0.0.1:{port}/")
        print(f"  局域网 AI 接口    http://{_lan_ip()}:{port}/v1")
        print("  说明：局域网设备只能调用 /v1/* 接口；管理台与 /api/* 仅限本机。")
        print("  若局域网设备连不上：在 Windows 防火墙放行 python.exe（专用网络）或入站 TCP 端口 " + str(port) + "。")
    else:
        print(f"  管理台    http://{show_host}:{port}/")
        print(f"  接口      http://{show_host}:{port}/v1/chat/completions")
        print(f"  模型列表  http://{show_host}:{port}/v1/models")
    print("  停止方式：运行「关闭代理调度中心.bat」，或直接关闭本窗口 / Ctrl+C")
    print("=" * 58)
    if args.open:
        try:
            import webbrowser
            webbrowser.open(f"http://127.0.0.1:{port}/")
        except Exception:
            pass
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")
    httpd.server_close()
    try:
        if os.path.exists(pid_path) and open(pid_path, encoding="utf-8").read().strip() == str(os.getpid()):
            os.remove(pid_path)
        if os.path.exists(stop_path):
            os.remove(stop_path)
    except OSError:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
