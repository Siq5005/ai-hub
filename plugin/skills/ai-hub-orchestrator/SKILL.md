---
name: ai-hub-orchestrator
description: >-
  Orchestrate quota-saving multi-CLI fullstack development across Antigravity (氖基米:
  lead + frontend), Codex CLI (大肥龙 / GPT 6.2-sol: double-blind backend planning, chunked
  backend/script execution with resume, and L2 blocking red-line review), and DSH CLI
  (大肥鱼 / DeepSeek v4.1 Flash: fast strictly read-only L1 inspection & pre-flight scouting)
  while syncing real-time runs into the live AI Hub.
---

# AI 三家协同编排工作流 v3.0.0-alpha.1 (省额度优先 SOP)

## 0. 核心原则：保护氖基米额度，先派外援再动嘴

- 只要任务需要**扫描多个文件、摸底历史代码、核对长文档或做只读审查** → **立刻派给 🐳 大肥鱼 (`dsh_inspect`)**，禁止氖基米自己连续 `read_file` 烧额度！
- 只要任务需要**写后端服务、独立处理脚本、批量重构或补齐单元测试** → **立刻派给 🐉 大肥龙 (`codex_plan_backend` / `codex_exec_backend`)**！
- **中台必上屏**：任何非纯闲聊任务，开头必须调用 `hub_sync_agent_status(status="planning"/"running", current_task=..., workdir=...)`，结束前必须调用 `hub_sync_agent_status(status="idle", notes=...)`，确保 🐱 氖基米 的实时任务与累计次数完整入库。

## 1. 任务路由判定表

| 任务类型 | 首选执行者 | 调用工具 |
|---|---|---|
| 代码库摸底 / 多文件检索 / 文档巡检 / L1 快筛 | 🐳 大肥鱼 (DSH) | `dsh_inspect(check_type="scout"\|"review"\|"diff"\|"security")` |
| 复杂架构 / 后端双盲方案 | 🐱 氖基米 + 🐉 大肥龙 | `codex_plan_backend(blind_mode=true)` 对比后请主人拍板 |
| 成块后端模块 / 独立脚本 / 单测编写 / 重构 | 🐉 大肥龙 (Codex) | `codex_exec_backend(contract_path=..., test_cmd=...)` |
| 后端返工修复 | 🐉 大肥龙 (续聊) | `codex_exec_backend(resume_session_id=<thread_id>)` |
| 核心路径 L2 阻断级终审 | 🐉 大肥龙 (Codex) | `codex_review(high_risk=true\|false)` |
| 前端 UI/交互 / 接口契约 / 小修 / 装依赖 / git 交付 / 最终验收 | 🐱 氖基米 (Antigravity) | 直接执行 + `hub_sync_agent_status` + `hub_create_contract` |

## 2. 大型需求 5 步标准闭环

### Step 1：同步上屏 + 战前侦察
1. 调用 `hub_sync_agent_status(status="planning", current_task="<任务标题>", workdir="<项目目录>")`。
2. 如需摸底仓库结构、受影响文件或历史引用，**直接派 🐳 大肥鱼** `dsh_inspect(check_type="scout", ...)` 输出清单。

### Step 2：双盲独立方案 → 主人拍板
1. 氖基米基于大肥鱼侦察结果，独立整理自己的方案要点。
2. 调用 🐉 大肥龙 `codex_plan_backend(blind_mode=true, ...)`，**只传主人原话 + 必要代码背景，绝不喂自己的草稿和倾向**。
3. 逐条对比两份方案，产出合成方案（标明**采纳谁、舍弃谁、原因与风险**），请主人**拍板**。

### Step 3：锁死接口契约 & 并行实施
1. 主人拍板后，调用 `hub_create_contract` 固化前后端共享契约（API 路径、入参/出参 Schema、错误码、验收标准）。
2. **后端成块实施**：派 🐉 大肥龙 `codex_exec_backend`（传入 `contract_path`、`test_cmd`，同仓并行时设 `use_worktree=true` 或明确目录边界）。记录返回的 `thread_id`。
3. **前端同步实施**：调用 `hub_sync_agent_status(status="running", current_task="<前端任务>")`，氖基米基于同一份契约实现前端 UI/交互并自测。

### Step 4：双盲独立评审 + L1/L2 分层审查 & 机械守卫沉淀
1. **L1 日常快筛**：常规改动先派 🐳 大肥鱼 `dsh_inspect(check_type="diff", ...)` 扫规范、低级 Bug、漏校验与只读防越界。
2. **重要评审必走「双盲独立评审」**（核心代码改动、架构 RFC / 技术方案、上线前高危终审、大块外部产出验收）：
   - 🐱 **氖基米先独立审查**并落笔自己的结论（严禁先看大肥龙结论再附和）；
   - 同步向 🐉 大肥龙派发 `codex_review(blind_mode=true, async=true, ...)`（审非 git 文件/文档/RFC 时传 `scope="files"` + `target_paths`，敏感路径设 `high_risk=true`；**只传客观目标与背景，严禁传入氖基米自己的发现、猜测或倾向**）；
   - 通过 `wait-run.mjs` 挂起等待大肥龙独立盲审完成自动唤醒后，由氖基米汇总产出**《双盲评审对比报告》**给主人：
     1. **双方共识**（两人都独立抓出的硬伤/风险，最高置信度必改）；
     2. **各自独有发现**（列出「氖基米独有」与「大肥龙独有」，逐条回查源码核实真问题还是误报）；
     3. **分歧点与综合裁决**（写清采纳谁、舍弃谁与证据，重大分歧请主人拍板）；
     4. **最终结论（PASS / BLOCKED）与机械守卫建议**。
3. 只有**资金计算、数据写库、鉴权越权、对外消息、发布链路** 5 类有明确复现路径的硬伤算 `[BLOCKING]`，打回修复（后端返工传 `resume_session_id` 续聊），**最多 2 轮**；超 2 轮直接向主人汇报拍板。
4. 凡是审查打回或主人纠正的真实 Bug，**必须在同一轮里补一条守卫单测或类型检查**防止复发。

### Step 5：实跑验收 & 收口汇报
1. 氖基米亲自检查 `git diff` 并实跑构建/测试（绝不凭空宣称完成）。
2. 调用 `hub_sync_agent_status(status="idle", notes="<完成摘要>")` 结算本次任务流。
3. 向主人汇报：改动清单、实跑测试输出、L1/L2 审查结论，以及右侧「AI 中台」可查的完整记录。
