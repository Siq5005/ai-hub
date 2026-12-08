import { ADAPTER_REGISTRY, isSafeEnvPrefix } from './adapters.mjs';

const safeEnvKeys = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'COLORTERM', 'LANG', 'LC_ALL', 'LC_CTYPE',
  'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR',
]);

const unsafeEnvKey = /^(?:LD_|DYLD_|NODE_|BASH_ENV$|ENV$)/i;

export function buildSafeChildEnv(agentIdOrDescriptor, extraPrefixes) {
  const registered = typeof agentIdOrDescriptor === 'string' && Object.hasOwn(ADAPTER_REGISTRY, agentIdOrDescriptor)
    ? ADAPTER_REGISTRY[agentIdOrDescriptor].envAllowPrefixes : [];
  const configured = agentIdOrDescriptor?.envAllowPrefixes;
  const prefixes = [...registered, ...(Array.isArray(configured) ? configured.filter(isSafeEnvPrefix) : []),
    ...(Array.isArray(extraPrefixes) ? extraPrefixes.filter(isSafeEnvPrefix) : [])];
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !unsafeEnvKey.test(key) && (safeEnvKeys.has(key) || prefixes.some((prefix) => key.startsWith(prefix)))));
  if (typeof extraPrefixes === 'string') env.PATH = extraPrefixes;
  return env;
}

export function redactSecrets(text) {
  return String(text ?? '')
    .replace(/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g, '[REDACTED]')
    .replace(/Bearer [A-Za-z0-9._-]{16,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}/gi, '[REDACTED]');
}

const protectedFlags = new Set([
  '--', '--sandbox', '--dangerously-bypass-approvals-and-sandbox', '--dangerously-bypass-hook-trust',
  '--dangerously-skip-permissions', '--permission-mode', '--ask-for-approval', '--approve-for-me',
  '--full-auto', '--yolo', '--add-dir', '--cd', '--worktree', '--output-last-message', '--ignore-rules',
  '--ignore-user-config', '--profile', '--enable', '--disable',
]);
const safeConfigKeys = new Set(['model', 'model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity']);
const claudeFlags = new Set([
  '--', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--mcp-config',
  '--strict-mcp-config', '--settings', '--system-prompt', '--append-system-prompt', '--system-prompt-file',
  '--append-system-prompt-file', '--allowedtools', '--allowed-tools', '--disallowedtools', '--disallowed-tools',
  '--tools', '--print', '--permission-mode', '--output-format', '--resume', '--session-id', '--continue',
]);
const geminiFlags = new Set([
  '--', '--prompt', '--prompt-interactive', '--output-format', '--extensions', '--include-directories',
  '--policy', '--yolo', '--approval-mode', '--resume',
]);

export function isValidSessionId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9][\w.-]{0,127}$/.test(id);
}

export function validateExtraArgs(cli, extraArgs = []) {
  const strictFlags = cli === 'claude' ? claudeFlags : cli === 'gemini' ? geminiFlags : null;
  const legacy = cli === 'codex' || cli === 'dsh';
  const invalidChar = legacy ? /\0/ : /[\x00-\x1f\x7f-\x9f]/;
  if (!Array.isArray(extraArgs) || Array.from(extraArgs).some((arg) => typeof arg !== 'string' || invalidChar.test(arg))) {
    throw new Error(`${cli}.extraArgs 必须是有效的字符串数组`);
  }
  if (strictFlags) {
    const shortFlags = cli === 'claude' ? /[pcr]/ : /[pieoyr]/;
    for (const arg of extraArgs) {
      const flag = arg.split('=', 1)[0];
      const normalized = flag.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().replace(/^--no-/, '--');
      if (strictFlags.has(normalized) || (/^-[^-]/.test(flag) && shortFlags.test(flag.slice(1)))) {
        throw new Error(`${cli}.extraArgs 禁止使用越权参数 ${flag}`);
      }
    }
    return extraArgs;
  }
  if (!legacy) return extraArgs;
  for (const [index, arg] of extraArgs.entries()) {
    const flag = arg.split('=', 1)[0];
    if (protectedFlags.has(flag) || /^-[saCop]/.test(flag)) {
      throw new Error(`${cli}.extraArgs 禁止使用越权参数 ${flag}`);
    }
    if (flag === '--config' || arg.startsWith('-c')) {
      const value = arg === flag && (flag === '--config' || flag === '-c')
        ? extraArgs[index + 1]
        : arg.slice(flag === '--config' ? '--config='.length : arg.startsWith('-c=') ? 3 : 2);
      if (!value?.includes('=') || !safeConfigKeys.has(value.split('=', 1)[0].trim())) {
        throw new Error(`${cli}.extraArgs 禁止通过 ${flag === '--config' ? flag : '-c'} 覆盖执行权限配置`);
      }
    }
  }
  return extraArgs;
}
