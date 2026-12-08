import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  ExternalLink,
  GitBranch,
  Layers,
  Loader2,
  Scale,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  User,
} from 'lucide-react';
import { api, formatClock, formatDuration, formatTokens, makeIdempotencyKey } from '../lib/api';
import type {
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
  agentDisplay: (id: string) => { icon: string; name: string };
  onInspectRun: (runId: string) => void;
  onPopOutRun: (runId: string) => void;
  onToast: (msg: string) => void;
  onCreateConversation: () => void;
}

const MODE_OPTIONS: Array<{ id: TurnMode; label: string; hint: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'chat', label: '对话/执行', hint: '默认调用主执行 Agent 并保留跨轮续聊', icon: Sparkles },
  { id: 'inspect', label: '只读侦察', hint: '轻量 L1 代码摸底（默认 @dsh）', icon: Search },
  { id: 'plan', label: '架构规划', hint: '只读规划方案（默认 @codex）', icon: Layers },
  { id: 'blind_plan', label: '双盲规划', hint: '并行盲派 Codex + DSH 并排对比', icon: Scale },
  { id: 'blind_review', label: '双盲评审', hint: '并行红线终审与对比报告', icon: ShieldAlert },
];

const MENTIONS = [
  { token: '@codex', desc: '指定 Codex CLI（规划 / 执行 / L2 评审）' },
  { token: '@dsh', desc: '指定 DSH CLI（快速 L1 只读侦察）' },
  { token: '@all', desc: '同时派发 Codex + DSH 并行对比' },
];

function parseMeta(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

function jobBadgeTone(status: string) {
  switch (status) {
    case 'running':
    case 'queued':
      return 'border-sky-400/30 bg-sky-500/15 text-sky-300';
    case 'succeeded':
      return 'border-emerald-400/30 bg-emerald-500/15 text-emerald-300';
    case 'failed':
    case 'timeout':
      return 'border-rose-400/30 bg-rose-500/15 text-rose-300';
    case 'cancelled':
      return 'border-amber-400/30 bg-amber-500/15 text-amber-300';
    default:
      return 'border-white/10 bg-white/5 text-zinc-300';
  }
}

export function WarRoom({
  workspace,
  conversationId,
  agentDisplay,
  onInspectRun,
  onPopOutRun,
  onToast,
  onCreateConversation,
}: WarRoomProps) {
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<TurnMode>('chat');
  const [resume, setResume] = useState(true);
  const [useWorktree, setUseWorktree] = useState(false);
  const [highRisk, setHighRisk] = useState(false);
  const [sending, setSending] = useState(false);
  const [liveSnippets, setLiveSnippets] = useState<Record<string, string>>({});
  const lastSeqRef = useRef(0);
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

  const showMentions = useMemo(() => {
    const match = prompt.match(/(?:^|\s)@([a-zA-Z]*)$/);
    if (!match) return [];
    const prefix = `@${match[1].toLowerCase()}`;
    return MENTIONS.filter((m) => m.token.startsWith(prefix));
  }, [prompt]);

  const insertMention = (token: string) => {
    setPrompt((prev) => prev.replace(/(^|\s)@[a-zA-Z]*$/, `$1${token} `));
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!conversationId || !prompt.trim() || sending) return;
    setSending(true);
    const idempotencyKey = makeIdempotencyKey();
    const submittedText = prompt.trim();
    try {
      await api.submitTurn(conversationId, {
        prompt: submittedText,
        idempotency_key: idempotencyKey,
        mode,
        resume,
        use_worktree: useWorktree,
        high_risk: highRisk,
      });
      setPrompt('');
      await loadConversation(conversationId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '发送失败');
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

  if (!workspace) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.08] bg-white/[0.03] text-sky-400">
          <Bot className="h-6 w-6" />
        </div>
        <h2 className="text-base font-semibold text-zinc-100">欢迎来到 AI Hub 多 Agent 作战室</h2>
        <p className="max-w-sm text-xs leading-relaxed text-zinc-400">
          先在左侧添加一个本地项目目录作为工作区，即可在一个统一对话窗口里同时调度 Codex、DSH 等多个 CLI，并随时弹出子代理实时过程窗口。
        </p>
      </div>
    );
  }

  if (!conversationId) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-400/20 bg-sky-500/10 text-sky-400">
          <Sparkles className="h-6 w-6" />
        </div>
        <div>
          <h2 className="text-base font-semibold text-zinc-100">{workspace.name}</h2>
          <p className="mt-1 font-mono text-xs text-zinc-500">{workspace.root_path}</p>
        </div>
        <button
          type="button"
          onClick={onCreateConversation}
          className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
        >
          <Sparkles className="h-3.5 w-3.5" />
          新建作战室对话
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* War Room Header */}
      <div className="flex items-center justify-between gap-3 border-b border-white/[0.07] bg-[#0c0f16]/90 px-5 py-3 backdrop-blur">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-semibold text-zinc-100">
              {detail?.conversation.title || '加载中...'}
            </h2>
            {detail?.sessions && detail.sessions.length > 0 && (
              <span className="rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                已绑定 {detail.sessions.length} 条续聊上下文
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-zinc-500">
            <GitBranch className="h-3 w-3 text-sky-400/80" />
            <span className="truncate font-mono">{workspace.root_path}</span>
          </div>
        </div>
      </div>

      {/* Unified Eta-style Conversation Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        {loading && !detail ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            正在恢复作战室会话...
          </div>
        ) : (detail?.turns || []).length === 0 ? (
          <div className="mx-auto mt-12 max-w-lg rounded-2xl border border-white/[0.07] bg-[#10141f] p-6 text-center">
            <div className="text-sm font-semibold text-zinc-100">准备就绪 · 输入任务或使用 @ 点名 Agent</div>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              所有结果默认汇聚在此对话流中；每个子任务卡片都可以一键展开右侧分屏过程，或弹出独立子窗口实时围观思考与日志。
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {[
                { text: '@dsh 帮我只读摸底当前仓库的核心目录、架构和潜在风险', m: 'inspect' as TurnMode },
                { text: '请给出下一步模块重构方案与接口设计', m: 'blind_plan' as TurnMode },
                { text: '@codex 检查当前改动是否存在安全与并发隐患', m: 'blind_review' as TurnMode },
              ].map((sample, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setPrompt(sample.text);
                    setMode(sample.m);
                  }}
                  className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-left text-[11px] text-zinc-300 transition hover:border-sky-400/40 hover:bg-sky-500/10"
                >
                  {sample.text}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-4xl space-y-6">
            {(detail?.turns || []).map((turn) => {
              const turnMsgs = messagesByTurn.get(turn.id) || [];
              const turnJobs = jobsByTurn.get(turn.id) || [];
              const userMsg = turnMsgs.find((m) => m.role === 'user');
              const replyMsgs = turnMsgs.filter((m) => m.role !== 'user');

              return (
                <div key={turn.id} className="space-y-3">
                  {/* User Message */}
                  <div className="flex justify-end">
                    <div className="max-w-[85%] rounded-2xl rounded-tr-sm border border-sky-400/25 bg-sky-500/[0.11] px-4 py-3 text-[13px] leading-relaxed text-zinc-100 shadow-sm">
                      <div className="mb-1 flex items-center justify-end gap-2 text-[10.5px] text-sky-300/80">
                        <span className="tabular-nums">#{turn.seq} · {formatClock(turn.created_at)}</span>
                        <User className="h-3 w-3" />
                      </div>
                      <div className="whitespace-pre-wrap break-words">
                        {userMsg?.content || turn.user_prompt}
                      </div>
                    </div>
                  </div>

                  {/* Sub-Agent Process Cards (Expandable to right panel or independent /runs/:id window) */}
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
                            className="group rounded-xl border border-white/[0.08] bg-[#10141f] p-3 transition hover:border-sky-400/30"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="shrink-0 text-sm">{disp.icon}</span>
                                <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-zinc-100">{disp.name}</span>
                                <span
                                  className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${jobBadgeTone(job.status)}`}
                                >
                                  {running && <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-live-dot" />}
                                  {job.status}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                {running && (
                                  <button
                                    type="button"
                                    onClick={() => handleCancelJob(job.id)}
                                    className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10.5px] text-rose-300 hover:bg-rose-500/20"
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
                                      className="inline-flex items-center gap-1 rounded-md border border-white/[0.09] bg-white/[0.04] px-2 py-0.5 text-[10.5px] text-zinc-200 transition hover:border-sky-400/40 hover:bg-sky-500/15 hover:text-sky-200"
                                    >
                                      <Terminal className="h-3 w-3" />
                                      过程
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onPopOutRun(job.run_id!)}
                                      title="在独立子窗口打开此子代理过程"
                                      className="inline-flex items-center rounded-md border border-white/[0.08] bg-white/[0.03] p-1 text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-100"
                                    >
                                      <ExternalLink className="h-3 w-3" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                              <span className="truncate font-mono">
                                {running
                                  ? liveSnippets[job.id] || '子代理正在执行，点击「过程」或「子窗口」实时查看...'
                                  : job.summary || (job.process_cleared ? '过程日志已归档清理' : '已完成')}
                              </span>
                              <span className="inline-flex shrink-0 items-center gap-1.5 text-[10.5px] text-zinc-500 tabular-nums">
                                <span className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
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

                  {/* Assistant / Blind Compare Result Messages */}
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
                        <div
                          key={msg.id}
                          className="rounded-2xl border border-indigo-400/25 bg-[#101422] p-4 shadow-sm"
                        >
                          <div className="mb-3 flex items-center justify-between">
                            <div className="flex items-center gap-2 text-xs font-semibold text-indigo-200">
                              <Scale className="h-4 w-4 text-indigo-400" />
                              双盲独立结果并排对比
                            </div>
                            <span className="text-[11px] text-zinc-500 tabular-nums">{formatClock(msg.created_at)}</span>
                          </div>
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
                                    className="flex flex-col rounded-xl border border-white/[0.07] bg-[#0b0e16] p-3"
                                  >
                                    <div className="mb-2 flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
                                      <span className="text-xs font-semibold text-zinc-100">
                                        {disp.icon} {disp.name}
                                      </span>
                                      <div className="flex items-center gap-1.5">
                                        {totalTok > 0 && (
                                          <span className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-sky-300 tabular-nums">
                                            {formatTokens(totalTok)} tok
                                          </span>
                                        )}
                                        {r.run_id && (
                                          <button
                                            type="button"
                                            onClick={() => onInspectRun(r.run_id!)}
                                            className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-white/[0.12]"
                                          >
                                            详情
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    <div className="max-h-96 overflow-y-auto">
                                      <SafeMarkdown content={r.content || r.output_text || r.summary || '（无文本输出）'} />
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <SafeMarkdown content={msg.content} />
                          )}
                        </div>
                      );
                    }

                    const disp = agentDisplay(msg.agent_id || 'codex');
                    return (
                      <div
                        key={msg.id}
                        className="rounded-2xl border border-white/[0.07] bg-[#10141e] px-4 py-3.5 shadow-sm"
                      >
                        <div className="mb-2 flex items-center justify-between gap-2 border-b border-white/[0.05] pb-2">
                          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-200">
                            <span>{disp.icon}</span>
                            <span>{disp.name}</span>
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                            {msg.run_id && (
                              <button
                                type="button"
                                onClick={() => onInspectRun(msg.run_id)}
                                className="rounded px-1.5 py-0.5 text-sky-400 hover:bg-sky-500/10"
                              >
                                查看执行过程
                              </button>
                            )}
                            <span className="tabular-nums">{formatClock(msg.created_at)}</span>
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

      {/* War Room Composer */}
      <div className="border-t border-white/[0.07] bg-[#0c0f16] p-3.5">
        <div className="mx-auto max-w-4xl">
          {/* Mode selector pills */}
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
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
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition ${
                      active
                        ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/35'
                        : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-3 text-[11px] text-zinc-400">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={resume}
                  onChange={(e) => setResume(e.target.checked)}
                  className="h-3.5 w-3.5 accent-sky-500"
                />
                自动续聊
              </label>
              {mode === 'chat' && (
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={useWorktree}
                    onChange={(e) => setUseWorktree(e.target.checked)}
                    className="h-3.5 w-3.5 accent-sky-500"
                  />
                  Worktree 隔离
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
            {/* @mention popover */}
            {showMentions.length > 0 && (
              <div className="absolute bottom-full left-0 z-20 mb-2 w-72 overflow-hidden rounded-xl border border-white/[0.1] bg-[#141925] shadow-xl">
                {showMentions.map((m) => (
                  <button
                    key={m.token}
                    type="button"
                    onClick={() => insertMention(m.token)}
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-xs transition hover:bg-sky-500/15"
                  >
                    <span className="font-mono font-semibold text-sky-300">{m.token}</span>
                    <span className="text-[11px] text-zinc-400">{m.desc}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-end gap-2 rounded-2xl border border-white/[0.1] bg-[#090b10] p-2 focus-within:border-sky-400/50 focus-within:ring-2 focus-within:ring-sky-500/15">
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
                placeholder="输入指令，使用 @codex / @dsh / @all 指定执行方（⌘ + Enter 发送）..."
                className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[13px] text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || !prompt.trim()}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-40"
              >
                {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                派发
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
