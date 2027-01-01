# -*- coding: utf-8 -*-
"""免费 AI 调用接口额度聚合服务（Route Deck 本地功能）

数据来源（均由服务端定时抓取、缓存到 data/free_quota/catalog.json；不依赖用户输入 URL）：
  1. 凌零集 · AI 资源清单（大模型 API 分类）—— 中文额度说明、免费类型、实名/信用卡门槛、领取与规则入口
  2. klymentiev.com 每晚实测 JSON（CC BY 4.0）—— 海外免费 API 的实测可用性、首字延迟、工具调用通过率
  3. OpenRouter 官方公开模型 API —— 实时筛出 prompt / completion 价格均为 $0 的免费模型

设计要点：
  - 纯标准库，抓取只在后台线程 / 手动刷新时发生，不阻塞页面；
  - 单个来源失败时保留旧数据并标注错误，全部失败不会清空缓存；
  - 每次刷新与上一次快照做 diff，生成「更新动态」事件（新增 / 移除 / 额度变化 / 实测状态变化 / 免费模型增删）；
  - 用户自己的领取状态、备注、自动刷新设置保存在 data/free_quota/state.json，跨浏览器持久化。
"""
from __future__ import annotations

import copy
import datetime
import hashlib
import json
import os
import re
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, wait
from html.parser import HTMLParser
from pathlib import Path

SCHEMA_VERSION = 1
FETCH_TIMEOUT_S = 18
MAX_FETCH_BYTES = 4 * 1024 * 1024
REFRESH_POLL_S = 30
FAILED_RETRY_S = 300
MAX_EVENTS = 150

limzero_url = "https://ai.limzero.com/free/resources/"
limzero_detail_base = "https://ai.limzero.com"
nightly_json_url = "https://klymentiev.com/assets/data/free-llm-api-status.json"
nightly_page_url = "https://klymentiev.com/blog/free-llm-api"
openrouter_models_url = "https://openrouter.ai/api/v1/models"
openrouter_site_url = "https://openrouter.ai/models?max_price=0"
openrouter_keys_url = "https://openrouter.ai/keys"

SOURCES_META = [
    {
        "id": "limzero",
        "name": "凌零集 · 免费 AI 资源清单",
        "url": limzero_url,
        "kind": "国内额度索引",
        "note": "自动同步「大模型 API」分类的额度说明、门槛与官方领取入口",
        "attribution": "© 凌零集 · 额度政策以厂商官网为准",
    },
    {
        "id": "nightly",
        "name": "Free LLM API 夜间实测",
        "url": nightly_page_url,
        "kind": "每晚实测状态",
        "note": "每晚对海外免费 API 发起真实请求，记录可用性、首字延迟与工具调用",
        "attribution": "数据来源 klymentiev.com · CC BY 4.0",
    },
    {
        "id": "openrouter",
        "name": "OpenRouter 免费模型目录",
        "url": openrouter_site_url,
        "kind": "官方实时模型",
        "note": "从 OpenRouter 官方公开 API 实时筛选输入 / 输出价格均为 $0 的模型",
        "attribution": "OpenRouter 官方公开 API",
    },
]
SOURCE_META_BY_ID = {s["id"]: s for s in SOURCES_META}

FREE_TYPES = [
    ("permanent", "永久免费", "永久免费"),
    ("daily", "每日重置", "每日重置"),
    ("monthly", "每月重置", "每月重置"),
    ("one_time", "新用户一次性", "新用户一次性"),
    ("limited", "限时免费", "限时免费"),
    ("other", "其他免费", "其他免费"),
]
FREE_TYPE_LABEL = {k: label for k, label, _ in FREE_TYPES}
FREE_TYPE_KEYS = {k for k, _, _ in FREE_TYPES}

ALLOWED_STATUSES = ("new", "claimed", "used_up", "ignored")
DEFAULT_SETTINGS = {"auto_refresh": True, "interval_hours": 6}
INTERVAL_CHOICES = (1, 3, 6, 12, 24)
MAX_NOTE_LEN = 300
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,80}$")
VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}

# 海内外夜间实测 provider -> 凌零集 slug
NIGHTLY_SLUG = {
    "google-gemini": "Google Gemini",
    "groq-cloud": "Groq",
    "openrouter": "OpenRouter",
    "cloudflare-workers-ai": "Cloudflare Workers AI",
    "cohere": "Cohere",
    "nvidia-nim": "NVIDIA API catalog",
    "zai-glm-global": "Z.ai",
}
LIVE_STATUS_LABEL = {
    "Working": "实测可用",
    "Partly": "部分可用",
    "Down": "实测不可用",
    "Docs only, not in our tests": "仅文档确认",
}

# 服务商自动匹配：把已配置服务商的名称 / ID / Base URL 与额度条目的 slug 关联起来
MATCH_TOKENS = {
    "siliconflow": ["siliconflow"],
    "zhipu-bigmodel": ["bigmodel.cn", "open.bigmodel", "zhipu", "智谱"],
    "zai-glm-global": ["z.ai", "z-ai", "zai"],
    "aliyun-bailian": ["dashscope", "bailian", "百炼", "阿里云"],
    "volcengine-ark": ["volces.com", "volcengine", "ark.cn", "火山方舟", "火山引擎", "豆包"],
    "tencent-hunyuan": ["hunyuan", "tencentmaas", "tencentcloud", "腾讯云", "腾讯混元"],
    "deepseek-platform": ["deepseek"],
    "moonshot-kimi": ["moonshot", "kimi"],
    "minimax-platform": ["minimax"],
    "stepfun-platform": ["stepfun", "阶跃"],
    "modelscope": ["modelscope", "魔搭"],
    "baidu-qianfan": ["qianfan", "baidubce", "千帆"],
    "google-gemini": ["generativelanguage.googleapis", "gemini", "google gemini", "谷歌"],
    "openrouter": ["openrouter"],
    "groq-cloud": ["groq"],
    "cerebras-cloud": ["cerebras"],
    "cohere": ["cohere"],
    "nvidia-nim": ["nvidia"],
    "cloudflare-workers-ai": ["cloudflare"],
    "xfyun-spark-lite": ["xf-yun", "xfyun", "讯飞", "spark"],
    "intern-tokenplan": ["intern", "书生"],
    "scnet-ai": ["scnet", "超算"],
    "together-ai": ["together"],
    "jina-ai": ["jina"],
    "sambanova-cloud": ["sambanova"],
    "baseten": ["baseten"],
    "nebius-ai-studio": ["nebius"],
    "scaleway-generative-apis": ["scaleway"],
    "fireworks-ai": ["fireworks"],
    "reka-ai": ["reka"],
    "ai21-studio": ["ai21"],
    "requesty": ["requesty"],
    "ollama-cloud": ["ollama"],
    "morph-llm": ["morph"],
    "trustedrouter": ["trustedrouter"],
    "crowllm": ["crowllm"],
    "longcat-api": ["longcat", "longcat.chat"],
    "agnes-ai": ["agnes"],
    "hoonify": ["hoonify"],
    "nlp-cloud": ["nlp-cloud", "nlpcloud"],
    "voxell-forge": ["voxell"],
    "unisound-uplan": ["unisound"],
    "sensenova-token-plan": ["sensenova", "商汤日日新"],
    "edgeone-makers-models": ["edgeone", "tencentedgeone"],
    "coderouter": ["coderouter"],
    "k-exaone": ["exaone"],
    "fish-audio": ["fish-audio", "fish audio"],
    "typhoon-scb10x": ["typhoon"],
    "nous-research-portal": ["nousresearch", "nous research"],
    "inference-net": ["inference.net", "inferencenet"],
    "prime-intellect": ["prime intellect", "primeintellect"],
}

# 常见的 OpenAI 兼容 Base URL（仅收录可较确定核对的服务；未收录的条目不展示复制按钮，避免误导）
BASE_URLS = {
    "siliconflow": "https://api.siliconflow.cn/v1",
    "zhipu-bigmodel": "https://open.bigmodel.cn/api/paas/v4",
    "zai-glm-global": "https://api.z.ai/api/paas/v4",
    "aliyun-bailian": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "volcengine-ark": "https://ark.cn-beijing.volces.com/api/v3",
    "deepseek-platform": "https://api.deepseek.com/v1",
    "moonshot-kimi": "https://api.moonshot.cn/v1",
    "minimax-platform": "https://api.minimaxi.com/v1",
    "stepfun-platform": "https://api.stepfun.com/v1",
    "modelscope": "https://api-inference.modelscope.cn/v1",
    "google-gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
    "openrouter": "https://openrouter.ai/api/v1",
    "groq-cloud": "https://api.groq.com/openai/v1",
    "cerebras-cloud": "https://api.cerebras.ai/v1",
    "cohere": "https://api.cohere.com/compatibility/v1",
    "nvidia-nim": "https://integrate.api.nvidia.com/v1",
    "together-ai": "https://api.together.xyz/v1",
    "jina-ai": "https://api.jina.ai/v1",
    "sambanova-cloud": "https://api.sambanova.ai/v1",
    "fireworks-ai": "https://api.fireworks.ai/inference/v1",
    "nebius-ai-studio": "https://api.studio.nebius.ai/v1",
    "scaleway-generative-apis": "https://api.scaleway.ai/v1",
    "requesty": "https://router.requesty.ai/v1",
    "ollama-cloud": "https://ollama.com/v1",
    "morph-llm": "https://api.morphllm.com/v1",
    "nous-research-portal": "https://inference-api.nousresearch.com/v1",
    "trustedrouter": "https://api.trustedrouter.com/v1",
}


# ---------------------------------------------------------------------------
# 基础工具
# ---------------------------------------------------------------------------
def _now():
    return datetime.datetime.now().astimezone()


def _iso_now():
    return _now().isoformat(timespec="seconds")


def _iso_from_ts(ts):
    try:
        return datetime.datetime.fromtimestamp(float(ts)).astimezone().isoformat(timespec="seconds")
    except (TypeError, ValueError, OSError):
        return ""


def _clean_text(value, limit=600):
    if value is None:
        return ""
    text = str(value)
    text = re.sub(r"\s+", " ", text).strip()
    if limit and len(text) > limit:
        text = text[:limit].rstrip() + "…"
    return text


def _clean_note(value, limit=MAX_NOTE_LEN):
    """备注保留换行，合并多余空行，限制长度。"""
    if value is None:
        return ""
    text = str(value).replace("\r\n", "\n").replace("\r", "\n").strip()
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    if limit and len(text) > limit:
        text = text[:limit].rstrip()
    return text


def _safe_url(url, base=""):
    """只允许 http/https 外链，拒绝 javascript: / data: 等危险协议与控制字符。"""
    if not isinstance(url, str):
        return ""
    raw = url.strip()
    if not raw or any(ord(ch) < 32 for ch in raw):
        return ""
    if base:
        raw = urllib.parse.urljoin(base, raw)
    try:
        parsed = urllib.parse.urlsplit(raw)
    except ValueError:
        return ""
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return ""
    if parsed.username or parsed.password:
        return ""
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, parsed.query, ""))


def _atomic_write(path: Path, text: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".tmp-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        os.replace(tmp, str(path))
    finally:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except OSError:
            pass


def _load_json_file(path: Path, default):
    if not path.exists():
        return copy.deepcopy(default), None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            return raw, None
        raise ValueError("根节点不是 JSON 对象")
    except Exception as exc:  # noqa: BLE001 - 损坏缓存不应阻断功能
        backup = ""
        try:
            stamp = time.strftime("%Y%m%d-%H%M%S")
            target = path.with_name("%s.corrupt-%s" % (path.name, stamp))
            n = 2
            while target.exists():
                target = path.with_name("%s.corrupt-%s-%d" % (path.name, stamp, n))
                n += 1
            target.write_bytes(path.read_bytes())
            backup = str(target)
        except OSError:
            pass
        try:
            path.unlink()
        except OSError:
            pass
        return copy.deepcopy(default), {"error": str(exc), "backup": backup}


def _free_type_key(label):
    text = str(label or "").strip()
    if "永久" in text:
        return "permanent"
    if "每日" in text:
        return "daily"
    if "每月" in text:
        return "monthly"
    if "新用户" in text or "一次性" in text:
        return "one_time"
    if "限时" in text:
        return "limited"
    return "other"


def _empty_openrouter():
    return {"checked_at": "", "total_models": 0, "free_models": 0, "models": []}


def empty_catalog():
    return {
        "schema": SCHEMA_VERSION,
        "revision": 0,
        "refresh_seq": 0,
        "generated_at": "",
        "generated_ts": 0,
        "last_attempt_at": "",
        "last_attempt_ts": 0,
        "signature": "",
        "sources": [
            {
                "id": s["id"], "name": s["name"], "url": s["url"], "kind": s["kind"],
                "note": s["note"], "attribution": s["attribution"],
                "ok": None, "error": "", "fetched_at": "", "last_success_at": "", "count": 0,
            }
            for s in SOURCES_META
        ],
        "summary": {
            "total": 0, "permanent": 0, "daily": 0, "monthly": 0, "one_time": 0, "limited": 0, "other": 0,
            "domestic": 0, "overseas": 0, "no_realname": 0, "no_card": 0, "openai": 0,
            "live_available": 0, "openrouter_free_models": 0, "limzero_total_resources": 0,
        },
        "entries": [],
        "openrouter": _empty_openrouter(),
        "events": [],
        "stats": {"refresh_count": 0, "last_duration_ms": 0, "last_changes": 0, "last_attempt_ok": False},
    }


def empty_state():
    return {
        "schema": SCHEMA_VERSION,
        "settings": copy.deepcopy(DEFAULT_SETTINGS),
        "entries": {},
        "updated_at": "",
    }


# ---------------------------------------------------------------------------
# 抓取：HTTP + 三个数据源解析
# ---------------------------------------------------------------------------
class HttpFetcher:
    """真实网络抓取器；所有 URL 写死为 HTTPS，不接受用户输入，避免 SSRF。"""

    def __init__(self, timeout=FETCH_TIMEOUT_S):
        self.timeout = timeout

    def _get(self, url, max_bytes=MAX_FETCH_BYTES):
        req = urllib.request.Request(url, headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                          "(KHTML, like Gecko) Chrome/131.0 Safari/537.36 RouteDeckFreeQuota/1.0",
            "Accept": "application/json, text/html;q=0.9, */*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "Cache-Control": "no-cache",
        })
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            status = getattr(resp, "status", 200)
            if status != 200:
                raise RuntimeError("HTTP %s" % status)
            raw = resp.read(max_bytes + 1)
            if len(raw) > max_bytes:
                raise RuntimeError("响应内容超过 %d 字节上限" % max_bytes)
            charset = resp.headers.get_content_charset() or "utf-8"
            return raw.decode(charset, "replace")

    def fetch_limzero(self):
        html = self._get(limzero_url)
        return parse_limzero_html(html)

    def fetch_nightly(self):
        raw = self._get(nightly_json_url, max_bytes=512 * 1024)
        try:
            data = json.loads(raw)
        except ValueError as exc:
            raise RuntimeError("实测状态 JSON 解析失败：%s" % exc) from exc
        return normalize_nightly(data)

    def fetch_openrouter(self):
        raw = self._get(openrouter_models_url)
        try:
            data = json.loads(raw)
        except ValueError as exc:
            raise RuntimeError("OpenRouter 模型 JSON 解析失败：%s" % exc) from exc
        return normalize_openrouter(data)


class _LimzeroParser(HTMLParser):
    """解析凌零集列表页的 <article class="card">（属性可能不带引号，交给 HTMLParser 处理）。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.articles = []
        self.total_resources = 0
        self._cur = None
        self._adepth = 0
        self._cap = None
        self._req_depth = None
        self._tags_depth = None

    # ---- capture helpers
    def _start_cap(self, field, **extra):
        self._cap = {"field": field, "level": 1, "buf": [], **extra}

    def _flush_cap(self):
        cap = self._cap
        self._cap = None
        if not cap or self._cur is None:
            return
        text = _clean_text("".join(cap["buf"]), 1200)
        field = cap["field"]
        if field == "action":
            self._cur["actions"].append({
                "href": cap.get("href", ""), "cls": cap.get("cls", ""), "text": text,
            })
        elif field == "req_item":
            if text and text not in self._cur["req"]:
                self._cur["req"].append(text)
        elif field == "tag_item":
            if text and text not in self._cur["tags"]:
                self._cur["tags"].append(text)
        else:
            self._cur[field] = text

    def _finalize(self):
        cur = self._cur
        self._cur = None
        self._adepth = 0
        self._req_depth = None
        self._tags_depth = None
        if not cur:
            return
        if cur.get("data_type") != "大模型API":
            return
        slug = str(cur.get("slug") or "").strip().lower()
        if not slug or not SLUG_RE.match(slug):
            return
        name = _clean_text(cur.get("name") or slug, 120)
        free_type = _clean_text(cur.get("data_free") or cur.get("free_type") or "其他免费", 24)
        free_key = _free_type_key(free_type)
        if free_key != "other":
            free_type = FREE_TYPE_LABEL[free_key]
        actions = cur.get("actions") or []
        claim_url = rules_url = detail_url = ""
        for a in actions:
            href = _safe_url(a.get("href"), limzero_detail_base)
            if not href:
                continue
            cls = a.get("cls") or ""
            if "primary" in cls and not claim_url:
                claim_url = href
            elif "ghost" in cls and not rules_url:
                rules_url = href
            elif ("link" in cls or "/free/resources/" in href) and not detail_url:
                detail_url = href
        if not detail_url:
            detail_url = _safe_url("/free/resources/%s/" % slug, limzero_detail_base)
        if not claim_url:
            claim_url = detail_url
        if not rules_url:
            rules_url = detail_url
        access = _clean_text(cur.get("access") or ("国内可直连" if cur.get("data_direct") == "true" else "需海外网络"), 40)
        tags = []
        for tag in cur.get("tags") or []:
            tag = _clean_text(tag, 24)
            if tag and tag not in tags:
                tags.append(tag)
        if access and access not in tags:
            tags.append(access)
        detail = _clean_text(cur.get("quota") or "额度以官网实时说明为准", 900)
        self.articles.append({
            "id": slug,
            "name": name,
            "free_type": free_type,
            "free_type_key": free_key,
            "quota": detail,
            "claim_url": claim_url,
            "rules_url": rules_url,
            "detail_url": detail_url,
            "source": "limzero",
            "source_name": "凌零集 · 免费 AI 资源清单",
            "source_url": limzero_url,
            "region": "domestic" if cur.get("data_direct") == "true" else "overseas",
            "direct": cur.get("data_direct") == "true",
            "realname": cur.get("data_realname") == "是",
            "credit_card": cur.get("data_credit") == "是",
            "openai": cur.get("data_openai") == "是",
            "access": access,
            "req": list(cur.get("req") or []),
            "tags": tags,
            "order": len(self.articles),
            "live": None,
        })

    # ---- HTMLParser hooks
    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in VOID_TAGS:
            return
        attrs = {k.lower(): (v or "") for k, v in attrs}
        cls = attrs.get("class", "")
        classes = cls.split()
        if self._cur is None:
            if tag == "article" and "card" in classes and attrs.get("data-slug"):
                if "data-type" in attrs and not attrs.get("data-type"):
                    return
                slug = attrs.get("data-slug", "").strip().lower()
                self._cur = {
                    "slug": slug,
                    "data_type": attrs.get("data-type", ""),
                    "data_free": attrs.get("data-free", ""),
                    "data_direct": attrs.get("data-direct", ""),
                    "data_realname": attrs.get("data-realname", ""),
                    "data_credit": attrs.get("data-credit", ""),
                    "data_openai": attrs.get("data-openai", ""),
                    "name": "", "free_type": "", "quota": "", "access": "",
                    "req": [], "tags": [], "actions": [],
                }
                self._adepth = 1
                self._cap = None
                self._req_depth = None
                self._tags_depth = None
            return
        # inside article
        self._adepth += 1
        if self._cap is not None:
            self._cap["level"] += 1
        else:
            if tag == "div" and "card-req" in classes:
                self._req_depth = self._adepth
            elif tag == "div" and "card-tags" in classes:
                self._tags_depth = self._adepth
            elif tag == "a" and "card-title-link" in classes:
                self._start_cap("name")
            elif tag == "a" and ("btn" in classes or "card-actions" in classes):
                self._start_cap("action", href=attrs.get("href", ""), cls=cls)
            elif tag == "span" and "free" in classes:
                self._start_cap("free_type")
            elif tag == "p" and "card-quota" in classes:
                self._start_cap("quota")
            elif tag == "p" and "card-access" in classes:
                self._start_cap("access")
            elif tag == "span" and "tag" in classes:
                if self._req_depth is not None:
                    self._start_cap("req_item")
                elif self._tags_depth is not None:
                    self._start_cap("tag_item")

    def handle_startendtag(self, tag, attrs):
        return  # void/self closing elements 不影响捕获层级

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in VOID_TAGS or self._cur is None:
            return
        if self._cap is not None:
            self._cap["level"] -= 1
            if self._cap["level"] <= 0:
                self._flush_cap()
        if self._req_depth is not None and self._adepth == self._req_depth:
            self._req_depth = None
        if self._tags_depth is not None and self._adepth == self._tags_depth:
            self._tags_depth = None
        self._adepth -= 1
        if tag == "article" and self._adepth <= 0:
            self._finalize()

    def handle_data(self, data):
        if self._cap is not None and data:
            self._cap["buf"].append(data)


def parse_limzero_html(html):
    parser = _LimzeroParser()
    try:
        parser.feed(html or "")
        parser.close()
    except Exception:  # noqa: BLE001 - 解析器尽量宽容，已解析的部分仍可使用
        pass
    if parser._cur is not None and parser.articles is not None:
        try:
            parser._finalize()
        except Exception:  # noqa: BLE001
            pass
    # 去重（保持源顺序）
    seen = set()
    entries = []
    for item in parser.articles:
        if item["id"] in seen:
            continue
        seen.add(item["id"])
        entries.append(item)
    total_resources = 0
    m = re.search(r"全部\s*(\d+)\s*条", html or "")
    if m:
        try:
            total_resources = int(m.group(1))
        except ValueError:
            total_resources = 0
    return {"entries": entries, "total_resources": total_resources}


def normalize_nightly(data):
    if not isinstance(data, dict):
        raise RuntimeError("实测状态数据格式异常")
    providers = []
    for p in data.get("providers") or []:
        if not isinstance(p, dict):
            continue
        name = _clean_text(p.get("provider"), 80)
        if not name:
            continue
        status = _clean_text(p.get("status"), 60)
        notes = []
        for n in p.get("notes") or []:
            n = _clean_text(n, 100)
            if n:
                notes.append(n)
        def _int(key):
            try:
                return max(0, int(p.get(key) or 0))
            except (TypeError, ValueError):
                return 0
        providers.append({
            "provider": name,
            "status": status,
            "label": LIVE_STATUS_LABEL.get(status, status or "未测试"),
            "models": _int("models"),
            "answering": _int("answering"),
            "notes": notes,
            "fastest_ttft_ms": _int("fastest_ttft_ms"),
            "tools_tested": _int("tools_tested"),
            "tools_passed": _int("tools_passed"),
            "days_up": _int("days_up"),
            "days_seen": _int("days_seen"),
        })
    return {
        "checked_at_utc": _clean_text(data.get("checked_at_utc"), 40),
        "window_days": int(data.get("window_days") or 7),
        "providers": providers,
    }


def normalize_openrouter(data):
    if not isinstance(data, dict) or not isinstance(data.get("data"), list):
        raise RuntimeError("OpenRouter 模型数据格式异常")
    raw_models = data["data"]
    models = []
    for m in raw_models:
        if not isinstance(m, dict):
            continue
        mid = _clean_text(m.get("id"), 160)
        if not mid:
            continue
        pricing = m.get("pricing") if isinstance(m.get("pricing"), dict) else {}
        try:
            p_prompt = float(pricing.get("prompt") or 0)
            p_completion = float(pricing.get("completion") or 0)
        except (TypeError, ValueError):
            continue
        if p_prompt != 0.0 or p_completion != 0.0:
            continue
        arch = m.get("architecture") if isinstance(m.get("architecture"), dict) else {}
        in_mod = [str(x).lower() for x in (arch.get("input_modalities") or []) if isinstance(x, str)]
        out_mod = [str(x).lower() for x in (arch.get("output_modalities") or []) if isinstance(x, str)]
        params = m.get("supported_parameters") if isinstance(m.get("supported_parameters"), list) else []
        params = [str(x).lower() for x in params]
        top = m.get("top_provider") if isinstance(m.get("top_provider"), dict) else {}
        try:
            ctx = max(0, int(m.get("context_length") or 0))
        except (TypeError, ValueError):
            ctx = 0
        try:
            max_out = max(0, int(top.get("max_completion_tokens") or 0))
        except (TypeError, ValueError):
            max_out = 0
        try:
            created = max(0, int(m.get("created") or 0))
        except (TypeError, ValueError):
            created = 0
        models.append({
            "id": mid,
            "name": _clean_text(m.get("name") or mid, 160),
            "context_length": ctx,
            "max_completion_tokens": max_out,
            "created": created,
            "created_at": _iso_from_ts(created) if created else "",
            "tools": "tools" in params,
            "reasoning": ("reasoning" in params) or ("include_reasoning" in params),
            "input_modalities": in_mod,
            "output_modalities": out_mod,
            "vision": "image" in in_mod,
            "audio": ("audio" in in_mod) or ("audio" in out_mod),
            "url": _safe_url("https://openrouter.ai/" + urllib.parse.quote(mid, safe="/:@-._~")),
        })
    models.sort(key=lambda x: (-x["created"], x["id"]))
    return {
        "checked_at": _iso_now(),
        "total_models": len(raw_models),
        "free_models": len(models),
        "models": models,
    }


# ---------------------------------------------------------------------------
# 合并、diff 与事件
# ---------------------------------------------------------------------------
def _live_record(provider, checked_at_utc):
    return {
        "status": provider.get("status") or "",
        "label": provider.get("label") or LIVE_STATUS_LABEL.get(provider.get("status"), "未测试"),
        "models": provider.get("models", 0),
        "answering": provider.get("answering", 0),
        "notes": list(provider.get("notes") or []),
        "fastest_ttft_ms": provider.get("fastest_ttft_ms", 0),
        "tools_tested": provider.get("tools_tested", 0),
        "tools_passed": provider.get("tools_passed", 0),
        "days_up": provider.get("days_up", 0),
        "days_seen": provider.get("days_seen", 0),
        "checked_at_utc": checked_at_utc,
        "source_url": nightly_page_url,
    }


def _make_event(events, etype, level, title, detail, now_iso, now_ts, entry_id="", source_url=""):
    seed = "%s|%s|%s|%s|%s" % (etype, entry_id, now_iso, title, detail[:80])
    eid = "ev_" + hashlib.sha1(seed.encode("utf-8")).hexdigest()[:12]
    events.append({
        "id": eid, "type": etype, "level": level, "title": title, "detail": detail,
        "time": now_iso, "ts": int(now_ts), "entry_id": entry_id,
        "source_url": _safe_url(source_url),
    })


def _summarize(entries, openrouter, limzero_total):
    summary = {
        "total": len(entries), "permanent": 0, "daily": 0, "monthly": 0, "one_time": 0, "limited": 0, "other": 0,
        "domestic": 0, "overseas": 0, "no_realname": 0, "no_card": 0, "openai": 0,
        "live_available": 0, "openrouter_free_models": int((openrouter or {}).get("free_models") or 0),
        "limzero_total_resources": int(limzero_total or 0),
    }
    for e in entries:
        key = e.get("free_type_key") or "other"
        if key not in FREE_TYPE_KEYS:
            key = "other"
        summary[key] = summary.get(key, 0) + 1
        if e.get("direct"):
            summary["domestic"] += 1
        else:
            summary["overseas"] += 1
        if not e.get("realname"):
            summary["no_realname"] += 1
        if not e.get("credit_card"):
            summary["no_card"] += 1
        if e.get("openai"):
            summary["openai"] += 1
        live = e.get("live")
        if live and live.get("status") in ("Working", "Partly"):
            summary["live_available"] += 1
    return summary


def _merge_catalog(old, results, now_iso, now_ts):
    """把本次抓取结果与旧快照合并，返回 (new_catalog, changes_count)。不会修改 old。"""
    events = []
    changes = 0
    old_sources = {s.get("id"): s for s in old.get("sources") or []}
    old_entries = list(old.get("entries") or [])
    old_by_id = {e.get("id"): e for e in old_entries}
    first_run = not old.get("generated_ts")

    # ---- 1. sources 状态与失败/恢复事件
    new_sources = []
    res = results or {}
    for meta in SOURCES_META:
        sid = meta["id"]
        r = res.get(sid) or {"ok": False, "error": "未执行抓取"}
        prev = old_sources.get(sid) or {}
        base = {
            "id": sid, "name": meta["name"], "url": meta["url"], "kind": meta["kind"],
            "note": meta["note"], "attribution": meta["attribution"],
        }
        prev_ok = prev.get("ok")
        if r.get("ok"):
            data = r.get("data")
            if sid == "limzero":
                count = len((data or {}).get("entries") or [])
            elif sid == "nightly":
                count = len((data or {}).get("providers") or [])
            else:
                count = int((data or {}).get("free_models") or 0)
            item = {
                **base, "ok": True, "error": "", "fetched_at": now_iso,
                "last_success_at": now_iso, "count": count,
            }
            # 保留上一次成功的时间信息供对比
            item["prev_success_at"] = prev.get("last_success_at") or ""
            if prev_ok is False and not first_run:
                _make_event(events, "source_ok", "good", "数据源已恢复：%s" % meta["name"],
                            "同步成功，共获取 %d 条。" % count, now_iso, now_ts, source_url=meta["url"])
                changes += 1
            elif prev_ok is None and not first_run:
                _make_event(events, "source_ok", "good", "数据源已接入：%s" % meta["name"],
                            "同步成功，共获取 %d 条。" % count, now_iso, now_ts, source_url=meta["url"])
                changes += 1
        else:
            err = _clean_text(r.get("error") or "未知错误", 200)
            item = {
                **base, "ok": False, "error": err, "fetched_at": now_iso,
                "last_success_at": prev.get("last_success_at") or "", "count": prev.get("count", 0),
                "prev_success_at": prev.get("last_success_at") or "",
            }
            if prev_ok is True and not first_run:
                _make_event(events, "source_fail", "warn", "数据源同步失败：%s" % meta["name"],
                            "%s；已保留上次成功缓存。" % err, now_iso, now_ts, source_url=meta["url"])
                changes += 1
        new_sources.append(item)

    limzero_res = res.get("limzero") or {}
    nightly_res = res.get("nightly") or {}
    or_res = res.get("openrouter") or {}

    # ---- 2. 条目：主来源失败时保留旧条目
    if limzero_res.get("ok"):
        entries = copy.deepcopy((limzero_res.get("data") or {}).get("entries") or [])
        limzero_total = int((limzero_res.get("data") or {}).get("total_resources") or 0)
    else:
        entries = copy.deepcopy(old_entries)
        limzero_total = int((old.get("summary") or {}).get("limzero_total_resources") or 0)
    for idx, e in enumerate(entries):
        e["order"] = idx
        e["id"] = str(e.get("id") or "")
        e["free_type_key"] = e.get("free_type_key") or _free_type_key(e.get("free_type"))
        if e["free_type_key"] not in FREE_TYPE_KEYS:
            e["free_type_key"] = "other"
        e.setdefault("live", None)
        e.setdefault("tags", [])

    # ---- 3. 夜间实测状态合并
    nightly_ok = bool(nightly_res.get("ok"))
    if nightly_ok:
        ndata = nightly_res.get("data") or {}
        checked_utc = _clean_text(ndata.get("checked_at_utc"), 40)
        by_provider = {}
        for p in ndata.get("providers") or []:
            by_provider[p.get("provider")] = _live_record(p, checked_utc)
        reverse_slug = {v: k for k, v in NIGHTLY_SLUG.items()}
        for e in entries:
            expected = NIGHTLY_SLUG.get(e["id"])
            if not expected:
                continue
            live = by_provider.get(expected)
            e["live"] = live
        # diff 夜间实测状态（仅对比旧条目里已有 live 的）
        if not first_run and old_by_id:
            for e in entries:
                old_e = old_by_id.get(e["id"])
                new_live = e.get("live")
                old_live = (old_e or {}).get("live")
                if not new_live or not old_live:
                    continue
                if (new_live.get("status") != old_live.get("status")
                        or int(new_live.get("answering") or 0) != int(old_live.get("answering") or 0)
                        or int(new_live.get("models") or 0) != int(old_live.get("models") or 0)):
                    old_label = old_live.get("label") or old_live.get("status") or "—"
                    new_label = new_live.get("label") or new_live.get("status") or "—"
                    level = "good" if new_live.get("status") == "Working" else (
                        "warn" if new_live.get("status") in ("Down", "Partly") and old_live.get("status") == "Working" else "info")
                    detail = "应答 %d/%d 个模型" % (int(new_live.get("answering") or 0), int(new_live.get("models") or 0))
                    if new_live.get("fastest_ttft_ms"):
                        detail += " · 最快首字 %.2fs" % (float(new_live["fastest_ttft_ms"]) / 1000.0)
                    if new_live.get("days_seen"):
                        detail += " · 近 %d 天 %d 天可用" % (int(new_live["days_seen"]), int(new_live["days_up"]))
                    _make_event(events, "status", level, "实测状态变化：%s：%s → %s" % (e["name"], old_label, new_label),
                                detail, now_iso, now_ts, entry_id=e["id"], source_url=nightly_page_url)
                    changes += 1
    # 夜间失败时 entries 已保留旧的 live

    # ---- 4. OpenRouter 免费模型合并 + diff
    old_or = old.get("openrouter") or _empty_openrouter()
    if or_res.get("ok"):
        openrouter = copy.deepcopy(or_res.get("data") or _empty_openrouter())
        new_ids = [m.get("id") for m in openrouter.get("models") or []]
        if not first_run and old_or.get("checked_at"):
            old_ids = [m.get("id") for m in old_or.get("models") or []]
            added = [m for m in openrouter.get("models") or [] if m.get("id") not in set(old_ids)]
            removed_ids = [i for i in old_ids if i and i not in set(new_ids)]
            old_names = {m.get("id"): m.get("name") or m.get("id") for m in old_or.get("models") or []}
            if added:
                names = "、".join((m.get("name") or m.get("id")) for m in added[:5])
                if len(added) > 5:
                    names += " 等"
                _make_event(events, "or_added", "good", "OpenRouter 免费模型新增 %d 个" % len(added),
                            names, now_iso, now_ts, source_url=openrouter_site_url)
                changes += 1
            if removed_ids:
                names = "、".join((old_names.get(i) or i) for i in removed_ids[:5])
                if len(removed_ids) > 5:
                    names += " 等"
                _make_event(events, "or_removed", "warn", "OpenRouter 免费模型下架 %d 个" % len(removed_ids),
                            names, now_iso, now_ts, source_url=openrouter_site_url)
                changes += 1
    else:
        openrouter = copy.deepcopy(old_or)

    # ---- 5. 条目 diff：新增 / 移除 / 额度或属性变化
    if limzero_res.get("ok"):
        if first_run and old_entries:
            # 旧缓存来自旧版本，不产生噪音事件
            pass
        new_by_id = {e["id"]: e for e in entries}
        if not first_run and old_by_id:
            for e in entries:
                if e["id"] not in old_by_id:
                    _make_event(events, "added", "good", "新收录免费额度：%s" % e["name"],
                                "%s · %s" % (e.get("free_type") or "免费", _clean_text(e.get("quota"), 110)),
                                now_iso, now_ts, entry_id=e["id"], source_url=e.get("detail_url") or limzero_url)
                    changes += 1
            for old_e in old_entries:
                if old_e.get("id") not in new_by_id:
                    _make_event(events, "removed", "warn", "已从清单移除：%s" % (old_e.get("name") or old_e.get("id")),
                                "来源列表不再收录该条目，可能已下线或调整；请以官网为准。",
                                now_iso, now_ts, entry_id=old_e.get("id") or "",
                                source_url=old_e.get("detail_url") or limzero_url)
                    changes += 1
            for e in entries:
                old_e = old_by_id.get(e["id"])
                if not old_e:
                    continue
                old_quota = old_e.get("quota") or ""
                new_quota = e.get("quota") or ""
                if old_quota != new_quota:
                    _make_event(events, "quota", "info", "额度信息更新：%s" % e["name"],
                                "旧：%s → 新：%s" % (_clean_text(old_quota, 90), _clean_text(new_quota, 110)),
                                now_iso, now_ts, entry_id=e["id"], source_url=e.get("detail_url") or limzero_url)
                    changes += 1
                    continue
                changed_fields = []
                if old_e.get("free_type") != e.get("free_type"):
                    changed_fields.append("免费类型「%s → %s」" % (old_e.get("free_type") or "—", e.get("free_type") or "—"))
                if bool(old_e.get("direct")) != bool(e.get("direct")):
                    changed_fields.append("网络「%s → %s」" % ("国内直连" if old_e.get("direct") else "需海外网络",
                                                              "国内直连" if e.get("direct") else "需海外网络"))
                if bool(old_e.get("realname")) != bool(e.get("realname")):
                    changed_fields.append("实名「%s → %s」" % ("需实名" if old_e.get("realname") else "免实名",
                                                              "需实名" if e.get("realname") else "免实名"))
                if bool(old_e.get("credit_card")) != bool(e.get("credit_card")):
                    changed_fields.append("信用卡「%s → %s」" % ("需绑卡" if old_e.get("credit_card") else "免信用卡",
                                                                 "需绑卡" if e.get("credit_card") else "免信用卡"))
                if changed_fields:
                    _make_event(events, "changed", "info", "领取条件变化：%s" % e["name"],
                                "；".join(changed_fields), now_iso, now_ts, entry_id=e["id"],
                                source_url=e.get("detail_url") or limzero_url)
                    changes += 1

    # ---- 6. 首次同步事件
    any_ok = any(s.get("ok") for s in new_sources)
    if first_run and any_ok:
        _make_event(events, "system", "good", "已完成首次同步",
                    "已收录 %d 个免费额度入口，OpenRouter 实时免费模型 %d 个。" % (
                        len(entries), int(openrouter.get("free_models") or 0)),
                    now_iso, now_ts, source_url=limzero_url)
        changes += 1
    elif first_run and events:
        # 首次全失败时，只保留唯一一条数据源失败事件即可（frontend 会显示 source 状态）
        pass

    # ---- 7. 组装新快照
    old_events = list(old.get("events") or [])
    merged_events = events + old_events
    # 去重 + 截断
    seen_ev = set()
    final_events = []
    for ev in merged_events:
        if ev.get("id") in seen_ev:
            continue
        seen_ev.add(ev.get("id"))
        final_events.append(ev)
    final_events = final_events[:MAX_EVENTS]

    summary = _summarize(entries, openrouter, limzero_total)
    sig_payload = json.dumps({
        "entries": [
            {k: e.get(k) for k in ("id", "name", "quota", "free_type", "direct", "realname", "credit_card", "openai", "claim_url", "live")}
            for e in entries
        ],
        "openrouter": openrouter,
        "sources": [(s["id"], s.get("ok")) for s in new_sources],
    }, ensure_ascii=False, sort_keys=True)
    signature = hashlib.sha1(sig_payload.encode("utf-8")).hexdigest()
    content_changed = signature != old.get("signature")
    revision = int(old.get("revision") or 0) + (1 if content_changed else 0)
    if revision == 0 and any_ok:
        revision = 1
    stats = dict(old.get("stats") or {})
    stats["refresh_count"] = int(stats.get("refresh_count") or 0) + 1
    stats["last_changes"] = int(changes)
    stats["last_attempt_ok"] = bool(any_ok)
    new_cat = {
        "schema": SCHEMA_VERSION,
        "revision": revision,
        "refresh_seq": int(old.get("refresh_seq") or 0) + 1,
        "generated_at": now_iso if any_ok else (old.get("generated_at") or ""),
        "generated_ts": now_ts if any_ok else (old.get("generated_ts") or 0),
        "last_attempt_at": now_iso,
        "last_attempt_ts": now_ts,
        "signature": signature,
        "sources": new_sources,
        "summary": summary,
        "entries": entries,
        "openrouter": openrouter,
        "events": final_events,
        "stats": stats,
    }
    return new_cat, changes


# ---------------------------------------------------------------------------
# 服务对象
# ---------------------------------------------------------------------------
class FreeQuotaService:
    def __init__(self, home, store=None, engine=None, fetcher=None):
        self.home = Path(home)
        self.data_dir = self.home / "data" / "free_quota"
        self.catalog_path = self.data_dir / "catalog.json"
        self.state_path = self.data_dir / "state.json"
        self.store = store
        self.engine = engine
        self.fetcher = fetcher or HttpFetcher()
        self._data_lock = threading.RLock()
        self._refresh_lock = threading.Lock()
        self._refreshing = False
        self._bg_thread = None
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._load()

    # ---------- persistence ----------
    def _load(self):
        cat, err = _load_json_file(self.catalog_path, empty_catalog())
        if err and err.get("error"):
            print("[free_quota] 缓存读取失败，已重建：%s" % err["error"], flush=True)
        self.catalog = self._normalize_catalog(cat)
        st, err = _load_json_file(self.state_path, empty_state())
        if err and err.get("error"):
            print("[free_quota] 用户状态读取失败，已重建：%s" % err["error"], flush=True)
        self.state = self._normalize_state(st)

    @staticmethod
    def _normalize_catalog(raw):
        base = empty_catalog()
        if not isinstance(raw, dict):
            return base
        out = copy.deepcopy(base)
        for key in ("schema", "revision", "refresh_seq", "generated_at", "generated_ts",
                    "last_attempt_at", "last_attempt_ts", "signature", "events", "stats"):
            if key in raw:
                out[key] = raw[key]
        if isinstance(raw.get("summary"), dict):
            out["summary"].update(raw["summary"])
        if isinstance(raw.get("entries"), list):
            out["entries"] = [e for e in raw["entries"] if isinstance(e, dict) and e.get("id")]
        if isinstance(raw.get("openrouter"), dict):
            out["openrouter"].update(raw["openrouter"])
            if not isinstance(out["openrouter"].get("models"), list):
                out["openrouter"]["models"] = []
        # sources: 以 SOURCES_META 为准补齐并保留状态
        old_sources = {s.get("id"): s for s in raw.get("sources") or [] if isinstance(s, dict)}
        sources = []
        for meta in SOURCES_META:
            item = {**meta, "ok": None, "error": "", "fetched_at": "", "last_success_at": "", "count": 0}
            if meta["id"] in old_sources:
                item.update({k: v for k, v in old_sources[meta["id"]].items() if k in item})
            sources.append(item)
        out["sources"] = sources
        if not isinstance(out.get("events"), list):
            out["events"] = []
        if not isinstance(out.get("stats"), dict):
            out["stats"] = base["stats"]
        return out

    @staticmethod
    def _normalize_state(raw):
        out = empty_state()
        if not isinstance(raw, dict):
            return out
        src_settings = raw.get("settings") if isinstance(raw.get("settings"), dict) else {}
        auto = src_settings.get("auto_refresh", DEFAULT_SETTINGS["auto_refresh"])
        out["settings"]["auto_refresh"] = auto is not False
        try:
            hours = int(src_settings.get("interval_hours", DEFAULT_SETTINGS["interval_hours"]))
        except (TypeError, ValueError):
            hours = DEFAULT_SETTINGS["interval_hours"]
        if hours < 1 or hours > 24:
            hours = DEFAULT_SETTINGS["interval_hours"]
        out["settings"]["interval_hours"] = hours
        entries = raw.get("entries") if isinstance(raw.get("entries"), dict) else {}
        clean = {}
        for slug, val in entries.items():
            if not isinstance(slug, str) or not SLUG_RE.match(slug.lower()) or not isinstance(val, dict):
                continue
            status = val.get("status") if val.get("status") in ALLOWED_STATUSES else "new"
            note = _clean_note(val.get("note"))
            if status == "new" and not note:
                continue
            clean[slug] = {
                "status": status, "note": note,
                "updated_at": _clean_text(val.get("updated_at"), 40),
            }
        out["entries"] = clean
        out["updated_at"] = _clean_text(raw.get("updated_at"), 40)
        return out

    def _save_catalog(self, cat):
        _atomic_write(self.catalog_path, json.dumps(cat, ensure_ascii=False, indent=2))

    def _save_state(self):
        self.state["updated_at"] = _iso_now()
        _atomic_write(self.state_path, json.dumps(self.state, ensure_ascii=False, indent=2))

    # ---------- refresh ----------
    @property
    def is_refreshing(self):
        return bool(self._refreshing)

    def _fetch_all(self):
        tasks = {
            "limzero": self.fetcher.fetch_limzero,
            "nightly": self.fetcher.fetch_nightly,
            "openrouter": self.fetcher.fetch_openrouter,
        }
        results = {}
        ex = ThreadPoolExecutor(max_workers=3, thread_name_prefix="free-quota-fetch")
        try:
            futures = {ex.submit(fn): key for key, fn in tasks.items()}
            done, pending = wait(list(futures.keys()), timeout=FETCH_TIMEOUT_S + 6)
            for fut in done:
                key = futures[fut]
                try:
                    data = fut.result()
                    results[key] = {"ok": True, "data": data}
                except Exception as exc:  # noqa: BLE001
                    results[key] = {"ok": False, "error": _clean_text(str(exc) or exc.__class__.__name__, 200)}
            for fut in pending:
                key = futures[fut]
                results[key] = {"ok": False, "error": "抓取超时（>%ds）" % (FETCH_TIMEOUT_S + 6)}
                fut.cancel()
        finally:
            ex.shutdown(wait=False, cancel_futures=True)
        for key in tasks:
            results.setdefault(key, {"ok": False, "error": "未返回结果"})
        return results

    def _result_from_catalog(self, joined=False, changes=None, duration_ms=None):
        with self._data_lock:
            cat = copy.deepcopy(self.catalog)
        any_ok = bool((cat.get("stats") or {}).get("last_attempt_ok"))
        errs = ["%s：%s" % (s.get("name"), s.get("error")) for s in cat.get("sources") or [] if not s.get("ok")]
        out = {
            "ok": any_ok,
            "busy": False,
            "joined": bool(joined),
            "changes": int((cat.get("stats") or {}).get("last_changes") or 0) if changes is None else changes,
            "duration_ms": int((cat.get("stats") or {}).get("last_duration_ms") or 0) if duration_ms is None else duration_ms,
            "errors": errs,
            "view": self.view(),
        }
        if not any_ok:
            out["error"] = "所有数据源同步失败（已保留上次缓存）：" + "；".join(errs)
        return out

    def refresh(self, wait_timeout=35):
        """执行一次同步（单飞）。

        若已有同步在进行：最多等待 wait_timeout 秒让它完成，然后直接返回那次同步的结果视图，
        不会重复发起第二次抓取；等待超时返回 busy=True。
        """
        if not self._refresh_lock.acquire(blocking=False):
            if wait_timeout and wait_timeout > 0:
                if self._refresh_lock.acquire(timeout=wait_timeout):
                    self._refresh_lock.release()
                    return self._result_from_catalog(joined=True)
            return {"ok": False, "busy": True, "error": "已有同步任务正在进行，请稍后再试", "view": self.view()}
        t0 = time.time()
        self._refreshing = True
        try:
            results = self._fetch_all()
            now = _now()
            now_iso = now.isoformat(timespec="seconds")
            now_ts = time.time()
            with self._data_lock:
                old = copy.deepcopy(self.catalog)
                new_cat, changes = _merge_catalog(old, results, now_iso, now_ts)
                new_cat["stats"]["last_duration_ms"] = int((time.time() - t0) * 1000)
                self.catalog = new_cat
                try:
                    self._save_catalog(new_cat)
                except OSError as exc:
                    return {"ok": False, "error": "写入缓存失败：%s" % exc, "view": self.view()}
            return self._result_from_catalog(joined=False, changes=changes)
        finally:
            self._refreshing = False
            self._refresh_lock.release()

    # ---------- state / settings ----------
    def update_entry(self, body):
        if not isinstance(body, dict):
            raise ValueError("请求体必须是 JSON 对象")
        slug = str(body.get("slug") or "").strip().lower()
        if not slug or not SLUG_RE.match(slug):
            raise ValueError("条目 ID 不合法")
        with self._data_lock:
            known = {e.get("id") for e in self.catalog.get("entries") or []}
            if slug not in known:
                raise ValueError("额度条目不存在：%s" % slug)
            cur = dict((self.state.get("entries") or {}).get(slug) or {"status": "new", "note": "", "updated_at": ""})
            if "status" in body:
                status = str(body.get("status") or "").strip().lower()
                if status not in ALLOWED_STATUSES:
                    raise ValueError("状态仅支持 new / claimed / used_up / ignored")
                cur["status"] = status
            if "note" in body:
                note = body.get("note")
                if note is None:
                    note = ""
                if not isinstance(note, str):
                    raise ValueError("备注必须是字符串")
                cur["note"] = _clean_note(note)
            cur["updated_at"] = _iso_now()
            entries = dict(self.state.get("entries") or {})
            if cur.get("status") == "new" and not cur.get("note"):
                entries.pop(slug, None)
            else:
                entries[slug] = cur
            self.state["entries"] = entries
            self._save_state()
            return {"ok": True, "slug": slug, "entry": cur if slug in entries else {"status": "new", "note": "", "updated_at": cur["updated_at"]}}

    def update_settings(self, body):
        if not isinstance(body, dict):
            raise ValueError("请求体必须是 JSON 对象")
        with self._data_lock:
            settings = dict(self.state.get("settings") or DEFAULT_SETTINGS)
            if "auto_refresh" in body:
                val = body.get("auto_refresh")
                if not isinstance(val, bool):
                    raise ValueError("auto_refresh 必须是布尔值 true / false")
                settings["auto_refresh"] = val
            if "interval_hours" in body:
                val = body.get("interval_hours")
                if isinstance(val, bool):
                    raise ValueError("自动刷新间隔不合法")
                try:
                    hours = int(val)
                except (TypeError, ValueError):
                    raise ValueError("自动刷新间隔不合法")
                if hours < 1 or hours > 24:
                    raise ValueError("自动刷新间隔需为 1–24 之间的整数小时")
                settings["interval_hours"] = hours
            self.state["settings"] = settings
            self._save_state()
        self._wake_event.set()
        return {"ok": True, "settings": copy.deepcopy(settings)}

    # ---------- view + 本机接入匹配 ----------
    def _integration_data(self):
        """汇总本机已配置服务商与模型额度（不输出任何 API Key）。"""
        providers_raw = []
        models = []
        if self.store is not None:
            try:
                for p in self.store.providers_snapshot():
                    if not isinstance(p, dict):
                        continue
                    providers_raw.append({
                        "id": str(p.get("id") or ""),
                        "name": str(p.get("name") or p.get("id") or ""),
                        "base_url": str(p.get("base_url") or ""),
                        "enabled": bool(p.get("enabled", True)),
                        "has_key": bool(p.get("api_key")),
                    })
            except Exception:  # noqa: BLE001
                providers_raw = []
        if self.engine is not None and hasattr(self.engine, "overview"):
            try:
                ov = self.engine.overview()
                models = [m for m in (ov.get("models") or []) if isinstance(m, dict)]
            except Exception:  # noqa: BLE001
                models = []
        by_provider = {}
        for m in models:
            pid = str(m.get("provider_id") or "")
            row = by_provider.setdefault(pid, {
                "total_models": 0, "enabled_models": 0, "ready": 0, "cooling": 0,
                "rpd_used": 0, "rpd_limit": 0, "rpd_remaining": 0, "rpd_limited": False,
                "token_quota": 0, "token_used": 0, "token_remaining": 0, "token_limited": False,
            })
            row["total_models"] += 1
            if m.get("enabled"):
                row["enabled_models"] += 1
            st = m.get("status")
            if st == "ready":
                row["ready"] += 1
            elif st == "cooling":
                row["cooling"] += 1
            try:
                rl = int(m.get("rpd_limit") or 0)
            except (TypeError, ValueError):
                rl = 0
            if rl > 0:
                row["rpd_limited"] = True
                row["rpd_limit"] += rl
                row["rpd_used"] += int(m.get("rpd_used") or 0)
                try:
                    rem = m.get("rpd_remaining")
                    row["rpd_remaining"] += rl - int(m.get("rpd_used") or 0) if rem is None else int(rem)
                except (TypeError, ValueError):
                    row["rpd_remaining"] += max(0, rl - int(m.get("rpd_used") or 0))
            try:
                tq = int(m.get("token_quota") or 0)
            except (TypeError, ValueError):
                tq = 0
            if tq > 0:
                row["token_limited"] = True
                row["token_quota"] += tq
                tu = int(m.get("token_used") or 0)
                row["token_used"] += tu
                row["token_remaining"] += max(0, tq - tu)
        my_providers = []
        for p in providers_raw:
            row = by_provider.get(p["id"]) or {
                "total_models": 0, "enabled_models": 0, "ready": 0, "cooling": 0,
                "rpd_used": 0, "rpd_limit": 0, "rpd_remaining": 0, "rpd_limited": False,
                "token_quota": 0, "token_used": 0, "token_remaining": 0, "token_limited": False,
            }
            status = "ready" if row["ready"] > 0 else ("cooling" if row["cooling"] > 0 else (
                "idle" if row["enabled_models"] > 0 else "empty"))
            my_providers.append({
                "id": p["id"], "name": p["name"], "has_key": p["has_key"], "enabled": p["enabled"],
                "base_url_host": urllib.parse.urlsplit(p["base_url"]).netloc if p.get("base_url") else "",
                **row, "status": status,
                "_haystack": ("%s %s %s" % (p["id"], p["name"], p["base_url"])).lower(),
            })
        return my_providers

    def _attach_integrations(self, catalog):
        out = copy.deepcopy(catalog)
        try:
            my_providers = self._integration_data()
        except Exception:  # noqa: BLE001
            my_providers = []
        entries = out.get("entries") or []
        matched_by_slug = {}
        for p in my_providers:
            hay = p.get("_haystack") or ""
            matched_ids = []
            for e in entries:
                slug = e.get("id") or ""
                tokens = MATCH_TOKENS.get(slug) or [slug]
                if any(tok and tok.lower() in hay for tok in tokens):
                    matched_ids.append(slug)
                    matched_by_slug[slug] = {
                        "provider_id": p["id"], "provider_name": p["name"], "has_key": p["has_key"],
                        "enabled": p["enabled"], "status": p["status"],
                        "enabled_models": p["enabled_models"], "ready": p["ready"], "cooling": p["cooling"],
                        "rpd_limited": p["rpd_limited"], "rpd_used": p["rpd_used"],
                        "rpd_remaining": p["rpd_remaining"],
                        "token_limited": p["token_limited"], "token_quota": p["token_quota"],
                        "token_used": p["token_used"], "token_remaining": p["token_remaining"],
                    }
            p["entry_ids"] = matched_ids
        for e in entries:
            e["integration"] = matched_by_slug.get(e.get("id"))
            e["base_url"] = BASE_URLS.get(e.get("id") or "", "")
        clean_providers = []
        for p in my_providers:
            cp = {k: v for k, v in p.items() if not k.startswith("_")}
            clean_providers.append(cp)
        out["my_providers"] = clean_providers
        return out

    def view(self):
        with self._data_lock:
            cat = copy.deepcopy(self.catalog)
            state = copy.deepcopy(self.state)
            refreshing = self._refreshing
        out = self._attach_integrations(cat)
        out["state"] = state
        out["settings"] = state.get("settings") or copy.deepcopy(DEFAULT_SETTINGS)
        out["refreshing"] = refreshing
        out["server_time"] = _iso_now()
        out["server_ts"] = time.time()
        last_ts = float(cat.get("last_attempt_ts") or 0)
        settings = out["settings"]
        if settings.get("auto_refresh"):
            interval = int(settings.get("interval_hours") or 6) * 3600
            if not cat.get("stats", {}).get("last_attempt_ok") and cat.get("last_attempt_ts"):
                interval = min(FAILED_RETRY_S, interval)
            if last_ts > 0:
                out["next_refresh_ts"] = last_ts + interval
                out["next_refresh_at"] = _iso_from_ts(last_ts + interval)
            else:
                out["next_refresh_ts"] = time.time()
                out["next_refresh_at"] = _iso_from_ts(time.time())
        else:
            out["next_refresh_ts"] = None
            out["next_refresh_at"] = ""
        out["interval_choices"] = list(INTERVAL_CHOICES)
        out["sources"] = [
            {k: s.get(k) for k in ("id", "name", "url", "kind", "note", "attribution", "ok", "error",
                                    "fetched_at", "last_success_at", "count")}
            for s in out.get("sources") or []
        ]
        out["meta"] = {
            "base_urls_known": sorted(BASE_URLS.keys()),
            "limzero_source": limzero_url,
            "nightly_source": nightly_page_url,
            "openrouter_source": openrouter_site_url,
            "openrouter_keys_url": openrouter_keys_url,
        }
        return out

    def summary(self):
        with self._data_lock:
            cat = copy.deepcopy(self.catalog)
            state = copy.deepcopy(self.state)
        return {
            "revision": cat.get("revision", 0),
            "refresh_seq": cat.get("refresh_seq", 0),
            "generated_at": cat.get("generated_at", ""),
            "last_attempt_at": cat.get("last_attempt_at", ""),
            "refreshing": self._refreshing,
            "settings": state.get("settings") or DEFAULT_SETTINGS,
            "summary": cat.get("summary") or {},
            "sources": [
                {k: s.get(k) for k in ("id", "name", "ok", "error", "fetched_at", "last_success_at", "count")}
                for s in cat.get("sources") or []
            ],
            "server_ts": time.time(),
        }

    # ---------- background loop ----------
    def _interval_seconds(self):
        with self._data_lock:
            settings = dict(self.state.get("settings") or DEFAULT_SETTINGS)
            cat = self.catalog
            if not settings.get("auto_refresh"):
                return None
            interval = int(settings.get("interval_hours") or DEFAULT_SETTINGS["interval_hours"]) * 3600
            last = float(cat.get("last_attempt_ts") or 0)
            if last <= 0:
                return 0.0
            if not (cat.get("stats") or {}).get("last_attempt_ok"):
                interval = min(FAILED_RETRY_S, interval)
            return max(0.0, last + interval - time.time())

    def _should_refresh_now(self):
        wait_s = self._interval_seconds()
        return wait_s is not None and wait_s <= 0.5

    def start_background(self):
        if self._bg_thread is not None and self._bg_thread.is_alive():
            return
        self._stop_event.clear()

        def loop():
            # 启动后立即检查是否过期 / 首次运行；避免和启动日志抢输出，稍等片刻
            self._stop_event.wait(0.8)
            while not self._stop_event.is_set():
                try:
                    if self._should_refresh_now():
                        self.refresh(wait_timeout=0.1)
                except Exception as exc:  # noqa: BLE001
                    print("[free_quota] 后台刷新异常：%s" % exc, flush=True)
                wait_s = self._interval_seconds()
                if wait_s is None:
                    timeout = REFRESH_POLL_S
                else:
                    timeout = max(1.0, min(REFRESH_POLL_S, wait_s))
                self._wake_event.wait(timeout)
                self._wake_event.clear()

        self._bg_thread = threading.Thread(target=loop, name="free-quota-refresh", daemon=True)
        self._bg_thread.start()

    def stop_background(self):
        self._stop_event.set()
        self._wake_event.set()
        t = self._bg_thread
        if t is not None and t.is_alive():
            t.join(timeout=2.0)


def create_service(home, store=None, engine=None):
    return FreeQuotaService(home, store=store, engine=engine)