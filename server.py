#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""代理调度中心 · 服务入口（仅依赖 Python 标准库）

  python server.py            # 默认监听 127.0.0.1:2701，同时托管可视化界面
  python server.py --open     # 启动后自动打开浏览器
  python server.py --lan      # 局域网模式：监听 0.0.0.0，打印局域网访问地址
  python server.py --port 2702

对外接口（OpenAI 兼容，也是局域网开放模式下唯一允许外部访问的接口）：
  POST /v1/chat/completions   # model="auto" 自动调度；也可指定某个公开模型 ID
  GET  /v1/models
  GET  /health（仅本机）

管理接口：/api/*、静态页面与资源（仅本机回环地址可访问）
安全模型：
  - 任何非回环来源（局域网其他设备）只能访问 AI_PUBLIC_PATHS 精确白名单内的接口，
    其余所有路径 / 方法一律返回与未知路径相同的 404，避免被探测与越权；
  - 本机回环来源访问管理页面与管理接口时校验 Host（防 DNS Rebinding）与 Origin（防跨站）。
"""
import argparse
import codecs
import datetime
import gzip
import hmac
import http.client
import ipaddress
import json
import os
import re
import shutil
import socket
import sys
import tempfile
import threading
import time
import traceback
import urllib.parse
import webbrowser
import zipfile
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import engine as engine_mod
import store as store_mod
from engine import RouterEngine, StreamBody, extract_error, extract_completion

try:
    import free_quota as free_quota_mod
except Exception:  # pragma: no cover - 免费额度模块异常不应影响调度服务启动
    free_quota_mod = None

APP_DIR = Path(__file__).resolve().parent
WEB_DIR = APP_DIR / "web"
MAX_BODY = 32 * 1024 * 1024  # 含多模态图片 base64 的试聊请求体可能较大

STATIC_FILES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/style.css": "style.css",
    "/playground.css": "playground.css",
    "/app.js": "app.js",
    "/free-quota.css": "free-quota.css",
    "/js/playground.js": "js/playground.js",
    "/js/pg-markdown.js": "js/pg-markdown.js",
    "/js/pg-media.js": "js/pg-media.js",
}
# /vendor/* 与 /js/* 走白名单目录（禁止路径穿越）
ASSET_PREFIXES = ("/vendor/", "/js/")
# 局域网开放模式下，非本机来源唯一可访问的接口：精确匹配，不做前缀/模糊匹配
AI_PUBLIC_PATHS = frozenset((
    "/v1/chat/completions",
    "/v1/completions",
    "/chat/completions",
    "/v1/models",
    "/models",
))
NOT_FOUND_BODY = {"error": {"message": "not found"}}
MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}


def _chunk_usage(u):
    """从流式分片里的 usage 字段归一化出 prompt/completion/total tokens；无效返回 {}。"""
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


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class _AuthFailLimiter:
    """网关密钥暴力尝试限速：同一来源 IP 在窗口期内失败次数过多时短暂封禁。"""

    def __init__(self, limit=20, window=60.0, block=60.0):
        self.limit = limit
        self.window = window
        self.block = block
        self.lock = threading.Lock()
        self.fails = {}   # ip -> deque[timestamp]
        self.banned = {}  # ip -> 解封时间

    def blocked(self, ip):
        if not ip:
            return False
        now = time.time()
        with self.lock:
            until = self.banned.get(ip, 0)
            if until and until > now:
                return True
            if until:
                self.banned.pop(ip, None)
            return False

    def fail(self, ip):
        if not ip:
            return
        now = time.time()
        with self.lock:
            q = self.fails.setdefault(ip, deque())
            q.append(now)
            while q and now - q[0] > self.window:
                q.popleft()
            if len(q) >= self.limit:
                self.banned[ip] = now + self.block
                q.clear()
            # 防止大量不同 IP 撑爆内存（正常局域网场景不会触发）
            if len(self.fails) > 4096:
                for key in list(self.fails)[:1024]:
                    if key != ip:
                        self.fails.pop(key, None)

    def reset(self, ip):
        if not ip:
            return
        with self.lock:
            self.fails.pop(ip, None)


def _collect_allowed_hosts(bind_host):
    """管理界面 / 管理接口允许的 Host 名（防 DNS Rebinding）：本机名 + 本机各网卡 IP + 绑定地址。"""
    hosts = {"127.0.0.1", "localhost", "::1"}
    try:
        hosts.add(socket.gethostname().lower())
        fqdn = socket.getfqdn()
        if fqdn:
            hosts.add(str(fqdn).lower())
    except OSError:
        pass
    try:
        for ip in _lan_ipv4_addresses():
            hosts.add(str(ip).lower())
    except Exception:
        pass
    bh = str(bind_host or "").strip().lower()
    if bh and bh not in ("0.0.0.0", "::", ""):
        hosts.add(bh.strip("[]"))
    return hosts


class CenterServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    # 默认 listen backlog=5，突发并发时超过 5 个连接会被操作系统直接拒绝
    # (ConnectionRefusedError)。调大队列，让请求能排队进入 accept 循环。
    request_queue_size = 512

    def handle_error(self, request, client_address):
        """客户端主动断开（浏览器预连接取消、健康检查等）是正常现象，不打印整段堆栈。"""
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
            return
        if isinstance(exc, OSError) and getattr(exc, "winerror", None) in (10038, 10053, 10054, 10061):
            return
        super().handle_error(request, client_address)

    def __init__(self, addr, store, engine):
        super().__init__(addr, Handler)
        self.store = store
        self.engine = engine
        # 免费 AI 调用接口额度：只读聚合公开数据源，状态独立存 data/free_quota/，仅本机管理接口可访问
        self.free_quota = None
        if free_quota_mod is not None:
            try:
                self.free_quota = free_quota_mod.create_service(store.home, store, engine)
            except Exception as exc:  # pragma: no cover
                sys.stderr.write("[free_quota] 初始化失败：%s\n" % exc)
        self.bind_host = str(addr[0])
        # 绑定在非回环地址（0.0.0.0 / 局域网 IP）即视为「局域网开放模式」
        self.lan_exposed = self.bind_host not in ("127.0.0.1", "localhost", "::1")
        self.allowed_hosts = _collect_allowed_hosts(self.bind_host)
        self.auth_limiter = _AuthFailLimiter()
        self.blocked_lock = threading.Lock()
        self.blocked_recent = deque(maxlen=40)  # 最近被拦截的局域网请求（仅本机可查看）
        self.blocked_total = 0

    def server_close(self):
        try:
            if getattr(self, "free_quota", None) is not None:
                self.free_quota.stop_background()
        except Exception:
            pass
        try:
            super().server_close()
        except Exception:
            pass


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "RouteDeck"
    sys_version = ""

    # ---------------- 基础响应 ----------------
    def log_message(self, fmt, *args):
        pass

    def version_string(self):
        # 不暴露 Python 版本等指纹信息
        return self.server_version

    def _cors_headers(self):
        return {"Access-Control-Allow-Origin": "*"}

    def _response_headers(self, extra=None, cors=False):
        # 所有响应统一附加基础安全头；管理侧资源再额外禁止被嵌入（防点击劫持）
        merged = {}
        if extra:
            for k, v in extra.items():
                if v is not None:
                    merged[k] = v
        merged.setdefault("X-Content-Type-Options", "nosniff")
        is_internal = not self._is_ai_path(urllib.parse.urlsplit(self.path).path)
        if is_internal:
            merged.setdefault("X-Frame-Options", "DENY")
            merged.setdefault("Referrer-Policy", "no-referrer")
            merged.setdefault("Cross-Origin-Resource-Policy", "same-origin")
        for k, v in merged.items():
            self.send_header(k, str(v))
        if cors:
            self.send_header("Access-Control-Allow-Origin", "*")
        if self.close_connection:
            self.send_header("Connection", "close")

    def _send_bytes(self, code, raw, content_type="application/json; charset=utf-8", extra=None, cors=False):
        if isinstance(raw, str):
            raw = raw.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        self._response_headers(extra, cors)
        self.end_headers()
        try:
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, OSError):
            pass

    def _send_stream(self, code, resp, content_type, extra=None, chunk_size=65536):
        """按块转发侧车响应，避免大文件导出在主服务与侧车双份驻留内存。"""
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        length = resp.headers.get("Content-Length")
        if length:
            self.send_header("Content-Length", length)
        else:
            self.close_connection = True
        self._response_headers(extra)
        self.end_headers()
        try:
            while True:
                chunk = resp.read(chunk_size)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, OSError, http.client.HTTPException):
            pass

    def _send_json(self, code, obj, extra=None, cors=False):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        if extra is None:
            extra = {"Cache-Control": "no-store"}
        self._send_bytes(code, raw, "application/json; charset=utf-8", extra, cors)

    def _send_api_error(self, code, message):
        self._send_json(code, {"error": {"message": str(message)}})

    # ---------------- 访问控制（局域网隔离） ----------------
    def _security_info(self):
        """本机管理界面展示用的安全状态（该接口本身也仅本机可访问）。"""
        srv = self.server
        settings = srv.store.get_settings()
        with srv.blocked_lock:
            recent = list(srv.blocked_recent)
            total = srv.blocked_total
        local_ips = [ip for ip in _lan_ipv4_addresses()]
        # 按「主对话 → 兼容对话 → 主模型列表 → 兼容模型列表」顺序展示，便于阅读
        order = ("/v1/chat/completions", "/v1/completions", "/chat/completions", "/v1/models", "/models")
        return {
            "lan_mode": bool(srv.lan_exposed),
            "bind_host": srv.bind_host,
            "port": int(srv.server_address[1]),
            "local_only_management": True,
            "lan_allowed_paths": [p for p in order if p in AI_PUBLIC_PATHS],
            "gateway_key_set": bool(str(settings.get("gateway_key") or "")),
            "local_ips": local_ips,
            "blocked_total": total,
            "blocked_recent": recent,
        }

    def _health_check(self):
        """智能体检：汇总配置、额度、依赖与磁盘状态，给出可点击的修复建议（只读，不拉起侧车）。"""
        ov = self.server.engine.overview()
        counts = ov.get("counts") or {}
        settings = self.server.store.get_settings()
        daily = ov.get("daily") or {}
        items = []

        def add(level, title, detail, page, action_text):
            items.append({"level": level, "title": title, "detail": detail,
                          "page": page, "action": action_text})

        if not str(settings.get("gateway_key") or ""):
            add("warn", "建议设置网关密钥", "未设密钥时任何本机程序都能直接调用管理接口和 AI 接口。", "settings", "去设置")
        if counts.get("enabled_providers", 0) == 0:
            add("error", "还没有启用的服务商", "至少启用一个服务商并填写 API Key，调度引擎才能连接上游模型。", "providers", "去配置")
        elif counts.get("configured_providers", 0) == 0:
            add("error", "服务商尚未填写密钥", "已启用服务商但没有可用密钥或免密钥标记，所有请求都会失败。", "providers", "去填密钥")
        if counts.get("enabled_models", 0) == 0:
            add("error", "没有启用的模型", "到「模型路由」启用至少一个模型，或新建模型。", "models", "去启用")
        elif counts.get("ready_models", 0) == 0 and counts.get("cooling", 0) == 0:
            add("warn", "当前没有可接单模型", "模型可能额度用尽或所属服务商未启用，查看模型状态与今日剩余额度。", "models", "查看模型")

        low_rpd = []
        for m in ov.get("models") or []:
            if not m.get("enabled"):
                continue
            limit = int(m.get("rpd_limit") or 0)
            used = int(m.get("rpd_used") or 0)
            if limit > 0 and used >= limit * 0.85:
                low_rpd.append("%s（今日剩余 %d/%d）" % (m.get("id"), max(0, limit - used), limit))
        if low_rpd:
            add("warn", "部分模型今日额度即将用尽", "；".join(low_rpd[:4]) + (" 等 %d 个" % len(low_rpd) if len(low_rpd) > 4 else ""), "models", "查看额度")

        cooling = [m.get("id") for m in (ov.get("models") or []) if m.get("status") == "cooling"]
        if cooling:
            add("info", "%d 个模型正在冷却" % len(cooling), "冷却中的模型会被自动跳过：" + "、".join(cooling[:4]), "overview", "查看状态")

        req_today = int(daily.get("requests") or 0)
        fail_today = int(daily.get("fail") or 0)
        if req_today >= 5 and fail_today * 100 >= req_today * 30:
            add("warn", "今日请求失败率偏高", "今日 %d 次请求中失败 %d 次，可在「请求日志」按状态码排查上游或密钥问题。" % (req_today, fail_today), "logs", "查看日志")

        disk = (self._storage_info().get("disk") or {})
        free = int(disk.get("free") or 0)
        if 0 < free < 2 * 1024 ** 3:
            add("warn", "磁盘剩余空间不足 2GB", "可到「全局设置 → 数据与维护」安全清理旧日志文件。", "settings", "去清理")

        penalty = {"error": 30, "warn": 12, "info": 3}
        score = max(0, 100 - sum(penalty.get(i["level"], 0) for i in items))
        return {"ok": not any(i["level"] == "error" for i in items),
                "score": score, "items": items, "checked_at": int(time.time())}

    def _client_ip(self):
        try:
            return str(self.client_address[0]) if self.client_address else ""
        except (IndexError, TypeError):
            return ""

    def _client_is_loopback(self):
        """仅信任 TCP 连接的对端地址判断来源，绝不采信 X-Forwarded-For 等可伪造请求头。"""
        ip = self._client_ip()
        if not ip:
            return False
        try:
            addr = ipaddress.ip_address(ip.split("%", 1)[0])
            if addr.version == 6 and addr.ipv4_mapped is not None:
                addr = addr.ipv4_mapped
            return addr.is_loopback
        except ValueError:
            return False

    def _host_header_name(self):
        host = (self.headers.get("Host") or "").strip().lower()
        if not host:
            return ""
        if host.startswith("["):
            end = host.find("]")
            return host[1:end] if end > 0 else host
        if host.count(":") == 1:
            return host.rsplit(":", 1)[0]
        return host

    def _host_allowed(self):
        """防 DNS Rebinding：管理页面与管理 API 只接受以本机地址 / 局域网 IP / localhost 访问。"""
        name = self._host_header_name()
        if not name:
            return True  # 极少数 HTTP/1.0 本机工具不带 Host，仍受来源 IP 限制
        if name == "localhost" or name.endswith(".localhost") or name in ("127.0.0.1", "::1"):
            return True
        return name in self.server.allowed_hosts

    @staticmethod
    def _is_ai_path(path):
        return path in AI_PUBLIC_PATHS

    def _note_lan_block(self, path):
        """记录被拦截的局域网请求，供本机在「全局设置」里查看（内存环形缓冲，不落盘）。"""
        srv = self.server
        try:
            with srv.blocked_lock:
                srv.blocked_total += 1
                srv.blocked_recent.appendleft({
                    "time": int(time.time()),
                    "ip": self._client_ip(),
                    "method": self.command,
                    "path": str(path)[:160],
                })
        except Exception:
            pass

    def _request_guard(self, path):
        """统一入口访问控制，在路由之前执行，返回 False 表示已发送拒绝响应。

        规则：
          1) 非本机来源（局域网设备）：只放行 AI_PUBLIC_PATHS 精确匹配的 AI 接口；
             其余任何路径（管理 API、试聊、静态页面、资源、health、图标、未知路径等）
             一律返回与未知路径完全相同的 404，不泄露内部路径是否存在。
          2) 本机来源：放行 AI 接口；访问管理页面 / 管理 API 时校验 Host（防 DNS Rebinding）。
        """
        if not self._client_is_loopback():
            if self._is_ai_path(path):
                return True
            self._note_lan_block(path)
            self._send_json(404, NOT_FOUND_BODY)
            return False
        if self._is_ai_path(path):
            return True
        if not self._host_allowed():
            self._note_lan_block(path)
            self._send_json(403, {"error": {"message": "拒绝访问：请使用 http://127.0.0.1 或 http://localhost 打开管理界面"}})
            return False
        return True

    def _read_raw(self):
        # 标记请求体已消费，避免 _dispatch_write 的 finally 重复排空
        self._body_consumed = True
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            length = 0
        if length <= 0:
            return b""
        if length > MAX_BODY:
            raise ApiError("请求体过大（超过 %dMB）" % (MAX_BODY // (1024 * 1024)), 413)
        return self.rfile.read(length)

    def _read_json(self, required=True):
        raw = self._read_raw()
        if not raw:
            if required:
                raise ApiError("请求体不能为空", 400)
            return {}
        try:
            data = json.loads(raw.decode("utf-8", "ignore"))
        except ValueError:
            raise ApiError("请求体不是合法 JSON", 400)
        if not isinstance(data, dict):
            raise ApiError("请求体必须是 JSON 对象", 400)
        return data

    # ---------------- GET ----------------
    def _api_origin_ok(self):
        """管理接口同源校验：带 Origin 时必须与 Host 一致，防止恶意网页跨站调用本地管理 API。"""
        origin = self.headers.get("Origin")
        if not origin:
            return True
        try:
            parsed = urllib.parse.urlsplit(origin)
        except ValueError:
            return False
        host = (self.headers.get("Host") or "").strip().lower()
        return bool(parsed.netloc) and parsed.netloc.lower() == host

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        try:
            # 访问控制必须在任何路由判断之前：局域网来源除 AI 接口外一律 404
            if not self._request_guard(path):
                return
            if path.startswith("/api/") and not self._api_origin_ok():
                raise ApiError("跨站请求被拒绝：管理接口仅允许同源访问", 403)
            if path in STATIC_FILES:
                self._serve_static(STATIC_FILES[path])
                return
            if path.startswith(ASSET_PREFIXES):
                self._serve_asset(path)
                return
            if path == "/favicon.ico":
                self._send_bytes(204, b"", "image/x-icon")
                return
            if path == "/health":
                self._send_json(200, {"status": "ok", "service": "route-deck",
                                      "version": store_mod.VERSION, "time": int(time.time())})
                return
            if path in ("/v1/models", "/models"):
                self._handle_v1_models()
                return
            if path.startswith("/api/"):
                self._handle_api_get(path, urllib.parse.parse_qs(parsed.query or ""))
                return
            self._send_json(404, {"error": {"message": "not found"}})
        except ApiError as exc:
            if path.startswith("/v1/") or path == "/models":
                self._send_json(exc.status, {"error": {"message": str(exc), "type": "invalid_request_error"}}, cors=True)
            else:
                self._send_api_error(exc.status, exc)
        except Exception as exc:
            traceback.print_exc()
            self._send_api_error(500, "服务器内部错误：%s" % exc)

    def _serve_static(self, filename):
        root = WEB_DIR.resolve()
        try:
            target = (WEB_DIR / filename).resolve()
            target.relative_to(root)
        except (ValueError, OSError):
            self._send_json(404, NOT_FOUND_BODY)
            return
        if not target.is_file():
            self._send_json(404, NOT_FOUND_BODY)
            return
        raw = target.read_bytes()
        ctype = MIME.get(target.suffix.lower(), "application/octet-stream")
        self._send_bytes(200, raw, ctype, {"Cache-Control": "no-cache"})

    def _serve_asset(self, path):
        """/vendor/* 与 /js/* 静态资源：解析后必须仍位于 web/ 目录内，防止路径穿越。"""
        raw_path = path.lstrip("/")
        rel = urllib.parse.unquote(raw_path)
        # 显式拒绝空字节、反斜杠、上级目录等可疑写法（Windows 下反斜杠会被当作路径分隔符）
        if not rel or "\x00" in rel or "\\" in rel or ".." in rel.split("/"):
            self._send_json(404, NOT_FOUND_BODY)
            return
        try:
            root = WEB_DIR.resolve()
            target = (root / rel).resolve()
            target.relative_to(root)
        except (ValueError, OSError):
            self._send_json(404, NOT_FOUND_BODY)
            return
        if not target.is_file():
            self._send_json(404, NOT_FOUND_BODY)
            return
        raw = target.read_bytes()
        ctype = MIME.get(target.suffix.lower(), "application/octet-stream")
        # 第三方库内容固定不变，允许浏览器缓存；自家脚本保持 no-cache，改完刷新即生效
        cache = "public, max-age=86400" if path.startswith("/vendor/") else "no-cache"
        self._send_bytes(200, raw, ctype, {"Cache-Control": cache})

    # ---------------- OPTIONS ----------------
    def do_OPTIONS(self):
        path = urllib.parse.urlsplit(self.path).path
        if not self._client_is_loopback() and not self._is_ai_path(path):
            self._note_lan_block(path)
            self._send_json(404, NOT_FOUND_BODY)
            return
        if self._client_is_loopback() and not self._is_ai_path(path) and not self._host_allowed():
            self._send_json(403, {"error": {"message": "拒绝访问：请使用 http://127.0.0.1 或 http://localhost 打开管理界面"}})
            return
        self.send_response(204)
        # 仅 /v1/* 对外提供跨域调用；管理接口不返回 CORS 放行头，且写请求还要通过同源校验
        internal_api = path.startswith("/api/")
        if not internal_api:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-API-Key")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        else:
            self.send_header("Allow", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", "0")
        self.end_headers()

    # ---------------- POST / PUT / DELETE ----------------
    def do_POST(self):
        self._dispatch_write("POST")

    def do_PUT(self):
        self._dispatch_write("PUT")

    def do_DELETE(self):
        self._dispatch_write("DELETE")

    # HEAD / PATCH / TRACE / CONNECT 等其它方法：局域网来源非 AI 路径统一 404，本机返回 405
    def _other_method(self):
        path = urllib.parse.urlsplit(self.path).path
        if not self._client_is_loopback() and not self._is_ai_path(path):
            self._note_lan_block(path)
            self._send_json(404, NOT_FOUND_BODY)
            return
        self._send_json(405, {"error": {"message": "method not allowed"}}, extra={"Allow": "GET, POST, PUT, DELETE, OPTIONS", "Cache-Control": "no-store"})

    def do_HEAD(self):
        self._other_method()

    def do_PATCH(self):
        self._other_method()

    def do_TRACE(self):
        self._other_method()

    def do_CONNECT(self):
        self._other_method()

    def _dispatch_write(self, method):
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        self._body_consumed = False
        try:
            # 访问控制优先于一切路由：局域网来源除 AI 接口外一律 404
            if not self._request_guard(path):
                return
            if path in ("/v1/chat/completions", "/chat/completions", "/v1/completions"):
                if method != "POST":
                    raise ApiError("method not allowed", 405)
                self._handle_v1_chat()
                return
            if path.startswith("/api/"):
                if not self._api_origin_ok():
                    raise ApiError("跨站请求被拒绝：管理接口仅允许同源访问", 403)
                self._handle_api_write(method, path)
                return
            self._send_json(404, {"error": {"message": "not found"}})
        except ApiError as exc:
            if path.startswith("/v1/") or path == "/chat/completions":
                self._send_json(exc.status, {"error": {"message": str(exc), "type": "invalid_request_error"}}, cors=True)
            else:
                self._send_api_error(exc.status, exc)
        except KeyError as exc:
            self._send_api_error(404, str(exc).strip("'\""))
        except ValueError as exc:
            self._send_api_error(400, str(exc))
        except Exception as exc:
            traceback.print_exc()
            self._send_api_error(500, "服务器内部错误：%s" % exc)
        finally:
            # HTTP/1.1 默认复用连接：任何提前返回或报错的分支都必须排空未读请求体，
            # 否则残留字节会与下一条请求行拼接，导致同一连接上的下一请求 501/400。
            if not getattr(self, "_body_consumed", False):
                self._discard_request_body()
                self._body_consumed = True

    # ---------------- 存储统计 / 统一备份 / 安全清理 ----------------
    def _dir_usage(self, path):
        """返回目录（或文件）的 (字节数, 文件数)；忽略不存在与无权限项。"""
        try:
            p = Path(path)
            if not p.exists():
                return 0, 0
            if p.is_file():
                return p.stat().st_size, 1
            total = files = 0
            for root, dirs, fs in os.walk(p):
                dirs[:] = [d for d in dirs if d not in ("__pycache__", ".git", "node_modules")]
                for f in fs:
                    try:
                        total += (Path(root) / f).stat().st_size
                        files += 1
                    except OSError:
                        pass
            return total, files
        except OSError:
            return 0, 0

    def _storage_info(self):
        home = Path(self.server.store.home)
        data = home / "data"
        logs_file = data / "logs.jsonl"
        backups = []
        try:
            backups = sorted(data.glob("logs.jsonl.bak-*"), key=lambda p: p.name)
        except OSError:
            backups = []
        backup_bytes = sum(self._dir_usage(p)[0] for p in backups)
        log_bytes, log_files = self._dir_usage(logs_file)
        groups = [
            ("config", "配置文件（含服务商与密钥）", [home / "config"], False),
            ("logs", "请求日志（logs.jsonl，含请求与返回内容）", [logs_file], False),
            ("log_backups", "日志轮转备份（可安全清理）", backups, True),
            ("sidecar_logs", "运行日志（data/logs）", [data / "logs"], False),
            ("free_quota", "免费 AI 额度·缓存与领取标记", [data / "free_quota"], False),
            ("usage", "用量与统计（usage.json / stats.json）", [data / "usage.json", data / "stats.json"], False),
        ]
        items = []
        total = 0
        for key, label, paths, cleanable in groups:
            b = f = 0
            for p in paths:
                bb, ff = self._dir_usage(p)
                b += bb
                f += ff
            if key == "log_backups" and backup_bytes and not b:
                b = backup_bytes
            total += b
            items.append({"key": key, "label": label, "bytes": b, "files": f, "cleanable": cleanable})
        # 数据目录下未归类的其它文件（如临时日志、pid 等）
        other = 0
        try:
            for root, dirs, fs in os.walk(data):
                dirs[:] = [d for d in dirs if d not in ("logs", "free_quota", "__pycache__")]
                for f in fs:
                    fp = Path(root) / f
                    if root == str(data) and f in ("logs.jsonl", "usage.json", "stats.json"):
                        continue
                    if root == str(data) and re.match(r"^logs\.jsonl\.bak-", f):
                        continue
                    try:
                        other += fp.stat().st_size
                    except OSError:
                        pass
        except OSError:
            pass
        disk = {}
        try:
            du = shutil.disk_usage(str(home))
            disk = {"total": du.total, "used": du.used, "free": du.free}
        except OSError:
            pass
        return {
            "home": str(home),
            "data_dir": str(data),
            "total_bytes": total + other,
            "other_bytes": other,
            "log_backups": {"count": len(backups), "bytes": backup_bytes, "names": [p.name for p in backups[-10:]]},
            "items": items,
            "disk": disk,
            "backup_note": "核心备份包含配置、免费额度领取标记/缓存；备份内的 router.json 含密钥，请妥善保管。",
        }

    def _storage_cleanup(self, target):
        home = Path(self.server.store.home)
        data = home / "data"
        freed = 0
        details = []
        targets = ["log_backups"] if target in ("", "all_safe", "all") else [str(target)]
        if "log_backups" in targets:
            n = 0
            try:
                for p in data.glob("logs.jsonl.bak-*"):
                    try:
                        sz = p.stat().st_size
                        p.unlink()
                        freed += sz
                        n += 1
                    except OSError:
                        pass
            except OSError:
                pass
            details.append("已删除 %d 个旧日志备份" % n)
        return {"ok": True, "target": target, "freed_bytes": freed, "details": details}

    def _send_zip_download(self, zip_path, filename):
        try:
            size = os.path.getsize(zip_path)
        except OSError:
            raise ApiError("备份文件生成失败", 500)
        self.send_response(200)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Length", str(size))
        self.send_header("Content-Disposition", "attachment; filename=\"routedeck-backup.zip\"; filename*=UTF-8''%s" % urllib.parse.quote(filename))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.end_headers()
        try:
            with open(zip_path, "rb") as fh:
                while True:
                    chunk = fh.read(64 * 1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, OSError):
            pass

    def _handle_backup_download(self, query):
        home = Path(self.server.store.home)
        data = home / "data"
        full = str((query.get("full") or ["0"])[0]).lower() in ("1", "true", "yes", "on")
        stamp = time.strftime("%Y%m%d-%H%M%S")
        filename = "ROUTE-DECK-%s备份-%s.zip" % ("完整" if full else "核心", stamp)
        tmp = tempfile.NamedTemporaryFile(prefix="routedeck-backup-", suffix=".zip", delete=False)
        tmp.close()
        try:
            manifest = {
                "app": "ROUTE DECK 代理调度中心",
                "created_at": datetime.datetime.now().isoformat(timespec="seconds"),
                "scope": "full" if full else "core",
                "includes": [],
                "note": "备份内的 config/router.json 含 API 密钥，请妥善保管，不要公开分享。",
            }
            with zipfile.ZipFile(tmp.name, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
                def add_file(p, arc):
                    try:
                        if Path(p).is_file():
                            zf.write(str(p), arc)
                            manifest["includes"].append(arc)
                    except OSError:
                        pass

                def add_dir(p, arc, skip_parts=()):
                    p = Path(p)
                    if not p.exists():
                        return
                    for root, dirs, fs in os.walk(p):
                        dirs[:] = [d for d in dirs if d not in ("__pycache__", ".git", "node_modules")]
                        for f in sorted(fs):
                            if f in skip_parts:
                                continue
                            fp = Path(root) / f
                            rel = fp.relative_to(p).as_posix()
                            try:
                                zf.write(str(fp), "%s/%s" % (arc, rel))
                                manifest["includes"].append("%s/%s" % (arc, rel))
                            except OSError:
                                pass

                # WAL 模式 SQLite 使用官方在线备份 API 生成一致性快照，避免直接拷贝主库漏掉未 checkpoint 的提交
                def add_sqlite_db(db_src, arc):
                    db_src = Path(db_src)
                    if not db_src.is_file():
                        return
                    snap_path = None
                    try:
                        import sqlite3
                        fd, snap_path = tempfile.mkstemp(prefix="routedeck-db-", suffix=".db")
                        os.close(fd)
                        sc = sqlite3.connect(str(db_src), timeout=15)
                        dc = sqlite3.connect(snap_path)
                        try:
                            with dc:
                                sc.backup(dc)
                        finally:
                            sc.close()
                            dc.close()
                        add_file(snap_path, arc)
                    except Exception:
                        # 在线备份失败（例如极端锁冲突）时退化为直接拷贝，仍保证备份可用
                        add_file(db_src, arc)
                    finally:
                        if snap_path:
                            try:
                                os.unlink(snap_path)
                            except OSError:
                                pass

                add_file(home / "config" / "router.json", "config/router.json")
                for name in ("usage.json", "stats.json"):
                    add_file(data / name, "data/" + name)
                # 免费额度：领取状态/备注与最近一次缓存（可离线恢复，联网后自动更新）
                for name in ("state.json", "catalog.json"):
                    add_file(data / "free_quota" / name, "data/free_quota/" + name)
                zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            self._send_zip_download(tmp.name, filename)
        finally:
            try:
                os.unlink(tmp.name)
            except OSError:
                pass

    # ---------------- 管理 API：读 ----------------
    def _handle_api_get(self, path, query):
        store = self.server.store
        engine = self.server.engine
        if path == "/api/storage":
            self._send_json(200, self._storage_info())
            return
        if path == "/api/backup/download":
            self._handle_backup_download(query)
            return
        if path == "/api/free-quota":
            fq = getattr(self.server, "free_quota", None)
            if fq is None:
                raise ApiError("免费额度服务未启用（free_quota 模块加载失败），请查看服务端日志", 503)
            self._send_json(200, fq.view())
            return
        if path == "/api/overview":
            self._send_json(200, engine.overview())
            return
        if path == "/api/health-check":
            self._send_json(200, self._health_check())
            return
        if path == "/api/stats":
            stats = engine.router_stats()
            stats["daily"] = engine.get_daily()
            stats["totals"] = engine.get_totals()
            self._send_json(200, stats)
            return
        if path == "/api/config":
            cfg = store.public_config()
            cfg["security"] = self._security_info()
            self._send_json(200, cfg)
            return
        if path == "/api/security":
            self._send_json(200, self._security_info())
            return
        if path == "/api/health-check":
            self._send_json(200, self._health_check())
            return
        if path == "/api/models":
            self._send_json(200, {"models": store.models_snapshot(), "stats": engine.router_stats()["models"]})
            return
        if path == "/api/providers":
            providers = [store.public_provider(p) for p in store.providers_snapshot()]
            self._send_json(200, {"providers": providers})
            return
        if path == "/api/logs":
            try:
                limit = int((query.get("limit") or ["100"])[0])
            except ValueError:
                limit = 100
            self._send_json(200, {"logs": engine.recent_logs(limit)})
            return
        if path == "/api/strategy":
            overrides = {}
            try:
                est = int((query.get("est") or ["1000"])[0])
            except (TypeError, ValueError):
                raise ApiError("est（预估 tokens）必须是 1~2000000 的整数", 400)
            if est < 1 or est > 2000000:
                raise ApiError("est（预估 tokens）必须是 1~2000000 的整数", 400)
            for key in ("w_rpm", "w_tpm", "w_inflight", "w_latency", "w_recent",
                        "rpm_margin_pct", "max_queue_wait", "ai_timeout_s"):
                if key not in query or query[key][0] == "":
                    continue
                kind, lo, hi, label = store_mod.SETTINGS_NUM_SPECS[key]
                try:
                    val = int(query[key][0]) if kind == "int" else float(query[key][0])
                except (TypeError, ValueError):
                    raise ApiError("%s 必须是数字" % label, 400)
                if val < lo or val > hi:
                    raise ApiError("%s 需在 %s ~ %s 之间" % (label, lo, hi), 400)
                overrides[key] = val
            if "sched_mode" in query and query["sched_mode"][0] != "":
                mode = query["sched_mode"][0].strip().lower()
                if mode not in store_mod.SETTINGS_SCHED_MODES:
                    raise ApiError("调度模式仅支持 score、priority 或 ai", 400)
                overrides["sched_mode"] = mode
            cat_param = None
            if "cat" in query and query["cat"][0] != "":
                try:
                    cat_param = int(query["cat"][0])
                except (TypeError, ValueError):
                    cat_param = None
                if cat_param not in store_mod.MODEL_CATEGORY_IDS:
                    raise ApiError("cat（模型类别）仅支持 1 / 2 / 3", 400)
            self._send_json(200, engine.strategy_snapshot(est, overrides, cat_param))
            return
        m = re.match(r"^/api/logs/([A-Za-z0-9_-]+)$", path)
        if m:
            entry = engine.get_log(m.group(1))
            if not entry:
                raise ApiError("日志不存在或已被清理（仅保留最近 500 条）", 404)
            self._send_json(200, {"log": entry})
            return
        m = re.match(r"^/api/providers/([^/]+)/reveal-key$", path)
        if m:
            if not self._client_is_loopback():
                raise ApiError("出于安全考虑，已保存的 API Key 明文仅允许在运行调度中心的本机（127.0.0.1）查看；"
                               "其他设备请直接粘贴新密钥覆盖", 403)
            pid = urllib.parse.unquote(m.group(1))
            provider = store.get_provider_raw(pid)
            if not provider:
                raise ApiError("服务商不存在：%s" % pid, 404)
            self._send_json(200, {"id": pid, "api_key": provider.get("api_key") or ""}, {"Cache-Control": "no-store"})
            return
        m = re.match(r"^/api/providers/([^/]+)/remote-models$", path)
        if m:
            pid = urllib.parse.unquote(m.group(1))
            provider = store.get_provider_raw(pid)
            if not provider:
                raise ApiError("服务商不存在：%s" % pid, 404)
            try:
                data = engine.fetch_remote_models(provider)
            except engine_mod.ProviderError as exc:
                raise ApiError(str(exc), 400)
            self._send_json(200, data)
            return
        raise ApiError("接口不存在：%s" % path, 404)

    # ---------------- 管理 API：写 ----------------
    def _handle_free_quota_write(self, method, path):
        fq = getattr(self.server, "free_quota", None)
        if fq is None:
            raise ApiError("免费额度服务未启用（free_quota 模块加载失败），请查看服务端日志", 503)
        if path == "/api/free-quota/refresh":
            # 先完整读完请求体（即使前端传的是空对象），否则 HTTP/1.1 keep-alive 连接上残留字节
            # 会被当成下一个请求的请求行，导致刷新后的下一个接口报 501。
            try:
                self._read_raw()
            except ApiError:
                self.close_connection = True
                raise
            if method != "POST":
                raise ApiError("method not allowed", 405)
            res = fq.refresh(wait_timeout=30)
            if res.get("busy"):
                self._send_json(409, res)
                return
            self._send_json(200, res)
            return
        if path == "/api/free-quota/state":
            if method != "PUT":
                try:
                    self._read_raw()
                except ApiError:
                    self.close_connection = True
                raise ApiError("method not allowed", 405)
            body = self._read_json()
            try:
                updated = fq.update_entry(body)
            except ValueError as exc:
                raise ApiError(str(exc), 400)
            view = fq.view()
            view["ok"] = True
            view["updated_slug"] = updated.get("slug")
            view["updated_entry"] = updated.get("entry")
            self._send_json(200, view)
            return
        if path == "/api/free-quota/settings":
            if method != "PUT":
                try:
                    self._read_raw()
                except ApiError:
                    self.close_connection = True
                raise ApiError("method not allowed", 405)
            body = self._read_json()
            try:
                fq.update_settings(body)
            except ValueError as exc:
                raise ApiError(str(exc), 400)
            view = fq.view()
            view["ok"] = True
            self._send_json(200, view)
            return
        raise ApiError("接口不存在：%s" % path, 404)

    def _handle_api_write(self, method, path):
        store = self.server.store
        engine = self.server.engine

        if path == "/api/free-quota" or path.startswith("/api/free-quota/"):
            self._handle_free_quota_write(method, path)
            return

        if path == "/api/providers" and method == "POST":
            body = self._read_json()
            self._send_json(200, store.create_provider(body))
            return

        if path == "/api/providers/test" and method == "POST":
            body = self._read_json()
            cfg = self._provider_cfg_for_test(body)
            self._send_json(200, engine.test_provider(cfg))
            return

        m = re.match(r"^/api/providers/([^/]+)/test$", path)
        if m and method == "POST":
            pid = urllib.parse.unquote(m.group(1))
            provider = store.get_provider_raw(pid)
            if not provider:
                raise ApiError("服务商不存在：%s" % pid, 404)
            self._send_json(200, engine.test_provider(provider))
            return

        m = re.match(r"^/api/providers/([^/]+)$", path)
        if m:
            pid = urllib.parse.unquote(m.group(1))
            if method == "PUT":
                self._send_json(200, store.update_provider(pid, self._read_json()))
                return
            if method == "DELETE":
                self._send_json(200, store.delete_provider(pid))
                return

        if path == "/api/models" and method == "POST":
            self._send_json(200, store.create_model(self._read_json()))
            return

        if path == "/api/models/reorder" and method == "POST":
            body = self._read_json()
            models = store.reorder_models(body.get("ids"))
            self._send_json(200, {"ok": True, "models": models})
            return

        m = re.match(r"^/api/models/([^/]+)/test$", path)
        if m and method == "POST":
            mid = urllib.parse.unquote(m.group(1))
            self._send_json(200, engine.test_model(mid))
            return

        m = re.match(r"^/api/models/([^/]+)/reset$", path)
        if m and method == "POST":
            mid = urllib.parse.unquote(m.group(1))
            body = self._read_json() or {}
            self._send_json(200, engine.reset_model(mid, token=bool(body.get("token"))))
            return

        m = re.match(r"^/api/models/([^/]+)$", path)
        if m:
            mid = urllib.parse.unquote(m.group(1))
            if method == "PUT":
                self._send_json(200, store.update_model(mid, self._read_json()))
                return
            if method == "DELETE":
                self._send_json(200, store.delete_model(mid))
                return

        if path == "/api/settings" and method == "PUT":
            body = self._read_json()
            result = store.update_settings(body)
            self._send_json(200, {"ok": True, **result})
            return

        if path == "/api/playground/stream" and method == "POST":
            self._handle_playground_stream()
            return

        if path == "/api/playground" and method == "POST":
            self._handle_playground()
            return

        if path == "/api/usage/reset" and method == "POST":
            self._send_json(200, engine.reset_usage())
            return

        if path == "/api/logs/clear" and method == "POST":
            self._send_json(200, engine.clear_logs())
            return

        if path == "/api/storage/cleanup" and method == "POST":
            body = self._read_json()
            target = str((body or {}).get("target") or "all_safe").strip()
            if target not in ("all_safe", "all", "log_backups"):
                raise ApiError("不支持的清理目标：%s" % target, 400)
            self._send_json(200, self._storage_cleanup(target))
            return

        raise ApiError("接口不存在：%s" % path, 404)
    def _provider_cfg_for_test(self, body):
        store = self.server.store
        existing = store.get_provider_raw(body.get("id")) if body.get("id") else None
        if existing:
            base = dict(existing)
            base["enabled"] = True
        else:
            base = {"id": "__test__", "name": "test", "type": "openai", "base_url": "",
                    "api_key": "", "proxy": "inherit", "proxy_url": "", "headers": {},
                    "enabled": True, "no_key": False}
        for key in ("name", "type", "base_url", "proxy", "proxy_url", "no_key"):
            if key in body:
                base[key] = body[key]
        if "headers" in body:
            try:
                base["headers"] = store_mod._parse_headers(body.get("headers"))
            except ValueError as exc:
                raise ApiError(str(exc), 400)
        if "proxy" in body and base.get("proxy") not in store_mod.PROXY_MODES:
            raise ApiError("出口代理选项不合法", 400)
        if "type" in body and base.get("type") not in store_mod.PROVIDER_TYPES:
            raise ApiError("协议类型不合法", 400)
        if not base.get("base_url") or not re.match(r"^https?://[^\s/]+", str(base.get("base_url"))):
            raise ApiError("请先填写合法的 Base URL（http:// 或 https:// 开头）", 400)
        base["base_url"] = str(base["base_url"]).strip().rstrip("/")
        key = body.get("api_key")
        if key and key != "__CLEAR__" and not str(key).startswith("••••"):
            base["api_key"] = str(key).strip()
        base["enabled"] = True
        return base

    # ---------------- 代理接口：认证 ----------------
    def _gateway_ok(self):
        settings = self.server.store.get_settings()
        need = str(settings.get("gateway_key") or "")
        if not need:
            return True
        token = ""
        auth = self.headers.get("Authorization") or ""
        if auth.lower().startswith("bearer "):
            token = auth[7:].strip()
        if not token:
            token = (self.headers.get("X-API-Key") or "").strip()
        if not token:
            return False
        return hmac.compare_digest(token.encode("utf-8"), need.encode("utf-8"))

    def _require_gateway(self):
        ip = self._client_ip()
        limiter = self.server.auth_limiter
        if limiter.blocked(ip):
            raise ApiError("网关密钥尝试过于频繁，请稍后再试", 429)
        if not self._gateway_ok():
            limiter.fail(ip)
            raise ApiError("无效的网关密钥：请在请求头 Authorization: Bearer <网关密钥> 中提供", 401)
        limiter.reset(ip)

    # ---------------- /v1/models ----------------
    def _handle_v1_models(self):
        self._require_gateway()
        store = self.server.store
        models = store.models_snapshot()
        providers = {p["id"]: p for p in store.providers_snapshot()}
        # 三个自动调度别名：auto=类别1，autof=类别2，autom=类别3
        data = [{"id": alias, "object": "model", "created": 0, "owned_by": "route-deck", "category": cid}
                for cid, _name, alias in store_mod.MODEL_CATEGORIES]
        for m in sorted(models, key=lambda x: (-float(x.get("priority") or 0), x["id"])):
            if not m.get("enabled") or not (providers.get(m.get("provider_id")) or {}).get("enabled"):
                continue
            data.append({
                "id": m["id"], "object": "model", "created": 0,
                "owned_by": m.get("provider_id") or "route-deck",
                "category": int(m.get("category") or store_mod.DEFAULT_MODEL_CATEGORY),
            })
        self._send_json(200, {"object": "list", "data": data}, cors=True)

    # ---------------- /v1/chat/completions ----------------
    def _discard_request_body(self):
        """鉴权失败或提前响应时，把未读的请求体读掉再处理下一条请求。

        Windows 下若服务端在仍有未读请求体时直接回包并关闭连接，TCP 会发 RST，
        客户端可能收不到 401/429 响应而报 ConnectionAbortedError；
        而复用 HTTP/1.1 连接时残留字节更会污染下一请求行。
        请求体过大（> 2MB）时不读取，改为标记关闭连接并由响应头带 Connection: close。
        """
        self._body_consumed = True
        try:
            remaining = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            remaining = 0
        if remaining <= 0:
            return
        cap = 2 * 1024 * 1024
        try:
            self.connection.settimeout(5.0)
            while 0 < remaining <= cap:
                chunk = self.rfile.read(min(65536, remaining))
                if not chunk:
                    remaining = 0
                    break
                remaining -= len(chunk)
        except (OSError, ValueError):
            return
        finally:
            try:
                self.connection.settimeout(None)
            except OSError:
                pass
        if remaining > 0:
            self.close_connection = True

    def _handle_v1_chat(self):
        # 先鉴权再读取请求体：未通过网关密钥校验的请求不进入解析 / 缓冲流程
        try:
            self._require_gateway()
        except ApiError:
            self._discard_request_body()
            raise
        try:
            payload = self._read_json()
        except ApiError as exc:
            self._send_json(exc.status, {"error": {"message": str(exc), "type": "invalid_request_error"}}, cors=True)
            return
        messages = payload.get("messages")
        if not isinstance(messages, list) or not messages:
            raise ApiError("messages 必须是非空数组", 400)
        stream = bool(payload.get("stream"))
        requested = payload.get("model")
        if requested is not None:
            requested = str(requested)
        # 严格使用所选模型：body 的 strict_model 字段或 X-Strict-Model 请求头；字段不转发给上游
        strict_flag = payload.pop("strict_model", None)
        strict_model = store_mod._as_bool(strict_flag, False) or \
            store_mod._as_bool(self.headers.get("X-Strict-Model"), False)
        engine = self.server.engine
        code, raw, meta = engine.route(payload, requested, stream=stream, kind="chat",
                                       strict_model=strict_model)
        self._send_proxy_result(code, raw, meta)

    def _send_proxy_result(self, code, raw, meta):
        extra = {
            "X-Used-Model": meta.get("model", "none"),
            "X-Used-Provider": meta.get("provider", "none"),
            "X-Router-Attempts": str(meta.get("attempts", 0)),
            "X-Router-Elapsed-Ms": str(meta.get("elapsed_ms", 0)),
            "X-Request-Id": meta.get("request_id", ""),
        }
        if meta.get("requested"):
            extra["X-Requested-Model"] = str(meta.get("requested"))
        if meta.get("strict"):
            extra["X-Strict-Model"] = "1"
        if meta.get("manual"):
            extra["X-Manual-Model"] = "1"
        if code == 200 and isinstance(raw, StreamBody):
            # 整个流式发送（含响应头阶段）都放进 try/finally：
            # 客户端若在 send_response / end_headers 阶段就断开，上游流也必须关闭，
            # 否则连接泄漏，这条流式日志的旁路采集也不会收尾。
            try:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("X-Accel-Buffering", "no")
                self.send_header("Connection", "close")
                self.send_header("Access-Control-Allow-Origin", "*")
                for k, v in extra.items():
                    self.send_header(k, v)
                self.end_headers()
                self.close_connection = True
                while True:
                    chunk = raw.read(4096)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, OSError):
                pass
            finally:
                raw.close()
            return
        self._send_bytes(code, raw, "application/json; charset=utf-8", extra, cors=True)

    # ---------------- 在线试聊 ----------------
    def _playground_args(self, body):
        """校验并归一化试聊参数，返回 (发给调度引擎的 payload, 优先级模型 ID 或 None, 是否严格使用所选模型)。"""
        messages = body.get("messages")
        if not isinstance(messages, list) or not messages:
            raise ApiError("messages 必须是非空数组", 400)
        if len(messages) > 200:
            raise ApiError("对话消息过多（最多 200 条），请清空对话后重试", 400)
        model = str(body.get("model") or "auto").strip()
        try:
            max_tokens = int(body.get("max_tokens") or 512)
        except (TypeError, ValueError):
            max_tokens = 512
        max_tokens = max(1, min(max_tokens, 16384))
        try:
            temperature = float(body.get("temperature") if body.get("temperature") is not None else 0.3)
        except (TypeError, ValueError):
            temperature = 0.3
        temperature = max(0.0, min(temperature, 2.0))
        strict = store_mod._as_bool(body.get("strict_model"), False)
        payload = {"messages": messages, "max_tokens": max_tokens, "temperature": temperature}
        requested = None if model in ("", "auto") else model
        if requested:
            payload["model"] = requested
        return payload, requested, strict

    def _handle_playground(self):
        """非流式试聊：保持原有返回结构，兼容旧版前端与自动化测试。"""
        body = self._read_json()
        payload, requested, strict_model = self._playground_args(body)
        payload["stream"] = False
        engine = self.server.engine
        code, raw, meta = engine.route(payload, requested, stream=False, kind="playground",
                                       strict_model=strict_model)
        if code == 200:
            content, usage = extract_completion(raw)
            self._send_json(200, {"ok": True, "code": 200, "content": content, "usage": usage, "meta": meta})
            return
        self._send_json(200, {"ok": False, "code": code, "error": extract_error(raw), "meta": meta})

    def _handle_playground_stream(self):
        """流式试聊（SSE）。

        事件协议（每个事件都是 `event: <name>\\ndata: <json>\\n\\n`）：
          meta      —— 路由完成、开始输出前：命中的模型 / 服务商 / 尝试次数 / 首包耗时
          delta     —— 正文增量：{"content": "..."}
          reasoning —— 思考过程增量（部分模型会返回）：{"content": "..."}
          done      —— 正常结束：含最终 usage、总耗时、首字耗时、finish_reason
          error     —— 流中途出错：{"ok": false, "code": ..., "error": "..."}
        调度失败（429/503 等）在发送 SSE 响应头之前以 JSON 返回，结构与 /api/playground 一致。
        浏览器中止请求时，写 socket 会触发 BrokenPipe，此时关闭上游流，调度引擎会把日志标注为「客户端中断」。
        """
        body = self._read_json()
        payload, requested, strict_model = self._playground_args(body)
        payload["stream"] = True
        engine = self.server.engine
        t_start = time.time()
        code, raw, meta = engine.route(payload, requested, stream=True, kind="playground",
                                       strict_model=strict_model)
        if code != 200 or not isinstance(raw, StreamBody):
            if code == 200 and isinstance(raw, (bytes, bytearray)):
                content, usage = extract_completion(raw)
                self._send_json(200, {"ok": True, "code": 200, "content": content, "usage": usage, "meta": meta})
                return
            self._send_json(200, {"ok": False, "code": code, "error": extract_error(raw), "meta": meta})
            return

        def send_event(event, data):
            frame = ("event: %s\ndata: %s\n\n" % (event, json.dumps(data, ensure_ascii=False))).encode("utf-8")
            self.wfile.write(frame)
            self.wfile.flush()

        aborted = False
        err_msg = None
        finish_reason = None
        last_usage = {}
        content_chars = 0
        ttft_ms = None
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("Connection", "close")
            for k, v in (("X-Used-Model", meta.get("model", "none")),
                         ("X-Used-Provider", meta.get("provider", "none")),
                         ("X-Requested-Model", str(meta.get("requested", "") or "auto")),
                         ("X-Router-Attempts", str(meta.get("attempts", 0))),
                         ("X-Request-Id", meta.get("request_id", ""))):
                self.send_header(k, v)
            if meta.get("strict"):
                self.send_header("X-Strict-Model", "1")
            self.end_headers()
            self.close_connection = True
            send_event("meta", {"ok": True, "meta": dict(meta)})

            decoder = codecs.getincrementaldecoder("utf-8")("replace")
            buf = ""
            upstream_done = False
            while not upstream_done:
                chunk = raw.read(4096)
                if not chunk:
                    break
                buf += decoder.decode(chunk)
                lines = buf.split("\n")
                buf = lines.pop()
                deltas, reasonings = [], []
                for line in lines:
                    s = line.strip()
                    if not s.startswith("data:"):
                        continue
                    data_str = s[5:].strip()
                    if not data_str:
                        continue
                    if data_str == "[DONE]":
                        upstream_done = True
                        continue
                    try:
                        obj = json.loads(data_str)
                    except ValueError:
                        continue
                    if not isinstance(obj, dict):
                        continue
                    if obj.get("error"):
                        e = obj["error"]
                        msg = e.get("message") if isinstance(e, dict) else str(e)
                        raise RuntimeError(str(msg or "上游在流式输出中返回错误"))
                    u = _chunk_usage(obj.get("usage"))
                    if u and u["total_tokens"] >= int(last_usage.get("total_tokens") or 0):
                        last_usage = u
                    choices = obj.get("choices")
                    choice = choices[0] if isinstance(choices, list) and choices and isinstance(choices[0], dict) else None
                    if not choice:
                        continue
                    if choice.get("finish_reason"):
                        finish_reason = choice["finish_reason"]
                    d = choice.get("delta") or choice.get("message") or {}
                    if not isinstance(d, dict):
                        continue
                    c = d.get("content")
                    if isinstance(c, list):
                        c = "".join(str(p.get("text") or "") for p in c if isinstance(p, dict))
                    if isinstance(c, str) and c:
                        deltas.append(c)
                    r = d.get("reasoning_content") or d.get("reasoning")
                    if isinstance(r, str) and r:
                        reasonings.append(r)
                if reasonings:
                    send_event("reasoning", {"content": "".join(reasonings)})
                if deltas:
                    text = "".join(deltas)
                    content_chars += len(text)
                    if ttft_ms is None:
                        ttft_ms = int((time.time() - t_start) * 1000)
                    send_event("delta", {"content": text})
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError) as exc:
            aborted = True
        except OSError as exc:
            # 可能是客户端断开，也可能是上游读失败；两者都走收尾逻辑
            aborted = True
            err_msg = str(exc)
        except Exception as exc:
            err_msg = str(exc)
        finally:
            try:
                raw.close()
            except Exception:
                pass

        # 上游流关闭后，调度引擎的旁路采集已把真实 usage 写回日志（含上游未回 usage 时的估算值）
        log_tokens, log_usage, estimated = 0, {}, False
        try:
            for row in engine.recent_logs(80):
                if row.get("rid") == meta.get("request_id"):
                    log_tokens = int(row.get("tokens") or 0)
                    if isinstance(row.get("usage"), dict):
                        log_usage = row["usage"]
                    estimated = bool(row.get("tokens_estimated"))
                    break
        except Exception:
            pass
        final_usage = dict(log_usage) if log_usage else dict(last_usage)
        if final_usage and estimated:
            final_usage["estimated"] = True
        tokens = int(final_usage.get("total_tokens") or log_tokens or 0)
        end_meta = dict(meta)
        end_meta.update({
            "tokens": tokens,
            "elapsed_ms": int((time.time() - t_start) * 1000),
            "ttft_ms": ttft_ms,
            "stream": True,
            "finish_reason": finish_reason,
            "aborted": aborted,
            "chars": content_chars,
        })
        if aborted:
            return
        try:
            if err_msg:
                send_event("error", {"ok": False, "code": 502, "error": err_msg, "usage": final_usage, "meta": end_meta})
            else:
                send_event("done", {"ok": True, "code": 200, "usage": final_usage, "meta": end_meta,
                                    "finish_reason": finish_reason, "chars": content_chars})
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, OSError):
            pass


# ---------------- 启动 ----------------
def build_server(host, port, home=None):
    store = store_mod.ConfigStore(home)
    engine = RouterEngine(store)
    server = CenterServer((host, port), store, engine)
    return server


def _lan_ipv4_addresses():
    """列出本机可用的局域网 IPv4 地址，主出口地址排在最前。"""
    ips = []

    def add(ip):
        if ip and not ip.startswith("127.") and not ip.startswith("169.254.") and ip not in ips:
            ips.append(ip)

    primary = ""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("10.255.255.255", 1))
            primary = sock.getsockname()[0]
        finally:
            sock.close()
    except OSError:
        pass
    add(primary)
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            add(info[4][0])
    except OSError:
        pass
    return ips


def _port_in_use(host, port):
    """启动前探测端口是否已有服务在监听（Windows 下 SO_REUSEADDR 可能允许重复绑定同端口）。"""
    candidates = ["127.0.0.1"]
    if host not in ("127.0.0.1", "localhost", "::1"):
        candidates.extend(_lan_ipv4_addresses())
    for ip in candidates:
        try:
            with socket.create_connection((ip, port), timeout=0.4):
                return True
        except OSError:
            continue
    return False


def _write_pid_file(home):
    try:
        target = Path(home) / "data" / "server.pid"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(str(os.getpid()), encoding="ascii")
        return target
    except OSError:
        return None


def _remove_pid_file(target):
    try:
        if target and target.is_file() and target.read_text(encoding="ascii").strip() == str(os.getpid()):
            target.unlink()
    except OSError:
        pass


def main(argv=None):
    settings = store_mod.ConfigStore(os.environ.get("ROUTER_HOME") or None).get_settings()
    parser = argparse.ArgumentParser(description="代理调度中心 · 可视化 AI 代理与模型调度")
    parser.add_argument("--host", default=None, help="监听地址（默认读配置，127.0.0.1）")
    parser.add_argument("--port", type=int, default=None, help="监听端口（默认读配置 / ROUTER_PORT）")
    parser.add_argument("--home", default=None, help="数据目录（默认程序所在目录，含 config/ 与 data/）")
    parser.add_argument("--open", action="store_true", help="启动后自动打开管理界面")
    parser.add_argument("--lan", action="store_true", help="局域网模式：监听 0.0.0.0，并打印局域网访问地址")
    args = parser.parse_args(argv)

    home = args.home or os.environ.get("ROUTER_HOME") or str(APP_DIR)
    env_port = os.environ.get("ROUTER_PORT")
    port = args.port or (int(env_port) if env_port else int(settings.get("port") or 2701))
    bind_host = args.host or ("0.0.0.0" if args.lan else str(settings.get("host") or "127.0.0.1"))
    public_host = bind_host not in ("127.0.0.1", "localhost", "::1")

    if _port_in_use(bind_host, port):
        print("启动失败：%s:%s 已有服务在监听。" % (bind_host, port), file=sys.stderr)
        print("可能代理调度中心已在运行（先用「关闭代理调度中心.bat」关闭，或换端口 --port 2702）。", file=sys.stderr)
        return 1

    try:
        server = build_server(bind_host, port, home)
    except OSError as exc:
        print("启动失败：无法监听 %s:%s（%s）。" % (bind_host, port, exc), file=sys.stderr)
        print("可能端口已被占用，可用 --port 2702 换一个端口启动。", file=sys.stderr)
        return 1

    pid_file = _write_pid_file(home)
    local_url = "http://127.0.0.1:%d/" % port
    print("=" * 58)
    print("  代理调度中心  Route Deck  v%s" % store_mod.VERSION)
    # 管理界面永远只通过本机回环地址访问；即使服务绑定 0.0.0.0，局域网来源也只会拿到 404
    print("  管理界面 : %s（仅本机可访问）" % local_url)
    if public_host:
        lan_ips = _lan_ipv4_addresses()
        for ip in lan_ips:
            print("  局域网API: http://%s:%d/v1/chat/completions" % (ip, port))
        if not lan_ips:
            print("  局域网API: 未检测到可用的局域网 IPv4 地址，仍可用本机局域网 IP:%d" % port)
        print("             http://<本机局域网IP>:%d/v1  （仅 AI 接口，管理功能不对局域网开放）" % port)
    else:
        print("  代理接口 : %s" % (local_url.rstrip("/") + "/v1/chat/completions"))
    print("  配置目录 : %s" % server.store.home)
    if public_host:
        print("-" * 58)
        print("  [局域网开放模式] 已监听 %s:%d，局域网内其他设备仅可调用 AI 接口：" % (bind_host, port))
        print("                   POST /v1/chat/completions、GET /v1/models（及其兼容路径）。")
        print("                   其余所有路径/方法对其一律返回 404，管理界面与配置仅本机可用。")
        if not str(settings.get("gateway_key") or ""):
            print("  [安全提示] 尚未设置网关密钥：局域网内任何人都能调用 /v1/* 消耗模型额度")
            print("             （但无法进入管理界面）。建议在「全局设置」中设置网关密钥。")
        print("  [提示] 其他设备调用失败时，请在 Windows 防火墙中允许 python.exe")
        print("         通过「专用网络」，或放行 TCP %d 端口。" % port)
    print("  按 Ctrl+C 停止服务")
    print("=" * 58, flush=True)
    if args.open:
        threading.Timer(0.7, lambda: webbrowser.open(local_url)).start()

    try:
        if getattr(server, "free_quota", None) is not None:
            server.free_quota.start_background()
    except Exception as exc:  # pragma: no cover
        sys.stderr.write("[free_quota] 启动后台刷新失败：%s\n" % exc)
    try:
        server.serve_forever(poll_interval=0.3)
    except KeyboardInterrupt:
        print("\n正在停止服务…", flush=True)
    finally:
        server.server_close()
        _remove_pid_file(pid_file)
    return 0


if __name__ == "__main__":
    sys.exit(main())
