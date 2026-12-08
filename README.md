# AI Hub v3.0

[中文文档](./README.zh-CN.md)

**AI Hub** is a local-first, host-agnostic **Multi-Agent Command Center & MCP Orchestrator**.

Orchestrate multiple local coding CLI agents (**Codex**, **DSH / DeepSeek**, **Claude Code**, **Gemini CLI**, and any **Custom CLI**) from either a standalone desktop-grade **War Room Web UI** (`ai-hub serve`) or any **MCP host** (`ai-hub mcp` for Antigravity, Claude Code, Cursor, Windsurf, and more) backed by one unified local core (`SQLite + Unix Socket IPC`).

## What's New in v3.0.0

- **Host-Agnostic Single Core (`ai-hub serve` / `ai-hub mcp` / `ai-hub init`)**: One local execution daemon (`SQLite WAL` + private `0600` Unix socket IPC) shared seamlessly across standalone browsers and multiple MCP hosts with single-writer locking and cross-client cancellation.
- **Unified War Room UI (React + Tailwind v4 + Vite)**:
  - **Dual Theme**: Native **OxideTerm Carbon Dark** (default) + 1-click **Frosted Light Workbench** with floating rounded panes and collapsible **Agent Trace** telemetry bar.
  - **Eta-Style Orchestration**: Unified main conversation stream with `@codex` / `@dsh` / `@claude` / `@gemini` / `@<custom>` / `@all` dynamic mentions, side-by-side **Double-Blind Planning & Review**, cross-turn session resumption (`--resume`), in-pane **Process Inspector** tabs, standalone pop-out sub-agent windows (`/runs/:id`), live **Git Diff Viewer**, and **Versioned Contracts & Decisions**.
  - **Single-File React MCP App (`dist/dashboard.html`)**: Same React UI bundled into a self-contained `<10 MiB` HTML file for embedded MCP App hosts (Antigravity / Claude Desktop).
- **Pluggable CLI Adapters**:
  - Built-in support for `codex`, `dsh`, `claude` (`Claude Code` with `stream-json` usage & isolated cross-turn resume), and `gemini` (`Gemini CLI`).
  - User-defined `customAdapters` in `config.json` or the Settings modal, guarded by strict ID, argv, and environment allowlist validation (never `shell: true`).
- **Hardened Local Security**:
  - Loopback-only (`127.0.0.1`), 60-second single-use bootstrap exchange → `HttpOnly; SameSite=Strict` session cookie + `X-AI-Hub-CSRF` header, `Host`/`Origin` verification, secret redaction before SQLite persistence, and loader-var stripping (`LD_PRELOAD`, `DYLD_*`, `NODE_OPTIONS`).

## Host Compatibility Matrix

| Host / Client | Connection Mode | War Room UI | MCP Tools (19) | Setup Command |
|---|---|---|---|---|
| **Standalone Browser** | `ai-hub serve` (HTTP + SSE) | Full 3-Pane War Room | Via Web UI | `npx ai-hub serve` |
| **Antigravity** | Native Plugin + MCP App | Embedded MCP App + Browser | Full (incl. `open_ai_hub`) | `npm run deploy` |
| **Claude Code** | Standard MCP (`stdio`) | Browser (`ai-hub serve`) | Full (`adapter_dispatch`, etc.) | `ai-hub init --host=claude-code` |
| **Cursor** | Standard MCP (`stdio`) | Browser (`ai-hub serve`) | Full | `ai-hub init --host=cursor` |
| **Windsurf** | Standard MCP (`stdio`) | Browser (`ai-hub serve`) | Full | `ai-hub init --host=windsurf` |

## Quick Start

Requires **Node.js `>=22.15.0`** (uses built-in `node:sqlite` and `node:zlib`).

```bash
git clone https://github.com/Siq5005/ai-hub.git
cd ai-hub
npm install
npm run build

# 1. Start the standalone War Room Web UI (opens browser with 60s bootstrap link)
node bin/ai-hub.mjs serve

# 2. Or print/write MCP config for your favorite host
node bin/ai-hub.mjs init --host=claude-code
node bin/ai-hub.mjs init --host=cursor
node bin/ai-hub.mjs init --host=windsurf

# 3. Or deploy as an Antigravity plugin (atomic upgrade, preserves SQLite & config)
npm run deploy
```

## Pluggable CLI Adapters

Configure built-in or custom CLI agents in `config.json` (see [config.example.json](./config.example.json)) or directly in the **Settings** modal:

- **`@codex`**: Architecture planning, chunked backend coding (`workspace-write`), cross-turn `--resume`, and L2 red-line review.
- **`@dsh`**: Fast strictly read-only codebase scouting & L1 inspection with Git worktree cleanliness guard.
- **`@claude`**: Claude Code CLI (`--output-format stream-json`), plan/acceptEdits modes, real token capture, and workspace/permission-isolated `--resume`.
- **`@gemini`**: Gemini CLI (`--output-format stream-json`) with automatic plain-text fallback.
- **`customAdapters`**: Register any local CLI (e.g., `aider`, `opencode`) with `readOnlyArgs`, `execArgs`, `{{prompt}}` substitution, and explicit `envAllowPrefixes`.

## Verification & Release Gate

```bash
npx tsc -p web/tsconfig.json --noEmit
npm test
npm run check:release
```

## License

[MIT](./LICENSE)
