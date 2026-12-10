import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { zstdCompressSync } from 'node:zlib';

const PLUGIN_ROOT = path.resolve(process.env.AI_HUB_TEST_PLUGIN_ROOT || fileURLToPath(new URL('../build-plugin', import.meta.url)));
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(REPO_ROOT, 'bin', 'ai-hub.mjs');
const START_SCRIPT = path.join(PLUGIN_ROOT, 'bin', 'start-server.sh');
const fromBuild = (name) => import(pathToFileURL(path.join(PLUGIN_ROOT, 'dist', `${name}.mjs`)).href);
const SKIP_HTTP_CHECK = process.env.AI_HUB_SKIP_HTTP_CHECK === '1';
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hub test-'));
const SPAWN_LOG = path.join(TMP_DIR, 'cli-invocations');
const CODEX_PID = path.join(TMP_DIR, 'codex-held-pid');
const RELEASE_CODEX = path.join(TMP_DIR, 'release-codex');
const RELEASE_DSH = path.join(TMP_DIR, 'release-dsh');
const RELEASE_CLAUDE = path.join(TMP_DIR, 'release-claude-session');
const DATA_DIR = path.join(TMP_DIR, 'data');
const DSH_SESSIONS_DIR = path.join(TMP_DIR, 'dsh-sessions');
const ANTIGRAVITY_BRAIN_DIR = path.join(TMP_DIR, 'antigravity-brain');
process.env.AI_HUB_DSH_SESSIONS_DIR = DSH_SESSIONS_DIR;
process.env.AI_HUB_ANTIGRAVITY_BRAIN_DIR = ANTIGRAVITY_BRAIN_DIR;
const SECRET_FIXTURES = [
  'sk-' + 'abc123_-'.repeat(4),
  'ghp_' + 'a1'.repeat(15),
  'AIza' + 'a1_-'.repeat(7),
  'AKIA' + 'AB01'.repeat(4),
  'Bearer ' + 'abc.def_-1234567890',
  '-----BEGIN RSA PRIVATE KEY-----\nprivate-material\n-----END RSA PRIVATE KEY-----',
];
const shellArg = (value) => `'${value.replaceAll("'", "'\\''")}'`;
fs.writeFileSync(SPAWN_LOG, '');

// Create mock codex & dsh executables to verify real child-process execution & JSONL token parsing
const MOCK_BIN_DIR = path.join(TMP_DIR, 'bin');
fs.mkdirSync(MOCK_BIN_DIR, { recursive: true });

const mockCodex = path.join(MOCK_BIN_DIR, 'mock-codex');
fs.writeFileSync(
  mockCodex,
  `#!/usr/bin/env bash
printf 'codex\n' >> ${shellArg(SPAWN_LOG)}
if [ "$1" = "--version" ]; then echo "codex-cli 6.2-sol-mock"; exit 0; fi
printf 'codex-task\\n' >> ${shellArg(SPAWN_LOG)}
SUBCMD=""
OUT_FILE=""
HAS_SKIP_GIT="no"
HAS_RESUME_ID="no"
SANDBOX=""
HAS_WORKTREE="no"
ALL_ARGS="$*"
if [[ "$*" == *HOLD_CODEX_TEST* ]]; then
  echo "$$" > ${shellArg(CODEX_PID)}
  for ((attempt = 0; attempt < 100; attempt++)); do
    if [ -f ${shellArg(RELEASE_CODEX)} ]; then break; fi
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
if [[ "$ALL_ARGS" == *NO_USAGE_TEST* ]]; then
  echo '{"type":"turn.completed","usage":{}}'
elif [[ "$ALL_ARGS" == *ZERO_USAGE_TEST* ]]; then
  echo '{"type":"turn.completed","usage":{"input_tokens":0,"output_tokens":0}}'
else
  echo '{"type":"turn.completed","usage":{"input_tokens":1234,"output_tokens":456}}'
fi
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
printf 'dsh\n' >> ${shellArg(SPAWN_LOG)}
if [ "$1" = "--version" ]; then echo "dsh 4.1-flash-mock"; exit 0; fi
if [[ "$*" == *HOLD_DSH_TEST* ]]; then
  for ((attempt = 0; attempt < 100; attempt++)); do
    if [ -f ${shellArg(RELEASE_DSH)} ]; then break; fi
    sleep 0.1
  done
  echo 'Independent DSH plan'
  exit 0
fi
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

function writeMockAdapter(id, script) {
  const bin = path.join(MOCK_BIN_DIR, `mock-${id}`);
  fs.writeFileSync(bin, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('${id} fixture 1.0');
  process.exit(0);
}
const emit = (event) => console.log(JSON.stringify(event));
${script}
if (args.some((arg) => arg.includes('HOLD_ADAPTER_TEST'))) setInterval(() => {}, 1000);
`, { mode: 0o755 });
  return bin;
}

const mockClaude = writeMockAdapter('claude', String.raw`
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : '';
const permission = args[args.indexOf('--permission-mode') + 1];
const prompt = args.at(-1);
const reordered = prompt.match(/SESSION_ORDER_(OLDER|NEWER)/);
const session_id = resume || (reordered ? 'claude-' + reordered[1].toLowerCase()
  : permission === 'acceptEdits' ? 'claude-write-001' : 'claude-read-001');
emit({ type: 'system', subtype: 'init', session_id });
emit({ type: 'assistant', message: { id: 'msg_1', content: [
  { type: 'text', text: 'Claude assistant text' }, { type: 'tool_use', input: { hidden: 'INTERNAL_JSON' } },
], usage: { input_tokens: 4, output_tokens: 1 } } });
if (!prompt.includes('ASSISTANT_ONLY')) {
  emit({ type: 'result', session_id, result: '## Claude report\n\n' +
    JSON.stringify({ resume, permission, args, env: process.env.CLAUDE_TEST_LABEL, prompt }),
    usage: { input_tokens: 40, output_tokens: 20, cache_read_input_tokens: 10, cache_creation_input_tokens: 5 },
  });
}
if (reordered?.[1] === 'OLDER') {
  const wait = setInterval(() => {
    if (require('node:fs').existsSync(${JSON.stringify(RELEASE_CLAUDE)})) clearInterval(wait);
  }, 10);
}
`);
const mockGemini = writeMockAdapter('gemini', String.raw`
const prompt = args[0] === '-p' ? args[1] : args[0].slice('--prompt='.length);
if (prompt.includes('PLAIN_GEMINI')) {
  process.stdout.write('## Gemini text\n\nFallback output');
} else {
  emit({ type: 'init', session_id: 'gemini-non-resumable' });
  emit({ type: 'message', role: 'user', content: 'Do not include this user echo' });
  emit({ type: 'message', role: 'assistant', content: '## Gemini ' });
  emit({ type: 'message', role: 'assistant', content: 'report', delta: true });
  if (prompt.includes('GEMINI_ERROR')) {
    emit({ type: 'result', status: 'error', error: { message: 'Gemini error from stream' } });
  } else {
    emit({ type: 'result', status: 'success', stats: { models: {
      flash: { tokens: { prompt: 16, candidates: 7 } },
      pro: { tokens: { input: 8, output: 3 } },
    } } });
  }
}
`);
const mockCustom = writeMockAdapter('custom', String.raw`
console.log('## Custom report');
console.log(JSON.stringify({ args, env: process.env.MYTOOL_TEST_LABEL }));
if (process.env.MYTOOL_SECRET) console.log(process.env.MYTOOL_SECRET);
if (args.some((arg) => arg.includes('PEM_ADAPTER_TEST'))) {
  console.error('-----BEGIN' + ' PRIVATE KEY-----\ntest-adapter-private-material\n-----END' + ' PRIVATE KEY-----');
}
`);
const customAdapter = {
  id: 'mytool', name: 'My CLI', bin: path.basename(mockCustom), modelLabel: 'Fixture Model',
  readOnlyArgs: ['inspect', '{{prompt}}', '--last'], execArgs: [],
  envAllowPrefixes: ['MYTOOL_'],
};

function startMcpClient(port, dataDir = DATA_DIR, { cli = false, extraEnv = {} } = {}) {
  const env = { ...process.env, AI_HUB_HTTP_PORT: String(port), ...extraEnv };
  if (SKIP_HTTP_CHECK) env.AI_HUB_INPROCESS_CORE = '1';
  else delete env.AI_HUB_INPROCESS_CORE;
  for (const key of ['AI_HUB_CODEX_BIN', 'AI_HUB_DSH_BIN', 'AI_HUB_CLAUDE_BIN', 'AI_HUB_GEMINI_BIN', 'AI_HUB_DEMO_MODE', 'AI_HUB_APP_HTML',
    'AI_HUB_PERSONA', 'AI_HUB_EXTRA_PATHS']) delete env[key];
  const entry = cli ? [CLI, 'mcp'] : [START_SCRIPT];
  const child = spawn(cli ? process.execPath : 'bash', [...entry, `--data_dir=${dataDir}`], {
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

async function stopChild(child, { endInput = false } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'close');
  if (endInput) child.stdin.end();
  else child.kill('SIGTERM');
  await exited;
}

async function stopTestCore(dataDir) {
  const lockPath = path.join(dataDir, 'hub.lock');
  if (!fs.existsSync(lockPath)) return;
  const { connectCore, resolveSocketPath } = await import('../src/ipc.mjs');
  const core = await connectCore({ dataDir });
  try {
    assert.deepEqual(await core.request('core.shutdown'), { shuttingDown: true });
  } finally {
    core.close();
  }
  const deadline = Date.now() + 5000;
  while (fs.existsSync(lockPath) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'hub-auth.json')), false);
  assert.equal(fs.existsSync(resolveSocketPath(dataDir)), false);
}

function withTestEnv(values, check) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try {
    return check();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function writeDshFixture(dir, workdir, session, entries, compressed = true) {
  const encoded = `--${path.resolve(workdir).replace(/^\/+|\/+$/g, '').replaceAll('/', '-')}--`;
  const file = path.join(dir, encoded, `session-${session}`, `session.v4.jsonl${compressed ? '.zstd' : ''}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = entries.map((entry) => `${typeof entry === 'string' ? entry : JSON.stringify(entry)}\n`);
  const payload = compressed
    ? Buffer.concat(lines.map((line) => zstdCompressSync(Buffer.from(line))))
    : lines.join('');
  fs.writeFileSync(file, payload);
  return file;
}

function dshMessage(time, usage) {
  return { type: 'assistant/message', time, data: { usage } };
}

function writeAntigravityFixture(dir, session, entries) {
  const file = path.join(dir, session, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, entries.map((entry) => typeof entry === 'string' ? entry : JSON.stringify(entry)).join('\n'));
  return file;
}

function antigravityTurn(time, input_tokens, cache_read_tokens, output_tokens) {
  return { created_at: new Date(time).toISOString(), input_tokens, cache_read_tokens, output_tokens };
}

function addHistoricalRun(db, { agentId = 'dsh', workdir = TMP_DIR, startedAt, finishedAt, executionKind = 'cli',
  status = 'failed', ...result }) {
  const run = db.createRun({ agentId, action: 'fixture', title: 'Historical usage', prompt: '', workdir, executionKind });
  db.db.prepare('UPDATE runs SET started_at = ? WHERE id = ?').run(startedAt, run.id);
  if (status !== 'running') {
    db.finishRun(run.id, { status, exitCode: 7, summary: 'original summary', outputText: 'original output', ...result });
    db.db.prepare('UPDATE runs SET finished_at = ?, duration_ms = ? WHERE id = ?')
      .run(finishedAt, finishedAt - startedAt, run.id);
  }
  return db.getRunDetail(run.id).run;
}

function seedLegacyContract(db) {
  db.exec(`
    CREATE TABLE contracts (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
      file_path TEXT DEFAULT '', content TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    INSERT INTO contracts VALUES ('old-contract', 'Old contract', 'draft', NULL, 'Original content', 12, 34);
  `);
}

function checkLegacyContract(db) {
  const contract = db.getContract('old-contract');
  assert.equal(contract.revision, 1);
  assert.equal(contract.kind, 'contract');
  assert.equal(contract.workspace_id, '');
  assert.deepEqual(contract.revisions.map((revision) => ({ ...revision })), [{
    revision: 1, title: 'Old contract', status: 'draft', kind: 'contract', workspace_id: '', file_path: '',
    content: 'Original content', change_note: '', created_at: 12,
  }]);
}

function checkDbMigration(HubDatabase) {
  const dataDir = path.join(TMP_DIR, 'legacy');
  fs.mkdirSync(dataDir);
  const dbPath = path.join(dataDir, 'hub.sqlite');
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE runs (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL,
      finished_at INTEGER, duration_ms INTEGER DEFAULT 0, tokens_in INTEGER DEFAULT 0, error_text TEXT
    );
    INSERT INTO runs (id, agent_id, status, started_at, tokens_in) VALUES
      ('old-host', 'antigravity', 'succeeded', unixepoch() * 1000, 0),
      ('old-cli', 'codex', 'succeeded', unixepoch() * 1000, 12),
      ('old-active', 'dsh', 'running', unixepoch() * 1000, 0);
  `);
  seedLegacyContract(legacy);
  legacy.close();
  const lockPath = path.join(dataDir, 'hub.lock');
  assert.throws(() => new HubDatabase(dataDir), /tokens_out/);
  assert.equal(fs.existsSync(lockPath), false);
  const repaired = new DatabaseSync(dbPath);
  assert.equal(repaired.prepare('PRAGMA user_version').get().user_version, 0);
  assert.ok(!repaired.prepare('PRAGMA table_info(runs)').all().some(({ name }) => name === 'execution_kind'));
  repaired.exec('ALTER TABLE runs ADD COLUMN tokens_out INTEGER DEFAULT 0');
  repaired.close();

  const activeOwner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: activeOwner.pid, startedAt: Date.now() }));
    const secondary = new HubDatabase(dataDir);
    try {
      assert.equal(secondary.isPrimaryOwner, false);
      assert.equal(secondary.db.prepare('PRAGMA user_version').get().user_version, 4);
      checkLegacyContract(secondary);
      assert.deepEqual(secondary.db.prepare(`
        SELECT id, status, execution_kind, usage_state, source, thread_id FROM runs ORDER BY id
      `).all().map((row) => Object.values(row)), [
        ['old-active', 'running', 'legacy_unknown', 'unknown', 'mcp', ''],
        ['old-cli', 'succeeded', 'legacy_unknown', 'reported', 'mcp', ''],
        ['old-host', 'succeeded', 'host', 'unknown', 'mcp', ''],
      ]);
    } finally {
      secondary.close();
    }
    assert.equal(JSON.parse(fs.readFileSync(lockPath)).pid, activeOwner.pid);
  } finally {
    activeOwner.kill();
  }
  return once(activeOwner, 'exit').then(() => {
    const primary = new HubDatabase(dataDir);
    try {
      assert.equal(primary.isPrimaryOwner, true);
      assert.equal(JSON.parse(fs.readFileSync(lockPath)).pid, process.pid);
      const recovered = primary.db.prepare("SELECT * FROM runs WHERE id = 'old-active'").get();
      assert.equal(recovered.status, 'failed');
      assert.match(recovered.error_text, /服务重启/);
      checkLegacyContract(primary);
    } finally {
      primary.close();
    }
    assert.equal(fs.existsSync(lockPath), false);
    console.log('✓ SQLite migration rollback, historical classification, live-lock preservation and stale-lock takeover');
  });
}

function checkV3Database(HubDatabase, ConflictError) {
  const dataDir = path.join(TMP_DIR, 'schema-v2');
  const v2 = new HubDatabase(dataDir);
  const historical = v2.createRun({
    agentId: 'codex', action: 'codex_plan', title: 'Historical run', prompt: 'Historical prompt',
  });
  v2.updateRunThreadId(historical.id, 'v2-thread');
  const finished = v2.finishRun(historical.id, { status: 'succeeded', tokensIn: 7 });
  v2.appendLog(historical.id, 'stdout', 'Legacy log');
  const contract = v2.upsertContract({ title: 'V2 contract', content: 'V2 revision' });
  v2.db.exec(`
    DROP TABLE workspaces;
    DROP TABLE conversations;
    DROP TABLE turns;
    DROP TABLE messages;
    DROP TABLE agent_jobs;
    DROP TABLE adapter_sessions;
    DROP TABLE conversation_events;
    PRAGMA user_version = 2;
    CREATE TABLE conversation_events (conversation_id TEXT);
  `);
  v2.close();

  assert.throws(() => new HubDatabase(dataDir), /seq/);
  assert.equal(fs.existsSync(path.join(dataDir, 'hub.lock')), false);
  const raw = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 2);
  assert.equal(raw.prepare("SELECT name FROM sqlite_master WHERE name = 'workspaces'").get(), undefined);
  assert.equal(raw.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_turns_idempotency'").get(), undefined);
  assert.deepEqual(raw.prepare('SELECT * FROM runs WHERE id = ?').get(historical.id), finished);
  raw.exec('DROP TABLE conversation_events');
  raw.close();

  const db = new HubDatabase(dataDir);
  try {
    assert.equal(db.db.prepare('PRAGMA user_version').get().user_version, 4);
    assert.deepEqual(db.getRunDetail(historical.id).run, finished);
    assert.equal(db.getRunDetail(historical.id).logs[0].line, 'Legacy log');
    assert.equal(db.getContract(contract.id).revisions[0].content, 'V2 revision');
    assert.throws(() => db.upsertWorkspace({ root_path: './relative', name: 'Invalid' }), /absolute path/);
    const root = path.join(TMP_DIR, 'workspace');
    const workspace = db.upsertWorkspace({ root_path: `${root}/extra/..`, name: 'Workspace', default_branch: 'main' });
    assert.equal(workspace.root_path, root);
    const renamed = db.upsertWorkspace({ root_path: root, name: 'Renamed' });
    assert.deepEqual([renamed.id, renamed.default_branch, renamed.created_at], [workspace.id, 'main', workspace.created_at]);
    assert.deepEqual(db.getWorkspace(workspace.id), renamed);
    const other = db.upsertWorkspace({ root_path: path.join(TMP_DIR, 'other'), name: 'Other' });
    assert.equal(db.listWorkspaces().length, 2);

    const prompt = SECRET_FIXTURES.join('\n');
    const running = db.createRun({ agentId: 'codex', action: 'codex_exec', title: 'Active', prompt });
    assert.equal(db.getRun(running.id).prompt, '[REDACTED]\n'.repeat(5) + '[REDACTED]');
    const conversation = db.createConversation({ workspace_id: workspace.id, title: 'Conversation',
      lead_config: { token: SECRET_FIXTURES[0] } });
    assert.equal(conversation.mode, 'war_room');
    assert.equal(conversation.lead_adapter_id, 'antigravity');
    assert.deepEqual(JSON.parse(conversation.lead_config_json), { token: '[REDACTED]' });
    const archived = db.createConversation({ workspace_id: workspace.id, title: 'Archive' });
    db.db.prepare('UPDATE conversations SET archived = 1 WHERE id = ?').run(archived.id);
    assert.deepEqual(db.listConversations({ workspace_id: workspace.id }).map(({ id }) => id), [conversation.id]);
    assert.equal(db.listConversations({ workspace_id: workspace.id, include_archived: true }).length, 2);
    assert.deepEqual(db.listConversations({ workspace_id: other.id }), []);
    assert.equal(db.getConversation(conversation.id).lastSeq, 0);

    const input = { conversation_id: conversation.id, prompt, idempotency_key: 'stable', agent_id: 'codex' };
    const seen = [];
    db.on('conversation_event', (event) => {
      assert.equal(db.getConversation(conversation.id).lastSeq, event.seq, 'Only committed events may be emitted');
      seen.push(event);
    });
    db.db.exec(`
      CREATE TRIGGER reject_turn_event BEFORE INSERT ON conversation_events
        BEGIN SELECT RAISE(ABORT, 'event failed'); END;
    `);
    assert.throws(() => db.submitTurn(input), /event failed/);
    const rolledBack = db.getConversation(conversation.id);
    assert.deepEqual([rolledBack.turns, rolledBack.messages, rolledBack.lastSeq], [[], [], 0]);
    db.db.exec('DROP TRIGGER reject_turn_event');

    const first = db.submitTurn(input);
    assert.equal(first.duplicate, false);
    assert.equal(first.turn.seq, 1);
    assert.equal(first.turn.payload_hash, createHash('sha256')
      .update(JSON.stringify({ prompt, agent_id: input.agent_id })).digest('hex'));
    assert.equal(first.turn.user_prompt, running.prompt);
    assert.equal(first.message.role, 'user');
    assert.equal(first.message.content, running.prompt);
    assert.equal(first.event.type, 'message.final');
    assert.equal(JSON.parse(first.event.payload_json).id, first.message.id);

    const secondary = new HubDatabase(dataDir);
    try {
      assert.deepEqual(secondary.submitTurn(input), { turn: first.turn, message: first.message, jobs: [], duplicate: true });
      for (const fields of [{ prompt: 'Different content' }, { agent_id: 'dsh' }]) {
        assert.throws(() => secondary.submitTurn({ ...input, ...fields }),
          (err) => err instanceof ConflictError && err.status === 409 && err.code === 'CONFLICT');
      }
    } finally {
      secondary.close();
    }
    assert.deepEqual(seen, [first.event]);
    assert.equal(db.submitTurn({ ...input, idempotency_key: '' }).turn.seq, 2);
    assert.equal(db.submitTurn({ ...input, idempotency_key: '' }).turn.seq, 3);
    const event = db.appendConversationEvent({ conversation_id: conversation.id, turn_id: first.turn.id,
      type: 'fixture', payload: { nested: [SECRET_FIXTURES.at(-1), { [SECRET_FIXTURES[0]]: SECRET_FIXTURES[1] }] } });
    assert.deepEqual(JSON.parse(event.payload_json), { nested: ['[REDACTED]', { '[REDACTED]': '[REDACTED]' }] });
    assert.deepEqual(db.listConversationEvents(conversation.id, { afterSeq: event.seq - 1, limit: 1 }), [event]);
    assert.deepEqual(db.listConversationEvents(conversation.id, { afterSeq: event.seq }), []);

    const session = { conversation_id: conversation.id, workspace_id: workspace.id, agent_slot: 'lead', adapter_id: 'codex' };
    const base = db.setAdapterSession({ ...session, native_session_id: 'read-only-thread' });
    const write = { ...session, permission_level: 'workspace-write' };
    const otherWorkspace = { ...session, workspace_id: other.id };
    for (const mismatch of [{ conversation_id: archived.id }, { workspace_id: other.id }, { agent_slot: 'worker' },
      { adapter_id: 'dsh' }, { profile_key: 'personal' }, { permission_level: 'workspace-write' }]) {
      assert.equal(db.getAdapterSession({ ...session, ...mismatch }), null);
    }
    db.setAdapterSession({ ...write, native_session_id: 'write-thread' });
    db.setAdapterSession({ ...otherWorkspace, native_session_id: 'other-thread' });
    const replaced = db.setAdapterSession({ ...session, native_session_id: 'replacement-thread' });
    assert.equal(replaced.id, base.id);
    assert.deepEqual([session, write, otherWorkspace].map((key) => db.getAdapterSession(key).native_session_id),
      ['replacement-thread', 'write-thread', 'other-thread']);

    const jobInput = { conversation_id: conversation.id, turn_id: first.turn.id, agent_id: 'codex',
      adapter_id: 'codex', action: 'codex_exec' };
    const oldJob = db.createAgentJob({ ...jobInput, run_id: historical.id, status: 'succeeded' });
    const liveJob = db.createAgentJob({ ...jobInput, run_id: running.id });
    assert.equal(db.updateAgentJob(liveJob.id, { status: 'running' }).status, 'running');
    const beforeClear = db.getConversation(conversation.id);
    db.db.exec(`
      CREATE TRIGGER reject_history_clear BEFORE DELETE ON runs
        BEGIN SELECT RAISE(ABORT, 'clear failed'); END;
    `);
    assert.throws(() => db.clearHistory(), /clear failed/);
    assert.deepEqual(db.getAgentJob(oldJob.id), oldJob);
    assert.equal(db.getRunDetail(historical.id).logs.length, 1);
    db.db.exec('DROP TRIGGER reject_history_clear');
    db.clearHistory();
    assert.equal(db.getRunDetail(historical.id), null);
    assert.equal(db.getRun(running.id).status, 'running');
    assert.deepEqual({ ...db.getAgentJob(oldJob.id) }, { ...oldJob, process_cleared: 1, run_id: null });
    assert.equal(db.getAgentJob(liveJob.id).run_id, running.id);
    assert.equal(db.getAgentJob(liveJob.id).process_cleared, 0);
    const afterClear = db.getConversation(conversation.id);
    for (const field of ['conversation', 'turns', 'messages', 'sessions', 'lastSeq']) {
      assert.deepEqual(afterClear[field], beforeClear[field]);
    }
    assert.equal(db.db.prepare('SELECT count(*) AS count FROM run_logs WHERE run_id = ?').get(historical.id).count, 0);
    console.log('✓ SQLite v2 → v3 rollback and legacy data, redaction, atomic turn idempotency, session isolation and history clearing');
  } finally {
    db.close();
  }
}

function checkAdapterSessionMigration(HubDatabase) {
  const dir = path.join(TMP_DIR, 'session-ordering-migration');
  const db = new HubDatabase(dir);
  let session;
  let latest;
  try {
    const workspace = db.upsertWorkspace({ root_path: TMP_DIR, name: 'Migration workspace' });
    const conversation = db.createConversation({ workspace_id: workspace.id, title: 'Session history' });
    const { turn } = db.submitTurn({ conversation_id: conversation.id, prompt: 'Earlier plan' });
    const { turn: later } = db.submitTurn({ conversation_id: conversation.id, prompt: 'Later plan' });
    const job = { conversation_id: conversation.id, agent_id: 'claude', adapter_id: 'claude', action: 'adapter_run' };
    db.createAgentJob({ ...job, turn_id: later.id, status: 'succeeded', run_id: 'latest-run' });
    session = { conversation_id: conversation.id, workspace_id: workspace.id, adapter_id: 'claude', agent_slot: 'worker' };
    latest = db.setAdapterSession({ ...session, native_session_id: 'latest-session', last_run_id: 'latest-run' },
      { turnSeq: later.seq });
    assert.equal(later.seq, turn.seq + 1);
    db.db.exec('ALTER TABLE adapter_sessions DROP COLUMN last_turn_seq; PRAGMA user_version = 3;');
  } finally {
    db.close();
  }
  const migrated = new HubDatabase(dir);
  try {
    assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, 4);
    assert.deepEqual(migrated.getAdapterSession(session), latest);
  } finally {
    migrated.close();
  }
}

async function checkIpcAdapterProtocol() {
  const { connectCore, resolveSocketPath } = await fromBuild('ipc');
  const dataDir = fs.mkdtempSync(path.join(TMP_DIR, 'ipc-protocol-'));
  const socketPath = resolveSocketPath(dataDir);
  const realStat = fs.lstatSync;
  const realConnect = net.createConnection;
  const sockets = [];
  let protocolVersion = 1;
  try {
    fs.lstatSync = (file, ...args) => file === socketPath
      ? { isSocket: () => true, uid: process.getuid?.(), mode: 0o600 }
      : realStat(file, ...args);
    net.createConnection = ({ path: requestedPath }) => {
      assert.equal(requestedPath, socketPath);
      const socket = Object.assign(new EventEmitter(), {
        write(frame) {
          const { id, method } = JSON.parse(frame);
          assert.equal(method, 'core.hello');
          const result = { protocolVersion, canonicalDataDir: fs.realpathSync(dataDir) };
          queueMicrotask(() => this.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')));
        },
        destroy() {
          this.destroyed = true;
          this.emit('close');
        },
      });
      sockets.push(socket);
      queueMicrotask(() => socket.emit('connect'));
      return socket;
    };
    await assert.rejects(connectCore({ dataDir }), /protocol or data directory mismatch/);
    assert.equal(sockets[0].destroyed, true);
    protocolVersion = 2;
    const core = await connectCore({ dataDir });
    assert.equal(core.hello.protocolVersion, 2);
    core.close();
  } finally {
    net.createConnection = realConnect;
    fs.lstatSync = realStat;
  }
  console.log('✓ IPC client disconnects legacy cores and accepts protocol 2');
}

async function checkCliInitAndSocketPaths() {
  const { resolveSocketPath } = await import('../src/ipc.mjs');
  const dataDir = path.join(TMP_DIR, 'cli init');
  const configPath = path.join(dataDir, 'config.json');
  const getConfig = (host) => {
    const out = execFileSync(CLI, ['init', `--data_dir=${dataDir}`, `--host=${host}`], { encoding: 'utf8' });
    assert.match(out, /Start the dashboard with ai-hub serve/);
    return JSON.parse(out.split('\n\n')[0]).mcpServers['ai-hub'];
  };
  const flag = `--data_dir=${fs.realpathSync(TMP_DIR)}/cli init`;
  assert.deepEqual(getConfig('antigravity'), { command: 'ai-hub', args: ['mcp', flag] });
  assert.equal(fs.statSync(configPath).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(configPath)).demoMode, false);
  const custom = JSON.stringify({ enableHttpServer: false, extraPaths: [TMP_DIR] });
  fs.writeFileSync(configPath, custom);
  for (const host of ['claude-code', 'cursor', 'windsurf', 'generic']) {
    assert.deepEqual(getConfig(host), { command: 'ai-hub', args: ['mcp', flag],
      ...(host === 'claude-code' && { type: 'stdio' }) });
    assert.equal(fs.readFileSync(configPath, 'utf8'), custom);
  }
  const short = fs.mkdtempSync('/tmp/hub-');
  try {
    assert.equal(resolveSocketPath(short), path.join(fs.realpathSync(short), 'hub.sock'));
  } finally {
    fs.rmSync(short, { recursive: true, force: true });
  }
  const long = path.join(TMP_DIR, '路径'.repeat(30));
  fs.mkdirSync(long);
  const alias = path.join(TMP_DIR, 'socket-alias');
  fs.symlinkSync(long, alias);
  const canonical = fs.realpathSync(long);
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 16);
  const fallback = path.join(os.tmpdir(), `ai-hub-${process.getuid?.() ?? 'user'}`, `${hash}.sock`);
  assert.equal(resolveSocketPath(alias), fallback);
  assert.equal(resolveSocketPath(long), fallback);
  assert.ok(Buffer.byteLength(fallback) < 104);
  console.log('✓ Executable CLI init for five hosts, protected existing config and byte-based canonical socket paths');
}

function checkContractMigrationAndRevisions(HubDatabase, ConflictError) {
  const dir = path.join(TMP_DIR, 'version-one');
  new HubDatabase(dir).close();
  const file = path.join(dir, 'hub.sqlite');
  const legacy = new DatabaseSync(file);
  legacy.exec(`
    DROP TABLE contracts;
    DROP TABLE contract_revisions;
    CREATE TABLE contract_revisions (id INTEGER PRIMARY KEY);
    PRAGMA user_version = 1;
  `);
  seedLegacyContract(legacy);
  legacy.exec("ALTER TABLE contracts ADD COLUMN workspace_id TEXT NOT NULL DEFAULT ''");
  assert.throws(() => new HubDatabase(dir), /contract_id/);
  assert.equal(legacy.prepare('PRAGMA user_version').get().user_version, 1);
  assert.ok(!legacy.prepare('PRAGMA table_info(contracts)').all().some(({ name }) => name === 'revision'));
  assert.equal(fs.existsSync(path.join(dir, 'hub.lock')), false);
  legacy.exec('DROP TABLE contract_revisions');
  legacy.close();

  const db = new HubDatabase(dir);
  const secondary = new HubDatabase(dir);
  try {
    assert.equal(db.db.prepare('PRAGMA user_version').get().user_version, 4);
    checkLegacyContract(db);
    const initial = db.getContract('old-contract');
    const updated = secondary.upsertContract({
      id: initial.id, status: 'verified', kind: 'pitfall', workspace_id: 'workspace-a', file_path: 'docs/contract.md',
      content: `Corrected ${SECRET_FIXTURES[0]}`, change_note: `Removed ${SECRET_FIXTURES[1]}`, expected_revision: 1,
    });
    assert.equal(updated.revision, 2);
    assert.equal(updated.created_at, initial.created_at);
    const current = db.getContract(initial.id);
    assert.deepEqual(current.revisions.map(({ revision }) => revision), [2, 1]);
    assert.deepEqual(current.revisions[1], initial.revisions[0]);
    assert.equal(current.content, 'Corrected [REDACTED]');
    assert.equal(current.revisions[0].content, current.content);
    assert.equal(current.revisions[0].change_note, 'Removed [REDACTED]');
    assert.throws(() => db.upsertContract({ id: initial.id, content: 'stale', expected_revision: 1 }),
      (err) => err instanceof ConflictError && err.status === 409 && err.code === 'CONFLICT');
    assert.throws(() => db.upsertContract({ id: initial.id, kind: 'unknown' }), /Invalid contract kind/);
    assert.deepEqual(db.getContract(initial.id), current);

    db.db.exec(`
      CREATE TRIGGER fail_snapshot BEFORE INSERT ON contract_revisions
      BEGIN SELECT RAISE(ABORT, 'snapshot failed'); END;
    `);
    assert.throws(() => db.upsertContract({ id: initial.id, title: 'rejected', expected_revision: 2 }), /snapshot failed/);
    assert.deepEqual(db.getContract(initial.id), current);
    db.db.exec('DROP TRIGGER fail_snapshot');
    assert.equal(db.upsertContract({ id: initial.id, change_note: 'Next', expected_revision: '2' }).revision, 3);
    const [listed] = db.listContracts({ kind: 'pitfall', workspace_id: 'workspace-a', status: 'verified', limit: 1 });
    assert.ok(!Object.hasOwn(listed, 'content'));
    assert.equal(listed.preview, 'Corrected [REDACTED]');
    assert.equal(listed.revision, 3);
    assert.deepEqual(db.getDashboardState().contracts, [listed]);
    assert.deepEqual(db.listContracts({ kind: 'decision' }), []);
  } finally {
    secondary.close();
    db.close();
  }
  console.log('✓ SQLite v1 → v2 migration, revision rollback, redacted snapshots and optimistic locking across connections');
}

async function checkConcurrentDbOpen() {
  const dir = path.join(TMP_DIR, 'concurrent-db');
  const moduleUrl = pathToFileURL(path.join(PLUGIN_ROOT, 'dist', 'db.mjs')).href;
  const script = `
    import { HubDatabase } from ${JSON.stringify(moduleUrl)};
    await new Promise((resolve) => process.stdin.once('data', resolve));
    const db = new HubDatabase(process.argv[1]);
    if (db.isPrimaryOwner) db.createRun({ agentId: 'codex', action: 'codex_exec', title: 'Running', prompt: '' });
    console.log(JSON.stringify(db.isPrimaryOwner));
    process.stdin.resume();
    process.stdin.once('end', () => db.close());
  `;
  const workers = Array.from({ length: 4 }, () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir], { stdio: 'pipe' });
    const lines = readline.createInterface({ input: child.stdout });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const exited = once(child, 'close');
    const opened = Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(10000) }).then(([line]) => JSON.parse(line)),
      exited.then(([code]) => { throw new Error(`Concurrent SQLite worker exited (${code}) ${stderr}`); }),
    ]);
    return { child, exited, opened };
  });
  try {
    for (const { child } of workers) child.stdin.write('open');
    assert.equal((await Promise.all(workers.map(({ opened }) => opened))).filter(Boolean).length, 1);
    const db = new DatabaseSync(path.join(dir, 'hub.sqlite'), { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT count(*) AS runs FROM runs WHERE status = 'running'").get().runs, 1);
    } finally {
      db.close();
    }
  } finally {
    for (const { child } of workers) child.stdin.end();
    await Promise.all(workers.map(({ exited }) => exited));
  }
  assert.equal(fs.existsSync(path.join(dir, 'hub.lock')), false);
  console.log('✓ Concurrent first opens elect one SQLite owner and preserve its running task');
}

async function checkUsageCollectors(HubDatabase, { collectDshSessionUsage, collectAntigravityUsage }, config, runDshInspect) {
  const dir = path.join(TMP_DIR, 'usage-fixtures');
  const sessionsDir = path.join(dir, 'sessions');
  const brainDir = path.join(dir, 'brain');
  const workdir = path.join(dir, 'workspace');
  fs.mkdirSync(workdir, { recursive: true });
  const startedAt = Date.now() - 60_000;
  const finishedAt = startedAt + 30_000;
  const window = { startedAt, finishedAt };
  const dsh = { ...window, workdir: fs.realpathSync(workdir), sessionsDir };
  const agy = { ...window, brainDir };
  assert.equal(collectDshSessionUsage(dsh), null);
  assert.equal(collectAntigravityUsage(agy), null);

  writeDshFixture(sessionsDir, dsh.workdir, 'zstd', [
    dshMessage(startedAt - 3000, { inputTokens: 12, cacheReadTokens: 30, cacheWriteTokens: 3, outputTokens: 7 }),
    'incomplete{',
    { type: 'user/message', time: startedAt, data: { usage: { inputTokens: 999 } } },
    dshMessage(startedAt - 3001, { inputTokens: 999 }),
    dshMessage(finishedAt + 5001, { inputTokens: 999 }),
    dshMessage(startedAt, {}),
    dshMessage(startedAt, null),
    dshMessage(startedAt, { inputTokens: '999' }),
    dshMessage({ toString: 5 }, { inputTokens: 999 }),
  ]);
  writeDshFixture(sessionsDir, dsh.workdir, 'plain', [
    dshMessage(new Date(finishedAt + 5000).toISOString(), { inputTokens: 4, cacheReadTokens: 6, outputTokens: 5 }),
  ], false);
  const corrupt = writeDshFixture(sessionsDir, dsh.workdir, 'corrupt', []);
  fs.writeFileSync(corrupt, 'invalid zstd frame');
  const stale = writeDshFixture(sessionsDir, dsh.workdir, 'stale-file', [dshMessage(startedAt, { inputTokens: 999 })]);
  const staleTime = new Date(startedAt - 10_001);
  fs.utimesSync(stale, staleTime, staleTime);
  writeDshFixture(sessionsDir, path.join(dir, 'other'), 'other', [dshMessage(startedAt, { inputTokens: 7 })]);
  const oldBucket = writeDshFixture(sessionsDir, path.join(dir, 'old'), 'old', [
    dshMessage(startedAt, { inputTokens: 999 }),
  ]);
  fs.utimesSync(path.dirname(path.dirname(oldBucket)), staleTime, staleTime);
  assert.deepEqual(collectDshSessionUsage(dsh), { tokensIn: 55, tokensOut: 12, steps: 2, source: 'dsh_session' });
  assert.deepEqual(collectDshSessionUsage({ ...dsh, workdir: path.join(dir, 'missing') }),
    { tokensIn: 62, tokensOut: 12, steps: 3, source: 'dsh_session' });

  writeAntigravityFixture(brainDir, 'transcript', [
    antigravityTurn(startedAt - 2000, 15, 100, 9),
    'partial{',
    antigravityTurn(finishedAt + 5000, 8, undefined, 2),
    antigravityTurn(startedAt - 2001, 999, 0, 999),
    antigravityTurn(finishedAt + 5001, 999, 0, 999),
    antigravityTurn(startedAt, '999', 0, 999),
    antigravityTurn(startedAt, 999, 0, undefined),
    { created_at: { toString: 5 }, input_tokens: 999, output_tokens: 999 },
  ]);
  const staleTranscript = writeAntigravityFixture(brainDir, 'stale', [antigravityTurn(startedAt, 999, 0, 999)]);
  fs.utimesSync(staleTranscript, staleTime, staleTime);
  assert.deepEqual(collectAntigravityUsage(agy),
    { tokensIn: 123, tokensOut: 11, turns: 2, source: 'antigravity_transcript' });

  const db = new HubDatabase(path.join(dir, 'db'));
  try {
    const dshRun = addHistoricalRun(db, { ...window, workdir: dsh.workdir, status: 'timeout' });
    const agyRun = addHistoricalRun(db, { ...window, agentId: 'antigravity', executionKind: 'host', status: 'cancelled' });
    const unchanged = [
      addHistoricalRun(db, { ...window, workdir: dsh.workdir, executionKind: 'demo' }),
      addHistoricalRun(db, { ...window, workdir: dsh.workdir, tokensIn: 0, tokensOut: 0 }),
      addHistoricalRun(db, { ...window, agentId: 'codex' }),
      addHistoricalRun(db, { ...window, status: 'running' }),
      addHistoricalRun(db, { ...window, finishedAt: startedAt }),
      addHistoricalRun(db, { startedAt: 0, finishedAt: 10 }),
      addHistoricalRun(db, { startedAt: startedAt - 60_000, finishedAt: startedAt - 59_000 }),
    ];
    assert.deepEqual(db.backfillHistoricalUsage({ sessionsDir, brainDir }),
      { scanned: 3, updated: 2, dshUpdated: 1, antigravityUpdated: 1 });
    for (const [before, tokens_in, tokens_out] of [[dshRun, 55, 12], [agyRun, 123, 11]]) {
      const after = db.getRunDetail(before.id).run;
      assert.deepEqual({ ...after }, { ...before, tokens_in, tokens_out, usage_state: 'reported' });
    }
    for (const before of unchanged) assert.deepEqual(db.getRunDetail(before.id).run, before);
    assert.deepEqual(db.backfillHistoricalUsage({ sessionsDir, brainDir }),
      { scanned: 1, updated: 0, dshUpdated: 0, antigravityUpdated: 0 });

    const live = await runDshInspect({
      db, config, workdir, prompt: 'Read-only usage fixture',
      onRunCreated(run) {
        writeDshFixture(DSH_SESSIONS_DIR, run.workdir, 'live', [
          dshMessage(run.started_at, { inputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 5, outputTokens: 7 }),
        ]);
      },
    });
    assert.deepEqual([live.status, live.usage_state, live.tokens_in, live.tokens_out], ['succeeded', 'reported', 10, 7]);
    fs.rmSync(DSH_SESSIONS_DIR, { recursive: true, force: true });
  } finally {
    db.close();
  }
  console.log('✓ Real Zstandard and transcript fixtures, time and cache accounting, live DSH reporting and idempotent backfill');
}

async function checkUsageAndRedaction(HubDatabase, config, runDshInspect) {
  const db = new HubDatabase(path.join(TMP_DIR, 'usage-guard'));
  const add = (agentId, action) => db.createRun({ agentId, action, title: 'Test run', prompt: 'Test' });
  try {
    const codex = add('codex', 'codex_plan');
    const host = db.syncOrchestratorStatus({ status: 'running', currentTask: 'Host execution' }).run;
    db.syncOrchestratorStatus({ status: 'idle' });
    assert.equal(host.execution_kind, 'host');
    assert.equal(host.source, 'host');
    db.updateRunTokens(codex.id, undefined, '');
    assert.equal(db.getRunDetail(codex.id).run.usage_state, 'unknown');
    db.updateRunTokens(codex.id, 0, 0);
    assert.equal(db.getRunDetail(codex.id).run.usage_state, 'reported');
    db.appendLog(codex.id, 'stdout', SECRET_FIXTURES.slice(0, -1).join('\n'));
    for (const line of SECRET_FIXTURES.at(-1).split('\n')) db.appendLog(codex.id, 'stderr', line);
    db.appendLog(codex.id, 'stderr', 'visible after PEM');
    const secretText = SECRET_FIXTURES.join('\n');
    db.finishRun(codex.id, { status: 'failed', summary: secretText, errorText: secretText, outputText: secretText });
    const detail = db.getRunDetail(codex.id);
    assert.deepEqual(detail.logs.map(({ line }) => line), [
      '[REDACTED]\n'.repeat(4) + '[REDACTED]', '[REDACTED]', 'visible after PEM',
    ]);
    for (const text of [detail.run.summary, detail.run.error_text, detail.run.output_text]) {
      assert.equal(text, SECRET_FIXTURES.map(() => '[REDACTED]').join('\n'));
    }

    const gitDir = path.join(TMP_DIR, 'git-guard');
    fs.mkdirSync(gitDir);
    execFileSync('git', ['init', '-q', gitDir]);
    assert.equal((await runDshInspect({ db, config, workdir: gitDir, prompt: 'Read-only check' })).readonly_ok, 1);
    const demoConfig = { ...config, demoMode: true, dsh: { ...config.dsh, bin: path.join(TMP_DIR, 'missing-dsh') } };
    const demo = await runDshInspect({ db, config: demoConfig, workdir: TMP_DIR, prompt: 'Demo' });
    assert.equal(demo.execution_kind, 'demo');
    assert.ok(demo.tokens_in > 0);

    const old = add('codex', 'codex_exec');
    db.db.prepare('UPDATE runs SET started_at = ? WHERE id = ?').run(Date.now() - 8 * 86400000, old.id);
    db.finishRun(old.id, { status: 'timeout', tokensIn: 12, tokensOut: 34 });
    const report = db.getUsageReport({});
    assert.deepEqual(report.totals, {
      total_runs: 3, delegated_runs: 2, delegation_ratio: 2 / 3, succeeded: 2, failed: 1, timeout: 0,
      cancelled: 0, tokens_in: 0, tokens_out: 0, usage_reported: 1, usage_unknown: 2, demo_runs: 1,
    });
    const dsh = report.by_agent.find(({ agent_id }) => agent_id === 'dsh');
    assert.equal(dsh.tokens_in, null);
    assert.equal(dsh.tokens_out, null);
    const codexUsage = report.by_agent.find(({ agent_id }) => agent_id === 'codex');
    assert.equal(codexUsage.tokens_in, 0);
    assert.equal(codexUsage.tokens_out, 0);
    assert.deepEqual(db.getUsageReport({ window: '24h' }).totals, report.totals);
    const all = db.getUsageReport({ window: 'all' }).totals;
    assert.equal(all.tokens_in, 12);
    assert.equal(all.tokens_out, 34);
    assert.equal(all.timeout, 1);
    assert.deepEqual(db.getUsageReport({ window: '30d' }).totals, all);
    assert.throws(() => db.getUsageReport({ window: '5d' }), /Invalid usage window/);

    const content = '接口契约'.repeat(100);
    const contract = db.upsertContract({ title: 'Contract', content });
    const snapshot = db.getDashboardState();
    assert.deepEqual(snapshot.usage7d, report);
    assert.deepEqual(snapshot.contracts.map((row) => ({ ...row })), [{
      id: contract.id, title: 'Contract', status: 'aligned', kind: 'contract', workspace_id: '', revision: 1, file_path: '',
      preview: content.slice(0, 240), content_length: content.length,
      created_at: contract.created_at, updated_at: contract.updated_at,
    }]);
    assert.equal(db.getContract(contract.id).content, content);
    console.log('✓ Secret redaction before persistence, reported zero, true usage windows, demo isolation and compact contracts');
  } finally {
    db.close();
  }
}

async function checkSpawnFailureFinalization(HubDatabase, config, runners) {
  const bin = path.join(TMP_DIR, 'bad-interpreter');
  fs.writeFileSync(bin, '#!/nonexistent-ai-hub-test-interpreter\n', { mode: 0o755 });
  const db = new HubDatabase(path.join(TMP_DIR, 'spawn-failure'));
  const failedConfig = { ...config, codex: { ...config.codex, bin }, dsh: { ...config.dsh, bin } };
  const finished = new Set();
  const lateLogs = [];
  db.on('run_finished', ({ id }) => finished.add(id));
  db.on('run_log', ({ runId, line }) => {
    if (finished.has(runId)) lateLogs.push(line);
  });
  try {
    for (const run of runners) {
      const failed = await run({ db, config: failedConfig, prompt: 'Fixture', workdir: TMP_DIR });
      assert.equal(failed.status, 'failed');
      assert.match(failed.error_text, /ENOENT/);
    }
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(finished.size, runners.length);
    assert.deepEqual(lateLogs, [], 'The close event must not write to SQLite after a spawn error finalized the run');
    console.log('✓ Runner spawn errors finalize once and leave no late database writes');
  } finally {
    db.close();
  }
}

function checkWaitRunWithoutListener(dataDir, port, token) {
  const preload = path.join(TMP_DIR, 'mock-wait-http.mjs');
  const run = {
    id: 'simulated-run', status: 'succeeded', agent_id: 'dsh', action: 'dsh_inspect', title: 'Simulated wait',
    readonly_ok: null, findings_count: 0, output_text: 'Wait completed from the SSE event',
  };
  fs.writeFileSync(preload, `
    import assert from 'node:assert/strict';
    import { EventEmitter } from 'node:events';
    import http from 'node:http';
    import { Readable } from 'node:stream';
    const run = ${JSON.stringify(run)};
    const seen = [];
    http.get = (options, callback) => {
      assert.equal(options.port, ${port});
      assert.equal(options.headers.Authorization, 'Bearer ' + process.env.VERIFY_WAIT_TOKEN);
      seen.push(options.path);
      const isSse = options.path === '/api/events';
      const response = Readable.from([isSse
        ? 'event: run_finished\\ndata: ' + JSON.stringify(run) + '\\n\\n'
        : JSON.stringify({ run: { id: run.id, status: 'running' } })]);
      response.statusCode = 200;
      const request = new EventEmitter();
      request.destroy = () => response.destroy();
      queueMicrotask(() => callback(response));
      return request;
    };
    process.once('exit', () => assert.deepEqual(seen, ['/api/runs/simulated-run', '/api/events']));
  `);
  const waitScript = path.join(PLUGIN_ROOT, 'dist', 'wait-run.mjs');
  const env = { ...process.env, AI_HUB_DATA_DIR: dataDir };
  delete env.AI_HUB_TOKEN;
  for (const [expected, args, envToken] of [
    [token, [], undefined],
    ['1'.repeat(64), [], '1'.repeat(64)],
    ['2'.repeat(64), ['--token', '2'.repeat(64)], '1'.repeat(64)],
  ]) {
    const waitEnv = { ...env, VERIFY_WAIT_TOKEN: expected };
    if (envToken) waitEnv.AI_HUB_TOKEN = envToken;
    const output = execFileSync(process.execPath, ['--import', pathToFileURL(preload).href, waitScript,
      '--timeout', '3', ...args, run.id], { env: waitEnv, encoding: 'utf8', timeout: 5000 });
    assert.match(output, /Wait completed from the SSE event/);
  }
  console.log('✓ wait-run uses file, environment and explicit tokens for authenticated run lookup and SSE');
}

async function checkHttpContractRoutes(request) {
  const route = '/api/contracts';
  for (const [method, url] of [['GET', route], ['GET', `${route}/missing`], ['POST', route]]) {
    assert.equal((await request(method, url, null, {})).status, 401);
  }
  const decision = { title: 'Decision', kind: 'decision', workspace_id: 'http workspace', content: 'Initial' };
  const created = await request('POST', route, decision);
  assert.equal(created.status, 200);
  const { id } = created.body.contract;
  const updated = await request('POST', route, {
    id, content: 'Approved', status: 'verified', expected_revision: 1, change_note: 'Approved by review',
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.contract.revision, 2);
  assert.equal(updated.body.contract.kind, 'decision');
  const conflict = await request('POST', route, { id, content: 'Stale', expected_revision: 1 });
  assert.equal(conflict.status, 409);
  assert.deepEqual(conflict.body, { error: `Contract ${id} is at revision 2`, code: 'CONFLICT' });
  assert.equal((await request('POST', route, { ...decision, kind: 'invalid' })).status, 400);
  const detail = await request('GET', `${route}/${id}`);
  assert.deepEqual(detail.body.revisions.map(({ revision, content, change_note }) => [revision, content, change_note]),
    [[2, 'Approved', 'Approved by review'], [1, 'Initial', '']]);
  for (const other of [
    { ...decision, kind: 'pitfall', status: 'verified' },
    { ...decision, workspace_id: 'another workspace', status: 'verified' },
    { ...decision, status: 'draft' },
  ]) {
    assert.equal((await request('POST', route, other)).status, 200);
  }
  const { body: { contracts } } = await request('GET', `${route}?kind=decision&workspace_id=http%20workspace&status=verified`);
  assert.deepEqual(contracts.map(({ id }) => id), [id]);
  assert.equal(contracts[0].revision, 2);
  assert.ok(!Object.hasOwn(contracts[0], 'content'));
  console.log('✓ Authenticated HTTP contract writes, conflict responses, immutable revisions and filtered lists');
}

function simulatedHttpRequest(server, host, serviceToken) {
  return (method, url, body, headers = { 'x-ai-hub-token': serviceToken }) => new Promise((resolve) => {
    const req = Readable.from(Array.isArray(body) ? body : body === undefined || body === null ? [] : [JSON.stringify(body)]);
    Object.assign(req, { method, url, headers: { host, ...headers } });
    const res = {
      writeHead(status, responseHeaders) {
        Object.assign(this, { status, headers: responseHeaders, headersSent: true });
      },
      end(data, sent) {
        sent?.();
        const isJson = this.headers['Content-Type'].startsWith('application/json');
        resolve({ status: this.status, headers: this.headers, body: isJson ? JSON.parse(data) : String(data),
          destroyed: req.destroyed });
      },
    };
    server.emit('request', req, res);
  });
}

function liveHttpRequest(origin, serviceToken) {
  return async (method, route, body, headers = { authorization: 'Bearer ' + serviceToken }) => {
    const response = await fetch(origin + route, {
      method, headers, body: body == null ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    return {
      status: response.status, headers: Object.fromEntries(response.headers),
      body: response.headers.get('content-type')?.startsWith('application/json')
        ? await response.json() : await response.text(),
    };
  };
}

async function checkBrowserAuth(request, createBootstrap, origin, serviceToken) {
  const page = await request('GET', '/', null, {});
  assert.equal(page.status, 200);
  assert.equal(page.headers['set-cookie'] ?? page.headers['Set-Cookie'], undefined);
  assert.ok(!page.body.includes(serviceToken));
  assert.doesNotMatch(page.body, /<meta[^>]+name=["']ai-hub-token/);
  const session = '/api/auth/session';
  const exchange = '/api/auth/exchange';
  const login = '/api/auth/login';
  const logout = '/api/auth/logout';
  assert.deepEqual((await request('GET', session)).body, { authenticated: false });
  assert.deepEqual((await request('GET', session, null, { cookie: 'ai_hub_session=' + serviceToken })).body,
    { authenticated: false });
  assert.equal((await request('POST', login, { token: 'wrong' }, {})).status, 401);
  const bootstrap = await createBootstrap();
  assert.equal(new URL(bootstrap.url).searchParams.get('bootstrap'), bootstrap.token);
  assert.equal(new URL(bootstrap.url).origin, origin);
  assert.ok(bootstrap.expiresAt > Date.now() && bootstrap.expiresAt <= Date.now() + 60_000);
  assert.notEqual(bootstrap.token, serviceToken);
  const input = { bootstrap_token: bootstrap.token };
  const denied = await request('POST', exchange, input, { origin: origin.replace('127.0.0.1', 'localhost') });
  assert.equal(denied.status, 403);
  const exchanges = await Promise.all([request('POST', exchange, input, { origin }), request('POST', exchange, input, { origin })]);
  assert.deepEqual(exchanges.map(({ status }) => status).sort(), [200, 401]);
  assert.equal(exchanges.find(({ status }) => status === 401).body.code, 'AUTH_REQUIRED');
  const signedIn = exchanges.find(({ status }) => status === 200);
  const signedInCookie = signedIn.headers['Set-Cookie'] ?? signedIn.headers['set-cookie'];
  assert.match(signedInCookie, /^ai_hub_session=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\/$/);
  const cookie = signedInCookie.split(';', 1)[0];
  const { csrfToken } = signedIn.body;
  assert.match(csrfToken, /^[a-f0-9]{64}$/);
  assert.notEqual(csrfToken, serviceToken);
  assert.ok(!cookie.includes(serviceToken) && !cookie.includes(csrfToken));
  assert.deepEqual(signedIn.body, { ok: true, csrfToken });
  const browser = { cookie, origin };
  const writeHeaders = { ...browser, 'x-ai-hub-csrf': csrfToken };
  assert.deepEqual((await request('GET', session, null, browser)).body, { authenticated: true, csrfToken });
  assert.equal((await request('GET', '/api/state', null, browser)).status, 200);
  for (const [method, route] of [
    ['POST', '/api/v3/workspaces'], ['PATCH', '/api/v3/conversations/missing'], ['DELETE', '/api/v3/workspaces/missing'],
    ['POST', logout],
  ]) {
    assert.equal((await request(method, route, {}, browser)).body.code, 'AUTH_REQUIRED');
  }
  const manual = await request('POST', login, { token: serviceToken }, { origin });
  assert.equal(manual.status, 200);
  assert.ok(manual.body.csrfToken && manual.body.csrfToken !== csrfToken);
  assert.equal((await request('POST', '/api/v3/workspaces', {}, { ...browser, 'x-ai-hub-csrf': manual.body.csrfToken })).status, 401);
  const workspace = { root_path: path.join(TMP_DIR, 'csrf-workspace'), name: 'CSRF workspace' };
  assert.equal((await request('POST', '/api/v3/workspaces', workspace, writeHeaders)).status, 200);
  const ended = await request('POST', logout, {}, writeHeaders);
  assert.equal(ended.status, 200);
  assert.match(ended.headers['Set-Cookie'] ?? ended.headers['set-cookie'], /Max-Age=0/);
  assert.deepEqual((await request('GET', session, null, browser)).body, { authenticated: false });
  assert.equal((await request('GET', '/api/state', null, browser)).status, 401);
}

async function eventually(check) {
  const deadline = Date.now() + 5000;
  do {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for the expected state');
}

async function openSseStream({ server, origin, route, headers, onData }) {
  let closed = false;
  if (server) {
    const res = Object.assign(new EventEmitter(), {
      writeHead(status, headers) {
        assert.equal(status, 200);
        assert.match(headers['Content-Type'], /^text\/event-stream/);
      },
      write(text) {
        assert.equal(closed, false, 'SSE stream received a write after end');
        onData(text);
      },
      end() {
        if (closed) return;
        closed = true;
        this.writableEnded = true;
        this.emit('close');
      },
    });
    const req = Object.assign(Readable.from([]), { method: 'GET', url: route,
      headers: { ...headers, host: new URL(origin).host } });
    server.emit('request', req, res);
    return { get closed() { return closed; }, close: () => res.end() };
  }
  const controller = new AbortController();
  const response = await fetch(origin + route, {
    headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const read = (async () => {
    try {
      for await (const text of response.body.pipeThrough(new TextDecoderStream())) onData(text);
      closed = true;
    } catch (err) {
      if (!controller.signal.aborted) throw err;
    }
  })();
  read.catch(() => {});
  return { get closed() { return closed; }, async close() { controller.abort(); await read; } };
}

async function openConversationStream({ server, origin, token, route, headers = {} }) {
  const events = [];
  let buffer = '';
  const append = (text) => {
    buffer += text;
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const lines = frame.split('\n');
      const data = lines.find((line) => line.startsWith('data: '));
      if (!data) continue;
      const event = JSON.parse(data.slice(6));
      assert.ok(lines.includes('event: conversation_event'));
      assert.ok(lines.includes('id: ' + event.seq));
      events.push(event);
    }
  };
  const stream = await openSseStream({ server, origin, route,
    headers: { authorization: 'Bearer ' + token, ...headers }, onData: append });
  return { events, close: stream.close };
}

async function checkLogoutStreams({ request, server, origin, token, conversationId }) {
  const login = await request('POST', '/api/auth/login', { token }, { origin });
  assert.equal(login.status, 200);
  const cookie = (login.headers['Set-Cookie'] ?? login.headers['set-cookie']).split(';', 1)[0];
  const browser = { cookie, origin };
  const bearer = { authorization: 'Bearer ' + token };
  const route = '/api/v3/conversations/' + conversationId;
  const paths = ['/api/events', route + '/stream'];
  const output = { browser: ['', ''], service: ['', ''] };
  const open = (client, headers) => Promise.all(paths.map((route, index) =>
    openSseStream({ server, origin, route, headers, onData: (text) => { output[client][index] += text; } })));
  const loggedOut = await open('browser', browser);
  const service = await open('service', bearer);
  try {
    await eventually(() => output.browser.every(Boolean) && output.service.every(Boolean));
    const logout = await request('POST', '/api/auth/logout', {}, { ...browser, 'x-ai-hub-csrf': login.body.csrfToken });
    assert.equal(logout.status, 200);
    if (server) assert.ok(loggedOut.every(({ closed }) => closed));
    else await eventually(() => loggedOut.every(({ closed }) => closed));
    const receivedBefore = [...output.browser];
    for (const url of paths) assert.equal((await request('GET', url, null, browser)).status, 401);
    const marker = 'Private turn after browser logout';
    const posted = await request('POST', route + '/turns', { mode: 'plan', prompt: marker }, bearer);
    assert.equal(posted.status, 201);
    await eventually(() => output.service.every((text) => text.includes(marker)));
    assert.ok(service.every(({ closed }) => !closed));
    assert.deepEqual(output.browser, receivedBefore);
  } finally {
    await Promise.all([...loggedOut, ...service].map((stream) => stream.close()));
  }
  console.log('✓ Logout closes both browser SSE streams while authenticated service streams keep receiving events');
}

async function checkWarRoom(request, openStream, dataDir) {
  const workspaces = '/api/v3/workspaces';
  const conversations = '/api/v3/conversations';
  const workspaceRoot = path.join(TMP_DIR, 'war-room-workspace');
  const otherRoot = path.join(TMP_DIR, 'war-room-other');
  fs.mkdirSync(workspaceRoot);
  fs.mkdirSync(otherRoot);
  const workspace = async (root_path) => (await request('POST', workspaces, { root_path, name: 'HTTP workspace' })).body.workspace;
  const ws = await workspace(workspaceRoot);
  const other = await workspace(otherRoot);
  const created = await request('POST', conversations, { workspace_id: ws.id, title: 'War Room', lead_adapter_id: 'codex' });
  assert.equal(created.status, 201);
  const { conversation } = created.body;
  const route = conversations + '/' + conversation.id;
  const submit = (body) => request('POST', route + '/turns', body);
  const get = async () => (await request('GET', route)).body;
  const events = async () => (await request('GET', route + '/events')).body.events;
  const countCodex = () => fs.readFileSync(SPAWN_LOG, 'utf8').split('\n').filter((line) => line === 'codex-task').length;
  const resultFor = (id) => eventually(async () => {
    const state = await get();
    const turn = state.turns.find((entry) => entry.id === id);
    if (!turn || turn.status === 'running') return;
    return { ...state, turn, turnJobs: state.jobs.filter((job) => job.turn_id === id),
      results: state.messages.filter((message) => message.turn_id === id && message.role !== 'user') };
  });
  const run = async (body) => {
    const response = await submit(body);
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return resultFor(response.body.turn.id);
  };

  for (const [method, target] of [
    ['GET', workspaces], ['POST', workspaces], ['GET', conversations], ['POST', conversations],
    ['GET', route], ['GET', route + '/events'], ['GET', route + '/stream'],
    ['POST', route + '/turns'], ['PATCH', route], ['GET', workspaces + '/' + ws.id + '/diff'],
  ]) {
    assert.equal((await request(method, target, null, {})).status, 401);
  }
  assert.equal((await request('POST', workspaces, { root_path: 'relative', name: 'Invalid' })).status, 400);
  assert.equal((await request('POST', conversations, { workspace_id: 'missing', title: 'Invalid' })).status, 404);
  assert.equal((await request('GET', conversations + '/missing/events')).status, 404);
  assert.equal((await request('GET', conversations + '/missing/stream')).status, 404);
  assert.equal((await request('GET', route + '/stream?after_seq=-1')).status, 400);
  assert.equal((await request('GET', conversations + '/missing')).status, 404);
  assert.equal((await request('PATCH', route, { archived: 'false' })).status, 400);
  const renamed = await request('PATCH', route, { title: 'Renamed War Room', archived: true });
  assert.deepEqual([renamed.body.conversation.title, renamed.body.conversation.archived], ['Renamed War Room', 1]);
  assert.deepEqual((await request('GET', conversations + '?workspace_id=' + ws.id)).body, { conversations: [] });
  assert.equal((await request('PATCH', route, { archived: false })).body.conversation.archived, 0);
  for (const body of [{ prompt: true }, { prompt: 'Invalid mode', mode: 'unknown' },
    { prompt: 'Invalid targets', targets: [] }, { prompt: 'Duplicate targets', targets: ['codex', 'codex'] },
    { prompt: 'Invalid resume', resume: 'false' }]) {
    assert.equal((await submit(body)).status, 400);
  }

  const prompt = 'Review ' + SECRET_FIXTURES[0];
  const input = { prompt, mode: 'plan', idempotency_key: 'http-turn', conversation_id: 'path-takes-precedence' };
  const startCount = countCodex();
  const submissions = await Promise.all([submit(input), submit(input)]);
  assert.deepEqual(submissions.map(({ status }) => status).sort(), [200, 201]);
  const first = submissions.find(({ status }) => status === 201).body;
  const repeated = submissions.find(({ status }) => status === 200).body;
  assert.equal(first.duplicate, false);
  assert.equal(repeated.duplicate, true);
  assert.equal(first.turn.conversation_id, conversation.id);
  assert.equal(first.message.content, 'Review [REDACTED]');
  assert.deepEqual(repeated.jobs.map(({ id }) => id), first.jobs.map(({ id }) => id));
  assert.deepEqual(repeated.message, first.message);
  for (const changes of [{ prompt: prompt + 'a' }, { mode: 'inspect' }, { targets: ['dsh'] },
    { resume: false }, { use_worktree: true }, { high_risk: true }]) {
    const conflict = await submit({ ...input, ...changes });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'CONFLICT');
  }
  const firstEnd = await resultFor(first.turn.id);
  const [assistant] = firstEnd.results;
  assert.equal(countCodex(), startCount + 1);
  assert.equal(firstEnd.turn.status, 'succeeded');
  assert.equal(firstEnd.turnJobs[0].status, 'succeeded');
  assert.equal(assistant.role, 'assistant');
  assert.match(assistant.content, /Mock Codex Plan/);
  assert.equal(assistant.run_id, firstEnd.turnJobs[0].run_id);
  assert.deepEqual(firstEnd.sessions.map(({ workspace_id, native_session_id, permission_level, last_run_id }) =>
    [workspace_id, native_session_id, permission_level, last_run_id]),
  [[ws.id, 'thr_mock_987654', 'read-only', assistant.run_id]]);
  const firstEvents = await events();
  assert.equal(firstEvents[0].seq, first.event.seq);
  assert.deepEqual(firstEvents.filter(({ type }) => type === 'job.state').map((event) => JSON.parse(event.payload_json).status),
    ['running', 'succeeded']);
  const runDetail = (await request('GET', '/api/runs/' + assistant.run_id)).body;
  const logs = firstEvents.filter(({ type }) => type === 'log.append');
  assert.deepEqual(logs.map(({ log_id }) => log_id), runDetail.logs.map(({ id }) => id));
  assert.equal(logs[0].run_id, assistant.run_id);
  assert.equal(JSON.parse(logs[0].payload_json).preview, runDetail.logs[0].line.slice(0, 500));
  assert.deepEqual(firstEvents.filter(({ type }) => type === 'usage.reported').map(({ payload_json }) => JSON.parse(payload_json)),
    [{ tokens_in: 1234, tokens_out: 456 }]);
  assert.equal(firstEvents.at(-1).type, 'message.final');
  assert.ok(!JSON.stringify(firstEvents).includes(SECRET_FIXTURES[0]));

  const replay = await openStream(route + '/stream?after_seq=' + first.event.seq);
  let disconnectedAt;
  try {
    await eventually(() => replay.events.length >= firstEvents.length - 1);
    assert.deepEqual(replay.events, firstEvents.slice(1));
    const second = await run({ prompt: 'Follow up', mode: 'plan' });
    assert.match(second.results[0].content, /resumed_thr=yes/);
    assert.equal(second.sessions[0].last_run_id, second.turnJobs[0].run_id);
    await eventually(() => replay.events.at(-1)?.turn_id === second.turn.id && replay.events.at(-1)?.type === 'message.final');
    disconnectedAt = replay.events.at(-1).seq;
  } finally {
    await replay.close();
  }
  const review = await run({ prompt: 'Follow-up review', mode: 'review', high_risk: true });
  assert.equal(review.turnJobs[0].action, 'codex_review');
  assert.match(review.results[0].content, /resumed_thr=yes[\s\S]*sandbox=read-only/);
  const reconnect = await openStream(route + '/stream?after_seq=' + disconnectedAt);
  try {
    const catchup = (await events()).filter(({ seq }) => seq > disconnectedAt);
    await eventually(() => reconnect.events.length >= catchup.length);
    assert.deepEqual(reconnect.events, catchup);
    const write = await run({ prompt: 'Execute in the same workspace', mode: 'exec', use_worktree: true });
    assert.equal(write.turnJobs[0].action, 'codex_exec');
    assert.match(write.results[0].content, /sandbox=workspace-write worktree=yes/);
    assert.doesNotMatch(write.results[0].content, /resumed_thr/);
    assert.equal(write.sessions.find(({ permission_level }) => permission_level === 'workspace-write').workspace_id, ws.id);
    await eventually(() => reconnect.events.at(-1)?.turn_id === write.turn.id && reconnect.events.at(-1)?.type === 'message.final');
    assert.deepEqual(reconnect.events, (await events()).filter(({ seq }) => seq > disconnectedAt));
    assert.equal(replay.events.at(-1).seq, disconnectedAt);
  } finally {
    await reconnect.close();
  }

  const raw = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
  try {
    raw.prepare('UPDATE conversations SET workspace_id = ? WHERE id = ?').run(other.id, conversation.id);
    const freshWorkspace = await run({ prompt: 'Plan in the other workspace', mode: 'plan' });
    assert.doesNotMatch(freshWorkspace.results[0].content, /resumed_thr/);
    assert.equal(freshWorkspace.sessions.filter(({ permission_level }) => permission_level === 'read-only').length, 2);
    raw.prepare('UPDATE conversations SET workspace_id = ? WHERE id = ?').run(ws.id, conversation.id);
  } finally {
    raw.close();
  }
  const forced = await run({ prompt: 'Start a fresh thread', mode: 'plan', resume: false });
  assert.doesNotMatch(forced.results[0].content, /resumed_thr/);

  const heldCount = countCodex();
  fs.rmSync(RELEASE_CODEX, { force: true });
  fs.rmSync(CODEX_PID, { force: true });
  const held = await submit({ prompt: 'HOLD_CODEX_TEST', mode: 'exec' });
  try {
    const blocked = await run({ prompt: 'Write lock failure', mode: 'exec' });
    assert.equal(blocked.turn.status, 'failed');
    assert.equal(blocked.turnJobs[0].run_id, null);
    assert.match(blocked.results[0].content, /已有 Codex 写任务/);
    assert.deepEqual((await events()).filter(({ turn_id, type }) => turn_id === blocked.turn.id && type === 'job.state')
      .map(({ payload_json }) => JSON.parse(payload_json).status), ['failed']);
  } finally {
    fs.writeFileSync(RELEASE_CODEX, '');
    try {
      await resultFor(held.body.turn.id);
    } finally {
      fs.rmSync(RELEASE_CODEX, { force: true });
      fs.rmSync(CODEX_PID, { force: true });
    }
  }
  assert.equal(countCodex(), heldCount + 1);

  const beforeBlind = (await get()).sessions;
  const blindSubmission = await submit({ prompt: 'HOLD_DSH_TEST Compare independent plans', mode: 'blind_plan' });
  assert.equal(blindSubmission.status, 201);
  assert.deepEqual(blindSubmission.body.jobs.map(({ action, status }) => [action, status]),
    [['codex_plan', 'running'], ['dsh_inspect', 'running']]);
  const [codexJob] = blindSubmission.body.jobs;
  try {
    const state = await eventually(async () => {
      const detail = await get();
      if (detail.jobs.find(({ id }) => id === codexJob.id)?.status === 'succeeded') return detail;
    });
    assert.equal(state.jobs.find(({ id }) => id === blindSubmission.body.jobs[1].id).status, 'running');
    assert.equal((await request('POST', '/api/clear', {})).status, 200);
    assert.equal((await request('GET', '/api/runs/' + codexJob.run_id)).status, 404);
  } finally {
    fs.writeFileSync(RELEASE_DSH, '');
  }
  const blind = await resultFor(blindSubmission.body.turn.id);
  assert.equal(blind.turn.status, 'succeeded');
  assert.deepEqual(blind.sessions, beforeBlind);
  assert.deepEqual(blind.results.map(({ role }) => role), ['blind_compare']);
  assert.match(blind.results[0].content, /Mock Codex Plan[\s\S]*Independent DSH plan/);
  assert.doesNotMatch(blind.results[0].content, /resumed_thr/);
  const comparison = JSON.parse(blind.results[0].metadata_json).results;
  assert.deepEqual(comparison.map(({ job_id, run_id, agent_id, status }) => [job_id, run_id, agent_id, status]),
    blind.turnJobs.map(({ id, run_id, agent_id }) => [id, agent_id === 'codex' ? codexJob.run_id : run_id, agent_id, 'succeeded']));
  assert.deepEqual(comparison[0].tokens, { input: 1234, output: 456 });
  assert.ok(comparison.every(({ summary }) => summary));

  const explicit = await run({ prompt: '@codex Check the contract', targets: ['dsh'], mode: 'review' });
  assert.deepEqual(explicit.turnJobs.map(({ action }) => action), ['dsh_inspect']);
  const everyone = await run({ prompt: '@all Review the plan', mode: 'inspect' });
  assert.deepEqual(everyone.turnJobs.map(({ action }) => action), ['codex_plan', 'dsh_inspect']);
  assert.deepEqual(everyone.results.map(({ role }) => role), ['assistant', 'assistant']);

  const dsh = await submit({ prompt: '@dsh SLEEP_TEST' });
  assert.equal(dsh.body.jobs[0].agent_id, 'dsh');
  const cancel = () => request('POST', '/api/v3/jobs/' + dsh.body.jobs[0].id + '/cancel', {});
  const cancelled = await cancel();
  assert.equal(cancelled.body.job.status, 'cancelled');
  assert.equal((await resultFor(dsh.body.turn.id)).turn.status, 'cancelled');
  assert.deepEqual((await cancel()).body, cancelled.body);
  assert.equal((await request('POST', '/api/v3/jobs/missing/cancel', {})).status, 404);
  console.log('✓ War Room dispatch, resume and isolation, idempotency, blind comparison, lock failure, cancellation and SSE cursor');
}

async function checkWorkspaceDiff(request) {
  const root = path.join(TMP_DIR, 'git-diff-fixture');
  const outside = path.join(TMP_DIR, 'non-git-fixture');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '-b', 'diff-test');
  const changed = 'a file.txt';
  const file = path.join(root, changed);
  fs.writeFileSync(file, 'original\n');
  git('add', '--', changed);
  const workspaceRoute = async (root_path) => {
    const { workspace } = (await request('POST', '/api/v3/workspaces', { root_path, name: 'Diff fixture' })).body;
    return '/api/v3/workspaces/' + workspace.id + '/diff';
  };
  const route = await workspaceRoute(root);
  fs.appendFileSync(file, 'uncommitted change\n');
  const initial = (await request('GET', route)).body;
  assert.deepEqual(initial.files, [{ path: changed, status: 'AM', added: 2, deleted: 0 }]);
  assert.match(initial.diff_text, /\+uncommitted change/);
  git('-c', 'user.name=AI Hub Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Fixture');
  fs.writeFileSync(file, 'replacement\n');
  git('add', '--', changed);
  fs.appendFileSync(file, SECRET_FIXTURES[0] + '\n');
  fs.writeFileSync(path.join(root, 'untracked.txt'), 'untracked\n');
  const diff = await request('GET', route);
  assert.equal(diff.status, 200);
  assert.deepEqual(diff.body.files, [
    { path: changed, status: 'MM', added: 2, deleted: 1 },
    { path: 'untracked.txt', status: '??', added: 0, deleted: 0 },
  ]);
  assert.equal(diff.body.branch, 'diff-test');
  assert.equal(diff.body.is_git, true);
  assert.equal(diff.body.truncated, false);
  assert.match(diff.body.diff_text, /-original\n\+replacement\n\+\[REDACTED\]/);
  fs.appendFileSync(file, '界'.repeat(100_000) + '\n');
  const large = (await request('GET', route)).body;
  assert.equal(large.truncated, true);
  assert.ok(Buffer.byteLength(large.diff_text) <= 256 * 1024);
  assert.ok(!large.diff_text.includes(SECRET_FIXTURES[0]));
  assert.deepEqual((await request('GET', await workspaceRoute(outside))).body,
    { is_git: false, branch: '', files: [], diff_text: '' });
  assert.equal((await request('GET', '/api/v3/workspaces/missing/diff')).status, 404);
  console.log('✓ Workspace Git status and numstat, diff redaction and byte cap, and non-Git fallback');
}

async function checkPluggableAdapterWarRoom(request, dataDir) {
  const before = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8');
  for (const [patch, message] of [
    [{ claude: { extraArgs: ['--mcp-config=file'] } }, /claude.extraArgs/],
    [{ gemini: { extraArgs: ['--approval-mode', 'yolo'] } }, /gemini.extraArgs/],
    [{ customAdapters: [{ ...customAdapter, envAllowPrefixes: ['AWS_'] }] }, /envAllowPrefixes/],
  ]) {
    const response = await request('POST', '/api/config', patch);
    assert.equal(response.status, 400);
    assert.match(response.body.error, message);
  }
  assert.equal(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'), before);
  const configured = await request('POST', '/api/config', {
    claude: { bin: mockClaude, enabled: true, extraArgs: ['--model', 'fixture'] },
    gemini: { bin: mockGemini, enabled: true },
    customAdapters: [customAdapter, { ...customAdapter, id: 'offtool', enabled: false }],
    extraPaths: [MOCK_BIN_DIR],
  });
  assert.equal(configured.status, 200, JSON.stringify(configured.body));
  const descriptors = configured.body.adapters;
  assert.equal(descriptors.find(({ id }) => id === 'mytool').resolvedBin, mockCustom);
  assert.equal(descriptors.find(({ id }) => id === 'offtool').enabled, false);

  const workspaces = '/api/v3/workspaces';
  const conversations = '/api/v3/conversations';
  const root = path.join(TMP_DIR, 'new-adapter-workspace');
  fs.mkdirSync(root);
  const workspace = (await request('POST', workspaces, { root_path: root, name: 'Adapter workspace' })).body.workspace;
  const { conversation } = (await request('POST', conversations, { workspace_id: workspace.id, title: 'CLI adapters' })).body;
  const route = conversations + '/' + conversation.id;
  const submit = (body) => request('POST', route + '/turns', body);
  const resultFor = (id) => eventually(async () => {
    const detail = (await request('GET', route)).body;
    const turn = detail.turns.find((entry) => entry.id === id);
    if (turn.status === 'running') return;
    const jobs = detail.jobs.filter((job) => job.turn_id === id);
    const [message] = detail.messages.filter((entry) => entry.turn_id === id && entry.role !== 'user');
    return { turn, jobs, message, sessions: detail.sessions };
  });
  const run = async (prompt, mode = 'plan') => {
    const response = await submit({ prompt, mode });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const result = await resultFor(response.body.turn.id);
    assert.equal(result.turn.status, 'succeeded', JSON.stringify(result.jobs));
    return result;
  };
  const loadRun = async ({ jobs: [job] }) => (await request('GET', '/api/runs/' + job.run_id)).body.run;
  const outputData = (text) => JSON.parse(text.split('\n\n')[1]);
  const first = await run('@claude Plan a change');
  const written = await loadRun(first);
  assert.deepEqual([written.agent_id, written.thread_id, written.tokens_in, written.tokens_out, written.usage_state],
    ['claude', 'claude-read-001', 55, 20, 'reported']);
  assert.deepEqual(outputData(written.output_text).args,
    ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'plan', '--model', 'fixture', '@claude Plan a change']);
  assert.equal(first.sessions[0].native_session_id, 'claude-read-001');
  const follow = await run('@CLAUDE Continue the plan', 'review');
  assert.equal(outputData(follow.message.content).resume, 'claude-read-001');
  assert.equal(follow.sessions[0].last_run_id, follow.jobs[0].run_id);
  const exec = await run('@claude Implement the plan', 'exec');
  assert.deepEqual([outputData(exec.message.content).permission, outputData(exec.message.content).resume], ['acceptEdits', '']);
  assert.deepEqual(exec.sessions.map(({ permission_level }) => permission_level), ['read-only', 'workspace-write']);
  const resumedExec = await run('@claude Continue implementing', 'exec');
  assert.equal(outputData(resumedExec.message.content).resume, 'claude-write-001');

  const older = await submit({ prompt: '@claude SESSION_ORDER_OLDER', mode: 'plan', resume: false });
  assert.equal(older.status, 201);
  const [olderJob] = older.body.jobs;
  try {
    await eventually(async () => (await loadRun(older.body)).thread_id === 'claude-older');
    const newer = await submit({ prompt: '@claude SESSION_ORDER_NEWER', mode: 'plan', resume: false });
    assert.equal(newer.status, 201);
    const newResult = await resultFor(newer.body.turn.id);
    const [newerJob] = newResult.jobs;
    assert.equal(newResult.turn.status, 'succeeded');
    assert.equal((await loadRun(older.body)).status, 'running');
    const readBinding = ({ sessions }) => sessions.find(({ permission_level }) => permission_level === 'read-only');
    const latest = readBinding(newResult);
    assert.deepEqual([latest.native_session_id, latest.last_run_id, latest.last_turn_seq],
      ['claude-newer', newerJob.run_id, newResult.turn.seq]);
    fs.writeFileSync(RELEASE_CLAUDE, '');
    const lateResult = await resultFor(older.body.turn.id);
    assert.equal(lateResult.turn.status, 'succeeded');
    assert.deepEqual(readBinding(lateResult), latest);
    assert.equal(outputData((await run('@claude Resume the newest plan')).message.content).resume, 'claude-newer');
  } finally {
    await request('POST', '/api/v3/jobs/' + olderJob.id + '/cancel', {});
    fs.rmSync(RELEASE_CLAUDE, { force: true });
  }

  const otherRoot = path.join(TMP_DIR, 'adapter-alternate-workspace');
  fs.mkdirSync(otherRoot);
  const other = (await request('POST', workspaces, { root_path: otherRoot, name: 'Other workspace' })).body.workspace;
  const raw = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
  try {
    raw.prepare('UPDATE conversations SET workspace_id = ? WHERE id = ?').run(other.id, conversation.id);
    const fresh = await run('@claude Plan in a different workspace');
    assert.equal(outputData(fresh.message.content).resume, '');
    assert.deepEqual(fresh.sessions.filter(({ permission_level }) => permission_level === 'read-only')
      .map(({ workspace_id }) => workspace_id), [workspace.id, other.id]);
  } finally {
    raw.prepare('UPDATE conversations SET workspace_id = ? WHERE id = ?').run(workspace.id, conversation.id);
    raw.close();
  }
  const gemini = await loadRun(await run('@gemini Review this', 'review'));
  assert.deepEqual([gemini.agent_id, gemini.output_text, gemini.tokens_in, gemini.tokens_out, gemini.usage_state, gemini.thread_id],
    ['gemini', '## Gemini report', 24, 10, 'reported', '']);
  const customPrompt = '@mytool Inspect $HOME; $(echo fixture)';
  const custom = await loadRun(await run(customPrompt, 'inspect'));
  assert.equal(custom.agent_id, 'mytool');
  assert.deepEqual(JSON.parse(custom.output_text.split('\n')[1]).args, ['inspect', customPrompt, '--last']);
  assert.equal(custom.usage_state, 'unknown');
  assert.equal((await submit({ prompt: 'Disabled target', targets: ['offtool'] })).status, 400);
  const direct = await request('POST', '/api/dispatch', {
    kind: 'adapter_run', adapter_id: 'gemini', prompt: 'PLAIN_GEMINI', workdir: root, title: 'HTTP adapter dispatch',
  });
  assert.equal(direct.status, 202);
  assert.equal(direct.body.kind, 'adapter_run');
  const directRun = await eventually(async () => {
    const { body } = await request('GET', '/api/state');
    return body.recentRuns.find(({ title, status }) => title === 'HTTP adapter dispatch' && status === 'succeeded');
  });
  assert.equal(directRun.agent_id, 'gemini');
  const everyone = await run('@all Inspect this', 'inspect');
  assert.deepEqual(everyone.jobs.map(({ adapter_id }) => adapter_id), ['codex', 'dsh', 'claude', 'gemini', 'mytool']);

  const explicitBlind = await submit({ prompt: 'Compare plans independently', mode: 'blind_plan', targets: ['claude', 'gemini'] });
  assert.equal(explicitBlind.status, 201);
  const explicitResult = await resultFor(explicitBlind.body.turn.id);
  assert.equal(explicitResult.turn.status, 'succeeded');
  assert.deepEqual(explicitResult.jobs.map(({ adapter_id }) => adapter_id), ['claude', 'gemini']);
  assert.equal(explicitResult.message.role, 'blind_compare');
  for (const targets of [[], ['claude']]) {
    const invalid = await submit({ prompt: '@claude @gemini Compare plans', mode: 'blind_plan', targets });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error, 'Double-blind mode requires at least 2 distinct CLI adapter targets');
  }
  const unsupported = await submit({ prompt: 'Compare reviews', mode: 'blind_review', targets: ['claude', 'mytool'] });
  assert.equal(unsupported.status, 400);
  assert.match(unsupported.body.error, /mytool does not support mode review/);
  assert.equal((await request('GET', route)).body.turns.at(-1).id, explicitBlind.body.turn.id);

  const blind = await submit({ prompt: '@codex @claude HOLD_ADAPTER_TEST Compare the plans', mode: 'blind_plan' });
  assert.equal(blind.status, 201);
  assert.deepEqual(blind.body.jobs.map(({ adapter_id, status }) => [adapter_id, status]),
    [['codex', 'running'], ['claude', 'running']]);
  const [codexJob, claudeJob] = blind.body.jobs;
  const pending = await eventually(async () => {
    const { jobs } = (await request('GET', route)).body;
    if (jobs.find(({ id }) => id === codexJob.id).status === 'succeeded') return jobs.find(({ id }) => id === claudeJob.id);
  });
  assert.equal(pending.status, 'running');
  assert.equal((await request('POST', '/api/v3/jobs/' + claudeJob.id + '/cancel', {})).body.job.status, 'cancelled');
  assert.equal((await resultFor(blind.body.turn.id)).turn.status, 'cancelled');
  const compared = await run('@codex @claude Compare independently', 'blind_plan');
  assert.equal(compared.message.role, 'blind_compare');
  assert.match(compared.message.content, /Mock Codex Plan[\s\S]*Claude report/);
  assert.match(compared.message.content, /"resume":""/);
  assert.deepEqual(compared.sessions, everyone.sessions);
  assert.deepEqual((await run('@claude @gemini Compare these reviews', 'blind_review')).jobs.map(({ adapter_id }) => adapter_id),
    ['claude', 'gemini']);
  assert.deepEqual((await run('@claude Compare using the default pair', 'blind_plan')).jobs.map(({ adapter_id }) => adapter_id),
    ['codex', 'dsh']);
  const agents = (await request('GET', '/api/state')).body.agents;
  assert.deepEqual(agents.filter(({ id }) => ['claude', 'gemini', 'mytool'].includes(id)).map(({ id }) => id).sort(),
    ['claude', 'gemini', 'mytool']);
  console.log('✓ HTTP adapter config and War Room routing, isolated Claude resume and parallel blind comparisons');
}

async function checkStep2Http(saveConfig) {
  const { startCore } = await fromBuild('core-daemon');
  const { HubDatabase } = await fromBuild('db');
  const dataDir = path.join(TMP_DIR, 'step-2-core');
  const webDir = path.join(TMP_DIR, 'react-fixture');
  const previousWebDir = process.env.AI_HUB_WEB_DIR;
  const originalListen = http.Server.prototype.listen;
  const index = path.join(webDir, 'index.html');
  const assets = path.join(webDir, 'assets');
  fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(index, '<!doctype html><main>React fixture</main>');
  fs.writeFileSync(path.join(assets, 'entry.js'), 'console.log("fixture")');
  fs.writeFileSync(path.join(assets, 'style.css'), 'main { display: block }');
  fs.writeFileSync(path.join(webDir, 'private.txt'), 'outside the assets directory');
  fs.symlinkSync(path.join(webDir, 'private.txt'), path.join(assets, 'escape.js'));
  saveConfig(dataDir, { codex: { bin: mockCodex }, dsh: { bin: mockDsh }, claude: { enabled: false },
    gemini: { enabled: false }, httpPort: 29789 });
  const previousDb = new HubDatabase(dataDir);
  let interrupted;
  try {
    const workspace = previousDb.upsertWorkspace({ root_path: TMP_DIR, name: 'Restart workspace' });
    const conversation = previousDb.createConversation({ workspace_id: workspace.id, title: 'Interrupted turn' });
    interrupted = previousDb.submitTurn({ conversation_id: conversation.id, prompt: 'Unfinished turn' }, {
      jobs: [{ agent_id: 'codex', adapter_id: 'codex', action: 'codex_plan' }],
    });
    const run = previousDb.createRun({ agentId: 'codex', action: 'codex_plan', title: 'Unfinished run', prompt: 'Interrupted' });
    previousDb.startAgentJob(interrupted.jobs[0].id, run);
  } finally {
    previousDb.close();
  }
  let server;
  let core;
  const dataDirAlias = path.join(TMP_DIR, 'step-2-core-alias');
  fs.symlinkSync(dataDir, dataDirAlias);
  try {
    process.env.AI_HUB_WEB_DIR = webDir;
    if (SKIP_HTTP_CHECK) {
      http.Server.prototype.listen = function () {
        server = this;
        queueMicrotask(() => this.emit('listening'));
        return this;
      };
    }
    try {
      core = await startCore({ dataDir: dataDirAlias, useSocket: false });
    } finally {
      http.Server.prototype.listen = originalListen;
    }
    const { httpUrl: origin } = core.hello;
    assert.ok(origin, core.hello.httpError);
    assert.equal(core.hello.protocolVersion, 2);
    const recovered = core.request('core.getConversation', { id: interrupted.turn.conversation_id });
    assert.equal(recovered.turns[0].status, 'failed');
    assert.equal(recovered.jobs[0].status, 'failed');
    assert.equal(recovered.messages.at(-1).role, 'assistant');
    const { token } = JSON.parse(fs.readFileSync(path.join(dataDir, 'hub-auth.json')));
    const request = server ? simulatedHttpRequest(server, new URL(origin).host, token) : liveHttpRequest(origin, token);
    await checkBrowserAuth(request, () => core.request('core.createBootstrapToken'), origin, token);
    assert.equal((await request('GET', '/api/state')).body.dataDir, fs.realpathSync(dataDir));
    await checkLogoutStreams({ request, server, origin, token, conversationId: interrupted.turn.conversation_id });
    assert.equal((await request('GET', '/', null, {})).body, fs.readFileSync(index, 'utf8'));
    assert.equal((await request('GET', '/runs/run_fixture', null, {})).body, fs.readFileSync(index, 'utf8'));
    for (const [name, type] of [['entry.js', 'text/javascript'], ['style.css', 'text/css']]) {
      const asset = await request('GET', '/assets/' + name, null, {});
      assert.equal(asset.status, 200);
      assert.equal(asset.body, fs.readFileSync(path.join(assets, name), 'utf8'));
      assert.ok((asset.headers['Content-Type'] ?? asset.headers['content-type']).startsWith(type));
    }
    for (const url of ['/assets/../../etc/passwd', '/assets/%2e%2e%2fprivate.txt', '/assets/escape.js']) {
      assert.ok([403, 404].includes((await request('GET', url, null, {})).status));
    }
    fs.unlinkSync(index);
    const fallback = await request('GET', '/runs/run_fixture', null, {});
    assert.equal(fallback.status, 200);
    assert.ok(fallback.body.includes('AI Hub · Multi-Agent Workspace'));
    assert.ok(fallback.body.includes('<div id="root">'));
    assert.ok(!fallback.body.includes(token));
    console.log('✓ Bootstrap exchange, browser session and CSRF, static SPA serving and path confinement');

    const expired = core.request('core.createBootstrapToken');
    const now = Date.now;
    try {
      Date.now = () => expired.expiresAt;
      assert.equal((await request('POST', '/api/auth/exchange', { bootstrap_token: expired.token }, {})).status, 401);
    } finally {
      Date.now = now;
    }
    await checkWarRoom(request, (route) => openConversationStream({ server, origin, token, route }), dataDir);
    await checkWorkspaceDiff(request);
    await checkPluggableAdapterWarRoom(request, dataDir);
  } finally {
    await core?.close();
    if (previousWebDir === undefined) delete process.env.AI_HUB_WEB_DIR;
    else process.env.AI_HUB_WEB_DIR = previousWebDir;
  }
}

async function checkMcpStartupBackfill(HubDatabase) {
  const dir = path.join(TMP_DIR, 'startup-backfill');
  const db = new HubDatabase(dir);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ enableHttpServer: false }));
  const startedAt = Date.now() - 60_000;
  const run = addHistoricalRun(db, { startedAt, finishedAt: startedAt + 1000 });
  const file = writeDshFixture(DSH_SESSIONS_DIR, run.workdir, 'startup', [
    dshMessage(startedAt, { inputTokens: 8, outputTokens: 6 }),
  ]);
  const getRun = async (client) => (await client.call('tools/call', {
    name: 'app_get_run_logs', arguments: { run_id: run.id },
  })).structuredContent.run;
  try {
    const secondary = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'core-daemon.mjs'),
      `--data_dir=${dir}`], { encoding: 'utf8', timeout: 5000 });
    assert.equal(secondary.status, 0, secondary.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'hub.lock'))).pid, process.pid);
    assert.equal(db.getRun(run.id).usage_state, 'unknown');
  } finally {
    db.close();
  }
  const primary = startMcpClient(29889, dir);
  try {
    const deadline = Date.now() + 3000;
    let reported = await getRun(primary);
    while (reported.usage_state === 'unknown' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      reported = await getRun(primary);
    }
    assert.deepEqual(reported, { ...run, tokens_in: 8, tokens_out: 6, usage_state: 'reported' });
  } finally {
    await stopChild(primary.child);
    await stopTestCore(dir);
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
  console.log('✓ Startup usage backfill runs only on the primary core');
}

function checkPlatformConfig({ DEFAULT_CONFIG, getPlatformExtraPaths, getEnhancedPath, loadConfig, saveConfig, probeAllClis }) {
  const configDir = path.join(TMP_DIR, 'platform-config');
  const configPath = path.join(configDir, 'config.json');
  const localBin = path.join(os.homedir(), '.local', 'bin');
  const envBin = '/opt/hub-env/bin';
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'config.example.json'))), DEFAULT_CONFIG);
  withTestEnv({
    AI_HUB_PERSONA: 'neon-trio',
    AI_HUB_EXTRA_PATHS: [envBin, 'relative', '/bad\npath', MOCK_BIN_DIR].join(path.delimiter),
  }, () => {
    assert.deepEqual(getPlatformExtraPaths('linux', [MOCK_BIN_DIR, 'relative']), [
      localBin, '/usr/local/bin', path.join(os.homedir(), '.npm-global', 'bin'), MOCK_BIN_DIR, envBin,
    ]);
    assert.deepEqual(getPlatformExtraPaths('darwin').slice(0, 5), [
      '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin',
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin',
      '/opt/homebrew/bin', '/usr/local/bin', localBin,
    ]);
    assert.equal(loadConfig(configDir).persona, 'neon-trio');
    const saved = saveConfig(configDir, {
      ...loadConfig(configDir), codex: { bin: path.basename(mockCodex) }, extraPaths: [MOCK_BIN_DIR],
    });
    assert.equal(saved.persona, 'neon-trio');
    const onDisk = JSON.parse(fs.readFileSync(configPath));
    assert.equal(onDisk.persona, 'default');
    assert.deepEqual(onDisk.extraPaths, [MOCK_BIN_DIR]);
    const cliConfig = { ...saved, dsh: { ...saved.dsh, bin: mockDsh } };
    assert.equal(probeAllClis(cliConfig).codex.resolvedPath, mockCodex);
    assert.ok(getEnhancedPath(saved.extraPaths).split(path.delimiter).includes(envBin));
  });
  withTestEnv({ AI_HUB_PERSONA: 'invalid', AI_HUB_EXTRA_PATHS: '' }, () => {
    const saved = loadConfig(configDir);
    assert.equal(saved.persona, 'default');
    const cliConfig = { ...saved, dsh: { ...saved.dsh, bin: mockDsh } };
    assert.equal(probeAllClis(cliConfig).codex.resolvedPath, mockCodex);
    assert.equal(probeAllClis({ ...cliConfig, extraPaths: [] }).codex.found, false);
  });
  const savedJson = fs.readFileSync(configPath, 'utf8');
  for (const persona of [null, '', 'neon', 'constructor', ['default']]) {
    assert.throws(() => saveConfig(configDir, { persona }), /persona/);
  }
  for (const extraPaths of [null, '/opt/hub', [''], ['relative'], ['/bad\0path'], ['/bad\x7fpath'], [42]]) {
    assert.throws(() => saveConfig(configDir, { extraPaths }), /extraPaths/);
  }
  assert.equal(fs.readFileSync(configPath, 'utf8'), savedJson);
  console.log('✓ Platform paths, CLI discovery and persona environment isolation');
}

function agentNamesAndRoles(agents) {
  return agents.map(({ name, role }) => ({ name, role }));
}

function presetNamesAndRoles(preset) {
  return agentNamesAndRoles(Object.values(preset));
}

function checkDatabasePersonas(HubDatabase, presets) {
  const legacyDir = path.join(TMP_DIR, 'persona-legacy');
  const initial = new HubDatabase(legacyDir);
  try {
    assert.deepEqual(agentNamesAndRoles(initial.getDashboardState().agents), presetNamesAndRoles(presets.default));
    const customize = initial.db.prepare('UPDATE agents SET name = ?, role = ? WHERE id = ?');
    customize.run('氖基米 (Antigravity)', 'Legacy host role', 'antigravity');
    customize.run('Custom planner', 'Custom role', 'codex');
    customize.run('大肥鱼 (DSH)', 'Legacy DSH role', 'dsh');
  } finally {
    initial.close();
  }

  const db = new HubDatabase(legacyDir);
  const fresh = new HubDatabase(path.join(TMP_DIR, 'persona-fresh'), { persona: 'neon-trio' });
  try {
    assert.deepEqual(agentNamesAndRoles(fresh.getDashboardState().agents), presetNamesAndRoles(presets['neon-trio']));
    const legacy = agentNamesAndRoles(db.getDashboardState().agents);
    assert.deepEqual(legacy, [
      { name: '氖基米 (Antigravity)', role: 'Legacy host role' },
      { name: 'Custom planner', role: 'Custom role' },
      { name: '大肥鱼 (DSH)', role: 'Legacy DSH role' },
    ]);
    db.syncPersona('neon-trio');
    assert.deepEqual(agentNamesAndRoles(db.getDashboardState().agents), legacy);
    db.updateAgentStatus('codex', { status: 'planning', currentTask: 'Ongoing work', modelLabel: 'Custom model' });
    for (const persona of ['neon-trio', 'default']) {
      db.syncPersona(persona, { force: true });
      const { agents } = db.getDashboardState();
      assert.deepEqual(agentNamesAndRoles(agents), presetNamesAndRoles(presets[persona]));
      const codex = agents.find(({ id }) => id === 'codex');
      assert.equal(codex.status, 'planning');
      assert.equal(codex.current_task, 'Ongoing work');
      assert.equal(codex.model_label, 'Custom model');
    }
  } finally {
    fresh.close();
    db.close();
  }
  console.log('✓ Fresh persona seeding, legacy and custom name preservation, and forced switching');
}

function checkAdapterRegistry({ ADAPTER_REGISTRY, getAdapterDescriptors, PERSONA_PRESETS }, config, clis) {
  const expected = [
    ['antigravity', 'host', 'agy_plan', 'host-managed', [], 'antigravity_transcript', null],
    ['codex', 'cli', 'codex_exec', 'read-only / workspace-write', ['CODEX_', 'OPENAI_'], 'codex_jsonl', config.codex.execTimeoutSec],
    ['dsh', 'cli', 'dsh_inspect', 'read-only (profile + Git guard)', ['DSH_', 'DEEPSEEK_'], 'dsh_session', config.dsh.timeoutSec],
  ];
  const descriptors = getAdapterDescriptors(config, clis);
  assert.deepEqual(descriptors.map(({ id }) => id), [...expected.map(([id]) => id), 'claude', 'gemini']);
  for (const [id, kind, capability, sandbox, envAllowPrefixes, usageSource, timeoutSec] of expected) {
    const adapter = ADAPTER_REGISTRY[id];
    assert.equal(adapter.id, id);
    assert.equal(adapter.kind, kind);
    assert.ok(adapter.capabilities.includes(capability));
    assert.equal(adapter.sandbox, sandbox);
    assert.deepEqual(adapter.envAllowPrefixes, envAllowPrefixes);
    assert.equal(adapter.usageSource, usageSource);
    const { found, version, resolvedPath, modelLabel } = clis[id];
    const { name, supportsResume, enabled, bin, resolvedBin, isCustom, ...legacyFields } = descriptors.find((entry) => entry.id === id);
    assert.deepEqual(legacyFields, {
      ...adapter, found, version, resolvedPath, modelLabel, timeoutSec,
    });
    assert.deepEqual([name, supportsResume, enabled, bin, resolvedBin, isCustom],
      [PERSONA_PRESETS.default[id].name, id === 'codex', true, clis[id].bin, resolvedPath, false]);
  }
  console.log('✓ Adapter capabilities, sandbox, child environment, usage sources and runtime fields');
}

async function checkPluggableAdapterConfig() {
  const [{ getAdapterDescriptor, listCliAdapterIds, validateCustomAdapters },
    { buildSafeChildEnv, validateExtraArgs, isValidSessionId },
    { loadConfig, saveConfig, probeBinary, probeAllClis }] =
    await Promise.all(['adapters', 'security', 'config'].map(fromBuild));
  const dataDir = path.join(TMP_DIR, 'adapter-config');
  const config = saveConfig(dataDir, {
    claude: { bin: mockClaude }, gemini: { bin: mockGemini },
    extraPaths: [MOCK_BIN_DIR], customAdapters: [customAdapter],
  });
  assert.deepEqual(loadConfig(dataDir), config);
  const clis = probeAllClis(config);
  assert.deepEqual(listCliAdapterIds(), ['codex', 'dsh', 'claude', 'gemini']);
  assert.deepEqual(listCliAdapterIds(config), ['codex', 'dsh', 'claude', 'gemini', 'mytool']);
  assert.equal(getAdapterDescriptor('missing', config, clis), undefined);
  for (const [id, name, sandbox, envAllowPrefixes, supportsResume, bin] of [
    ['claude', 'Claude Code', 'permission-mode', ['ANTHROPIC_', 'CLAUDE_'], true, mockClaude],
    ['gemini', 'Gemini CLI', 'cli-sandbox', ['GEMINI_', 'GOOGLE_'], false, mockGemini],
  ]) {
    assert.deepEqual(getAdapterDescriptor(id, config, clis), {
      id, name, kind: 'cli', capabilities: ['inspect', 'plan', 'exec', 'review', ...(supportsResume ? ['resume'] : [])],
      sandbox, envAllowPrefixes, usageSource: 'stream-json', supportsResume, enabled: true, bin, resolvedBin: bin,
      resolvedPath: bin, found: true, version: id + ' fixture 1.0', modelLabel: name, isCustom: false, timeoutSec: 900,
    });
  }
  const custom = getAdapterDescriptor('mytool', config, clis);
  assert.deepEqual([custom.isCustom, custom.kind, custom.resolvedBin, custom.capabilities, custom.supportsResume],
    [true, 'cli', mockCustom, ['inspect', 'plan', 'exec'], false]);
  const directory = path.join(TMP_DIR, 'directory-on-path');
  fs.mkdirSync(path.join(directory, path.basename(mockClaude)), { recursive: true });
  assert.equal(probeBinary(directory).found, false);
  assert.equal(probeBinary(path.basename(mockClaude), [directory, MOCK_BIN_DIR].join(path.delimiter)).resolvedPath, mockClaude);

  withTestEnv({ AI_HUB_CLAUDE_BIN: '/env/claude', AI_HUB_GEMINI_BIN: '/env/gemini' }, () => {
    const active = loadConfig(dataDir);
    assert.deepEqual([active.claude.bin, active.gemini.bin], ['/env/claude', '/env/gemini']);
    saveConfig(dataDir, active);
  });
  assert.deepEqual([loadConfig(dataDir).claude.bin, loadConfig(dataDir).gemini.bin], [mockClaude, mockGemini]);
  const before = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8');
  for (const id of ['x', 'BadID', 'ab\n', 'has space', 'antigravity', 'codex', 'dsh', 'claude', 'gemini', 'all']) {
    assert.throws(() => validateCustomAdapters([{ ...customAdapter, id }]), /customAdapters\[0\]\.id/);
  }
  assert.throws(() => validateCustomAdapters([customAdapter, customAdapter]), /duplicated/);
  assert.throws(() => validateCustomAdapters(Array(13).fill(customAdapter)), /at most 12/);
  for (const [field, value] of [
    ['bin', ''], ['bin', 'two bins'], ['bin', 'bad\0bin'], ['bin', 'bad\x7fbin'],
    ['readOnlyArgs', ['bad\x1farg']], ['execArgs', ['bad\0arg']], ['execArgs', Array(33).fill('arg')],
    ['execArgs', [1]], ['capabilities', ['resume']], ['timeoutSec', 0], ['enabled', 'false'],
  ]) {
    assert.throws(() => saveConfig(dataDir, { customAdapters: [{ ...customAdapter, [field]: value }] }), new RegExp(field));
  }
  for (const prefix of ['LD_', 'DYLD_', 'NODE_', 'PATH_', 'HOME_', 'SHELL_', 'SSH_', 'AWS_', 'GITHUB_', 'GH_',
    'NPM_', 'PYTHON_', 'PIP_', 'GIT_', 'NODE_FOO_', 'no_', 'A_', 'MISSING_UNDERSCORE']) {
    assert.throws(() => validateCustomAdapters([{ ...customAdapter, envAllowPrefixes: [prefix] }]), /envAllowPrefixes/);
  }
  assert.throws(() => saveConfig(dataDir, { customAdapters: null }), /customAdapters/);
  assert.throws(() => saveConfig(dataDir, { claude: [] }), /claude/);
  assert.throws(() => saveConfig(dataDir, { gemini: { enabled: 'false' } }), /gemini.enabled/);
  for (const [id, flags] of [
    ['claude', ['--dangerously-skip-permissions', '--mcp-config', '--strict-mcp-config', '--settings', '--system-prompt',
      '--append-system-prompt', '--allowedTools', '--disallowedTools', '--tools', '-p', '--print', '--permission-mode',
      '--output-format', '--resume', '--session-id', '--allowed-tools', '-vp']],
    ['gemini', ['-p', '--prompt', '--output-format', '--extensions', '--include-directories', '--policy', '--yolo',
      '--approval-mode', '--approvalMode', '--outputFormat', '--resume', '-y', '-o', '-e', '-r']],
  ]) {
    for (const flag of flags) {
      assert.throws(() => validateExtraArgs(id, [flag]), /extraArgs/);
      assert.throws(() => validateExtraArgs(id, [flag + '=override']), /extraArgs/);
    }
    assert.deepEqual(validateExtraArgs(id, ['--model', 'fixture']), ['--model', 'fixture']);
    assert.throws(() => saveConfig(dataDir, { [id]: { extraArgs: [flags[0]] } }), /extraArgs/);
  }
  assert.equal(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'), before);
  const blockedEnv = ['LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS',
    'NODE_EXTRA_CA_CERTS', 'BASH_ENV', 'ENV'];
  withTestEnv({
    ANTHROPIC_API_KEY: 'claude-fixture', CLAUDE_TEST_LABEL: 'claude-extra', GEMINI_API_KEY: 'gemini-fixture',
    GOOGLE_CLOUD_PROJECT: 'gemini-extra', MYTOOL_TEST_LABEL: 'custom-fixture',
    ...Object.fromEntries(blockedEnv.map((key) => [key, 'blocked'])),
  }, () => {
    const claude = buildSafeChildEnv('claude', ['MYTOOL_', 'LD_', 'NODE_', 'DYLD_']);
    const gemini = buildSafeChildEnv('gemini');
    const mytool = buildSafeChildEnv(custom);
    assert.deepEqual([claude.ANTHROPIC_API_KEY, claude.CLAUDE_TEST_LABEL, claude.MYTOOL_TEST_LABEL],
      ['claude-fixture', 'claude-extra', 'custom-fixture']);
    assert.deepEqual([gemini.GEMINI_API_KEY, gemini.GOOGLE_CLOUD_PROJECT], ['gemini-fixture', 'gemini-extra']);
    assert.equal(mytool.MYTOOL_TEST_LABEL, 'custom-fixture');
    assert.equal(mytool.ANTHROPIC_API_KEY, undefined);
    assert.equal(gemini.MYTOOL_TEST_LABEL, undefined);
    for (const env of [claude, gemini, mytool]) for (const key of blockedEnv) assert.equal(env[key], undefined, key);
  });
  for (const id of ['', '-option', 'space here', 'bad/path', 'x'.repeat(129), null]) assert.equal(isValidSessionId(id), false);
  assert.equal(isValidSessionId('demo_ses_ABC.123-4'), true);
  console.log('✓ Pluggable adapter descriptors, safe registration, binary probes, atomic config and CLI security');
}

async function checkPluggableAdapterLifecycle() {
  const [{ HubDatabase }, { createDispatcher }, { killRun, runAdapterCli }, { DEFAULT_CONFIG }] =
    await Promise.all(['db', 'dispatch', 'runners', 'config'].map(fromBuild));
  const db = new HubDatabase(path.join(TMP_DIR, 'adapter-lifecycle'));
  const config = { ...DEFAULT_CONFIG, claude: { ...DEFAULT_CONFIG.claude, bin: mockClaude },
    gemini: { ...DEFAULT_CONFIG.gemini, bin: mockGemini }, customAdapters: [
      { ...customAdapter, capabilities: ['inspect', 'plan', 'exec', 'review'], execArgs: ['--write-only'] },
      { ...customAdapter, id: 'writetool', capabilities: ['inspect', 'plan', 'exec', 'review'],
        readOnlyArgs: [], execArgs: ['--write-only'] },
    ], extraPaths: [MOCK_BIN_DIR] };
  const dispatch = createDispatcher({ db, getConfig: () => config });
  const start = (adapter_id, prompt, options = {}) => dispatch('adapter_run', { adapter_id, prompt, workdir: TMP_DIR, ...options });
  try {
    assert.deepEqual(db.getDashboardState().agents.map(({ id }) => id).sort(), ['antigravity', 'codex', 'dsh']);
    const ended = [];
    db.on('run_finished', ({ id }) => ended.push(id));
    const hold = 'HOLD_ADAPTER_TEST';
    const plan = start('claude', hold);
    const write = start('claude', hold, { mode: 'exec' });
    assert.throws(() => start('claude', hold), /并发任务已达上限/);
    assert.throws(() => start('gemini', hold, { mode: 'exec' }), /已有 Claude Code 写任务/);
    for (const flag of ['use_worktree', 'useWorktree']) {
      assert.throws(() => start('gemini', hold, { mode: 'exec', [flag]: true }),
        (err) => err.status === 409 && /已有 Claude Code 写任务/.test(err.message));
    }
    for (const task of [plan, write]) assert.equal(killRun(db, task.run.id).liveProcess, true);
    assert.deepEqual((await Promise.all([plan.promise, write.promise])).map(({ status }) => status),
      ['cancelled', 'cancelled']);
    const timed = await start('gemini', hold, { mode: 'exec', timeout_sec: 0.05 }).promise;
    assert.equal(timed.status, 'timeout');
    assert.equal((await start('gemini', 'PLAIN_GEMINI', { mode: 'exec' }).promise).output_text,
      '## Gemini text\n\nFallback output');
    const flagPrompt = await start('claude', '--dangerously-skip-permissions').promise;
    assert.deepEqual(JSON.parse(flagPrompt.output_text.split('\n\n')[1]).args.slice(-3),
      ['plan', '--', '--dangerously-skip-permissions']);
    assert.equal((await start('gemini', '--yolo PLAIN_GEMINI').promise).output_text, '## Gemini text\n\nFallback output');
    const failed = await start('gemini', 'GEMINI_ERROR').promise;
    assert.deepEqual([failed.status, failed.error_text], ['failed', 'Gemini error from stream']);
    assert.equal(ended.length, new Set(ended).size);

    const file = path.join(TMP_DIR, 'missing-adapter-executable');
    const readOnlyError = /Custom adapter has no readOnlyArgs configured for read-only mode/;
    const beforeReadOnly = db.getDashboardState().metrics.totalRuns;
    for (const mode of ['inspect', 'plan', 'review']) {
      assert.throws(() => start('writetool', 'Inspect', { mode }),
        (err) => err.status === 400 && readOnlyError.test(err.message));
    }
    await assert.rejects(runAdapterCli(db, config, { found: true, resolvedBin: mockCustom }, {
      adapterId: 'writetool', mode: 'plan', prompt: 'Inspect', workdir: TMP_DIR,
      onRunCreated: () => assert.fail('Read-only argument validation must precede run creation'),
    }), readOnlyError);
    assert.equal(db.getDashboardState().metrics.totalRuns, beforeReadOnly);
    for (const mode of ['inspect', 'plan', 'review']) {
      const inspected = await start('mytool', 'Inspect', { mode }).promise;
      assert.deepEqual(JSON.parse(inspected.output_text.split('\n')[1]).args, ['inspect', 'Inspect', '--last']);
    }
    const executed = await start('writetool', 'Write', { mode: 'exec' }).promise;
    assert.deepEqual(JSON.parse(executed.output_text.split('\n')[1]).args, ['--write-only', 'Write']);
    const demo = { ...config, demoMode: true };
    for (const id of ['claude', 'gemini', 'mytool']) {
      const run = await runAdapterCli(db, demo, { found: false, resolvedBin: file }, {
        adapterId: id, prompt: 'Demo prompt', workdir: TMP_DIR,
      });
      assert.deepEqual([run.status, run.execution_kind, run.usage_state, run.tokens_in, run.tokens_out],
        ['succeeded', 'demo', 'reported', 480, 160]);
      assert.match(run.output_text, /^## .* demo report/);
      assert.match(run.thread_id, id === 'claude' ? /^demo_ses_/ : /^$/);
    }
    const spawnedError = await runAdapterCli(db, config, { found: true, resolvedBin: file }, {
      adapterId: 'claude', prompt: 'Missing executable after probe', workdir: TMP_DIR,
    });
    assert.equal(spawnedError.status, 'failed');
    assert.match(spawnedError.error_text, /ENOENT/);
    assert.equal(ended.filter((id) => id === spawnedError.id).length, 1);

    const seen = [];
    const finished = [];
    const credential = 'custom-fixture-credential';
    const custom = await withTestEnv({ MYTOOL_TEST_LABEL: 'custom forwarded', MYTOOL_SECRET: credential }, () =>
      runAdapterCli(db, config, { found: true, resolvedBin: mockCustom }, {
        adapterId: 'mytool', mode: 'exec', prompt: 'PEM_ADAPTER_TEST', workdir: TMP_DIR,
        onOutput: (line) => seen.push(line), onFinished: (run) => finished.push(run.id),
      }));
    assert.match(custom.output_text, /custom forwarded/);
    assert.match(custom.output_text, /\[REDACTED\]/);
    assert.deepEqual(finished, [custom.id]);
    const persisted = JSON.stringify({ seen, detail: db.getRunDetail(custom.id) });
    assert.ok(!persisted.includes(credential));
    assert.ok(!persisted.includes('test-adapter-private-material'));
    const sixCharSecret = await withTestEnv({ MYTOOL_SECRET: 'report' }, () =>
      runAdapterCli(db, config, { found: true, resolvedBin: mockCustom }, {
        adapterId: 'mytool', prompt: 'Preserve normal output', workdir: TMP_DIR,
      }));
    // Use a five-character value that appears in the normal report heading.
    const shortValue = await withTestEnv({ MYTOOL_SECRET: 'ustom' }, () =>
      runAdapterCli(db, config, { found: true, resolvedBin: mockCustom }, {
        adapterId: 'mytool', prompt: 'Preserve normal output', workdir: TMP_DIR,
      }));
    assert.match(sixCharSecret.output_text, /^## Custom \[REDACTED\]/);
    assert.match(shortValue.output_text, /^## Custom report/);
    const controller = new AbortController();
    const aborted = await runAdapterCli(db, config, { found: true, resolvedBin: mockClaude }, {
      adapterId: 'claude', prompt: hold, workdir: TMP_DIR, signal: controller.signal,
      onRunCreated: () => controller.abort(),
    });
    assert.equal(aborted.status, 'cancelled');
    const usage = db.getUsageReport({ window: 'all' });
    assert.equal(usage.totals.delegated_runs, usage.totals.total_runs);
  } finally {
    db.close();
  }
  console.log('✓ Generic runner cancellation, timeout, concurrency, shared write locks, demo and redaction');
}

function checkAtomicDeploy() {
  const deployDir = path.join(TMP_DIR, 'deploy');
  const target = path.join(deployDir, 'plugin target');
  const script = path.join(REPO_ROOT, 'scripts', 'deploy.mjs');
  const options = { env: { ...process.env, AI_HUB_DEPLOY_DIR: target }, encoding: 'utf8' };
  const runDeploy = (...args) => spawnSync(process.execPath, [...args, script], options);
  const initialDeploy = runDeploy();
  assert.equal(initialDeploy.status, 0, initialDeploy.stderr);
  const manifest = fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'));
  const assertDirEqual = (actualDir, expectedDir) => {
    const expectedEntries = fs.readdirSync(expectedDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    const actualEntries = fs.readdirSync(actualDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(actualEntries.map((e) => e.name), expectedEntries.map((e) => e.name));
    for (const entry of expectedEntries) {
      const aPath = path.join(actualDir, entry.name);
      const ePath = path.join(expectedDir, entry.name);
      if (entry.isDirectory()) assertDirEqual(aPath, ePath);
      else assert.deepEqual(fs.readFileSync(aPath), fs.readFileSync(ePath));
    }
  };
  const assertInstalledBundle = () => {
    assert.deepEqual(fs.readFileSync(path.join(target, 'plugin.json')), manifest);
    assertDirEqual(path.join(target, 'dist'), path.join(PLUGIN_ROOT, 'dist'));
    assert.deepEqual(fs.readdirSync(deployDir), ['plugin target']);
  };
  assertInstalledBundle();

  const data = path.join(target, 'data');
  fs.mkdirSync(data);
  const dbFile = path.join(data, 'hub.sqlite');
  const obsolete = path.join(target, 'obsolete-module');
  fs.writeFileSync(dbFile, 'persistent data');
  fs.writeFileSync(obsolete, 'old version');
  const originalInode = fs.statSync(dbFile).ino;
  const failureHook = path.join(TMP_DIR, 'deploy-failure.mjs');
  fs.writeFileSync(failureHook, `
import fs from 'node:fs';
const renameSync = fs.renameSync;
fs.renameSync = (from, to) => {
  if (process.env.AI_HUB_TEST_DEPLOY_FAILURE === 'cutover' && to === process.env.AI_HUB_DEPLOY_DIR
      && from.startsWith(to + '.staging-')) {
    throw new Error('Simulated cutover failure');
  }
  return renameSync(from, to);
};
const rmSync = fs.rmSync;
fs.rmSync = (file, options) => {
  if (process.env.AI_HUB_TEST_DEPLOY_FAILURE === 'cleanup' && file.startsWith(process.env.AI_HUB_DEPLOY_DIR + '.bak-')) {
    throw new Error('Simulated cleanup failure');
  }
  return rmSync(file, options);
};
`);
  for (const phase of ['cutover', 'cleanup']) {
    options.env.AI_HUB_TEST_DEPLOY_FAILURE = phase;
    const failed = runDeploy('--import', pathToFileURL(failureHook).href);
    assert.equal(failed.status, 1, failed.stderr);
    assert.ok(failed.stderr.includes(`Simulated ${phase} failure`));
    assert.equal(fs.readFileSync(obsolete, 'utf8'), 'old version');
    assert.equal(fs.statSync(dbFile).ino, originalInode);
    assertInstalledBundle();
  }

  const upgrade = runDeploy();
  assert.equal(upgrade.status, 0, upgrade.stderr);
  assert.equal(fs.existsSync(obsolete), false);
  assert.equal(fs.statSync(dbFile).ino, originalInode);
  assert.equal(fs.readFileSync(dbFile, 'utf8'), 'persistent data');
  assertInstalledBundle();

  const missingBuild = path.join(TMP_DIR, 'deploy-no-manifest', 'scripts', 'deploy.mjs');
  fs.mkdirSync(path.dirname(missingBuild), { recursive: true });
  fs.mkdirSync(path.join(path.dirname(missingBuild), '..', 'build-plugin'));
  fs.copyFileSync(script, missingBuild);
  const missingManifest = spawnSync(process.execPath, [missingBuild], options);
  assert.equal(missingManifest.status, 1, missingManifest.stderr);
  assert.match(missingManifest.stderr, /build-plugin\/plugin\.json not found/);
  assertInstalledBundle();
  console.log('✓ Atomic deployment, upgrade data preservation and rollback with no staging or backup leftovers');
}

function checkReleaseGate() {
  const runCheck = (root) => spawnSync(process.execPath, [path.join(root, 'scripts', 'release-check.mjs')], { encoding: 'utf8' });
  const result = runCheck(REPO_ROOT);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Release checks passed for v3\.0\.1/);

  const fixture = path.join(TMP_DIR, 'release-fixture');
  fs.mkdirSync(fixture);
  for (const name of ['bin', 'scripts', 'src', 'plugin', 'package.json', 'package-lock.json', '.gitignore', 'LICENSE', 'config.example.json']) {
    fs.cpSync(path.join(REPO_ROOT, name), path.join(fixture, name), { recursive: true });
  }
  fs.cpSync(path.join(PLUGIN_ROOT, 'dist'), path.join(fixture, 'build-plugin', 'dist'), { recursive: true });
  fs.cpSync(path.join(PLUGIN_ROOT, 'plugin.json'), path.join(fixture, 'build-plugin', 'plugin.json'));
  fs.cpSync(path.join(REPO_ROOT, 'dist'), path.join(fixture, 'dist'), { recursive: true });
  fs.rmSync(path.join(fixture, 'build-plugin', 'dist', 'adapters.mjs'));
  fs.rmSync(path.join(fixture, 'build-plugin', 'dist', 'ipc.mjs'));
  fs.rmSync(path.join(fixture, 'dist', 'core-daemon.mjs'));
  const packagePath = path.join(fixture, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(packagePath));
  fs.writeFileSync(packagePath, JSON.stringify({ ...pkg, version: '0.0.0' }));
  const personalPath = ['', 'home', 'synthetic-user', 'bin'].join('/');
  fs.writeFileSync(path.join(fixture, 'plugin', 'invalid-example.md'), [personalPath, ...SECRET_FIXTURES.slice(0, 2), SECRET_FIXTURES.at(-1)].join('\n'));
  const rejected = runCheck(fixture);
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /package\.json: version must equal APP_VERSION/);
  assert.match(rejected.stderr, /README\.md: required release file is missing/);
  assert.match(rejected.stderr, /adapters\.mjs: build artifact is missing/);
  assert.match(rejected.stderr, /build-plugin\/dist\/ipc\.mjs: build artifact is missing/);
  assert.match(rejected.stderr, /dist\/core-daemon\.mjs: build artifact is missing/);
  assert.match(rejected.stderr, /invalid-example\.md:1: hard-coded personal home path/);
  for (const line of [2, 3, 4, 6]) assert.ok(rejected.stderr.includes(`invalid-example.md:${line}: potential credential or private key`));
  assert.ok(!rejected.stderr.includes(SECRET_FIXTURES[0]));
  console.log('✓ Release gate accepts the staged build and rejects mismatched metadata, missing files and leak patterns');
}

async function runModuleGuards() {
  const [{ HubDatabase, ConflictError }, configModule,
    { runCodex, runDshInspect, runCodexReview, validateExtraArgs }, { buildSafeChildEnv, redactSecrets },
    { APP_VERSION }, collectors, adapters] =
    await Promise.all(['db', 'config', 'runners', 'security', 'version', 'usage-collectors', 'adapters'].map(fromBuild));
  const { DEFAULT_CONFIG, loadConfig, saveConfig, probeAllClis } = configModule;
  await fromBuild('dispatch');
  assert.equal(APP_VERSION, '3.0.1');
  assert.equal(JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'))).version, APP_VERSION);
  console.log(`✓ Staged plugin v${APP_VERSION} and dispatch module loaded from ${PLUGIN_ROOT}`);
  checkPlatformConfig(configModule);
  await checkPluggableAdapterConfig();
  await checkPluggableAdapterLifecycle();
  checkDatabasePersonas(HubDatabase, adapters.PERSONA_PRESETS);
  checkAtomicDeploy();
  checkReleaseGate();

  withTestEnv({
    CODEX_HOME: '/fake/codex', OPENAI_API_KEY: 'codex-test', DSH_PROFILE: 'headless', DEEPSEEK_API_KEY: 'dsh-test',
    AWS_ACCESS_KEY_ID: 'aws-test', GITHUB_TOKEN: 'github-test', ANTHROPIC_API_KEY: 'anthropic-test',
    GEMINI_API_KEY: 'gemini-test', AI_HUB_TOKEN: 'hub-test', NODE_OPTIONS: '--trace-warnings',
    HTTPS_PROXY: 'http://proxy.example', SSL_CERT_FILE: '/fake/cert',
  }, () => {
    const codex = buildSafeChildEnv('codex', '/safe/path');
    const dsh = buildSafeChildEnv('dsh');
    const probe = buildSafeChildEnv('probe');
    assert.equal(codex.CODEX_HOME, '/fake/codex');
    assert.equal(codex.OPENAI_API_KEY, 'codex-test');
    assert.equal(codex.PATH, '/safe/path');
    assert.equal(dsh.DSH_PROFILE, 'headless');
    assert.equal(dsh.DEEPSEEK_API_KEY, 'dsh-test');
    assert.equal(dsh.PATH, process.env.PATH);
    for (const env of [codex, dsh, probe]) {
      assert.equal(env.SSL_CERT_FILE, '/fake/cert');
      assert.equal(env.HTTPS_PROXY, 'http://proxy.example');
      for (const key of ['AWS_ACCESS_KEY_ID', 'GITHUB_TOKEN', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'AI_HUB_TOKEN', 'NODE_OPTIONS']) {
        assert.equal(env[key], undefined, key);
      }
    }
    for (const key of ['CODEX_HOME', 'OPENAI_API_KEY']) assert.ok(!(key in dsh) && !(key in probe));
    for (const key of ['DSH_PROFILE', 'DEEPSEEK_API_KEY']) assert.ok(!(key in codex) && !(key in probe));
  });
  for (const secret of SECRET_FIXTURES) assert.equal(redactSecrets(`prefix ${secret} suffix`), 'prefix [REDACTED] suffix');
  const allowedArgs = ['-c', 'model_reasoning_effort=high'];
  assert.deepEqual(validateExtraArgs('codex', allowedArgs), allowedArgs);
  for (const args of [['-s', 'read-only'], ['-a', 'never'], ['-C/tmp'], ['-o=output'], ['-pprofile'],
    ['--ask-for-approval=never'], ['--full-auto'], ['--profile', 'mine'],
    ['-c', 'sandbox_mode=danger-full-access'], ['--config=approval_policy=never']]) {
    assert.throws(() => validateExtraArgs('codex', args), /extraArgs/);
  }
  console.log('✓ Child environment allowlists, credential patterns and runner argument boundaries');
  await checkDbMigration(HubDatabase);
  checkContractMigrationAndRevisions(HubDatabase, ConflictError);
  checkV3Database(HubDatabase, ConflictError);
  checkAdapterSessionMigration(HubDatabase);
  await checkIpcAdapterProtocol();
  await checkCliInitAndSocketPaths();
  await checkConcurrentDbOpen();

  const configWithMocks = { ...DEFAULT_CONFIG, codex: { ...DEFAULT_CONFIG.codex, bin: mockCodex },
    dsh: { ...DEFAULT_CONFIG.dsh, bin: mockDsh } };
  await checkUsageCollectors(HubDatabase, collectors, configWithMocks, runDshInspect);
  await checkUsageAndRedaction(HubDatabase, configWithMocks, runDshInspect);
  await checkSpawnFailureFinalization(HubDatabase, configWithMocks, [runDshInspect, runCodex, runCodexReview]);
  await checkMcpStartupBackfill(HubDatabase);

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

    const config = configWithMocks;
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
    const effortConfig = { ...config, codex: { ...config.codex, extraArgs: allowedArgs } };
    for (const [prompt, usageState] of [['NO_USAGE_TEST', 'unknown'], ['ZERO_USAGE_TEST', 'reported']]) {
      for (const runner of [runCodex, runCodexReview]) {
        const finished = await runner({ db, config: effortConfig, workdir: TMP_DIR, prompt });
        assert.equal(finished.status, 'succeeded');
        assert.equal(finished.usage_state, usageState);
        assert.equal(finished.tokens_in, 0);
        assert.equal(finished.tokens_out, 0);
      }
    }
    console.log('✓ Codex plan and review distinguish absent JSONL usage from explicitly reported zero');
  } finally {
    db.close();
  }

  const configDir = path.join(TMP_DIR, 'config-guard');
  const cfgPath = path.join(configDir, 'config.json');
  saveConfig(configDir, { codex: { bin: '/disk/codex' }, dsh: { bin: '/disk/dsh' } });
  const originalConfig = fs.readFileSync(cfgPath, 'utf8');
  for (const httpPort of [1, 1023, 65536, 1024.5, '1024', null]) {
    assert.throws(() => saveConfig(configDir, { httpPort }), /httpPort/);
  }
  for (const extraArgs of [null, '-s', ['-s', 'read-only'], ['-c', 'sandbox_mode=danger-full-access']]) {
    assert.throws(() => saveConfig(configDir, { codex: { extraArgs } }), /extraArgs/);
  }
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), originalConfig);
  for (const httpPort of [1024, 65535]) {
    saveConfig(configDir, { httpPort, codex: { extraArgs: allowedArgs } });
    const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(saved.httpPort, httpPort);
    assert.deepEqual(saved.codex.extraArgs, allowedArgs);
  }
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
    assert.equal(onDisk.httpPort, 1234);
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
  checkAdapterRegistry(adapters, config, first);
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
    const { startHttpServer, getSessionToken } = await fromBuild('http-server');
    const { createDispatcher } = await fromBuild('dispatch');
    const httpDataDir = path.join(TMP_DIR, 'http-guard');
    const httpDb = new HubDatabase(httpDataDir);
    let httpConfig = saveConfig(httpDataDir, { ...config, concurrency: DEFAULT_CONFIG.concurrency, httpPort: 29889 });
    const getConfig = () => httpConfig;
    const dispatch = createDispatcher({ db: httpDb, getConfig });
    const originalListen = http.Server.prototype.listen;
    const exitListeners = process.listeners('exit');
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
      service = await startHttpServer({
        db: httpDb, dataDir: httpDataDir, getConfig, dispatch, setConfig: (updated) => { httpConfig = updated; },
        getDashboardHtmlPath: () => path.join(PLUGIN_ROOT, 'dist', 'dashboard.html'),
      });
      assert.deepEqual(attemptedPorts, [29889, 29890]);
      assert.equal(service.port, 29890);
      assert.deepEqual(process.listeners('exit').slice(1), exitListeners,
        'Auth cleanup must run before the owner releases the data directory');
      let snapshots = 0;
      const buildSnapshot = httpDb.getDashboardState.bind(httpDb);
      httpDb.getDashboardState = () => { snapshots += 1; return buildSnapshot(); };
      httpDb.emit('state_changed', { reason: 'test' });
      assert.equal(snapshots, 0);
      const token = getSessionToken();
      assert.match(token, /^[a-f0-9]{64}$/);
      const authPath = path.join(httpDataDir, 'hub-auth.json');
      assert.equal(JSON.parse(fs.readFileSync(authPath, 'utf8')).token, token);
      assert.equal(fs.statSync(authPath).mode & 0o777, 0o600);
      checkWaitRunWithoutListener(httpDataDir, service.port, token);
      const request = simulatedHttpRequest(service.server, '127.0.0.1:29890', token);
      const health = await request('GET', '/health', null, {});
      assert.deepEqual(health.body, { ok: true, service: 'ai-hub', version: APP_VERSION });
      for (const [method, route] of [['GET', '/api/state'], ['GET', '/api/adapters'], ['GET', '/api/events'], ['POST', '/api/dispatch']]) {
        const denied = await request(method, route, null, {});
        assert.equal(denied.status, 401);
        assert.equal(denied.body.code, 'AUTH_REQUIRED');
        assert.equal(denied.headers['Access-Control-Allow-Origin'], undefined);
      }
      for (const [header, value, error] of [
        ['origin', 'https://evil.example', 'Forbidden origin'],
        ['host', '127.0.0.1:29889', 'Forbidden host'],
      ]) {
        const denied = await request('GET', '/health', null, { [header]: value });
        assert.equal(denied.status, 403);
        assert.deepEqual(denied.body, { error, code: 'FORBIDDEN' });
      }
      const login = await request('POST', '/api/auth/login', { token }, {});
      assert.equal(login.status, 200);
      const cookie = { cookie: 'other=test; ' + login.headers['Set-Cookie'].split(';', 1)[0] };
      assert.equal((await request('GET', '/api/state', null, cookie)).status, 200);
      assert.equal((await request('POST', '/api/dispatch', {}, cookie)).status, 401);
      const bearer = { authorization: `Bearer ${token}`, origin: 'http://localhost:29890', host: 'localhost' };
      const adapterResponse = await request('GET', '/api/adapters', null, bearer);
      assert.equal(adapterResponse.status, 200);
      assert.deepEqual(adapterResponse.body, {
        adapters: adapters.getAdapterDescriptors(httpConfig, probeAllClis(httpConfig)),
        personaPresets: adapters.PERSONA_PRESETS,
      });
      const updatedPersona = await request('POST', '/api/config', { persona: 'neon-trio', extraPaths: [MOCK_BIN_DIR] });
      assert.equal(updatedPersona.status, 200);
      assert.deepEqual(updatedPersona.body.adapters, adapterResponse.body.adapters);
      assert.deepEqual(updatedPersona.body.config.extraPaths, [MOCK_BIN_DIR]);
      assert.deepEqual(agentNamesAndRoles(updatedPersona.body.agents), presetNamesAndRoles(adapters.PERSONA_PRESETS['neon-trio']));
      assert.equal((await request('POST', '/api/config', { persona: 'invalid' })).status, 400);
      const resetPersona = await request('POST', '/api/config', { persona: 'default' });
      assert.equal(resetPersona.status, 200);
      assert.deepEqual(agentNamesAndRoles(resetPersona.body.agents), presetNamesAndRoles(adapters.PERSONA_PRESETS.default));
      assert.equal((await request('GET', '/api/usage?window=7d', null, bearer)).body.totals.total_runs, 0);
      assert.equal((await request('GET', '/api/usage?window=bad')).status, 400);
      const large = await request('POST', '/api/dispatch', [Buffer.alloc(1048576), Buffer.from('x')]);
      assert.equal(large.status, 413);
      assert.equal(large.headers.Connection, 'close');
      assert.deepEqual(large.body, { error: 'Payload too large', code: 'PAYLOAD_TOO_LARGE' });
      assert.equal(large.destroyed, true);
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
      await checkHttpContractRoutes(request);
      const startedAt = Date.now() - 60_000;
      const usageRun = addHistoricalRun(httpDb, { startedAt, finishedAt: startedAt + 1000 });
      const usageFile = writeDshFixture(DSH_SESSIONS_DIR, usageRun.workdir, 'http-backfill', [
        dshMessage(startedAt, { inputTokens: 2, cacheWriteTokens: 1, outputTokens: 4 }),
      ]);
      const backfillRoute = '/api/usage/backfill';
      assert.equal((await request('POST', backfillRoute, null, cookie)).status, 401);
      assert.equal(httpDb.getRunDetail(usageRun.id).run.usage_state, 'unknown');
      const backfill = await request('POST', backfillRoute);
      assert.equal(backfill.status, 200);
      assert.deepEqual(backfill.body, {
        scanned: 1, updated: 1, dshUpdated: 1, antigravityUpdated: 0, usage7d: httpDb.getUsageReport({ window: '7d' }),
      });
      assert.deepEqual({ ...httpDb.getRunDetail(usageRun.id).run }, {
        ...usageRun, tokens_in: 3, tokens_out: 4, usage_state: 'reported',
      });
      assert.equal((await request('POST', backfillRoute)).body.updated, 0);
      fs.rmSync(path.dirname(usageFile), { recursive: true, force: true });
      const stream = new EventEmitter();
      const frames = [];
      stream.writeHead = (status, headers) => {
        assert.equal(status, 200);
        assert.equal(headers['Access-Control-Allow-Origin'], undefined);
      };
      stream.write = (frame) => frames.push(frame);
      const req = Readable.from([]);
      Object.assign(req, { method: 'GET', url: '/api/events', headers: { host: 'localhost:29890', ...cookie } });
      service.server.emit('request', req, stream);
      const beforeBurst = snapshots;
      const run = httpDb.createRun({ agentId: 'codex', action: 'codex_plan', title: 'SSE', prompt: 'SSE' });
      httpDb.appendLog(run.id, 'stdout', 'first');
      httpDb.appendLog(run.id, 'stdout', 'second');
      httpDb.finishRun(run.id, { status: 'succeeded' });
      assert.equal(snapshots, beforeBurst);
      assert.deepEqual(frames.map((frame) => frame.split('\n', 1)[0]), ['event: state', 'event: run_started', 'event: run_finished']);
      await new Promise((resolve) => setTimeout(resolve, 170));
      assert.equal(snapshots, beforeBurst + 1);
      assert.match(frames[3], /event: log[\s\S]*"line":"first"[\s\S]*event: log[\s\S]*"line":"second"/);
      assert.match(frames[4], /^event: state\n/);
      assert.ok(!JSON.parse(frames[4].split('\n')[1].slice(6)).contracts[0].content);
      stream.emit('close');
      service.close();
      service = undefined;
      assert.equal(getSessionToken(), null);
      assert.equal(fs.existsSync(authPath), false);
      console.log('✓ HTTP auth, oversized stream disconnect and SSE debounce with immediate run lifecycle events');
      console.log('✓ HTTP routing, fallback port and idle SSE guard with simulated listener events');
      console.log('✓ HTTP rejection, shared concurrency, canonical write lock, worktree and lock release with simulated transport');
    } finally {
      http.Server.prototype.listen = originalListen;
      service?.close();
      httpDb.close();
    }
  }
}

async function checkSharedCore(requestedPort) {
  const { connectCore, resolveSocketPath } = await import('../src/ipc.mjs');
  const dataDir = path.join(TMP_DIR, 'shared-core-'.repeat(8));
  const helloLog = path.join(TMP_DIR, 'core-handshakes');
  const preload = path.join(TMP_DIR, 'capture-hello.mjs');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    codex: { bin: mockCodex }, dsh: { bin: mockDsh },
  }));
  fs.writeFileSync(preload, `
    import fs from 'node:fs';
    import net from 'node:net';
    if (process.argv[2] === 'mcp') {
      const connect = net.createConnection;
      net.createConnection = function (...args) {
        const socket = connect.apply(this, args);
        let buffered = '';
        socket.on('data', (chunk) => {
          buffered += chunk.toString();
          const lines = buffered.split('\\n');
          buffered = lines.pop();
          for (const line of lines) {
            const response = JSON.parse(line).result;
            if (response?.protocolVersion && response.canonicalDataDir) {
              fs.appendFileSync(${JSON.stringify(helloLog)}, JSON.stringify([process.pid, response.pid]) + '\\n');
            }
          }
        });
        return socket;
      };
    }
  `);
  const extraEnv = { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` };
  const clients = Array.from({ length: 2 }, () => startMcpClient(requestedPort, dataDir, { cli: true, extraEnv }));
  const tool = (client, name, args = {}) => client.call('tools/call', { name, arguments: args });
  let core;
  try {
    await Promise.all(clients.map((client) => client.call('initialize')));
    core = await connectCore({ dataDir, requireHttp: true });
    const { pid, httpUrl, httpPort } = core.hello;
    const auth = JSON.parse(fs.readFileSync(path.join(dataDir, 'hub-auth.json')));
    assert.deepEqual([auth.pid, auth.port], [pid, httpPort]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'hub.lock'))).pid, pid);
    const handshakes = fs.readFileSync(helloLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(new Map(handshakes), new Map(clients.map(({ child }) => [child.pid, pid])));
    assert.ok(clients.every(({ child }) => child.pid !== pid));
    const socketPath = resolveSocketPath(dataDir);
    assert.equal(fs.statSync(path.dirname(socketPath)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(socketPath).mode & 0o777, 0o600);
    await assert.rejects(core.request('core.constructor'), (err) => err.rpcCode === -32601);

    const served = execFileSync(CLI, ['serve', `--data_dir=${dataDir}`, '--no-open'], { encoding: 'utf8', timeout: 5000 });
    assert.ok(served.includes(httpUrl));
    assert.ok(served.includes(`PID ${pid}`));
    assert.ok(served.includes('hub-auth.json'));
    const bootstrapUrl = new URL(served.trim().split(String.fromCharCode(10)).at(-1));
    assert.equal(bootstrapUrl.origin, httpUrl);
    assert.match(bootstrapUrl.searchParams.get('bootstrap'), /^[a-f0-9]{64}$/);
    assert.ok(!served.includes(auth.token));
    const issued = await liveHttpRequest(httpUrl, auth.token)('POST', '/api/auth/exchange', {
      bootstrap_token: bootstrapUrl.searchParams.get('bootstrap'),
    }, {});
    assert.equal(issued.status, 200);

    const headers = { Authorization: `Bearer ${auth.token}` };
    const request = (route, options = {}) => fetch(httpUrl + route, { headers, ...options, signal: AbortSignal.timeout(5000) });
    const initial = await request('/api/state');
    assert.equal(initial.status, 200);
    assert.equal((await initial.json()).httpUrl, httpUrl);

    fs.rmSync(RELEASE_CODEX, { force: true });
    fs.rmSync(CODEX_PID, { force: true });
    const invocations = () => fs.readFileSync(SPAWN_LOG, 'utf8').split('\n').filter((line) => line === 'codex-task').length;
    const before = invocations();
    const args = { prompt: 'HOLD_CODEX_TEST', workdir: TMP_DIR, soft_wait_sec: 0 };
    const responses = await Promise.all(clients.map((client) => tool(client, 'codex_exec_backend', args)));
    const winner = responses.findIndex(({ isError }) => !isError);
    assert.equal(responses.filter(({ isError }) => !isError).length, 1);
    const [clientA, clientB] = [clients[winner], clients[1 - winner]];
    const run = responses[winner].structuredContent.run;
    assert.equal(responses[winner].structuredContent.async, true);
    assert.match(responses[1 - winner].structuredContent.error, /工作目录已有 Codex 写任务运行/);
    assert.match(responses[winner].structuredContent.wait_cmd, new RegExp(`--port ${httpPort} `));
    const busy = await request('/api/dispatch', { method: 'POST', body: JSON.stringify({ ...args, kind: 'codex_exec' }) });
    assert.equal(busy.status, 409);
    const deadline = Date.now() + 3000;
    while (!fs.existsSync(CODEX_PID) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const runnerPid = Number(fs.readFileSync(CODEX_PID, 'utf8'));
    assert.ok(Number.isSafeInteger(runnerPid) && runnerPid > 0);
    assert.equal(invocations(), before + 1, 'Conflicts must not launch another task process');
    process.kill(runnerPid, 0);

    await stopChild(clientA.child, { endInput: true });
    assert.equal(clientA.child.exitCode, 0);
    process.kill(pid, 0);
    process.kill(runnerPid, 0);
    const live = await (await request(`/api/runs/${run.id}`)).json();
    assert.equal(live.run.status, 'running');
    const waiting = core.request('core.waitRun', { run_id: run.id });
    const notified = once(core, 'run_finished', { signal: AbortSignal.timeout(5000) });
    const killed = await tool(clientB, 'app_kill_run', { run_id: run.id });
    assert.equal(killed.structuredContent.killed, true);
    assert.equal(killed.structuredContent.liveProcess, true);
    const result = await waiting;
    assert.equal(result.status, 'cancelled');
    assert.deepEqual(await notified, [result]);
    assert.throws(() => process.kill(runnerPid, 0), { code: 'ESRCH' });
    assert.equal((await (await request(`/api/runs/${run.id}`)).json()).run.status, 'cancelled');
    assert.equal((await (await request('/api/state')).json()).metrics.totalRuns, 1);
    console.log('✓ Two CLI MCP clients and HTTP share one core PID, enforce one writer and cancel a live process after MCP EOF');
  } finally {
    fs.writeFileSync(RELEASE_CODEX, '');
    core?.close();
    await Promise.all(clients.map(({ child }) => stopChild(child)));
    await stopTestCore(dataDir);
  }
}

async function checkIpcWaitWithoutHttp() {
  const { connectCore } = await import('../src/ipc.mjs');
  const dataDir = path.join(TMP_DIR, 'ipc-wait');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    dsh: { bin: mockDsh }, enableHttpServer: false,
  }));
  const { child, call } = startMcpClient(29889, dataDir, { cli: true });
  let core;
  try {
    await call('initialize');
    core = await connectCore({ dataDir });
    assert.equal(core.hello.httpPort, null);
    assert.equal(core.hello.httpUrl, null);
    assert.equal(fs.existsSync(path.join(dataDir, 'hub-auth.json')), false);
    const off = spawnSync(CLI, ['serve', `--data_dir=${dataDir}`, '--no-open'], { encoding: 'utf8', timeout: 5000 });
    assert.equal(off.status, 1);
    assert.match(off.stderr, /enableHttpServer is false/);

    const start = await call('tools/call', { name: 'dsh_inspect', arguments: {
      prompt: 'ASYNC_WAIT_TEST', workdir: TMP_DIR, soft_wait_sec: 0.05,
    } });
    assert.equal(start.structuredContent.async, true);
    assert.match(start.content[0].text, /已运行超过 0.05s/);
    assert.doesNotMatch(start.structuredContent.wait_cmd, /--port/);
    const runId = start.structuredContent.run.id;
    const waiter = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'dist', 'wait-run.mjs'),
      '--timeout', '5', runId, `--data_dir=${dataDir}`], { encoding: 'utf8', timeout: 7000 });
    assert.equal(waiter.status, 0, waiter.stderr);
    assert.match(waiter.stdout, new RegExp(`\\[DSH / dsh_inspect SUCCEEDED\\] \\| run_id=${runId}`));
    assert.match(waiter.stdout, /All clear after async wakeup/);
    const finished = await core.request('core.getRunDetail', { run_id: runId });
    assert.ok(waiter.stdout.includes(finished.run.output_text));
    console.log('✓ HTTP-disabled wait-run completes over IPC with the same terminal output and exit code');
  } finally {
    core?.close();
    await stopChild(child);
    await stopTestCore(dataDir);
  }
}

async function checkMcpAdapterDispatch(call) {
  const tool = (name, args) => call('tools/call', { name, arguments: args });
  const valid = await tool('app_update_config', {
    claude: { bin: mockClaude, extraArgs: ['--model', 'server-model'] }, gemini: { bin: mockGemini },
    customAdapters: [{ ...customAdapter, readOnlyArgs: ['plain-argv'] }], extraPaths: [MOCK_BIN_DIR],
  });
  assert.equal(valid.isError, undefined);
  assert.equal(valid.structuredContent.config.customAdapters[0].id, 'mytool');
  const before = valid.structuredContent.metrics.totalRuns;
  for (const [patch, message] of [
    [{ claude: { extraArgs: ['--print'] } }, /claude.extraArgs/],
    [{ gemini: { extraArgs: ['--policy=rules'] } }, /gemini.extraArgs/],
    [{ customAdapters: [{ ...customAdapter, id: 'all' }] }, /customAdapters\[0\]\.id/],
  ]) {
    const result = await tool('app_update_config', patch);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, message);
  }
  for (const [args, message] of [
    [{ adapter_id: 'missing' }, /adapter_id/], [{ adapter_id: 'antigravity' }, /adapter_id/],
    [{ adapter_id: 'claude', mode: 'unknown' }, /mode/],
    [{ adapter_id: 'claude', resume_session_id: '--resume' }, /resume_session_id/],
    [{ adapter_id: 'gemini', resume_session_id: 'some-id' }, /resume_session_id/],
    [{ adapter_id: 'claude', workdir: mockClaude }, /工作目录/],
    [{ adapter_id: 'claude', timeout_sec: -1 }, /timeout_sec/],
  ]) {
    const result = await tool('adapter_dispatch', { prompt: 'Reject before a run is created', ...args });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, message);
  }
  assert.equal((await tool('app_get_dashboard_state', {})).structuredContent.metrics.totalRuns, before);
  const claude = await tool('adapter_dispatch', {
    adapter_id: 'claude', mode: 'plan', prompt: 'ASSISTANT_ONLY', resume_session_id: 'claude-native-123', workdir: TMP_DIR,
  });
  assert.equal(claude.isError, false);
  assert.deepEqual([claude.structuredContent.run.thread_id, claude.structuredContent.run.tokens_in,
    claude.structuredContent.run.tokens_out, claude.content[0].text], ['claude-native-123', 4, 1, 'Claude assistant text']);
  const configuredArgsOnly = await tool('adapter_dispatch', {
    adapter_id: 'claude', prompt: 'Check argv', workdir: TMP_DIR, extraArgs: ['--model', 'caller-model'],
  });
  assert.equal(configuredArgsOnly.isError, false);
  assert.deepEqual(JSON.parse(configuredArgsOnly.content[0].text.split('\n\n')[1]).args,
    ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'plan', '--model', 'server-model', 'Check argv']);
  const custom = await tool('adapter_dispatch', { adapter_id: 'mytool', prompt: 'Append this prompt', workdir: TMP_DIR });
  assert.equal(custom.isError, false);
  assert.deepEqual(JSON.parse(custom.content[0].text.split('\n')[1]).args, ['plain-argv', 'Append this prompt']);
  const gemini = await tool('adapter_dispatch', {
    adapter_id: 'gemini', mode: 'inspect', prompt: 'PLAIN_GEMINI', workdir: TMP_DIR, async: true,
  });
  assert.equal(gemini.structuredContent.async, true);
  const runId = gemini.structuredContent.run.id;
  assert.ok(gemini.structuredContent.wait_cmd.includes(runId));
  const detail = await eventually(async () => {
    const { structuredContent } = await tool('app_get_run_logs', { run_id: runId });
    if (structuredContent.run.status !== 'running') return structuredContent;
  });
  assert.deepEqual([detail.run.status, detail.run.output_text, detail.run.usage_state],
    ['succeeded', '## Gemini text\n\nFallback output', 'unknown']);
  console.log('✓ MCP adapter_dispatch sync and async execution, configuration and pre-run rejection');
}

async function runTests() {
  const blocker = http.createServer((_req, res) => res.writeHead(503).end());
  let child;
  try {
    await runModuleGuards();
    const { saveConfig } = await fromBuild('config');
    await checkStep2Http(saveConfig);
    fs.mkdirSync(DATA_DIR);
    fs.writeFileSync(path.join(DATA_DIR, 'config.json'), JSON.stringify({
      codex: { bin: mockCodex }, dsh: { bin: mockDsh }, enableHttpServer: !SKIP_HTTP_CHECK,
    }));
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
    assert.equal(init.serverInfo.version, '3.0.1');
    assert.equal(init.protocolVersion, '2025-03-26');
    for (const protocolVersion of ['2024-11-05', '2025-06-18', '2025-11-25', '2099-01-01', undefined]) {
      const response = await call('initialize', { protocolVersion });
      const supported = ['2024-11-05', '2025-06-18', '2025-11-25'].includes(protocolVersion);
      assert.equal(response.protocolVersion, supported ? protocolVersion : '2025-11-25');
    }

    // 2. Tools list & MCP App metadata check
    const { tools } = await call('tools/list');
    assert.equal(tools.filter(({ name }) => name !== 'adapter_dispatch').length, 18);
    assert.equal(tools.length, 19);
    assert.deepEqual(tools.find(({ name }) => name === 'adapter_dispatch').inputSchema.properties.mode.enum,
      ['inspect', 'plan', 'exec', 'review']);
    const openTool = tools.find((t) => t.name === 'open_ai_hub');
    assert.ok(openTool, 'open_ai_hub tool must exist');
    assert.equal(openTool._meta.ui.resourceUri, 'ui://ai-hub/dashboard.html');
    assert.equal(openTool._meta['com.google.antigravity/ui'].entrypoints.length, 2);
    assert.deepEqual(tools.find((tool) => tool.name === 'hub_get_usage').inputSchema.properties.window.enum, ['24h', '7d', '30d', 'all']);
    const tokenSchema = tools.find((tool) => tool.name === 'hub_sync_agent_status').inputSchema.properties;
    for (const field of ['tokens_in', 'tokens_out']) {
      assert.equal(tokenSchema[field].type, 'integer');
      assert.equal(tokenSchema[field].minimum, 0);
    }
    const contractList = tools.find((tool) => tool.name === 'hub_list_contracts');
    assert.deepEqual(contractList.inputSchema.properties.kind.enum, ['contract', 'decision', 'pitfall', 'guardrail']);

    const appOnly = tools.filter((tool) => tool.name.startsWith('app_'));
    assert.equal(appOnly.length, 8);
    assert.ok(appOnly.some((tool) => tool.name === 'app_get_contract'), 'app_get_contract must exist');
    assert.ok(appOnly.some((tool) => tool.name === 'app_backfill_usage'), 'app_backfill_usage must exist');
    const configSchema = appOnly.find((tool) => tool.name === 'app_update_config').inputSchema.properties;
    assert.deepEqual(configSchema.persona.enum, ['default', 'neon-trio']);
    assert.deepEqual(configSchema.extraPaths, { type: 'array', items: { type: 'string' } });
    for (const tool of appOnly) assert.deepEqual(tool._meta.ui.visibility, ['app']);

    // 3. Resources read (single-file MCP App HTML)
    const { resources } = await call('resources/list');
    assert.equal(resources[0].mimeType, 'text/html;profile=mcp-app');
    const resRead = await call('resources/read', { uri: 'ui://ai-hub/dashboard.html' });
    const html = resRead.contents[0].text;
    assert.ok(html.includes('<!DOCTYPE html>'), 'Valid HTML');
    assert.ok(html.includes('<div id="root">'), 'Single-file React MCP App root');
    assert.ok(html.includes('app_get_dashboard_state'), 'Includes MCP App bridge state RPC');
    assert.ok(html.includes('多 Agent 协同拓扑'), 'Includes live topology UI');
    assert.ok(html.includes('Token 用量与外援分担'), 'Includes real usage & delegation analytics UI');
    assert.ok(html.includes('回补历史用量'), 'Includes historical usage backfill UI');
    assert.ok(html.includes('X-AI-Hub-CSRF'), 'Includes browser CSRF auth header');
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
    assert.equal(syncDoneRes.structuredContent.run.execution_kind, 'host');
    assert.equal(syncDoneRes.structuredContent.run.source, 'host');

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
    const { agents, personaPresets, adapters } = initSnap.structuredContent;
    assert.deepEqual(agentNamesAndRoles(agents), presetNamesAndRoles(personaPresets.default));
    assert.deepEqual(adapters.map(({ id }) => id), ['antigravity', 'codex', 'dsh', 'claude', 'gemini']);

    const cfgRes = await call('tools/call', {
      name: 'app_update_config',
      arguments: {
        codex: { bin: path.basename(mockCodex), planTimeoutSec: 720 },
        dsh: { bin: mockDsh, timeoutSec: 750 },
        demoMode: false,
        persona: 'neon-trio',
        extraPaths: [MOCK_BIN_DIR],
      },
    });
    assert.equal(cfgRes.structuredContent.clis.codex.found, true);
    assert.equal(cfgRes.structuredContent.clis.dsh.found, true);
    assert.equal(cfgRes.structuredContent.config.dsh.timeoutSec, 750);
    assert.equal(cfgRes.structuredContent.config.codex.planTimeoutSec, 720);
    assert.deepEqual(agentNamesAndRoles(cfgRes.structuredContent.agents), presetNamesAndRoles(personaPresets['neon-trio']));
    assert.deepEqual(cfgRes.structuredContent.config.extraPaths, [MOCK_BIN_DIR]);
    assert.equal(cfgRes.structuredContent.adapters.find(({ id }) => id === 'codex').resolvedPath, mockCodex);
    assert.equal(cfgRes.structuredContent.adapters.find(({ id }) => id === 'dsh').timeoutSec, 750);
    const defaultPersona = await call('tools/call', { name: 'app_update_config', arguments: { persona: 'default' } });
    assert.deepEqual(agentNamesAndRoles(defaultPersona.structuredContent.agents), presetNamesAndRoles(personaPresets.default));
    console.log('✓ MCP snapshot adapter metadata, persona switching and configured runner search paths');

    // 6. Real child-process execution for DSH read-only inspection
    const dshRes = await call('tools/call', {
      name: 'dsh_inspect',
      arguments: { prompt: '检查权限校验与未使用导入', check_type: 'security', workdir: TMP_DIR },
    });
    assert.equal(dshRes.structuredContent.run.status, 'succeeded');
    assert.equal(dshRes.structuredContent.run.findings_count, 2);
    assert.equal(dshRes.structuredContent.run.readonly_ok, null);
    assert.equal(dshRes.structuredContent.run.execution_kind, 'cli');
    assert.equal(dshRes.structuredContent.run.usage_state, 'unknown');
    assert.match(dshRes.structuredContent.run.output_text, /未校验（非 Git 目录）/);

    // 7. Real child-process execution for Codex double-blind plan (thread_id + token parsing + -o output)
    const codexRes = await call('tools/call', {
      name: 'codex_plan_backend',
      arguments: { prompt: '设计 items 后端模块', blind_mode: true, workdir: TMP_DIR },
    });
    assert.equal(codexRes.structuredContent.run.status, 'succeeded');
    assert.equal(codexRes.structuredContent.run.tokens_in, 1234);
    assert.equal(codexRes.structuredContent.run.tokens_out, 456);
    assert.equal(codexRes.structuredContent.run.usage_state, 'reported');
    assert.equal(codexRes.structuredContent.run.source, 'mcp');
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
    await checkToolError('hub_create_contract', [], /Contract input must be an object/);
    const usage = (await tool('hub_get_usage', { window: '7d' })).structuredContent;
    assert.equal(usage.window, '7d');
    assert.deepEqual(usage.totals, {
      total_runs: 7, delegated_runs: 6, delegation_ratio: 6 / 7, succeeded: 6, failed: 0, timeout: 0,
      cancelled: 1, tokens_in: 4 * 1234, tokens_out: 4 * 456, usage_reported: 4, usage_unknown: 3, demo_runs: 0,
    });
    assert.deepEqual((await tool('hub_get_usage', {})).structuredContent, usage);
    assert.equal(usage.by_agent.find(({ agent_id }) => agent_id === 'dsh').tokens_in, null);
    await checkToolError('hub_get_usage', { window: null }, /Invalid usage window/);
    assert.equal((await tool('app_get_run_logs', { run_id: activeId })).structuredContent.run.source, 'app');
    const mcpInvocations = fs.readFileSync(SPAWN_LOG, 'utf8');
    await checkToolError('app_quick_dispatch', { kind: 'unknown', prompt, workdir: TMP_DIR }, /未知派单类型/);
    await checkToolError('codex_exec_backend', { prompt, workdir: path.join(TMP_DIR, 'missing'), async: true }, /工作目录/);
    assert.equal(fs.readFileSync(SPAWN_LOG, 'utf8'), mcpInvocations);
    assert.equal((await tool('app_get_dashboard_state', {})).structuredContent.metrics.totalRuns, 7);
    console.log('✓ MCP quick and primary tools reject invalid requests without spawning or adding runs');

    // 10. Decoupled HTTP telemetry endpoint verification (for CC GUI / browser)
    if (!SKIP_HTTP_CHECK) {
      const authPath = path.join(DATA_DIR, 'hub-auth.json');
      const auth = JSON.parse(fs.readFileSync(authPath, 'utf8'));
      assert.equal(fs.statSync(authPath).mode & 0o777, 0o600);
      assert.equal(auth.port, port);
      assert.notEqual(auth.pid, child.pid);
      assert.equal(auth.pid, JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'hub.lock'))).pid);
      const { connectCore } = await import('../src/ipc.mjs');
      const core = await connectCore({ dataDir: DATA_DIR, requireHttp: true });
      try {
        assert.equal(core.hello.pid, auth.pid);
        assert.equal(core.hello.httpUrl, baseUrl);
      } finally {
        core.close();
      }
      assert.match(auth.token, /^[a-f0-9]{64}$/);
      assert.ok(auth.updatedAt <= Date.now());
      const authHeaders = { Authorization: `Bearer ${auth.token}` };
      const login = await liveHttpRequest(baseUrl, auth.token)('POST', '/api/auth/login', { token: auth.token }, {});
      assert.equal(login.status, 200);
      const cookie = login.headers['set-cookie'].split(';', 1)[0];
      const get = (route, headers = authHeaders) => fetch(`${baseUrl}${route}`, { headers });
      const healthRes = await get('/health', {});
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get('access-control-allow-origin'), null);
      assert.deepEqual(await healthRes.json(), { ok: true, service: 'ai-hub', version: '3.0.1' });
      const stateRes = await get('/api/state');
      const stateJson = await stateRes.json();
      assert.equal(stateJson.metrics.totalRuns, 7);
      assert.equal(stateJson.metrics.perAgent.antigravity.totalRuns, 1);
      assert.equal(stateJson.httpUrl, baseUrl);
      assert.deepEqual(stateJson.usage7d, usage);
      const adapterResponse = await get('/api/adapters');
      assert.equal(adapterResponse.status, 200);
      assert.deepEqual(await adapterResponse.json(), { adapters: stateJson.adapters, personaPresets: stateJson.personaPresets });
      assert.ok(!Object.hasOwn(stateJson.contracts[0], 'content'));
      const contract = ctrRes.structuredContent.contract;
      assert.deepEqual(await (await get(`/api/contracts/${contract.id}`)).json(),
        (await tool('app_get_contract', { id: contract.id })).structuredContent);
      assert.equal((await get('/api/contracts/missing')).status, 404);
      assert.deepEqual(await (await get('/api/usage?window=7d')).json(), usage);
      assert.equal((await get('/api/usage?window=30s')).status, 400);
      const pageRes = await get('/', {});
      assert.equal(pageRes.status, 200);
      assert.equal(pageRes.headers.get('set-cookie'), null);
      const pageHtml = await pageRes.text();
      assert.ok(pageHtml.length);
      assert.ok(!pageHtml.includes(auth.token));
      assert.doesNotMatch(pageHtml, /<meta[^>]+name=["']ai-hub-token/);
      for (const denied of [
        await get('/api/state', {}),
        await get('/api/state', { Authorization: `Bearer ${'0'.repeat(64)}` }),
        await get('/api/events', {}),
        await get('/api/adapters', {}),
        await fetch(`${baseUrl}/api/dispatch`, { method: 'POST', body: '{}' }),
        await fetch(`${baseUrl}/api/dispatch`, { method: 'POST', body: '{}', headers: { Cookie: cookie } }),
      ]) {
        assert.equal(denied.status, 401);
        assert.equal(denied.headers.get('access-control-allow-origin'), null);
        assert.deepEqual(await denied.json(), { error: 'Authentication required', code: 'AUTH_REQUIRED' });
      }
      const originDenied = await get('/api/state', { ...authHeaders, Origin: 'https://evil.example' });
      assert.equal(originDenied.status, 403);
      assert.deepEqual(await originDenied.json(), { error: 'Forbidden origin', code: 'FORBIDDEN' });
      const hostDenied = await new Promise((resolve, reject) => {
        import('node:http').then(({ default: http }) => {
          const req = http.request(
            { hostname: '127.0.0.1', port, path: '/health', method: 'GET', headers: { Host: 'evil.example' } },
            (res) => {
              let body = '';
              res.on('data', (c) => (body += c.toString('utf8')));
              res.on('end', () => resolve({ status: res.statusCode, json: () => Promise.resolve(JSON.parse(body)) }));
            }
          );
          req.on('error', reject);
          req.end();
        }).catch(reject);
      });
      assert.equal(hostDenied.status, 403);
      assert.deepEqual(await hostDenied.json(), { error: 'Forbidden host', code: 'FORBIDDEN' });
      assert.equal((await get('/api/state', { Cookie: cookie })).status, 200);
      assert.equal((await get('/api/state', { 'X-AI-Hub-Token': auth.token, Origin: baseUrl })).status, 200);

      const tooLarge = await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, val) => {
          if (settled) return;
          settled = true;
          fn(val);
        };
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/api/dispatch',
            method: 'POST',
            headers: { ...authHeaders, 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
          },
          (res) => {
            let body = '';
            res.on('data', (c) => (body += c.toString('utf8')));
            res.on('end', () => finish(resolve, {
              status: res.statusCode,
              connection: res.headers.connection,
              json: () => Promise.resolve(JSON.parse(body)),
            }));
          }
        );
        req.setTimeout(5000, () => {
          req.destroy();
          finish(reject, new Error('413 check timed out'));
        });
        req.on('error', (err) => {
          if (err.code === 'EPIPE' || err.code === 'ECONNRESET') return;
          finish(reject, err);
        });
        const chunk = Buffer.alloc(64 * 1024, 0x20);
        let remaining = 1024 * 1024 + 1;
        const pump = () => {
          while (remaining > 0 && !req.destroyed && !settled) {
            const slice = remaining >= chunk.length ? chunk : chunk.subarray(0, remaining);
            remaining -= slice.length;
            if (!req.write(slice)) {
              req.once('drain', pump);
              return;
            }
          }
          if (remaining === 0 && !req.destroyed && !settled) req.end();
        };
        pump();
      });
      assert.equal(tooLarge.status, 413);
      assert.equal(tooLarge.connection, 'close');
      assert.deepEqual(await tooLarge.json(), { error: 'Payload too large', code: 'PAYLOAD_TOO_LARGE' });
      console.log('✓ Live HTTP auth and headers, contracts and usage API, oversized request response');

      // 11. Async dispatch (async:true) + zero-polling SSE wait-run.mjs reactive wakeup test
      const asyncRes = await call('tools/call', {
        name: 'dsh_inspect',
        arguments: { prompt: 'ASYNC_WAIT_TEST', workdir: TMP_DIR, async: true, title: '异步唤醒实测' },
      });
      assert.equal(asyncRes.structuredContent.async, true);
      assert.equal(asyncRes.structuredContent.status, 'running');
      const asyncRunId = asyncRes.structuredContent.run?.id;
      assert.ok(asyncRunId, 'async dispatch must return run_id immediately');
      const waitCmd = asyncRes.structuredContent.wait_cmd;
      assert.ok(waitCmd.startsWith(`node "${path.join(PLUGIN_ROOT, 'dist', 'wait-run.mjs')}" --port ${port} ${asyncRunId}`));
      assert.ok(waitCmd.endsWith(`"--data_dir=${DATA_DIR}"`), 'wait command must quote the custom data directory');

      const waitOut = await new Promise((resolve, reject) => {
        const waitScript = path.join(PLUGIN_ROOT, 'dist', 'wait-run.mjs');
        const env = { ...process.env, AI_HUB_DATA_DIR: DATA_DIR };
        delete env.AI_HUB_TOKEN;
        delete env.AI_HUB_HTTP_PORT;
        const w = spawn(process.execPath, [waitScript, '--timeout', '20', asyncRunId], {
          env,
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
      const waitEnv = { ...process.env };
      delete waitEnv.AI_HUB_TOKEN;
      delete waitEnv.AI_HUB_DATA_DIR;
      assert.match(execFileSync('bash', ['-c', waitCmd], { env: waitEnv, encoding: 'utf8', timeout: 5000 }), /All clear after async wakeup/);
      console.log('✓ HTTP port fallback, dashboard URL and zero-polling SSE wait command use the same port');

      const post = (route, body) => fetch(`${baseUrl}/api/${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AI-Hub-Token': auth.token }, body: JSON.stringify(body),
      });
      const getState = async () => (await get('/api/state')).json();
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
      invocations = fs.readFileSync(SPAWN_LOG, 'utf8');
      assert.equal((await post('config', { codex: { extraArgs }, dsh: { extraArgs } })).status, 400);
      await checkToolError('app_update_config', { dsh: { extraArgs } }, /extraArgs/);
      assert.equal(fs.readFileSync(SPAWN_LOG, 'utf8'), invocations);
      assert.equal((await getState()).metrics.totalRuns, before);
      assert.deepEqual((await getState()).config.codex.extraArgs, []);
      assert.equal((await post('config', { codex: { extraArgs: [] }, dsh: { extraArgs: [] }, concurrency: { dsh: 1 } })).status, 200);
      console.log('✓ HTTP and MCP config reject unsafe argv before persistence or CLI starts');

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
      assert.equal(isolatedDetail.structuredContent.run.source, 'http');
      const after = await tool('codex_exec_backend', { prompt: 'Run after release', workdir: alias });
      assert.equal(after.structuredContent.run.status, 'succeeded');
      console.log('✓ Shared Codex/DSH concurrency, symlinked write-directory exclusion, worktree exemption and lock release');
      const request = async (method, route, body, headers = authHeaders) => {
        const response = await fetch(`${baseUrl}${route}`, {
          method, headers, body: method === 'POST' ? JSON.stringify(body) : undefined,
        });
        return { status: response.status, body: await response.json() };
      };
      await checkHttpContractRoutes(request);
      await checkSharedCore(requestedPort);
      await checkIpcWaitWithoutHttp();
    }

    const decision = { title: 'MCP decision', kind: 'decision', workspace_id: 'mcp-a', status: 'verified', content: 'Initial' };
    const created = (await tool('hub_create_contract', decision)).structuredContent.contract;
    const revised = (await tool('hub_create_contract', {
      ...decision, id: created.id, expected_revision: 1, change_note: 'Revised', content: 'Changed',
    })).structuredContent.contract;
    assert.equal(revised.revision, 2);
    const conflict = await tool('hub_create_contract', { ...decision, id: created.id, expected_revision: 1 });
    assert.equal(conflict.isError, true);
    assert.deepEqual(conflict.structuredContent, { error: `Contract ${created.id} is at revision 2`, code: 'CONFLICT' });
    const contractDetail = (await tool('app_get_contract', { id: created.id })).structuredContent;
    assert.deepEqual(contractDetail.revisions.map(({ revision, content }) => [revision, content]),
      [[2, 'Changed'], [1, 'Initial']]);
    for (const other of [
      { ...decision, workspace_id: 'mcp-b' },
      { ...decision, kind: 'guardrail' },
      { ...decision, status: 'draft' },
    ]) {
      assert.equal((await tool('hub_create_contract', other)).structuredContent.contract.revision, 1);
    }
    const listed = (await tool('hub_list_contracts', {
      workspace_id: 'mcp-a', kind: 'decision', status: 'verified',
    })).structuredContent.contracts;
    assert.deepEqual(listed.map(({ id }) => id), [created.id]);
    assert.equal(listed[0].revision, 2);
    assert.ok(!Object.hasOwn(listed[0], 'content'));
    console.log('✓ MCP version conflicts, revision history and filtered compact contract lists');

    const agy = (await tool('hub_sync_agent_status', { status: 'running', current_task: 'Usage fixture' })).structuredContent.run;
    writeAntigravityFixture(ANTIGRAVITY_BRAIN_DIR, 'mcp-live', [antigravityTurn(agy.started_at, 10, 20, 3)]);
    for (const value of [-1, 0.5, '2', null]) {
      await checkToolError('hub_sync_agent_status', { status: 'error', tokens_in: value }, /non-negative integer/);
    }
    assert.equal((await tool('app_get_run_logs', { run_id: agy.id })).structuredContent.run.status, 'running');
    const collected = (await tool('hub_sync_agent_status', { status: 'error' })).structuredContent.run;
    assert.deepEqual([collected.id, collected.status, collected.usage_state, collected.tokens_in, collected.tokens_out],
      [agy.id, 'failed', 'reported', 30, 3]);
    const explicitRun = (await tool('hub_sync_agent_status', {
      status: 'running', current_task: 'Explicit usage fixture',
    })).structuredContent.run;
    writeAntigravityFixture(ANTIGRAVITY_BRAIN_DIR, 'mcp-live', [antigravityTurn(explicitRun.started_at, 100, 200, 300)]);
    const explicit = (await tool('hub_sync_agent_status', { status: 'idle', tokens_in: 0 })).structuredContent.run;
    assert.deepEqual([explicit.id, explicit.status, explicit.usage_state, explicit.tokens_in, explicit.tokens_out],
      [explicitRun.id, 'succeeded', 'reported', 0, 0]);

    // Guard 1: Switching tasks directly without idle must still capture Antigravity usage on the superseded run
    const switchBrain = path.join(TMP_DIR, 'antigravity-switch-brain');
    fs.mkdirSync(switchBrain, { recursive: true });
    const switchRunA = (await tool('hub_sync_agent_status', {
      status: 'planning', current_task: 'Switch Task A',
    })).structuredContent.run;
    await new Promise((resolve) => setTimeout(resolve, 15));
    writeAntigravityFixture(ANTIGRAVITY_BRAIN_DIR, 'mcp-switch', [antigravityTurn(switchRunA.started_at + 5, 40, 60, 12)]);
    const switchRunB = (await tool('hub_sync_agent_status', {
      status: 'running', current_task: 'Switch Task B',
    })).structuredContent.run;
    assert.notEqual(switchRunB.id, switchRunA.id);
    const closedA = (await tool('app_get_run_logs', { run_id: switchRunA.id })).structuredContent.run;
    assert.equal(closedA.status, 'succeeded');
    assert.equal(closedA.usage_state, 'reported');
    assert.ok(closedA.tokens_in >= 100 && closedA.tokens_out >= 12,
      `Superseded Antigravity run must collect transcript usage, got ${closedA.tokens_in}/${closedA.tokens_out}`);
    await tool('hub_sync_agent_status', { status: 'idle', notes: 'Done switch test' });

    // Guard 2: Late-flushed transcript.jsonl is automatically recovered by delayed backfill without manual trigger
    const lateDir = path.join(TMP_DIR, 'late-backfill-core');
    const lateBrain = path.join(TMP_DIR, 'late-backfill-brain');
    fs.mkdirSync(lateDir, { recursive: true });
    fs.mkdirSync(lateBrain, { recursive: true });
    const prevBrainEnv = process.env.AI_HUB_ANTIGRAVITY_BRAIN_DIR;
    const prevDelayEnv = process.env.AI_HUB_BACKFILL_DELAY_MS;
    process.env.AI_HUB_ANTIGRAVITY_BRAIN_DIR = lateBrain;
    process.env.AI_HUB_BACKFILL_DELAY_MS = '80';
    const { startCore } = await fromBuild('core-daemon');
    let lateCore;
    try {
      lateCore = await startCore({ dataDir: lateDir, useSocket: false });
      const started = await lateCore.request('core.syncAgentStatus', { status: 'running', current_task: 'Late flush task' });
      await new Promise((resolve) => setTimeout(resolve, 15));
      const ended = await lateCore.request('core.syncAgentStatus', { status: 'idle', notes: 'Ended before flush' });
      assert.equal(ended.run.usage_state, 'unknown');
      writeAntigravityFixture(lateBrain, 'late-conv', [antigravityTurn(ended.run.finished_at + 1000, 77, 23, 19)]);
      const deadline = Date.now() + 2000;
      let detail = await lateCore.request('core.getRunDetail', { run_id: started.run.id });
      while (detail.run.usage_state !== 'reported' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        detail = await lateCore.request('core.getRunDetail', { run_id: started.run.id });
      }
      assert.deepEqual([detail.run.usage_state, detail.run.tokens_in, detail.run.tokens_out], ['reported', 100, 19]);
    } finally {
      await lateCore?.close();
      if (prevBrainEnv === undefined) delete process.env.AI_HUB_ANTIGRAVITY_BRAIN_DIR;
      else process.env.AI_HUB_ANTIGRAVITY_BRAIN_DIR = prevBrainEnv;
      if (prevDelayEnv === undefined) delete process.env.AI_HUB_BACKFILL_DELAY_MS;
      else process.env.AI_HUB_BACKFILL_DELAY_MS = prevDelayEnv;
    }
    console.log('✓ MCP Antigravity transcript collection, task-switch capture, delayed backfill and token validation');

    await checkMcpAdapterDispatch(call);
    console.log(SKIP_HTTP_CHECK
      ? '✅ AI Hub module, MCP and simulated HTTP checks passed (live HTTP skipped).'
      : '✅ All AI Hub end-to-end verification checks passed!');
  } finally {
    await stopChild(child);
    await stopTestCore(DATA_DIR);
    blocker.close();
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});
