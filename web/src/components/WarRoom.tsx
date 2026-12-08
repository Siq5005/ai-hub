import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Columns2,
  Compass,
  FolderOpen,
  GitBranch,
  Loader2,
  Radar,
  SendHorizontal,
  ShieldCheck,
  Square,
  Terminal,
  Zap,
} from 'lucide-react';
import { api, formatClock, formatDuration, formatTokens, makeIdempotencyKey } from '../lib/api';
import type {
  AdapterDescriptor,
  AgentJobRecord,
  ConversationDetail,
  ConversationEvent,
  MessageRecord,
  TurnMode,
  WorkspaceRecord,
} from '../lib/types';
import { SafeMarkdown } from './SafeMarkdown';

interface WarRoomProps {
  workspace: WorkspaceRecord | null;
  conversationId: string | null;
  adapters?: AdapterDescriptor[];
  agentDisplay: (id: string) => { icon: string; name: string };
  onInspectRun: (runId: string) => void;
  onPopOutRun: (runId: string) => void;
  onToast: (msg: string) => void;
  onCreateConversation: () => void;
}

const MODE_OPTIONS: Array<{
  id: TurnMode;
  label: string;
  hint: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'exec', label: '代码执行', hint: '调度目标 Agent 编写或修改代码（全适配器语义一致，支持续聊）', icon: Zap },
  { id: 'inspect', label: '只读侦察', hint: '快速只读代码摸底与安全初筛（默认 DSH）', icon: Radar },
  { id: 'plan', label: '方案规划', hint: '只读架构设计与接口规划（默认 Codex）', icon: Compass },
  { id: 'blind_plan', label: '双盲规划', hint: '两个 Agent 隔离独立规划并并排对比结果', icon: Columns2 },
  { id: 'blind_review', label: '双盲评审', hint: '双盲红线审查与安全并发风险排查', icon: ShieldCheck },
];

const FALLBACK_MENTIONS = [
  { token: '@codex', desc: 'Codex（规划 / 编码 / 深度审查）' },
  { token: '@dsh', desc: 'DSH（高速只读代码摸底）' },
  { token: '@claude', desc: 'Claude Code（规划 / 编码 / 续聊）' },
  { token: '@gemini', desc: 'Gemini CLI（规划 / 编码 / 审查）' },
  { token: '@all', desc: '并行派发多 Agent 对比' },
];

function parseMeta(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

function statusStyle(status: string): React.CSSProperties {
  switch (status) {
    case 'running':
    case 'queued':
      return {
        background: 'var(--badge-run-bg)',
        borderColor: 'var(--badge-run-border)',
        color: 'var(--badge-run-fg)',
      };
    case 'succeeded':
      return {
        background: 'var(--badge-ok-bg)',
        borderColor: 'var(--badge-ok-border)',
        color: 'var(--badge-ok-fg)',
      };
    case 'failed':
    case 'timeout':
      return {
        background: 'var(--badge-err-bg)',
        borderColor: 'var(--badge-err-border)',
        color: 'var(--badge-err-fg)',
      };
    case 'cancelled':
      return {
        background: 'var(--badge-warn-bg)',
        borderColor: 'var(--badge-warn-border)',
        color: 'var(--badge-warn-fg)',
      };
    default:
      return {
        background: 'var(--bg-surface-2)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-secondary)',
      };
  }
}

function statusCn(status: string) {
  const map: Record<string, string> = {
    queued: '排队中',
    running: '运行中',
    succeeded: '已完成',
    failed: '失败',
    timeout: '超时',
    cancelled: '已停止',
  };
  return map[status] || status;
}

export function WarRoom({
  workspace,
  conversationId,
  adapters,
  agentDisplay,
  onInspectRun,
  onPopOutRun,
  onToast,
  onCreateConversation,
}: WarRoomProps) {
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<TurnMode>('exec');
  const [resume, setResume] = useState(true);
  const [useWorktree, setUseWorktree] = useState(false);
  const [highRisk, setHighRisk] = useState(false);
  const [sending, setSending] = useState(false);
  const [traceOpen, setTraceOpen] = useState(true);
  const [liveSnippets, setLiveSnippets] = useState<Record<string, string>>({});
  const lastSeqRef = useRef(0);
  const pendingSubmissionRef = useRef<{ signature: string; key: string } | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadConversation = async (id: string) => {
    setLoading(true);
    try {
      const data = await api.getConversation(id);
      setDetail(data);
      lastSeqRef.current = data.lastSeq || 0;
    } catch (err) {
      onToast(err instanceof Error ? err.message : '加载对话失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setDetail(null);
    setLiveSnippets({});
    lastSeqRef.current = 0;
    if (!conversationId) return;

    let closed = false;
    let es: EventSource | null = null;

    loadConversation(conversationId).then(() => {
      if (closed) return;
      es = new EventSource(
        `/api/v3/conversations/${encodeURIComponent(conversationId)}/stream?after_seq=${lastSeqRef.current}`
      );
      es.addEventListener('conversation_event', (evt) => {
        try {
          const ev = JSON.parse((evt as MessageEvent).data) as ConversationEvent;
          if (ev.seq <= lastSeqRef.current) return;
          lastSeqRef.current = ev.seq;
          const payload = parseMeta(ev.payload_json);
          if (ev.type === 'log.append' && ev.job_id && typeof payload.line === 'string') {
            setLiveSnippets((prev) => ({ ...prev, [ev.job_id]: String(payload.line).slice(0, 140) }));
          } else if (ev.type === 'job.state' || ev.type === 'message.final' || ev.type === 'usage.reported') {
            loadConversation(conversationId);
          }
        } catch {
          // ignore
        }
      });
    });

    return () => {
      closed = true;
      es?.close();
    };
  }, [conversationId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [detail?.messages.length, detail?.jobs.length]);

  const dynamicMentions = useMemo(() => {
    const cliAdapters = (adapters || []).filter((a) => a.kind === 'cli' && a.enabled !== false);
    if (cliAdapters.length === 0) return FALLBACK_MENTIONS;
    const list = cliAdapters.map((a) => ({
      token: `@${a.id}`,
      desc: `${a.name || a.modelLabel || a.id}${a.found ? '' : '（未检测到/演示）'}`,
    }));
    list.push({ token: '@all', desc: '同时派发多 Agent 并行对比' });
    return list;
  }, [adapters]);

  const mentionPlaceholder = useMemo(() => {
    const tokens = dynamicMentions.slice(0, 5).map((m) => m.token).join(' / ');
    return `输入指令，使用 ${tokens} 指定 Agent（⌘ + Enter 发送）...`;
  }, [dynamicMentions]);

  const showMentions = useMemo(() => {
    const match = prompt.match(/(?:^|\s)@([a-zA-Z0-9_-]*)$/);
    if (!match) return [];
    const prefix = `@${match[1].toLowerCase()}`;
    return dynamicMentions.filter((m) => m.token.startsWith(prefix));
  }, [prompt, dynamicMentions]);

  const insertMention = (token: string) => {
    setPrompt((prev) => prev.replace(/(^|\s)@[a-zA-Z0-9_-]*$/, `$1${token} `));
  };

  const conversationReady = Boolean(
    workspace &&
      conversationId &&
      detail &&
      detail.conversation.id === conversationId &&
      detail.conversation.workspace_id === workspace.id
  );

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!conversationReady || !conversationId || !prompt.trim() || sending) return;
    setSending(true);
    const submittedText = prompt.trim();
    const signature = JSON.stringify({
      conversationId,
      prompt: submittedText,
      mode,
      resume,
      useWorktree,
      highRisk,
    });
    if (!pendingSubmissionRef.current || pendingSubmissionRef.current.signature !== signature) {
      pendingSubmissionRef.current = { signature, key: makeIdempotencyKey() };
    }
    const idempotencyKey = pendingSubmissionRef.current.key;
    try {
      await api.submitTurn(conversationId, {
        prompt: submittedText,
        idempotency_key: idempotencyKey,
        mode,
        resume,
        use_worktree: useWorktree,
        high_risk: highRisk,
      });
      pendingSubmissionRef.current = null;
      setPrompt('');
      await loadConversation(conversationId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '发送失败（重试将自动复用同一幂等键）');
    } finally {
      setSending(false);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      await api.cancelJob(jobId);
      onToast('已发送停止信号');
      if (conversationId) await loadConversation(conversationId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '停止失败');
    }
  };

  const jobsByTurn = useMemo(() => {
    const map = new Map<string, AgentJobRecord[]>();
    for (const j of detail?.jobs || []) {
      const list = map.get(j.turn_id) || [];
      list.push(j);
      map.set(j.turn_id, list);
    }
    return map;
  }, [detail?.jobs]);

  const messagesByTurn = useMemo(() => {
    const map = new Map<string, MessageRecord[]>();
    for (const m of detail?.messages || []) {
      const list = map.get(m.turn_id) || [];
      list.push(m);
      map.set(m.turn_id, list);
    }
    return map;
  }, [detail?.messages]);

  const traceSummary = useMemo(() => {
    const allJobs = detail?.jobs || [];
    const runningJobs = allJobs.filter((j) => j.status === 'running' || j.status === 'queued');
    const succeededJobs = allJobs.filter((j) => j.status === 'succeeded');
    const latestJob = allJobs[allJobs.length - 1];
    const activeLabel =
      runningJobs.length > 0
        ? runningJobs.map((j) => agentDisplay(j.agent_id).name).join(' + ')
        : latestJob
          ? `${agentDisplay(latestJob.agent_id).name}（${statusCn(latestJob.status)}）`
          : '待命';
    const currentModeLabel = MODE_OPTIONS.find((m) => m.id === mode)?.label || mode;
    const sessionCount = detail?.sessions?.length || 0;
    const lastElapsed =
      latestJob?.started_at && latestJob?.finished_at
        ? formatDuration(latestJob.finished_at - latestJob.started_at)
        : latestJob?.started_at
          ? formatDuration(Date.now() - latestJob.started_at)
          : '—';
    return {
      activeLabel,
      runningCount: runningJobs.length,
      currentModeLabel,
      sessionLabel: sessionCount > 0 ? `已绑定 ${sessionCount} 条续聊` : resume ? '首轮自动建立' : '单轮无状态',
      jobProgress: `${succeededJobs.length} / ${allJobs.length} 完成`,
      lastElapsed,
    };
  }, [detail?.jobs, detail?.sessions, mode, resume, agentDisplay]);

  if (!workspace) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="ui-card flex h-12 w-12 items-center justify-center rounded-2xl text-[var(--accent-text)]">
          <FolderOpen className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
            添加项目目录以开始协作
          </h2>
          <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
            在左侧「项目目录」中添加本地代码仓库，即可在统一窗口内调度多个 CLI Agent、执行双盲对比，并随时拆出子过程窗口。
          </p>
        </div>
      </div>
    );
  }

  if (!conversationId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="ui-card max-w-md rounded-2xl px-8 py-7">
          <div className="text-[11px] font-medium text-[var(--accent-text)]">项目已就绪</div>
          <h2 className="mt-1 text-base font-semibold text-[var(--text-primary)]">{workspace.name}</h2>
          <p className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">{workspace.root_path}</p>
          <button
            type="button"
            onClick={onCreateConversation}
            className="ui-btn ui-btn-primary mt-5 inline-flex items-center gap-1.5 rounded-xl px-5 py-2 text-xs font-semibold"
          >
            <Zap className="h-3.5 w-3.5" />
            新建协作对话
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* Workspace Chat Header */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-pane-header)] px-5 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
              {detail?.conversation.title || '加载中...'}
            </h2>
            {detail?.sessions && detail.sessions.length > 0 && (
              <span
                className="rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
                style={{
                  background: 'var(--badge-ok-bg)',
                  borderColor: 'var(--badge-ok-border)',
                  color: 'var(--badge-ok-fg)',
                }}
              >
                {detail.sessions.length} 条续聊链路
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <GitBranch className="h-3 w-3 shrink-0" />
            <span className="truncate font-mono">{workspace.root_path}</span>
          </div>
        </div>

        <button
          type="button"
          aria-pressed={traceOpen}
          onClick={() => setTraceOpen((v) => !v)}
          className={`ui-btn inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-medium ${
            traceOpen
              ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
          }`}
        >
          <Activity className="h-3.5 w-3.5" />
          Agent 追踪
        </button>
      </div>

      {/* Collapsible Agent Trace Strip (inspired by Zhiban Workbench Drawer) */}
      {traceOpen && (
        <div className="ui-trace-drawer grid shrink-0 grid-cols-2 gap-2 px-4 py-2.5 sm:grid-cols-5">
          <div className="ui-trace-cell rounded-xl px-2.5 py-1.5">
            <span className="block text-[10px]" style={{ color: 'var(--trace-k)' }}>
              当前模式
            </span>
            <span className="mt-0.5 block truncate font-mono text-[11.5px] font-semibold">
              {traceSummary.currentModeLabel}
            </span>
          </div>
          <div className="ui-trace-cell rounded-xl px-2.5 py-1.5">
            <span className="block text-[10px]" style={{ color: 'var(--trace-k)' }}>
              活跃 Agent
            </span>
            <span
              className="mt-0.5 block truncate font-mono text-[11.5px] font-semibold"
              style={traceSummary.runningCount > 0 ? { color: '#38bdf8' } : undefined}
            >
              {traceSummary.activeLabel}
            </span>
          </div>
          <div className="ui-trace-cell rounded-xl px-2.5 py-1.5">
            <span className="block text-[10px]" style={{ color: 'var(--trace-k)' }}>
              续聊上下文
            </span>
            <span className="mt-0.5 block truncate font-mono text-[11.5px] font-semibold" style={{ color: '#4ade80' }}>
              {traceSummary.sessionLabel}
            </span>
          </div>
          <div className="ui-trace-cell rounded-xl px-2.5 py-1.5">
            <span className="block text-[10px]" style={{ color: 'var(--trace-k)' }}>
              子任务进度
            </span>
            <span className="mt-0.5 block truncate font-mono text-[11.5px] font-semibold tabular-nums">
              {traceSummary.jobProgress}
            </span>
          </div>
          <div className="ui-trace-cell hidden rounded-xl px-2.5 py-1.5 sm:block">
            <span className="block text-[10px]" style={{ color: 'var(--trace-k)' }}>
              最近耗时
            </span>
            <span className="mt-0.5 block truncate font-mono text-[11.5px] font-semibold tabular-nums">
              {traceSummary.lastElapsed}
            </span>
          </div>
        </div>
      )}

      {/* Unified Conversation Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        {loading && !detail ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            正在同步对话记录...
          </div>
        ) : (detail?.turns || []).length === 0 ? (
          <div className="ui-card mx-auto mt-10 max-w-xl rounded-2xl p-6">
            <div className="text-[11px] font-semibold text-[var(--accent-text)]">统一多 Agent 协作窗口</div>
            <div className="mt-1 text-[15px] font-semibold text-[var(--text-primary)]">
              输入需求，或使用 @ 指定 Agent 协同处理
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              最终结论默认汇总在此窗口；点击任意子任务卡片即可在右侧展开实时终端日志，或弹出独立子窗口查看完整过程。
            </p>
            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
              {[
                { tag: '只读侦察', text: '@dsh 摸底当前仓库核心结构与风险', m: 'inspect' as TurnMode },
                { tag: '双盲规划', text: '给出下一步模块重构与接口方案', m: 'blind_plan' as TurnMode },
                { tag: '双盲评审', text: '@codex 审查当前改动的安全与并发隐患', m: 'blind_review' as TurnMode },
              ].map((sample, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setPrompt(sample.text);
                    setMode(sample.m);
                  }}
                  className="ui-btn ui-hover-surface flex flex-col items-start rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3 text-left"
                >
                  <span className="text-[10.5px] font-semibold text-[var(--accent-text)]">{sample.tag}</span>
                  <span className="mt-1 text-[12px] leading-snug text-[var(--text-primary)]">{sample.text}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-4xl space-y-5">
            {(detail?.turns || []).map((turn) => {
              const turnMsgs = messagesByTurn.get(turn.id) || [];
              const turnJobs = jobsByTurn.get(turn.id) || [];
              const userMsg = turnMsgs.find((m) => m.role === 'user');
              const replyMsgs = turnMsgs.filter((m) => m.role !== 'user');

              return (
                <div key={turn.id} className="space-y-3">
                  {/* User Bubble */}
                  <div className="flex justify-end">
                    <div
                      className="max-w-[82%] rounded-2xl rounded-tr-md border px-4 py-3 text-[13.5px] leading-relaxed shadow-xs"
                      style={{
                        background: 'var(--bg-user-bubble)',
                        color: 'var(--fg-user-bubble)',
                        borderColor: 'var(--border-user-bubble)',
                      }}
                    >
                      <div className="mb-1 flex items-center justify-end gap-2 text-[10.5px] opacity-70 tabular-nums">
                        <span>
                          #{turn.seq} · {formatClock(turn.created_at)}
                        </span>
                      </div>
                      <div className="whitespace-pre-wrap break-words">
                        {userMsg?.content || turn.user_prompt}
                      </div>
                    </div>
                  </div>

                  {/* Sub-Agent Process Cards */}
                  {turnJobs.length > 0 && (
                    <div className={`grid gap-2.5 ${turnJobs.length > 1 ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'}`}>
                      {turnJobs.map((job) => {
                        const disp = agentDisplay(job.agent_id);
                        const running = job.status === 'running' || job.status === 'queued';
                        const elapsed =
                          job.started_at && job.finished_at
                            ? job.finished_at - job.started_at
                            : job.started_at
                              ? Date.now() - job.started_at
                              : 0;
                        return (
                          <div
                            key={job.id}
                            className="ui-card ui-hover-border rounded-2xl p-3.5"
                            style={running ? { borderColor: 'var(--badge-run-border)' } : undefined}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="shrink-0 text-sm">{disp.icon}</span>
                                <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-[var(--text-primary)]">
                                  {disp.name}
                                </span>
                                <span
                                  className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium"
                                  style={statusStyle(job.status)}
                                >
                                  {running && <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-live-dot" />}
                                  {statusCn(job.status)}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                {running && (
                                  <button
                                    type="button"
                                    onClick={() => handleCancelJob(job.id)}
                                    className="ui-btn inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium"
                                    style={{
                                      background: 'var(--badge-err-bg)',
                                      borderColor: 'var(--badge-err-border)',
                                      color: 'var(--badge-err-fg)',
                                    }}
                                  >
                                    <Square className="h-2.5 w-2.5 fill-current" />
                                    停止
                                  </button>
                                )}
                                {job.run_id && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => onInspectRun(job.run_id!)}
                                      className="ui-btn ui-hover-surface inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)]"
                                    >
                                      <Terminal className="h-3 w-3" />
                                      过程
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onPopOutRun(job.run_id!)}
                                      title="弹出独立过程窗口"
                                      className="ui-btn ui-hover-surface inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-1 text-[var(--text-secondary)]"
                                    >
                                      <ArrowUpRight className="h-3 w-3" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                            <div className="mt-2 flex items-center justify-between gap-2 text-[11.5px] text-[var(--text-secondary)]">
                              <span className="truncate font-mono text-[11px]">
                                {running
                                  ? liveSnippets[job.id] || '正在执行，点击「过程」查看实时输出'
                                  : job.summary || (job.process_cleared ? '过程日志已清理' : '执行完成')}
                              </span>
                              <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                                <span className="rounded-md bg-[var(--bg-surface-2)] px-1.5 py-0.5">
                                  {job.action}
                                </span>
                                {formatDuration(elapsed)}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Assistant & Double-Blind Comparison Cards */}
                  {replyMsgs.map((msg) => {
                    if (msg.role === 'blind_compare') {
                      const meta = parseMeta(msg.metadata_json);
                      const results = Array.isArray(meta.results)
                        ? (meta.results as Array<{
                            agent_id: string;
                            job_id?: string;
                            run_id?: string;
                            status?: string;
                            summary?: string;
                            content?: string;
                            output_text?: string;
                            tokens?: { input?: number; output?: number };
                            tokens_in?: number | null;
                            tokens_out?: number | null;
                          }>)
                        : [];
                      return (
                        <div key={msg.id} className="ui-card overflow-hidden rounded-2xl">
                          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-4 py-2.5">
                            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                              <Columns2 className="h-4 w-4 text-[var(--accent-text)]" />
                              双盲独立方案对比
                            </div>
                            <span className="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                              {formatClock(msg.created_at)}
                            </span>
                          </div>
                          <div className="p-4">
                            {results.length > 0 ? (
                              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                                {results.map((r, idx) => {
                                  const disp = agentDisplay(r.agent_id);
                                  const tin = r.tokens?.input ?? r.tokens_in ?? 0;
                                  const tout = r.tokens?.output ?? r.tokens_out ?? 0;
                                  const totalTok = (tin || 0) + (tout || 0);
                                  return (
                                    <div
                                      key={r.job_id || idx}
                                      className="flex flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-3.5"
                                    >
                                      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                                        <span className="text-xs font-semibold text-[var(--text-primary)]">
                                          {disp.icon} {disp.name}
                                        </span>
                                        <div className="flex items-center gap-1.5">
                                          {totalTok > 0 && (
                                            <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--accent-text)] tabular-nums">
                                              {formatTokens(totalTok)} tok
                                            </span>
                                          )}
                                          {r.run_id && (
                                            <button
                                              type="button"
                                              onClick={() => onInspectRun(r.run_id!)}
                                              className="ui-btn ui-hover-surface rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)]"
                                            >
                                              查看过程
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                      <div className="max-h-96 overflow-y-auto pr-1">
                                        <SafeMarkdown
                                          content={r.content || r.output_text || r.summary || '（无文本输出）'}
                                        />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <SafeMarkdown content={msg.content} />
                            )}
                          </div>
                        </div>
                      );
                    }

                    const disp = agentDisplay(msg.agent_id || 'codex');
                    return (
                      <div key={msg.id} className="ui-card rounded-2xl px-4 py-3.5">
                        <div className="mb-2 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
                          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                            <span>{disp.icon}</span>
                            <span>{disp.name}</span>
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                            {msg.run_id && (
                              <button
                                type="button"
                                onClick={() => onInspectRun(msg.run_id)}
                                className="ui-btn rounded-lg px-2 py-0.5 font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)]"
                              >
                                查看过程
                              </button>
                            )}
                            <span className="font-mono tabular-nums">{formatClock(msg.created_at)}</span>
                          </div>
                        </div>
                        <SafeMarkdown content={msg.content} />
                      </div>
                    );
                  })}
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Clean Native Composer */}
      <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-pane-header)] p-3.5">
        <div className="mx-auto max-w-4xl">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {MODE_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    title={opt.hint}
                    onClick={() => setMode(opt.id)}
                    className={`ui-btn inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-medium ${
                      active
                        ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-3 text-[11.5px] text-[var(--text-secondary)]">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={resume}
                  onChange={(e) => setResume(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--accent-solid)]"
                />
                续聊上下文
              </label>
              {(mode === 'chat' || mode === 'exec') && (
                <label className="inline-flex cursor-pointer items-center gap-1.5" title="仅 Codex 执行模式支持独立 git worktree">
                  <input
                    type="checkbox"
                    checked={useWorktree}
                    onChange={(e) => setUseWorktree(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent-solid)]"
                  />
                  Codex Worktree
                </label>
              )}
              {mode === 'blind_review' && (
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={highRisk}
                    onChange={(e) => setHighRisk(e.target.checked)}
                    className="h-3.5 w-3.5 accent-rose-500"
                  />
                  高危红线
                </label>
              )}
            </div>
          </div>

          <form onSubmit={handleSend} className="relative">
            {showMentions.length > 0 && (
              <div className="ui-pane ui-popover absolute bottom-full left-0 z-20 mb-2 w-80 overflow-hidden rounded-xl">
                {showMentions.map((m) => (
                  <button
                    key={m.token}
                    type="button"
                    onClick={() => insertMention(m.token)}
                    className="ui-btn ui-hover-surface flex w-full items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-left text-xs last:border-b-0"
                  >
                    <span className="font-mono font-semibold text-[var(--accent-text)]">{m.token}</span>
                    <span className="text-[11px] text-[var(--text-secondary)]">{m.desc}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-end gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-input)] p-2 focus-within:border-[var(--accent-solid)]">
              <textarea
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder={mentionPlaceholder}
                className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-2.5 py-1.5 text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || !prompt.trim() || !conversationReady}
                className="ui-btn ui-btn-primary inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-4 text-xs font-semibold disabled:opacity-40"
              >
                {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <SendHorizontal className="h-3.5 w-3.5" />}
                发送
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
