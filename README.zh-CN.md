# AI Hub（AI 多 CLI 协同与实时数据中台）

> [English](./README.md) | **简体中文**

[![Version](https://img.shields.io/badge/version-2.0.0-38bdf8.svg)](https://github.com/Siq5005/ai-hub/releases/tag/v2.0.0)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.15%20%7C%20%3E%3D23.8-818cf8.svg)](https://nodejs.org/)
[![MCP](https://img.shields.io/badge/Protocol-MCP%20%2B%20SSE-f59e0b.svg)](https://modelcontextprotocol.io/)

**AI Hub** 是一个本地优先、零轮询的 **多 CLI AI 协同调度器、MCP Server 与实时数据中台**。  
它让主控编程 Agent（如 **Antigravity**）可以把高频只读摸底派给 **DSH CLI**，把复杂后端双盲规划、成块编码单测和 L2 红线终审派给 **Codex CLI**——同时在本地完成**三家真实 Token 核算**、**严密本地安全隔离**与**版本化契约/决策沉淀**。

---

## 为什么做 AI Hub？

- **实打实省主控额度**：大面积只读代码检索交给轻量只读 CLI（`dsh_inspect`），成块后端/脚本/单测整包交给独立后端 CLI（`codex_exec_backend`），主控专注架构决策、前端交互与最终验收。
- **真正独立的双盲规划与评审**：支持 `codex_plan_backend(blind_mode=true)` 与 `codex_review(blind_mode=true)`，杜绝“喂草稿带偏节奏”，产出客观对比裁决。
- **零轮询异步唤醒**：长任务自动转后台（`async: true` 或 `soft_wait_sec`）并返回路径已转义的 `wait-run.mjs` SSE 等待命令，彻底告别 3 分钟 MCP 超时与 `sleep` 死循环。
- **三家 100% 真实 Token 口径**：真实解析 Codex JSONL、DSH 多帧 Zstandard 会话和 Antigravity 本地 transcript，明确区分“显式 0”与“未上报”，严格剔除演示模式污染。
- **开箱即用的本地安全地板**：回环限定 HTTP、每次启动随机 Token、移除通配 CORS、防 CSRF、子进程环境变量白名单、入库密钥脱敏、数据目录单实例锁。

---

## 架构总览

```mermaid
flowchart TB
  Lead["主控 Agent（Antigravity / MCP 宿主）"]
  MCP["AI Hub MCP Server（stdio JSON-RPC）"]
  Disp["统一派单器\n（并发槽位 + 规范化工作区写互斥锁）"]
  DB[("SQLite WAL + PRAGMA user_version\nruns / run_logs / contracts / contract_revisions")]
  HTTP["回环 HTTP + SSE 服务（127.0.0.1）\n随机 Token 鉴权 + Host/Origin 校验"]
  UI["实时可视化大屏\n（嵌入式 MCP App & 独立浏览器）"]
  Wait["wait-run.mjs\n（零轮询 SSE 自动唤醒）"]

  Codex["Codex CLI 适配器\n（规划 / 执行 / L2 终审）\n环境白名单 + JSONL 用量"]
  DSH["DSH CLI 适配器\n（L1 只读摸底 + Git 只读守卫）\n多帧 Zstd 会话用量"]
  Usage["真实用量采集器\n（Transcript + 多帧 Zstd + 历史回补）"]

  Lead <-->|MCP 工具与嵌入界面| MCP
  MCP --> Disp
  Disp --> Codex
  Disp --> DSH
  Codex --> DB
  DSH --> DB
  Usage --> DB
  MCP --> DB
  DB --> HTTP
  HTTP <-->|X-AI-Hub-Token / SSE| UI
  HTTP <-->|Bearer Token / SSE| Wait
```

---

## 核心特性（v2.0.0）

### 1. 多 CLI 协同与适配器注册表
- [`src/adapters.mjs`](./src/adapters.mjs) 结构化声明 `antigravity` / `codex` / `dsh` 的能力、沙箱策略、允许的子进程环境变量前缀和用量来源，并暴露鉴权接口 `GET /api/adapters`。
- [`src/dispatch.mjs`](./src/dispatch.mjs) 内置规范化工作树写互斥锁（覆盖同仓库子目录与符号链接），避免并发写任务互相踩踏；显式使用隔离 `--worktree` 时自动豁免。
- 支持配置页一键切换 **角色预设（Persona）**：开源默认中性名称（`default`）或三家萌系协作预设（`neon-trio`），也可通过 `AI_HUB_PERSONA` 指定。

### 2. 三家全量真实 Token 采集与历史回补
| 执行方 | 真实数据源 | 核算口径 |
| :--- | :--- | :--- |
| **Codex CLI** | 原生 JSONL 事件流 `usage` | 严格区分显式上报 `0` 与缺失（`null`） |
| **DSH CLI** | Node 内置多帧 `zstdDecompressSync` 解压本地 `.zstd` 会话 | 精确求和 `inputTokens + cacheReadTokens + cacheWriteTokens` 与 `outputTokens` |
| **Antigravity** | 按任务时间窗采集本地 `transcript.jsonl` + 支持显式传入 | 精确求和 `input_tokens + cache_read_tokens` 与 `output_tokens` |

- 主实例启动自动执行幂等历史回补，并支持通过大屏按钮或 `POST /api/usage/backfill` 随时触发。
- `GET /api/usage?window=24h|7d|30d|all` 与 MCP `hub_get_usage` 共用聚合口径，演示数据单独计入 `totals.demo_runs`。

### 3. 版本化契约与决策 / 踩坑 / 守卫日志
- SQLite `PRAGMA user_version` 事务迁移（`0 → 1 → 2`），失败自动回滚。
- 支持按 `kind` 分类沉淀共享知识：`contract`（接口契约）| `decision`（架构决策）| `pitfall`（踩坑记录）| `guardrail`（机械守卫），按 `workspace_id` 归属项目。
- 不可变 `contract_revisions` 历史快照 + `expected_revision` 乐观锁（并发覆盖返回 `409 CONFLICT`）。

### 4. 本地安全地板
- **回环鉴权**：HTTP 启动时生成 32 字节随机 Token 原子写入 `<dataDir>/hub-auth.json`（权限 `0600`）；彻底移除 `Access-Control-Allow-Origin: *`，校验 `Host` 与 `Origin`（非法 `403`），所有写接口要求 `Bearer` 或 `X-AI-Hub-Token` 防 CSRF，超过 1 MB 请求体返回 `413` 并优雅关闭连接。
- **子进程隔离与脱敏**：[`src/security.mjs`](./src/security.mjs) 按适配器严格过滤子进程环境变量，入库前自动脱敏常见 API Key、Bearer Token 与 PEM 私钥。
- **单实例数据目录锁**：`<dataDir>/hub.lock` 确保双开 MCP 进程时绝不会误杀存活中的 `running` 任务。

---

## 环境要求

- **Node.js `^22.15.0 || >=23.8.0`**（依赖内置 `node:sqlite` 与原生 `node:zlib` Zstandard 解压，无需编译任何原生插件）。
- 可选本地 CLI（在 `PATH` 中，或通过配置页 / `extraPaths` / `AI_HUB_EXTRA_PATHS` 指定）：`codex`、`dsh`；也可开启 **演示模式（Demo Mode）** 零门槛体验完整大屏。

---

## 快速开始

```bash
git clone https://github.com/Siq5005/ai-hub.git
cd ai-hub
npm install
npm run build
npm test
npm run check:release
```

### 常用工程命令

| 命令 | 说明 |
| :--- | :--- |
| `npm run build` | 打包单文件 Dashboard HTML 并暂存完整插件包到 `build-plugin/` |
| `npm test` | 针对 `build-plugin/` 运行全部 28 项真实 HTTP/SSE/MCP 全链路机械守卫测试 |
| `npm run check:release` | 校验版本号单一来源、必需开源文件、打包产物完整性以及 0 个人路径 / 0 密钥泄漏 |
| `npm run deploy` | 原子部署 `build-plugin/` 到 `~/.gemini/config/plugins/ai-hub`（可用 `AI_HUB_DEPLOY_DIR` 覆盖），自动保留 `data/` 且失败可回滚 |

详细配置项请参考 [`config.example.json`](./config.example.json)。

---

## 后续路线图（Roadmap）

- **v2.1 · 前端大屏视觉与交互深度重构（下一阶段重点）**：全面打磨 Dashboard UI 视觉层次、升级任务 Diff/日志沉浸式查看器、补齐契约版本 Diff 对比视图与动效细节。
- **v2.2 · 可插拔外部 CLI 适配器**：支持通过配置文件声明式接入更多 CLI（Claude Code、Gemini CLI、OpenCode 等），无需改源码。
- **v2.3 · 跨会话工作区上下文包**：新开对话时一键注入当前项目的生效契约、核心架构决策与历史踩坑守卫。

---

## 参与贡献与开源协议

欢迎提交 Issue 与 Pull Request，请先阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。

本项目基于 [MIT License](./LICENSE) 开源。
