export const PERSONA_PRESETS = {
  default: {
    antigravity: { name: 'Lead Orchestrator', role: 'Orchestration + Frontend', icon: '🎯' },
    codex: { name: 'Codex Worker', role: 'Backend Planning / Exec / L2 Review', icon: '⚙️' },
    dsh: { name: 'DSH Inspector', role: 'Read-Only L1 Scout & Audit', icon: '🔍' },
  },
  'neon-trio': {
    antigravity: { name: '氖基米', role: '总控调度 + 前端主力', icon: '🐱' },
    codex: { name: '大肥龙', role: '后端规划/执行 + L2 终审', icon: '🐉' },
    dsh: { name: '大肥鱼', role: 'L1 只读质检与战前侦察', icon: '🐳' },
  },
};

export const ADAPTER_REGISTRY = {
  antigravity: {
    id: 'antigravity',
    kind: 'host',
    capabilities: ['orchestration', 'frontend', 'agy_plan', 'agy_review'],
    sandbox: 'host-managed',
    envAllowPrefixes: [],
    usageSource: 'antigravity_transcript',
  },
  codex: {
    id: 'codex',
    kind: 'cli',
    capabilities: ['codex_plan', 'codex_exec', 'codex_review'],
    sandbox: 'read-only / workspace-write',
    envAllowPrefixes: ['CODEX_', 'OPENAI_'],
    usageSource: 'codex_jsonl',
  },
  dsh: {
    id: 'dsh',
    kind: 'cli',
    capabilities: ['dsh_inspect'],
    sandbox: 'read-only (profile + Git guard)',
    envAllowPrefixes: ['DSH_', 'DEEPSEEK_'],
    usageSource: 'dsh_session',
  },
  claude: {
    id: 'claude',
    name: 'Claude Code',
    kind: 'cli',
    capabilities: ['inspect', 'plan', 'exec', 'review', 'resume'],
    sandbox: 'permission-mode',
    envAllowPrefixes: ['ANTHROPIC_', 'CLAUDE_'],
    usageSource: 'stream-json',
    supportsResume: true,
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini CLI',
    kind: 'cli',
    capabilities: ['inspect', 'plan', 'exec', 'review'],
    sandbox: 'cli-sandbox',
    envAllowPrefixes: ['GEMINI_', 'GOOGLE_'],
    usageSource: 'stream-json',
    supportsResume: false,
  },
};

export const ADAPTER_MODES = Object.freeze(['inspect', 'plan', 'exec', 'review']);
export const CLI_DEFAULTS = {
  claude: { bin: 'claude', modelLabel: 'Claude Code', timeoutSec: 900, extraArgs: [], enabled: true },
  gemini: { bin: 'gemini', modelLabel: 'Gemini CLI', timeoutSec: 900, extraArgs: [], enabled: true },
};

const controlChars = /[\x00-\x1f\x7f-\x9f]/;
const reservedPrefixes = ['LD_', 'DYLD_', 'NODE_', 'PATH_', 'HOME_', 'SHELL_', 'SSH_', 'AWS_', 'GITHUB_',
  'GH_', 'NPM_', 'PYTHON_', 'PIP_', 'GIT_'];

export function isSafeEnvPrefix(prefix) {
  return typeof prefix === 'string' && /^[A-Z][A-Z0-9_]{1,31}_$/.test(prefix) &&
    !reservedPrefixes.some((reserved) => prefix.startsWith(reserved));
}

export function validateCustomAdapters(customAdapters = []) {
  if (!Array.isArray(customAdapters) || customAdapters.length > 12) {
    throw new Error('customAdapters must be an array with at most 12 entries');
  }
  const ids = new Set([...Object.keys(ADAPTER_REGISTRY), 'all']);
  return Array.from(customAdapters, (entry, index) => {
    const field = `customAdapters[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`${field} must be an object`);
    const { id, bin, name = id, modelLabel = name, capabilities = ['inspect', 'plan', 'exec'],
      readOnlyArgs = [], execArgs = [], envAllowPrefixes = [], timeoutSec = 900, enabled = true } = entry;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{1,23}$/.test(id) || ids.has(id)) {
      throw new Error(`${field}.id is invalid, reserved or duplicated`);
    }
    ids.add(id);
    if (typeof bin !== 'string' || !bin || /\s/.test(bin) || controlChars.test(bin)) {
      throw new Error(`${field}.bin must be a non-empty executable name or path without whitespace or control characters`);
    }
    for (const [key, args] of Object.entries({ readOnlyArgs, execArgs })) {
      if (!Array.isArray(args) || args.length > 32 ||
          Array.from(args).some((arg) => typeof arg !== 'string' || controlChars.test(arg))) {
        throw new Error(`${field}.${key} must contain at most 32 strings without control characters`);
      }
    }
    if (!Array.isArray(capabilities) || Array.from(capabilities).some((mode) => !ADAPTER_MODES.includes(mode))) {
      throw new Error(`${field}.capabilities must contain only inspect, plan, exec or review`);
    }
    if (!Array.isArray(envAllowPrefixes) || Array.from(envAllowPrefixes).some((prefix) => !isSafeEnvPrefix(prefix))) {
      throw new Error(`${field}.envAllowPrefixes contains an invalid or reserved prefix`);
    }
    for (const [key, value] of Object.entries({ name, modelLabel })) {
      if (typeof value !== 'string' || !value.trim() || controlChars.test(value)) {
        throw new Error(`${field}.${key} must be a non-empty string without control characters`);
      }
    }
    if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) throw new Error(`${field}.timeoutSec must be positive`);
    if (typeof enabled !== 'boolean') throw new Error(`${field}.enabled must be a boolean`);
    return { id, name, bin, modelLabel, capabilities: [...new Set(capabilities)], readOnlyArgs: [...readOnlyArgs],
      execArgs: [...execArgs], envAllowPrefixes: [...new Set(envAllowPrefixes)], timeoutSec, enabled };
  });
}

export function getAdapterDescriptors(config, clis) {
  const builtins = Object.values(ADAPTER_REGISTRY).map((adapter) => {
    const { id } = adapter;
    const settings = config?.[id] ?? {};
    const defaults = CLI_DEFAULTS[id];
    return {
      name: PERSONA_PRESETS.default[id]?.name, supportsResume: id === 'codex',
      ...adapter,
      bin: settings.bin ?? defaults?.bin ?? (id === 'antigravity' ? 'agy' : id),
      modelLabel: settings.modelLabel ?? defaults?.modelLabel ?? null,
      timeoutSec: settings.execTimeoutSec ?? settings.timeoutSec ?? defaults?.timeoutSec ?? null,
      enabled: settings.enabled !== false, isCustom: false,
    };
  });
  const custom = validateCustomAdapters(config?.customAdapters).map((adapter) => ({
    ...adapter, kind: 'cli', sandbox: 'user-configured', usageSource: null, supportsResume: false, isCustom: true,
  }));
  return [...builtins, ...custom].map((adapter) => {
    const probe = Object.hasOwn(clis ?? {}, adapter.id) ? clis[adapter.id] : undefined;
    const resolvedBin = probe?.resolvedBin ?? probe?.resolvedPath ?? null;
    return { ...adapter, bin: probe?.bin ?? adapter.bin, found: probe?.found ?? false,
      version: probe?.version ?? null, resolvedBin, resolvedPath: resolvedBin,
      modelLabel: probe?.modelLabel ?? adapter.modelLabel };
  });
}

export function getAdapterDescriptor(id, config, clis) {
  return getAdapterDescriptors(config, clis).find((adapter) => adapter.id === id);
}

export function listCliAdapterIds(config) {
  return getAdapterDescriptors(config).filter(({ kind, enabled }) => kind === 'cli' && enabled).map(({ id }) => id);
}

export function getCustomAdapterArgs({ readOnlyArgs, execArgs }, mode) {
  if (mode === 'exec') return execArgs.length ? execArgs : readOnlyArgs;
  if (!readOnlyArgs.length && execArgs.length) {
    throw new Error('Custom adapter has no readOnlyArgs configured for read-only mode');
  }
  return readOnlyArgs;
}
