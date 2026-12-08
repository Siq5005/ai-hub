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
  fs.mkdirSync(DIST, { recursive: true });

  // 1. Bundle MCP App UI into single self-contained HTML
  const esbuild = await import('esbuild');
  const bundled = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'ui', 'dashboard.js')],
    bundle: true,
    format: 'esm',
    minify: true,
    charset: 'utf8',
    write: false,
    target: ['es2022'],
  });
  const jsCode = bundled.outputFiles[0].text;
  const cssCode = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'dashboard.css'), 'utf8');
  const template = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'template.html'), 'utf8');

  const html = template
    .replace('/* __INLINE_CSS__ */', () => cssCode)
    .replace('/* __INLINE_JS__ */', () => jsCode.replace(/<\/script>/gi, '<\\/script>'));

  const htmlOut = path.join(DIST, 'dashboard.html');
  fs.writeFileSync(htmlOut, html, 'utf8');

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
  fs.chmodSync(path.join(STAGE_PLUGIN, 'dist', 'mcp-server.mjs'), 0o755);
  fs.chmodSync(path.join(STAGE_PLUGIN, 'dist', 'wait-run.mjs'), 0o755);
  fs.chmodSync(path.join(STAGE_PLUGIN, 'bin', 'start-server.sh'), 0o755);

  const sizeKb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(`[ai-hub] Built single-file dashboard (${sizeKb} KB) -> ${htmlOut}`);
  console.log(`[ai-hub] Staged plugin bundle -> ${STAGE_PLUGIN}`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  build().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
