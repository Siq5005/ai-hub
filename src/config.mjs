import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { PERSONA_PRESETS } from './adapters.mjs';
import { buildSafeChildEnv, redactSecrets, validateExtraArgs } from './security.mjs';

export const DEFAULT_CONFIG = {
  codex: {
    bin: 'codex',
    modelLabel: 'GPT 6.2-sol',
    extraArgs: [],
    planTimeoutSec: 600,
    execTimeoutSec: 1200,
  },
  dsh: {
    bin: 'dsh',
    modelLabel: 'DeepSeek v4.1 Flash',
    profile: 'headless',
    extraArgs: [],
    timeoutSec: 600,
  },
  antigravity: {
    modelLabel: 'Gemini 4 Neon',
  },
  concurrency: { codex: 2, dsh: 4 },
  httpPort: 19889,
  enableHttpServer: true,
  demoMode: false,
  persona: 'default',
  extraPaths: [],
};

const editableSections = ['codex', 'dsh', 'antigravity', 'concurrency'];
const probeTtlMs = 15000;
let probeCache;

export class ConfigError extends Error {}

export function resolveDataDir(argv = process.argv) {
  const flag = argv.find((arg) => arg.startsWith('--data_dir='));
  if (flag) return flag.slice('--data_dir='.length);
  if (process.env.AI_HUB_DATA_DIR) return process.env.AI_HUB_DATA_DIR;
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'ai-hub', 'data');
}

export function readHubAuth(dataDir) {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(dataDir, 'hub-auth.json'), 'utf8'));
    if (validHttpPort(auth.port) && typeof auth.token === 'string' && /^[a-f0-9]{64}$/.test(auth.token)) return auth;
  } catch {
    // The service may not have published its session yet.
  }
  return null;
}

function validHttpPort(port) {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

function validExtraPath(value) {
  return typeof value === 'string' && path.isAbsolute(value) && !/[\x00-\x1f\x7f-\x9f]/.test(value);
}

function validPersona(value) {
  return typeof value === 'string' && Object.hasOwn(PERSONA_PRESETS, value);
}

export function getPlatformExtraPaths(platform = process.platform, extraPaths = []) {
  const home = os.homedir();
  const localBin = path.join(home, '.local', 'bin');
  const defaults = platform === 'darwin' ? [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin',
    '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    localBin,
  ] : [
    localBin,
    '/usr/local/bin',
    path.join(home, '.npm-global', 'bin'),
  ];
  const envPaths = (process.env.AI_HUB_EXTRA_PATHS ?? '').split(path.delimiter);
  return [...new Set([...defaults, ...extraPaths.filter(validExtraPath), ...envPaths.filter(validExtraPath)])];
}

export function getEnhancedPath(extraPaths = []) {
  const extras = getPlatformExtraPaths(process.platform, extraPaths)
    .filter((entry) => !entry.includes(path.delimiter));
  const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const merged = [...new Set([...current, ...extras])];
  return merged.join(path.delimiter);
}

function editableConfig(input) {
  const result = {};
  for (const section of editableSections) {
    const fields = {};
    for (const [key, fallback] of Object.entries(DEFAULT_CONFIG[section])) {
      const value = input?.[section]?.[key];
      if (Array.isArray(fallback)) {
        if (Array.isArray(value) && value.every((arg) => typeof arg === 'string')) fields[key] = value;
      } else if (typeof fallback === 'number') {
        const number = typeof value === 'string' && section !== 'concurrency' ? Number(value) : value;
        if (Number.isFinite(number) && number > 0) {
          fields[key] = section === 'concurrency' ? Math.max(1, Math.floor(number)) : Math.max(30, Math.round(number));
        }
      } else if (typeof value === typeof fallback) {
        fields[key] = value;
      }
    }
    result[section] = fields;
  }
  if (typeof input?.demoMode === 'boolean') result.demoMode = input.demoMode;
  if (validPersona(input?.persona)) result.persona = input.persona;
  if (Array.isArray(input?.extraPaths) && input.extraPaths.every(validExtraPath)) {
    result.extraPaths = [...input.extraPaths];
  }
  return result;
}

function readDiskConfig(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

function mergeConfig(base, patch) {
  const merged = { ...base, ...patch };
  for (const section of editableSections) merged[section] = { ...base[section], ...patch[section] };
  return merged;
}

function demoModeFromEnv() {
  return process.env.AI_HUB_DEMO_MODE === '1' || process.env.AI_HUB_DEMO_MODE === 'true';
}

function withEnvironment(config) {
  const merged = mergeConfig(config, {});
  if (process.env.AI_HUB_CODEX_BIN) merged.codex.bin = process.env.AI_HUB_CODEX_BIN;
  if (process.env.AI_HUB_DSH_BIN) merged.dsh.bin = process.env.AI_HUB_DSH_BIN;
  const envPort = Number(process.env.AI_HUB_HTTP_PORT);
  if (validHttpPort(envPort)) merged.httpPort = envPort;
  if (demoModeFromEnv()) merged.demoMode = true;
  if (validPersona(process.env.AI_HUB_PERSONA)) merged.persona = process.env.AI_HUB_PERSONA;
  return merged;
}

function diskConfig(dataDir) {
  const raw = readDiskConfig(dataDir);
  const base = mergeConfig(DEFAULT_CONFIG, editableConfig(raw));
  if (validHttpPort(raw.httpPort)) base.httpPort = raw.httpPort;
  if (typeof raw.enableHttpServer === 'boolean') base.enableHttpServer = raw.enableHttpServer;
  return base;
}

export function loadConfig(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  return withEnvironment(diskConfig(dataDir));
}

export function saveConfig(dataDir, partial) {
  const patch = editableConfig(partial);
  if (partial?.persona !== undefined && patch.persona === undefined) {
    throw new ConfigError('persona 必须是 default 或 neon-trio');
  }
  if (partial?.extraPaths !== undefined && patch.extraPaths === undefined) {
    throw new ConfigError('extraPaths 必须是由不含控制字符的绝对路径组成的字符串数组');
  }
  if (partial?.httpPort !== undefined) {
    if (!validHttpPort(partial.httpPort)) throw new ConfigError('httpPort 必须是 1024..65535 范围内的整数');
    patch.httpPort = partial.httpPort;
  }
  for (const runner of ['codex', 'dsh']) {
    if (partial?.[runner]?.extraArgs !== undefined && !patch[runner].extraArgs) {
      throw new ConfigError(`${runner}.extraArgs 必须是有效的字符串数组`);
    }
  }
  if (patch.codex.bin === process.env.AI_HUB_CODEX_BIN) delete patch.codex.bin;
  if (patch.dsh.bin === process.env.AI_HUB_DSH_BIN) delete patch.dsh.bin;
  if (patch.demoMode === true && demoModeFromEnv()) delete patch.demoMode;
  if (patch.persona === process.env.AI_HUB_PERSONA) delete patch.persona;
  const next = mergeConfig(diskConfig(dataDir), patch);
  try {
    for (const runner of ['codex', 'dsh']) validateExtraArgs(runner, next[runner].extraArgs);
  } catch (err) {
    throw new ConfigError(err.message);
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const configPath = path.join(dataDir, 'config.json');
  const tempPath = path.join(dataDir, `.config-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tempPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tempPath, configPath);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
  probeCache = undefined;
  return withEnvironment(next);
}

export function probeBinary(bin, enhancedPath = getEnhancedPath()) {
  if (!bin || typeof bin !== 'string') {
    return { found: false, resolvedPath: null, version: null, error: '未配置命令路径' };
  }
  const trimmed = bin.trim();
  const expanded = trimmed.startsWith('~/') ? path.join(os.homedir(), trimmed.slice(2)) : trimmed;
  let resolvedPath = null;

  if (expanded.includes(path.sep)) {
    if (fs.existsSync(expanded)) {
      try {
        fs.accessSync(expanded, fs.constants.X_OK);
        resolvedPath = expanded;
      } catch {
        return { found: false, resolvedPath: expanded, version: null, error: '文件存在但无执行权限' };
      }
    }
  } else {
    // Prefer local Keychain-authenticated headless wrapper (~/.local/bin/dsh-codex) when probing `dsh`
    if (expanded === 'dsh') {
      const keychainWrapper = path.join(os.homedir(), '.local', 'bin', 'dsh-codex');
      if (fs.existsSync(keychainWrapper)) {
        try {
          fs.accessSync(keychainWrapper, fs.constants.X_OK);
          resolvedPath = keychainWrapper;
        } catch {
          // fallback to PATH search
        }
      }
    }
    if (!resolvedPath) {
      const dirs = enhancedPath.split(path.delimiter);
      for (const dir of dirs) {
        const candidate = path.join(dir, expanded);
        if (fs.existsSync(candidate)) {
          try {
            fs.accessSync(candidate, fs.constants.X_OK);
            resolvedPath = candidate;
            break;
          } catch {
            // continue searching
          }
        }
      }
    }
  }

  if (!resolvedPath) {
    return { found: false, resolvedPath: null, version: null, error: `未在 PATH 中找到 "${trimmed}"` };
  }

  let version = null;
  try {
    const out = execFileSync(resolvedPath, ['--version'], {
      timeout: 3000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildSafeChildEnv('probe', enhancedPath),
    });
    version = redactSecrets(out).trim().split('\n')[0].slice(0, 80);
  } catch {
    version = 'available';
  }
  return { found: true, resolvedPath, version, error: null };
}

export function probeAllClis(config, force = false) {
  const enhancedPath = getEnhancedPath(config.extraPaths);
  const key = JSON.stringify([config.codex.bin, config.dsh.bin, config.codex.modelLabel,
    config.dsh.modelLabel, config.antigravity.modelLabel, enhancedPath]);
  if (!force && probeCache?.key === key && Date.now() < probeCache.expiresAt) return probeCache.result;
  const result = {
    codex: {
      bin: config.codex.bin,
      modelLabel: config.codex.modelLabel,
      ...probeBinary(config.codex.bin, enhancedPath),
    },
    dsh: {
      bin: config.dsh.bin,
      modelLabel: config.dsh.modelLabel,
      ...probeBinary(config.dsh.bin, enhancedPath),
    },
    antigravity: {
      bin: 'agy',
      modelLabel: config.antigravity.modelLabel,
      found: true,
      resolvedPath: 'embedded-host',
      version: 'Antigravity Host',
      error: null,
    },
  };
  probeCache = { key, result, expiresAt: Date.now() + probeTtlMs };
  return result;
}
