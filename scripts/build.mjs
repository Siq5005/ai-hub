import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { APP_VERSION } from '../src/version.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const STAGE_PLUGIN = path.join(ROOT, 'build-plugin');
const SRC = path.join(ROOT, 'src');
export const MAX_DASHBOARD_BYTES = 10 * 1024 * 1024;
export const SERVER_FILES = fs.readdirSync(SRC, { withFileTypes: true })
  .filter((file) => file.isFile() && file.name.endsWith('.mjs'))
  .map((file) => file.name);
export const PLUGIN_DIST_FILES = [...SERVER_FILES, 'dashboard.html'];
export const REQUIRED_SERVER_FILES = ['adapters.mjs', 'usage-collectors.mjs', 'ipc.mjs', 'core-daemon.mjs'];

async function build() {
  for (const file of REQUIRED_SERVER_FILES) {
    if (!SERVER_FILES.includes(file)) throw new Error(`${file} is required in both server bundles`);
  }
  for (const file of ['package.json', 'plugin/plugin.json']) {
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
    if (version !== APP_VERSION) throw new Error(`${file} version must match APP_VERSION (${APP_VERSION})`);
  }

  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  const webConfig = path.join(ROOT, 'web', 'vite.config.ts');
  const htmlOut = path.join(DIST, 'dashboard.html');
  const distWeb = path.join(DIST, 'web');

  // 1. Build React + Tailwind + Vite Web SPA (web/dist -> dist/web) & Single-File MCP App (web/dist-mcp -> dist/dashboard.html)
  const { build: viteBuild } = await import('vite');
  await viteBuild({ configFile: webConfig, mode: 'production', logLevel: 'warn' });
  await viteBuild({ configFile: webConfig, mode: 'singlefile', logLevel: 'warn' });

  const singleHtmlSrc = path.join(ROOT, 'web', 'dist-mcp', 'index.html');
  if (!fs.existsSync(singleHtmlSrc)) {
    throw new Error(`Single-file MCP App output missing: ${singleHtmlSrc}`);
  }
  const htmlBuf = fs.readFileSync(singleHtmlSrc);
  if (htmlBuf.byteLength > MAX_DASHBOARD_BYTES) {
    throw new Error(`dist/dashboard.html exceeds 10 MiB limit (${htmlBuf.byteLength} bytes)`);
  }
  fs.writeFileSync(htmlOut, htmlBuf);

  const webOutput = path.join(ROOT, 'web', 'dist');
  if (!fs.existsSync(path.join(webOutput, 'index.html'))) {
    throw new Error(`React Web SPA output missing: ${path.join(webOutput, 'index.html')}`);
  }
  fs.cpSync(webOutput, distWeb, { recursive: true });

  // 2. Copy server modules into dist/
  for (const file of SERVER_FILES) {
    fs.copyFileSync(path.join(SRC, file), path.join(DIST, file));
  }
  fs.chmodSync(path.join(DIST, 'mcp-server.mjs'), 0o755);
  fs.chmodSync(path.join(DIST, 'wait-run.mjs'), 0o755);

  // 3. Stage full plugin bundle locally in build-plugin/
  fs.rmSync(STAGE_PLUGIN, { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, 'plugin'), STAGE_PLUGIN, { recursive: true, force: true });
  const stagedDist = path.join(STAGE_PLUGIN, 'dist');
  fs.mkdirSync(stagedDist, { recursive: true });
  for (const file of PLUGIN_DIST_FILES) {
    fs.copyFileSync(path.join(DIST, file), path.join(stagedDist, file));
  }
  fs.cpSync(distWeb, path.join(stagedDist, 'web'), { recursive: true });
  fs.chmodSync(path.join(STAGE_PLUGIN, 'dist', 'mcp-server.mjs'), 0o755);
  fs.chmodSync(path.join(STAGE_PLUGIN, 'dist', 'wait-run.mjs'), 0o755);
  fs.chmodSync(path.join(STAGE_PLUGIN, 'bin', 'start-server.sh'), 0o755);

  const sizeKb = (htmlBuf.byteLength / 1024).toFixed(1);
  console.log(`[ai-hub] Built single-file React MCP App (${sizeKb} KB) -> ${htmlOut}`);
  console.log(`[ai-hub] Built standalone React Web SPA -> ${distWeb}`);
  console.log(`[ai-hub] Staged plugin bundle -> ${STAGE_PLUGIN}`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  build().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
