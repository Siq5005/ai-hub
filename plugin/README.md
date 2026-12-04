# AI 三家数据中台 (`ai-hub`)

本地多 CLI AI 编排与实时数据中台：

- **Antigravity（小氖猫 / 小碳猫 / 小氢猫）**：总调度 + 前端规划与执行
- **Codex CLI（GPT 6.2-sol）**：复杂后端规划与执行（`--sandbox read-only` / `workspace-write` + `--json` 实时流解析）
- **DSH CLI（DeepSeek v4.1 Flash）**：严格只读审查与开工前侦察（`--profile headless` + Git 只读守卫）

## 双界面支持

1. **Antigravity 桌面端（原生 MCP App）**：在右侧辅助栏 `+` 菜单或左侧全局菜单点击 **「AI 中台」** 打开实时大屏，支持直接把任务结果发回主聊天窗。
2. **CC GUI / 浏览器访问**：中台后台同时提供本地解耦 HTTP + SSE 服务（默认 `http://127.0.0.1:19889`），提供 `/api/state` 和 `/api/events`，方便后续接入 `@ccgui/plugin-sdk` 或浏览器实时监控。

## 首次使用

在「AI 中台」面板的 **「配置」** 页填写本机 `codex` 和 `dsh` 的可执行路径并点击 **「保存并重新探测 CLI」**；若暂时未安装，可先打开 **「演示模式」** 体验完整编排与实时看板。
