import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Copy,
  FileCheck2,
  FileDiff,
  Filter,
  Loader2,
  Search,
  Square,
  TerminalSquare,
  X,
} from 'lucide-react';
import { api, formatClock, formatDuration, formatTokens } from '../lib/api';
import type { RunDetail, RunLogEntry } from '../lib/types';
import { SafeMarkdown } from './SafeMarkdown';

interface RunProcessViewProps {
  runId: string;
  standalone?: boolean;
  onClose?: () => void;
  onPopOut?: (runId: string) => void;
  onAgentLabel?: (agentId: string) => string;
}

function statusPill(status: string) {
  switch (status) {
    case 'running':
      return 'border-cyan-400/35 bg-cyan-500/10 text-cyan-300';
    case 'succeeded':
      return 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300';
    case 'failed':
    case 'timeout':
      return 'border-rose-500/35 bg-rose-500/10 text-rose-300';
    case 'cancelled':
      return 'border-[#F4B400]/40 bg-[#F4B400]/10 text-[#F4B400]';
    default:
      return 'border-white/10 bg-white/5 text-zinc-400';
  }
}

export function RunProcessView({
  runId,
  standalone = false,
  onClose,
  onPopOut,
  onAgentLabel,
}: RunProcessViewProps) {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [subTab, setSubTab] = useState<'logs' | 'output' | 'diff'>('logs');
  const [logQuery, setLogQuery] = useState('');
  const [streamFilter, setStreamFilter] = useState<string>('all');
  const [copiedThread, setCopiedThread] = useState(false);
  const [stopping, setStopping] = useState(false);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const fetchDetail = async () => {
    try {
      const data = await api.getRunDetail(runId);
      setDetail(data);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法加载干员终端');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setDetail(null);
    fetchDetail();

    const es = new EventSource('/api/events');
    const onLog = (evt: MessageEvent) => {
      try {
        const entry = JSON.parse(evt.data) as RunLogEntry;
        if (entry.run_id !== runId) return;
        setDetail((prev) => {
          if (!prev) return prev;
          if (prev.logs.some((l) => l.id === entry.id)) return prev;
          return { ...prev, logs: [...prev.logs, entry] };
        });
      } catch {
        // ignore
      }
    };
    const onFinished = (evt: MessageEvent) => {
      try {
        const finished = JSON.parse(evt.data);
        if (finished?.id === runId) fetchDetail();
      } catch {
        // ignore
      }
    };
    es.addEventListener('log', onLog);
    es.addEventListener('run_finished', onFinished);
    const poll = setInterval(() => {
      setDetail((curr) => {
        if (curr?.run.status === 'running') fetchDetail();
        return curr;
      });
    }, 4000);
    return () => {
      clearInterval(poll);
      es.close();
    };
  }, [runId]);

  useEffect(() => {
    if (subTab === 'logs' && detail?.run.status === 'running') {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [detail?.logs.length, subTab, detail?.run.status]);

  const filteredLogs = useMemo(() => {
    const logs = detail?.logs ?? [];
    const q = logQuery.trim().toLowerCase();
    return logs.filter((l) => {
      if (streamFilter !== 'all' && l.stream !== streamFilter) return false;
      if (q && !l.line.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [detail?.logs, logQuery, streamFilter]);

  const handleStop = async () => {
    if (!detail?.run || stopping) return;
    setStopping(true);
    try {
      await api.killRun(detail.run.id);
      await fetchDetail();
    } catch {
      // handled by refresh
    } finally {
      setStopping(false);
    }
  };

  const handleCopyThread = () => {
    if (!detail?.run.thread_id) return;
    navigator.clipboard?.writeText(detail.run.thread_id).then(() => {
      setCopiedThread(true);
      setTimeout(() => setCopiedThread(false), 1500);
    }).catch(() => {});
  };

  if (loading && !detail) {
    return (
      <div className="flex h-full items-center justify-center gap-2 font-mono text-xs text-zinc-400">
        <Loader2 className="h-4 w-4 animate-spin text-[#F4B400]" />
        LOADING STREAM...
      </div>
    );
  }

  if (error && !detail) {
    return <div className="p-4 text-xs text-rose-300">{error}</div>;
  }

  const run = detail!.run;
  const hasTokens = run.usage_state === 'reported' || run.tokens_in + run.tokens_out > 0;

  return (
    <div className="flex h-full flex-col bg-[#0b0b0d]">
      <div className="border-b border-white/[0.08] bg-[#0e0e10] px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-bold text-zinc-100">{run.title}</span>
              <span
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-medium uppercase ${statusPill(run.status)}`}
              >
                {run.status === 'running' && <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-live-dot" />}
                {run.status}
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400 tabular-nums">
              <span className="font-medium text-zinc-200">{onAgentLabel ? onAgentLabel(run.agent_id) : run.agent_id}</span>
              <span className="font-mono text-zinc-500">{run.action}</span>
              <span>耗时 {formatDuration(run.duration_ms)}</span>
              <span>
                Token{' '}
                <strong className="font-mono font-medium text-[#F4B400]">
                  {hasTokens
                    ? `${formatTokens(run.tokens_in + run.tokens_out)} (${formatTokens(run.tokens_in)}↑/${formatTokens(run.tokens_out)}↓)`
                    : '未知'}
                </strong>
              </span>
              {run.thread_id && (
                <button
                  type="button"
                  onClick={handleCopyThread}
                  className="prts-btn inline-flex items-center gap-1 rounded-[2px] border border-white/[0.09] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 hover:border-[#F4B400]/50 hover:text-[#F4B400]"
                  title="复制原生续聊 Thread ID"
                >
                  {copiedThread ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                  {run.thread_id.slice(0, 12)}
                </button>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {run.status === 'running' && run.agent_id !== 'antigravity' && (
              <button
                type="button"
                onClick={handleStop}
                disabled={stopping}
                className="prts-btn inline-flex items-center gap-1 rounded-[2px] border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-xs font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
              >
                <Square className="h-3 w-3 fill-current" />
                中止
              </button>
            )}
            {!standalone && onPopOut && (
              <button
                type="button"
                onClick={() => onPopOut(run.id)}
                title="在独立子窗口打开"
                className="prts-btn inline-flex items-center gap-1 rounded-[2px] border border-white/[0.1] bg-white/[0.03] px-2 py-1 text-xs text-zinc-300 hover:border-[#F4B400]/50 hover:text-[#F4B400]"
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                独立窗
              </button>
            )}
            {!standalone && onClose && (
              <button
                type="button"
                onClick={onClose}
                className="prts-btn rounded-[2px] p-1 text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 flex items-center gap-1">
          {[
            { id: 'logs', label: `实时终端 (${detail?.logs.length ?? 0})`, icon: TerminalSquare },
            { id: 'output', label: '任务报告', icon: FileCheck2 },
            ...(run.diff_stat ? [{ id: 'diff', label: '改动清单', icon: FileDiff }] : []),
          ].map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id as 'logs' | 'output' | 'diff')}
                className={`prts-btn inline-flex items-center gap-1.5 rounded-[2px] border px-2.5 py-1 text-xs font-medium ${
                  active
                    ? 'border-[#F4B400]/55 bg-[#F4B400]/15 text-[#F4B400]'
                    : 'border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {subTab === 'logs' && (
          <div className="flex h-full flex-col">
            <div className="flex items-center gap-2 border-b border-white/[0.07] bg-[#0a0a0c] px-3 py-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  value={logQuery}
                  onChange={(e) => setLogQuery(e.target.value)}
                  placeholder="筛选终端日志..."
                  className="w-full rounded-[2px] border border-white/[0.09] bg-[#121215] py-1 pl-8 pr-2.5 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-[#F4B400]/60 focus:outline-none"
                />
              </div>
              <div className="inline-flex items-center gap-1 rounded-[2px] border border-white/[0.09] bg-[#121215] px-2 py-1 text-[11px] text-zinc-400">
                <Filter className="h-3 w-3" />
                <select
                  value={streamFilter}
                  onChange={(e) => setStreamFilter(e.target.value)}
                  className="bg-transparent text-zinc-200 focus:outline-none"
                >
                  <option value="all">全部流</option>
                  <option value="stdout">stdout</option>
                  <option value="stderr">stderr</option>
                  <option value="event">event</option>
                  <option value="system">system</option>
                </select>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 font-mono text-[11.5px] leading-relaxed">
              {filteredLogs.length === 0 ? (
                <div className="py-10 text-center text-zinc-500">暂无匹配日志</div>
              ) : (
                filteredLogs.map((l) => (
                  <div
                    key={l.id}
                    className={`flex gap-2 px-1.5 py-0.5 hover:bg-white/[0.03] ${
                      l.stream === 'stderr'
                        ? 'text-[#F4B400]'
                        : l.stream === 'event'
                          ? 'text-cyan-300'
                          : l.stream === 'system'
                            ? 'text-zinc-500 italic'
                            : 'text-zinc-200'
                    }`}
                  >
                    <span className="shrink-0 select-none text-zinc-600 tabular-nums">{formatClock(l.ts)}</span>
                    <span className="whitespace-pre-wrap break-all">{l.line}</span>
                  </div>
                ))
              )}
              <div ref={logEndRef} />
            </div>
          </div>
        )}

        {subTab === 'output' && (
          <div className="p-4">
            {run.output_text || run.error_text ? (
              <SafeMarkdown content={run.output_text || run.error_text} />
            ) : (
              <div className="py-10 text-center text-xs text-zinc-500">干员尚未提交最终报告</div>
            )}
          </div>
        )}

        {subTab === 'diff' && (
          <div className="p-4">
            <pre className="overflow-x-auto rounded-[3px] border border-white/[0.08] bg-[#070708] p-3 font-mono text-xs text-zinc-200">
              {run.diff_stat || '无文件改动'}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
