import { DEFAULT_CONFIG } from './config.mjs';
import { resolveWorkdir, runCodex, runCodexReview, runDshInspect, validateExtraArgs } from './runners.mjs';

const runners = new Map([
  ['dsh_inspect', runDshInspect],
  ['codex_plan', runCodex],
  ['codex_exec', runCodex],
  ['codex_review', runCodexReview],
]);

export const DISPATCH_KINDS = [...runners.keys()];

export class DispatchError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function createDispatcher({ db, getConfig }) {
  const active = { codex: 0, dsh: 0 };
  const writeLocks = new Set();

  return function dispatch(kind, args, { allowEmptyPrompt = false, source = 'mcp', onRunCreated } = {}) {
    const runner = runners.get(kind);
    if (!runner) throw new DispatchError(`未知派单类型（kind）：${typeof kind === 'string' ? kind : '(缺失或非字符串)'}`);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new DispatchError('派单参数必须是对象');
    if (args.prompt !== undefined && typeof args.prompt !== 'string') throw new DispatchError('prompt 必须是字符串');
    const prompt = args.prompt?.trim() || '';
    if (!prompt && !allowEmptyPrompt) throw new DispatchError('prompt is required');
    if (args.title != null && typeof args.title !== 'string') throw new DispatchError('title 必须是字符串');

    const cli = kind === 'dsh_inspect' ? 'dsh' : 'codex';
    const config = getConfig();
    let workdir;
    try {
      workdir = resolveWorkdir(args.workdir);
      validateExtraArgs(cli, config[cli].extraArgs);
    } catch (err) {
      throw new DispatchError(err.message);
    }

    const useWorktree = (args.useWorktree ?? args.use_worktree) === true;
    const needsWriteLock = kind === 'codex_exec' && !useWorktree;
    if (needsWriteLock && writeLocks.has(workdir)) {
      throw new DispatchError(`工作目录已有 Codex 写任务运行：${workdir}。请等待任务结束或使用 worktree。`, 409);
    }
    const limit = config.concurrency?.[cli] ?? DEFAULT_CONFIG.concurrency[cli];
    if (active[cli] >= limit) {
      const label = cli === 'codex' ? 'Codex' : 'DSH';
      throw new DispatchError(`${label} 并发任务已达上限（${limit}），请等待现有任务结束。`, 409);
    }

    active[cli] += 1;
    if (needsWriteLock) writeLocks.add(workdir);
    let run;
    const promise = runner({
      db,
      config,
      source,
      mode: kind === 'codex_plan' ? 'plan' : 'exec',
      prompt,
      workdir,
      title: args.title,
      targetPaths: args.targetPaths ?? args.target_paths,
      checkType: args.checkType ?? args.check_type,
      timeoutSec: args.timeoutSec ?? args.timeout_sec,
      contractPath: args.contractPath ?? args.contract_path,
      testCmd: args.testCmd ?? args.test_cmd,
      resumeSessionId: args.resumeSessionId ?? args.resume_session_id,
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
      active[cli] -= 1;
      if (needsWriteLock) writeLocks.delete(workdir);
    });

    return { run, promise };
  };
}
