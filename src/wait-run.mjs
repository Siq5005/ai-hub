#!/usr/bin/env node
import http from 'node:http';
import { readHubAuth, resolveDataDir } from './config.mjs';
import { connectCore } from './ipc.mjs';

const TERMINAL_STATES = new Set(['succeeded', 'failed', 'timeout', 'cancelled']);

function parseArgs(argv) {
  let port;
  let token;
  let timeoutSec = 1800;
  const runIds = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      port = Number(argv[++i]) || port;
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length)) || port;
    } else if (arg === '--token' && argv[i + 1]) {
      token = argv[++i];
    } else if (arg.startsWith('--token=')) {
      token = arg.slice('--token='.length);
    } else if (arg === '--timeout' && argv[i + 1]) {
      timeoutSec = Number(argv[++i]) || timeoutSec;
    } else if (arg.startsWith('--timeout=')) {
      timeoutSec = Number(arg.slice('--timeout='.length)) || timeoutSec;
    } else if (!arg.startsWith('-')) {
      runIds.push(arg);
    }
  }
  return { port, token, timeoutSec, runIds: [...new Set(runIds)] };
}

function fetchJson(port, urlPath, authorization) {
  return new Promise((resolve, reject) => {
    const req = http.get({
      host: '127.0.0.1', port, path: urlPath, timeout: 5000, headers: { Authorization: authorization },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.once('error', reject);
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          return reject(new Error(`HTTP ${res.statusCode}: ${body.slice(0, 200)}`));
        }
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('HTTP request timeout'));
    });
    req.on('error', reject);
  });
}

function formatRunOutput(run) {
  const dur = ((Number(run.duration_ms) || 0) / 1000).toFixed(1);
  const headerParts = [
    `[${run.agent_id.toUpperCase()} / ${run.action} ${String(run.status || '').toUpperCase()}]`,
    `run_id=${run.id}`,
    `标题=${run.title}`,
    `耗时=${dur}s`,
  ];
  if (run.thread_id) headerParts.push(`thread_id=${run.thread_id}`);
  if (run.tokens_in || run.tokens_out) headerParts.push(`Tokens=${run.tokens_in}/${run.tokens_out}`);
  if (run.action === 'dsh_inspect') {
    headerParts.push(`检出=${run.findings_count}`, `只读校验=${run.readonly_ok === null ? '未校验' : run.readonly_ok ? '通过' : '异常'}`);
  } else if (run.action === 'codex_review') {
    headerParts.push(`阻断问题=${run.findings_count}`);
  }

  const sections = [headerParts.join(' | ')];
  if (run.diff_stat) sections.push(`Git Diff:\n${run.diff_stat}`);
  const body = run.output_text || run.error_text || run.summary || '（无输出内容）';
  sections.push(body);
  return sections.join('\n\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { timeoutSec, runIds } = args;
  if (runIds.length === 0) {
    console.error('Usage: wait-run.mjs [--port 19889] [--token <token>] [--timeout 1800] <run_id> [run_id2 ...]');
    process.exit(2);
  }
  const dataDir = resolveDataDir();
  const auth = readHubAuth(dataDir);
  const explicitToken = args.token || process.env.AI_HUB_TOKEN;
  const port = [args.port, auth?.port, Number(process.env.AI_HUB_HTTP_PORT)]
    .find((value) => Number.isInteger(value) && value >= 1024 && value <= 65535);
  const authorization = () => `Bearer ${explicitToken || readHubAuth(dataDir)?.token || auth.token}`;

  const finished = new Map();
  let sseReq = null;
  let reconnectTimer = null;
  let fallbackTimer = null;
  let deadlineTimer = null;
  let ipcClient;
  let ipcAttempt;
  let closed = false;

  const stopHttp = () => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (fallbackTimer) clearInterval(fallbackTimer);
    sseReq?.destroy();
  };

  const cleanup = () => {
    closed = true;
    stopHttp();
    clearTimeout(deadlineTimer);
    ipcClient?.close();
  };

  const finishAndExit = () => {
    cleanup();
    const blocks = [];
    let allOk = true;
    for (const id of runIds) {
      const run = finished.get(id);
      if (!run) {
        allOk = false;
        blocks.push(`[UNKNOWN] run_id=${id} 未找到记录`);
      } else {
        if (run.status !== 'succeeded') allOk = false;
        blocks.push(formatRunOutput(run));
      }
    }
    process.exitCode = allOk ? 0 : 1;
    process.stdout.write(`${blocks.join('\n\n' + '='.repeat(60) + '\n\n')}\n`);
  };

  const waitViaIpc = async () => {
    const client = await connectCore({ dataDir });
    if (closed) {
      client.close();
      return;
    }
    ipcClient = client;
    stopHttp();
    await Promise.all(runIds.filter((id) => !finished.has(id)).map(async (id) => {
      const run = await client.request('core.waitRun', { run_id: id });
      if (run && TERMINAL_STATES.has(run.status)) finished.set(id, run);
    }));
    if (!closed && finished.size === runIds.length) finishAndExit();
  };

  const tryIpc = () => {
    if (closed || ipcAttempt) return;
    ipcAttempt = waitViaIpc().catch((err) => {
      if (closed) return;
      if (ipcClient) {
        cleanup();
        console.error(`[ai-hub wait-run] Error: ${err.message}`);
        process.exitCode = 1;
      }
    }).finally(() => { ipcAttempt = undefined; });
  };

  const checkPending = async () => {
    if (closed || ipcClient) return;
    for (const id of runIds) {
      if (finished.has(id)) continue;
      try {
        const detail = await fetchJson(port, `/api/runs/${encodeURIComponent(id)}`, authorization());
        if (detail?.run && TERMINAL_STATES.has(detail.run.status)) {
          finished.set(id, detail.run);
        }
      } catch {
        // transient error while hub restarts; retry on next event/tick
      }
    }
    if (!closed && finished.size === runIds.length) {
      finishAndExit();
    }
  };

  const connectSse = () => {
    if (closed || ipcClient) return;
    sseReq = http.get(
      {
        host: '127.0.0.1',
        port,
        path: '/api/events',
        headers: { Accept: 'text/event-stream', Authorization: authorization() },
      },
      (res) => {
        if (res.statusCode >= 400) {
          res.resume();
          tryIpc();
        }
        res.setEncoding('utf8');
        let buf = '';
        let eventName = '';

        res.on('data', (chunk) => {
          buf += chunk;
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const rawLine of lines) {
            const line = rawLine.replace(/\r$/, '');
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              const payloadStr = line.slice(5).trim();
              if (eventName === 'run_finished' && payloadStr) {
                try {
                  const run = JSON.parse(payloadStr);
                  if (run?.id && runIds.includes(run.id) && TERMINAL_STATES.has(run.status)) {
                    finished.set(run.id, run);
                    if (finished.size === runIds.length) {
                      finishAndExit();
                      return;
                    }
                  }
                } catch {
                  // ignore malformed event
                }
              } else if (eventName === 'state') {
                checkPending().catch(() => {});
              }
            } else if (line === '') {
              eventName = '';
            }
          }
        });

        res.on('error', () => {});
        res.on('close', () => {
          if (!closed && !ipcClient) {
            reconnectTimer = setTimeout(connectSse, 1500);
          }
        });
      }
    );

    sseReq.on('error', () => {
      if (!closed && !ipcClient) {
        tryIpc();
        reconnectTimer = setTimeout(connectSse, 2000);
      }
    });
  };

  deadlineTimer = setTimeout(() => {
    cleanup();
    const pendingIds = runIds.filter((id) => !finished.has(id));
    console.error(`[ai-hub wait-run] 等待超时 (${timeoutSec}s)，仍在运行中的任务: ${pendingIds.join(', ')}`);
    process.exit(124);
  }, timeoutSec * 1000);

  if (!port || (!explicitToken && !auth)) {
    try {
      await waitViaIpc();
    } catch (err) {
      if (!closed) {
        cleanup();
        throw err;
      }
    }
    return;
  }

  await checkPending();
  if (closed) return;

  connectSse();
  // Low-frequency safety net in case an SSE event was missed during reconnect
  fallbackTimer = setInterval(() => {
    checkPending().catch(() => {});
  }, 15000);
}

main().catch((err) => {
  console.error(`[ai-hub wait-run] Error: ${err.message}`);
  process.exit(1);
});
