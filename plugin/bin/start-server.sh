#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

NODE_BIN=""
for candidate in "/opt/homebrew/bin/node" "/usr/local/bin/node" "$(command -v node 2>/dev/null || true)"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ] &&
    "$candidate" -e 'process.exit(typeof require("node:zlib").zstdDecompressSync === "function" ? 0 : 1)' >/dev/null 2>&1; then
    NODE_BIN="$candidate"
    break
  fi
done

if [ -z "$NODE_BIN" ]; then
  echo "[ai-hub] Error: Node.js with SQLite and Zstandard support (22.15+ on v22, or 23.8+) not found." >&2
  exit 1
fi

exec "$NODE_BIN" "${PLUGIN_ROOT}/dist/mcp-server.mjs" "$@"
