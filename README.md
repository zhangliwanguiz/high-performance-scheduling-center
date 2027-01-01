# Route Deck Core

**多模型 AI 网关与智能调度中心** —— 以 OpenAI 兼容协议对外暴露统一入口，屏蔽上游服务商的协议、密钥与配额差异，通过实时配额治理与故障自动切换提升 AI 应用的可用性与成本可控性。

## 为什么需要它

在实际 AI 应用中，单一模型供应商往往同时面临三类问题：免费额度有限且按日/分钟重置、高峰期触发 429 限流或超时、不同平台的接口协议与鉴权方式不统一。逐个在业务代码里维护重试、降级、密钥轮换，会导致调度逻辑与业务耦合，且无法跨应用共享配额视图。

Route Deck Core 将这层能力收敛为独立网关：业务侧只需把 Base URL 指向本服务、使用一个逻辑模型名（如 `auto`）发请求，其余的服务商适配、限额计算、候选排序与故障切换全部由网关完成。

## 核心能力

| 能力 | 说明 |
| --- | --- |
| 多协议适配 | 支持 `openai`（OpenAI 兼容）、`anthropic`（Messages API）、`gemini`（Generate Content）三类上游协议，统一转换为 OpenAI 兼容响应；支持 SSE 流式透传与 token 用量提取 |
| 五道闸配额治理 | 冷却期（429 / 过载 / 网络失败分级冷却）、RPD 日调用上限、RPM 分钟频率、TPM 分钟 token 上限、模型并发上限，超闸模型自动跳过 |
| 动态评分调度 | 按 `priority`、`w_rpm`、`w_tpm`、`w_inflight`、`w_latency`、`w_recent` 加权计算实时占用与延迟 EWMA，优先选择综合成本最低的可用模型；可切换为严格优先级模式或 AI 指挥模型选路 |
| 分类调度与兜底 | 模型按业务类别分组，通过 `auto` / `autof` / `autom` 三个逻辑别名路由；类别内可独立覆盖调度策略，跨类别兜底落向低成本免费模型 |
| 故障自动切换 | 按候选评分依次尝试，依据错误类型（鉴权失败、限流、过载、网络异常、响应格式异常）执行不同冷却与切换策略；支持请求排队与最长等待时间控制 |
| 可观测性 | 记录每次上游尝试的状态码、耗时、token、服务商、切换原因与失败备注；提供概览、实时统计、智能体检与存储占用视图 |
| 局域网安全开放 | 可仅向局域网暴露 `/v1/*` AI 接口，管理界面与配置接口仅本机回环可达；配合 Host 白名单、同源校验与网关密钥防止越权调用 |
| 零第三方依赖 | 服务端仅依赖 Python 标准库（`http.server` / `urllib` / `json` / `threading` / `gzip`），配置原子落盘，单进程即可运行 |

## 系统架构

```mermaid
flowchart LR
    Client[业务应用 / OpenAI SDK] -->|POST /v1/chat/completions| Server[HTTP 服务层<br/>server.py]
    Server -->|鉴权 / Host / 同源校验| Engine[调度引擎<br/>engine.py]
    Engine -->|读取配置与原子持久化| Store[配置存储<br/>store.py]
    Engine -->|五道闸 + 评分排序| Candidates[候选模型队列]
    Candidates --> Adapter[协议适配层]
    Adapter -->|OpenAI 兼容| P1[服务商 A]
    Adapter -->|Anthropic 原生| P2[服务商 B]
    Adapter -->|Gemini 原生| P3[服务商 C]
    Engine -->|尝试记录 / 用量 / 冷却| Logs[(logs.jsonl / usage.json)]
    Server -->|管理界面| Web[Web 控制台<br/>web/]
```

模块职责：

- `server.py`：HTTP 入口、访问控制、路由分发、静态资源与 SSE 响应发送、配置/备份/存储维护接口
- `engine.py`：协议适配、上游调用、五道闸校验、评分与调度、失败分类与冷却、日志与统计聚合
- `store.py`：配置模型与字段校验、原子写盘（临时文件 + 替换）、密钥掩码、按类别策略合并
- `free_quota.py`：公开免费额度的聚合与本地缓存，供「免费额度」视图使用
- `web/`：原生 HTML/CSS/JavaScript 单页管理台，无前端构建步骤

## 调度机制

每次请求进入后，引擎按以下顺序决策：

1. **候选过滤**：剔除禁用、未配置密钥、处于冷却、达到 RPD / RPM / TPM / 并发上限的模型。
2. **实时评分**：对每个可用模型计算 `priority − (w_rpm × RPM占用率 + w_tpm × TPM占用率 + w_inflight × 并发占用率 + w_latency × 延迟 EWMA + w_recent × 最近使用惩罚)`，得分高者优先。
3. **依次尝试**：按排序向目标上游发起请求；记录完整尝试链路（每个候选的状态码、耗时、token 与失败原因）。
4. **失败反馈**：依据错误类型更新冷却时间与配额计数，并切换下一个候选；全部候选失败时返回结构化错误及完整尝试摘要。
5. **成功回写**：更新 RPD / RPM / TPM / 并发计数、延迟 EWMA 与统计日志。

## 快速开始

环境要求：**Python 3.9+**，无需安装第三方包。

```bash
# 1. 复制配置模板并填入服务商密钥
copy config\router.example.json config\router.json

# 2. 启动服务（默认 127.0.0.1:2701）
python server.py

# 可选：启动后自动打开管理界面 / 局域网开放 AI 接口
python server.py --open
python server.py --lan
```

Windows 也可以直接双击 `启动代理调度中心.bat`；`启动代理调度中心-局域网.bat` 用于局域网开放模式；`关闭代理调度中心.bat` 用于优雅停止。

启动后访问 `http://127.0.0.1:2701/`，在「服务商」页填写各平台 API Key，在「模型路由」页启用所需模型即可使用。

## 对外 API

所有 OpenAI 兼容客户端只需替换 Base URL 与密钥（未设置网关密钥时 `api_key` 可任意填写）：

```bash
curl http://127.0.0.1:2701/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <gateway_key>" \
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "你好"}],
    "stream": false
  }'
```

| 路径 | 方法 | 说明 |
| --- | --- | --- |
| `/v1/chat/completions`（兼容 `/chat/completions`、`/v1/completions`） | POST | 统一对话补全入口，支持流式与非流式 |
| `/v1/models`（兼容 `/models`） | GET | 返回当前对外暴露的逻辑模型与可用模型列表 |
| `/health` | GET | 健康检查（仅本机） |

`model` 字段支持三种逻辑别名：`auto`（类别 1，默认免费好用模型）、`autof`（类别 2，付费模型）、`autom`（类别 3，低成本小模型）；传入具体模型 ID 则走固定模型路由，不做自动切换。

管理面接口位于 `/api/*`（仅本机回环可访问），涵盖概览 `/api/overview`、调度策略 `/api/strategy`、配置 `/api/config`、服务商与模型 CRUD、请求日志、用量统计、智能体检 `/api/health-check`、存储与备份等。

## 配置说明

`config/router.json` 由 `settings`、`providers`、`models` 三部分组成，含密钥，已加入 `.gitignore`；公开仓库仅提供脱敏模板 `config/router.example.json`。

**settings 常用字段**

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `host` / `port` | `127.0.0.1` / `2701` | 监听地址与端口 |
| `gateway_key` | 空 | 网关访问密钥，支持 `Authorization: Bearer` 与 `X-API-Key` |
| `sched_mode` | `score` | `score` 动态评分 / `strict` 严格优先级 / `ai` 指挥模型选路 |
| `w_rpm` / `w_tpm` / `w_inflight` | `8 / 4 / 2` | 三类资源占用惩罚权重 |
| `w_latency` / `w_recent` | `5 / 1` | 延迟 EWMA 与最近使用惩罚权重 |
| `call_timeout` / `max_call_timeout` | `18` / `120` | 普通请求与长文本请求超时（秒） |
| `cooldown` / `rate_cooldown_max` / `overload_cooldown` / `net_cooldown` | `300 / 90 / 45 / 30` | 分级冷却时长（秒） |
| `max_queue_wait` | `15.0` | 全忙时最长排队等待（秒） |
| `manual_models` | 全空 | 按别名固定模型，固定后不评分、不切换 |
| `category_strategies` | `{}` | 按类别覆盖调度参数，未设置项继承全局配置 |

**providers / models**：服务商定义 `type`（`openai` / `anthropic` / `gemini`）、`base_url`、`api_key`、`proxy`、`enabled`；模型定义 `provider_id`、`remote_name`、`category`、`priority`、`rpm`、`tpm`、`rpd`、`max_inflight`、`latency`、`timeout`、`enabled`。

## 安全模型

- **管理面与 AI 面隔离**：无论监听 `127.0.0.1` 还是 `0.0.0.0`，管理界面与 `/api/*` 仅允许本机回环访问；局域网模式只放行 `/v1/*` 精确匹配的 AI 路径，其余路径统一返回 404，不泄露路径存在性。
- **Host 与同源校验**：本机管理请求校验 Host 白名单，写操作校验同源来源，缓解 DNS Rebinding 与跨站请求伪造。
- **密钥保护**：`gateway_key` 使用常量时间比较；管理接口读取配置时对密钥做掩码，支持「留空保持、传 `__CLEAR__` 清除」；真实配置文件不入库。
- **认证限流**：连续认证失败触发 IP 限流，并在全局设置中展示最近拦截记录。

## 测试与验证

```bash
# 服务启动后运行冒烟测试（23 项：健康检查、静态资源、管理 API、对外模型列表与路由边界）
python tests/smoke_test.py
```

测试覆盖静态资源完整性、管理接口可用性、模型配置加载、外部协议入口及访问控制边界；上游调用可通过替换 `config/router.json` 中的服务商地址进行 mock 验证，不依赖真实网络。

## 优势与权衡

**设计优势**

1. **部署成本极低**：标准库实现、单进程、无构建链，适合个人开发环境、小团队共享网关与边缘节点。
2. **调度逻辑与业务解耦**：配额、冷却、切换策略集中配置，业务方通过逻辑别名调用，无需感知上游变化。
3. **状态可解释**：每次请求的上游尝试链路、状态码、耗时与切换原因都有记录，便于排查“为什么选了这个模型”。
4. **安全性有明确边界**：管理面与开放面严格分离，局域网模式不会暴露配置与密钥管理功能。

**已知局限与适用边界**

1. **单机内存态**：冷却、RPM/TPM 滑动窗口与并发计数保存在进程内存中，重启后重置，多实例部署时无法共享配额状态；如需水平扩展，应将配额与计数迁移至 Redis 等共享存储。
2. **并发承载有限**：基于 `ThreadingHTTPServer` 的阻塞式 I/O 模型适合中小流量（数十级并发），更高吞吐需迁移至 ASGI 框架或前置反向代理与连接池。
3. **密钥静态存放**：配置以明文 JSON 落盘，依赖操作系统文件权限保护；生产环境建议对接环境变量注入或密钥管理服务（KMS/Vault），并增加审计与轮换机制。
4. **免费额度依赖外部数据源**：`free_quota.py` 聚合公开页面的额度信息，页面结构变化或网络不可达时仅影响该视图，不影响主调度链路。
5. **调度目标偏可用性**：当前策略优先保证请求成功与配额不越界，未实现预算上限、按租户计费或 A/B 流量切分等商业化治理能力。

**演进方向**：分布式限流与共享状态（Redis）、上游主动健康探测与熔断指标导出、OpenTelemetry 链路追踪、按租户预算与审计、容器化与声明式部署。

## 适用场景

- 个人与小团队开发时需要统一接入多家模型 API，避免重复处理密钥与限流
- 需要以低成本免费模型为主、付费模型自动兜底的 AI 应用原型与内部工具
- 作为 AI 应用工程中的模型路由层，用于验证调度策略、配额治理与失败切换的可观测性
