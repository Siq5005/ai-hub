import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const mtimeGrace = 10_000;

function directories(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

function stat(file) {
  try {
    return fs.statSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function decompressZstdAllFrames(bytes) {
  const parts = [];
  let offset = 0;
  while (offset < bytes.length) {
    try {
      const { buffer, engine } = zstdDecompressSync(bytes.subarray(offset), { info: true });
      if (buffer?.length) parts.push(buffer);
      const consumed = engine?.bytesWritten || 0;
      if (consumed <= 0) break;
      offset += consumed;
    } catch {
      // A session interrupted mid-write may leave one truncated trailing frame; keep prior frames.
      break;
    }
  }
  return Buffer.concat(parts);
}

function* readEvents(file, earliestMtime) {
  const info = stat(file);
  if (!info?.isFile() || info.mtimeMs < earliestMtime) return;
  let contents;
  try {
    const bytes = fs.readFileSync(file);
    contents = (file.endsWith('.zstd') ? decompressZstdAllFrames(bytes) : bytes).toString('utf8');
  } catch {
    return;
  }
  for (const line of contents.split('\n')) {
    if (!line.trim()) continue;
    try {
      yield JSON.parse(line);
    } catch {
      // An interrupted write can leave one incomplete line.
    }
  }
}

function isTokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function inWindow(time, start, end) {
  return time >= start && time <= end;
}

export function collectDshSessionUsage({
  workdir,
  startedAt,
  finishedAt,
  sessionsDir = process.env.AI_HUB_DSH_SESSIONS_DIR || path.join(os.homedir(), '.dsh', 'sessions'),
}) {
  const earliestMtime = startedAt - mtimeGrace;
  const resolvedWorkdir = workdir ? path.resolve(workdir) : '';
  const encoded = `--${resolvedWorkdir.replace(/^\/+|\/+$/g, '').replaceAll('/', '-')}--`;
  const workdirSessions = path.join(sessionsDir, encoded);
  const buckets = resolvedWorkdir && stat(workdirSessions)?.isDirectory()
    ? [workdirSessions]
    : directories(sessionsDir).filter((dir) => stat(dir)?.mtimeMs >= earliestMtime);
  let tokensIn = 0;
  let tokensOut = 0;
  let steps = 0;

  for (const bucket of buckets) {
    for (const session of directories(bucket)) {
      if (!path.basename(session).startsWith('session-')) continue;
      const compressed = path.join(session, 'session.v4.jsonl.zstd');
      const file = stat(compressed)?.isFile() ? compressed : path.join(session, 'session.v4.jsonl');
      for (const event of readEvents(file, earliestMtime)) {
        if (event?.type !== 'assistant/message') continue;
        const usage = event.data?.usage;
        if (!usage || typeof usage !== 'object' || Array.isArray(usage)) continue;
        const time = typeof event.time === 'string' ? Date.parse(event.time) : event.time;
        if (typeof time !== 'number') continue;
        if (!inWindow(time, startedAt - 3000, finishedAt + 5000)) continue;
        const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens } = usage;
        if (![inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens].some(isTokenCount)) continue;
        tokensIn += (isTokenCount(inputTokens) ? inputTokens : 0)
          + (isTokenCount(cacheReadTokens) ? cacheReadTokens : 0)
          + (isTokenCount(cacheWriteTokens) ? cacheWriteTokens : 0);
        tokensOut += isTokenCount(outputTokens) ? outputTokens : 0;
        steps += 1;
      }
    }
  }

  return steps ? { tokensIn, tokensOut, steps, source: 'dsh_session' } : null;
}

export function collectAntigravityUsage({
  startedAt,
  finishedAt,
  brainDir = process.env.AI_HUB_ANTIGRAVITY_BRAIN_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'brain'),
}) {
  let tokensIn = 0;
  let tokensOut = 0;
  let turns = 0;

  for (const dir of directories(brainDir)) {
    const file = path.join(dir, '.system_generated', 'logs', 'transcript.jsonl');
    for (const event of readEvents(file, startedAt - mtimeGrace)) {
      if (typeof event?.created_at !== 'string') continue;
      const time = Date.parse(event.created_at);
      if (!inWindow(time, startedAt - 2000, finishedAt + 5000)) continue;
      if (!isTokenCount(event.input_tokens) || !isTokenCount(event.output_tokens)) continue;
      tokensIn += event.input_tokens + (isTokenCount(event.cache_read_tokens) ? event.cache_read_tokens : 0);
      tokensOut += event.output_tokens;
      turns += 1;
    }
  }

  return turns ? { tokensIn, tokensOut, turns, source: 'antigravity_transcript' } : null;
}
