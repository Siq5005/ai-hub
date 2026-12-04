import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const STAGE_PLUGIN = path.join(ROOT, 'build-plugin');
const PLUGIN_DST = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'ai-hub');

if (!fs.existsSync(STAGE_PLUGIN)) {
  console.error('[ai-hub] build-plugin/ not found. Run `npm run build` first.');
  process.exit(1);
}

fs.mkdirSync(PLUGIN_DST, { recursive: true });
fs.cpSync(STAGE_PLUGIN, PLUGIN_DST, { recursive: true, force: true });
fs.chmodSync(path.join(PLUGIN_DST, 'dist', 'mcp-server.mjs'), 0o755);
fs.chmodSync(path.join(PLUGIN_DST, 'bin', 'start-server.sh'), 0o755);

console.log(`[ai-hub] Deployed Antigravity plugin -> ${PLUGIN_DST}`);
