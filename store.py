"""store.py — 配置 / 用量 / 日志的持久化（只用标准库）

所有写入走「临时文件 + 原子替换」，避免进程被杀时写坏 JSON。
"""
from __future__ import annotations

import json
import os
import threading
import time

BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def _atomic_write(path: str, text: str) -> None:
    tmp = f"{path}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(tmp, path)


def default_config() -> dict:
    return {
        "version": 1,
        "settings": {
            "host": "127.0.0.1",
            "port": 8010,
            "gateway_key": "",
            "max_queue_wait": 15.0,
            "call_timeout": 60,
            "cooldown": 60,
            "rate_cooldown_max": 90,
            "overload_cooldown": 45,
            "net_cooldown": 30,
            "day_offset_hours": -8.0,
            "sched_mode": "score",
            "w_rpm": 2.0,
            "w_tpm": 2.0,
            "w_inflight": 20.0,
            "w_latency": 1.0,
            "w_recent": 5.0,
            "rpm_margin_pct": 5,
        },
        "providers": [],
        "models": [],
    }


DEFAULT_MODEL = {
    "id": "",
    "provider_id": "",
    "remote_name": "",
    "display_name": "",
    "category": 1,
    "rpm": 0,
    "tpm": 0,
    "rpd": 0,
    "priority": 10,
    "max_inflight": 2,
    "tags": [],
    "enabled": True,
    "note": "",
}


DEFAULT_SETTINGS_EXTRA = {
    # 三个自动调度别名各自独立的策略覆盖（空 dict = 跟随全局）
    "cat_overrides": {"1": {}, "2": {}, "3": {}},
    # 每个类别的固定模型（"" = 不固定，按策略自动选）
    "fixed_model": {"1": "", "2": "", "3": ""},
}


class Store:
    def __init__(self, base_dir: str | None = None):
        self.base = base_dir or BASE_DIR
        self.config_path = os.path.join(self.base, "config", "router.json")
        self.data_dir = os.path.join(self.base, "data")
        self.usage_path = os.path.join(self.data_dir, "usage.json")
        self.logs_path = os.path.join(self.data_dir, "logs.jsonl")
        os.makedirs(os.path.dirname(self.config_path), exist_ok=True)
        os.makedirs(self.data_dir, exist_ok=True)
        self._lock = threading.RLock()

    # ---------- config ----------
    def load_config(self) -> dict:
        with self._lock:
            if not os.path.exists(self.config_path):
                cfg = default_config()
                self.save_config(cfg)
                return cfg
            try:
                with open(self.config_path, "r", encoding="utf-8") as f:
                    cfg = json.load(f)
            except Exception:
                # 配置损坏时保留一份备份，再用默认配置启动
                bak = f"{self.config_path}.broken.{int(time.time())}"
                try:
                    os.replace(self.config_path, bak)
                except OSError:
                    pass
                cfg = default_config()
                self.save_config(cfg)
            return self._normalize_config(cfg)

    @staticmethod
    def _normalize_config(cfg: dict) -> dict:
        base = default_config()
        base.update(cfg or {})
        s = dict(base["settings"])
        s.update((cfg or {}).get("settings") or {})
        for k, dv in DEFAULT_SETTINGS_EXTRA.items():
            v = s.get(k)
            if not isinstance(v, dict):
                v = {}
            merged = dict(dv)
            merged.update({kk: vv for kk, vv in v.items() if kk in dv})
            s[k] = merged
        base["settings"] = s
        base["providers"] = [p for p in (base.get("providers") or []) if isinstance(p, dict)]
        models = []
        for m in base.get("models") or []:
            if not isinstance(m, dict):
                continue
            mm = dict(DEFAULT_MODEL)
            mm.update(m)
            mm.setdefault("tags", [])
            try:
                mm["category"] = int(mm.get("category") or 1)
            except (TypeError, ValueError):
                mm["category"] = 1
            if mm["category"] not in (1, 2, 3):
                mm["category"] = 1
            models.append(mm)
        base["models"] = models
        return base

    def save_config(self, cfg: dict) -> None:
        with self._lock:
            _atomic_write(self.config_path, json.dumps(cfg, ensure_ascii=False, indent=2))

    # ---------- usage ----------
    def load_usage(self) -> dict:
        with self._lock:
            if not os.path.exists(self.usage_path):
                return {}
            try:
                with open(self.usage_path, "r", encoding="utf-8") as f:
                    return json.load(f) or {}
            except Exception:
                return {}

    def save_usage(self, usage: dict) -> None:
        with self._lock:
            _atomic_write(self.usage_path, json.dumps(usage, ensure_ascii=False))

    # ---------- logs ----------
    def append_log(self, entry: dict, keep: int = 500) -> None:
        with self._lock:
            with open(self.logs_path, "a", encoding="utf-8") as f:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")
            # 简单裁剪：文件过大时只保留最后 keep 行
            try:
                if os.path.getsize(self.logs_path) > 2 * 1024 * 1024:
                    with open(self.logs_path, "r", encoding="utf-8") as f:
                        lines = f.readlines()[-keep:]
                    _atomic_write(self.logs_path, "".join(lines))
            except OSError:
                pass

    def read_logs(self, limit: int = 100) -> list[dict]:
        with self._lock:
            if not os.path.exists(self.logs_path):
                return []
            try:
                with open(self.logs_path, "r", encoding="utf-8") as f:
                    lines = f.readlines()[-limit:]
            except OSError:
                return []
        out = []
        for line in lines:
            try:
                out.append(json.loads(line))
            except Exception:
                continue
        return out

    def clear_logs(self) -> None:
        with self._lock:
            _atomic_write(self.logs_path, "")
