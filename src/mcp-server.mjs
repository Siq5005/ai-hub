#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ADAPTER_MODES, PERSONA_PRESETS } from './adapters.mjs';
import { resolveDataDir } from './config.mjs';
import { getDashboardHtmlPath, startCore } from './core-daemon.mjs';
import { CONTRACT_KINDS, ContractInputError, USAGE_WINDOWS } from './db.mjs';
import { DISPATCH_KINDS } from './dispatch.mjs';
import { ensureCoreConnected } from './ipc.mjs';
import { APP_VERSION } from './version.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://ai-hub/dashboard.html';
const PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
const QUICK_TITLES = {
  dsh_inspect: '面板快捷审查',
  codex_plan: '面板快捷规划',
  codex_exec: '面板快捷执行',
  codex_review: '面板 L2 红线终审',
};
const DATA_DIR = resolveDataDir();
const toolErrors = new Set(['DispatchError', 'ConfigError', 'ConflictError', 'ContractInputError']);
let connection;
let closed = false;

function getCore() {
  if (closed) throw new Error('MCP input is closed');
  connection ??= ensureCoreConnected({ dataDir: DATA_DIR }).catch(async (err) => {
    if (process.env.AI_HUB_INPROCESS_CORE !== '1' || !['EPERM', 'EACCES'].includes(err.code)) throw err;
    const local = await startCore({ dataDir: DATA_DIR, useSocket: false });
    if (!local) throw new Error('AI Hub data directory already has an execution owner');
    return local;
  }).then((client) => {
    client.once?.('disconnect', () => { connection = undefined; });
    if (closed) void client.close();
    return client;
  }).catch((err) => {
    connection = undefined;
    throw err;
  });
  return connection;
}

async function callCore(method, params) {
  return (await getCore()).request(`core.${method}`, params);
}

function dispatchArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  if (args.workdir === undefined) return { ...args, workdir: process.cwd() };
  if (typeof args.workdir === 'string' && args.workdir) return { ...args, workdir: path.resolve(args.workdir) };
  return args;
}

const TOOLS = [
  {
    name: 'open_ai_hub',
    title: 'AI 中台',
    description:
      'Open the live AI Data Hub dashboard displaying status, streaming logs, contracts, and metrics for Antigravity, Codex, and DSH.',
    inputSchema: {
      type: 'object',
      properties: {
        tab: {
          type: 'string',
          enum: ['overview', 'runs', 'contracts', 'settings'],
          description: 'Optional initial tab to focus in the dashboard.',
        },
      },
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'AI 中台' },
          { type: 'global', title: 'AI 中台' },
        ],
      },
    },
  },
  {
    name: 'hub_sync_agent_status',
    title: 'Sync Orchestrator / Frontend Agent Status',
    description:
      'Report Antigravity (氖基米) live working status, current frontend/orchestration task, or model tier into the AI Data Hub. Automatically creates/closes real run records and logs so 氖基米 appears live on the dashboard and accumulates run metrics.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['idle', 'planning', 'running', 'reviewing', 'error'],
        },
        current_task: { type: 'string', description: 'Short summary of current frontend or orchestration task.' },
        model_label: { type: 'string', description: 'Optional active model label (e.g. Gemini 4 Neon, Gemini 4 Carbon).' },
        notes: { type: 'string', description: 'Short status note or completion summary.' },
        workdir: { type: 'string', description: 'Optional active workspace directory path.' },
        tokens_in: { type: 'integer', minimum: 0, description: 'Known input tokens for the run being closed.' },
        tokens_out: { type: 'integer', minimum: 0, description: 'Known output tokens for the run being closed.' },
      },
      required: ['status'],
    },
  },
  {
    name: 'hub_create_contract',
    title: 'Create or Update Shared API Contract',
    description:
      'Create or revise a shared contract, decision, pitfall, or guardrail. Pass expected_revision to guard against concurrent edits.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional existing contract ID to update.' },
        title: { type: 'string', description: 'Contract title.' },
        status: { type: 'string', enum: ['draft', 'aligned', 'implemented', 'verified'] },
        kind: { type: 'string', enum: CONTRACT_KINDS },
        workspace_id: { type: 'string' },
        file_path: { type: 'string', description: 'Optional workspace file path for this contract.' },
        content: { type: 'string', description: 'Markdown/OpenAPI/TypeScript contract specification.' },
        expected_revision: { type: 'integer', minimum: 1 },
        change_note: { type: 'string', description: 'Reason for this revision.' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'hub_list_contracts',
    title: 'List Shared Contracts and Decision Logs',
    description: 'List compact contract and decision log entries. Filter by workspace, kind, or status.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace_id: { type: 'string' },
        kind: { type: 'string', enum: CONTRACT_KINDS },
        status: { type: 'string', enum: ['draft', 'aligned', 'implemented', 'verified'] },
      },
    },
  },
  {
    name: 'dsh_inspect',
    title: 'Dispatch Read-Only Inspection to DSH',
    description:
      'Dispatch a fast, strictly read-only inspection, code review, security check, or pre-flight codebase scout task to the local DSH CLI (DeepSeek v4.1 Flash). Streams progress into the AI Data Hub and verifies no files were modified.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Clear read-only review or scouting instructions.' },
        workdir: { type: 'string', description: 'Absolute working directory path.' },
        target_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of file or directory paths to focus on.',
        },
        check_type: {
          type: 'string',
          enum: ['review', 'security', 'style', 'scout', 'diff'],
          description: 'Type of read-only inspection.',
        },
        title: { type: 'string', description: 'Short task title shown in the AI Hub dashboard.' },
        timeout_sec: { type: 'number', description: 'Timeout in seconds (default 600; leave unset unless overriding).' },
        async: { type: 'boolean', description: 'If true, return immediately with run_id and wait_cmd for reactive wakeup via run_command (recommended for >30s scans).' },
        soft_wait_sec: { type: 'number', description: 'Max seconds to wait synchronously before auto-detaching to background (default 25, max 120, 0 = immediate async).' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'codex_plan_backend',
    title: 'Dispatch Backend Planning to Codex',
    description:
      'Dispatch a read-only backend architecture/implementation planning task to the local Codex CLI (GPT 6.2-sol) using --sandbox read-only. Set blind_mode=true for independent double-blind planning from the user original words (no orchestrator draft/bias). Auto-detaches before MCP timeout with wait_cmd for reactive wakeup.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Backend requirement and planning instructions (original user requirement when blind_mode=true).' },
        workdir: { type: 'string', description: 'Absolute working directory path.' },
        contract_path: { type: 'string', description: 'Optional path to shared API contract file.' },
        blind_mode: { type: 'boolean', description: 'True to run an independent double-blind proposal without orchestrator draft bias.' },
        resume_session_id: { type: 'string', description: 'Optional previous Codex thread_id to continue planning.' },
        title: { type: 'string', description: 'Short task title shown in the AI Hub dashboard.' },
        timeout_sec: { type: 'number', description: 'Timeout in seconds (default 600).' },
        async: { type: 'boolean', description: 'If true, return immediately with run_id and wait_cmd for reactive wakeup via run_command.' },
        soft_wait_sec: { type: 'number', description: 'Max seconds to wait synchronously before auto-detaching (default 25, max 120, 0 = immediate async).' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'codex_exec_backend',
    title: 'Dispatch Backend Execution to Codex',
    description:
      'Dispatch a self-contained, interface-locked backend implementation and unit-testing task to the local Codex CLI (GPT 6.2-sol) using --sandbox workspace-write. Supports resume_session_id, use_worktree, and auto-detaches before MCP timeout with wait_cmd for reactive wakeup.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed backend implementation instructions.' },
        workdir: { type: 'string', description: 'Absolute working directory path.' },
        contract_path: { type: 'string', description: 'Optional path to shared API contract file.' },
        test_cmd: { type: 'string', description: 'Optional test command Codex should run before finishing.' },
        resume_session_id: { type: 'string', description: 'Optional previous Codex thread_id to resume rework without losing context.' },
        use_worktree: { type: 'boolean', description: 'Optional: run fresh Codex exec in a new isolated git worktree.' },
        title: { type: 'string', description: 'Short task title shown in the AI Hub dashboard.' },
        timeout_sec: { type: 'number', description: 'Timeout in seconds (default 1200).' },
        async: { type: 'boolean', description: 'If true, return immediately with run_id and wait_cmd for reactive wakeup via run_command (recommended for backend coding).' },
        soft_wait_sec: { type: 'number', description: 'Max seconds to wait synchronously before auto-detaching (default 25, max 120, 0 = immediate async).' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'codex_review',
    title: 'Dispatch L2 Blocking / Double-Blind Review to Codex',
    description:
      'Run independent L2 red-line review or double-blind code/document/RFC review via Codex CLI (GPT 6.2-sol). Set blind_mode=true for strict double-blind review (pass only objective target/background, never orchestrator findings or bias). Use scope="files" + target_paths to blind-review specific files, docs, or RFCs even outside git repos. Auto-detaches before MCP timeout with wait_cmd.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Objective review scope/background (when blind_mode=true, NEVER include orchestrator findings, suspicions, or draft conclusions).' },
        workdir: { type: 'string', description: 'Absolute working directory path.' },
        scope: { type: 'string', enum: ['uncommitted', 'base', 'commit', 'files'], description: 'Diff or file scope to review (default uncommitted; use files for non-git or doc/RFC reviews).' },
        base_branch: { type: 'string', description: 'Base branch name when scope=base.' },
        commit_sha: { type: 'string', description: 'Commit SHA when scope=commit.' },
        target_paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of file or directory paths to review in read-only mode (automatically enables file review mode).',
        },
        blind_mode: { type: 'boolean', description: 'True to run strict double-blind independent review isolated from orchestrator review.' },
        high_risk: { type: 'boolean', description: 'Set true for money/auth/external-messaging/core-DB paths to use xhigh reasoning effort.' },
        title: { type: 'string', description: 'Short task title shown in the AI Hub dashboard.' },
        timeout_sec: { type: 'number', description: 'Timeout in seconds (default 600).' },
        async: { type: 'boolean', description: 'If true, return immediately with run_id and wait_cmd for reactive wakeup via run_command.' },
        soft_wait_sec: { type: 'number', description: 'Max seconds to wait synchronously before auto-detaching (default 25, max 120, 0 = immediate async).' },
      },
    },
  },
  {
    name: 'hub_get_summary',
    title: 'Get AI Hub Status Summary',
    description: 'Return a concise status summary of all three agents, CLI health, recent runs, and active contracts.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'hub_get_usage',
    title: 'Get AI Hub Usage',
    description: 'Return real run and token usage, with a separate demo run count.',
    inputSchema: {
      type: 'object',
      properties: { window: { type: 'string', enum: USAGE_WINDOWS, default: '7d' } },
    },
  },
  {
    name: 'adapter_dispatch',
    title: 'Dispatch to a CLI Adapter',
    description: 'Run Claude Code, Gemini CLI, or a configured custom CLI adapter.',
    inputSchema: {
      type: 'object',
      properties: {
        adapter_id: { type: 'string' },
        mode: { type: 'string', enum: ADAPTER_MODES, default: 'plan' },
        prompt: { type: 'string' },
        workdir: { type: 'string' },
        title: { type: 'string' },
        resume_session_id: { type: 'string' },
        async: { type: 'boolean' },
        soft_wait_sec: { type: 'number', minimum: 0, maximum: 120 },
        timeout_sec: { type: 'number', exclusiveMinimum: 0 },
      },
      required: ['adapter_id', 'prompt'],
    },
  },
  // --- App-only tools (hidden from model, called by MCP App UI) ---
  {
    name: 'app_get_dashboard_state',
    title: 'App: Fetch Live Dashboard State',
    description: 'App-only tool returning the latest full AI Hub snapshot.',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_get_run_logs',
    title: 'App: Fetch Run Detail & Logs',
    description: 'App-only tool returning detailed output and streaming logs for a specific run.',
    inputSchema: {
      type: 'object',
      properties: { run_id: { type: 'string' } },
      required: ['run_id'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_get_contract',
    title: 'App: Fetch Full Contract Detail',
    description: 'App-only tool returning full contract content by ID.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_update_config',
    title: 'App: Save CLI & Hub Configuration',
    description: 'App-only tool updating CLI paths, runner settings, demo mode, or agent persona.',
    inputSchema: {
      type: 'object',
      properties: {
        codex: { type: 'object' },
        dsh: { type: 'object' },
        claude: { type: 'object' },
        gemini: { type: 'object' },
        customAdapters: {
          type: 'array', maxItems: 12,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^[a-z][a-z0-9_-]{1,23}$' },
              name: { type: 'string' },
              bin: { type: 'string' },
              modelLabel: { type: 'string' },
              capabilities: { type: 'array', items: { type: 'string', enum: ADAPTER_MODES } },
              readOnlyArgs: { type: 'array', maxItems: 32, items: { type: 'string' } },
              execArgs: { type: 'array', maxItems: 32, items: { type: 'string' } },
              envAllowPrefixes: { type: 'array', items: { type: 'string' } },
              timeoutSec: { type: 'number', exclusiveMinimum: 0 },
              enabled: { type: 'boolean' },
            },
            required: ['id', 'bin'],
          },
        },
        antigravity: { type: 'object' },
        concurrency: { type: 'object' },
        demoMode: { type: 'boolean' },
        persona: { type: 'string', enum: Object.keys(PERSONA_PRESETS) },
        extraPaths: { type: 'array', items: { type: 'string' } },
        httpPort: { type: 'integer', minimum: 1024, maximum: 65535 },
      },
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_quick_dispatch',
    title: 'App: Quick Dispatch Task',
    description: 'App-only tool to trigger a background DSH inspection or Codex plan directly from the dashboard UI.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: DISPATCH_KINDS.filter((kind) => kind !== 'adapter_run') },
        prompt: { type: 'string' },
        workdir: { type: 'string' },
        check_type: { type: 'string' },
        high_risk: { type: 'boolean' },
        use_worktree: { type: 'boolean' },
        title: { type: 'string' },
      },
      required: ['kind', 'prompt'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_kill_run',
    title: 'App: Force Kill Running Task',
    description: 'App-only tool to terminate an active Codex or DSH background task.',
    inputSchema: {
      type: 'object',
      properties: { run_id: { type: 'string' } },
      required: ['run_id'],
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_clear_history',
    title: 'App: Clear Completed Runs',
    description: 'App-only tool to clear completed runs and logs.',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'app_backfill_usage',
    title: 'App: Backfill Historical Token Usage',
    description: 'App-only tool to backfill unreported DSH and Antigravity token usage from local session logs.',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } },
  },
];

function buildWaitCommand(runId, httpPort) {
  const waitScript = path.join(__dirname, 'wait-run.mjs');
  const quote = (value) => `"${value.replace(/["\\$`]/g, '\\$&')}"`;
  const dataDirArg = DATA_DIR === resolveDataDir([]) ? '' : ` ${quote(`--data_dir=${path.resolve(DATA_DIR)}`)}`;
  const portArg = httpPort ? ` --port ${httpPort}` : '';
  return `node ${quote(waitScript)}${portArg} ${runId}${dataDirArg}`;
}

async function runWithSoftWait({ label, args, kind, allowEmptyPrompt, formatResult }) {
  const immediateAsync = Boolean(args.async) || args.soft_wait_sec === 0;
  const rawSoft = args.soft_wait_sec !== undefined ? Number(args.soft_wait_sec) : 25;
  const softWaitSec = immediateAsync ? 0 : Math.max(0, Math.min(120, Number.isFinite(rawSoft) ? rawSoft : 25));
  const { run: createdRun, result, httpPort } = await callCore('dispatch', {
    kind, args: dispatchArgs(args), allowEmptyPrompt, waitMs: softWaitSec * 1000,
  });
  if (result !== undefined) return formatResult(result);

  if (softWaitSec === 0 && createdRun) {
    const waitCmd = buildWaitCommand(createdRun.id, httpPort);
    return {
      content: [
        {
          type: 'text',
          text: [
            `[${label} 已转后台运行] run_id=${createdRun.id} | 标题=${createdRun.title}`,
            `请立即使用 run_command 执行以下零轮询等待命令（设 WaitMsBeforeAsync=500），然后结束本轮——任务完成那一刻系统会自动唤醒你并带回完整输出（严禁轮询）：`,
            waitCmd,
          ].join('\n'),
        },
      ],
      structuredContent: {
        async: true,
        status: 'running',
        run: createdRun,
        wait_cmd: waitCmd,
      },
      isError: false,
    };
  }

  const waitCmd = buildWaitCommand(createdRun.id, httpPort);
  return {
    content: [
      {
        type: 'text',
        text: [
          `[${label} 后台持续执行中] run_id=${createdRun.id} | 标题=${createdRun.title}`,
          `已运行超过 ${softWaitSec}s，为彻底避免 MCP 3 分钟硬超时已自动转后台继续执行。`,
          `请立即使用 run_command 执行以下零轮询等待命令（设 WaitMsBeforeAsync=500），然后结束本轮——任务完成那一刻系统会自动唤醒你并带回完整输出（支持一次拼接多个 run_id 并行等待）：`,
          waitCmd,
        ].join('\n'),
      },
    ],
    structuredContent: {
      async: true,
      status: 'running',
      run: createdRun,
      wait_cmd: waitCmd,
    },
    isError: false,
  };
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'open_ai_hub': {
      const snapshot = await callCore('getSnapshot');
      const clis = snapshot.clis;
      const summary = [
        `AI 中台已就绪（本地实时数据服务: ${snapshot.httpUrl}）。`,
        `CLI 状态: Antigravity=就绪, Codex=${clis.codex.found ? '就绪' : '未配置路径'}, DSH=${clis.dsh.found ? '就绪' : '未配置路径'}${snapshot.config.demoMode ? '（演示模式开启）' : ''}。`,
        `累计任务: ${snapshot.metrics.totalRuns}（成功 ${snapshot.metrics.succeeded} / 失败 ${snapshot.metrics.failed} / 运行中 ${snapshot.metrics.running}）。`,
      ].join('\n');
      return {
        content: [{ type: 'text', text: summary }],
        structuredContent: { initialTab: args.tab || 'overview', ...snapshot },
      };
    }

    case 'hub_sync_agent_status': {
      const synced = await callCore('syncAgentStatus', { ...args });
      const runTag = synced.run ? ` | run_id=${synced.run.id} (${synced.runAction})` : '';
      return {
        content: [
          {
            type: 'text',
            text: `已同步氖基米状态: ${synced.agent.status}${synced.agent.current_task ? ` (${synced.agent.current_task})` : ''}${runTag}`,
          },
        ],
        structuredContent: synced,
      };
    }

    case 'hub_create_contract': {
      if (typeof args !== 'object' || Array.isArray(args)) throw new ContractInputError('Contract input must be an object');
      const contract = await callCore('upsertContract', args);
      return {
        content: [{ type: 'text', text: `已保存接口契约 [${contract.id}] ${contract.title} (状态: ${contract.status})` }],
        structuredContent: { contract },
      };
    }

    case 'hub_list_contracts': {
      const contracts = await callCore('listContracts', {
        workspace_id: args.workspace_id,
        kind: args.kind,
        status: args.status,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(contracts) }],
        structuredContent: { contracts },
      };
    }

    case 'dsh_inspect': {
      return runWithSoftWait({
        label: 'DSH 审查',
        args,
        kind: 'dsh_inspect',
        formatResult: (result) => {
          const text = [
            `[DSH 审查 ${result.status.toUpperCase()}] run_id=${result.id} | 耗时 ${(result.duration_ms / 1000).toFixed(1)}s | 检出 ${result.findings_count} 条 | 只读校验=${result.readonly_ok === null ? '未校验' : result.readonly_ok ? '通过' : '⚠️异常'}`,
            '',
            result.output_text || result.error_text || result.summary,
          ].join('\n');
          return {
            content: [{ type: 'text', text }],
            structuredContent: { run: result },
            isError: result.status !== 'succeeded',
          };
        },
      });
    }

    case 'adapter_dispatch': {
      const { adapter_id, mode, prompt, workdir, title, resume_session_id, async, soft_wait_sec, timeout_sec } = args;
      return runWithSoftWait({
        label: typeof adapter_id === 'string' ? adapter_id : 'CLI',
        args: { adapter_id, mode, prompt, workdir, title, resume_session_id, async, soft_wait_sec, timeout_sec },
        kind: 'adapter_run',
        formatResult: (run) => ({
          content: [{ type: 'text', text: run.output_text || run.error_text || run.summary }],
          structuredContent: { run },
          isError: run.status !== 'succeeded',
        }),
      });
    }

    case 'codex_plan_backend':
    case 'codex_exec_backend': {
      const mode = name === 'codex_plan_backend' ? 'plan' : 'exec';
      const label = mode === 'plan' ? 'Codex 后端规划' : 'Codex 后端执行';
      return runWithSoftWait({
        label,
        args,
        kind: `codex_${mode}`,
        formatResult: (result) => {
          const text = [
            `[${label} ${result.status.toUpperCase()}] run_id=${result.id}${result.thread_id ? ` | thread_id=${result.thread_id}` : ''} | 耗时 ${(result.duration_ms / 1000).toFixed(1)}s | Tokens=${result.tokens_in}/${result.tokens_out}`,
            result.diff_stat ? `Git Diff:\n${result.diff_stat}` : '',
            '',
            result.output_text || result.error_text || result.summary,
          ]
            .filter(Boolean)
            .join('\n');
          return {
            content: [{ type: 'text', text }],
            structuredContent: { run: result },
            isError: result.status !== 'succeeded',
          };
        },
      });
    }

    case 'codex_review': {
      return runWithSoftWait({
        label: args.blind_mode ? 'Codex 双盲独立评审' : 'Codex L2 红线终审',
        args,
        kind: 'codex_review',
        allowEmptyPrompt: true,
        formatResult: (result) => {
          const text = [
            `[${args.blind_mode ? 'Codex 双盲独立评审' : 'Codex L2 红线终审'} ${result.status.toUpperCase()}] run_id=${result.id}${result.thread_id ? ` | thread_id=${result.thread_id}` : ''} | 阻断问题=${result.findings_count} | 耗时 ${(result.duration_ms / 1000).toFixed(1)}s | Tokens=${result.tokens_in}/${result.tokens_out}`,
            '',
            result.output_text || result.error_text || result.summary,
          ].join('\n');
          return {
            content: [{ type: 'text', text }],
            structuredContent: { run: result },
            isError: result.status !== 'succeeded',
          };
        },
      });
    }

    case 'hub_get_summary': {
      const snap = await callCore('getSummary');
      const pa = snap.metrics.perAgent || {};
      const lines = [
        '### AI 中台状态摘要',
        ...snap.agents.map((a) => {
          const cnt = pa[a.id]?.totalRuns || 0;
          return `- **${a.name}** (${a.model_label}): ${a.status} · 累计 ${cnt} 次${a.current_task ? ` — ${a.current_task}` : ''}`;
        }),
        `- CLI 健康检查: Codex=${snap.clis.codex.found ? snap.clis.codex.resolvedPath : '未找到'} | DSH=${snap.clis.dsh.found ? snap.clis.dsh.resolvedPath : '未找到'} | 演示模式=${snap.config.demoMode}`,
        `- 累计执行: ${snap.metrics.totalRuns} 次（成功 ${snap.metrics.succeeded}, 失败 ${snap.metrics.failed}, 运行中 ${snap.metrics.running}, DSH 累计发现 ${snap.metrics.totalFindings} 条问题）`,
      ];
      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        structuredContent: snap,
      };
    }

    case 'hub_get_usage': {
      const report = await callCore('getUsage', { window: args.window });
      return {
        content: [{ type: 'text', text: JSON.stringify(report) }],
        structuredContent: report,
      };
    }

    case 'app_get_dashboard_state': {
      const snap = await callCore('getSnapshot');
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: snap,
      };
    }

    case 'app_get_run_logs': {
      const detail = await callCore('getRunDetail', { run_id: args.run_id });
      if (!detail) {
        return {
          content: [{ type: 'text', text: 'Run not found' }],
          structuredContent: { error: 'Run not found' },
          isError: true,
        };
      }
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: detail,
      };
    }

    case 'app_get_contract': {
      const contract = await callCore('getContract', { id: args.id });
      if (!contract) {
        return {
          content: [{ type: 'text', text: `Contract not found: ${args.id}` }],
          structuredContent: { error: `Contract not found: ${args.id}` },
          isError: true,
        };
      }
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: contract,
      };
    }

    case 'app_update_config': {
      const snap = await callCore('updateConfig', { ...args });
      return {
        content: [{ type: 'text', text: 'Configuration updated' }],
        structuredContent: snap,
      };
    }

    case 'app_quick_dispatch': {
      const { snapshot } = await callCore('dispatch', {
        kind: args.kind,
        args: dispatchArgs({ ...args, title: args.title || QUICK_TITLES[args.kind] }),
        source: 'app',
      });
      return {
        content: [{ type: 'text', text: 'dispatched' }],
        structuredContent: { accepted: true, ...snapshot },
      };
    }

    case 'app_kill_run': {
      const resKill = await callCore('killRun', { run_id: args.run_id });
      return {
        content: [{ type: 'text', text: resKill.killed ? 'killed' : 'not running' }],
        structuredContent: resKill,
      };
    }

    case 'app_clear_history': {
      const snapshot = await callCore('clearHistory');
      return {
        content: [{ type: 'text', text: 'cleared' }],
        structuredContent: snapshot,
      };
    }

    case 'app_backfill_usage': {
      const { snapshot, ...result } = await callCore('backfillUsage');
      return {
        content: [{ type: 'text', text: `backfilled ${result.updated}` }],
        structuredContent: { ...result, snapshot, usage7d: snapshot.usage7d },
      };
    }

    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 });
  }
}

function writeMessage(msg) {
  if (closed) return;
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(req) {
  const { id, method, params } = req;
  try {
    if (method === 'initialize') {
      await getCore();
      const clientVersion = params?.protocolVersion;
      return writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSIONS.includes(clientVersion) ? clientVersion : PROTOCOL_VERSIONS.at(-1),
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: { name: 'ai-hub', version: APP_VERSION },
        },
      });
    }

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return;
    }

    if (method === 'ping') {
      return writeMessage({ jsonrpc: '2.0', id, result: {} });
    }

    if (method === 'tools/list') {
      return writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    }

    if (method === 'tools/call') {
      try {
        const result = await handleToolCall(params?.name, params?.arguments || {});
        return writeMessage({ jsonrpc: '2.0', id, result });
      } catch (err) {
        if (!toolErrors.has(err.name) && !toolErrors.has(err.constructor.name)) throw err;
        const structuredContent = { error: err.message };
        if (err.code === 'CONFLICT') structuredContent.code = err.code;
        return writeMessage({
          jsonrpc: '2.0', id,
          result: { content: [{ type: 'text', text: err.message }], structuredContent, isError: true },
        });
      }
    }

    if (method === 'resources/list') {
      return writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: APP_URI,
              name: 'AI 中台实时大屏',
              description: 'Real-time multi-CLI AI Data Hub dashboard for Antigravity, Codex, and DSH.',
              mimeType: 'text/html;profile=mcp-app',
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        },
      });
    }

    if (method === 'resources/read') {
      const uri = params?.uri;
      if (uri !== APP_URI) {
        return writeMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: `Resource not found: ${uri}` },
        });
      }
      const htmlPath = getDashboardHtmlPath();
      if (!htmlPath || !fs.existsSync(htmlPath)) {
        return writeMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: 'Dashboard HTML bundle not found. Run npm run build first.' },
        });
      }
      const html = fs.readFileSync(htmlPath, 'utf8');
      return writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri: APP_URI,
              mimeType: 'text/html;profile=mcp-app',
              text: html,
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        },
      });
    }

    if (id !== undefined) {
      writeMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (id !== undefined) {
      writeMessage({
        jsonrpc: '2.0',
        id,
        error: { code: err.rpcCode ?? (typeof err.code === 'number' ? err.code : -32603), message: err.message || String(err) },
      });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    handleRequest(parsed);
  } catch (err) {
    writeMessage({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: `Parse error: ${err.message}` },
    });
  }
});

function closeClient() {
  closed = true;
  process.stdin.pause();
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);
  void connection?.then((client) => client.close()).catch(() => {});
}

function onSignal() {
  rl.close();
}

rl.once('close', closeClient);
process.once('SIGINT', onSignal);
process.once('SIGTERM', onSignal);
