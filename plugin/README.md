# AI Hub v3.0 Plugin Bundle

This plugin packages the **AI Hub v3.0** local multi-Agent MCP server, single-file React MCP App (`dist/dashboard.html`), standalone War Room Web SPA (`dist/web/`), orchestration skill (`ai-hub-orchestrator`), and `AGENTS.md` collaboration rules.

- **Supported CLI Adapters**: Codex, DSH, Claude Code, Gemini CLI, and user-defined custom CLIs (`adapter_dispatch` & War Room `@mention`).
- **Standalone Mode**: Run `ai-hub serve` to open the full 3-pane War Room in any browser with dual OxideTerm Dark / Frosted Light themes.
- **Persistent Data**: Stored safely in `${PLUGIN_DATA}` (`hub.sqlite`, `config.json`, `hub-auth.json`) across upgrades.
