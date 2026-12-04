import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';

const PLUGIN_ROOT = path.resolve(process.env.AI_HUB_TEST_PLUGIN_ROOT || path.join(os.homedir(), '.gemini', 'config', 'plugins', 'ai-hub'));
const START_SCRIPT = path.join(PLUGIN_ROOT, 'bin', 'start-server.sh');
const SKIP_HTTP_CHECK = process.env.AI_HUB_SKIP_HTTP_CHECK === '1';
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hub-test-'));
const SPAWN_LOG = path.join(TMP_DIR, 'cli-invocations');
const RELEASE_CODEX = path.join(TMP_DIR, 'release-codex');
const DATA_DIR = path.join(TMP_DIR, 'data');
fs.writeFileSync(SPAWN_LOG, '');

// Create mock codex & dsh executables to verify real child-process execution & JSONL token parsing
const MOCK_BIN_DIR = path.join(TMP_DIR, 'bin');
fs.mkdirSync(MOCK_BIN_DIR, { recursive: true });

const mockCodex = path.join(MOCK_BIN_DIR, 'mock-codex');
fs.writeFileSync(
  mockCodex,
  `#!/usr/bin/env bash
printf 'codex\n' >> "\${AI_HUB_VERIFY_SPAWN_LOG:?}"
if [ "$1" = "--version" ]; then echo "codex-cli 6.2-sol-mock"; exit 0; fi
SUBCMD=""
OUT_FILE=""
HAS_SKIP_GIT="no"
HAS_RESUME_ID="no"
SANDBOX=""
HAS_WORKTREE="no"
if [[ "$*" == *HOLD_CODEX_TEST* ]]; then
  for ((attempt = 0; attempt < 100; attempt++)); do
    if [ -f "\${AI_HUB_VERIFY_RELEASE_CODEX:?}" ]; then break; fi
    sleep 0.1
  done
fi
while [ $# -gt 0 ]; do
  if [ "$1" = "-o" ]; then OUT_FILE="$2"; shift 2; continue; fi
  if [ "$1" = "--sandbox" ]; then SANDBOX="$2"; shift 2; continue; fi
  if [ "$1" = "--worktree" ]; then HAS_WORKTREE="yes"; fi
  if [ "$1" = "resume" ] || [ "$1" = "review" ]; then SUBCMD="$1"; fi
  if [ "$1" = "--skip-git-repo-check" ]; then HAS_SKIP_GIT="yes"; fi
  if [ "$1" = "thr_mock_987654" ]; then HAS_RESUME_ID="yes"; fi
  shift
done
echo '{"type":"thread.started","thread_id":"thr_mock_987654","message":"starting codex"}'
echo '{"type":"item.completed","item":{"text":"Processed '"$SUBCMD"' successfully"}}'
echo '{"type":"turn.completed","usage":{"input_tokens":1234,"output_tokens":456}}'
if [ -n "$OUT_FILE" ]; then
  if [ "$SUBCMD" = "review" ]; then
    printf "## Mock Codex L2 Review\\n- [BLOCKING] Missing auth check on /api/pay\\n- [SUGGESTION] Add index\\n- skip_git_repo_check=%s\\nBLOCKED\\n" "$HAS_SKIP_GIT" > "$OUT_FILE"
  elif [ "$SUBCMD" = "resume" ]; then
    printf "## Mock Codex Resumed\\n- resumed_thr=%s skip_git_repo_check=%s\\n" "$HAS_RESUME_ID" "$HAS_SKIP_GIT" > "$OUT_FILE"
  else
    printf "## Mock Codex Plan\\n- Endpoint POST /api/items ready\\n- skip_git_repo_check=%s\\n" "$HAS_SKIP_GIT" > "$OUT_FILE"
  fi
  printf 'sandbox=%s worktree=%s\n' "$SANDBOX" "$HAS_WORKTREE" >> "$OUT_FILE"
fi
exit 0
`,
  { mode: 0o755 }
);

const mockDsh = path.join(MOCK_BIN_DIR, 'mock-dsh');
fs.writeFileSync(
  mockDsh,
  `#!/usr/bin/env bash
printf 'dsh\n' >> "\${AI_HUB_VERIFY_SPAWN_LOG:?}"
if [ "$1" = "--version" ]; then echo "dsh 4.1-flash-mock"; exit 0; fi
if echo "$*" | grep -q "ASYNC_WAIT_TEST"; then
  echo "Simulating 2s async scan..." >&2
  sleep 2
  printf "## Async Wakeup Scan\\n- [LOW] All clear after async wakeup\\n"
  exit 0
fi
if echo "$*" | grep -q "SLEEP_TEST"; then
  echo "Sleeping for kill test..." >&2
  sleep 20
  exit 0
fi
echo "Analyzing files in headless read-only mode..." >&2
printf "## DSH Mock Review\\n- [HIGH] Missing auth guard in /api/admin (backend/app/auth.py)\\n- [LOW] Unused import in utils.ts\\n"
exit 0
`,
  { mode: 0o755 }
);

function startMcpClient(port) {
  const env = { ...process.env, AI_HUB_HTTP_PORT: String(port) };
  for (const key of ['AI_HUB_CODEX_BIN', 'AI_HUB_DSH_BIN', 'AI_HUB_DEMO_MODE', 'AI_HUB_APP_HTML']) delete env[key];
  const child = spawn('bash', [START_SCRIPT, `--data_dir=${DATA_DIR}`], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.on('close', (code, signal) => {
    for (const { reject } of pending.values()) reject(new Error(`MCP exited (${code ?? signal}): ${stderr}`));
    pending.clear();
  });
  let nextId = 1;
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });

  const call = (method, params = {}) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  };

  return { child, call };
}

async function runModuleGuards() {
  const fromBuild = (name) => import(pathToFileURL(path.join(PLUGIN_ROOT, 'dist', `${name}.mjs`)).href);
  const [{ HubDatabase }, { DEFAULT_CONFIG, loadConfig, saveConfig, probeAllClis }, { runCodex, runDshInspect, runCodexReview }] =
    await Promise.all([fromBuild('db'), fromBuild('config'), fromBuild('runners')]);
  await fromBuild('dispatch');
  assert.equal(JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'))).version, '1.6.0');
  console.log(`✓ Staged plugin v1.6.0 and dispatch module loaded from ${PLUGIN_ROOT}`);

  const db = new HubDatabase(path.join(TMP_DIR, 'db-guard'));
  try {
    const run = db.createRun({ agentId: 'codex', action: 'codex_exec', title: 'First', prompt: 'first' });
    const newest = db.createRun({ agentId: 'codex', action: 'codex_plan', title: 'Newest', prompt: 'newest' });
    const states = [];
    const finishes = [];
    db.on('state_changed', (event) => states.push(event.reason));
    db.on('run_finished', (finished) => finishes.push(finished));
    db.updateRunTokens(newest.id, 12, 34);
    db.updateRunThreadId(newest.id, 'initial-thread');
    const finished = db.finishRun(newest.id, { status: 'cancelled', exitCode: -15, summary: 'Original', outputText: 'Output' });
    assert.equal(finished.status, 'cancelled');
    assert.equal(finished.tokens_in, 12);
    assert.equal(finished.tokens_out, 34);
    assert.equal(db.getDashboardState().agents.find((agent) => agent.id === 'codex').current_run_id, run.id);
    assert.deepEqual(db.finishRun(newest.id, { status: 'succeeded', tokensIn: 500, summary: 'Late' }), finished);
    db.updateRunTokens(newest.id, 500, 600);
    db.updateRunThreadId(newest.id, 'late-thread');
    assert.deepEqual(db.getRunDetail(newest.id).run, finished);
    assert.deepEqual(finishes, [finished]);
    assert.deepEqual(states, ['tokens_updated', 'thread_id_updated', 'agent_updated', 'run_finished']);
    assert.equal(db.getDashboardState().agents.find((agent) => agent.id === 'codex').current_run_id, run.id);
    console.log('✓ Terminal rows, events, tokens, thread IDs and concurrent agent state');

    const config = { ...DEFAULT_CONFIG, codex: { ...DEFAULT_CONFIG.codex, bin: mockCodex }, dsh: { ...DEFAULT_CONFIG.dsh, bin: mockDsh } };
    const invocations = fs.readFileSync(SPAWN_LOG, 'utf8');
    for (const runner of [runCodex, runCodexReview, runDshInspect]) {
      for (const workdir of [path.join(TMP_DIR, 'missing'), mockCodex, '', null]) {
        await assert.rejects(runner({ db, config, workdir, prompt: 'guard' }), /工作目录/);
      }
      for (const extraArgs of [
        ['--sandbox', 'danger-full-access'], ['--sandbox=danger-full-access'], ['-s=danger-full-access'],
        ['-sdanger-full-access'], ['--dangerously-bypass-approvals-and-sandbox'], ['--dangerously-bypass-hook-trust'],
        ['--cd', TMP_DIR], ['-c', 'sandbox_mode="danger-full-access"'],
      ]) {
        const cli = runner === runDshInspect ? 'dsh' : 'codex';
        const unsafe = { ...config, [cli]: { ...config[cli], extraArgs } };
        await assert.rejects(runner({ db, config: unsafe, workdir: TMP_DIR, prompt: 'guard' }), /extraArgs/);
      }
    }
    assert.equal(fs.readFileSync(SPAWN_LOG, 'utf8'), invocations);
    assert.equal(db.getDashboardState().metrics.totalRuns, 2);
    console.log('✓ Direct runners reject invalid directories and unsafe extraArgs before spawning or creating runs');
  } finally {
    db.db.close();
  }

  const configDir = path.join(TMP_DIR, 'config-guard');
  const cfgPath = path.join(configDir, 'config.json');
  saveConfig(configDir, { codex: { bin: '/disk/codex' }, dsh: { bin: '/disk/dsh' } });
  const previousEnv = process.env.AI_HUB_CODEX_BIN;
  process.env.AI_HUB_CODEX_BIN = mockCodex;
  try {
    const config = loadConfig(configDir);
    assert.equal(config.codex.bin, mockCodex);
    const saved = saveConfig(configDir, {
      ...config, codex: { ...config.codex, modelLabel: 'Saved', unwanted: true },
      concurrency: { codex: 3, unexpected: 9 }, httpPort: 1234, enableHttpServer: false, unrelated: true,
    });
    assert.equal(saved.codex.bin, mockCodex);
    const onDisk = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(onDisk.codex.bin, '/disk/codex');
    assert.equal(onDisk.codex.modelLabel, 'Saved');
    assert.equal(onDisk.codex.unwanted, undefined);
    assert.equal(onDisk.unrelated, undefined);
    assert.equal(onDisk.httpPort, DEFAULT_CONFIG.httpPort);
    assert.equal(onDisk.enableHttpServer, true);
    assert.deepEqual(onDisk.concurrency, { codex: 3, dsh: 4 });
    assert.deepEqual(fs.readdirSync(configDir), ['config.json']);
  } finally {
    if (previousEnv === undefined) delete process.env.AI_HUB_CODEX_BIN;
    else process.env.AI_HUB_CODEX_BIN = previousEnv;
  }

  const config = saveConfig(configDir, { codex: { bin: mockCodex }, dsh: { bin: mockDsh } });
  config.codex.bin = mockCodex;
  config.dsh.bin = mockDsh;
  const first = probeAllClis(config);
  const invocations = fs.readFileSync(SPAWN_LOG, 'utf8');
  assert.equal(probeAllClis(config), first);
  assert.equal(fs.readFileSync(SPAWN_LOG, 'utf8'), invocations);
  assert.notEqual(probeAllClis(config, true), first);
  assert.notEqual(fs.readFileSync(SPAWN_LOG, 'utf8'), invocations);
  const cached = probeAllClis(config);
  saveConfig(configDir, {});
  assert.notEqual(probeAllClis(config), cached);
  console.log('✓ Atomic config save, field whitelist, environment isolation and CLI probe cache invalidation');

  if (SKIP_HTTP_CHECK) {
    const { startHttpServer } = await fromBuild('http-server');
    const { createDispatcher } = await fromBuild('dispatch');
    const httpDb = new HubDatabase(path.join(TMP_DIR, 'http-guard'));
    const httpConfig = { ...config, concurrency: DEFAULT_CONFIG.concurrency, httpPort: 29889 };
    const getConfig = () => httpConfig;
    const dispatch = createDispatcher({ db: httpDb, getConfig });
    const originalListen = http.Server.prototype.listen;
    const attemptedPorts = [];
    let service;
    try {
      http.Server.prototype.listen = function (port) {
        attemptedPorts.push(port);
        queueMicrotask(() => port === 29889
          ? this.emit('error', Object.assign(new Error('occupied'), { code: 'EADDRINUSE' }))
          : this.emit('listening'));
        return this;
      };
      service = await startHttpServer({ db: httpDb, dataDir: configDir, getConfig, dispatch });
      assert.deepEqual(attemptedPorts, [29889, 29890]);
      assert.equal(service.port, 29890);
      let snapshots = 0;
      const buildSnapshot = httpDb.getDashboardState.bind(httpDb);
      httpDb.getDashboardState = () => { snapshots += 1; return buildSnapshot(); };
      httpDb.emit('state_changed', { reason: 'test' });
      assert.equal(snapshots, 0);
      const request = (method, url, body) => new Promise((resolve) => {
        const req = Readable.from(body ? [JSON.stringify(body)] : []);
        Object.assign(req, { method, url, headers: { host: '127.0.0.1:29890' } });
        const res = {
          writeHead(status) { this.status = status; },
          end(data) { resolve({ status: this.status, body: JSON.parse(data) }); },
        };
        service.server.emit('request', req, res);
      });
      assert.equal((await request('GET', '/api/state')).body.httpUrl, 'http://127.0.0.1:29890');
      const invocations = fs.readFileSync(SPAWN_LOG, 'utf8');
      for (const body of [{ kind: 'unknown' }, { workdir: path.join(TMP_DIR, 'missing') }]) {
        const rejected = await request('POST', '/api/dispatch', { prompt: 'guard', ...body });
        assert.equal(rejected.status, 400);
        assert.match(rejected.body.error, /未知派单类型|工作目录/);
      }
      httpConfig.dsh = { ...config.dsh, extraArgs: ['--sandbox', 'danger-full-access'] };
      const unsafe = await request('POST', '/api/dispatch', { prompt: 'guard', workdir: TMP_DIR });
      assert.equal(unsafe.status, 400);
      assert.match(unsafe.body.error, /extraArgs/);
      assert.equal(httpDb.getDashboardState().metrics.totalRuns, 0);
      assert.equal(fs.readFileSync(SPAWN_LOG, 'utf8'), invocations);

      const alias = path.join(TMP_DIR, 'simulated-http-alias');
      fs.symlinkSync(TMP_DIR, alias, 'dir');
      const first = dispatch('codex_exec', { prompt: 'HOLD_CODEX_TEST', workdir: TMP_DIR });
      let isolated;
      try {
        const blocked = await request('POST', '/api/dispatch', { kind: 'codex_exec', prompt: 'blocked', workdir: alias });
        assert.equal(blocked.status, 409);
        assert.match(blocked.body.error, /已有 Codex 写任务/);
        assert.equal(httpDb.getDashboardState().metrics.totalRuns, 1);
        isolated = dispatch('codex_exec', { prompt: 'worktree', workdir: alias, use_worktree: true });
        assert.throws(() => dispatch('codex_plan', { prompt: 'at limit', workdir: TMP_DIR }), /并发任务已达上限/);
        assert.match((await isolated.promise).output_text, /worktree=yes/);
      } finally {
        fs.writeFileSync(RELEASE_CODEX, '');
        await Promise.allSettled([first.promise, isolated?.promise]);
      }
      assert.equal((await dispatch('codex_exec', { prompt: 'released', workdir: alias }).promise).status, 'succeeded');
      console.log('✓ HTTP routing, fallback port and idle SSE guard with simulated listener events');
      console.log('✓ HTTP rejection, shared concurrency, canonical write lock, worktree and lock release with simulated transport');
    } finally {
      http.Server.prototype.listen = originalListen;
      service?.close();
      httpDb.db.close();
    }
  }
}

async function runTests() {
  const blocker = http.createServer((_req, res) => res.writeHead(503).end());
  let child;
  try {
    process.env.AI_HUB_VERIFY_SPAWN_LOG = SPAWN_LOG;
    process.env.AI_HUB_VERIFY_RELEASE_CODEX = RELEASE_CODEX;
    await runModuleGuards();
    fs.mkdirSync(DATA_DIR);
    fs.writeFileSync(path.join(DATA_DIR, 'config.json'), JSON.stringify({ codex: { bin: mockCodex }, dsh: { bin: mockDsh } }));
    if (!SKIP_HTTP_CHECK) {
      await new Promise((resolve, reject) => blocker.once('error', reject).listen(0, '127.0.0.1', resolve));
    }
    const requestedPort = blocker.address()?.port ?? 29889;
    const client = startMcpClient(requestedPort);
    child = client.child;
    const { call } = client;
    const beforeStateChanges = fs.readFileSync(SPAWN_LOG, 'utf8');
    // 1. Handshake
    const init = await call('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'verify', version: '1.0' } });
    assert.equal(init.serverInfo.name, 'ai-hub');
    assert.equal(init.serverInfo.version, '1.6.0');

    // 2. Tools list & MCP App metadata check
    const { tools } = await call('tools/list');
    const openTool = tools.find((t) => t.name === 'open_ai_hub');
    assert.ok(openTool, 'open_ai_hub tool must exist');
    assert.equal(openTool._meta.ui.resourceUri, 'ui://ai-hub/dashboard.html');
    assert.equal(openTool._meta['com.google.antigravity/ui'].entrypoints.length, 2);

    const appOnly = tools.filter((tool) => tool.name.startsWith('app_'));
    assert.equal(appOnly.length, 6);
    for (const tool of appOnly) assert.deepEqual(tool._meta.ui.visibility, ['app']);

    // 3. Resources read (single-file MCP App HTML)
    const { resources } = await call('resources/list');
    assert.equal(resources[0].mimeType, 'text/html;profile=mcp-app');
    const resRead = await call('resources/read', { uri: 'ui://ai-hub/dashboard.html' });
    const html = resRead.contents[0].text;
    assert.ok(html.includes('<!DOCTYPE html>'), 'Valid HTML');
    assert.ok(html.includes('toggle-aux-pane'), 'Includes file deep-link handler');
    assert.ok(html.includes('三家协作实时拓扑'), 'Includes live topology UI');
    assert.ok(html.length < 10 * 1024 * 1024, 'Under 10 MiB limit');

    // 4. Sync Antigravity status (creates live run, updates log, then finishes cleanly on idle) & create shared contract
    const syncRes = await call('tools/call', {
      name: 'hub_sync_agent_status',
      arguments: { status: 'planning', current_task: '拆解全栈用户看板需求', model_label: 'Gemini 4 Neon', workdir: TMP_DIR },
    });
    assert.equal(syncRes.structuredContent.agent.status, 'planning');
    assert.equal(syncRes.structuredContent.runAction, 'created');
    const agyRunId = syncRes.structuredContent.run?.id;
    assert.ok(agyRunId, 'hub_sync_agent_status(planning) must create a real antigravity run');
    assert.equal(fs.readFileSync(SPAWN_LOG, 'utf8'), beforeStateChanges, 'state events without SSE clients must not probe');

    const activeCheck = await call('tools/call', { name: 'app_get_dashboard_state', arguments: {} });
    assert.ok(
      activeCheck.structuredContent.activeRuns.some((r) => r.id === agyRunId && r.agent_id === 'antigravity'),
      'Active antigravity run must appear in activeRuns'
    );

    const syncUpdateRes = await call('tools/call', {
      name: 'hub_sync_agent_status',
      arguments: { status: 'running', notes: '正在编写前端卡片组件' },
    });
    assert.equal(syncUpdateRes.structuredContent.runAction, 'updated');
    assert.equal(syncUpdateRes.structuredContent.run.id, agyRunId);

    const syncDoneRes = await call('tools/call', {
      name: 'hub_sync_agent_status',
      arguments: { status: 'idle', notes: '全栈需求拆解与前端原型完成' },
    });
    assert.equal(syncDoneRes.structuredContent.agent.status, 'idle');
    assert.equal(syncDoneRes.structuredContent.runAction, 'finished');
    assert.equal(syncDoneRes.structuredContent.run.status, 'succeeded');

    const agyLogs = await call('tools/call', { name: 'app_get_run_logs', arguments: { run_id: agyRunId } });
    assert.ok(agyLogs.structuredContent.logs.length >= 3, 'Antigravity run must record start/update/finish logs');

    const ctrRes = await call('tools/call', {
      name: 'hub_create_contract',
      arguments: { title: 'POST /api/items 接口契约', status: 'aligned', content: 'Request: { name: string }\nResponse: { id: string }' },
    });
    assert.equal(ctrRes.structuredContent.contract.status, 'aligned');

    // 5. Verify generous default timeouts & configure mock binaries via app_update_config
    const initSnap = await call('tools/call', { name: 'app_get_dashboard_state', arguments: {} });
    const baseUrl = initSnap.structuredContent.httpUrl;
    const port = Number(new URL(baseUrl).port);
    if (!SKIP_HTTP_CHECK) assert.ok(port > requestedPort && port <= requestedPort + 5, 'HTTP must skip occupied port');
    console.log('✓ MCP app tool visibility and no CLI probes on state changes without SSE subscribers');
    assert.ok(initSnap.structuredContent.config.dsh.timeoutSec >= 600, 'Default DSH timeout must be >= 600s');
    assert.ok(initSnap.structuredContent.config.codex.planTimeoutSec >= 600, 'Default Codex plan timeout must be >= 600s');
    assert.ok(initSnap.structuredContent.config.codex.execTimeoutSec >= 1200, 'Default Codex exec timeout must be >= 1200s');

    const cfgRes = await call('tools/call', {
      name: 'app_update_config',
      arguments: {
        codex: { bin: mockCodex, planTimeoutSec: 720 },
        dsh: { bin: mockDsh, timeoutSec: 750 },
        demoMode: false,
      },
    });
    assert.equal(cfgRes.structuredContent.clis.codex.found, true);
    assert.equal(cfgRes.structuredContent.clis.dsh.found, true);
    assert.equal(cfgRes.structuredContent.config.dsh.timeoutSec, 750);
    assert.equal(cfgRes.structuredContent.config.codex.planTimeoutSec, 720);

    // 6. Real child-process execution for DSH read-only inspection
    const dshRes = await call('tools/call', {
      name: 'dsh_inspect',
      arguments: { prompt: '检查权限校验与未使用导入', check_type: 'security', workdir: TMP_DIR },
    });
    assert.equal(dshRes.structuredContent.run.status, 'succeeded');
    assert.equal(dshRes.structuredContent.run.findings_count, 2);
    assert.equal(dshRes.structuredContent.run.readonly_ok, 1);

    // 7. Real child-process execution for Codex double-blind plan (thread_id + token parsing + -o output)
    const codexRes = await call('tools/call', {
      name: 'codex_plan_backend',
      arguments: { prompt: '设计 items 后端模块', blind_mode: true, workdir: TMP_DIR },
    });
    assert.equal(codexRes.structuredContent.run.status, 'succeeded');
    assert.equal(codexRes.structuredContent.run.tokens_in, 1234);
    assert.equal(codexRes.structuredContent.run.tokens_out, 456);
    assert.equal(codexRes.structuredContent.run.thread_id, 'thr_mock_987654');
    assert.ok(codexRes.structuredContent.run.output_text.includes('POST /api/items'));
    assert.ok(codexRes.structuredContent.run.output_text.includes('skip_git_repo_check=yes'), 'codex exec must pass --skip-git-repo-check');

    // 7b. Codex resume rework using captured thread_id
    const resumeRes = await call('tools/call', {
      name: 'codex_exec_backend',
      arguments: { prompt: '补齐鉴权单测', resume_session_id: 'thr_mock_987654', workdir: TMP_DIR },
    });
    assert.equal(resumeRes.structuredContent.run.status, 'succeeded');
    assert.equal(resumeRes.structuredContent.run.thread_id, 'thr_mock_987654');
    assert.ok(resumeRes.structuredContent.run.output_text.includes('resumed_thr=yes'));
    assert.ok(resumeRes.structuredContent.run.output_text.includes('sandbox=workspace-write'));
    assert.ok(resumeRes.structuredContent.run.output_text.includes('skip_git_repo_check=yes'), 'codex resume must pass --skip-git-repo-check');

    // 7c. Codex L2 blocking red-line review
    const reviewRes = await call('tools/call', {
      name: 'codex_review',
      arguments: { prompt: '重点查支付鉴权', high_risk: true, workdir: TMP_DIR },
    });
    assert.equal(reviewRes.structuredContent.run.status, 'succeeded');
    assert.equal(reviewRes.structuredContent.run.findings_count, 1);
    assert.ok(reviewRes.structuredContent.run.output_text.includes('sandbox=read-only'));
    assert.ok(reviewRes.structuredContent.run.output_text.includes('skip_git_repo_check=yes'), 'codex review must pass --skip-git-repo-check');

    // 7d. Codex double-blind file/RFC review (scope=files + blind_mode=true, works outside git repos)
    const blindReviewRes = await call('tools/call', {
      name: 'codex_review',
      arguments: {
        prompt: '独立盲审架构方案与接口契约',
        scope: 'files',
        target_paths: ['src/db.mjs'],
        blind_mode: true,
        workdir: TMP_DIR,
      },
    });
    assert.equal(blindReviewRes.structuredContent.run.status, 'succeeded');
    assert.ok(blindReviewRes.structuredContent.run.title.includes('双盲独立评审'));
    assert.ok(blindReviewRes.structuredContent.run.output_text.includes('skip_git_repo_check=yes'));

    // 8. Entrypoint open_ai_hub with empty args {}
    const openRes = await call('tools/call', { name: 'open_ai_hub', arguments: {} });
    assert.equal(openRes.structuredContent.metrics.totalRuns, 6);
    assert.equal(openRes.structuredContent.metrics.succeeded, 6);
    assert.equal(openRes.structuredContent.metrics.perAgent.antigravity.totalRuns, 1);
    assert.equal(openRes.structuredContent.contracts.length, 1);

    // 9. App-only run log inspection
    const logRes = await call('tools/call', {
      name: 'app_get_run_logs',
      arguments: { run_id: codexRes.structuredContent.run.id },
    });
    assert.ok(logRes.structuredContent.logs.length >= 3);

    // 9b. Test live background process force-kill via app_kill_run
    await call('tools/call', {
      name: 'app_quick_dispatch',
      arguments: { kind: 'dsh_inspect', prompt: 'SLEEP_TEST', workdir: TMP_DIR, title: '可终止长任务测试' },
    });
    let activeId = null;
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const st = await call('tools/call', { name: 'app_get_dashboard_state', arguments: {} });
      if (st.structuredContent.activeRuns?.length > 0) {
        activeId = st.structuredContent.activeRuns[0].id;
        break;
      }
    }
    assert.ok(activeId, 'Active sleeping run should appear in dashboard state');
    const killRes = await call('tools/call', { name: 'app_kill_run', arguments: { run_id: activeId } });
    assert.equal(killRes.structuredContent.killed, true);
    let killedStatus = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const det = await call('tools/call', { name: 'app_get_run_logs', arguments: { run_id: activeId } });
      killedStatus = det.structuredContent.run.status;
      if (killedStatus === 'cancelled') break;
    }
    assert.equal(killedStatus, 'cancelled', 'Killed run must transition to cancelled');

    const tool = (name, args) => call('tools/call', { name, arguments: args });
    const checkToolError = async (name, args, message) => {
      const response = await tool(name, args);
      assert.equal(response.isError, true);
      assert.match(response.structuredContent.error, message);
    };
    const prompt = 'Dispatch guard';
    const mcpInvocations = fs.readFileSync(SPAWN_LOG, 'utf8');
    await checkToolError('app_quick_dispatch', { kind: 'unknown', prompt, workdir: TMP_DIR }, /未知派单类型/);
    await checkToolError('codex_exec_backend', { prompt, workdir: path.join(TMP_DIR, 'missing'), async: true }, /工作目录/);
    assert.equal(fs.readFileSync(SPAWN_LOG, 'utf8'), mcpInvocations);
    assert.equal((await tool('app_get_dashboard_state', {})).structuredContent.metrics.totalRuns, 7);
    console.log('✓ MCP quick and primary tools reject invalid requests without spawning or adding runs');

    // 10. Decoupled HTTP telemetry endpoint verification (for CC GUI / browser)
    if (!SKIP_HTTP_CHECK) {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const stateRes = await fetch(`${baseUrl}/api/state`);
      const stateJson = await stateRes.json();
      assert.equal(stateJson.metrics.totalRuns, 7);
      assert.equal(stateJson.metrics.perAgent.antigravity.totalRuns, 1);
      assert.equal(stateJson.httpUrl, baseUrl);
      const pageRes = await fetch(`${baseUrl}/`);
      assert.equal(pageRes.status, 200);
      const pageHtml = await pageRes.text();
      assert.ok(pageHtml.includes('AI 三家数据中台'));

      // 11. Async dispatch (async:true) + zero-polling SSE wait-run.mjs reactive wakeup test
      const asyncRes = await call('tools/call', {
        name: 'dsh_inspect',
        arguments: { prompt: 'ASYNC_WAIT_TEST', workdir: TMP_DIR, async: true, title: '异步唤醒实测' },
      });
      assert.equal(asyncRes.structuredContent.async, true);
      assert.equal(asyncRes.structuredContent.status, 'running');
      const asyncRunId = asyncRes.structuredContent.run?.id;
      assert.ok(asyncRunId, 'async dispatch must return run_id immediately');
      assert.ok(asyncRes.structuredContent.wait_cmd.includes('wait-run.mjs'), 'async dispatch must return wait_cmd');
      assert.ok(asyncRes.structuredContent.wait_cmd.includes(`--port ${port} `), 'wait command must use fallback port');

      const waitOut = await new Promise((resolve, reject) => {
        const waitScript = path.join(PLUGIN_ROOT, 'dist', 'wait-run.mjs');
        const w = spawn(process.execPath, [waitScript, '--port', String(port), '--timeout', '20', asyncRunId], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        let err = '';
        w.stdout.on('data', (c) => (out += c.toString('utf8')));
        w.stderr.on('data', (c) => (err += c.toString('utf8')));
        w.on('close', (code) => {
          if (code === 0) resolve(out);
          else reject(new Error(`wait-run.mjs exited with ${code}: ${err || out}`));
        });
      });
      assert.ok(waitOut.includes('All clear after async wakeup'), 'wait-run.mjs must print full run output upon SSE finish');
      console.log('✓ HTTP port fallback, dashboard URL and zero-polling SSE wait command use the same port');

      const post = (route, body) => fetch(`${baseUrl}/api/${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const getState = async () => (await fetch(`${baseUrl}/api/state`)).json();
      const checkHttpError = async (body, status, message) => {
        const response = await post('dispatch', body);
        assert.equal(response.status, status);
        assert.match((await response.json()).error, message);
      };
      const before = (await getState()).metrics.totalRuns;
      let invocations = fs.readFileSync(SPAWN_LOG, 'utf8');
      for (const kind of ['other_kind', '', null]) {
        await checkToolError('app_quick_dispatch', { kind, prompt, workdir: TMP_DIR }, /未知派单类型/);
        await checkHttpError({ kind, prompt, workdir: TMP_DIR }, 400, /未知派单类型/);
      }
      for (const workdir of [path.join(TMP_DIR, 'nonexistent'), mockDsh, '', null]) {
        await checkToolError('codex_exec_backend', { prompt, workdir, async: true }, /工作目录/);
        await checkToolError('app_quick_dispatch', { kind: 'dsh_inspect', prompt, workdir }, /工作目录/);
        await checkHttpError({ prompt, workdir }, 400, /工作目录/);
      }
      assert.equal(fs.readFileSync(SPAWN_LOG, 'utf8'), invocations);
      assert.equal((await getState()).metrics.totalRuns, before);
      console.log('✓ MCP and HTTP reject unknown kinds and invalid workdirs without creating runs or starting CLIs');

      const extraArgs = ['--sandbox', 'danger-full-access'];
      assert.equal((await post('config', { codex: { extraArgs }, dsh: { extraArgs } })).status, 200);
      invocations = fs.readFileSync(SPAWN_LOG, 'utf8');
      await checkToolError('codex_plan_backend', { prompt, workdir: TMP_DIR }, /extraArgs/);
      await checkToolError('app_quick_dispatch', { kind: 'codex_review', prompt, workdir: TMP_DIR }, /extraArgs/);
      await checkHttpError({ prompt, workdir: TMP_DIR }, 400, /extraArgs/);
      assert.equal(fs.readFileSync(SPAWN_LOG, 'utf8'), invocations);
      assert.equal((await getState()).metrics.totalRuns, before);
      assert.equal((await post('config', { codex: { extraArgs: [] }, dsh: { extraArgs: [] }, concurrency: { dsh: 1 } })).status, 200);
      console.log('✓ Unsafe configured argv is rejected by every entry point with zero CLI starts');

      const alias = path.join(TMP_DIR, 'workdir-alias');
      fs.symlinkSync(TMP_DIR, alias, 'dir');
      const first = await tool('codex_exec_backend', { prompt: 'HOLD_CODEX_TEST', workdir: TMP_DIR, async: true });
      assert.equal(first.structuredContent.run.status, 'running');
      await checkHttpError({ kind: 'codex_exec', prompt, workdir: alias, useWorktree: 'false' }, 409, /已有 Codex 写任务/);
      await checkToolError('app_quick_dispatch', { kind: 'codex_exec', prompt, workdir: alias }, /已有 Codex 写任务/);
      assert.equal((await getState()).metrics.totalRuns, before + 1);
      const isolated = await post('dispatch', {
        kind: 'codex_exec', prompt: 'HOLD_CODEX_TEST', workdir: alias, useWorktree: true, title: 'Isolated write',
      });
      assert.equal(isolated.status, 202);
      await checkToolError('codex_review', { prompt, workdir: TMP_DIR }, /Codex 并发任务已达上限（2）/);

      const defaultDispatch = await post('dispatch', { prompt: 'ASYNC_WAIT_TEST', workdir: alias });
      assert.equal(defaultDispatch.status, 202);
      assert.deepEqual(await defaultDispatch.json(), { accepted: true, kind: 'dsh_inspect' });
      await checkToolError('dsh_inspect', { prompt, workdir: TMP_DIR }, /DSH 并发任务已达上限（1）/);
      const activeState = await getState();
      assert.equal(activeState.metrics.totalRuns, before + 3);
      const isolatedRun = activeState.activeRuns.find((run) => run.title === 'Isolated write');
      assert.ok(isolatedRun);
      fs.writeFileSync(RELEASE_CODEX, '');
      const deadline = Date.now() + 5000;
      let finishedState = await getState();
      while (finishedState.metrics.running && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        finishedState = await getState();
      }
      assert.equal(finishedState.metrics.running, 0);
      const isolatedDetail = await tool('app_get_run_logs', { run_id: isolatedRun.id });
      assert.match(isolatedDetail.structuredContent.run.output_text, /sandbox=workspace-write worktree=yes/);
      const after = await tool('codex_exec_backend', { prompt: 'Run after release', workdir: alias });
      assert.equal(after.structuredContent.run.status, 'succeeded');
      console.log('✓ Shared Codex/DSH concurrency, symlinked write-directory exclusion, worktree exemption and lock release');
    }

    console.log(SKIP_HTTP_CHECK
      ? '✅ AI Hub module, MCP and simulated HTTP checks passed (live HTTP skipped).'
      : '✅ All AI Hub end-to-end verification checks passed!');
  } finally {
    child?.kill('SIGTERM');
    blocker.close();
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
