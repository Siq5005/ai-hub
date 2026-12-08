import { ADAPTER_MODES, getAdapterDescriptor, getCustomAdapterArgs } from './adapters.mjs';
import { DEFAULT_CONFIG } from './config.mjs';
import { resolveWorkdir, runAdapterCli, runCodex, runCodexReview, runDshInspect } from './runners.mjs';
import { isValidSessionId, validateExtraArgs } from './security.mjs';

const runners = new Map([
  ['dsh_inspect', runDshInspect],
  ['codex_plan', runCodex],
  ['codex_exec', runCodex],
  ['codex_review', runCodexReview],
  ['adapter_run', ({ db, config, ...params }) => runAdapterCli(db, config, undefined, params)],
]);

export const DISPATCH_KINDS = [...runners.keys()];

export class DispatchError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function createDispatcher({ db, getConfig }) {
  const active = new Map();
  const writeLocks = new Map();

  return function dispatch(kind, args, { allowEmptyPrompt = false, source = 'mcp', onRunCreated } = {}) {
    const runner = runners.get(kind);
    if (!runner) throw new DispatchError(`未知派单类型（kind）：${typeof kind === 'string' ? kind : '(缺失或非字符串)'}`);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new DispatchError('派单参数必须是对象');
    if (args.prompt !== undefined && typeof args.prompt !== 'string') throw new DispatchError('prompt 必须是字符串');
    const prompt = args.prompt?.trim() || '';
    if (!prompt && !allowEmptyPrompt) throw new DispatchError('prompt is required');
    if (args.title != null && typeof args.title !== 'string') throw new DispatchError('title 必须是字符串');

    const generic = kind === 'adapter_run';
    const cli = generic ? args.adapter_id : kind === 'dsh_inspect' ? 'dsh' : 'codex';
    const config = getConfig();
    const descriptor = generic ? getAdapterDescriptor(cli, config) : undefined;
    const mode = generic ? (args.mode === undefined ? 'plan' : args.mode) : kind === 'codex_plan' ? 'plan' : 'exec';
    const resumeSessionId = args.resumeSessionId !== undefined ? args.resumeSessionId : args.resume_session_id;
    const timeoutSec = args.timeoutSec === undefined ? args.timeout_sec : args.timeoutSec;
    if (generic) {
      if (descriptor?.kind !== 'cli' || !descriptor.enabled) {
        throw new DispatchError('adapter_id must identify an enabled CLI adapter');
      }
      if (cli === 'codex' || cli === 'dsh') throw new DispatchError(`Use the dedicated dispatch kind for ${cli}`);
      if (!ADAPTER_MODES.includes(mode) || !descriptor.capabilities.includes(mode)) {
        throw new DispatchError(`${cli} does not support this mode`);
      }
      if (!prompt || prompt.includes('\0')) throw new DispatchError('prompt is required and must not contain NUL');
      if (resumeSessionId !== undefined && (!descriptor.supportsResume || !isValidSessionId(resumeSessionId))) {
        throw new DispatchError(`Invalid or unsupported resume_session_id for ${cli}`);
      }
      const timeout = timeoutSec === undefined ? descriptor.timeoutSec : timeoutSec;
      if (!Number.isFinite(timeout) || timeout <= 0 || timeout * 1000 > 2 ** 31 - 1) {
        throw new DispatchError('timeout_sec must be a positive number within the timer range');
      }
    }
    let workdir;
    let extraArgs;
    try {
      workdir = resolveWorkdir(args.workdir);
      if (descriptor?.isCustom) getCustomAdapterArgs(descriptor, mode);
      const configuredArgs = descriptor?.isCustom ? undefined : config[cli]?.extraArgs;
      extraArgs = generic && args.extraArgs !== undefined
        ? [...validateExtraArgs(cli, configuredArgs), ...validateExtraArgs(cli, args.extraArgs)]
        : validateExtraArgs(cli, configuredArgs);
    } catch (err) {
      throw new DispatchError(err.message);
    }

    const useWorktree = kind === 'codex_exec' && (args.useWorktree ?? args.use_worktree) === true;
    const needsWriteLock = (kind === 'codex_exec' && !useWorktree) || (generic && mode === 'exec');
    if (needsWriteLock && writeLocks.has(workdir)) {
      throw new DispatchError(`工作目录已有 ${writeLocks.get(workdir)} 写任务运行：${workdir}。请等待任务结束或使用 worktree。`, 409);
    }
    const concurrency = config.concurrency ?? {};
    const limit = (Object.hasOwn(concurrency, cli) ? concurrency[cli] : undefined) ??
      (generic ? 2 : DEFAULT_CONFIG.concurrency[cli]);
    const label = descriptor?.name ?? (cli === 'codex' ? 'Codex' : 'DSH');
    if ((active.get(cli) ?? 0) >= limit) {
      throw new DispatchError(`${label} 并发任务已达上限（${limit}），请等待现有任务结束。`, 409);
    }

    active.set(cli, (active.get(cli) ?? 0) + 1);
    if (needsWriteLock) writeLocks.set(workdir, label);
    let run;
    const promise = runner({
      db,
      config,
      source,
      mode,
      adapterId: cli,
      descriptor,
      extraArgs,
      prompt,
      workdir,
      title: args.title,
      targetPaths: args.targetPaths ?? args.target_paths,
      checkType: args.checkType ?? args.check_type,
      timeoutSec: generic ? timeoutSec : args.timeoutSec ?? args.timeout_sec,
      contractPath: args.contractPath ?? args.contract_path,
      testCmd: args.testCmd ?? args.test_cmd,
      resumeSessionId: generic ? resumeSessionId : args.resumeSessionId ?? args.resume_session_id,
      blindMode: Boolean(args.blindMode ?? args.blind_mode),
      scope: args.scope,
      baseBranch: args.baseBranch ?? args.base_branch,
      commitSha: args.commitSha ?? args.commit_sha,
      highRisk: Boolean(args.highRisk ?? args.high_risk),
      useWorktree,
      onRunCreated: (created) => {
        run = created;
        onRunCreated?.(created);
      },
    }).catch((err) => {
      if (!run) throw err;
      return db.finishRun(run.id, { status: 'failed', exitCode: 1, errorText: err.message, summary: err.message });
    }).finally(() => {
      const remaining = active.get(cli) - 1;
      if (remaining) active.set(cli, remaining);
      else active.delete(cli);
      if (needsWriteLock) writeLocks.delete(workdir);
    });

    return { run, promise };
  };
}
