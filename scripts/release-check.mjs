import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGIN_DIST_FILES } from './build.mjs';
import { APP_VERSION } from '../src/version.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const requiredFiles = ['.gitignore', 'LICENSE', 'config.example.json', 'README.md'];
const ignoredDirs = new Set(['node_modules', 'dist', 'build-plugin', '.git']);
const scanRoots = [
  'src', 'plugin', 'scripts', 'test', 'package.json', 'package-lock.json',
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
  for (const file of ['package.json', 'plugin/plugin.json']) {
    const { version } = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    if (version !== APP_VERSION) problems.push(`${file}: version must equal APP_VERSION (${APP_VERSION})`);
  }
  for (const file of requiredFiles) {
    if (!fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()) {
      problems.push(`${file}: required release file is missing`);
    }
  }
  for (const file of scanRoots) scan(file, problems);
  for (const file of PLUGIN_DIST_FILES) {
    const artifact = path.join('build-plugin', 'dist', file);
    if (!fs.statSync(path.join(root, artifact), { throwIfNoEntry: false })?.isFile()) {
      problems.push(`${artifact}: build artifact is missing`);
    }
  }
  if (problems.length) throw new Error(problems.join('\n'));
  console.log(`[ai-hub] Release checks passed for v${APP_VERSION}.`);
} catch (err) {
  console.error(`[ai-hub] Release check failed\n${err.message}`);
  process.exitCode = 1;
}
