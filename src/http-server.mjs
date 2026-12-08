import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { getAdapterDescriptors, PERSONA_PRESETS } from './adapters.mjs';
import { ConfigError, probeAllClis, saveConfig } from './config.mjs';
import { createDispatcher, DispatchError } from './dispatch.mjs';
import { ConflictError, ContractInputError, SessionInputError, USAGE_WINDOWS } from './db.mjs';
import { killRun } from './runners.mjs';
import { APP_VERSION } from './version.mjs';

const BODY_LIMIT = 1024 * 1024;
const SSE_INTERVAL = 120;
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

function authorized(req, token) {
  const matches = (value) => {
    if (typeof value !== 'string' || value.length !== token.length) return false;
    const candidate = Buffer.from(value);
    return candidate.length === token.length && timingSafeEqual(candidate, token);
  };
  const { authorization, cookie } = req.headers;
  const bearer = authorization?.match(/^Bearer (\S+)$/i)?.[1];
  if (matches(bearer) || matches(req.headers['x-ai-hub-token'])) return true;
  return req.method === 'GET' && (cookie?.split(';').some((entry) => {
    const prefix = 'ai_hub_session=';
    const pair = entry.trim();
    return pair.startsWith(prefix) && matches(pair.slice(prefix.length));
  }) ?? false);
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

export function startHttpServer({ db, dataDir, getConfig, setConfig, getDashboardHtmlPath,
  dispatch = createDispatcher({ db, getConfig }), cancelJob = (id) => db.cancelAgentJob(id) }) {
  const sseClients = new Set();
  const requestedPort = getConfig().httpPort || 19889;
  let port = requestedPort;
  let sessionToken;
  let tokenBytes;
  let stateTimer;
  let logTimer;
  let pendingLogs = [];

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
    };
  };

  const broadcast = (data) => {
    for (const res of sseClients) {
      if (res.destroyed || res.writableEnded) sseClients.delete(res);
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
    if (origin !== undefined && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) {
      return sendJson(res, 403, { error: 'Forbidden origin', code: 'FORBIDDEN' });
    }

    try {
      const { pathname, searchParams } = new URL(req.url || '/', 'http://127.0.0.1');
      if (pathname.startsWith('/api/') && !authorized(req, tokenBytes)) {
        return sendJson(res, 401, { error: 'Authentication required', code: 'AUTH_REQUIRED' });
      }

      if (req.method === 'GET' && pathname === '/') {
        const htmlPath = getDashboardHtmlPath();
        if (!htmlPath || !fs.existsSync(htmlPath)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Dashboard bundle not built yet.');
        }
        const html = fs.readFileSync(htmlPath, 'utf8').replace(/<\/head>/i,
          `<meta name="ai-hub-token" content="${sessionToken}"></head>`);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Set-Cookie': `ai_hub_session=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`,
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
        res.once('close', () => {
          clearInterval(heartbeat);
          sseClients.delete(res);
        });
        return;
      }

      const conversationRoute = pathname.match(/^\/api\/v3\/conversations\/([^/]+)(?:\/(turns|events))?$/);
      const jobRoute = pathname.match(/^\/api\/v3\/jobs\/([^/]+)\/cancel$/);
      if (req.method === 'GET') {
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
          if (conversationRoute[2] === 'events') {
            const cursor = searchParams.get('after_seq') ?? '0';
            if (!/^\d+$/.test(cursor)) throw new SessionInputError('Invalid after_seq query parameter');
            const events = db.listConversationEvents(id, { afterSeq: Number(cursor) });
            return sendJson(res, 200, { events });
          }
          const detail = db.getConversation(id);
          if (!detail) throw new SessionInputError('Conversation not found', 404);
          return sendJson(res, 200, detail);
        }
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
          const result = db.submitTurn({ ...body, conversation_id: decodeURIComponent(conversationRoute[1]) });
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
      sessionToken = randomBytes(32).toString('hex');
      tokenBytes = Buffer.from(sessionToken);
      let cleanupAuth;
      try {
        cleanupAuth = publishAuth(dataDir, port, sessionToken);
      } catch (err) {
        server.close();
        skipped(err);
        return;
      }
      currentSessionToken = sessionToken;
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
          for (const res of sseClients) res.end();
          sseClients.clear();
          const closed = new Promise((resolveClose) => server.close(resolveClose));
          server.closeAllConnections();
          return closed;
        },
      });
    });
    listen();
  });
}
