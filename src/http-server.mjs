import http from 'node:http';
import fs from 'node:fs';
import { probeAllClis, saveConfig } from './config.mjs';
import { createDispatcher, DispatchError } from './dispatch.mjs';
import { killRun } from './runners.mjs';

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
      if (raw.length > 1024 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(payload);
}

export function startHttpServer({ db, dataDir, getConfig, setConfig, getDashboardHtmlPath, dispatch = createDispatcher({ db, getConfig }) }) {
  const sseClients = new Set();
  const requestedPort = getConfig().httpPort || 19889;
  let port = requestedPort;

  const buildSnapshot = () => {
    const config = getConfig();
    return {
      ...db.getDashboardState(),
      config,
      clis: probeAllClis(config),
      httpUrl: `http://127.0.0.1:${port}`,
    };
  };

  const broadcast = (eventName, payload) => {
    const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(data);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const onStateChanged = () => {
    if (sseClients.size > 0) broadcast('state', buildSnapshot());
  };
  const onRunLog = (entry) => broadcast('log', entry);
  const onRunFinished = (run) => broadcast('run_finished', run);

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      if (req.method === 'GET' && (pathname === '/' || pathname === '/dashboard')) {
        const htmlPath = getDashboardHtmlPath();
        if (htmlPath && fs.existsSync(htmlPath)) {
          const html = fs.readFileSync(htmlPath, 'utf8');
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Dashboard bundle not built yet.');
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, service: 'ai-hub', time: Date.now() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, buildSnapshot());
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/runs/')) {
        const runId = decodeURIComponent(pathname.slice('/api/runs/'.length));
        const detail = db.getRunDetail(runId);
        if (!detail) return sendJson(res, 404, { error: 'Run not found' });
        sendJson(res, 200, detail);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });
        res.write(`event: state\ndata: ${JSON.stringify(buildSnapshot())}\n\n`);
        sseClients.add(res);
        const hb = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(hb);
            sseClients.delete(res);
          }
        }, 15000);
        hb.unref();
        req.on('close', () => {
          clearInterval(hb);
          sseClients.delete(res);
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/config') {
        const body = await readJsonBody(req);
        const updated = saveConfig(dataDir, body);
        setConfig(updated);
        db.syncModelLabels(updated);
        db.emit('state_changed', { reason: 'config_updated' });
        sendJson(res, 200, buildSnapshot());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/dispatch') {
        const body = await readJsonBody(req);
        const kind = body?.kind === undefined ? 'dsh_inspect' : body.kind;
        dispatch(kind, body).promise.catch(() => {});
        sendJson(res, 202, { accepted: true, kind });
        return;
      }

      if (req.method === 'POST' && pathname.startsWith('/api/runs/') && pathname.endsWith('/kill')) {
        const runId = decodeURIComponent(pathname.slice('/api/runs/'.length, -'/kill'.length));
        const resKill = killRun(db, runId);
        sendJson(res, 200, { ...resKill, ...buildSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/clear') {
        db.clearHistory();
        sendJson(res, 200, buildSnapshot());
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, err instanceof DispatchError ? err.status : 500, { error: err?.message || String(err) });
    }
  });

  return new Promise((resolve) => {
    const listen = () => server.listen(port, '127.0.0.1');
    const onBindError = (err) => {
      if (err.code === 'EADDRINUSE' && port < Math.min(requestedPort + 5, 65535)) {
        port += 1;
        listen();
        return;
      }
      server.off('error', onBindError);
      process.stderr.write(`[ai-hub] HTTP telemetry server skipped on port ${port}: ${err.message}\n`);
      resolve({ server: null, port: null, close: () => {} });
    };
    server.on('error', onBindError);
    server.once('listening', () => {
      server.off('error', onBindError);
      db.on('state_changed', onStateChanged);
      db.on('run_log', onRunLog);
      db.on('run_finished', onRunFinished);
      process.stderr.write(`[ai-hub] Live telemetry dashboard listening at http://127.0.0.1:${port}\n`);
      resolve({
        server,
        port,
        close: () => {
          db.off('state_changed', onStateChanged);
          db.off('run_log', onRunLog);
          db.off('run_finished', onRunFinished);
          for (const res of sseClients) res.end();
          sseClients.clear();
          server.close();
        },
      });
    });
    listen();
  });
}
