import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const STAGE_PLUGIN = path.join(ROOT, 'build-plugin');
const target = path.resolve(process.env.AI_HUB_DEPLOY_DIR || path.join(os.homedir(), '.gemini', 'config', 'plugins', 'ai-hub'));
const staging = `${target}.staging-${process.pid}`;
const backup = `${target}.bak-${process.pid}`;
const lock = `${target}.deploy-lock`;

function exists(file) {
  return Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
}

function replacePlugin() {
  const backupData = path.join(backup, 'data');
  const stagingData = path.join(staging, 'data');
  let backedUp = false;
  let movedData = false;
  let installed = false;
  let backupEntries;

  if (exists(backup)) throw new Error(`Backup already exists: ${backup}`);
  fs.mkdirSync(staging);
  try {
    fs.cpSync(STAGE_PLUGIN, staging, { recursive: true });
    fs.chmodSync(path.join(staging, 'dist', 'mcp-server.mjs'), 0o755);
    fs.chmodSync(path.join(staging, 'bin', 'start-server.sh'), 0o755);
    if (exists(target)) {
      fs.renameSync(target, backup);
      backedUp = true;
    }
    // Retain the installed instance's SQLite database and config without copying live files.
    if (backedUp && exists(backupData)) {
      if (exists(stagingData)) throw new Error('The staged plugin contains a data directory');
      fs.renameSync(backupData, stagingData);
      movedData = true;
    }
    if (backedUp) backupEntries = fs.readdirSync(backup, { recursive: true }).sort();
    fs.renameSync(staging, target);
    installed = true;
    if (backedUp) fs.rmSync(backup, { recursive: true, force: true });
  } catch (err) {
    try {
      if (installed) {
        const remaining = fs.readdirSync(backup, { recursive: true }).sort();
        // Recursive removal can fail after deleting entries. The complete bundle remains live in that case.
        if (remaining.length !== backupEntries.length || remaining.some((entry, index) => entry !== backupEntries[index])) {
          throw new Error('Backup cleanup removed files before failing. The new plugin is installed in full.');
        }
        fs.renameSync(target, staging);
      }
      if (movedData) fs.renameSync(stagingData, backupData);
      if (backedUp) fs.renameSync(backup, target);
      fs.rmSync(staging, { recursive: true, force: true });
    } catch (rollbackError) {
      throw new AggregateError([err, rollbackError], `Deployment rollback failed: ${rollbackError.message}`);
    }
    throw err;
  }
}

try {
  if (!fs.statSync(path.join(STAGE_PLUGIN, 'plugin.json'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('build-plugin/plugin.json not found. Run `npm run build` first.');
  }
  if (target === path.parse(target).root) throw new Error('The deployment target must be a plugin directory');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(lock);
  try {
    replacePlugin();
  } finally {
    fs.rmdirSync(lock);
  }
  console.log(`[ai-hub] Deployed Antigravity plugin -> ${target}`);
} catch (err) {
  console.error(`[ai-hub] ${err.message}`);
  process.exitCode = 1;
}
