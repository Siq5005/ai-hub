# AI Hub

> **English** | [简体中文](./README.zh-CN.md)

Local multi-CLI AI Orchestrator, MCP Server & Real-Time Data Hub (**Antigravity + Codex CLI + DSH CLI**).

## Highlights (v2.0.0)

- **Multi-CLI Orchestration via MCP**: Coordinate a lead agent (Antigravity), a backend planning/execution/L2-review worker (`codex_plan_backend`, `codex_exec_backend`, `codex_review`), and a fast read-only L1 inspector (`dsh_inspect`) from one local hub.
- **Zero-Polling Async Wakeup**: Long-running jobs auto-detach (`async: true` or `soft_wait_sec`) and return a shell-quoted `wait-run.mjs` SSE waiter — zero polling loops, zero MCP timeouts.
- **Real Token Accounting Across All 3 Agents**:
  - **Codex CLI**: Parses real JSONL `usage` (distinguishing explicit `0` from absent `null`).
  - **DSH CLI**: Pure Node.js built-in multi-frame Zstandard (`zlib.zstdDecompressSync`) decoder reading local session usage (`input + cache_read + cache_write` and `output`).
  - **Antigravity**: Reads local conversation `transcript.jsonl` usage per run window + supports explicit `tokens_in`/`tokens_out` reporting and idempotent historical backfill (`POST /api/usage/backfill`).
- **Versioned Contracts & Decision/Pitfall Log**:
  - Transactional SQLite `PRAGMA user_version` migrations, immutable `contract_revisions` history, `kind` classification (`contract` | `decision` | `pitfall` | `guardrail`), `workspace_id` scoping, and optimistic concurrency control (`expected_revision` → `409 CONFLICT`).
- **Security Floor**:
  - Loopback-only HTTP server (`127.0.0.1`) with per-instance random session token (`hub-auth.json`, `0600`), strict `Host` & `Origin` checks (no wildcard CORS), CSRF-resistant write routes, and 1 MB hard-disconnect body cap (`413`).
  - Subprocess environment variable allowlist (`src/security.mjs`) with per-adapter credential isolation + pre-persistence secret redaction.
  - Data-directory single-instance lock (`hub.lock`) preventing secondary processes from corrupting live `running` tasks.
- **Open-Source & Cross-Platform Ready**:
  - Platform-aware CLI discovery (`darwin` / `linux` + `extraPaths` / `AI_HUB_EXTRA_PATHS`), configurable persona presets (`default` neutral vs `neon-trio`), adapter descriptor registry (`GET /api/adapters`), atomic plugin deployment with rollback (`scripts/deploy.mjs`), and automated release gate (`npm run check:release`).

## Requirements

- **Node.js `^22.15.0 || >=23.8.0`** (uses built-in `node:sqlite` and native `node:zlib` Zstandard decompression)

## Quick Start

```bash
npm install
npm run build
npm test
npm run check:release
```

- `npm test` builds into `build-plugin/` and runs the full 28-check live HTTP/SSE/MCP mechanical guard suite (`test/verify.mjs`) against the freshly staged bundle.
- `npm run check:release` verifies single-source version alignment, required open-source files, staged artifacts, and zero leaked paths/secrets.

### Deploy as an Antigravity Plugin

```bash
npm run deploy
# Or deploy to a custom directory:
AI_HUB_DEPLOY_DIR=/path/to/plugins/ai-hub npm run deploy
```

See [`config.example.json`](./config.example.json) for all configuration options (`persona`, `extraPaths`, timeouts, concurrency, and `demoMode`).

## MCP Tools

| Tool | Purpose |
| :--- | :--- |
| `open_ai_hub` | Open the interactive real-time MCP App Dashboard (`overview` / `runs` / `contracts` / `settings`) |
| `hub_sync_agent_status` | Sync lead orchestrator status (`planning` / `running` / `idle` / `error`) and record real run usage |
| `dsh_inspect` | Dispatch strictly read-only L1 codebase scouting, style, or security checks |
| `codex_plan_backend` | Dispatch read-only architecture planning (supports `blind_mode: true` for double-blind comparison) |
| `codex_exec_backend` | Dispatch chunked backend/script/test implementation (`workspace-write`, `resume_session_id`, `use_worktree`) |
| `codex_review` | Dispatch L2 blocking review (`blind_mode: true`, `scope: "diff" \| "files"`, `high_risk`) |
| `hub_create_contract` | Create or update versioned contracts, decisions, pitfalls, or guardrails (with `expected_revision` OCC) |
| `hub_list_contracts` | Query compact contracts/decisions/pitfalls filtered by `workspace_id`, `kind`, and `status` |
| `hub_get_summary` | Return concise multi-agent status, CLI health, and recent runs |
| `hub_get_usage` | Return real usage & delegation analytics (`24h` / `7d` / `30d` / `all`), isolating demo runs |

## Contributing & License

Contributions are welcome — please see [CONTRIBUTING.md](./CONTRIBUTING.md).

Licensed under the [MIT License](./LICENSE).
