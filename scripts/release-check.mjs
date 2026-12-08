import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_DASHBOARD_BYTES, PLUGIN_DIST_FILES, REQUIRED_SERVER_FILES } from './build.mjs';
import { APP_VERSION } from '../src/version.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const requiredFiles = ['.gitignore', 'LICENSE', 'config.example.json', 'README.md'];
const ignoredDirs = new Set(['node_modules', 'dist', 'dist-mcp', 'build-plugin', '.git']);
const scanRoots = [
  'bin', 'src', 'web', 'plugin', 'scripts', 'test', 'package.json', 'package-lock.json',
  'README.zh-CN.md', 'CONTRIBUTING.md', ...requiredFiles,
];
const personalPath = /\/(?:Users|home)\/[A-Za-z0-9._-]+\//;
const credential = /(?:Bearer [A-Za-z0-9._-]{16,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|-----(?:BEGIN|END) (?:[A-Z0-9]+ )*PRIVATE KEY-----)/;
const testPemSample = `'${['', 'BEGIN RSA PRIVATE KEY', ''].join('-----')}\\nprivate-material\\n${['', 'END RSA PRIVATE KEY', ''].join('-----')}',`;

function scan(file, problems) {
  const absolute = path.join(root, file);
  const entry = fs.lstatSync(absolute, { throwIfNoEntry: false });
  if (!entry) return;
  if (entry.isDirectory()) {
    for (const child of fs.readdirSync(absolute)) {
      if (!ignoredDirs.has(child)) scan(path.join(file, child), problems);
    }
    return;
  }
  if (!entry.isFile()) {
    problems.push(`${file}: expected a regular source file`);
    return;
  }
  for (const [index, line] of fs.readFileSync(absolute, 'utf8').split('\n').entries()) {
    if (personalPath.test(line)) problems.push(`${file}:${index + 1}: hard-coded personal home path`);
    if (file === path.join('test', 'verify.mjs') && line.trim() === testPemSample) continue;
    if (credential.test(line)) problems.push(`${file}:${index + 1}: potential credential or private key`);
  }
}

try {
  const problems = [];
  for (const file of ['package.json', 'plugin/plugin.json', 'build-plugin/plugin.json']) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) {
      problems.push(`${file}: manifest is missing`);
      continue;
    }
    const { version } = JSON.parse(fs.readFileSync(full, 'utf8'));
    if (version !== APP_VERSION) problems.push(`${file}: version must equal APP_VERSION (${APP_VERSION})`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const cli = path.join(root, 'bin', 'ai-hub.mjs');
  if (pkg.bin?.['ai-hub'] !== './bin/ai-hub.mjs' || !pkg.files?.includes('bin/')
      || !(fs.statSync(cli, { throwIfNoEntry: false })?.mode & 0o111)) {
    problems.push('bin/ai-hub.mjs: executable npm entry point is missing');
  }
  const lockPath = path.join(root, 'package-lock.json');
  const lock = fs.existsSync(lockPath) && JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  if (lock?.version !== APP_VERSION || lock?.packages?.['']?.version !== APP_VERSION) {
    problems.push(`package-lock.json: version must equal APP_VERSION (${APP_VERSION})`);
  }
  const skill = 'plugin/skills/ai-hub-orchestrator/SKILL.md';
  if (!fs.readFileSync(path.join(root, skill), 'utf8').split('\n')
    .some((line) => line.startsWith('# ') && line.includes(`v${APP_VERSION} `))) {
    problems.push(`${skill}: version must equal APP_VERSION (${APP_VERSION})`);
  }
  for (const file of requiredFiles) {
    if (!fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()) {
      problems.push(`${file}: required release file is missing`);
    }
  }
  for (const file of scanRoots) scan(file, problems);
  for (const directory of ['dist', path.join('build-plugin', 'dist')]) {
    for (const file of new Set([...PLUGIN_DIST_FILES, ...REQUIRED_SERVER_FILES])) {
      const artifact = path.join(directory, file);
      const st = fs.statSync(path.join(root, artifact), { throwIfNoEntry: false });
      if (!st?.isFile()) {
        problems.push(`${artifact}: build artifact is missing`);
      } else if (file === 'dashboard.html') {
        if (st.size === 0 || st.size > MAX_DASHBOARD_BYTES) {
          problems.push(`${artifact}: invalid MCP App size (${st.size} bytes)`);
        } else {
          const html = fs.readFileSync(path.join(root, artifact), 'utf8');
          if (!html.includes('<!DOCTYPE html>') || /<script\b[^>]*\bsrc=/i.test(html) || /<link\b[^>]*rel=["']stylesheet["'][^>]*href=/i.test(html)) {
            problems.push(`${artifact}: MCP App HTML must be self-contained without external script/stylesheet links`);
          }
        }
      }
    }
    const spaEntry = path.join(directory, 'web', 'index.html');
    const spaFull = path.join(root, spaEntry);
    if (!fs.statSync(spaFull, { throwIfNoEntry: false })?.isFile()) {
      problems.push(`${spaEntry}: React Web SPA artifact is missing`);
    } else {
      const spaHtml = fs.readFileSync(spaFull, 'utf8');
      for (const match of spaHtml.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/g)) {
        const assetPath = path.join(root, directory, 'web', match[1].replace(/^\/+/, ''));
        if (!fs.statSync(assetPath, { throwIfNoEntry: false })?.isFile()) {
          problems.push(`${directory}/web${match[1]}: referenced SPA asset is missing`);
        }
      }
    }
  }
  const distDash = path.join(root, 'dist', 'dashboard.html');
  const stagedDash = path.join(root, 'build-plugin', 'dist', 'dashboard.html');
  if (fs.existsSync(distDash) && fs.existsSync(stagedDash) && !fs.readFileSync(distDash).equals(fs.readFileSync(stagedDash))) {
    problems.push('build-plugin/dist/dashboard.html: staged MCP App differs from dist/dashboard.html');
  }
  if (problems.length) throw new Error(problems.join('\n'));
  console.log(`[ai-hub] Release checks passed for v${APP_VERSION}.`);
} catch (err) {
  console.error(`[ai-hub] Release check failed\n${err.message}`);
  process.exitCode = 1;
}
