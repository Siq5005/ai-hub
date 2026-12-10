#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { getAdapterDescriptors, PERSONA_PRESETS } from './adapters.mjs';
import { loadConfig, probeAllClis, resolveDataDir, saveConfig } from './config.mjs';
import { HubDatabase, SessionInputError, TERMINAL_JOB_STATES, USAGE_WINDOWS } from './db.mjs';
import { createDispatcher, DispatchError } from './dispatch.mjs';
import { startHttpServer } from './http-server.mjs';
import { canonicalizeDataDir, PROTOCOL_VERSION, SOCKET_UNAVAILABLE_EXIT, startIpcServer } from './ipc.mjs';
import { killRun } from './runners.mjs';
import { isValidSessionId } from './security.mjs';

const TURN_MODES = ['chat', 'inspect', 'plan', 'exec', 'review', 'blind_plan', 'blind_review'];
const DEFAULT_BLIND_TARGETS = ['codex', 'dsh'];

function turnOptions(input, conversation, cliTargets) {
  const { mode = 'chat', targets, resume = true, use_worktree = false, high_risk = false } = input;
  if (!TURN_MODES.includes(mode)) throw new SessionInputError('Invalid turn mode');
  const blind = mode.startsWith('blind_');
  for (const [key, value] of Object.entries({ resume, use_worktree, high_risk })) {
    if (typeof value !== 'boolean') throw new SessionInputError(key + ' must be a boolean');
  }
  if (targets !== undefined) {
    if (blind && Array.isArray(targets) && targets.length < 2) {
      throw new SessionInputError('Double-blind mode requires at least 2 distinct CLI adapter targets');
    }
    if (!Array.isArray(targets) || !targets.length || targets.some((target) => !cliTargets.has(target)) ||
        new Set(targets).size !== targets.length) {
      throw new SessionInputError('targets must contain distinct enabled CLI adapter IDs');
    }
  }
  const mentions = new Set([...input.prompt.matchAll(/(?<![\w@-])@([a-z][a-z0-9_-]*)(?![\w-])/gi)]
    .map((match) => match[1].toLowerCase()));
  const inferred = [...cliTargets.keys()].filter((target) => mentions.has(target) || mentions.has('all'));
  const lead = cliTargets.has(conversation.lead_adapter_id) ? conversation.lead_adapter_id : 'codex';
  const selected = targets ?? (blind
    ? (inferred.length >= 2 ? inferred : DEFAULT_BLIND_TARGETS)
    : (inferred.length ? inferred : [lead]));
  const adapterMode = blind ? mode.slice('blind_'.length) : mode === 'chat' ? 'plan' : mode;
  for (const target of selected) {
    if (jobAction(target, mode) === 'adapter_run' && !cliTargets.get(target).capabilities.includes(adapterMode)) {
      throw new SessionInputError(`Adapter ${target} does not support mode ${adapterMode}`);
    }
  }
  return {
    options: { mode, targets: selected, explicitTargets: targets !== undefined, resume, use_worktree, high_risk },
    adapterMode, blind,
  };
}

function jobAction(target, mode) {
  if (target === 'dsh') return 'dsh_inspect';
  if (target !== 'codex') return 'adapter_run';
  if (mode === 'review' || mode === 'blind_review') return 'codex_review';
  if (['inspect', 'plan', 'blind_plan'].includes(mode)) return 'codex_plan';
  return 'codex_exec';
}

export function getDashboardHtmlPath() {
  const candidates = [
    process.env.AI_HUB_APP_HTML,
    fileURLToPath(new URL('./dashboard.html', import.meta.url)),
    fileURLToPath(new URL('../dist/dashboard.html', import.meta.url)),
  ];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) ?? null;
}

export async function startCore({ dataDir, httpPort, useSocket = true }) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const canonicalDataDir = canonicalizeDataDir(dataDir);
  let config = loadConfig(canonicalDataDir);
  if (httpPort !== undefined) config = { ...config, httpPort };
  const db = new HubDatabase(canonicalDataDir, { persona: config.persona, primaryOnly: true });
  if (!db.isPrimaryOwner) {
    db.close();
    return null;
  }

  const pendingRuns = new Map();
  const pendingJobs = new Set();
  const jobsByRun = new Map();
  const waiters = new Map();
  const controller = new AbortController();
  let ipc;
  let http;
  let httpError;
  let closing;

  const httpAddress = () => ({
    httpPort: http?.port ?? null,
    httpUrl: http?.port ? `http://127.0.0.1:${http.port}` : null,
  });
  const hello = () => ({ protocolVersion: PROTOCOL_VERSION, canonicalDataDir, pid: process.pid,
    ...httpAddress(), httpError });

  const getAdapters = () => ({
    adapters: getAdapterDescriptors(config, probeAllClis(config)),
    personaPresets: PERSONA_PRESETS,
  });
  const snapshot = () => {
    const clis = probeAllClis(config);
    return {
      ...db.getDashboardState(),
      config,
      clis,
      adapters: getAdapterDescriptors(config, clis),
      personaPresets: PERSONA_PRESETS,
      // Preserve the dashboard's existing snapshot shape in IPC-only mode.
      httpUrl: httpAddress().httpUrl ?? `http://127.0.0.1:${config.httpPort}`,
      dataDir: canonicalDataDir,
    };
  };

  const runDispatcher = createDispatcher({ db, getConfig: () => config });
  const dispatch = (kind, args, options) => {
    if (controller.signal.aborted) throw new DispatchError('AI Hub core is shutting down', 503);
    const task = runDispatcher(kind, args, options);
    if (task.run) {
      pendingRuns.set(task.run.id, task.promise);
      const remove = () => pendingRuns.delete(task.run.id);
      task.promise.then(remove, remove);
    }
    return task;
  };

  const jobEvent = (job, type, payload, logId) => db.appendConversationEvent({
    conversation_id: job.conversation_id, turn_id: job.turn_id, job_id: job.id,
    run_id: job.run_id, type, payload, log_id: logId,
  });
  const onRunLog = ({ runId, id, stream, line }) => {
    const binding = jobsByRun.get(runId);
    if (binding) jobEvent(binding.job, 'log.append', { log_id: id, stream, preview: line.slice(0, 500) }, id);
  };
  const reportUsage = (binding, run) => {
    if (run.usage_state !== 'reported') return;
    const totals = { tokens_in: run.tokens_in, tokens_out: run.tokens_out };
    if (binding.usage?.tokens_in === totals.tokens_in && binding.usage?.tokens_out === totals.tokens_out) return;
    jobEvent(binding.job, 'usage.reported', totals);
    binding.usage = totals;
  };
  const onStateChanged = ({ reason, runId }) => {
    if (reason !== 'tokens_updated' || !jobsByRun.has(runId)) return;
    reportUsage(jobsByRun.get(runId), db.getRun(runId));
  };
  let backfill;
  let delayedBackfill;
  const rawBackfillDelay = Number(process.env.AI_HUB_BACKFILL_DELAY_MS);
  const delayedBackfillMs = Number.isFinite(rawBackfillDelay) && rawBackfillDelay >= 0 ? rawBackfillDelay : 5500;
  function scheduleDelayedBackfill() {
    if (controller.signal.aborted) return;
    if (delayedBackfill) clearTimeout(delayedBackfill);
    delayedBackfill = setTimeout(() => {
      delayedBackfill = null;
      if (controller.signal.aborted) return;
      try {
        db.backfillHistoricalUsage();
      } catch (err) {
        process.stderr.write(`[ai-hub] Delayed usage backfill failed: ${err.message}\n`);
      }
    }, delayedBackfillMs);
    delayedBackfill.unref?.();
  }

  const onRunFinished = (run) => {
    const binding = jobsByRun.get(run.id);
    if (binding) {
      reportUsage(binding, run);
      const session = isValidSessionId(run.thread_id) ? binding.session : undefined;
      db.finishAgentJob(binding.job.id, { run, session });
      jobsByRun.delete(run.id);
    }
    if (run.usage_state === 'unknown' && run.execution_kind !== 'demo'
        && (run.agent_id === 'antigravity' || run.agent_id === 'dsh')) {
      scheduleDelayedBackfill();
    }
    for (const resolve of waiters.get(run.id) ?? []) resolve(run);
    ipc?.notify('run_finished', run);
  };

  function submitTurn(input, source = 'mcp') {
    if (!input || typeof input.conversation_id !== 'string' || !input.conversation_id.trim() ||
        typeof input.prompt !== 'string' || !input.prompt.trim()) {
      throw new SessionInputError('conversation_id and prompt must be non-empty strings');
    }
    const conversation = db.getConversationRecord(input.conversation_id);
    if (!conversation) throw new SessionInputError('Conversation not found', 404);
    const workspace = db.getWorkspace(conversation.workspace_id);
    if (!workspace) throw new SessionInputError('Workspace not found', 404);
    const { profile_key } = JSON.parse(conversation.lead_config_json);
    const cliTargets = new Map(getAdapterDescriptors(config)
      .filter(({ kind, enabled }) => kind === 'cli' && enabled !== false).map((adapter) => [adapter.id, adapter]));
    const { options, adapterMode, blind } = turnOptions(input, conversation, cliTargets);
    const { mode } = options;
    const jobs = options.targets.map((target) => ({
      agent_id: target, adapter_id: target, action: jobAction(target, mode),
      role: blind ? 'blind' : target === conversation.lead_adapter_id ? 'lead' : 'worker',
    }));
    const result = db.submitTurn(input, { jobs, options });
    if (result.duplicate) return result;
    result.jobs = result.jobs.map((job) => {
      const session = cliTargets.get(job.adapter_id)?.supportsResume && !blind ? {
        conversation_id: conversation.id, workspace_id: conversation.workspace_id, agent_slot: job.role,
        adapter_id: job.adapter_id, profile_key: typeof profile_key === 'string' ? profile_key : '',
        permission_level: job.action === 'codex_exec' || (job.action === 'adapter_run' && adapterMode === 'exec')
          ? 'workspace-write' : 'read-only',
      } : undefined;
      try {
        const existing = session && options.resume ? db.getAdapterSession(session) : null;
        const resumeId = existing?.status === 'active' && isValidSessionId(existing.native_session_id)
          ? existing.native_session_id : undefined;
        const task = dispatch(job.action, {
          adapter_id: job.adapter_id, mode: adapterMode,
          prompt: input.prompt, workdir: workspace.root_path, blind_mode: blind, high_risk: options.high_risk,
          use_worktree: options.use_worktree, check_type: mode === 'review' || mode === 'blind_review' ? 'review' : 'scout',
          resume_session_id: resumeId,
        }, {
          source,
          onRunCreated: (run) => {
            jobsByRun.set(run.id, { job: db.startAgentJob(job.id, run), session });
          },
        });
        const pending = task.promise.then(
          (run) => {
            if (!TERMINAL_JOB_STATES.includes(db.getAgentJob(job.id).status)) db.finishAgentJob(job.id, { run });
          },
          (err) => db.finishAgentJob(job.id, { summary: err.message }),
        );
        pendingJobs.add(pending);
        const remove = () => pendingJobs.delete(pending);
        pending.then(remove, (err) => { remove(); reportError(err); });
      } catch (err) {
        return db.finishAgentJob(job.id, { summary: err.message });
      }
      return db.getAgentJob(job.id);
    });
    return { ...result, turn: db.getTurn(result.turn.id) };
  }

  function waitRun(runId, signal) {
    if (typeof runId !== 'string' || !runId) throw new DispatchError('run_id is required');
    signal.throwIfAborted();
    const run = db.getRun(runId);
    if (!run || run.status !== 'running') return run;
    return new Promise((resolve, reject) => {
      const waiting = waiters.get(runId) ?? new Set();
      const cleanup = () => {
        waiting.delete(onFinished);
        if (!waiting.size) waiters.delete(runId);
        signal.removeEventListener('abort', onAbort);
      };
      const onFinished = (result) => {
        cleanup();
        resolve(result);
      };
      const onAbort = () => {
        cleanup();
        reject(signal.reason);
      };
      waiting.add(onFinished);
      waiters.set(runId, waiting);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function cancelJob(id, signal = controller.signal) {
    if (typeof id !== 'string' || !id) throw new SessionInputError('id is required');
    const job = db.getAgentJob(id);
    if (!job) throw new SessionInputError('Job not found', 404);
    if (TERMINAL_JOB_STATES.includes(job.status)) return job;
    if (job.run_id && killRun(db, job.run_id).killed) await waitRun(job.run_id, signal);
    return db.cancelAgentJob(id);
  }

  const methods = new Map([
    ['core.hello', hello],
    ['core.createBootstrapToken', () => {
      if (!http?.port) throw new DispatchError(httpError || 'HTTP is unavailable', 503);
      return http.createBootstrapToken();
    }],
    ['core.getSnapshot', snapshot],
    ['core.getSummary', snapshot],
    ['core.getUsage', (args) => {
      if (args.window !== undefined && !USAGE_WINDOWS.includes(args.window)) throw new DispatchError('Invalid usage window');
      return db.getUsageReport(args);
    }],
    ['core.backfillUsage', () => ({ ...db.backfillHistoricalUsage(), snapshot: snapshot() })],
    ['core.getAdapters', getAdapters],
    ['core.syncAgentStatus', (args) => {
      for (const field of ['tokens_in', 'tokens_out']) {
        const value = args[field];
        if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
          throw new DispatchError(`${field} must be a non-negative integer`);
        }
      }
      return db.syncOrchestratorStatus({
        status: args.status, currentTask: args.current_task, modelLabel: args.model_label,
        notes: args.notes, workdir: args.workdir, tokensIn: args.tokens_in, tokensOut: args.tokens_out,
      });
    }],
    ['core.dispatch', async ({ kind, args, allowEmptyPrompt, source, waitMs = 0 }, signal) => {
      if (!Number.isFinite(waitMs) || waitMs < 0 || waitMs > 120000) throw new DispatchError('Invalid dispatch waitMs');
      const { run, promise } = dispatch(kind, args, { allowEmptyPrompt, source });
      if (source === 'app') {
        promise.catch(() => {});
        return { run, ...httpAddress(), snapshot: snapshot() };
      }
      if (!run) return { result: await promise, ...httpAddress() };
      if (!waitMs) return { run, ...httpAddress() };
      const timer = new AbortController();
      const timerSignal = AbortSignal.any([signal, timer.signal]);
      try {
        const result = await Promise.race([promise, delay(waitMs, undefined, { signal: timerSignal })]);
        return { run, result, ...httpAddress() };
      } finally {
        timer.abort();
      }
    }],
    ['core.waitRun', ({ run_id }, signal) => waitRun(run_id, signal)],
    ['core.killRun', ({ run_id }) => {
      const result = killRun(db, run_id);
      return { ...result, ...snapshot() };
    }],
    ['core.getRunDetail', ({ run_id }) => db.getRunDetail(run_id)],
    ['core.clearHistory', () => {
      db.clearHistory();
      return snapshot();
    }],
    ['core.upsertContract', (args) => db.upsertContract(args)],
    ['core.listContracts', (args) => db.listContracts(args)],
    ['core.getContract', ({ id }) => db.getContract(id)],
    ['core.updateConfig', (args) => {
      config = saveConfig(canonicalDataDir, args);
      if (args.persona !== undefined) db.syncPersona(config.persona, { force: true });
      db.syncModelLabels(config);
      db.emit('state_changed', { reason: 'config_updated' });
      return snapshot();
    }],
    ['core.upsertWorkspace', (args) => db.upsertWorkspace(args)],
    ['core.listWorkspaces', () => db.listWorkspaces()],
    ['core.createConversation', (args) => db.createConversation(args)],
    ['core.listConversations', (args) => db.listConversations(args)],
    ['core.getConversation', ({ id }) => db.getConversation(id)],
    ['core.updateConversation', ({ id, ...changes }) => db.updateConversation(id, changes)],
    ['core.submitTurn', (args) => submitTurn(args)],
    ['core.cancelJob', ({ id }) => cancelJob(id)],
    ['core.listConversationEvents', ({ conversation_id, afterSeq, limit }) =>
      db.listConversationEvents(conversation_id, { afterSeq, limit })],
    ['core.shutdown', () => {
      setImmediate(() => close().catch(reportError));
      return { shuttingDown: true };
    }],
  ]);

  function request(method, params = {}, signal = controller.signal) {
    const handler = methods.get(method);
    if (!handler) throw Object.assign(new Error(`Unknown core method: ${method}`), { rpcCode: -32601 });
    controller.signal.throwIfAborted();
    return handler(params, signal === controller.signal ? signal : AbortSignal.any([controller.signal, signal]));
  }

  function close() {
    closing ??= (async () => {
      controller.abort();
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      const transports = Promise.allSettled([ipc?.close(), http?.close()]);
      cancelBackfill();
      try {
        for (const runId of pendingRuns.keys()) killRun(db, runId);
        await Promise.allSettled(pendingRuns.values());
        await Promise.allSettled(pendingJobs);
        const results = await transports;
        for (const result of results) {
          if (result.status === 'rejected') throw result.reason;
        }
      } finally {
        db.close();
      }
    })();
    return closing;
  }

  function onSignal() {
    close().catch(reportError);
  }

  const cancelBackfill = () => {
    clearImmediate(backfill);
    if (delayedBackfill) {
      clearTimeout(delayedBackfill);
      delayedBackfill = null;
    }
  };
  try {
    db.syncModelLabels(config);
    db.recoverAgentJobs();
    db.on('run_log', onRunLog);
    db.on('state_changed', onStateChanged);
    db.on('run_finished', onRunFinished);
    if (config.enableHttpServer) {
      http = await startHttpServer({
        db, dataDir: canonicalDataDir, getConfig: () => config, setConfig: (updated) => { config = updated; },
        getDashboardHtmlPath, dispatch, cancelJob, submitTurn: (input) => submitTurn(input, 'http'),
      });
      httpError = http.error;
    } else {
      httpError = 'HTTP is disabled in config.json (enableHttpServer is false). Enable it and restart the AI Hub core.';
    }
    if (!http?.port) fs.rmSync(path.join(canonicalDataDir, 'hub-auth.json'), { force: true });
    if (useSocket) ipc = await startIpcServer(canonicalDataDir, request);
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    backfill = setImmediate(() => {
      try {
        db.backfillHistoricalUsage();
      } catch (err) {
        process.stderr.write(`[ai-hub] Usage backfill failed: ${err.message}\n`);
      }
    });
    return { request, close, hello: hello() };
  } catch (err) {
    await close();
    throw err;
  }
}

function reportError(err) {
  process.stderr.write(`[ai-hub core] ${err.message}\n`);
  process.exitCode = ['EPERM', 'EACCES', 'EAFNOSUPPORT', 'ENOTSUP'].includes(err.code) && err.syscall === 'listen'
    ? SOCKET_UNAVAILABLE_EXIT : 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const port = process.argv.find((arg) => arg.startsWith('--port='));
  startCore({ dataDir: resolveDataDir(), httpPort: port && Number(port.slice('--port='.length)) }).catch(reportError);
}
