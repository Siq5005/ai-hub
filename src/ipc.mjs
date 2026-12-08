import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const PROTOCOL_VERSION = 1;
export const SOCKET_UNAVAILABLE_EXIT = 77;
const FRAME_LIMIT = 16 * 1024 * 1024;
const coreScript = fileURLToPath(new URL('./core-daemon.mjs', import.meta.url));
const missingSocket = new Set(['ENOENT', 'ECONNREFUSED']);
const uid = process.getuid?.();

export function canonicalizeDataDir(dataDir) {
  const absolute = path.resolve(dataDir);
  try {
    return fs.realpathSync(absolute);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return absolute;
  }
}

function socketLocation(dataDir) {
  const canonicalDataDir = canonicalizeDataDir(dataDir);
  const direct = path.join(canonicalDataDir, 'hub.sock');
  if (Buffer.byteLength(direct) <= 92) return { socketPath: direct, sharedFallback: false };
  const hash = createHash('sha256').update(canonicalDataDir).digest('hex').slice(0, 16);
  const socketPath = path.join(os.tmpdir(), `ai-hub-${uid ?? 'user'}`, `${hash}.sock`);
  if (Buffer.byteLength(socketPath) >= 104) {
    throw new Error('AI Hub socket path exceeds the Unix limit. Set TMPDIR to a shorter path.');
  }
  return { socketPath, sharedFallback: true };
}

export function resolveSocketPath(dataDir) {
  return socketLocation(dataDir).socketPath;
}

function checkDirectory(directory, sharedFallback) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid)
      || (stat.mode & (sharedFallback ? 0o077 : 0o022))) {
    throw new Error(`Unsafe AI Hub socket directory permissions: ${directory}`);
  }
}

function checkSocket(socketPath, stat) {
  if (!stat.isSocket() || (uid !== undefined && stat.uid !== uid) || (stat.mode & 0o777) !== 0o600) {
    throw new Error(`Unsafe AI Hub socket file: ${socketPath}`);
  }
}

function readFrames(socket, handleFrame) {
  let pending;
  let length = 0;
  socket.on('data', (chunk) => {
    let start = 0;
    while (start < chunk.length && !socket.destroyed) {
      const newline = chunk.indexOf(10, start);
      const framePart = chunk.subarray(start, newline < 0 ? chunk.length : newline);
      const nextLength = length + framePart.length;
      if (nextLength > FRAME_LIMIT) {
        socket.destroy(new Error('AI Hub IPC frame limit exceeded'));
        return;
      }
      if (newline >= 0 && !length) {
        handleFrame(framePart.toString('utf8'));
        start = newline + 1;
        continue;
      }
      if (!pending || nextLength > pending.length) {
        const buffer = Buffer.allocUnsafe(Math.max(nextLength, Math.min(FRAME_LIMIT, 2 * (pending?.length ?? 2048))));
        pending?.copy(buffer, 0, 0, length);
        pending = buffer;
      }
      framePart.copy(pending, length);
      length = nextLength;
      if (newline < 0) return;
      const frame = pending.toString('utf8', 0, length);
      pending = undefined;
      length = 0;
      start = newline + 1;
      handleFrame(frame);
    }
  });
}

function writeFrame(socket, value) {
  if (socket.destroyed || socket.writableEnded) return;
  const payload = JSON.stringify(value);
  const length = Buffer.byteLength(payload);
  if (length > FRAME_LIMIT) throw new Error('AI Hub IPC frame limit exceeded');
  if (socket.writableLength + length > FRAME_LIMIT * 2) {
    socket.destroy(new Error('AI Hub IPC client is reading too slowly'));
    return;
  }
  socket.write(payload + '\n');
}

function connectSocket(socketPath, signal) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    const abort = () => socket.destroy(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    socket.on('error', reject);
    socket.once('close', () => signal.removeEventListener('abort', abort));
    socket.once('connect', () => {
      signal.removeEventListener('abort', abort);
      resolve(socket);
    });
    if (signal.aborted) abort();
  });
}

function rpcClient(socket) {
  const events = new EventEmitter();
  const pending = new Map();
  let nextId = 0;
  let disconnectError = new Error('AI Hub IPC connection closed');
  socket.on('error', (err) => { disconnectError = err; });
  socket.once('close', () => {
    for (const { reject } of pending.values()) reject(disconnectError);
    pending.clear();
    events.emit('disconnect');
  });
  readFrames(socket, (frame) => {
    try {
      const msg = JSON.parse(frame);
      if (msg.jsonrpc !== '2.0') throw new Error('Invalid AI Hub IPC response');
      if (msg.method) {
        events.emit(msg.method, msg.params);
        return;
      }
      const request = pending.get(msg.id);
      if (!request) return;
      if (msg.error) request.reject(Object.assign(new Error(msg.error.message), msg.error.data, { rpcCode: msg.error.code }));
      else request.resolve(msg.result);
    } catch (err) {
      socket.destroy(err);
    }
  });
  return Object.assign(events, {
    close: () => socket.destroy(),
    request(method, params = {}) {
      if (socket.destroyed || socket.writableEnded) return Promise.reject(disconnectError);
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        writeFrame(socket, { jsonrpc: '2.0', id, method, params });
      }).finally(() => pending.delete(id));
    },
  });
}

export async function connectCore({ dataDir, requireHttp = false, timeoutMs = 1000 }) {
  const canonicalDataDir = canonicalizeDataDir(dataDir);
  const { socketPath, sharedFallback } = socketLocation(canonicalDataDir);
  checkDirectory(path.dirname(socketPath), sharedFallback);
  checkSocket(socketPath, fs.lstatSync(socketPath));
  const signal = AbortSignal.timeout(Math.max(1, Math.ceil(timeoutMs)));
  const client = rpcClient(await connectSocket(socketPath, signal));
  const abort = () => client.close();
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (signal.aborted) throw signal.reason;
    const hello = await client.request('core.hello');
    if (hello?.protocolVersion !== PROTOCOL_VERSION || hello.canonicalDataDir !== canonicalDataDir) {
      throw new Error('AI Hub core protocol or data directory mismatch');
    }
    if (requireHttp && !hello.httpPort) {
      throw new Error(hello.httpError || 'AI Hub core is running without HTTP');
    }
    return Object.assign(client, { hello });
  } catch (err) {
    client.close();
    throw err;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export async function ensureCoreConnected({ dataDir, coreScriptPath = coreScript, requireHttp = false, timeoutMs = 6000,
  httpPort } = {}) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const canonicalDataDir = canonicalizeDataDir(dataDir);
  const expires = performance.now() + timeoutMs;
  const connect = () => connectCore({ dataDir: canonicalDataDir, requireHttp,
    timeoutMs: Math.max(1, expires - performance.now()) });
  try {
    return await connect();
  } catch (err) {
    if (!missingSocket.has(err.code)) throw err;
  }

  const args = [coreScriptPath, `--data_dir=${canonicalDataDir}`];
  if (httpPort !== undefined) args.push(`--port=${httpPort}`);
  const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', env: process.env });
  let spawnError;
  child.once('error', (err) => { spawnError = err; });
  child.unref();

  while (performance.now() < expires) {
    if (spawnError) throw spawnError;
    try {
      return await connect();
    } catch (err) {
      if (!missingSocket.has(err.code)) throw err;
    }
    if (child.exitCode === SOCKET_UNAVAILABLE_EXIT) {
      throw Object.assign(new Error('The environment denied Unix socket creation for the AI Hub core'), { code: 'EPERM' });
    }
    if (child.exitCode > 0 || child.signalCode) {
      throw new Error(`AI Hub core failed to start (exit ${child.exitCode ?? child.signalCode})`);
    }
    await delay(40);
  }
  throw new Error(`Timed out connecting to the AI Hub core for ${canonicalDataDir}`);
}

export async function startIpcServer(dataDir, handleRequest) {
  const { socketPath, sharedFallback } = socketLocation(dataDir);
  const directory = path.dirname(socketPath);
  if (sharedFallback) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  checkDirectory(directory, sharedFallback);
  const existing = fs.lstatSync(socketPath, { throwIfNoEntry: false });
  if (existing) {
    checkSocket(socketPath, existing);
    try {
      const probe = await connectSocket(socketPath, AbortSignal.timeout(1000));
      probe.destroy();
      throw new Error(`AI Hub socket already has a live listener: ${socketPath}`);
    } catch (err) {
      if (!missingSocket.has(err.code)) throw err;
    }
    const stale = fs.lstatSync(socketPath, { throwIfNoEntry: false });
    if (stale && (stale.ino !== existing.ino || stale.dev !== existing.dev)) {
      throw new Error(`AI Hub socket changed during startup: ${socketPath}`);
    }
    if (stale) fs.unlinkSync(socketPath);
  }

  const clients = new Set();
  const server = net.createServer((socket) => {
    const controller = new AbortController();
    clients.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => {
      clients.delete(socket);
      controller.abort();
    });
    readFrames(socket, async (frame) => {
      let id = null;
      try {
        const msg = JSON.parse(frame);
        if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string'
          || !['string', 'number'].includes(typeof msg.id)
          || (msg.params !== undefined && (!msg.params || typeof msg.params !== 'object' || Array.isArray(msg.params)))) {
          throw Object.assign(new Error('Invalid IPC request'), { rpcCode: -32600 });
        }
        id = msg.id;
        const result = await handleRequest(msg.method, msg.params ?? {}, controller.signal);
        writeFrame(socket, { jsonrpc: '2.0', id, result: result ?? null });
      } catch (err) {
        try {
          writeFrame(socket, { jsonrpc: '2.0', id, error: {
            code: err.rpcCode ?? (id === null && err instanceof SyntaxError ? -32700 : -32603),
            message: err.message,
            data: { name: err.constructor.name, code: err.code, status: err.status },
          } });
        } catch (writeError) {
          socket.destroy(writeError);
        }
      }
    });
  });

  // libuv removes its bind pathname at close. Publish only the renamed socket,
  // so closing this server cannot unlink a replacement at the public pathname.
  const bindPath = path.join(directory, `.hub-${randomBytes(5).toString('hex')}`);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('listening', resolve);
    const mask = process.umask(0o177);
    try {
      server.listen(bindPath);
    } finally {
      process.umask(mask);
    }
  });
  let identity;
  try {
    fs.chmodSync(bindPath, 0o600);
    identity = fs.lstatSync(bindPath);
    fs.renameSync(bindPath, socketPath);
  } catch (err) {
    server.close();
    throw err;
  }
  return {
    notify(method, params) {
      for (const socket of clients) {
        try {
          writeFrame(socket, { jsonrpc: '2.0', method, params });
        } catch (err) {
          socket.destroy(err);
        }
      }
    },
    async close() {
      const closed = new Promise((resolve) => server.close(resolve));
      for (const socket of clients) {
        socket.end();
        setTimeout(() => socket.destroy(), 250).unref();
      }
      const current = fs.lstatSync(socketPath, { throwIfNoEntry: false });
      if (current?.ino === identity.ino && current.dev === identity.dev) fs.unlinkSync(socketPath);
      await closed;
    },
  };
}
