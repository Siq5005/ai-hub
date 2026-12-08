# AI Hub v3.0（本地多 Agent 协同中台）

[English Documentation](./README.md)

**AI Hub** 是一个本地优先、宿主无关的 **多 Agent 指挥室（War Room）与 MCP 编排中台**。

无论你使用 **独立浏览器**（`ai-hub serve`），还是 **Antigravity、Claude Code、Cursor、Windsurf** 等任意支持标准 MCP 的主窗口（`ai-hub mcp`），都可以共享同一个本地执行内核（`SQLite WAL` + 私有 `0600` Unix Socket IPC），统一调度 **Codex、DSH、Claude Code、Gemini CLI 及任意自定义本地 CLI**。

## v3.0.0 核心特性

- **宿主无关单核架构（`ai-hub serve` / `ai-hub mcp` / `ai-hub init`）**：
  - 独立 Web 服务与多个 MCP 客户端共享同一个本地核心进程与工作区写锁，消除重复启动、数据库竞争与孤儿进程。
- **原生桌面质感统一指挥室（React + Tailwind v4 + Vite）**：
  - **双主题一键切换**：默认 **OxideTerm 碳黑原生暗色**，顶栏一键切换 **悬浮毛玻璃浅色工作台**；内置可折叠 **Agent 追踪栏**。
  - **Eta 风格混合交互**：主对话流默认汇总最终结论，支持 `@codex` / `@dsh` / `@claude` / `@gemini` / `@<自定义id>` / `@all` 动态点名、**双盲独立规划与评审并排对比**、跨轮续聊（`--resume`）、右侧编辑器式多标签 **运行过程终端**、一键弹出独立子过程窗口（`/runs/:id`）、实时 **Git 代码变更检视** 与 **版本化契约决策档案**。
  - **单文件 React MCP App（`dist/dashboard.html`）**：同一套 React 界面同步打包为 `<10 MiB` 单文件 HTML，无缝嵌入 Antigravity / Claude Desktop 宿主面板。
- **可插拔多 CLI 适配器**：
  - 原生内置 `codex`、`dsh`、`claude`（支持 `stream-json` 真实用量与按工作区/权限隔离的 `--resume` 续聊）、`gemini`。
  - 支持在 `config.json` 或界面「设置」中注册 `customAdapters`（任意本地 CLI），全程禁止 `shell: true`，强制 ID、参数与环境变量白名单校验。
- **本地纵深安全防护**：
  - 仅监听 `127.0.0.1`，60 秒一次性引导码换取 `HttpOnly; SameSite=Strict` 会话 Cookie + `X-AI-Hub-CSRF` 校验、`Host`/`Origin` 防护、落库前自动密钥脱敏、子进程剥离 `LD_PRELOAD`/`DYLD_*`/`NODE_OPTIONS`。

## 多宿主兼容矩阵

| 宿主 / 客户端 | 接入方式 | 指挥室 UI | MCP 工具（19 个） | 快速配置 |
|---|---|---|---|---|
| **独立浏览器** | `ai-hub serve`（HTTP + SSE） | 完整三栏指挥室 | Web 界面直接调度 | `node bin/ai-hub.mjs serve` |
| **Antigravity** | 原生插件 + MCP App | 嵌入式单文件 + 独立窗 | 全套工具（含 `open_ai_hub`） | `npm run deploy` |
| **Claude Code** | 标准 MCP（`stdio`） | 浏览器（`ai-hub serve`） | 全套工具（含 `adapter_dispatch`） | `ai-hub init --host=claude-code` |
| **Cursor** | 标准 MCP（`stdio`） | 浏览器（`ai-hub serve`） | 全套工具 | `ai-hub init --host=cursor` |
| **Windsurf** | 标准 MCP（`stdio`） | 浏览器（`ai-hub serve`） | 全套工具 | `ai-hub init --host=windsurf` |

## 快速上手

需要 **Node.js `>=22.15.0`**（使用内置 `node:sqlite` 与 `node:zlib`）。

```bash
git clone https://github.com/Siq5005/ai-hub.git
cd ai-hub
npm install
npm run build

# 1. 启动独立浏览器多 Agent 指挥室（自动签发 60 秒一次性免密链接）
node bin/ai-hub.mjs serve

# 2. 为其他主窗口生成标准 MCP 接入配置
node bin/ai-hub.mjs init --host=claude-code
node bin/ai-hub.mjs init --host=cursor
node bin/ai-hub.mjs init --host=windsurf

# 3. 原子部署为 Antigravity 插件（完整保留历史 SQLite 与配置）
npm run deploy
```

## 验证与发布门禁

```bash
npx tsc -p web/tsconfig.json --noEmit
npm test
npm run check:release
```

## 开源协议

[MIT](./LICENSE)
