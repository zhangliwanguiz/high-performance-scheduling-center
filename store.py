#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""配置存储：服务商 / 模型 / 全局设置 的读写、校验与脱敏。

文件位置：<home>/config/router.json
- 新增、修改、删除立即落盘并通知监听者（引擎会热重载，无需重启）
- API Key 明文只保存在本机配置文件中，管理接口一律脱敏返回
"""
import copy
import json
import os
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
VERSION = "1.0.0"

PROVIDER_TYPES = ("openai", "anthropic", "gemini")
PROVIDER_TYPE_LABELS = {
    "openai": "OpenAI 兼容",
    "anthropic": "Anthropic 原生",
    "gemini": "Gemini 原生",
}
PROXY_MODES = ("inherit", "auto", "direct", "url")
SETTINGS_PROXY_MODES = ("auto", "direct", "url")
SETTINGS_SCHED_MODES = ("score", "priority", "ai")
# AI 智能调度：可同时选择的指挥模型数量上限、调度目标长度上限、指挥调用超时范围
AI_MAX_COMMANDERS = 8
AI_GOAL_MAX_CHARS = 600
AI_TIMEOUT_MIN_S = 2
AI_TIMEOUT_MAX_S = 15
# 模型类别：自动调度别名只在对应类别内选模型
#   model=auto  → 类别 1（免费谷歌等好用模型）
#   model=autof → 类别 2（付费模型）
#   model=autom → 类别 3（硅基流动免费小模型）
MODEL_CATEGORIES = (
    (1, "免费谷歌等好用模型", "auto"),
    (2, "付费模型", "autof"),
    (3, "硅基流动免费小模型", "autom"),
)
MODEL_CATEGORY_IDS = tuple(c[0] for c in MODEL_CATEGORIES)
AUTO_ALIASES = {c[2]: c[0] for c in MODEL_CATEGORIES}
RESERVED_MODEL_IDS = tuple(AUTO_ALIASES.keys())
DEFAULT_MODEL_CATEGORY = 1
# 跨类别兜底唯一允许的落点：类别 3（autom，低成本免费小模型）
CROSS_FALLBACK_CATEGORY = MODEL_CATEGORIES[-1][0]


def category_label(cat):
    for cid, name, _alias in MODEL_CATEGORIES:
        if cid == cat:
            return name
    return "类别 %s" % cat


def _norm_category(value):
    try:
        cat = int(value)
    except (TypeError, ValueError):
        return DEFAULT_MODEL_CATEGORY
    return cat if cat in MODEL_CATEGORY_IDS else DEFAULT_MODEL_CATEGORY


DEFAULT_SCHED_WEIGHTS = {
    "w_rpm": 8.0,
    "w_tpm": 4.0,
    "w_inflight": 2.0,
    "w_latency": 5.0,
    "w_recent": 1.0,
}

DEFAULT_SETTINGS = {
    "host": "127.0.0.1",
    # 默认 2701（本副本独立端口，不与原 8010 实例及其他服务冲突）；可在界面或配置里改
    "port": 2701,
    "gateway_key": "",
    "max_queue_wait": 15.0,
    "call_timeout": 18,
    "max_call_timeout": 120,
    "cooldown": 300,
    "rate_cooldown_max": 90,
    "overload_cooldown": 45,
    "net_cooldown": 30,
    "max_net_tries": 2,
    "probe_ttl": 20,
    "probe_timeout": 3.0,
    "day_offset_hours": -8.0,
    "proxy_mode": "auto",
    "proxy_url": "",
    # 调度策略：综合评分模式 / 严格优先级模式；评分权重与 RPM 安全余量
    "sched_mode": "score",
    "w_rpm": 8.0,
    "w_tpm": 4.0,
    "w_inflight": 2.0,
    "w_latency": 5.0,
    "w_recent": 1.0,
    "rpm_margin_pct": 10,
    "manual_model": "",
    # 按别名固定模型：{"auto": "", "autof": "", "autom": ""}。固定后该别名只调用指定模型（不评分、不切换）；
    # manual_model 为旧字段，始终镜像 manual_models["auto"]
    "manual_models": {"auto": "", "autof": "", "autom": ""},
    # AI 智能调度（sched_mode="ai" 时生效）：由选定的指挥模型根据任务方向与实时 RPD/RPM/TPM 选出处理模型
    "ai_commander_models": [],
    "ai_goal": "",
    "ai_timeout_s": 6,
    # 类别级调度策略：{"1": {sched_mode/w_*/rpm_margin_pct/max_queue_wait/ai_*}, ...}；
    # 未单独设置的类别沿用上面的全局调度设置
    "category_strategies": {},
}

# 可按类别单独设置的调度策略字段
STRATEGY_NUM_KEYS = ("w_rpm", "w_tpm", "w_inflight", "w_latency", "w_recent", "rpm_margin_pct", "max_queue_wait", "ai_timeout_s")
STRATEGY_AI_KEYS = ("ai_commander_models", "ai_goal", "ai_timeout_s")
STRATEGY_KEYS = ("sched_mode", "ai_commander_models", "ai_goal") + STRATEGY_NUM_KEYS

# 三个自动调度别名（各自对应一个类别），也是 manual_models 的合法键
MANUAL_ALIASES = tuple(c[2] for c in MODEL_CATEGORIES)


def _clean_commander_ids(raw, models, strict=False):
    """归一化 AI 指挥模型 ID 列表：去重保序、最多 AI_MAX_COMMANDERS 个。
    strict=True 用于保存配置：非法/停用的模型直接报错；strict=False 用于加载兜底：静默丢弃无效项。"""
    if raw is None or raw == "":
        return []
    if not isinstance(raw, list):
        if strict:
            raise ValueError("ai_commander_models 必须是模型 ID 数组，例如 [\"qwen3-8b\"]")
        return []
    if strict and len(raw) > AI_MAX_COMMANDERS:
        raise ValueError("最多选择 %d 个 AI 指挥模型" % AI_MAX_COMMANDERS)
    by_id = {m.get("id"): m for m in models} if models is not None else None
    out = []
    for item in raw:
        mid = str(item or "").strip()
        if not mid:
            continue
        if mid in out:
            continue
        if by_id is not None:
            target = by_id.get(mid)
            if not target:
                if strict:
                    raise ValueError("指挥模型不存在：%s" % mid)
                continue
            if not target.get("enabled"):
                if strict:
                    raise ValueError("指挥模型「%s」已停用，不能设为 AI 指挥模型" % mid)
                continue
        elif not MODEL_ID_RE.match(mid):
            continue
        out.append(mid)
        if len(out) >= AI_MAX_COMMANDERS:
            if strict and len(raw) > AI_MAX_COMMANDERS:
                raise ValueError("最多选择 %d 个 AI 指挥模型" % AI_MAX_COMMANDERS)
            break
    if strict and isinstance(raw, list):
        # 传入数量超过上限（即使有重复项）也明确拒绝，避免静默截断
        uniq = []
        for item in raw:
            mid = str(item or "").strip()
            if mid and mid not in uniq:
                uniq.append(mid)
        if len(uniq) > AI_MAX_COMMANDERS:
            raise ValueError("最多选择 %d 个 AI 指挥模型" % AI_MAX_COMMANDERS)
    return out


def _clean_ai_goal(raw, strict=False):
    if raw is None:
        return ""
    if not isinstance(raw, str):
        if strict:
            raise ValueError("AI 调度目标/方向必须是文本（ai_goal）")
        return ""
    text = raw.strip()
    if len(text) > AI_GOAL_MAX_CHARS:
        if strict:
            raise ValueError("AI 调度目标最多 %d 个字" % AI_GOAL_MAX_CHARS)
        text = text[:AI_GOAL_MAX_CHARS]
    return text


def _clean_manual_models(raw, models, legacy=""):
    """归一化按别名固定模型，返回完整的 {alias: model_id}（不可用/不存在/已停用的模型自动清空）。
    兼容旧配置：没有 manual_models 时，把旧的 manual_model 迁移为 auto 别名固定。"""
    by_id = {m.get("id"): m for m in (models or [])}
    out = {a: "" for a in MANUAL_ALIASES}
    has_dict = isinstance(raw, dict)
    if has_dict:
        for a in MANUAL_ALIASES:
            mid = str(raw.get(a) or "").strip()
            if mid and by_id.get(mid, {}).get("enabled"):
                out[a] = mid
    old = str(legacy or "").strip()
    if not has_dict and old and by_id.get(old, {}).get("enabled"):
        out["auto"] = old
    return out


def _clear_manual_ref(settings, model_ids):
    """模型被停用/删除时清掉固定使用它的别名；manual_model 始终镜像 manual_models["auto"]。"""
    if isinstance(model_ids, str):
        model_ids = {model_ids}
    ids = set(model_ids or ())
    mm = settings.get("manual_models") if isinstance(settings.get("manual_models"), dict) else {}
    settings["manual_models"] = {
        a: ("" if str(mm.get(a) or "") in ids else str(mm.get(a) or "")) for a in MANUAL_ALIASES
    }
    settings["manual_model"] = settings["manual_models"].get("auto") or ""
    # 同步清理 AI 指挥模型引用：全局与各类别策略里都不再指向已停用/删除的模型
    cur_cmds = settings.get("ai_commander_models")
    if isinstance(cur_cmds, list):
        settings["ai_commander_models"] = [m for m in cur_cmds if str(m or "") not in ids]
    cs = settings.get("category_strategies")
    if isinstance(cs, dict):
        for item in cs.values():
            if isinstance(item, dict) and isinstance(item.get("ai_commander_models"), list):
                item["ai_commander_models"] = [m for m in item["ai_commander_models"] if str(m or "") not in ids]

# key -> (kind, min, max, label)
SETTINGS_NUM_SPECS = {
    "port": ("int", 1, 65535, "服务端口"),
    "max_queue_wait": ("float", 0, 300, "最长排队等待"),
    "call_timeout": ("int", 3, 600, "短请求超时"),
    "max_call_timeout": ("int", 5, 900, "长文本最大超时"),
    "cooldown": ("int", 5, 7200, "常规冷却"),
    "rate_cooldown_max": ("int", 5, 1800, "429 冷却上限"),
    "overload_cooldown": ("int", 1, 1800, "过载冷却"),
    "net_cooldown": ("int", 1, 1800, "网络失败冷却"),
    "max_net_tries": ("int", 1, 20, "网络失败重试次数"),
    "probe_ttl": ("int", 0, 3600, "可达性缓存时间"),
    "probe_timeout": ("float", 0.5, 30, "探活超时"),
    "day_offset_hours": ("float", -12, 14, "配额日偏移"),
    # 调度策略参数
    "w_rpm": ("float", 0, 30, "RPM 占用惩罚权重"),
    "w_tpm": ("float", 0, 30, "TPM 占用惩罚权重"),
    "w_inflight": ("float", 0, 20, "并发占用惩罚权重"),
    "w_latency": ("float", 0, 30, "延迟惩罚权重"),
    "w_recent": ("float", 0, 20, "刚使用避让权重"),
    "rpm_margin_pct": ("int", 0, 50, "RPM 安全余量"),
    "ai_timeout_s": ("int", AI_TIMEOUT_MIN_S, AI_TIMEOUT_MAX_S, "AI 指挥超时"),
}

MODEL_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:\-]{0,63}$")
_MASK_PREFIX = "••••••••"


def _clean_category_strategies(raw):
    """归一化类别级调度策略（用于加载配置文件时兜底，非法字段静默丢弃并回退全局设置）。"""
    out = {}
    if not isinstance(raw, dict):
        return out
    valid = tuple(str(c) for c in MODEL_CATEGORY_IDS)
    for key, val in raw.items():
        cat_key = str(key).strip()
        if cat_key not in valid or not isinstance(val, dict):
            continue
        item = {}
        if val.get("sched_mode") in SETTINGS_SCHED_MODES:
            item["sched_mode"] = val["sched_mode"]
        if "ai_commander_models" in val:
            item["ai_commander_models"] = _clean_commander_ids(val.get("ai_commander_models"), None, strict=False)
        if "ai_goal" in val:
            item["ai_goal"] = _clean_ai_goal(val.get("ai_goal"), strict=False)
        for k in STRATEGY_NUM_KEYS:
            if k not in val or val[k] is None or val[k] == "":
                continue
            kind, lo, hi, _label = SETTINGS_NUM_SPECS[k]
            try:
                num = int(float(val[k])) if kind == "int" else float(val[k])
            except (TypeError, ValueError):
                continue
            if lo <= num <= hi:
                item[k] = num
        if item:
            out[cat_key] = item
    return out


def category_strategy(settings, category=DEFAULT_MODEL_CATEGORY):
    """返回某个类别实际生效的调度策略：类别独立设置优先，未设置的字段沿用全局设置。"""
    settings = settings or {}
    out = {
        "sched_mode": str(settings.get("sched_mode") or "score"),
        "w_rpm": float(settings.get("w_rpm", DEFAULT_SCHED_WEIGHTS["w_rpm"])),
        "w_tpm": float(settings.get("w_tpm", DEFAULT_SCHED_WEIGHTS["w_tpm"])),
        "w_inflight": float(settings.get("w_inflight", DEFAULT_SCHED_WEIGHTS["w_inflight"])),
        "w_latency": float(settings.get("w_latency", DEFAULT_SCHED_WEIGHTS["w_latency"])),
        "w_recent": float(settings.get("w_recent", DEFAULT_SCHED_WEIGHTS["w_recent"])),
        "rpm_margin_pct": int(float(settings.get("rpm_margin_pct", 10) or 0)),
        "max_queue_wait": float(settings.get("max_queue_wait") if settings.get("max_queue_wait") is not None else 15.0),
        "ai_commander_models": [str(x) for x in (settings.get("ai_commander_models") or []) if str(x or "").strip()][:AI_MAX_COMMANDERS],
        "ai_goal": _clean_ai_goal(settings.get("ai_goal"), strict=False),
        "ai_timeout_s": int(float(settings.get("ai_timeout_s") or 6)),
    }
    if out["sched_mode"] not in SETTINGS_SCHED_MODES:
        out["sched_mode"] = "score"
    if out["ai_timeout_s"] < AI_TIMEOUT_MIN_S or out["ai_timeout_s"] > AI_TIMEOUT_MAX_S:
        out["ai_timeout_s"] = 6
    try:
        cat_key = str(int(category if category is not None else DEFAULT_MODEL_CATEGORY))
    except (TypeError, ValueError):
        cat_key = str(DEFAULT_MODEL_CATEGORY)
    raw = (settings.get("category_strategies") or {}).get(cat_key) or {}
    if isinstance(raw, dict):
        if raw.get("sched_mode") in SETTINGS_SCHED_MODES:
            out["sched_mode"] = raw["sched_mode"]
        for k in ("w_rpm", "w_tpm", "w_inflight", "w_latency", "w_recent"):
            if raw.get(k) is not None:
                try:
                    out[k] = float(raw[k])
                except (TypeError, ValueError):
                    pass
        if raw.get("rpm_margin_pct") is not None:
            try:
                out["rpm_margin_pct"] = int(float(raw["rpm_margin_pct"]))
            except (TypeError, ValueError):
                pass
        if raw.get("max_queue_wait") is not None:
            try:
                out["max_queue_wait"] = float(raw["max_queue_wait"])
            except (TypeError, ValueError):
                pass
        if "ai_commander_models" in raw and isinstance(raw.get("ai_commander_models"), list):
            out["ai_commander_models"] = _clean_commander_ids(raw.get("ai_commander_models"), None, strict=False)
        if "ai_goal" in raw and isinstance(raw.get("ai_goal"), str):
            out["ai_goal"] = _clean_ai_goal(raw.get("ai_goal"), strict=False)
        if raw.get("ai_timeout_s") is not None:
            try:
                val = int(float(raw["ai_timeout_s"]))
                if AI_TIMEOUT_MIN_S <= val <= AI_TIMEOUT_MAX_S:
                    out["ai_timeout_s"] = val
            except (TypeError, ValueError):
                pass
    return out


def category_strategy_custom(settings, category=DEFAULT_MODEL_CATEGORY):
    """该类别是否单独保存过策略（False 表示跟随全局设置）。"""
    try:
        cat_key = str(int(category if category is not None else DEFAULT_MODEL_CATEGORY))
    except (TypeError, ValueError):
        cat_key = str(DEFAULT_MODEL_CATEGORY)
    return bool(((settings or {}).get("category_strategies") or {}).get(cat_key))


def mask_secret(value):
    value = str(value or "")
    if not value:
        return ""
    if len(value) <= 8:
        return _MASK_PREFIX
    return _MASK_PREFIX + value[-4:]


def _default_models():
    # 依据 Google AI Studio 免费层「速率限制（按模型）」配置：仅收录有免费额度的文本输出对话模型
    specs = [
        ("gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite", 15, 250000, 500, 100, 0.9, 5,
         ["日常主力", "快速响应", "高性价比"],
         "日常对话 / 写作 / 翻译主力：15 RPM · 250K TPM · 500 RPD，额度大、速度快"),
        ("gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite", 15, 250000, 500, 95, 1.2, 5,
         ["日常备用", "快速响应", "高性价比"],
         "日常高频备用：15 RPM · 250K TPM · 500 RPD，3.5 限流时稳定接管"),
        ("gemma-4-31b-it", "Gemma 4 31B", 30, 16000, 14400, 86, 1.0, 4,
         ["短文本", "高频批量", "开源模型"],
         "短文本批量 / 分类摘要：30 RPM · 16K TPM · 1.44 万 RPD，单请求不宜超过 16K tokens"),
        ("gemma-4-26b-a4b-it", "Gemma 4 26B A4B", 30, 16000, 14400, 82, 0.9, 4,
         ["短文本", "超高频", "轻量兜底"],
         "轻量短问答 / 批量打标：30 RPM · 16K TPM · 1.44 万 RPD，速度快但仅适合短请求"),
        ("gemini-3.8-flash", "Gemini 3.8 Flash", 5, 250000, 20, 62, 1.8, 2,
         ["复杂推理", "代码", "高质量"],
         "复杂推理 / 代码 / 长文首选高端：5 RPM · 250K TPM · 20 RPD，额度少请省用"),
        ("gemini-3.6-flash", "Gemini 3.6 Flash", 5, 250000, 20, 60, 1.5, 2,
         ["均衡旗舰", "推理", "代码"],
         "高质量均衡旗舰：5 RPM · 250K TPM · 20 RPD，复杂任务备用"),
        ("gemini-4-hydrogen", "Gemini 4 Hydrogen", 5, 250000, 20, 58, 2.5, 2,
         ["高阶推理", "难题攻坚", "长上下文"],
         "高阶推理 / 难题攻坚 / 长上下文：5 RPM · 250K TPM · 20 RPD，低频高质量"),
        ("gemini-3-flash-preview", "Gemini 3 Flash", 5, 250000, 20, 54, 1.5, 2,
         ["综合任务", "多模态备用", "高质量"],
         "综合任务 / 多模态理解备用：5 RPM · 250K TPM · 20 RPD（上游 ID gemini-3-flash-preview）"),
    ]
    models = []
    for mid, name, rpm, tpm, rpd, prio, lat, infl, tags, note in specs:
        models.append({
            "id": mid, "provider_id": "gemini", "remote_name": mid, "display_name": name,
            "rpm": rpm, "tpm": tpm, "rpd": rpd, "priority": prio,
            "max_inflight": infl, "latency": lat,
            "timeout": 60 if mid == "gemma-4-31b-it" else 0,
            "enabled": True, "category": 1, "tags": list(tags), "note": note,
            # Gemma 系列在 Gemini OpenAI 兼容端点不保证支持函数调用，默认不接带 tools 的请求
            "tools": mid not in ("gemma-4-31b-it", "gemma-4-26b-a4b-it"),
        })
    return models


def default_config():
    return {
        "version": 1,
        "settings": dict(DEFAULT_SETTINGS),
        "providers": [{
            "id": "gemini", "name": "Google Gemini 官方", "type": "openai",
            "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
            "api_key": "", "proxy": "inherit", "proxy_url": "",
            "headers": {}, "enabled": True, "no_key": False,
            "note": "Google AI Studio 免费额度；请在「服务商」页填写 API Key",
        }],
        "models": _default_models(),
    }


def _atomic_write(path, data_text):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(data_text, encoding="utf-8")
    os.replace(tmp, path)


def _as_int(value, default, lo, hi, label):
    if value is None or value == "":
        value = default
    try:
        num = int(float(value))
    except (TypeError, ValueError):
        raise ValueError("%s 必须是整数" % label)
    if not (lo <= num <= hi):
        raise ValueError("%s 需在 %s ~ %s 之间" % (label, lo, hi))
    return num


def _as_float(value, default, lo, hi, label):
    if value is None or value == "":
        value = default
    try:
        num = float(value)
    except (TypeError, ValueError):
        raise ValueError("%s 必须是数字" % label)
    if not (lo <= num <= hi):
        raise ValueError("%s 需在 %s ~ %s 之间" % (label, lo, hi))
    return num


def _as_bool(value, default=False):
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on", "是")
    return default


def _clean_text(value, limit=200):
    text = str(value if value is not None else "").strip()
    return text[:limit]


def _parse_tags(value):
    """使用场景标签：支持数组或逗号/顿号分隔文本，去重并限制最多 8 个、每个 20 字。"""
    if value is None:
        return []
    if isinstance(value, str):
        parts = re.split(r"[,，、;；\n]+", value)
    elif isinstance(value, (list, tuple, set)):
        parts = list(value)
    else:
        return []
    out = []
    for part in parts:
        tag = _clean_text(part, 20).strip()
        if tag and tag not in out:
            out.append(tag)
        if len(out) >= 8:
            break
    return out


def _infer_tools(value, default=True):
    """模型是否支持工具调用：显式字段优先，旧配置从标签/备注推断，未知默认允许。"""
    if "tools" in value and value.get("tools") is not None:
        return _as_bool(value.get("tools"), default)
    tags = _parse_tags(value.get("tags"))
    note = str(value.get("note") or "").lower()
    if ("不支持工具调用" in note or "不支持函数调用" in note
            or "function call is not supported" in note):
        return False
    if "工具调用" in tags or "function calling" in note or "支持工具调用" in note:
        return True
    return default


def _validate_url(url, label="地址"):
    url = str(url or "").strip().rstrip("/")
    if not url:
        raise ValueError("%s 不能为空" % label)
    if not re.match(r"^https?://[^\s/]+", url, re.I):
        raise ValueError("%s 必须以 http:// 或 https:// 开头" % label)
    if any(ch in url for ch in (" ", "\t", "\n", "\r")):
        raise ValueError("%s 不能包含空白字符" % label)
    return url


def _slugify(text):
    raw = re.sub(r"[^A-Za-z0-9._\-]+", "-", str(text or "").strip().lower())
    raw = re.sub(r"-{2,}", "-", raw).strip("-._")
    return raw[:56]


def _parse_headers(value):
    if value in (None, ""):
        return {}
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            raise ValueError("额外请求头必须是合法 JSON 对象，例如 {\"HTTP-Referer\": \"https://x.com\"}")
    if not isinstance(value, dict):
        raise ValueError("额外请求头必须是 JSON 对象")
    out = {}
    for k, v in value.items():
        key = str(k).strip()
        val = str(v).strip() if v is not None else ""
        if key and val:
            out[key] = val
    return out


class ConfigStore:
    def __init__(self, home=None):
        self.home = Path(home or os.environ.get("ROUTER_HOME") or APP_DIR)
        self.config_path = self.home / "config" / "router.json"
        self.data_dir = self.home / "data"
        self.lock = threading.RLock()
        self.listeners = []
        self.config = self._load()

    # ---------- load / save ----------
    def _load(self):
        if self.config_path.exists():
            try:
                raw = json.loads(self.config_path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    return self._normalize(raw)
                raise ValueError("配置文件根节点不是对象")
            except (OSError, ValueError) as exc:
                # 配置损坏时先保留原文件副本，避免直接覆盖导致服务商/密钥/设置丢失
                backup = None
                try:
                    stamp = time.strftime("%Y%m%d-%H%M%S")
                    backup = self.config_path.with_name("%s.corrupt-%s" % (self.config_path.name, stamp))
                    n = 2
                    while backup.exists():
                        # 同一秒内多次损坏时不覆盖更早的备份副本
                        backup = self.config_path.with_name("%s.corrupt-%s-%d" % (self.config_path.name, stamp, n))
                        n += 1
                    shutil.copyfile(self.config_path, backup)
                except Exception:
                    backup = None
                if backup is not None:
                    print("[store] 配置文件读取失败，已备份原文件到 %s 并使用默认配置: %s" % (backup, exc), flush=True)
                else:
                    print("[store] 配置文件读取失败，已使用默认配置: %s" % exc, flush=True)
        cfg = default_config()
        self._save_cfg(cfg)
        return cfg

    def _normalize(self, raw):
        cfg = default_config()
        settings = dict(DEFAULT_SETTINGS)
        if isinstance(raw.get("settings"), dict):
            for k, v in raw["settings"].items():
                if k in settings:
                    settings[k] = v
        settings["gateway_key"] = str(settings.get("gateway_key") or "")
        settings["category_strategies"] = _clean_category_strategies(settings.get("category_strategies"))
        cfg["settings"] = settings
        providers = raw.get("providers")
        if isinstance(providers, list):
            seen = set()
            out = []
            for p in providers:
                if not isinstance(p, dict) or not p.get("id") or p.get("id") in seen:
                    continue
                seen.add(p["id"])
                item = {
                    "id": str(p["id"]),
                    "name": _clean_text(p.get("name") or p["id"], 80),
                    "type": p.get("type") if p.get("type") in PROVIDER_TYPES else "openai",
                    "base_url": str(p.get("base_url") or "").rstrip("/"),
                    "api_key": str(p.get("api_key") or ""),
                    "proxy": p.get("proxy") if p.get("proxy") in PROXY_MODES else "inherit",
                    "proxy_url": str(p.get("proxy_url") or ""),
                    "headers": p.get("headers") if isinstance(p.get("headers"), dict) else {},
                    "enabled": bool(p.get("enabled", True)),
                    "no_key": bool(p.get("no_key", False)),
                    "note": str(p.get("note") or ""),
                }
                out.append(item)
            cfg["providers"] = out
        models = raw.get("models")
        if isinstance(models, list):
            seen = set()
            out = []
            for m in models:
                if not isinstance(m, dict):
                    continue
                mid = str(m.get("id") or "").strip()
                if not mid or mid in seen:
                    continue
                seen.add(mid)
                out.append({
                    "id": mid,
                    "provider_id": str(m.get("provider_id") or ""),
                    "remote_name": str(m.get("remote_name") or mid),
                    "display_name": str(m.get("display_name") or mid),
                    "rpm": int(m.get("rpm") or 0),
                    "tpm": int(m.get("tpm") or 0),
                    "rpd": int(m.get("rpd") or 0),
                    "token_quota": max(0, int(m.get("token_quota") or 0)),
                    "priority": float(m.get("priority") or 0),
                    "max_inflight": int(m.get("max_inflight") or 4),
                    "latency": float(m.get("latency") or 1.0),
                    "timeout": int(m.get("timeout") or 0),
                    "enabled": bool(m.get("enabled", True)),
                    "category": _norm_category(m.get("category")),
                    "tags": _parse_tags(m.get("tags")),
                    "note": str(m.get("note") or ""),
                    "tools": _infer_tools(m),
                })
            cfg["models"] = out
        raw_settings = raw.get("settings") if isinstance(raw.get("settings"), dict) else {}
        raw_mm = raw_settings.get("manual_models")
        mm = _clean_manual_models(raw_mm, cfg["models"],
                                  settings.get("manual_model") if raw_mm is None else "")
        settings["manual_models"] = mm
        settings["manual_model"] = mm.get("auto") or ""
        settings["ai_commander_models"] = _clean_commander_ids(settings.get("ai_commander_models"), cfg["models"], strict=False)
        settings["ai_goal"] = _clean_ai_goal(settings.get("ai_goal"), strict=False)
        try:
            tval = int(float(settings.get("ai_timeout_s") or 6))
        except (TypeError, ValueError):
            tval = 6
        settings["ai_timeout_s"] = tval if AI_TIMEOUT_MIN_S <= tval <= AI_TIMEOUT_MAX_S else 6
        cs = settings.get("category_strategies") if isinstance(settings.get("category_strategies"), dict) else {}
        for item in cs.values():
            if isinstance(item, dict) and "ai_commander_models" in item:
                item["ai_commander_models"] = _clean_commander_ids(item.get("ai_commander_models"), cfg["models"], strict=False)
        cfg["settings"] = settings
        return cfg

    def _save_cfg(self, cfg):
        _atomic_write(self.config_path, json.dumps(cfg, ensure_ascii=False, indent=2))

    def _save_locked(self):
        self._save_cfg(self.config)

    def add_listener(self, fn):
        with self.lock:
            self.listeners.append(fn)

    def _notify(self):
        for fn in list(self.listeners):
            try:
                fn()
            except Exception as exc:  # 监听者异常不影响配置保存
                print("[store] listener error: %s" % exc, flush=True)

    # ---------- snapshots ----------
    def get_settings(self):
        with self.lock:
            return copy.deepcopy(self.config["settings"])

    def providers_snapshot(self):
        with self.lock:
            return copy.deepcopy(self.config["providers"])

    def models_snapshot(self):
        with self.lock:
            return copy.deepcopy(self.config["models"])

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.config)

    def get_provider_raw(self, pid):
        with self.lock:
            for p in self.config["providers"]:
                if p["id"] == pid:
                    return copy.deepcopy(p)
        return None

    def get_model_raw(self, mid):
        with self.lock:
            for m in self.config["models"]:
                if m["id"] == mid:
                    return copy.deepcopy(m)
        return None

    # ---------- public (masked) ----------
    def public_provider(self, p):
        item = copy.deepcopy(p)
        key = item.pop("api_key", "")
        item["has_key"] = bool(key)
        item["api_key_masked"] = mask_secret(key)
        item["type_label"] = PROVIDER_TYPE_LABELS.get(item.get("type"), item.get("type"))
        return item

    def public_config(self):
        with self.lock:
            settings = copy.deepcopy(self.config["settings"])
            gk = settings.pop("gateway_key", "")
            settings["has_gateway_key"] = bool(gk)
            settings["gateway_key_masked"] = mask_secret(gk)
            return {
                "version": VERSION,
                "settings": settings,
                "providers": [self.public_provider(p) for p in self.config["providers"]],
                "models": copy.deepcopy(self.config["models"]),
                "paths": {
                    "config": str(self.config_path),
                    "usage": str(self.data_dir / "usage.json"),
                },
            }

    # ---------- settings ----------
    def update_settings(self, body):
        if not isinstance(body, dict):
            raise ValueError("请求体必须是 JSON 对象")
        with self.lock:
            settings = self.config["settings"]
            before_port = int(settings.get("port", 2701))
            new_settings = dict(settings)
            for key, spec in SETTINGS_NUM_SPECS.items():
                if key in body:
                    kind, lo, hi, label = spec
                    if kind == "int":
                        new_settings[key] = _as_int(body[key], settings.get(key), lo, hi, label)
                    else:
                        new_settings[key] = _as_float(body[key], settings.get(key), lo, hi, label)
            if "gateway_key" in body:
                val = body.get("gateway_key")
                if val == "__CLEAR__":
                    new_settings["gateway_key"] = ""
                elif val is None or (isinstance(val, str) and (not val.strip() or val.startswith(_MASK_PREFIX))):
                    pass  # 留空 / 掩码 = 保持不变
                else:
                    new_settings["gateway_key"] = str(val).strip()
            if "sched_mode" in body:
                mode = str(body.get("sched_mode") or "").strip().lower()
                if mode not in SETTINGS_SCHED_MODES:
                    raise ValueError("调度模式不合法，仅支持 score（综合评分）、priority（严格优先级）或 ai（AI 智能调度）")
                new_settings["sched_mode"] = mode
            if "ai_commander_models" in body:
                new_settings["ai_commander_models"] = _clean_commander_ids(
                    body.get("ai_commander_models"), self.config["models"], strict=True)
            if "ai_goal" in body:
                new_settings["ai_goal"] = _clean_ai_goal(body.get("ai_goal"), strict=True)
            if "manual_model" in body or "manual_models" in body:
                cur_mm = new_settings.get("manual_models") if isinstance(new_settings.get("manual_models"), dict) else {}
                merged_mm = {a: str(cur_mm.get(a) or "") for a in MANUAL_ALIASES}
                if not merged_mm["auto"] and new_settings.get("manual_model"):
                    merged_mm["auto"] = str(new_settings.get("manual_model") or "")

                def _set_pin(alias, raw_val):
                    mid = str(raw_val or "").strip()
                    if mid.lower() in ("", "auto", "__auto__", "none", "null"):
                        merged_mm[alias] = ""
                        return
                    target = next((m for m in self.config["models"] if m["id"] == mid), None)
                    if not target:
                        raise ValueError("要固定的模型不存在：%s" % mid)
                    if not target.get("enabled"):
                        raise ValueError("模型「%s」已停用，不能设为固定模型" % mid)
                    merged_mm[alias] = mid

                if "manual_models" in body:
                    raw_mm = body.get("manual_models")
                    if not isinstance(raw_mm, dict):
                        raise ValueError("manual_models 必须是对象，例如 {\"autom\": \"模型ID\"}；传空字符串表示取消固定")
                    for key, val in raw_mm.items():
                        alias = str(key).strip().lower()
                        if alias not in MANUAL_ALIASES:
                            raise ValueError("别名不存在：%s（仅支持 auto / autof / autom）" % key)
                        _set_pin(alias, val)
                if "manual_model" in body:
                    # 旧字段：等价于固定 auto 别名（manual_models["auto"]）
                    _set_pin("auto", body.get("manual_model"))
                new_settings["manual_models"] = merged_mm
                new_settings["manual_model"] = merged_mm.get("auto") or ""
            if "category_strategies" in body:
                raw_cs = body.get("category_strategies")
                if not isinstance(raw_cs, dict):
                    raise ValueError("category_strategies 必须是对象，例如 {\"2\": {\"sched_mode\": \"score\"}}")
                merged_cs = dict(new_settings.get("category_strategies") or {})
                for key, val in raw_cs.items():
                    cat_key = str(key).strip()
                    if cat_key not in tuple(str(c) for c in MODEL_CATEGORY_IDS):
                        raise ValueError("模型类别不存在：%s（仅支持 1 / 2 / 3）" % key)
                    if val is None or val == "" or val == "inherit" or (isinstance(val, dict) and val.get("inherit") is True):
                        merged_cs.pop(cat_key, None)
                        continue
                    if not isinstance(val, dict):
                        raise ValueError("类别 %s 的调度策略必须是对象" % cat_key)
                    item = {}
                    for k, v in val.items():
                        if k == "inherit":
                            continue
                        if k == "sched_mode":
                            mode = str(v or "").strip().lower()
                            if mode not in SETTINGS_SCHED_MODES:
                                raise ValueError("调度模式不合法，仅支持 score（综合评分）、priority（严格优先级）或 ai（AI 智能调度）")
                            item["sched_mode"] = mode
                        elif k == "ai_commander_models":
                            item[k] = _clean_commander_ids(v, self.config["models"], strict=True)
                        elif k == "ai_goal":
                            item[k] = _clean_ai_goal(v, strict=True)
                        elif k in STRATEGY_NUM_KEYS:
                            kind, lo, hi, label = SETTINGS_NUM_SPECS[k]
                            if kind == "int":
                                item[k] = _as_int(v, None, lo, hi, label)
                            else:
                                item[k] = _as_float(v, None, lo, hi, label)
                        else:
                            raise ValueError("不支持的类别调度策略字段：%s" % k)
                    if item:
                        merged_cs[cat_key] = item
                    else:
                        merged_cs.pop(cat_key, None)
                new_settings["category_strategies"] = merged_cs
            if "proxy_mode" in body:
                if body["proxy_mode"] not in SETTINGS_PROXY_MODES:
                    raise ValueError("全局代理模式不合法")
                new_settings["proxy_mode"] = body["proxy_mode"]
            if "proxy_url" in body:
                pu = str(body.get("proxy_url") or "").strip()
                if pu:
                    pu = pu if "://" in pu else "http://" + pu
                    pu = _validate_url(pu, "全局代理地址")
                new_settings["proxy_url"] = pu
            if new_settings["proxy_mode"] == "url" and not new_settings["proxy_url"]:
                raise ValueError("全局代理模式为「自定义地址」时，必须填写代理地址")
            if "host" in body:
                host = str(body.get("host") or "").strip() or "127.0.0.1"
                new_settings["host"] = host
            self.config["settings"] = new_settings
            self._save_locked()
            result = {
                "restart_required": int(new_settings["port"]) != before_port or new_settings["host"] != settings.get("host"),
                "port": new_settings["port"],
            }
        self._notify()
        return result

    # ---------- providers ----------
    def _provider_fields(self, body, existing=None):
        base = copy.deepcopy(existing) if existing else {
            "id": None, "name": "", "type": "openai", "base_url": "", "api_key": "",
            "proxy": "inherit", "proxy_url": "", "headers": {}, "enabled": True,
            "no_key": False, "note": "",
        }
        if "name" in body:
            base["name"] = _clean_text(body.get("name"), 80) or base.get("name") or "未命名服务商"
        if "type" in body:
            ptype = str(body.get("type") or "openai").strip().lower()
            if ptype not in PROVIDER_TYPES:
                raise ValueError("协议类型仅支持 openai / anthropic / gemini")
            base["type"] = ptype
        if "base_url" in body or not existing:
            base["base_url"] = _validate_url(body.get("base_url"), "Base URL")
        else:
            base["base_url"] = _validate_url(base.get("base_url"), "Base URL")
        if "api_key" in body:
            val = body.get("api_key")
            if val == "__CLEAR__":
                base["api_key"] = ""
            elif val is not None and not (isinstance(val, str) and (not val.strip() or val.startswith(_MASK_PREFIX))):
                base["api_key"] = str(val).strip()
        if "proxy" in body:
            if body["proxy"] not in PROXY_MODES:
                raise ValueError("出口代理选项不合法")
            base["proxy"] = body["proxy"]
        if "proxy_url" in body:
            pu = str(body.get("proxy_url") or "").strip()
            if pu:
                pu = pu if "://" in pu else "http://" + pu
                pu = _validate_url(pu, "出口代理地址")
            base["proxy_url"] = pu
        if base.get("proxy") == "url" and not base.get("proxy_url"):
            raise ValueError("出口代理选择「自定义地址」时必须填写代理地址")
        if "headers" in body:
            base["headers"] = _parse_headers(body.get("headers"))
        if "enabled" in body:
            base["enabled"] = _as_bool(body.get("enabled"), True)
        if "no_key" in body:
            base["no_key"] = _as_bool(body.get("no_key"), False)
        if "note" in body:
            base["note"] = _clean_text(body.get("note"), 300)
        if not base.get("name"):
            raise ValueError("服务商名称不能为空")
        return base

    def create_provider(self, body):
        if not isinstance(body, dict):
            raise ValueError("请求体必须是 JSON 对象")
        with self.lock:
            p = self._provider_fields(body, None)
            p["id"] = "p_" + uuid.uuid4().hex[:6]
            self.config["providers"].append(p)
            self._save_locked()
            public = self.public_provider(p)
        self._notify()
        return public

    def update_provider(self, pid, body):
        if not isinstance(body, dict):
            raise ValueError("请求体必须是 JSON 对象")
        with self.lock:
            idx = next((i for i, p in enumerate(self.config["providers"]) if p["id"] == pid), None)
            if idx is None:
                raise KeyError("服务商不存在：%s" % pid)
            existing = self.config["providers"][idx]
            updated = self._provider_fields(body, existing)
            updated["id"] = pid
            self.config["providers"][idx] = updated
            self._save_locked()
            public = self.public_provider(updated)
        self._notify()
        return public

    def delete_provider(self, pid):
        with self.lock:
            idx = next((i for i, p in enumerate(self.config["providers"]) if p["id"] == pid), None)
            if idx is None:
                raise KeyError("服务商不存在：%s" % pid)
            self.config["providers"].pop(idx)
            removed = [m["id"] for m in self.config["models"] if m.get("provider_id") == pid]
            self.config["models"] = [m for m in self.config["models"] if m.get("provider_id") != pid]
            if removed:
                _clear_manual_ref(self.config["settings"], removed)
            self._save_locked()
        self._notify()
        return {"deleted_provider": pid, "deleted_models": removed}

    # ---------- models ----------
    def _model_fields(self, body, existing=None):
        base = copy.deepcopy(existing) if existing else {
            "id": "", "provider_id": "", "remote_name": "", "display_name": "",
            "rpm": 0, "tpm": 0, "rpd": 0, "token_quota": 0,
            "priority": 50.0, "max_inflight": 4,
            "latency": 1.0, "timeout": 0, "enabled": True, "category": DEFAULT_MODEL_CATEGORY,
            "tags": [], "note": "", "tools": True,
        }
        base.setdefault("tags", [])
        base["category"] = _norm_category(base.get("category"))
        base["tools"] = _infer_tools(base)
        if "provider_id" in body or not existing:
            pid = str(body.get("provider_id") or "").strip()
            if not any(p["id"] == pid for p in self.config["providers"]):
                raise ValueError("所属服务商不存在，请先创建服务商")
            base["provider_id"] = pid
        elif not any(p["id"] == base.get("provider_id") for p in self.config["providers"]):
            raise ValueError("所属服务商不存在，请先创建服务商")
        if "remote_name" in body:
            base["remote_name"] = _clean_text(body.get("remote_name"), 200)
        if not existing:
            if not base.get("remote_name"):
                raise ValueError("上游模型名（remote_name）不能为空")
            raw_id = str(body.get("id") or "").strip()
            if not raw_id:
                raw_id = _slugify(base["remote_name"]) or ("model-" + uuid.uuid4().hex[:4])
            if raw_id.lower() in RESERVED_MODEL_IDS:
                raise ValueError("模型 ID 不能使用保留名 %s" % raw_id.lower())
            if not MODEL_ID_RE.match(raw_id):
                raise ValueError("模型 ID 只能包含字母、数字、点、下划线、冒号、短横线，且以字母或数字开头（最长 64 字符）")
            base["id"] = raw_id
        elif "id" in body and str(body.get("id") or "").strip() != existing.get("id"):
            raise ValueError("模型 ID 创建后不可修改")
        if "display_name" in body:
            base["display_name"] = _clean_text(body.get("display_name"), 80)
        if not base.get("display_name"):
            base["display_name"] = base.get("remote_name") or base.get("id")
        if "rpm" in body or not existing:
            base["rpm"] = _as_int(body.get("rpm"), base.get("rpm", 0), 0, 1000000, "RPM")
        if "tpm" in body or not existing:
            base["tpm"] = _as_int(body.get("tpm"), base.get("tpm", 0), 0, 100000000, "TPM")
        if "rpd" in body or not existing:
            base["rpd"] = _as_int(body.get("rpd"), base.get("rpd", 0), 0, 100000000, "RPD")
        if "token_quota" in body or not existing:
            base["token_quota"] = _as_int(body.get("token_quota"), base.get("token_quota", 0),
                                          0, 100000000000, "总 Token 额度")
        base["token_quota"] = max(0, int(base.get("token_quota") or 0))
        if "priority" in body or not existing:
            base["priority"] = _as_float(body.get("priority"), base.get("priority", 50), 0, 100000, "优先级")
        if "max_inflight" in body or not existing:
            base["max_inflight"] = _as_int(body.get("max_inflight"), base.get("max_inflight", 4), 1, 500, "并发上限")
        if "latency" in body or not existing:
            base["latency"] = _as_float(body.get("latency"), base.get("latency", 1.0), 0, 600, "初始延迟")
        if "timeout" in body or not existing:
            base["timeout"] = _as_int(body.get("timeout"), base.get("timeout", 0), 0, 900, "单独超时")
        if "enabled" in body:
            base["enabled"] = _as_bool(body.get("enabled"), True)
        if "category" in body or not existing:
            raw_cat = body.get("category", base.get("category", DEFAULT_MODEL_CATEGORY))
            try:
                cat = int(raw_cat)
            except (TypeError, ValueError):
                cat = -1
            if cat not in MODEL_CATEGORY_IDS:
                raise ValueError("模型类别不合法，仅支持 1（免费谷歌等好用模型）/ 2（付费模型）/ 3（硅基流动免费小模型）")
            base["category"] = cat
        if "tags" in body:
            base["tags"] = _parse_tags(body.get("tags"))
        if "note" in body:
            base["note"] = _clean_text(body.get("note"), 300)
        if "tools" in body:
            base["tools"] = _as_bool(body.get("tools"), base.get("tools", True))
        return base

    def create_model(self, body):
        if not isinstance(body, dict):
            raise ValueError("请求体必须是 JSON 对象")
        with self.lock:
            m = self._model_fields(body, None)
            if any(x["id"].lower() == m["id"].lower() for x in self.config["models"]):
                raise ValueError("模型 ID 已存在：%s" % m["id"])
            self.config["models"].append(m)
            self._save_locked()
            out = copy.deepcopy(m)
        self._notify()
        return out

    def update_model(self, mid, body):
        if not isinstance(body, dict):
            raise ValueError("请求体必须是 JSON 对象")
        with self.lock:
            idx = next((i for i, m in enumerate(self.config["models"]) if m["id"] == mid), None)
            if idx is None:
                raise KeyError("模型不存在：%s" % mid)
            updated = self._model_fields(body, self.config["models"][idx])
            updated["id"] = mid
            self.config["models"][idx] = updated
            if not updated.get("enabled"):
                _clear_manual_ref(self.config["settings"], mid)
            self._save_locked()
            out = copy.deepcopy(updated)
        self._notify()
        return out

    def delete_model(self, mid):
        with self.lock:
            idx = next((i for i, m in enumerate(self.config["models"]) if m["id"] == mid), None)
            if idx is None:
                raise KeyError("模型不存在：%s" % mid)
            self.config["models"].pop(idx)
            _clear_manual_ref(self.config["settings"], mid)
            self._save_locked()
        self._notify()
        return {"deleted_model": mid}

    def reorder_models(self, ids):
        if not isinstance(ids, list) or not all(isinstance(x, str) for x in ids):
            raise ValueError("ids 必须是模型 ID 列表")
        with self.lock:
            existing = {m["id"]: m for m in self.config["models"]}
            ordered = []
            seen = set()
            for mid in ids:
                if mid in existing and mid not in seen:
                    seen.add(mid)
                    ordered.append(existing[mid])
            rest = [m for mid, m in existing.items() if mid not in seen]
            combined = ordered + rest
            # 重新赋分：排在前面的优先级高，步长 10，便于阅读
            n = len(combined)
            for i, m in enumerate(combined):
                m["priority"] = float(max(1, (n - i) * 10))
            self.config["models"] = combined
            self._save_locked()
            out = copy.deepcopy(self.config["models"])
        self._notify()
        return out
