import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Columns2,
  Compass,
  Crosshair,
  GitBranch,
  Loader2,
  Radar,
  SendHorizontal,
  ShieldAlert,
  Square,
  TerminalSquare,
  User,
  Zap,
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

const MODE_OPTIONS: Array<{
  id: TurnMode;
  label: string;
  code: string;
  hint: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'chat', label: '直接执行', code: 'EXEC', hint: '调度主干员编写/修改代码并保留跨轮续聊', icon: Zap },
  { id: 'inspect', label: '战术侦察', code: 'SCOUT', hint: '快速只读代码摸底与安全初筛（默认 DSH）', icon: Radar },
  { id: 'plan', label: '方案推演', code: 'PLAN', hint: '只读架构设计与接口规划（默认 Codex）', icon: Compass },
  { id: 'blind_plan', label: '双盲推演', code: 'BLIND', hint: '双干员隔离独立规划并并排对比结论', icon: Columns2 },
  { id: 'blind_review', label: '红线审校', code: 'AUDIT', hint: '双盲阻断级代码终审与风险排查', icon: ShieldAlert },
];

const MENTIONS = [
  { token: '@codex', desc: '指派 Codex 干员（架构规划 / 编码 / L2 审校）' },
  { token: '@dsh', desc: '指派 DSH 干员（高速 L1 只读侦察）' },
  { token: '@all', desc: '同时派发双干员并行推演对比' },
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
      return 'border-cyan-400/35 bg-cyan-500/10 text-cyan-300';
    case 'succeeded':
      return 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300';
    case 'failed':
    case 'timeout':
      return 'border-rose-500/35 bg-rose-500/10 text-rose-300';
    case 'cancelled':
      return 'border-[#F4B400]/40 bg-[#F4B400]/10 text-[#F4B400]';
    default:
      return 'border-white/10 bg-white/[0.04] text-zinc-400';
  }
}

function statusCn(status: string) {
  const map: Record<string, string> = {
    queued: '待命',
    running: '执行中',
    succeeded: '完成',
    failed: '异常',
    timeout: '超时',
    cancelled: '已中止',
  };
  return map[status] || status;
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
      onToast(err instanceof Error ? err.message : '加载作战终端失败');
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
      onToast(err instanceof Error ? err.message : '指令下达失败');
    } finally {
      setSending(false);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      await api.cancelJob(jobId);
      onToast('已下发中止信号');
      if (conversationId) await loadConversation(conversationId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : '中止失败');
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
      <div className="prts-grid-bg flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="prts-chamfer flex h-12 w-12 items-center justify-center border border-[#F4B400]/40 bg-[#141417] text-[#F4B400]">
          <Crosshair className="h-6 w-6" />
        </div>
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-zinc-500">
            PRTS // STANDBY
          </div>
          <h2 className="mt-1 text-base font-bold tracking-tight text-zinc-100">接入项目目录以启动作战终端</h2>
          <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-zinc-400">
            在左侧「部署目录」接入本地代码仓库，即可在一个统一终端中调度多名 CLI 干员、并行双盲推演，并随时拉起独立子代理过程窗口。
          </p>
        </div>
      </div>
    );
  }

  if (!conversationId) {
    return (
      <div className="prts-grid-bg flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="prts-frame border border-white/[0.1] bg-[#0e0e10] px-8 py-7">
          <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#F4B400]">
            SECTOR READY
          </div>
          <h2 className="mt-1.5 text-base font-bold text-zinc-100">{workspace.name}</h2>
          <p className="mt-1 font-mono text-[11px] text-zinc-500">{workspace.root_path}</p>
          <button
            type="button"
            onClick={onCreateConversation}
            className="prts-btn prts-chamfer mt-5 inline-flex items-center gap-2 bg-[#F4B400] px-5 py-2 text-xs font-bold uppercase tracking-[0.12em] text-black hover:bg-[#fbbf24]"
          >
            <Zap className="h-3.5 w-3.5" />
            开启新作战会话
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-[#080809]">
      {/* Tactical Header */}
      <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0e0e10] px-5 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span className="h-2 w-2 shrink-0 bg-[#F4B400]" />
            <h2 className="truncate text-sm font-bold tracking-tight text-zinc-100">
              {detail?.conversation.title || 'LINKING...'}
            </h2>
            {detail?.sessions && detail.sessions.length > 0 && (
              <span className="rounded-[2px] border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                SYNCED · {detail.sessions.length} 续聊链路
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-zinc-500">
            <GitBranch className="h-3 w-3 text-[#F4B400]/80" />
            <span className="truncate font-mono">{workspace.root_path}</span>
          </div>
        </div>
        <span className="hidden font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-600 lg:inline">
          OP-STREAM // LIVE
        </span>
      </div>

      {/* Unified Eta-Style Tactical Stream */}
      <div className="prts-grid-bg min-h-0 flex-1 overflow-y-auto px-5 py-5">
        {loading && !detail ? (
          <div className="flex h-full items-center justify-center gap-2 font-mono text-xs text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin text-[#F4B400]" />
            SYNCHRONIZING STREAM...
          </div>
        ) : (detail?.turns || []).length === 0 ? (
          <div className="prts-frame mx-auto mt-10 max-w-xl border border-white/[0.1] bg-[#0e0e10]/95 p-6">
            <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#F4B400]">
              COMMAND BRIEFING
            </div>
            <div className="mt-1.5 text-sm font-bold text-zinc-100">
              所有干员待命 · 输入指令或使用 @ 点名协同
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              执行结论默认汇聚于此主频道；点击任意子任务卡片即可在右侧展开实时过程终端，或弹出独立子窗口追踪日志。
            </p>
            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
              {[
                { tag: 'SCOUT', text: '@dsh 摸底当前仓库核心结构与风险', m: 'inspect' as TurnMode },
                { tag: 'BLIND', text: '给出下一步模块重构与接口方案', m: 'blind_plan' as TurnMode },
                { tag: 'AUDIT', text: '@codex 审查当前改动的安全与并发隐患', m: 'blind_review' as TurnMode },
              ].map((sample, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setPrompt(sample.text);
                    setMode(sample.m);
                  }}
                  className="prts-btn prts-card-hover flex flex-col items-start rounded-[3px] border border-white/[0.08] bg-[#141417] p-3 text-left"
                >
                  <span className="font-mono text-[10px] font-semibold tracking-wider text-[#F4B400]">
                    // {sample.tag}
                  </span>
                  <span className="mt-1 text-[11.5px] leading-snug text-zinc-300">{sample.text}</span>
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
                  {/* Commander Order Bubble */}
                  <div className="flex justify-end">
                    <div className="max-w-[85%] rounded-[3px] border border-[#F4B400]/35 border-r-2 border-r-[#F4B400] bg-[#161511] px-4 py-3 text-[13px] leading-relaxed text-zinc-100">
                      <div className="mb-1 flex items-center justify-end gap-2 font-mono text-[10px] uppercase tracking-wider text-[#F4B400]/80">
                        <span className="tabular-nums">
                          OP-{String(turn.seq).padStart(2, '0')} · {formatClock(turn.created_at)}
                        </span>
                        <User className="h-3 w-3" />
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
                            className={`prts-card-hover rounded-[3px] border bg-[#121215] p-3 ${
                              running ? 'border-cyan-400/35' : 'border-white/[0.09]'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="shrink-0 text-sm">{disp.icon}</span>
                                <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-zinc-100">
                                  {disp.name}
                                </span>
                                <span
                                  className={`inline-flex shrink-0 items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] font-medium ${jobBadgeTone(job.status)}`}
                                >
                                  {running && <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-live-dot" />}
                                  {statusCn(job.status)}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                {running && (
                                  <button
                                    type="button"
                                    onClick={() => handleCancelJob(job.id)}
                                    className="prts-btn inline-flex items-center gap-1 rounded-[2px] border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-medium text-rose-200 hover:bg-rose-500/25"
                                  >
                                    <Square className="h-2.5 w-2.5 fill-current" />
                                    中止
                                  </button>
                                )}
                                {job.run_id && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => onInspectRun(job.run_id!)}
                                      className="prts-btn inline-flex items-center gap-1 rounded-[2px] border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-zinc-200 hover:border-[#F4B400]/50 hover:text-[#F4B400]"
                                    >
                                      <TerminalSquare className="h-3 w-3" />
                                      过程
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => onPopOutRun(job.run_id!)}
                                      title="弹出独立子代理窗口"
                                      className="prts-btn inline-flex items-center gap-0.5 rounded-[2px] border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-[10.5px] text-zinc-400 hover:border-white/[0.2] hover:text-zinc-100"
                                    >
                                      <ArrowUpRight className="h-3 w-3" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                            <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                              <span className="truncate font-mono">
                                {running
                                  ? liveSnippets[job.id] || '干员执行中 · 点击「过程」实时追踪终端输出'
                                  : job.summary || (job.process_cleared ? '过程日志已归档' : '执行完成')}
                              </span>
                              <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-zinc-500 tabular-nums">
                                <span className="rounded-[2px] bg-white/[0.05] px-1.5 py-0.5 text-zinc-400">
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
                          className="prts-frame rounded-[3px] border border-white/[0.11] bg-[#101013] p-4"
                        >
                          <div className="prts-hazard-bar -mx-4 -mt-4 mb-3.5 flex items-center justify-between border-b border-white/[0.08] px-4 py-2">
                            <div className="flex items-center gap-2 text-xs font-bold tracking-wide text-zinc-100">
                              <Columns2 className="h-4 w-4 text-[#F4B400]" />
                              双盲独立推演对比
                              <span className="font-mono text-[10px] font-normal uppercase tracking-widest text-zinc-400">
                                // BLIND MATRIX
                              </span>
                            </div>
                            <span className="font-mono text-[10.5px] text-zinc-500 tabular-nums">
                              {formatClock(msg.created_at)}
                            </span>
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
                                    className="flex flex-col rounded-[3px] border border-white/[0.08] bg-[#0a0a0c] p-3"
                                  >
                                    <div className="mb-2 flex items-center justify-between gap-2 border-b border-white/[0.07] pb-2">
                                      <span className="text-xs font-semibold text-zinc-100">
                                        {disp.icon} {disp.name}
                                      </span>
                                      <div className="flex items-center gap-1.5">
                                        {totalTok > 0 && (
                                          <span className="rounded-[2px] border border-[#F4B400]/25 bg-[#F4B400]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#F4B400] tabular-nums">
                                            {formatTokens(totalTok)} tok
                                          </span>
                                        )}
                                        {r.run_id && (
                                          <button
                                            type="button"
                                            onClick={() => onInspectRun(r.run_id!)}
                                            className="prts-btn rounded-[2px] border border-white/[0.1] bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-zinc-300 hover:border-[#F4B400]/50 hover:text-[#F4B400]"
                                          >
                                            完整过程
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    <div className="max-h-96 overflow-y-auto pr-1">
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
                        className="rounded-[3px] border border-white/[0.09] border-l-2 border-l-zinc-500 bg-[#101013] px-4 py-3.5"
                      >
                        <div className="mb-2 flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
                          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                            <span>{disp.icon}</span>
                            <span>{disp.name}</span>
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                            {msg.run_id && (
                              <button
                                type="button"
                                onClick={() => onInspectRun(msg.run_id)}
                                className="prts-btn rounded-[2px] px-1.5 py-0.5 text-[#F4B400] hover:bg-[#F4B400]/10"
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

      {/* Tactical Command Composer */}
      <div className="border-t border-white/[0.08] bg-[#0e0e10] p-3.5">
        <div className="mx-auto max-w-4xl">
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
                    className={`prts-btn inline-flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 text-[11.5px] font-medium ${
                      active
                        ? 'border-[#F4B400]/60 bg-[#F4B400]/15 text-[#F4B400]'
                        : 'border-transparent text-zinc-400 hover:border-white/[0.08] hover:bg-white/[0.04] hover:text-zinc-200'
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
                  className="h-3.5 w-3.5 accent-[#F4B400]"
                />
                续聊链路
              </label>
              {mode === 'chat' && (
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={useWorktree}
                    onChange={(e) => setUseWorktree(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#F4B400]"
                  />
                  独立分支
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
              <div className="prts-popover absolute bottom-full left-0 z-20 mb-2 w-80 overflow-hidden rounded-[3px] border border-white/[0.14] bg-[#141417] shadow-2xl">
                {showMentions.map((m) => (
                  <button
                    key={m.token}
                    type="button"
                    onClick={() => insertMention(m.token)}
                    className="prts-btn flex w-full items-center justify-between border-b border-white/[0.05] px-3 py-2 text-left text-xs last:border-b-0 hover:bg-[#F4B400]/15"
                  >
                    <span className="font-mono font-semibold text-[#F4B400]">{m.token}</span>
                    <span className="text-[11px] text-zinc-400">{m.desc}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-end gap-2 rounded-[3px] border border-white/[0.12] bg-[#080809] p-2 focus-within:border-[#F4B400]/70">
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
                placeholder="输入作战指令，使用 @codex / @dsh / @all 指定干员（⌘ + Enter 下达）..."
                className="max-h-40 min-h-[44px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[13px] text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || !prompt.trim()}
                className="prts-btn prts-chamfer-sm inline-flex h-9 shrink-0 items-center gap-1.5 bg-[#F4B400] px-4 text-xs font-bold tracking-wide text-black hover:bg-[#fbbf24] disabled:opacity-35"
              >
                {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <SendHorizontal className="h-3.5 w-3.5" />}
                下达指令
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
