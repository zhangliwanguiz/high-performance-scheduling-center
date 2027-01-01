# Route Deck Core（代理调度中心 · 精简版）

源自 `C:\网站项目\daili-diaodu-zhongxin` 的独立副本，**仅移除「AI 工具箱」及其挂载的三个子应用（智能文档 / 编程出题 / 资产组合）**，其余代码与原版逐行一致，端口改为 **2701**。

## 目录结构

```
server.py        HTTP 服务入口（标准库 ThreadingHTTPServer，端口 2701）
engine.py        协议适配 + 五闸调度引擎（冷却 / RPD / RPM / TPM / 并发 + 综合评分）
store.py         原子持久化（config/router.json，默认端口 2701）
free_quota.py    免费 AI 额度聚合模块
web/             管理界面（8 个页面：概览 / 模型路由 / 调度策略 / 免费额度 / 服务商 / 在线试聊 / 请求日志 / 全局设置 / 接入说明）
config/router.json         真实配置含密钥，已 gitignore
config/router.example.json 脱敏模板
data/            运行数据（logs.jsonl 请求历史、usage.json、free_quota 缓存）
tests/smoke_test.py        冒烟测试（23 项，含「工具箱已摘除」路由边界断言）
启动代理调度中心.bat          启动（回环 127.0.0.1:2701）
启动代理调度中心-局域网.bat    启动（0.0.0.0，局域网仅可调 /v1 AI 接口）
关闭代理调度中心.bat          优雅关闭（PID 文件 + .stop_requested）
```

## 使用

- 双击 `启动代理调度中心.bat` → 浏览器打开 `http://127.0.0.1:2701/`
- 对外接口（OpenAI 兼容）：`POST http://127.0.0.1:2701/v1/chat/completions`（`model` 传 `auto` 自动调度），`GET /v1/models`
- 验证：`python tests/smoke_test.py`（需服务已启动）

## 与原版的差异（仅以下三类）

1. 移除 AI 工具箱：`toolbox/`、`docstudio/`、`algoforge/`、`portfolio/` 模块目录、`web/toolbox.css`、`web/js/toolbox*.js`、`web/vendor/pdfjs/` 不随本副本分发
2. `server.py` 摘除对应导入、路由分支（`/api/toolbox/*`、`/docstudio/*`、`/algoforge/*`、`/portfolio/*`）、侧车初始化/停止、备份与存储统计中的相关条目
3. `web/index.html` 移除侧栏「AI 工具箱」入口与脚本引用；`web/app.js` 移除工具箱页面注册与预取逻辑；端口全局 8010 → 2701

调度引擎、安全机制（Host 校验 / 局域网白名单 / 同源校验 / 限流）、在线试聊、免费额度、日志与备份等能力与原版完全一致。
