#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

NODE_BIN=""
NVM_ROOT="${NVM_DIR:-${HOME:-}/.nvm}"
VOLTA_ROOT="${VOLTA_HOME:-${HOME:-}/.volta}"
shopt -s nullglob
for candidate in "$(command -v node 2>/dev/null || true)" \
  /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node \
  "$VOLTA_ROOT/bin/node" "$NVM_ROOT"/versions/node/*/bin/node; do
  if [ -n "$candidate" ] && [ -x "$candidate" ] &&
    "$candidate" -e '
      const [major, minor] = process.versions.node.split(".").map(Number);
      const supported = (major === 22 && minor >= 15) || (major === 23 && minor >= 8) || major > 23;
      process.exit(supported && typeof require("node:sqlite").DatabaseSync === "function"
        && typeof require("node:zlib").zstdDecompressSync === "function" ? 0 : 1);
    ' >/dev/null 2>&1; then
    NODE_BIN="$candidate"
    break
  fi
done

if [ -z "$NODE_BIN" ]; then
  echo "[ai-hub] Error: Node.js 22.15+ on v22 or Node.js 23.8+ with SQLite and Zstandard support is required. Install a supported Node.js version or add it to PATH." >&2
  exit 1
fi

exec "$NODE_BIN" "${PLUGIN_ROOT}/dist/mcp-server.mjs" "$@"
