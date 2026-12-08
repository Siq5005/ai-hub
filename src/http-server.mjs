import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getAdapterDescriptors, PERSONA_PRESETS } from './adapters.mjs';
import { ConfigError, probeAllClis, saveConfig } from './config.mjs';
import { createDispatcher, DispatchError } from './dispatch.mjs';
import { ConflictError, ContractInputError, SessionInputError, USAGE_WINDOWS } from './db.mjs';
import { canonicalizeDataDir } from './ipc.mjs';
import { killRun } from './runners.mjs';
import { buildSafeChildEnv, redactSecrets } from './security.mjs';
import { APP_VERSION } from './version.mjs';

const BODY_LIMIT = 1024 * 1024;
const SSE_INTERVAL = 120;
const BOOTSTRAP_TTL = 60_000;
const DIFF_LIMIT = 256 * 1024;
const SESSION_COOKIE = 'ai_hub_session';
const AUTH_REQUIRED = { error: 'Authentication required', code: 'AUTH_REQUIRED' };
const NO_STORE = { 'Cache-Control': 'no-store' };
const ASSET_TYPES = new Map([
  ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.woff2', 'font/woff2'],
  ['.json', 'application/json; charset=utf-8'], ['.map', 'application/json; charset=utf-8'],
]);
let currentSessionToken = null;

export function getSessionToken() {
  return currentSessionToken;
}

function sendJson(res, status, data, headers = {}, onSent) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data), onSent);
}

function readJsonBody(req, res) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    let bytes = 0;
    const tooLarge = () => {
      req.pause();
      req.off('data', onData);
      req.off('end', onEnd);
      chunks = [];
      sendJson(res, 413, { error: 'Payload too large', code: 'PAYLOAD_TOO_LARGE' },
        { Connection: 'close' }, () => {
          if (typeof req.socket?.end === 'function') {
            req.socket.end();
            setTimeout(() => req.destroy(), 50).unref();
          } else {
            req.destroy();
          }
        });
      resolve(undefined);
    };
    const onData = (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > BODY_LIMIT) return tooLarge();
      chunks.push(buffer);
    };
    const onEnd = () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw.trim() ? JSON.parse(raw) : {});
      } catch {
        reject(new DispatchError('Invalid JSON body'));
      }
    };
    req.once('error', reject);
    if (Number(req.headers['content-length']) > BODY_LIMIT) return tooLarge();
    req.on('data', onData);
    req.once('end', onEnd);
  });
}

function tokenMatches(value, token) {
  if (typeof value !== 'string' || value.length !== token.length) return false;
  const candidate = Buffer.from(value);
  return candidate.length === token.length && timingSafeEqual(candidate, token);
}

function browserSessionId(req) {
  const prefix = SESSION_COOKIE + '=';
  return req.headers.cookie?.split(';').map((entry) => entry.trim())
    .find((entry) => entry.startsWith(prefix))?.slice(prefix.length);
}

function authorized(req, serviceToken, session) {
  const { authorization } = req.headers;
  const bearer = authorization?.match(/^Bearer (\S+)$/i)?.[1];
  if (tokenMatches(bearer, serviceToken) || tokenMatches(req.headers['x-ai-hub-token'], serviceToken)) return true;
  return Boolean(session && (req.method === 'GET' || req.method === 'HEAD' ||
    tokenMatches(req.headers['x-ai-hub-csrf'], session.csrfBytes)));
}

function sessionCookie(sessionId, clear = false) {
  return SESSION_COOKIE + '=' + sessionId + '; HttpOnly; SameSite=Strict; Path=/' + (clear ? '; Max-Age=0' : '');
}

function getAsset(webDir, rawPath) {
  const segments = decodeURIComponent(rawPath).split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || /[\\\x00]/.test(segment))) return null;
  try {
    const root = path.join(fs.realpathSync(webDir), 'assets');
    if (fs.realpathSync(root) !== root) return null;
    const file = fs.realpathSync(path.join(root, ...segments));
    if (!file.startsWith(root + path.sep) || !fs.statSync(file).isFile()) return null;
    return { body: fs.readFileSync(file), type: ASSET_TYPES.get(path.extname(file)) ?? 'application/octet-stream' };
  } catch (err) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'].includes(err.code)) return null;
    throw err;
  }
}

function publishAuth(dataDir, port, token) {
  const authPath = path.join(dataDir, 'hub-auth.json');
  const tempPath = path.join(dataDir, `.hub-auth-${randomUUID()}.tmp`);
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    fs.writeFileSync(tempPath, JSON.stringify({ port, pid: process.pid, token, updatedAt: Date.now() }),
      { mode: 0o600, flag: 'wx' });
    fs.renameSync(tempPath, authPath);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
  return () => {
    try {
      const auth = JSON.parse(fs.readFileSync(authPath, 'utf8'));
      if (auth.pid === process.pid && auth.token === token) fs.unlinkSync(authPath);
    } catch {
      // A replacement or missing file belongs to another session.
    }
    if (currentSessionToken === token) currentSessionToken = null;
  };
}

function eventData(name, payload) {
  return `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function workspaceDiff(root) {
  const options = { cwd: root, encoding: 'utf8', timeout: 5000, shell: false,
    stdio: ['ignore', 'pipe', 'ignore'], env: buildSafeChildEnv('probe') };
  const git = (...args) => execFileSync('git', [
    '--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args,
  ], options);
  try {
    if (git('rev-parse', '--is-inside-work-tree').trim() !== 'true') throw new Error('Outside worktree');
  } catch {
    return { is_git: false, branch: '', files: [], diff_text: '' };
  }
  const branch = git('branch', '--show-current').trim();
  const status = git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames').split('\0').filter(Boolean);
  let base = 'HEAD';
  try {
    git('rev-parse', '--verify', 'HEAD');
  } catch (err) {
    if (err.status !== 128) throw err;
    base = git('hash-object', '-t', 'tree', '--stdin').trim();
  }
  const diff = (...args) => git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', ...args, base, '--');
  const counts = new Map(diff('--numstat', '-z').split('\0').filter(Boolean).map((line) => {
    const [, added, deleted, file] = /^([^\t]+)\t([^\t]+)\t([\s\S]+)$/.exec(line);
    return [file, { added: Number(added) || 0, deleted: Number(deleted) || 0 }];
  }));
  const files = status.map((line) => {
    const file = line.slice(3);
    return { path: redactSecrets(file), status: line.slice(0, 2), ...(counts.get(file) ?? { added: 0, deleted: 0 }) };
  });
  let rawDiff;
  let truncated = false;
  try {
    rawDiff = diff();
  } catch (err) {
    if (err.code !== 'ENOBUFS') throw err;
    // Discard the incomplete line before redacting a truncated Git response.
    rawDiff = err.stdout.slice(0, err.stdout.lastIndexOf('\n') + 1);
    truncated = true;
  }
  const bytes = Buffer.from(redactSecrets(rawDiff));
  const diff_text = new TextDecoder().decode(bytes.subarray(0, DIFF_LIMIT), { stream: true });
  return { is_git: true, branch, files, diff_text, truncated: truncated || bytes.length > DIFF_LIMIT };
}

export function startHttpServer({ db, dataDir, getConfig, setConfig, getDashboardHtmlPath,
  dispatch = createDispatcher({ db, getConfig }), cancelJob = (id) => db.cancelAgentJob(id), submitTurn }) {
  const sseClients = new Set();
  const streams = new Map();
  const bootstrapTokens = new Map();
  const browserSessions = new Map();
  const canonicalDataDir = canonicalizeDataDir(dataDir);
  const webDir = path.resolve(process.env.AI_HUB_WEB_DIR || [
    fileURLToPath(new URL('./web', import.meta.url)),
    fileURLToPath(new URL('../dist/web', import.meta.url)),
  ].find((dir) => fs.existsSync(path.join(dir, 'index.html'))) || fileURLToPath(new URL('../dist/web', import.meta.url)));
  const requestedPort = getConfig().httpPort || 19889;
  let port = requestedPort;
  let serviceToken;
  let tokenBytes;
  let stateTimer;
  let logTimer;
  let pendingLogs = [];

  const createBootstrapToken = () => {
    const now = Date.now();
    for (const [token, expiry] of bootstrapTokens) if (expiry <= now) bootstrapTokens.delete(token);
    const token = randomBytes(32).toString('hex');
    const expiresAt = now + BOOTSTRAP_TTL;
    bootstrapTokens.set(token, expiresAt);
    return { token, expiresAt, url: `http://127.0.0.1:${port}/?bootstrap=${token}` };
  };
  const registerStream = (res, sessionId, cleanup) => {
    const unregister = () => {
      res.off('close', unregister);
      streams.delete(res);
      cleanup();
    };
    streams.set(res, { sessionId, unregister });
    res.once('close', unregister);
  };
  const closeStream = (res, { unregister }) => {
    unregister();
    if (!res.destroyed && !res.writableEnded) res.end();
  };
  const revokeSession = (sessionId) => {
    if (!browserSessions.delete(sessionId)) return;
    for (const [res, stream] of streams) {
      if (stream.sessionId === sessionId) closeStream(res, stream);
    }
  };
  const issueSession = (res, oldSessionId) => {
    revokeSession(oldSessionId);
    const sessionId = randomBytes(32).toString('hex');
    const csrfToken = randomBytes(32).toString('hex');
    browserSessions.set(sessionId, { csrfToken, csrfBytes: Buffer.from(csrfToken) });
    return sendJson(res, 200, { ok: true, csrfToken }, { ...NO_STORE, 'Set-Cookie': sessionCookie(sessionId) });
  };

  const streamConversation = (res, id, afterSeq, sessionId) => {
    let history = db.listConversationEvents(id, { afterSeq });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive',
    });
    const push = (event) => {
      if (event.conversation_id !== id || event.seq <= afterSeq) return;
      afterSeq = event.seq;
      res.write(`id: ${event.seq}\n` + eventData('conversation_event', event));
    };
    // SQLite queries and replay run synchronously on the same thread as event producers.
    while (history.length) {
      for (const event of history) push(event);
      if (history.length < 200) break;
      history = db.listConversationEvents(id, { afterSeq });
    }
    db.on('conversation_event', push);
    res.write(': connected\n\n');
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 20_000).unref();
    registerStream(res, sessionId, () => {
      clearInterval(heartbeat);
      db.off('conversation_event', push);
    });
  };

  const buildSnapshot = () => {
    const config = getConfig();
    const clis = probeAllClis(config);
    return {
      ...db.getDashboardState(),
      config,
      clis,
      adapters: getAdapterDescriptors(config, clis),
      personaPresets: PERSONA_PRESETS,
      httpUrl: `http://127.0.0.1:${port}`,
      dataDir: canonicalDataDir,
    };
  };

  const broadcast = (data) => {
    for (const res of sseClients) {
      if (res.destroyed || res.writableEnded) streams.get(res).unregister();
      else res.write(data);
    }
  };

  const onStateChanged = () => {
    if (!sseClients.size) return;
    clearTimeout(stateTimer);
    stateTimer = setTimeout(() => {
      if (sseClients.size) broadcast(eventData('state', buildSnapshot()));
    }, SSE_INTERVAL).unref();
  };
  const onRunLog = (entry) => {
    if (!sseClients.size) return;
    pendingLogs.push(eventData('log', entry));
    logTimer ??= setTimeout(() => {
      logTimer = undefined;
      broadcast(pendingLogs.join(''));
      pendingLogs = [];
    }, SSE_INTERVAL).unref();
  };
  const onRunStarted = (run) => broadcast(eventData('run_started', run));
  const onRunFinished = (run) => broadcast(eventData('run_finished', run));

  const server = http.createServer({ joinDuplicateHeaders: true }, async (req, res) => {
    const { host, origin } = req.headers;
    if (!['127.0.0.1', 'localhost', `127.0.0.1:${port}`, `localhost:${port}`].includes(host)) {
      return sendJson(res, 403, { error: 'Forbidden host', code: 'FORBIDDEN' });
    }
    const requestOrigin = `http://${host.includes(':') ? host : `${host}:${port}`}`;
    if (origin !== undefined && origin !== requestOrigin) {
      return sendJson(res, 403, { error: 'Forbidden origin', code: 'FORBIDDEN' });
    }

    try {
      const rawPath = (req.url || '/').split('?', 1)[0];
      if (!rawPath.startsWith('/') || rawPath.startsWith('//')) return sendJson(res, 404, { error: 'Not found' });
      if (rawPath.startsWith('/assets/')) {
        const asset = req.method === 'GET' && getAsset(webDir, rawPath.slice('/assets/'.length));
        if (!asset) return sendJson(res, 404, { error: 'Not found' });
        res.writeHead(200, { 'Content-Type': asset.type, 'X-Content-Type-Options': 'nosniff' });
        return res.end(asset.body);
      }
      const { pathname, searchParams } = new URL(req.url || '/', requestOrigin);
      const sessionId = browserSessionId(req);
      const session = browserSessions.get(sessionId);
      const authEntry = req.method === 'POST' && ['/api/auth/exchange', '/api/auth/login'].includes(pathname);

      if (req.method === 'GET' && pathname === '/api/auth/session') {
        const state = session ? { authenticated: true, csrfToken: session.csrfToken } : { authenticated: false };
        return sendJson(res, 200, state, NO_STORE);
      }
      if (authEntry) {
        const body = await readJsonBody(req, res);
        if (body === undefined) return;
        if (pathname === '/api/auth/exchange') {
          const expiresAt = bootstrapTokens.get(body?.bootstrap_token);
          bootstrapTokens.delete(body?.bootstrap_token);
          if (expiresAt === undefined || expiresAt <= Date.now()) return sendJson(res, 401, AUTH_REQUIRED, NO_STORE);
        } else if (!tokenMatches(body?.token, tokenBytes)) {
          return sendJson(res, 401, AUTH_REQUIRED, NO_STORE);
        }
        return issueSession(res, sessionId);
      }
      if (pathname.startsWith('/api/') && !authorized(req, tokenBytes, session)) {
        return sendJson(res, 401, AUTH_REQUIRED, NO_STORE);
      }
      if (req.method === 'POST' && pathname === '/api/auth/logout') {
        revokeSession(sessionId);
        return sendJson(res, 200, { ok: true }, { ...NO_STORE, 'Set-Cookie': sessionCookie('', true) });
      }

      if (req.method === 'GET' && (pathname === '/' || /^\/runs\/[^/]+$/.test(pathname))) {
        const index = path.join(webDir, 'index.html');
        const htmlPath = fs.existsSync(index) ? index : getDashboardHtmlPath();
        if (!htmlPath || !fs.existsSync(htmlPath)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Dashboard bundle not built yet.');
        }
        const html = fs.readFileSync(htmlPath);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          ...NO_STORE,
          'Referrer-Policy': 'no-referrer',
        });
        return res.end(html);
      }

      if (req.method === 'GET' && (pathname === '/health' || pathname === '/api/health')) {
        return sendJson(res, 200, { ok: true, service: 'ai-hub', version: APP_VERSION });
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        return sendJson(res, 200, buildSnapshot());
      }

      if (req.method === 'GET' && pathname === '/api/adapters') {
        const config = getConfig();
        return sendJson(res, 200, {
          adapters: getAdapterDescriptors(config, probeAllClis(config)),
          personaPresets: PERSONA_PRESETS,
        });
      }

      if (req.method === 'GET' && pathname.startsWith('/api/runs/')) {
        const runId = decodeURIComponent(pathname.slice('/api/runs/'.length));
        const detail = db.getRunDetail(runId);
        if (!detail) return sendJson(res, 404, { error: 'Run not found' });
        return sendJson(res, 200, detail);
      }

      if (req.method === 'GET' && pathname === '/api/contracts') {
        const contracts = db.listContracts({
          workspace_id: searchParams.get('workspace_id') ?? undefined,
          kind: searchParams.get('kind') || undefined,
          status: searchParams.get('status') || undefined,
        });
        return sendJson(res, 200, { contracts });
      }

      if (req.method === 'GET' && pathname.startsWith('/api/contracts/')) {
        const contract = db.getContract(decodeURIComponent(pathname.slice('/api/contracts/'.length)));
        if (!contract) return sendJson(res, 404, { error: 'Contract not found' });
        return sendJson(res, 200, contract);
      }

      if (req.method === 'GET' && pathname === '/api/usage') {
        const window = searchParams.get('window') ?? '7d';
        if (!USAGE_WINDOWS.includes(window)) return sendJson(res, 400, { error: 'Invalid usage window' });
        return sendJson(res, 200, db.getUsageReport({ window }));
      }

      if (req.method === 'GET' && pathname === '/api/events') {
        const initialState = buildSnapshot();
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(eventData('state', initialState));
        sseClients.add(res);
        const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000).unref();
        registerStream(res, session ? sessionId : undefined, () => {
          clearInterval(heartbeat);
          sseClients.delete(res);
        });
        return;
      }

      const conversationRoute = pathname.match(/^\/api\/v3\/conversations\/([^/]+)(?:\/(turns|events|stream))?$/);
      const jobRoute = pathname.match(/^\/api\/v3\/jobs\/([^/]+)\/cancel$/);
      const diffRoute = pathname.match(/^\/api\/v3\/workspaces\/([^/]+)\/diff$/);
      if (req.method === 'GET') {
        if (diffRoute) {
          const workspace = db.getWorkspace(decodeURIComponent(diffRoute[1]));
          if (!workspace) throw new SessionInputError('Workspace not found', 404);
          return sendJson(res, 200, workspaceDiff(workspace.root_path));
        }
        if (pathname === '/api/v3/workspaces') {
          return sendJson(res, 200, { workspaces: db.listWorkspaces() });
        }
        if (pathname === '/api/v3/conversations') {
          const archived = searchParams.get('include_archived');
          if (archived !== null && !['0', '1', 'true', 'false'].includes(archived)) {
            throw new SessionInputError('Invalid include_archived query parameter');
          }
          return sendJson(res, 200, { conversations: db.listConversations({
            workspace_id: searchParams.get('workspace_id') ?? undefined,
            include_archived: archived === '1' || archived === 'true',
          }) });
        }
        if (conversationRoute && conversationRoute[2] !== 'turns') {
          const id = decodeURIComponent(conversationRoute[1]);
          if (['events', 'stream'].includes(conversationRoute[2])) {
            const stream = conversationRoute[2] === 'stream';
            const cursor = searchParams.get('after_seq') ?? '0';
            const lastEventId = (stream ? req.headers['last-event-id'] : undefined) ?? '0';
            if (![cursor, lastEventId].every((value) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)))) {
              throw new SessionInputError('Invalid after_seq cursor');
            }
            const afterSeq = Math.max(Number(cursor), Number(lastEventId));
            if (stream) return streamConversation(res, id, afterSeq, session ? sessionId : undefined);
            const events = db.listConversationEvents(id, { afterSeq });
            return sendJson(res, 200, { events });
          }
          const detail = db.getConversation(id);
          if (!detail) throw new SessionInputError('Conversation not found', 404);
          return sendJson(res, 200, detail);
        }
      }

      if (req.method === 'PATCH' && conversationRoute && !conversationRoute[2]) {
        const body = await readJsonBody(req, res);
        if (body === undefined) return;
        return sendJson(res, 200, { conversation: db.updateConversation(decodeURIComponent(conversationRoute[1]), body) });
      }

      if (req.method === 'POST' && pathname.startsWith('/api/')) {
        const body = await readJsonBody(req, res);
        if (body === undefined) return;
        if (pathname === '/api/v3/workspaces') {
          return sendJson(res, 200, { workspace: db.upsertWorkspace(body) });
        }
        if (pathname === '/api/v3/conversations') {
          return sendJson(res, 201, { conversation: db.createConversation(body) });
        }
        if (conversationRoute?.[2] === 'turns') {
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new SessionInputError('Input must be an object');
          }
          const result = submitTurn({ ...body, conversation_id: decodeURIComponent(conversationRoute[1]) });
          return sendJson(res, result.duplicate ? 200 : 201, result);
        }
        if (jobRoute) {
          return sendJson(res, 200, { job: await cancelJob(decodeURIComponent(jobRoute[1])) });
        }
        if (pathname === '/api/contracts') {
          return sendJson(res, 200, { contract: db.upsertContract(body) });
        }

        if (pathname === '/api/usage/backfill') {
          const result = db.backfillHistoricalUsage();
          return sendJson(res, 200, { ...result, usage7d: db.getUsageReport({ window: '7d' }) });
        }

        if (pathname === '/api/config') {
          const updated = saveConfig(dataDir, body);
          setConfig(updated);
          if (body?.persona !== undefined) db.syncPersona(updated.persona, { force: true });
          db.syncModelLabels(updated);
          db.emit('state_changed', { reason: 'config_updated' });
          return sendJson(res, 200, buildSnapshot());
        }

        if (pathname === '/api/dispatch') {
          const kind = body?.kind === undefined ? 'dsh_inspect' : body.kind;
          dispatch(kind, body, { source: 'http' }).promise.catch(() => {});
          return sendJson(res, 202, { accepted: true, kind });
        }

        if (pathname.startsWith('/api/runs/') && pathname.endsWith('/kill')) {
          const runId = decodeURIComponent(pathname.slice('/api/runs/'.length, -'/kill'.length));
          return sendJson(res, 200, { ...killRun(db, runId), ...buildSnapshot() });
        }

        if (pathname === '/api/clear') {
          db.clearHistory();
          return sendJson(res, 200, buildSnapshot());
        }
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (res.destroyed || res.headersSent) return;
      if (err instanceof ConflictError) return sendJson(res, err.status, { error: err.message, code: err.code });
      const status = err instanceof DispatchError || err instanceof ContractInputError || err instanceof SessionInputError
        ? err.status : err instanceof ConfigError || err instanceof URIError ? 400 : 500;
      sendJson(res, status, { error: err?.message || String(err) });
    }
  });

  return new Promise((resolve) => {
    const listen = () => server.listen(port, '127.0.0.1');
    const skipped = (err) => {
      process.stderr.write(`[ai-hub] HTTP telemetry server skipped on port ${port}: ${err.message}\n`);
      resolve({ server: null, port: null, error: `HTTP startup failed on port ${port}: ${err.message}`, close: () => {} });
    };
    const onBindError = (err) => {
      if (err.code === 'EADDRINUSE' && port < Math.min(requestedPort + 5, 65535)) {
        port += 1;
        listen();
        return;
      }
      server.off('error', onBindError);
      skipped(err);
    };
    server.on('error', onBindError);
    server.once('listening', () => {
      server.off('error', onBindError);
      serviceToken = randomBytes(32).toString('hex');
      tokenBytes = Buffer.from(serviceToken);
      let cleanupAuth;
      try {
        cleanupAuth = publishAuth(dataDir, port, serviceToken);
      } catch (err) {
        server.close();
        skipped(err);
        return;
      }
      currentSessionToken = serviceToken;
      // Remove this session file before the database exit handler releases the data directory.
      process.prependOnceListener('exit', cleanupAuth);
      db.on('state_changed', onStateChanged);
      db.on('run_log', onRunLog);
      db.on('run_started', onRunStarted);
      db.on('run_finished', onRunFinished);
      process.stderr.write(`[ai-hub] Live telemetry dashboard listening at http://127.0.0.1:${port}\n`);
      resolve({
        server,
        port,
        createBootstrapToken,
        close: () => {
          process.off('exit', cleanupAuth);
          cleanupAuth();
          db.off('state_changed', onStateChanged);
          db.off('run_log', onRunLog);
          db.off('run_started', onRunStarted);
          db.off('run_finished', onRunFinished);
          clearTimeout(stateTimer);
          clearTimeout(logTimer);
          pendingLogs = [];
          for (const [res, stream] of streams) closeStream(res, stream);
          bootstrapTokens.clear();
          browserSessions.clear();
          const closed = new Promise((resolveClose) => server.close(resolveClose));
          server.closeAllConnections();
          return closed;
        },
      });
    });
    listen();
  });
}
