# AI Hub（AI 多 CLI 协同与实时数据中台）

> [English](./README.md) | **简体中文**

本地多 CLI AI 协同调度器、MCP Server 与实时可视化数据中台（支持 **Antigravity + Codex CLI + DSH CLI**）。

## 核心特性（v2.0.0）

- **多 CLI 分工协同与双盲机制**：
  - 统一通过 MCP 调度主控 Agent、只读 L1 侦察与初筛（`dsh_inspect`）、后端架构双盲规划（`codex_plan_backend`）、成块后端/单测执行（`codex_exec_backend`）以及 L2 阻断级双盲终审（`codex_review`）。
- **零轮询异步唤醒**：
  - 长任务自动转后台（`async: true` / `soft_wait_sec`）并返回带路径转义的 `wait-run.mjs` SSE 等待命令，彻底告别 MCP 超时与 `sleep` 轮询。
- **三家全量真实 Token 采集与历史回补**：
  - **Codex CLI**：实时解析 JSONL `usage`（严格区分显式 `0` 与未上报 `null`）；
  - **DSH CLI**：纯 Node 内置多帧 Zstandard 解码器读取本地会话真实用量（含缓存命中 Token）；
  - **Antigravity**：按任务时间窗读取本地 `transcript.jsonl` 真实用量，支持启动自动回补与看板一键回补（`POST /api/usage/backfill`），严格剔除演示模式数据。
- **版本化契约与决策 / 踩坑 / 守卫日志**：
  - SQLite 事务迁移（`PRAGMA user_version`），支持 `contract` / `decision` / `pitfall` / `guardrail` 分类、`workspace_id` 归属、不可变 `contract_revisions` 历史快照以及 `expected_revision` 乐观锁（过期写入返回 `409 CONFLICT`）。
- **本地安全地板**：
  - 回环限定 HTTP 服务（`127.0.0.1`），每次启动生成随机 Token（`hub-auth.json`，权限 `0600`），移除通配 CORS，严格校验 `Host` / `Origin`，写接口防 CSRF，超 1 MB 请求体 `413` 硬断连；
  - 子进程环境变量白名单（按适配器隔离凭据）+ 入库前密钥脱敏；
  - 数据目录单实例锁（`hub.lock`），多开进程绝不误杀存活中的任务。
- **开源产品化与原子部署**：
  - 自动区分 macOS / Linux 搜索路径并支持 `extraPaths` / `AI_HUB_EXTRA_PATHS`；
  - 内置角色预设切换（开源中性 `default` / `neon-trio`）；
  - 适配器元数据注册表（`GET /api/adapters`）、带备份回滚的原子插件部署（`scripts/deploy.mjs`）以及发布前自动化门禁（`npm run check:release`）。

## 环境要求

- **Node.js `^22.15.0 || >=23.8.0`**（依赖内置 `node:sqlite` 与原生 Zstandard 解压）

## 快速开始

```bash
npm install
npm run build
npm test
npm run check:release
```

### 部署到本地 Antigravity 插件目录

```bash
npm run deploy
# 或指定自定义部署路径：
AI_HUB_DEPLOY_DIR=/path/to/plugins/ai-hub npm run deploy
```

全部配置项说明请参考 [`config.example.json`](./config.example.json)。

## 开源协议

基于 [MIT License](./LICENSE) 开源，欢迎通过 [CONTRIBUTING.md](./CONTRIBUTING.md) 参与共建。
