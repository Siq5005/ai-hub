# AI Hub

Local multi-CLI AI Orchestrator, MCP Server & Real-Time Data Hub (**Antigravity + Codex CLI + DSH CLI**).

## Features (v1.8.0)

- **Multi-CLI Orchestration**: Dispatch read-only scouts/inspections (`dsh_inspect`) and backend planning/execution/L2 double-blind review (`codex_plan_backend`, `codex_exec_backend`, `codex_review`) from one MCP server.
- **Zero-Polling Async Wakeup**: Long-running tasks detach automatically (`soft_wait_sec` / `async: true`) and return a shell-quoted `wait-run.mjs` SSE waiter.
- **Security Floor**:
  - Loopback-only HTTP server (`127.0.0.1`) with per-instance random session token (`hub-auth.json`, `0600`), strict `Host`/`Origin` validation (zero wildcard CORS), CSRF-resistant write endpoints, and 1 MB hard-disconnect body cap (`413`).
  - Subprocess environment variable allowlist (`src/security.mjs`) with per-runner credential isolation + pre-persistence secret redaction.
  - Data-directory single-instance lock (`hub.lock`) preventing secondary processes from corrupting active `running` tasks.
- **Real Usage & Delegation Analytics**:
  - Transactional SQLite migrations (`PRAGMA user_version`), strict separation of `cli` / `host` / `demo` / `legacy_unknown` runs, explicit `reported` vs `unknown` token accounting (`GET /api/usage?window=24h|7d|30d|all` and MCP `hub_get_usage`).
  - Live embedded MCP App & standalone browser Dashboard with delegation ratio, real token breakdown, live logs, and lazy-loaded interface contracts.

## Requirements

- **Node.js `^22.15.0 || >=23.8.0`** (uses built-in SQLite and Zstandard)

## Quick Start

```bash
npm install
npm run build
npm test
```

`npm test` builds into `build-plugin/` and runs the full mechanical guard verification suite (`test/verify.mjs`) against the freshly staged bundle.

To deploy to the local Antigravity plugin directory (`~/.gemini/config/plugins/ai-hub`):

```bash
npm run deploy
```

## License

[MIT](./LICENSE)
