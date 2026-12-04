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
};

export function getAdapterDescriptors(config, clis) {
  const timeouts = { codex: config.codex.execTimeoutSec, dsh: config.dsh.timeoutSec };
  return Object.values(ADAPTER_REGISTRY).map((adapter) => {
    const { id } = adapter;
    const { found = false, version = null, resolvedPath = null, modelLabel = config[id].modelLabel } = clis[id] ?? {};
    return { ...adapter, found, version, resolvedPath, modelLabel, timeoutSec: timeouts[id] ?? null };
  });
}
