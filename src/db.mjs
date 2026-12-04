import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { PERSONA_PRESETS } from './adapters.mjs';
import { DEFAULT_CONFIG } from './config.mjs';
import { redactSecrets } from './security.mjs';
import { collectAntigravityUsage, collectDshSessionUsage } from './usage-collectors.mjs';

const usageWindows = new Map([['24h', 1], ['7d', 7], ['30d', 30], ['all', null]]);
export const USAGE_WINDOWS = [...usageWindows.keys()];
export const CONTRACT_KINDS = Object.freeze(['contract', 'decision', 'pitfall', 'guardrail']);
const historicalUsageFilter = `
  execution_kind != 'demo' AND usage_state = 'unknown'
  AND status IN ('succeeded', 'failed', 'timeout', 'cancelled')
  AND agent_id IN ('dsh', 'antigravity') AND started_at > 0 AND finished_at > started_at
`;
const dayMs = 24 * 60 * 60 * 1000;
const busyTimeoutMs = 5000;
const sqliteBusy = 5;
const pemBoundary = /-----(BEGIN|END) (?:[A-Z0-9]+ )*PRIVATE KEY-----/g;

function enableWal(db) {
  const deadline = performance.now() + busyTimeoutMs;
  const retry = new Int32Array(new SharedArrayBuffer(4));
  while (true) {
    try {
      db.exec('PRAGMA journal_mode = WAL');
      return;
    } catch (err) {
      // Concurrent first opens can get SQLITE_BUSY before SQLite invokes its busy handler.
      const remaining = deadline - performance.now();
      if ((err.errcode & 0xff) !== sqliteBusy || remaining <= 0) throw err;
      Atomics.wait(retry, 0, 0, Math.min(25, remaining));
    }
  }
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readLock(lockPath) {
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return undefined;
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

function claimDataLock(lockPath) {
  while (true) {
    let fd;
    try {
      fd = fs.openSync(lockPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const entry = fs.lstatSync(lockPath, { throwIfNoEntry: false });
      if (!entry) continue;
      if (!entry.isFile()) return false;
      const lock = readLock(lockPath);
      if (lock === undefined) continue;
      if (!Number.isSafeInteger(lock?.pid) || lock.pid <= 0) return false;
      try {
        process.kill(lock.pid, 0);
        return false;
      } catch (checkError) {
        if (checkError.code !== 'ESRCH') return false;
      }
      fs.unlinkSync(lockPath);
      continue;
    }
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
      return true;
    } catch (err) {
      fs.unlinkSync(lockPath);
      throw err;
    } finally {
      fs.closeSync(fd);
    }
  }
}

function agentStatusForAction(action) {
  if (action === 'dsh_inspect' || action === 'codex_review' || action === 'agy_review') return 'reviewing';
  if (action === 'codex_plan' || action === 'agy_plan') return 'planning';
  return 'running';
}

export class ConflictError extends Error {
  status = 409;
  code = 'CONFLICT';
}

export class ContractInputError extends Error {
  status = 400;
}

export class HubDatabase extends EventEmitter {
  #releaseLock;
  #openLogPems = new Map();

  constructor(dataDir, { persona = 'default' } = {}) {
    super();
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, 'hub.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    try {
      this.db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
      enableWal(this.db);
      this.initSchema(persona);
    } catch (err) {
      this.close();
      throw err;
    }
  }

  initSchema(persona) {
    // Serialize lock takeover and recovery across all connections to this database.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const lockPath = path.join(this.dataDir, 'hub.lock');
      this.isPrimaryOwner = claimDataLock(lockPath);
      if (this.isPrimaryOwner) {
        this.#releaseLock = () => {
          try {
            if (readLock(lockPath)?.pid === process.pid) fs.unlinkSync(lockPath);
          } catch {
            // A failed cleanup leaves a stale lock for the next owner to recover.
          }
        };
        process.once('exit', this.#releaseLock);
      }
      this.#initSchema(persona);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close() {
    this.db.close();
    if (this.#releaseLock) {
      process.off('exit', this.#releaseLock);
      this.#releaseLock();
      this.#releaseLock = undefined;
    }
  }

  #initSchema(persona) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        model_label TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'idle',
        current_task TEXT DEFAULT '',
        current_run_id TEXT DEFAULT NULL,
        notes TEXT DEFAULT '',
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        action TEXT NOT NULL,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        workdir TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'running',
        started_at INTEGER NOT NULL,
        finished_at INTEGER DEFAULT NULL,
        duration_ms INTEGER DEFAULT 0,
        exit_code INTEGER DEFAULT NULL,
        tokens_in INTEGER DEFAULT 0,
        tokens_out INTEGER DEFAULT 0,
        findings_count INTEGER DEFAULT 0,
        readonly_ok INTEGER DEFAULT 1,
        diff_stat TEXT DEFAULT '',
        summary TEXT DEFAULT '',
        output_text TEXT DEFAULT '',
        error_text TEXT DEFAULT '',
        thread_id TEXT DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS run_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        ts INTEGER NOT NULL,
        stream TEXT NOT NULL,
        line TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_run_logs_run_id ON run_logs(run_id, id);
      CREATE INDEX IF NOT EXISTS idx_runs_started_at ON runs(started_at DESC);

      CREATE TABLE IF NOT EXISTS contracts (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        file_path TEXT DEFAULT '',
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    const now = Date.now();
    this.syncPersona(persona);

    const { user_version: version } = this.db.prepare('PRAGMA user_version').get();
    if (version === 0) {
      const columns = new Set(this.db.prepare('PRAGMA table_info(runs)').all().map(({ name }) => name));
      const newColumns = {
        thread_id: "TEXT DEFAULT ''",
        execution_kind: "TEXT NOT NULL DEFAULT 'cli'",
        usage_state: "TEXT NOT NULL DEFAULT 'unknown'",
        source: "TEXT NOT NULL DEFAULT 'mcp'",
      };
      for (const [name, definition] of Object.entries(newColumns)) {
        if (!columns.has(name)) this.db.exec(`ALTER TABLE runs ADD COLUMN ${name} ${definition}`);
      }
      this.db.exec(`
        UPDATE runs
        SET execution_kind = CASE WHEN agent_id = 'antigravity' THEN 'host' ELSE 'legacy_unknown' END,
            usage_state = CASE WHEN tokens_in > 0 OR tokens_out > 0 THEN 'reported' ELSE 'unknown' END;
        PRAGMA user_version = 1;
      `);
    }

    if (version < 2) this.#migrateContractRevisions();

    if (!this.isPrimaryOwner) return;
    // Recover any stale running tasks from a previous crash
    this.db.prepare(`
      UPDATE runs
      SET status = 'failed', finished_at = ?, duration_ms = max(0, ? - started_at),
          error_text = '服务重启，前次未完成任务已中止'
      WHERE status = 'running'
    `).run(now, now);
    this.db.prepare(`
      UPDATE agents
      SET status = 'idle', current_run_id = NULL, updated_at = ?
      WHERE status IN ('running', 'planning', 'reviewing')
    `).run(now);
  }

  #migrateContractRevisions() {
    const columns = new Set(this.db.prepare('PRAGMA table_info(contracts)').all().map(({ name }) => name));
    const newColumns = {
      workspace_id: "TEXT NOT NULL DEFAULT ''",
      kind: "TEXT NOT NULL DEFAULT 'contract'",
      revision: 'INTEGER NOT NULL DEFAULT 1',
    };
    for (const [name, definition] of Object.entries(newColumns)) {
      if (!columns.has(name)) this.db.exec(`ALTER TABLE contracts ADD COLUMN ${name} ${definition}`);
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS contract_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contract_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'contract',
        workspace_id TEXT NOT NULL DEFAULT '',
        file_path TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        change_note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        UNIQUE(contract_id, revision)
      );
      CREATE INDEX IF NOT EXISTS idx_contract_revisions_cid ON contract_revisions(contract_id, revision DESC);
      INSERT INTO contract_revisions
        (contract_id, revision, title, status, kind, workspace_id, file_path, content, created_at)
      SELECT id, 1, title, status, kind, workspace_id, coalesce(file_path, ''), content, created_at
      FROM contracts
      WHERE NOT EXISTS (SELECT 1 FROM contract_revisions WHERE contract_id = contracts.id);
      PRAGMA user_version = 2;
    `);
  }

  syncPersona(persona = 'default', { force = false } = {}) {
    if (typeof persona !== 'string' || !Object.hasOwn(PERSONA_PRESETS, persona)) {
      throw new RangeError('Unknown agent persona');
    }
    const agents = Object.entries(PERSONA_PRESETS[persona]);
    const values = agents.map(() => "(?, ?, ?, ?, 'idle', '', '', ?)").join(', ');
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO agents (id, name, role, model_label, status, current_task, notes, updated_at)
      VALUES ${values}
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, role = excluded.role, updated_at = excluded.updated_at
      WHERE ? AND (agents.name != excluded.name OR agents.role != excluded.role)
    `).run(...agents.flatMap(([id, { name, role }]) => [id, name, role, DEFAULT_CONFIG[id].modelLabel, now]), Number(force));
  }

  syncModelLabels(config) {
    const now = Date.now();
    const stmt = this.db.prepare('UPDATE agents SET model_label = ?, updated_at = ? WHERE id = ?');
    stmt.run(config.antigravity.modelLabel, now, 'antigravity');
    stmt.run(config.codex.modelLabel, now, 'codex');
    stmt.run(config.dsh.modelLabel, now, 'dsh');
  }

  updateAgentStatus(agentId, { status, currentTask, currentRunId, modelLabel, notes } = {}) {
    const now = Date.now();
    const existing = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(agentId);
    if (!existing) return null;
    const nextStatus = status ?? existing.status;
    const nextTask = currentTask !== undefined ? currentTask : existing.current_task;
    const nextRunId = currentRunId !== undefined ? currentRunId : existing.current_run_id;
    const nextModel = modelLabel ?? existing.model_label;
    const nextNotes = notes !== undefined ? notes : existing.notes;
    this.db.prepare(`
      UPDATE agents
      SET status = ?, current_task = ?, current_run_id = ?, model_label = ?, notes = ?, updated_at = ?
      WHERE id = ?
    `).run(nextStatus, nextTask, nextRunId, nextModel, nextNotes, now, agentId);
    const updated = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(agentId);
    this.emit('agent_updated', updated);
    this.emit('state_changed', { reason: 'agent_updated', agentId });
    return updated;
  }

  createRun({ agentId, action, title, prompt, workdir = '', executionKind = 'cli', source = 'mcp' }) {
    const id = `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO runs (id, agent_id, action, title, prompt, workdir, status, started_at, execution_kind, source)
      VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)
    `).run(id, agentId, action, title, prompt, workdir, now, executionKind, source);

    this.updateAgentStatus(agentId, {
      status: agentStatusForAction(action),
      currentTask: title,
      currentRunId: id,
    });
    const run = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id);
    this.emit('run_started', run);
    this.emit('state_changed', { reason: 'run_started', runId: id });
    return run;
  }

  syncOrchestratorStatus({ status, currentTask, modelLabel, notes, workdir = '', tokensIn, tokensOut } = {}) {
    const existing = this.db.prepare('SELECT * FROM agents WHERE id = ?').get('antigravity');
    if (!existing) return { agent: null, run: null, runAction: 'none' };

    const trimmedTask = String(currentTask ?? '').trim();
    const trimmedNotes = String(notes ?? '').trim();
    const activeRun = existing.current_run_id
      ? this.db.prepare("SELECT * FROM runs WHERE id = ? AND agent_id = 'antigravity' AND status = 'running'")
        .get(existing.current_run_id)
      : null;

    if (status === 'planning' || status === 'running' || status === 'reviewing') {
      const taskTitle = trimmedTask || activeRun?.title || existing.current_task || '氖基米总控 / 前端任务';
      const stageLabel = status === 'planning' ? '规划' : status === 'reviewing' ? '审查' : '执行';

      if (activeRun && (!trimmedTask || activeRun.title === trimmedTask)) {
        const agent = this.updateAgentStatus('antigravity', {
          status,
          currentTask: taskTitle,
          currentRunId: activeRun.id,
          modelLabel,
          notes: trimmedNotes || existing.notes,
        });
        if (trimmedNotes || status !== existing.status) {
          this.appendLog(
            activeRun.id,
            'system',
            `🐱 氖基米切换至${stageLabel}：${trimmedNotes || taskTitle}`
          );
        }
        return { agent, run: activeRun, runAction: 'updated' };
      }

      if (activeRun) {
        this.appendLog(activeRun.id, 'system', `✅ 阶段收口，切换至下一任务：${taskTitle}`);
        this.finishRun(activeRun.id, {
          status: 'succeeded',
          exitCode: 0,
          readonlyOk: 1,
          summary: `已完成并切换至：${taskTitle}`,
          outputText: trimmedNotes || activeRun.summary || '',
        });
      }

      const action = status === 'planning' ? 'agy_plan' : status === 'reviewing' ? 'agy_review' : 'agy_exec';
      const run = this.createRun({
        agentId: 'antigravity',
        action,
        title: taskTitle,
        prompt: trimmedNotes || taskTitle,
        workdir: String(workdir || ''),
        executionKind: 'host',
        source: 'host',
      });
      const agent = this.updateAgentStatus('antigravity', {
        status,
        currentTask: taskTitle,
        currentRunId: run.id,
        modelLabel,
        notes: trimmedNotes,
      });
      this.appendLog(
        run.id,
        'system',
        `🐱 氖基米开始${stageLabel}：${taskTitle}${trimmedNotes ? ` · ${trimmedNotes}` : ''}`
      );
      return { agent, run, runAction: 'created' };
    }

    // Idle or error transition: close any active orchestrator run so metrics & history persist
    if (activeRun) {
      if ((status === 'idle' || status === 'error') && tokensIn === undefined && tokensOut === undefined) {
        const usage = collectAntigravityUsage({ startedAt: activeRun.started_at, finishedAt: Date.now() });
        tokensIn = usage?.tokensIn;
        tokensOut = usage?.tokensOut;
      }
      const isErr = status === 'error';
      const finalSummary =
        trimmedNotes || (isErr ? `任务异常：${activeRun.title}` : `已完成：${activeRun.title}`);
      this.appendLog(
        activeRun.id,
        'system',
        isErr ? `❌ 氖基米任务异常：${finalSummary}` : `✅ 氖基米完成任务：${finalSummary}`
      );
      const finishedRun = this.finishRun(activeRun.id, {
        status: isErr ? 'failed' : 'succeeded',
        tokensIn,
        tokensOut,
        exitCode: isErr ? 1 : 0,
        readonlyOk: 1,
        summary: finalSummary,
        outputText: trimmedNotes || finalSummary,
        errorText: isErr ? finalSummary : '',
      });
      const agent = modelLabel
        ? this.updateAgentStatus('antigravity', { modelLabel })
        : this.db.prepare('SELECT * FROM agents WHERE id = ?').get('antigravity');
      return { agent, run: finishedRun, runAction: 'finished' };
    }

    const agent = this.updateAgentStatus('antigravity', {
      status,
      currentTask: trimmedTask,
      modelLabel,
      notes: trimmedNotes,
    });
    return { agent, run: null, runAction: 'status_only' };
  }

  appendLog(runId, stream, line) {
    const now = Date.now();
    let text = String(line ?? '');
    const openStreams = this.#openLogPems.get(runId) ?? new Set();
    const boundaries = [...text.matchAll(pemBoundary)];
    if (openStreams.has(stream)) {
      const end = boundaries.find((boundary) => boundary[1] === 'END');
      if (!end) return;
      text = text.slice(end.index + end[0].length);
    }
    if (boundaries.at(-1)?.[1] === 'BEGIN') openStreams.add(stream);
    else openStreams.delete(stream);
    if (openStreams.size) this.#openLogPems.set(runId, openStreams);
    else this.#openLogPems.delete(runId);
    const safeLine = redactSecrets(text).slice(0, 4000);
    if (!safeLine) return;
    this.db.prepare(`
      INSERT INTO run_logs (run_id, ts, stream, line) VALUES (?, ?, ?, ?)
    `).run(runId, now, stream, safeLine);
    this.emit('run_log', { runId, ts: now, stream, line: safeLine });
  }

  updateRunTokens(runId, tokensIn, tokensOut) {
    const input = tokenCount(tokensIn);
    const output = tokenCount(tokensOut);
    if (input === null && output === null) return;
    const result = this.db.prepare(`
      UPDATE runs SET tokens_in = coalesce(?, tokens_in), tokens_out = coalesce(?, tokens_out),
          usage_state = 'reported'
      WHERE id = ? AND status = 'running'
    `).run(input, output, runId);
    if (result.changes === 1) this.emit('state_changed', { reason: 'tokens_updated', runId });
  }

  backfillHistoricalUsage({ sessionsDir, brainDir } = {}) {
    const runs = this.db.prepare(`
      SELECT id, agent_id, started_at, finished_at, workdir FROM runs WHERE ${historicalUsageFilter}
    `).all();
    const update = this.db.prepare(`
      UPDATE runs SET tokens_in = ?, tokens_out = ?, usage_state = 'reported'
      WHERE id = ? AND ${historicalUsageFilter}
    `);
    let dshUpdated = 0;
    let antigravityUpdated = 0;
    for (const run of runs) {
      const window = { startedAt: run.started_at, finishedAt: run.finished_at };
      const usage = run.agent_id === 'dsh'
        ? collectDshSessionUsage({ ...window, workdir: run.workdir, sessionsDir })
        : collectAntigravityUsage({ ...window, brainDir });
      if (!usage || tokenCount(usage.tokensIn) === null || tokenCount(usage.tokensOut) === null) continue;
      if (update.run(usage.tokensIn, usage.tokensOut, run.id).changes !== 1) continue;
      if (run.agent_id === 'dsh') dshUpdated += 1;
      else antigravityUpdated += 1;
    }
    const updated = dshUpdated + antigravityUpdated;
    if (updated) this.emit('state_changed', { reason: 'usage_backfilled' });
    return { scanned: runs.length, updated, dshUpdated, antigravityUpdated };
  }

  updateRunThreadId(runId, threadId) {
    if (!threadId) return;
    const result = this.db.prepare("UPDATE runs SET thread_id = ? WHERE id = ? AND status = 'running'")
      .run(String(threadId), runId);
    if (result.changes === 1) this.emit('state_changed', { reason: 'thread_id_updated', runId });
  }

  finishRun(
    runId,
    {
      status,
      exitCode = 0,
      tokensIn,
      tokensOut,
      findingsCount = 0,
      readonlyOk = 1,
      diffStat = '',
      summary = '',
      outputText = '',
      errorText = '',
    }
  ) {
    const now = Date.now();
    const existing = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
    if (!existing) return null;
    const durationMs = Math.max(0, now - existing.started_at);
    const finalIn = tokenCount(tokensIn);
    const finalOut = tokenCount(tokensOut);
    const safeSummary = redactSecrets(summary);
    const safeError = redactSecrets(errorText);

    const result = this.db.prepare(`
      UPDATE runs
      SET status = ?, finished_at = ?, duration_ms = ?, exit_code = ?,
          tokens_in = coalesce(?, tokens_in), tokens_out = coalesce(?, tokens_out),
          usage_state = CASE WHEN ? THEN 'reported' ELSE usage_state END,
          findings_count = ?, readonly_ok = ?,
          diff_stat = ?, summary = ?, output_text = ?, error_text = ?
      WHERE id = ? AND status = 'running'
    `).run(
      status,
      now,
      durationMs,
      exitCode,
      finalIn,
      finalOut,
      Number(finalIn !== null || finalOut !== null),
      findingsCount,
      readonlyOk === null ? null : Number(Boolean(readonlyOk)),
      diffStat,
      safeSummary,
      redactSecrets(outputText),
      safeError,
      runId
    );
    if (result.changes !== 1) return this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) ?? null;
    this.#openLogPems.delete(runId);

    const agent = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(existing.agent_id);
    if (agent && agent.current_run_id === runId) {
      const activeRun = this.db.prepare(`
        SELECT id, action, title FROM runs WHERE agent_id = ? AND status = 'running'
        ORDER BY started_at DESC, rowid DESC LIMIT 1
      `).get(existing.agent_id);
      const isOkOrCancelled = status === 'succeeded' || status === 'cancelled';
      this.updateAgentStatus(existing.agent_id, {
        status: activeRun ? agentStatusForAction(activeRun.action) : isOkOrCancelled ? 'idle' : 'error',
        currentTask: activeRun?.title ?? (isOkOrCancelled ? '' : `最近失败: ${existing.title}`),
        currentRunId: activeRun?.id ?? null,
        notes:
          status === 'cancelled'
            ? `已手动终止: ${existing.title}`
            : (safeSummary || safeError).slice(0, 140),
      });
    }

    const updated = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
    this.emit('run_finished', updated);
    this.emit('state_changed', { reason: 'run_finished', runId });
    return updated;
  }

  upsertContract(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ContractInputError('Contract input must be an object');
    }
    const { id, title, status, kind, workspace_id, filePath, file_path = filePath, content,
      expected_revision, change_note = '' } = input;
    if (kind !== undefined && !CONTRACT_KINDS.includes(kind)) {
      throw new ContractInputError(`Invalid contract kind: ${CONTRACT_KINDS.join(', ')}`);
    }
    for (const [field, value] of Object.entries({ id, title, status, workspace_id, file_path, content, change_note })) {
      if (value != null && typeof value !== 'string') throw new ContractInputError(`${field} must be a string`);
    }

    const contractId = id || `ctr_${crypto.randomUUID()}`;
    let row;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare('SELECT * FROM contracts WHERE id = ?').get(contractId);
      if (existing && expected_revision != null && Number(expected_revision) !== existing.revision) {
        throw new ConflictError(`Contract ${contractId} is at revision ${existing.revision}`);
      }
      const nextTitle = title ?? existing?.title;
      const nextContent = content ?? existing?.content;
      if (nextTitle === undefined || nextContent === undefined) {
        throw new ContractInputError('Contract title and content are required');
      }
      const now = Date.now();
      row = this.db.prepare(`
        INSERT INTO contracts (id, title, status, kind, workspace_id, revision, file_path, content, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET
          title = excluded.title, status = excluded.status, kind = excluded.kind,
          workspace_id = excluded.workspace_id, revision = excluded.revision, file_path = excluded.file_path,
          content = excluded.content, updated_at = excluded.updated_at
        RETURNING *
      `).get(
        contractId, nextTitle, status ?? existing?.status ?? 'aligned', kind ?? existing?.kind ?? 'contract',
        workspace_id ?? existing?.workspace_id ?? '', (existing?.revision ?? 0) + 1,
        file_path ?? existing?.file_path ?? '', redactSecrets(nextContent), existing?.created_at ?? now, now,
      );
      this.db.prepare(`
        INSERT INTO contract_revisions
          (contract_id, revision, title, status, kind, workspace_id, file_path, content, change_note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(row.id, row.revision, row.title, row.status, row.kind, row.workspace_id,
        row.file_path, row.content, redactSecrets(change_note), now);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    this.emit('state_changed', { reason: 'contract_updated', contractId });
    return row;
  }

  listContracts({ workspace_id, kind, status, limit = 100 } = {}) {
    if (kind !== undefined && !CONTRACT_KINDS.includes(kind)) {
      throw new ContractInputError(`Invalid contract kind: ${CONTRACT_KINDS.join(', ')}`);
    }
    if (!Number.isSafeInteger(limit) || limit < 0) throw new ContractInputError('Invalid contract list limit');
    const conditions = [];
    const params = [];
    for (const [column, value] of Object.entries({ workspace_id, kind, status })) {
      if (value === undefined) continue;
      if (typeof value !== 'string') throw new ContractInputError(`${column} must be a string`);
      conditions.push(`${column} = ?`);
      params.push(value);
    }
    return this.db.prepare(`
      SELECT id, title, status, kind, workspace_id, revision, file_path, substr(content, 1, 240) AS preview,
             length(content) AS content_length, created_at, updated_at
      FROM contracts ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
      ORDER BY updated_at DESC, rowid DESC LIMIT ?
    `).all(...params, limit);
  }

  getRunDetail(runId) {
    const run = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
    if (!run) return null;
    const logs = this.db
      .prepare('SELECT id, ts, stream, line FROM run_logs WHERE run_id = ? ORDER BY id ASC LIMIT 500')
      .all(runId);
    return { run, logs };
  }

  getContract(id) {
    const contract = this.db.prepare('SELECT * FROM contracts WHERE id = ?').get(id);
    if (!contract) return null;
    const revisions = this.db.prepare(`
      SELECT revision, title, status, kind, workspace_id, file_path, content, change_note, created_at
      FROM contract_revisions WHERE contract_id = ? AND revision <= ? ORDER BY revision DESC
    `).all(id, contract.revision);
    return { ...contract, revisions };
  }

  getUsageReport({ window = '7d' } = {}) {
    if (!usageWindows.has(window)) throw new RangeError(`Invalid usage window: ${USAGE_WINDOWS.join(', ')}`);
    const days = usageWindows.get(window);
    const params = days === null ? [] : [Date.now() - days * dayMs];
    const rows = this.db.prepare(`
      SELECT agent_id, execution_kind = 'demo' AS demo, count(*) AS runs,
             count(*) FILTER (WHERE status = 'succeeded') AS succeeded,
             count(*) FILTER (WHERE status = 'failed') AS failed,
             count(*) FILTER (WHERE status = 'timeout') AS timeout,
             count(*) FILTER (WHERE status = 'cancelled') AS cancelled,
             round(avg(duration_ms) FILTER (WHERE finished_at IS NOT NULL)) AS avg_duration_ms,
             sum(tokens_in) FILTER (WHERE usage_state = 'reported') AS tokens_in,
             sum(tokens_out) FILTER (WHERE usage_state = 'reported') AS tokens_out,
             count(*) FILTER (WHERE usage_state = 'reported') AS usage_reported,
             count(*) FILTER (WHERE usage_state != 'reported') AS usage_unknown
      FROM runs
      ${days === null ? '' : 'WHERE started_at >= ?'}
      GROUP BY demo, agent_id
      ORDER BY agent_id
    `).all(...params);
    const totals = {
      total_runs: 0, delegated_runs: 0, delegation_ratio: 0, succeeded: 0, failed: 0, timeout: 0,
      cancelled: 0, tokens_in: 0, tokens_out: 0, usage_reported: 0, usage_unknown: 0, demo_runs: 0,
    };
    const by_agent = [];
    const totalsFromGroups = ['succeeded', 'failed', 'timeout', 'cancelled', 'tokens_in', 'tokens_out',
      'usage_reported', 'usage_unknown'];
    for (const { demo, ...row } of rows) {
      if (demo) {
        totals.demo_runs += row.runs;
        continue;
      }
      by_agent.push(row);
      totals.total_runs += row.runs;
      if (row.agent_id === 'codex' || row.agent_id === 'dsh') totals.delegated_runs += row.runs;
      for (const key of totalsFromGroups) totals[key] += row[key] ?? 0;
    }
    if (totals.total_runs) totals.delegation_ratio = totals.delegated_runs / totals.total_runs;
    return { window, totals, by_agent };
  }

  getDashboardState() {
    const agents = this.db.prepare('SELECT * FROM agents ORDER BY CASE id WHEN \'antigravity\' THEN 1 WHEN \'codex\' THEN 2 ELSE 3 END').all();
    const recentRuns = this.db
      .prepare(`
        SELECT id, agent_id, action, title, workdir, status, started_at, finished_at,
               duration_ms, exit_code, tokens_in, tokens_out, findings_count,
               readonly_ok, diff_stat, summary, error_text, thread_id, execution_kind, usage_state, source
        FROM runs
        ORDER BY started_at DESC
        LIMIT 30
      `)
      .all();
    const activeRuns = recentRuns.filter((r) => r.status === 'running');
    const contracts = this.listContracts({ limit: 15 });

    const perAgentRows = this.db
      .prepare(`
        SELECT
          agent_id,
          COUNT(*) AS total_runs,
          SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
          SUM(CASE WHEN status IN ('failed', 'timeout') THEN 1 ELSE 0 END) AS failed,
          ROUND(AVG(CASE WHEN finished_at IS NOT NULL THEN duration_ms END)) AS avg_duration_ms,
          SUM(tokens_in) AS total_tokens_in,
          SUM(tokens_out) AS total_tokens_out,
          SUM(findings_count) AS total_findings
        FROM runs
        GROUP BY agent_id
      `)
      .all();

    const perAgent = {};
    for (const row of perAgentRows) {
      perAgent[row.agent_id] = {
        totalRuns: Number(row.total_runs) || 0,
        succeeded: Number(row.succeeded) || 0,
        failed: Number(row.failed) || 0,
        avgDurationMs: Number(row.avg_duration_ms) || 0,
        totalTokensIn: Number(row.total_tokens_in) || 0,
        totalTokensOut: Number(row.total_tokens_out) || 0,
        totalFindings: Number(row.total_findings) || 0,
      };
    }

    const totals = this.db
      .prepare(`
        SELECT
          COUNT(*) AS total_runs,
          SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
          SUM(CASE WHEN status IN ('failed', 'timeout') THEN 1 ELSE 0 END) AS failed,
          SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running,
          SUM(tokens_in) AS total_tokens_in,
          SUM(tokens_out) AS total_tokens_out,
          SUM(findings_count) AS total_findings
        FROM runs
      `)
      .get();

    // Recent live log tail across active/latest run
    const tailRunId = activeRuns[0]?.id || recentRuns[0]?.id || null;
    const latestLogs = tailRunId
      ? this.db
          .prepare('SELECT id, run_id, ts, stream, line FROM run_logs WHERE run_id = ? ORDER BY id DESC LIMIT 40')
          .all(tailRunId)
          .reverse()
      : [];

    return {
      generatedAt: Date.now(),
      agents,
      activeRuns,
      recentRuns,
      contracts,
      latestLogs,
      usage7d: this.getUsageReport({ window: '7d' }),
      metrics: {
        totalRuns: Number(totals?.total_runs) || 0,
        succeeded: Number(totals?.succeeded) || 0,
        failed: Number(totals?.failed) || 0,
        running: Number(totals?.running) || 0,
        totalTokensIn: Number(totals?.total_tokens_in) || 0,
        totalTokensOut: Number(totals?.total_tokens_out) || 0,
        totalFindings: Number(totals?.total_findings) || 0,
        perAgent,
      },
    };
  }

  clearHistory() {
    this.db.exec("DELETE FROM run_logs WHERE run_id IN (SELECT id FROM runs WHERE status != 'running');");
    this.db.exec("DELETE FROM runs WHERE status != 'running';");
    const now = Date.now();
    this.db.prepare("UPDATE agents SET status = 'idle', current_task = '', notes = '', updated_at = ? WHERE status != 'running' AND status != 'planning' AND status != 'reviewing'").run(now);
    this.emit('state_changed', { reason: 'history_cleared' });
  }
}
