import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { ADAPTER_MODES, getAdapterDescriptor, getCustomAdapterArgs } from './adapters.mjs';
import { getEnhancedPath, probeBinary } from './config.mjs';
import { buildSafeChildEnv, isValidSessionId, redactSecrets, validateExtraArgs } from './security.mjs';
import { collectDshSessionUsage } from './usage-collectors.mjs';

export { validateExtraArgs } from './security.mjs';

export function resolveWorkdir(workdir = process.cwd()) {
  try {
    if (typeof workdir === 'string' && fs.existsSync(workdir) && fs.statSync(workdir).isDirectory()) {
      return fs.realpathSync(workdir);
    }
  } catch {
    throw new Error(`工作目录无法访问：${workdir}`);
  }
  throw new Error(`工作目录不存在或不是目录：${typeof workdir === 'string' ? workdir : '(非字符串)'}`);
}

function getGitStatus(workdir) {
  if (!workdir || !fs.existsSync(workdir)) return null;
  try {
    return execFileSync('git', ['status', '--porcelain'], {
      cwd: workdir,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: buildSafeChildEnv('probe', getEnhancedPath()),
    }).trim();
  } catch {
    return null;
  }
}

function getGitDiffStat(workdir) {
  if (!workdir || !fs.existsSync(workdir)) return '';
  try {
    return execFileSync('git', ['diff', '--stat'], {
      cwd: workdir,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: buildSafeChildEnv('probe', getEnhancedPath()),
    }).trim();
  } catch {
    return '';
  }
}

function countFindings(text) {
  if (!text) return 0;
  const tagMatches = text.match(/\[(BLOCKING|HIGH|MEDIUM|LOW|ERROR|WARN|CRITICAL)\]/gi);
  if (tagMatches && tagMatches.length > 0) return tagMatches.length;
  const bulletMatches = text.match(/^[-*]\s+.+/gm);
  return bulletMatches ? Math.min(bulletMatches.length, 50) : 0;
}

function countBlockingFindings(text) {
  if (!text) return 0;
  const matches = text.match(/\[BLOCKING\]/gi);
  return matches ? matches.length : 0;
}

export function isCodexThreadId(value) {
  return isValidSessionId(value);
}

function recordCodexUsage(db, runId, totals, usage) {
  const { input_tokens: input, output_tokens: output } = usage ?? {};
  const hasInput = Number.isSafeInteger(input) && input >= 0;
  const hasOutput = Number.isSafeInteger(output) && output >= 0;
  if (!hasInput && !hasOutput) return;
  if (hasInput) totals.input = (totals.input ?? 0) + input;
  if (hasOutput) totals.output = (totals.output ?? 0) + output;
  db.updateRunTokens(runId, totals.input, totals.output);
}

function makeSummary(text, fallback = '') {
  const clean = redactSecrets(text).trim();
  if (!clean) return fallback;
  const firstLines = clean
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(' | ');
  return firstLines.slice(0, 260);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killProcessTree(child, signal) {
  if (!child || !child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already exited
    }
  }
}

const activeProcesses = new Map();

export function killRun(db, runId) {
  const entry = activeProcesses.get(runId);
  if (entry) {
    entry.cancel();
    return { killed: true, liveProcess: true };
  }
  // Fallback: if DB still shows running without active handle, mark cancelled
  const detail = db.getRunDetail(runId);
  if (detail?.run && detail.run.status === 'running') {
    db.appendLog(runId, 'system', '🛑 已手动终止该任务（未找到活跃句柄，强制标记为已取消）');
    db.finishRun(runId, {
      status: 'cancelled',
      exitCode: -15,
      summary: '已由用户手动终止',
    });
    return { killed: true, liveProcess: false };
  }
  return { killed: false, liveProcess: false };
}

function adapterArgv(descriptor, mode, prompt, resumeSessionId, extraArgs) {
  if (descriptor.id === 'claude') {
    return ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode',
      mode === 'exec' ? 'acceptEdits' : 'plan', ...(resumeSessionId ? ['--resume', resumeSessionId] : []),
      ...extraArgs, ...(prompt.startsWith('-') ? ['--'] : []), prompt];
  }
  if (descriptor.id === 'gemini') {
    const promptArg = prompt.startsWith('-') ? [`--prompt=${prompt}`] : ['-p', prompt];
    return [...promptArg, '--output-format', 'stream-json', ...(mode === 'exec' ? ['--yolo'] : []), ...extraArgs];
  }
  const args = getCustomAdapterArgs(descriptor, mode);
  return args.includes('{{prompt}}') ? args.map((arg) => arg === '{{prompt}}' ? prompt : arg) : [...args, prompt];
}

function sumTokens(...values) {
  const counts = values.filter((value) => Number.isSafeInteger(value) && value >= 0);
  const sum = counts.reduce((total, count) => total + count, 0);
  return counts.length && Number.isSafeInteger(sum) ? sum : undefined;
}

function geminiUsage(event) {
  const stats = event.stats ?? event.usage;
  const models = Object.values(stats?.models ?? {}).map((model) => model?.tokens ?? model);
  return [
    sumTokens(stats?.input_tokens ?? stats?.input) ??
      sumTokens(...models.map((tokens) => tokens?.prompt ?? tokens?.input ?? tokens?.input_tokens)),
    sumTokens(stats?.output_tokens ?? stats?.output) ??
      sumTokens(...models.map((tokens) => tokens?.candidates ?? tokens?.output ?? tokens?.output_tokens)),
  ];
}

function adapterOutput(db, runId, descriptor, log, redact) {
  const plain = [];
  const messages = [];
  const claudeTurns = new Map();
  let result = '';
  let error = '';
  let threadId;

  return {
    read(line) {
      let event;
      if (!descriptor.isCustom) {
        try { event = JSON.parse(line); } catch { /* Plain-text stdout. */ }
      }
      if (!event || typeof event.type !== 'string') {
        plain.push(line);
        if (line.trim()) log('stdout', line);
        return;
      }

      if (descriptor.supportsResume && !threadId && isValidSessionId(event.session_id) &&
          redact(event.session_id) === event.session_id) {
        threadId = event.session_id;
        db.updateRunThreadId(runId, threadId);
      }
      if (descriptor.id === 'claude') {
        const message = event.type === 'assistant' ? event.message : undefined;
        if (Array.isArray(message?.content)) {
          const text = message.content.filter((block) => block?.type === 'text' && typeof block.text === 'string')
            .map((block) => block.text).join('\n');
          if (text) messages.push(text);
        }
        const usage = event.usage ?? message?.usage;
        if (usage) {
          const counts = [
            sumTokens(usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens),
            sumTokens(usage.output_tokens),
          ];
          if (event.type === 'assistant') {
            claudeTurns.set(message?.id ?? Symbol(), counts);
            db.updateRunTokens(runId, ...[0, 1].map((index) =>
              sumTokens(...Array.from(claudeTurns.values(), (turn) => turn[index]))));
          } else {
            db.updateRunTokens(runId, ...counts);
          }
        }
      } else {
        if (event.type === 'message' && event.role === 'assistant' && typeof event.content === 'string') {
          messages.push(event.delta ? event.content : (messages.length ? '\n' : '') + event.content);
        }
        db.updateRunTokens(runId, ...geminiUsage(event));
      }

      if (event.type === 'result' && typeof event.result === 'string') result = event.result;
      if (event.is_error === true || event.status === 'error' || event.type === 'error') {
        error = event.error?.message || (typeof event.error === 'string' && event.error) ||
          (typeof event.message === 'string' && event.message) || result || 'CLI reported an error';
      }
      // Stream event types without logging partial assistant text or arbitrary JSON fields.
      log('event', `[${event.type}]`);
    },
    output() {
      const separator = descriptor.id === 'claude' ? '\n\n' : '';
      return redact(result.trim() || messages.join(separator).trim() || plain.join('\n').trim());
    },
    error: () => redact(error),
  };
}

async function readCliLines(stream, onLine) {
  stream.setEncoding('utf8');
  let remainder = '';
  for await (const chunk of stream) {
    const lines = (remainder + chunk).split('\n');
    remainder = lines.pop();
    for (const line of lines) onLine(line.replace(/\r$/, ''));
  }
  if (remainder) onLine(remainder.replace(/\r$/, ''));
}

export async function runAdapterCli(db, config, cliInfo, {
  adapterId, mode = 'plan', title, prompt, workdir, resumeSessionId, timeoutSec, extraArgs,
  onOutput, onRunCreated, onFinished, signal, descriptor = getAdapterDescriptor(adapterId, config), source,
}) {
  workdir = resolveWorkdir(workdir);
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0')) throw new Error('prompt is required and must not contain NUL');
  if (!descriptor || descriptor.id !== adapterId || descriptor.kind !== 'cli' || descriptor.enabled === false ||
      (!descriptor.isCustom && adapterId !== 'claude' && adapterId !== 'gemini')) {
    throw new Error(`Unsupported CLI adapter: ${adapterId}`);
  }
  if (!ADAPTER_MODES.includes(mode) || !descriptor.capabilities.includes(mode)) {
    throw new Error(`${adapterId} does not support this mode`);
  }
  const argv = adapterArgv(descriptor, mode, prompt, resumeSessionId,
    validateExtraArgs(adapterId, extraArgs === undefined ? config?.[adapterId]?.extraArgs : extraArgs));
  if (resumeSessionId !== undefined && (!descriptor.supportsResume || !isValidSessionId(resumeSessionId))) {
    throw new Error(`Invalid or unsupported resume_session_id for ${adapterId}`);
  }
  const timeout = timeoutSec === undefined ? descriptor.timeoutSec ?? 900 : timeoutSec;
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout * 1000 > 2 ** 31 - 1) {
    throw new Error('timeout_sec must be a positive number within the timer range');
  }
  const enhancedPath = getEnhancedPath(config?.extraPaths);
  const env = buildSafeChildEnv(descriptor, enhancedPath);
  const secretValues = Object.entries(env).filter(([key, value]) => value.length >= 6 &&
    /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS)$/.test(key)).map(([, value]) => value);
  const redactEnv = (text) => secretValues.reduce((safe, secret) => safe.replaceAll(secret, '[REDACTED]'), String(text ?? ''));
  const redact = (text) => redactSecrets(redactEnv(text));
  const probe = cliInfo ?? probeBinary(descriptor.bin, enhancedPath);
  const isDemo = Boolean(config?.demoMode && !probe.found);
  db.upsertCliAgent(descriptor);
  const run = db.createRun({
    agentId: adapterId, action: 'adapter_run', title: redact(title || `${descriptor.name} ${mode}`),
    prompt: redact(prompt), workdir, executionKind: isDemo ? 'demo' : 'cli', source,
  });

  let child;
  let timer;
  let forceKill;
  let stopped;
  const log = (stream, line) => {
    const safe = db.appendLog(run.id, stream, redactEnv(line));
    if (safe) onOutput?.(safe, stream);
  };
  const stop = (status) => {
    if (stopped) return;
    stopped = status;
    if (child) {
      killProcessTree(child, 'SIGTERM');
      forceKill = setTimeout(() => killProcessTree(child, 'SIGKILL'), 1500);
    }
  };
  const cancel = () => stop('cancelled');
  activeProcesses.set(run.id, { cancel });
  signal?.addEventListener('abort', cancel, { once: true });
  const parsed = adapterOutput(db, run.id, descriptor, log, redact);
  const stderr = [];
  let exitCode = 0;
  let outputText = '';
  let errorText = '';
  try {
    onRunCreated?.(run);
    if (signal?.aborted) cancel();
    timer = setTimeout(() => stop('timeout'), timeout * 1000);
    if (!stopped && isDemo) {
      log('system', `[Demo] Starting ${descriptor.name} (${mode})`);
      await sleep(25);
      if (!stopped) {
        if (descriptor.supportsResume) db.updateRunThreadId(run.id, resumeSessionId || `demo_ses_${run.id}`);
        log('event', '[Demo] Analyzing the workspace and generating a report');
        db.updateRunTokens(run.id, 480, 160);
        outputText = `## ${descriptor.name} demo report\n\n- Mode: ${mode}\n- Workspace analysis and validation steps simulated.`;
        log('stdout', outputText);
      }
    } else if (!stopped && !probe.found) {
      exitCode = 127;
      errorText = redact(`CLI executable not found for ${descriptor.name}: ${descriptor.bin}`);
      log('system', errorText);
    } else if (!stopped) {
      child = spawn(probe.resolvedBin ?? probe.resolvedPath, argv, {
        cwd: workdir, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
      });
      const closed = new Promise((resolve) => {
        child.once('error', (err) => { errorText = redact(err.message); });
        child.once('close', (code) => resolve(code ?? 1));
      });
      const readError = (err) => {
        errorText = redact(err.message);
        stop('failed');
      };
      [exitCode] = await Promise.all([closed,
        readCliLines(child.stdout, parsed.read).catch(readError),
        readCliLines(child.stderr, (line) => {
          stderr.push(line);
          if (line.trim()) log('stderr', line);
        }).catch(readError),
      ]);
      outputText = parsed.output();
      errorText ||= parsed.error();
      if (errorText && exitCode === 0) exitCode = 1;
      if (!errorText && exitCode !== 0) errorText = redact(stderr.join('\n').trim());
    }
  } catch (err) {
    exitCode = 1;
    errorText = redact(err.message);
  } finally {
    clearTimeout(timer);
    if (forceKill) {
      clearTimeout(forceKill);
      killProcessTree(child, 'SIGKILL');
    }
    signal?.removeEventListener('abort', cancel);
    activeProcesses.delete(run.id);
  }

  const status = stopped ?? (exitCode === 0 ? 'succeeded' : 'failed');
  if (status === 'cancelled') exitCode = -15;
  if (status === 'timeout') exitCode = -1;
  const summary = status === 'cancelled' ? 'Run cancelled'
    : status === 'timeout' ? `Run timed out after ${timeout}s`
      : makeSummary(errorText || outputText, `${descriptor.name} ${status}`);
  const finished = db.finishRun(run.id, {
    status, exitCode, summary: redact(summary), outputText: redact(outputText),
    errorText: status === 'failed' || status === 'timeout' ? errorText.slice(0, 2000) : '',
    readonlyOk: isDemo ? mode !== 'exec' : null,
  });
  onFinished?.(finished);
  return finished;
}

export async function runDshInspect({
  db,
  config,
  prompt,
  workdir,
  targetPaths = [],
  checkType = 'review',
  timeoutSec,
  title,
  onRunCreated,
  source,
}) {
  workdir = resolveWorkdir(workdir);
  const extraArgs = validateExtraArgs('dsh', config.dsh.extraArgs);
  const effectiveTimeout = Number(timeoutSec) || config.dsh.timeoutSec || 600;
  const runTitle = title || `DSH 只读审查 (${checkType})`;
  const enhancedPath = getEnhancedPath(config.extraPaths);
  const probe = probeBinary(config.dsh.bin, enhancedPath);
  const isDemo = config.demoMode && !probe.found;
  const run = db.createRun({
    agentId: 'dsh',
    action: 'dsh_inspect',
    title: runTitle,
    prompt,
    workdir,
    executionKind: isDemo ? 'demo' : 'cli',
    source,
  });
  onRunCreated?.(run);
  if (!probe.found && !config.demoMode) {
    const errMsg = `未找到 dsh 可执行文件 ("${config.dsh.bin}")。请在 AI 中台「设置」页配置正确的 dsh 路径，或开启演示模式体验流程。`;
    db.appendLog(run.id, 'system', errMsg);
    return db.finishRun(run.id, {
      status: 'failed',
      exitCode: 127,
      readonlyOk: null,
      errorText: errMsg,
      summary: errMsg,
    });
  }

  if (isDemo) {
    db.appendLog(run.id, 'system', `[演示模式] 启动 DeepSeek v4.1 Flash 只读审查 (${checkType})...`);
    await sleep(450);
    db.appendLog(run.id, 'stderr', 'Scanning target files in read-only mode...');
    await sleep(450);
    db.appendLog(run.id, 'stderr', 'Checking auth middleware, input validation, and style rules...');
    await sleep(450);
    const demoOutput = [
      `## DSH 只读审查报告 (${checkType})`,
      '',
      '- [MEDIUM] 建议为外部 CLI 调用统一加上超时与退出码分类提示 (`src/runners.mjs`)',
      '- [LOW] 演示模式已激活：请在「设置」面板配置本机真实 `dsh` 路径以切换真实执行',
      '',
      '✅ 只读校验通过：未修改任何工作区文件。',
    ].join('\n');
    for (const line of demoOutput.split('\n')) {
      db.appendLog(run.id, 'stdout', line);
    }
    return db.finishRun(run.id, {
      status: 'succeeded',
      exitCode: 0,
      tokensIn: 620,
      tokensOut: 210,
      findingsCount: 2,
      readonlyOk: 1,
      summary: '演示模式完成：检出 2 条建议（未修改任何文件）',
      outputText: demoOutput,
    });
  }

  const targetHint =
    Array.isArray(targetPaths) && targetPaths.length > 0
      ? `\n重点审查路径：\n${targetPaths.map((p) => `- ${p}`).join('\n')}`
      : '';

  const guardedPrompt = [
    '【严格只读审查模式 — 禁止修改、创建、删除任何文件或执行破坏性命令】',
    `审查类型：${checkType}`,
    targetHint,
    '',
    '任务要求：',
    prompt,
    '',
    '请以简洁 Markdown 输出发现清单，每条问题用 [HIGH] / [MEDIUM] / [LOW] 标明严重级别，并附带文件路径与行号。',
  ]
    .filter(Boolean)
    .join('\n');

  const beforeGit = getGitStatus(workdir);
  const args = [];
  if (config.dsh.profile) {
    args.push('--profile', config.dsh.profile);
  }
  args.push(...extraArgs, guardedPrompt);

  db.appendLog(run.id, 'system', `执行: ${probe.resolvedPath} ${args.slice(0, -1).join(' ')} "<prompt>"`);

  return new Promise((resolve) => {
    const child = spawn(probe.resolvedPath, args, {
      cwd: workdir,
      env: buildSafeChildEnv('dsh', enhancedPath),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    let outPartial = '';
    let errPartial = '';
    let timedOut = false;
    let cancelled = false;
    let spawnFailed = false;

    activeProcesses.set(run.id, {
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        db.appendLog(run.id, 'system', '🛑 已收到手动终止信号，正在停止 DSH 进程树...');
        killProcessTree(child, 'SIGTERM');
        setTimeout(() => killProcessTree(child, 'SIGKILL'), 1500).unref();
      },
    });

    const timer = setTimeout(() => {
      timedOut = true;
      db.appendLog(run.id, 'system', `达到超时上限 (${effectiveTimeout}s)，终止进程树...`);
      killProcessTree(child, 'SIGTERM');
      setTimeout(() => killProcessTree(child, 'SIGKILL'), 3000).unref();
    }, effectiveTimeout * 1000);

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdoutBuf += text;
      outPartial += text;
      const lines = outPartial.split('\n');
      outPartial = lines.pop() ?? '';
      for (const l of lines) {
        if (l.trim()) db.appendLog(run.id, 'stdout', l);
      }
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderrBuf += text;
      errPartial += text;
      const lines = errPartial.split('\n');
      errPartial = lines.pop() ?? '';
      for (const l of lines) {
        if (l.trim()) db.appendLog(run.id, 'stderr', l);
      }
    });

    child.once('error', (err) => {
      spawnFailed = true;
      clearTimeout(timer);
      activeProcesses.delete(run.id);
      db.appendLog(run.id, 'system', `启动失败: ${err.message}`);
      resolve(
        db.finishRun(run.id, {
          status: 'failed',
          exitCode: 1,
          readonlyOk: null,
          errorText: err.message,
          summary: `启动 dsh 失败: ${err.message}`,
        })
      );
    });

    child.once('close', (code) => {
      if (spawnFailed) return;
      const finishedAt = Date.now();
      clearTimeout(timer);
      activeProcesses.delete(run.id);
      if (outPartial.trim()) db.appendLog(run.id, 'stdout', outPartial);
      if (errPartial.trim()) db.appendLog(run.id, 'stderr', errPartial);

      const afterGit = getGitStatus(workdir);
      const readonlyOk = beforeGit === null || afterGit === null ? null : beforeGit === afterGit;
      const readonlyNote = beforeGit === null ? '未校验（非 Git 目录）' : '未校验（无法读取 Git 状态）';
      if (readonlyOk === null) db.appendLog(run.id, 'system', readonlyNote);
      if (readonlyOk === false) {
        db.appendLog(run.id, 'system', '⚠️ 警告：检测到工作区文件状态在只读审查期间发生变化！');
      }

      const output = stdoutBuf.trim() || stderrBuf.trim();
      const finalOutput = readonlyOk === null ? [output, readonlyNote].filter(Boolean).join('\n\n') : output;
      const findings = countFindings(finalOutput);
      const status = cancelled ? 'cancelled' : timedOut ? 'timeout' : code === 0 ? 'succeeded' : 'failed';
      const summary = cancelled
        ? '已由用户手动终止'
        : timedOut
          ? `DSH 审查超时 (${effectiveTimeout}s)`
          : code === 0
            ? `${readonlyOk === false ? '[⚠️只读越界] ' : ''}检出 ${findings} 条 · ${makeSummary(finalOutput, '完成')}`
            : `DSH 退出码 ${code}: ${makeSummary(stderrBuf || stdoutBuf, '执行失败')}`;

      if (child.pid) {
        const usage = collectDshSessionUsage({ workdir, startedAt: run.started_at, finishedAt });
        if (usage) db.updateRunTokens(run.id, usage.tokensIn, usage.tokensOut);
      }
      resolve(
        db.finishRun(run.id, {
          status,
          exitCode: code ?? (cancelled ? -15 : 1),
          findingsCount: findings,
          readonlyOk,
          summary,
          outputText: finalOutput,
          errorText: status === 'succeeded' || status === 'cancelled' ? '' : redactSecrets(stderrBuf).trim().slice(0, 2000),
        })
      );
    });
  });
}

export async function runCodex({
  db,
  config,
  mode = 'plan',
  prompt,
  workdir,
  contractPath = '',
  testCmd = '',
  resumeSessionId = '',
  blindMode = false,
  useWorktree = false,
  timeoutSec,
  title,
  onRunCreated,
  source,
}) {
  workdir = resolveWorkdir(workdir);
  const extraArgs = validateExtraArgs('codex', config.codex.extraArgs);
  const isPlan = mode === 'plan';
  const isResume = Boolean(resumeSessionId && String(resumeSessionId).trim());
  const effectiveTimeout =
    Number(timeoutSec) || (isPlan ? config.codex.planTimeoutSec : config.codex.execTimeoutSec) || (isPlan ? 600 : 1200);
  const runTitle =
    title ||
    (isResume
      ? `Codex 续聊返工 (${String(resumeSessionId).slice(0, 8)})`
      : isPlan
        ? blindMode
          ? 'Codex 独立双盲方案'
          : 'Codex 后端规划'
        : 'Codex 后端执行');
  const enhancedPath = getEnhancedPath(config.extraPaths);
  const probe = probeBinary(config.codex.bin, enhancedPath);
  const isDemo = config.demoMode && !probe.found;
  const run = db.createRun({
    agentId: 'codex',
    action: isPlan ? 'codex_plan' : 'codex_exec',
    title: runTitle,
    prompt,
    workdir,
    executionKind: isDemo ? 'demo' : 'cli',
    source,
  });
  onRunCreated?.(run);
  if (!probe.found && !config.demoMode) {
    const errMsg = `未找到 codex 可执行文件 ("${config.codex.bin}")。请在 AI 中台「设置」页配置正确的 codex 路径，或开启演示模式体验流程。`;
    db.appendLog(run.id, 'system', errMsg);
    return db.finishRun(run.id, {
      status: 'failed',
      exitCode: 127,
      readonlyOk: isPlan ? 1 : 0,
      errorText: errMsg,
      summary: errMsg,
    });
  }

  if (isDemo) {
    const demoThreadId = isResume ? resumeSessionId : `demo_thr_${run.id.slice(-6)}`;
    db.updateRunThreadId(run.id, demoThreadId);
    db.appendLog(run.id, 'system', `[演示模式] 启动 GPT 6.2-sol (${isPlan ? 'read-only 规划' : 'workspace-write 执行'})...`);
    await sleep(550);
    db.appendLog(run.id, 'event', `thread.started (${demoThreadId}) -> 分析后端架构与接口契约`);
    await sleep(600);
    db.appendLog(run.id, 'event', isPlan ? 'item.completed -> 生成独立后端方案与表结构变更清单' : 'item.completed -> 写入接口实现并运行后端单测');
    db.updateRunTokens(run.id, 1840, 690);
    await sleep(450);
    const demoOutput = isPlan
      ? [
          '## Codex 后端规划方案（演示模式）',
          '',
          '1. 数据模型：新增核心业务表与索引，保持向后兼容迁移脚本',
          '2. API 实现：严格遵循共享接口契约路径与错误码规范',
          '3. 单测覆盖：正常路径 + 鉴权失败 + 并发边界用例',
        ].join('\n')
      : [
          '## Codex 后端执行摘要（演示模式）',
          '',
          '- 已按契约完成后端服务逻辑与单元测试（演示输出，未改动真实文件）',
          '- 请在「设置」面板配置本机真实 `codex` 路径以切换真实执行',
        ].join('\n');
    for (const line of demoOutput.split('\n')) {
      db.appendLog(run.id, 'stdout', line);
    }
    return db.finishRun(run.id, {
      status: 'succeeded',
      exitCode: 0,
      tokensIn: 1840,
      tokensOut: 690,
      readonlyOk: isPlan ? 1 : 0,
      diffStat: isPlan ? '' : 'demo: 0 real files changed',
      summary: isPlan ? '演示模式完成：已产出后端技术规划' : '演示模式完成：后端任务与测试执行完毕',
      outputText: demoOutput,
    });
  }

  const outFile = path.join(os.tmpdir(), `ai-hub-codex-${run.id}.md`);
  const sandboxMode = isPlan ? 'read-only' : 'workspace-write';

  const fullPrompt = [
    isPlan
      ? blindMode
        ? '【独立双盲后端规划模式（只读）】请完全基于用户原始需求与代码现状独立设计方案，不要迎合外部假设；明确指出风险点、数据模型、接口边界、并发/权限注意点及测试策略，不要修改文件。'
        : '【后端规划模式（只读）】请输出清晰的后端架构方案、接口契约核对、数据库/模块变更清单及测试策略，不要修改文件。'
      : '【后端执行模式】请严格按需求与接口契约实现后端代码并补齐单元测试；若发现审查或历史错误，请一并补充防复发守卫测试或类型检查。完成后输出变更文件列表与测试结果摘要。',
    contractPath ? `共享接口契约文件：${contractPath}` : '',
    testCmd ? `完成后请运行验证命令：${testCmd}` : '',
    '',
    prompt,
  ]
    .filter(Boolean)
    .join('\n');

  const args = ['exec', '-C', workdir, '--sandbox', sandboxMode];
  if (isResume) args.push('resume');
  args.push('--skip-git-repo-check', '--json', '-o', outFile);
  if (useWorktree && !isPlan) args.push('--worktree');
  args.push(...extraArgs, '--');
  if (isResume) {
    args.push(String(resumeSessionId).trim());
    db.appendLog(run.id, 'system', `执行: ${probe.resolvedPath} exec resume --skip-git-repo-check --json ${String(resumeSessionId).trim()}`);
  } else {
    db.appendLog(run.id, 'system', `执行: ${probe.resolvedPath} exec -C ${workdir} --sandbox ${sandboxMode} --skip-git-repo-check --json`);
  }
  args.push(fullPrompt);

  return new Promise((resolve) => {
    const child = spawn(probe.resolvedPath, args, {
      cwd: workdir,
      env: buildSafeChildEnv('codex', enhancedPath),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    let stdoutRaw = '';
    let stderrRaw = '';
    let outPartial = '';
    let errPartial = '';
    const usageTotals = {};
    let lastAgentMsg = '';
    let threadId = '';
    let timedOut = false;
    let cancelled = false;
    let spawnFailed = false;

    activeProcesses.set(run.id, {
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        db.appendLog(run.id, 'system', '🛑 已收到手动终止信号，正在停止 Codex 进程树...');
        killProcessTree(child, 'SIGTERM');
        setTimeout(() => killProcessTree(child, 'SIGKILL'), 1500).unref();
      },
    });

    const timer = setTimeout(() => {
      timedOut = true;
      db.appendLog(run.id, 'system', `达到超时上限 (${effectiveTimeout}s)，终止 Codex 进程树...`);
      killProcessTree(child, 'SIGTERM');
      setTimeout(() => killProcessTree(child, 'SIGKILL'), 3000).unref();
    }, effectiveTimeout * 1000);

    const handleJsonlLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const evt = JSON.parse(trimmed);
        const foundTid = evt.thread_id || evt.thread?.id || evt.session_id;
        if (!threadId && isCodexThreadId(foundTid)) {
          threadId = foundTid;
          db.updateRunThreadId(run.id, threadId);
        }
        recordCodexUsage(db, run.id, usageTotals, evt.usage);
        const type = evt.type || 'event';
        if (evt.item?.text) {
          lastAgentMsg = evt.item.text;
          db.appendLog(run.id, 'event', `[${type}] ${evt.item.text}`);
        } else if (evt.message) {
          db.appendLog(run.id, 'event', `[${type}] ${evt.message}`);
        } else {
          db.appendLog(run.id, 'event', `[${type}]${foundTid ? ` (${foundTid})` : ''}`);
        }
      } catch {
        db.appendLog(run.id, 'stdout', trimmed);
      }
    };

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdoutRaw += text;
      outPartial += text;
      const lines = outPartial.split('\n');
      outPartial = lines.pop() ?? '';
      for (const l of lines) handleJsonlLine(l);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderrRaw += text;
      errPartial += text;
      const lines = errPartial.split('\n');
      errPartial = lines.pop() ?? '';
      for (const l of lines) {
        if (l.trim()) db.appendLog(run.id, 'stderr', l);
      }
    });

    child.once('error', (err) => {
      spawnFailed = true;
      clearTimeout(timer);
      activeProcesses.delete(run.id);
      db.appendLog(run.id, 'system', `启动 Codex 失败: ${err.message}`);
      resolve(
        db.finishRun(run.id, {
          status: 'failed',
          exitCode: 1,
          errorText: err.message,
          summary: `启动 Codex 失败: ${err.message}`,
        })
      );
    });

    child.once('close', (code) => {
      if (spawnFailed) return;
      clearTimeout(timer);
      activeProcesses.delete(run.id);
      if (outPartial.trim()) handleJsonlLine(outPartial);
      if (errPartial.trim()) db.appendLog(run.id, 'stderr', errPartial);

      let finalMessage = lastAgentMsg;
      if (fs.existsSync(outFile)) {
        try {
          const fileText = fs.readFileSync(outFile, 'utf8').trim();
          if (fileText) finalMessage = fileText;
          fs.unlinkSync(outFile);
        } catch {
          // ignore cleanup error
        }
      }
      if (!finalMessage) finalMessage = stdoutRaw.trim() || stderrRaw.trim();

      const diffStat = isPlan ? '' : getGitDiffStat(workdir);
      const status = cancelled ? 'cancelled' : timedOut ? 'timeout' : code === 0 ? 'succeeded' : 'failed';
      const summary = cancelled
        ? '已由用户手动终止'
        : timedOut
          ? `Codex 任务超时 (${effectiveTimeout}s)`
          : code === 0
            ? makeSummary(finalMessage, isPlan ? '后端规划完成' : '后端执行完成')
            : `Codex 退出码 ${code}: ${makeSummary(stderrRaw || finalMessage, '执行失败')}`;

      resolve(
        db.finishRun(run.id, {
          status,
          exitCode: code ?? (cancelled ? -15 : 1),
          readonlyOk: isPlan ? 1 : 0,
          diffStat,
          summary,
          outputText: finalMessage,
          errorText: status === 'succeeded' || status === 'cancelled' ? '' : redactSecrets(stderrRaw).trim().slice(0, 2000),
        })
      );
    });
  });
}

export async function runCodexReview({
  db,
  config,
  prompt = '',
  workdir,
  scope = 'uncommitted',
  baseBranch = '',
  commitSha = '',
  targetPaths = [],
  resumeSessionId = '',
  blindMode = false,
  highRisk = false,
  timeoutSec,
  title,
  onRunCreated,
  source,
}) {
  workdir = resolveWorkdir(workdir);
  const resumeId = blindMode ? '' : String(resumeSessionId ?? '').trim();
  const extraArgs = validateExtraArgs('codex', config.codex.extraArgs);
  const isFileReview = scope === 'files' || (Array.isArray(targetPaths) && targetPaths.length > 0);
  const effectiveTimeout = Number(timeoutSec) || config.codex.planTimeoutSec || 600;
  const runTitle =
    title ||
    `${blindMode ? 'Codex 双盲独立评审' : 'Codex L2 红线终审'}${highRisk ? ' (高危深度)' : ''}`;
  const enhancedPath = getEnhancedPath(config.extraPaths);
  const probe = probeBinary(config.codex.bin, enhancedPath);
  const isDemo = config.demoMode && !probe.found;
  const run = db.createRun({
    agentId: 'codex',
    action: 'codex_review',
    title: runTitle,
    prompt: prompt || `${blindMode ? 'Double-blind' : 'L2'} review (${isFileReview ? 'files' : scope})`,
    workdir,
    executionKind: isDemo ? 'demo' : 'cli',
    source,
  });
  onRunCreated?.(run);
  if (!probe.found && !config.demoMode) {
    const errMsg = `未找到 codex 可执行文件 ("${config.codex.bin}")。请在 AI 中台「配置」页设置正确的 codex 路径。`;
    db.appendLog(run.id, 'system', errMsg);
    return db.finishRun(run.id, {
      status: 'failed',
      exitCode: 127,
      readonlyOk: 1,
      errorText: errMsg,
      summary: errMsg,
    });
  }

  if (isDemo) {
    db.appendLog(run.id, 'system', `[演示模式] 启动 GPT 6.2-sol L2 红线终审 (highRisk=${highRisk})...`);
    await sleep(500);
    db.appendLog(run.id, 'event', 'thread.started -> 核查 5 类阻断红线（资金/数据/权限/外发/发布）');
    await sleep(500);
    db.updateRunTokens(run.id, 1420, 380);
    const demoOutput = [
      '## Codex L2 红线终审报告（演示模式）',
      '',
      '- [SUGGESTION] 建议对关键写接口补充幂等性单测以沉淀为机械守卫',
      '',
      '结论：PASS（0 条 [BLOCKING] 阻断问题，1 条 [SUGGESTION] 非阻断建议）',
    ].join('\n');
    for (const line of demoOutput.split('\n')) {
      db.appendLog(run.id, 'stdout', line);
    }
    return db.finishRun(run.id, {
      status: 'succeeded',
      exitCode: 0,
      tokensIn: 1420,
      tokensOut: 380,
      findingsCount: 0,
      readonlyOk: 1,
      summary: '演示模式通过：0 条阻断问题（1 条建议）',
      outputText: demoOutput,
    });
  }

  const outFile = path.join(os.tmpdir(), `ai-hub-codex-review-${run.id}.md`);
  const targetHint =
    Array.isArray(targetPaths) && targetPaths.length > 0
      ? `\n重点评审目标（请逐一通读核查）：\n${targetPaths.map((p) => `- ${p}`).join('\n')}`
      : '';
  const resumeScope = resumeId && !isFileReview
    ? scope === 'base' && baseBranch ? `评审相对于基线 ${baseBranch} 的变更。`
      : scope === 'commit' && commitSha ? `评审提交 ${commitSha} 的变更。` : '评审工作区的未提交变更。'
    : '';
  const reviewPrompt = [
    blindMode
      ? '【双盲独立评审模式（严格只读，互相不可见，严禁修改任何文件）】你正在与另一位独立评审者并行盲审同一对象，双方互不可见彼此的审查过程与结论。请完全基于源码/文档客观事实独立判断，输出你自己的完整评审清单。'
      : '【L2 阻断级红线审查（严格只读，不要修改任何文件）】',
    '请仅将具备明确复现路径的以下 5 类硬伤标记为 [BLOCKING]：',
    '1. 资金/金额/计费算错',
    '2. 数据丢失、覆盖或脏写',
    '3. 越权、鉴权缺失或高危安全漏洞',
    '4. 对外发错消息或错误外部副作用',
    '5. 会直接导致发布/上线故障的回归',
    '其余重要设计缺陷、边界漏洞或文档/方案疏漏可标为 [HIGH] / [MEDIUM]，优化意见标为 [SUGGESTION]（非阻断）。',
    '对每条问题请附带精确文件路径/章节与行号、复现链路或客观依据，以及建议补充的「机械检查/守卫测试」以防同类错误再犯。',
    '最后一行明确输出结论：PASS 或 BLOCKED。',
    targetHint,
    resumeScope,
    prompt ? `\n评审范围与背景：\n${prompt}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  let args;
  let logCmd;
  if (resumeId || isFileReview) {
    args = [
      'exec',
      '-C',
      workdir,
      '--sandbox',
      'read-only',
      ...(resumeId ? ['resume'] : []),
      '--skip-git-repo-check',
      '--json',
      '-o',
      outFile,
      '-c',
      `model_reasoning_effort="${highRisk ? 'xhigh' : 'high'}"`,
    ];
    logCmd = `${probe.resolvedPath} exec -C ${workdir} --sandbox read-only ${resumeId ? 'resume ' : ''}--skip-git-repo-check --json (${isFileReview ? 'files' : scope}/${blindMode ? 'blind' : 'review'}/${highRisk ? 'xhigh' : 'high'})`;
  } else {
    args = ['exec', '--sandbox', 'read-only', 'review', '--skip-git-repo-check', '--json', '-o', outFile];
    if (scope === 'base' && baseBranch) {
      args.push(`--base=${baseBranch}`);
    } else if (scope === 'commit' && commitSha) {
      args.push(`--commit=${commitSha}`);
    } else {
      args.push('--uncommitted');
    }
    args.push('-c', `model_reasoning_effort="${highRisk ? 'xhigh' : 'high'}"`);
    logCmd = `${probe.resolvedPath} exec review --json ${scope === 'base' ? `--base ${baseBranch}` : scope === 'commit' ? `--commit ${commitSha}` : '--uncommitted'} (${blindMode ? 'blind/' : ''}${highRisk ? 'xhigh' : 'high'})`;
  }
  args.push(...extraArgs, '--');
  if (resumeId) args.push(resumeId);
  args.push(reviewPrompt);

  db.appendLog(run.id, 'system', `执行: ${logCmd}`);

  return new Promise((resolve) => {
    const child = spawn(probe.resolvedPath, args, {
      cwd: workdir,
      env: buildSafeChildEnv('codex', enhancedPath),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });

    let stdoutRaw = '';
    let stderrRaw = '';
    let outPartial = '';
    let errPartial = '';
    const usageTotals = {};
    let lastAgentMsg = '';
    let threadId = '';
    let timedOut = false;
    let cancelled = false;
    let spawnFailed = false;

    activeProcesses.set(run.id, {
      cancel: () => {
        if (cancelled) return;
        cancelled = true;
        db.appendLog(run.id, 'system', '🛑 已收到手动终止信号，正在停止 Codex Review 进程树...');
        killProcessTree(child, 'SIGTERM');
        setTimeout(() => killProcessTree(child, 'SIGKILL'), 1500).unref();
      },
    });

    const timer = setTimeout(() => {
      timedOut = true;
      db.appendLog(run.id, 'system', `达到超时上限 (${effectiveTimeout}s)，终止 Codex Review 进程树...`);
      killProcessTree(child, 'SIGTERM');
      setTimeout(() => killProcessTree(child, 'SIGKILL'), 3000).unref();
    }, effectiveTimeout * 1000);

    const handleJsonlLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const evt = JSON.parse(trimmed);
        const foundTid = evt.thread_id || evt.thread?.id || evt.session_id;
        if (!threadId && isCodexThreadId(foundTid)) {
          threadId = foundTid;
          db.updateRunThreadId(run.id, threadId);
        }
        recordCodexUsage(db, run.id, usageTotals, evt.usage);
        const type = evt.type || 'event';
        if (evt.item?.text) {
          lastAgentMsg = evt.item.text;
          db.appendLog(run.id, 'event', `[${type}] ${evt.item.text}`);
        } else if (evt.message) {
          db.appendLog(run.id, 'event', `[${type}] ${evt.message}`);
        } else {
          db.appendLog(run.id, 'event', `[${type}]`);
        }
      } catch {
        db.appendLog(run.id, 'stdout', trimmed);
      }
    };

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdoutRaw += text;
      outPartial += text;
      const lines = outPartial.split('\n');
      outPartial = lines.pop() ?? '';
      for (const l of lines) handleJsonlLine(l);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderrRaw += text;
      errPartial += text;
      const lines = errPartial.split('\n');
      errPartial = lines.pop() ?? '';
      for (const l of lines) {
        if (l.trim()) db.appendLog(run.id, 'stderr', l);
      }
    });

    child.once('error', (err) => {
      spawnFailed = true;
      clearTimeout(timer);
      activeProcesses.delete(run.id);
      db.appendLog(run.id, 'system', `启动 Codex Review 失败: ${err.message}`);
      resolve(
        db.finishRun(run.id, {
          status: 'failed',
          exitCode: 1,
          readonlyOk: 1,
          errorText: err.message,
          summary: `启动 Codex Review 失败: ${err.message}`,
        })
      );
    });

    child.once('close', (code) => {
      if (spawnFailed) return;
      clearTimeout(timer);
      activeProcesses.delete(run.id);
      if (outPartial.trim()) handleJsonlLine(outPartial);
      if (errPartial.trim()) db.appendLog(run.id, 'stderr', errPartial);

      let finalMessage = lastAgentMsg;
      if (fs.existsSync(outFile)) {
        try {
          const fileText = fs.readFileSync(outFile, 'utf8').trim();
          if (fileText) finalMessage = fileText;
          fs.unlinkSync(outFile);
        } catch {
          // ignore
        }
      }
      if (!finalMessage) finalMessage = stdoutRaw.trim() || stderrRaw.trim();

      const blockingCount = countBlockingFindings(finalMessage);
      const status = cancelled ? 'cancelled' : timedOut ? 'timeout' : code === 0 ? 'succeeded' : 'failed';
      const summary = cancelled
        ? '已由用户手动终止'
        : timedOut
          ? `Codex Review 超时 (${effectiveTimeout}s)`
          : code === 0
            ? `${blockingCount > 0 ? `🚫 拦下 ${blockingCount} 条 [BLOCKING]` : '✅ 0 条阻断红线'} · ${makeSummary(finalMessage, '审查完成')}`
            : `Codex Review 退出码 ${code}: ${makeSummary(stderrRaw || finalMessage, '执行失败')}`;

      resolve(
        db.finishRun(run.id, {
          status,
          exitCode: code ?? (cancelled ? -15 : 1),
          findingsCount: blockingCount,
          readonlyOk: 1,
          summary,
          outputText: finalMessage,
          errorText: status === 'succeeded' || status === 'cancelled' ? '' : redactSecrets(stderrRaw).trim().slice(0, 2000),
        })
      );
    });
  });
}
