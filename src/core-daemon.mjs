#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { getAdapterDescriptors, PERSONA_PRESETS } from './adapters.mjs';
import { loadConfig, probeAllClis, resolveDataDir, saveConfig } from './config.mjs';
import { HubDatabase, SessionInputError, USAGE_WINDOWS } from './db.mjs';
import { createDispatcher, DispatchError } from './dispatch.mjs';
import { startHttpServer } from './http-server.mjs';
import { canonicalizeDataDir, PROTOCOL_VERSION, SOCKET_UNAVAILABLE_EXIT, startIpcServer } from './ipc.mjs';
import { killRun } from './runners.mjs';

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

  const onRunFinished = (run) => {
    for (const resolve of waiters.get(run.id) ?? []) resolve(run);
    ipc?.notify('run_finished', run);
  };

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
    if (['succeeded', 'failed', 'timeout', 'cancelled'].includes(job.status)) return job;
    if (job.run_id && killRun(db, job.run_id).killed) await waitRun(job.run_id, signal);
    return db.cancelAgentJob(id);
  }

  const methods = new Map([
    ['core.hello', hello],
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
    ['core.submitTurn', (args) => db.submitTurn(args)],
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
      db.off('run_finished', onRunFinished);
      cancelBackfill();
      try {
        for (const runId of pendingRuns.keys()) killRun(db, runId);
        await Promise.allSettled(pendingRuns.values());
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

  let backfill;
  const cancelBackfill = () => clearImmediate(backfill);
  try {
    db.syncModelLabels(config);
    db.on('run_finished', onRunFinished);
    if (config.enableHttpServer) {
      http = await startHttpServer({
        db, dataDir: canonicalDataDir, getConfig: () => config, setConfig: (updated) => { config = updated; },
        getDashboardHtmlPath, dispatch, cancelJob,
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
