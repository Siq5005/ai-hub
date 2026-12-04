# AI 三家数据中台 (`ai-hub` v1.7.0)

本地多 CLI AI 编排与实时数据中台：

- **氖基米（Antigravity）**：总调度 + 前端规划与执行
- **大肥龙（Codex CLI / GPT 6.2-sol）**：复杂后端规划与执行（`--sandbox read-only` / `workspace-write` + `--json` 实时流解析）
- **大肥鱼（DSH CLI / DeepSeek v4.1 Flash）**：严格只读审查与开工前侦察（`--profile headless` + Git 只读守卫）

## 双界面支持

1. **Antigravity 桌面端（原生 MCP App）**：在右侧辅助栏 `+` 菜单或左侧全局菜单点击 **「AI 中台」** 打开实时大屏，支持直接把任务结果发回主聊天窗。
2. **CC GUI / 浏览器访问**：本地 HTTP + SSE 服务默认监听 `http://127.0.0.1:19889`。打开根路径会建立浏览器会话。本地客户端可从数据目录的 `hub-auth.json` 读取端口和令牌，并为 `/api/state`、`/api/events`、`/api/usage` 等请求设置 `Authorization: Bearer <token>`。

## 首次使用

在「AI 中台」面板的 **「配置」** 页填写本机 `codex` 和 `dsh` 的可执行路径并点击 **「保存并重新探测 CLI」**；若暂时未安装，可先打开 **「演示模式」** 体验完整编排与实时看板。
