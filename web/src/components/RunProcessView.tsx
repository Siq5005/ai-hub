import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  FileDiff,
  Filter,
  Loader2,
  Search,
  Square,
  Terminal,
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
      setError(err instanceof Error ? err.message : '无法加载子代理过程');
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
      <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
        <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
        正在加载子代理过程...
      </div>
    );
  }

  if (error && !detail) {
    return (
      <div className="p-4 text-xs text-rose-300">
        {error}
      </div>
    );
  }

  const run = detail!.run;
  const hasTokens = run.usage_state === 'reported' || run.tokens_in + run.tokens_out > 0;

  return (
    <div className="flex h-full flex-col bg-[#0c0f16]">
      {/* Header */}
      <div className="border-b border-white/[0.07] px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-zinc-100">{run.title}</span>
              <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusPill(run.status)}`}>
                {run.status === 'running' && <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-live-dot" />}
                {run.status}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400 tabular-nums">
              <span>{onAgentLabel ? onAgentLabel(run.agent_id) : run.agent_id}</span>
              <span className="font-mono text-zinc-500">{run.action}</span>
              <span>耗时 {formatDuration(run.duration_ms)}</span>
              <span>
                Token{' '}
                {hasTokens
                  ? `${formatTokens(run.tokens_in + run.tokens_out)} (${formatTokens(run.tokens_in)}↑/${formatTokens(run.tokens_out)}↓)`
                  : '未知'}
              </span>
              {run.thread_id && (
                <button
                  type="button"
                  onClick={handleCopyThread}
                  className="inline-flex items-center gap-1 rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-sky-300 hover:bg-white/[0.1]"
                  title="点击复制原生 Thread ID"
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
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/15 px-2.5 py-1 text-xs font-medium text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
              >
                <Square className="h-3 w-3 fill-current" />
                停止
              </button>
            )}
            {!standalone && onPopOut && (
              <button
                type="button"
                onClick={() => onPopOut(run.id)}
                title="在独立子窗口打开"
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-xs text-zinc-300 transition hover:bg-white/[0.08]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                子窗口
              </button>
            )}
            {!standalone && onClose && (
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg p-1 text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="mt-3 flex items-center gap-1">
          {[
            { id: 'logs', label: `实时过程 (${detail?.logs.length ?? 0})`, icon: Terminal },
            { id: 'output', label: '最终产出', icon: Check },
            ...(run.diff_stat ? [{ id: 'diff', label: 'Diff 摘要', icon: FileDiff }] : []),
          ].map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id as 'logs' | 'output' | 'diff')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? 'bg-sky-500/15 text-sky-300 ring-1 ring-sky-400/30'
                    : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {subTab === 'logs' && (
          <div className="flex h-full flex-col">
            <div className="flex items-center gap-2 border-b border-white/[0.06] bg-[#0a0d13] px-3 py-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  value={logQuery}
                  onChange={(e) => setLogQuery(e.target.value)}
                  placeholder="检索日志关键词..."
                  className="w-full rounded-lg border border-white/[0.07] bg-[#0f131c] py-1 pl-8 pr-2.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:border-sky-400/50 focus:outline-none"
                />
              </div>
              <div className="inline-flex items-center gap-1 rounded-lg border border-white/[0.07] bg-[#0f131c] px-2 py-1 text-[11px] text-zinc-400">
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
                    className={`flex gap-2 rounded px-1.5 py-0.5 hover:bg-white/[0.03] ${
                      l.stream === 'stderr'
                        ? 'text-amber-300'
                        : l.stream === 'event'
                          ? 'text-sky-300'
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
              <div className="py-10 text-center text-xs text-zinc-500">任务尚未产出最终文本</div>
            )}
          </div>
        )}

        {subTab === 'diff' && (
          <div className="p-4">
            <pre className="overflow-x-auto rounded-xl border border-white/[0.07] bg-[#080a0f] p-3 font-mono text-xs text-zinc-200">
              {run.diff_stat || '无文件改动'}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
