#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""route-deck-core 冒烟测试：不联网，验证核心端点与工具箱摘除后的路由边界。

用法：先启动服务（默认 127.0.0.1:2701），再运行：
  python tests/smoke_test.py
"""
import json
import sys
import urllib.request

BASE = "http://127.0.0.1:2701"


def get(path):
    req = urllib.request.Request(BASE + path)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


def main():
    fails = []
    _seen = []

    def check(name, cond, detail=""):
        print(("PASS " if cond else "FAIL ") + name + (("  " + detail) if detail and not cond else ""))
        _seen.append(name)
        if not cond:
            fails.append(name)

    # 1) 健康检查
    code, body = get("/health")
    ok = code == 200 and json.loads(body).get("status") == "ok"
    check("GET /health", ok)

    # 2) 管理界面与静态资源
    for path in ("/", "/app.js", "/style.css", "/playground.css", "/free-quota.css",
                 "/js/playground.js", "/js/pg-markdown.js", "/js/pg-media.js",
                 "/vendor/markdown-it.min.js", "/vendor/highlight.min.js"):
        code, _ = get(path)
        check("GET %s" % path, code == 200, "status=%d" % code)

    # 3) 工具箱相关资源必须不存在（已摘除）
    for path in ("/toolbox.css", "/js/toolbox.js", "/js/toolbox-editor.js", "/api/toolbox", "/docstudio/", "/algoforge/", "/portfolio/"):
        code, _ = get(path)
        check("已摘除 %s -> 404" % path, code == 404, "status=%d" % code)

    # 4) 侧栏不再包含 AI 工具箱
    code, body = get("/")
    html = body.decode("utf-8")
    check("index.html 不含工具箱入口", "data-page=\"toolbox\"" not in html and "toolbox.css" not in html)

    # 5) 管理 API 可用
    code, body = get("/api/overview")
    ov = json.loads(body)
    check("GET /api/overview", code == 200 and ov.get("counts", {}).get("models", 0) > 0)
    code, body = get("/api/storage")
    st = json.loads(body)
    check("GET /api/storage", code == 200 and "toolbox_retention" not in st)
    check("存储统计不含工具箱分组", all(not str(i.get("key", "")).startswith("toolbox") for i in st.get("items", [])))

    # 6) 对外模型列表
    code, body = get("/v1/models")
    check("GET /v1/models", code == 200 and len(json.loads(body).get("data", [])) > 0)

    total = len(_seen)
    print("\n%d 项检查，%d 项失败" % (total, len(fails)))
    if fails:
        print("失败项：", fails)
        return 1
    print("全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
