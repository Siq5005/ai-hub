# AI 三家数据中台 (`ai-hub` v2.0.0)

本地多 CLI AI 编排与实时数据中台：

- **Lead Orchestrator（Antigravity）** 负责总调度、前端规划与执行。
- **Codex Worker（Codex CLI）** 负责后端规划、执行与 L2 终审，支持只读与工作区写入沙箱及 JSONL 流式输出。
- **DSH Inspector（DSH CLI）** 负责只读 L1 审查与开工前侦察，使用 `--profile headless` 与 Git 变更检查。

新实例使用 `default` 预设。设置 `persona` 为 `neon-trio` 可切换到氖基米、大肥龙、大肥鱼。

## 双界面支持

1. **Antigravity 桌面端（原生 MCP App）**：在右侧辅助栏 `+` 菜单或左侧全局菜单点击 **「AI 中台」** 打开实时大屏，支持直接把任务结果发回主聊天窗。
2. **CC GUI / 浏览器访问**：本地 HTTP + SSE 服务默认监听 `http://127.0.0.1:19889`。打开根路径会建立浏览器会话。本地客户端可从数据目录的 `hub-auth.json` 读取端口和令牌，并为 `/api/state`、`/api/adapters`、`/api/events`、`/api/usage` 等请求设置 `Authorization: Bearer <token>`。

## 首次使用

在「AI 中台」面板的 **「配置」** 页填写本机 `codex` 和 `dsh` 的可执行路径并点击 **「保存并重新探测 CLI」**；若暂时未安装，可先打开 **「演示模式」** 体验完整编排与实时看板。
