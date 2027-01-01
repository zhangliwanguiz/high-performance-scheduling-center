# Route Deck Core · 代理调度中心（核心版）

> 从「代理调度中心（Route Deck）」中抽取出的**核心版**：只保留「接入多家模型 API → 对外统一暴露 → 限额调度」这一件事，**界面与原版同款**（侧栏 SPA：概览 / 模型路由 / 调度策略 / 服务商 / 在线试聊 / 请求日志 / 全局设置 / 接入说明），去掉了 AI 工具箱与免费额度页。
> 零第三方依赖（只用 Python 标准库），整个目录拷走即可运行。

## 它做什么

```
外部应用 ──► 统一 OpenAI 兼容接口（/v1/chat/completions）
                    │
                    ▼
             调度引擎 engine.py
   五道闸：冷却 / RPD / RPM / TPM / 并发
   打分：优先级 − w·占用率 − 延迟 − 最近使用（按类别独立可覆盖）
   失败自动切换 → 下一个模型；全部不行返回 429
                    │
      ┌─────────────┼──────────────┐
      ▼             ▼              ▼
  OpenAI 兼容    Anthropic 原生   Gemini 原生
      └─────────────┴──────────────┘
        任何一家挂了，自动换下一家

管理台（本机）：http://127.0.0.1:2701/
  - 概览：智能体检、四个 KPI、实时模型卡片、最近请求（2.5s 自动刷新）
  - 模型路由：增删改、启停、上下移重排优先级、rpm/tpm/rpd、类别、单模型测试
  - 调度策略：auto/autof/autom 三个别名各自独立的模式/权重/余量/排队 + 固定模型 + 实时预览
  - 服务商：8 个预设、三种协议、密钥掩码显示、连通性测试
  - 在线试聊：选模型（含别名）、系统提示、温度、流式输出、token 统计
  - 请求日志：请求链（尝试了哪些模型、各自状态码）、成功/失败筛选、自动刷新
  - 全局设置：接入地址复制、网关密钥、限流与冷却参数、重置用量 / 清空日志
  - 接入说明：curl / Python / SDK 示例与状态码表
```

## 快速开始

环境要求：Python 3.10+（自动探测，含 WorkBuddy 自带 Python），无任何 pip 依赖。默认端口 **2701**。

三个脚本，双击即用（与原版代理调度中心同款）：

| 脚本 | 作用 |
|---|---|
| `启动代理调度中心.bat` | 本机启动，自动探测 Python、自动打开管理台；关闭窗口或运行关闭脚本即停 |
| `启动代理调度中心-局域网.bat` | 局域网模式（监听 0.0.0.0）：局域网设备只能调 `/v1` 接口，管理台仍仅限本机 |
| `关闭代理调度中心.bat` | 安全关闭：先按 PID 文件、再按端口查找，只结束确认是本服务的进程；优先走优雅退出 |

- **命令行**：`python server.py --open`（监听 127.0.0.1:2701 并打开管理台），`--lan` 局域网模式，`--port` 临时换端口。

启动时若端口被占用，会**直接指出占用者**（进程名 + PID）并给出处理建议；重复启动会提示先运行关闭脚本。服务支持优雅退出：关闭脚本创建停止标记，服务端 0.4 秒内自动退出并清理 PID 文件。

首次启动会读取 `config/router.json`（已带 3 个真实服务商 + 51 个模型、44 个启用）。**该文件含真实 API Key，已加入 `.gitignore`**；要公开分享仓库请改用 `config/router.example.json`（占位符版本）。

> 注意：Google Gemini 官方接口在本机可能需要代理；如 `auto` 频繁先切 Gemini 失败再换别家，可在管理台把 Gemini 系模型停用（调度失败自动切换正是为此设计的，不影响可用性）。

### 对外接口

```bash
# 模型列表
curl http://127.0.0.1:2701/v1/models

# 自动调度（model=auto / autof / autom，或省略 model）
curl http://127.0.0.1:2701/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <gateway_key, 未设置则不需要>" \
  -d '{"model":"auto","messages":[{"role":"user","content":"你好"}]}'

# 指定某个模型；strict_model=true 时失败不切换
curl ... -d '{"model":"deepseek-chat","strict_model":true,"messages":[...]}'

# 流式
curl ... -d '{"model":"auto","stream":true,"messages":[...]}'
```

## 配置 `config/router.json`

```jsonc
{
  "settings": {
    "gateway_key": "",         // 非空时 /v1/* 需 Authorization: Bearer <key> 或 X-API-Key
    "sched_mode": "score",     // 全局默认：score=综合评分；priority=严格优先级
    "w_rpm": 2, "w_tpm": 2, "w_inflight": 20, "w_latency": 1, "w_recent": 5,
    "rpm_margin_pct": 5,       // RPM 安全余量：上限 15 → 有效 14
    "max_queue_wait": 15, "call_timeout": 60,
    "rate_cooldown_max": 90, "overload_cooldown": 45, "net_cooldown": 30, "cooldown": 60,
    "day_offset_hours": -8,    // 配额日偏移（-8 → 北京时间 16:00 换日）
    "cat_overrides": { "1": {}, "2": {}, "3": {} },  // 三个类别各自的策略覆盖（空=跟随全局）
    "fixed_model": { "1": "", "2": "", "3": "" }      // 每个类别的固定模型（空=按策略自动选）
  },
  "providers": [
    { "id": "p_deepseek", "name": "DeepSeek", "type": "openai",
      "base_url": "https://api.deepseek.com/v1", "api_key": "sk-...", "enabled": true }
  ],
  "models": [
    { "id": "deepseek-chat", "provider_id": "p_deepseek", "remote_name": "deepseek-chat",
      "category": 2,
      "rpm": 60, "tpm": 100000, "rpd": 1000, "priority": 20, "max_inflight": 4, "enabled": true }
  ]
}
```

- `type` 三选一：`openai`（OpenAI 兼容：OpenAI / DeepSeek / 通义 / 智谱 / Kimi / 硅基流动 / OpenRouter / Ollama…）、`anthropic`（`/v1/messages`）、`gemini`（`generateContent`）
- `id` 是对外暴露的名字；`remote_name` 是上游真实模型名，两者可以不同
- `category`：1=免费/日常（`auto`）、2=付费主力（`autof`）、3=备用小模型（`autom`），决定自动调度的范围
- `rpm / tpm / rpd` 填 `0` 表示该项不限制
- 全部改动在管理台保存后即时生效（端口 / 监听地址需重启）

## 调度规则（engine.py）

**准入：五道闸**（任意一道不过 → 此刻不能接单）

1. 冷却中（429 / 5xx / 401 / 网络错误后进入冷却）
2. 今日 RPD 用完（按 `day_offset_hours` 换日）
3. 最近 60 秒内请求数达到 RPM 有效上限（预留 `rpm_margin_pct%` 安全余量）
4. 最近 60 秒内 token 预估 + 预计输出超过 TPM
5. 在途请求数达到 `max_inflight`

**选择：综合评分（按类别独立生效）**

```
score = priority
      − w_rpm      × (rpm 已用 / 上限)
      − w_tpm      × (tpm 已用 / 上限)
      − w_inflight × (在途 / 上限)
      − w_latency  × 延迟 EWMA(秒)
      − w_recent   × (50ms 内刚被用过)
```

`priority` 模式则忽略负载，只挑优先级最高的可接单模型。「调度策略」页可为每个类别单独覆盖模式 / 五项权重 / RPM 余量 / 排队时长，并可把某个别名**固定**到单一模型（固定后失败不切换）。

**失败切换**：请求失败时（429/5xx/401/网络）当前模型进入冷却，自动在**同类别**剩余模型里重新选；全部失败或排队超过 `max_queue_wait` 返回 429 JSON。`strict_model: true`（或 `model: "strict:xxx"`）时只调用指定模型，失败不切换。客户端错误（400 等）**不切换**，直接返回上游错误。

**用量回填**：成功后用上游返回的 `usage.total_tokens` 回填 TPM 占位；失败把占位回滚，避免误伤额度。

## 目录结构

```
route-deck-core/
├── server.py           # HTTP 入口：/v1/* 对外接口 + /api/* 管理接口 + 静态管理台
├── engine.py           # 协议适配 + 调度引擎（五道闸 / 类别评分 / 切换 / 冷却 / 用量）
├── store.py            # 配置、用量、日志的原子持久化
├── config/router.json  # 配置（含真实密钥，已 gitignore；example 为脱敏模板）
├── web/                # 同款侧栏 SPA：index.html + style.css + playground.css + app.js + favicon.svg
├── tests/test_core.py  # 自测：起 mock 上游，55 项断言，不联网
├── 启动.bat            # Windows 一键启动（自动检测 Python）
└── data/               # 运行时生成：usage.json、logs.jsonl、server.log
```

## 测试

```bash
python tests/test_core.py
```

起一个 mock 上游（模拟 OpenAI 协议：`busy-model` 必返 429、`bad-req` 返 400、`ok-model` 正常、支持 GET /models），验证 55 项断言：自动切换、冷却、strict 不切换、400 不切换、RPD 拦截、SSE 帧、配置落盘、协议转换、网关密钥（Bearer / X-API-Key / 清除）、密钥掩码与写回不丢 key、类别与 auto/autof/autom 别名、策略预览与固定模型、类别覆盖、概览/体检/日志字段、settings 部分更新、供应商测试与删除。

## 与完整版 Route Deck 的差异（刻意删减）

| 完整版有 | 核心版 |
|---|---|
| AI 工具箱（29 个）、智能文档、编程出题、资产组合、免费额度页 | 全部不要 |
| 指挥官模型（AI 选模）、出口代理自动探测与缓存 | 删掉（所有上游请求绕过系统代理直连） |
| 管理台登录 / 局域网白名单 / Host 校验 | 仅校验来源为本机（127.0.0.1） |
| 上游流式透传 | **统一非流式调上游，由网关合成 SSE**——保证三家协议对客户端行为一致，也便于统一拿 usage |
| Token 生命周期额度 / 清 Token | 暂未实现（RPD 每日额度已够用） |

核心的「多协议接入 + 限额调度 + 类别化策略 + 失败切换 + 统一对外」全部保留，代码量从 ~5.6 万行降到 ~2500 行（Python ~1200 + 前端 ~1300），更适合拿来读、讲、改。

## 可以继续做的（面试加分项）

- 上游流式透传（OpenAI / Anthropic SSE 原样转发）与统一 usage 解析
- Token 生命周期额度与「清 Token」
- 供应商出口代理 / 自动探测
- 管理台密码或公司 SSO
- 每模型 / 每类别的日、周成本报表
