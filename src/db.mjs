import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';

function agentStatusForAction(action) {
  if (action === 'dsh_inspect' || action === 'codex_review' || action === 'agy_review') return 'reviewing';
  if (action === 'codex_plan' || action === 'agy_plan') return 'planning';
  return 'running';
}

export class HubDatabase extends EventEmitter {
  constructor(dataDir) {
    super();
    this.dataDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.dbPath = path.join(dataDir, 'hub.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.initSchema();
  }

  initSchema() {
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
    const seed = this.db.prepare(`
      INSERT OR IGNORE INTO agents (id, name, role, model_label, status, current_task, notes, updated_at)
      VALUES (?, ?, ?, ?, 'idle', '', '', ?)
    `);
    seed.run('antigravity', '氖基米 (Antigravity)', '总调度 + 前端规划执行', 'Gemini 4 Neon', now);
    seed.run('codex', '大肥龙 (Codex)', '复杂后端规划与 L2 终审', 'GPT 6.2-sol', now);
    seed.run('dsh', '大肥鱼 (DSH)', '高频 L1 只读审查与侦察', 'DeepSeek v4.1 Flash', now);

    // Upgrade legacy default names in existing databases cleanly
    this.db.prepare("UPDATE agents SET name = '氖基米 (Antigravity)' WHERE id = 'antigravity' AND name IN ('小氖猫 (Antigravity)')").run();
    this.db.prepare("UPDATE agents SET name = '大肥龙 (Codex)', role = '复杂后端规划与 L2 终审' WHERE id = 'codex' AND name IN ('Codex CLI', 'GPT 龙娘 (Codex)')").run();
    this.db.prepare("UPDATE agents SET name = '大肥鱼 (DSH)', role = '高频 L1 只读审查与侦察' WHERE id = 'dsh' AND name = 'DSH CLI'").run();

    // Safe migration for existing v1.0 databases
    const cols = this.db.prepare('PRAGMA table_info(runs)').all();
    if (!cols.some((c) => c.name === 'thread_id')) {
      this.db.exec("ALTER TABLE runs ADD COLUMN thread_id TEXT DEFAULT ''");
    }

    // Recover any stale running tasks from a previous crash
    this.db.prepare(`
      UPDATE runs
      SET status = 'failed', finished_at = ?, error_text = '服务重启，前次未完成任务已中止'
      WHERE status = 'running'
    `).run(now);
    this.db.prepare(`
      UPDATE agents
      SET status = 'idle', current_run_id = NULL, updated_at = ?
      WHERE status IN ('running', 'planning', 'reviewing')
    `).run(now);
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

  createRun({ agentId, action, title, prompt, workdir = '' }) {
    const id = `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO runs (id, agent_id, action, title, prompt, workdir, status, started_at)
      VALUES (?, ?, ?, ?, ?, ?, 'running', ?)
    `).run(id, agentId, action, title, prompt, workdir, now);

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

  syncOrchestratorStatus({ status, currentTask, modelLabel, notes, workdir = '' } = {}) {
    const existing = this.db.prepare('SELECT * FROM agents WHERE id = ?').get('antigravity');
    if (!existing) return { agent: null, run: null, runAction: 'none' };

    const trimmedTask = String(currentTask ?? '').trim();
    const trimmedNotes = String(notes ?? '').trim();
    const activeRun = existing.current_run_id
      ? this.db.prepare("SELECT * FROM runs WHERE id = ? AND status = 'running'").get(existing.current_run_id)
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
    const safeLine = String(line ?? '').slice(0, 4000);
    this.db.prepare(`
      INSERT INTO run_logs (run_id, ts, stream, line) VALUES (?, ?, ?, ?)
    `).run(runId, now, stream, safeLine);
    this.emit('run_log', { runId, ts: now, stream, line: safeLine });
  }

  updateRunTokens(runId, tokensIn, tokensOut) {
    const result = this.db.prepare(`
      UPDATE runs SET tokens_in = ?, tokens_out = ? WHERE id = ? AND status = 'running'
    `).run(Number(tokensIn) || 0, Number(tokensOut) || 0, runId);
    if (result.changes === 1) this.emit('state_changed', { reason: 'tokens_updated', runId });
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
    const finalIn = tokensIn !== undefined ? tokensIn : existing.tokens_in;
    const finalOut = tokensOut !== undefined ? tokensOut : existing.tokens_out;

    const result = this.db.prepare(`
      UPDATE runs
      SET status = ?, finished_at = ?, duration_ms = ?, exit_code = ?,
          tokens_in = ?, tokens_out = ?, findings_count = ?, readonly_ok = ?,
          diff_stat = ?, summary = ?, output_text = ?, error_text = ?
      WHERE id = ? AND status = 'running'
    `).run(
      status,
      now,
      durationMs,
      exitCode,
      finalIn,
      finalOut,
      findingsCount,
      readonlyOk ? 1 : 0,
      diffStat,
      summary,
      outputText,
      errorText,
      runId
    );
    if (result.changes !== 1) return this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) ?? null;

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
            : summary
              ? summary.slice(0, 140)
              : errorText.slice(0, 140),
      });
    }

    const updated = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
    this.emit('run_finished', updated);
    this.emit('state_changed', { reason: 'run_finished', runId });
    return updated;
  }

  upsertContract({ id, title, status = 'aligned', filePath = '', content }) {
    const now = Date.now();
    const contractId = id || `ctr_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
    const existing = this.db.prepare('SELECT * FROM contracts WHERE id = ?').get(contractId);
    if (existing) {
      this.db.prepare(`
        UPDATE contracts SET title = ?, status = ?, file_path = ?, content = ?, updated_at = ?
        WHERE id = ?
      `).run(title ?? existing.title, status ?? existing.status, filePath ?? existing.file_path, content ?? existing.content, now, contractId);
    } else {
      this.db.prepare(`
        INSERT INTO contracts (id, title, status, file_path, content, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(contractId, title, status, filePath, content, now, now);
    }
    const row = this.db.prepare('SELECT * FROM contracts WHERE id = ?').get(contractId);
    this.emit('state_changed', { reason: 'contract_updated', contractId });
    return row;
  }

  getRunDetail(runId) {
    const run = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
    if (!run) return null;
    const logs = this.db
      .prepare('SELECT id, ts, stream, line FROM run_logs WHERE run_id = ? ORDER BY id ASC LIMIT 500')
      .all(runId);
    return { run, logs };
  }

  getDashboardState() {
    const agents = this.db.prepare('SELECT * FROM agents ORDER BY CASE id WHEN \'antigravity\' THEN 1 WHEN \'codex\' THEN 2 ELSE 3 END').all();
    const recentRuns = this.db
      .prepare(`
        SELECT id, agent_id, action, title, workdir, status, started_at, finished_at,
               duration_ms, exit_code, tokens_in, tokens_out, findings_count,
               readonly_ok, diff_stat, summary, error_text, thread_id
        FROM runs
        ORDER BY started_at DESC
        LIMIT 30
      `)
      .all();
    const activeRuns = recentRuns.filter((r) => r.status === 'running');
    const contracts = this.db
      .prepare('SELECT id, title, status, file_path, substr(content, 1, 240) AS preview, content, created_at, updated_at FROM contracts ORDER BY updated_at DESC LIMIT 15')
      .all();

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
