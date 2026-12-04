import { ADAPTER_REGISTRY } from './adapters.mjs';

const safeEnvKeys = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'COLORTERM', 'LANG', 'LC_ALL', 'LC_CTYPE',
  'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
]);

export function buildSafeChildEnv(runnerType, extraPath) {
  const prefixes = Object.hasOwn(ADAPTER_REGISTRY, runnerType) ? ADAPTER_REGISTRY[runnerType].envAllowPrefixes : [];
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => safeEnvKeys.has(key) || prefixes.some((prefix) => key.startsWith(prefix))));
  if (extraPath !== undefined) env.PATH = extraPath;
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

export function validateExtraArgs(cli, extraArgs = []) {
  if (!Array.isArray(extraArgs) || extraArgs.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) {
    throw new Error(`${cli}.extraArgs 必须是有效的字符串数组`);
  }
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
