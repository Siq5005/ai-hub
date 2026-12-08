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
  Terminal,
  X,
} from 'lucide-react';
import { api, formatClock, formatDuration, formatTokens } from '../lib/api';
import { isEmbeddedMcpApp } from '../lib/mcpBridge';
import type { RunDetail, RunLogEntry } from '../lib/types';
import { SafeMarkdown } from './SafeMarkdown';

interface RunProcessViewProps {
  runId: string;
  standalone?: boolean;
  onClose?: () => void;
  onPopOut?: (runId: string) => void;
  onAgentLabel?: (agentId: string) => string;
}

function statusStyle(status: string): React.CSSProperties {
  switch (status) {
    case 'running':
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
      setError(err instanceof Error ? err.message : '无法加载任务详情');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setDetail(null);
    fetchDetail();

    if (isEmbeddedMcpApp) {
      const poll = setInterval(() => {
        setDetail((curr) => {
          if (curr?.run.status === 'running') fetchDetail();
          return curr;
        });
      }, 2500);
      return () => clearInterval(poll);
    }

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
    navigator.clipboard
      ?.writeText(detail.run.thread_id)
      .then(() => {
        setCopiedThread(true);
        setTimeout(() => setCopiedThread(false), 1500);
      })
      .catch(() => {});
  };

  if (loading && !detail) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin" />
        加载运行过程...
      </div>
    );
  }

  if (error && !detail) {
    return <div className="p-4 text-xs text-rose-400">{error}</div>;
  }

  const run = detail!.run;
  const hasTokens = run.usage_state === 'reported' || run.tokens_in + run.tokens_out > 0;

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-pane-header)] px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">{run.title}</span>
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium"
                style={statusStyle(run.status)}
              >
                {run.status === 'running' && <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-live-dot" />}
                {run.status}
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--text-secondary)] tabular-nums">
              <span className="font-medium text-[var(--text-primary)]">
                {onAgentLabel ? onAgentLabel(run.agent_id) : run.agent_id}
              </span>
              <span className="font-mono text-[var(--text-muted)]">{run.action}</span>
              <span>耗时 {formatDuration(run.duration_ms)}</span>
              <span>
                Token{' '}
                <strong className="font-mono font-semibold text-[var(--accent-text)]">
                  {hasTokens
                    ? `${formatTokens(run.tokens_in + run.tokens_out)} (${formatTokens(run.tokens_in)}↑/${formatTokens(run.tokens_out)}↓)`
                    : '未知'}
                </strong>
              </span>
              {run.thread_id && (
                <button
                  type="button"
                  onClick={handleCopyThread}
                  className="ui-btn ui-hover-surface inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                  title="复制续聊 Thread ID"
                >
                  {copiedThread ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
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
                className="ui-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium disabled:opacity-50"
                style={{
                  background: 'var(--badge-err-bg)',
                  borderColor: 'var(--badge-err-border)',
                  color: 'var(--badge-err-fg)',
                }}
              >
                <Square className="h-3 w-3 fill-current" />
                停止
              </button>
            )}
            {!standalone && onPopOut && (
              <button
                type="button"
                onClick={() => onPopOut(run.id)}
                title="在独立窗口打开"
                className="ui-btn ui-hover-surface inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-secondary)]"
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                独立窗口
              </button>
            )}
            {!standalone && onClose && (
              <button
                type="button"
                onClick={onClose}
                className="ui-btn ui-hover-surface rounded-lg p-1 text-[var(--text-muted)]"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 flex items-center gap-1">
          {[
            { id: 'logs', label: `实时日志 (${detail?.logs.length ?? 0})`, icon: Terminal },
            { id: 'output', label: '最终报告', icon: FileCheck2 },
            ...(run.diff_stat ? [{ id: 'diff', label: '文件改动', icon: FileDiff }] : []),
          ].map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id as 'logs' | 'output' | 'diff')}
                className={`ui-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                  active
                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)]'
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
            <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  value={logQuery}
                  onChange={(e) => setLogQuery(e.target.value)}
                  placeholder="搜索日志内容..."
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] py-1 pl-8 pr-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-solid)] focus:outline-none"
                />
              </div>
              <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 text-[11px] text-[var(--text-secondary)]">
                <Filter className="h-3 w-3" />
                <select
                  value={streamFilter}
                  onChange={(e) => setStreamFilter(e.target.value)}
                  className="bg-transparent text-[var(--text-primary)] focus:outline-none"
                >
                  <option value="all">全部流</option>
                  <option value="stdout">stdout</option>
                  <option value="stderr">stderr</option>
                  <option value="event">event</option>
                  <option value="system">system</option>
                </select>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto bg-[var(--bg-code)] p-3 font-mono text-[11.5px] leading-relaxed">
              {filteredLogs.length === 0 ? (
                <div className="py-10 text-center font-sans text-xs text-[var(--text-muted)]">暂无匹配日志</div>
              ) : (
                filteredLogs.map((l) => (
                  <div
                    key={l.id}
                    className={`flex gap-2 rounded px-1.5 py-0.5 ui-hover-surface ${
                      l.stream === 'stderr'
                        ? 'text-amber-500'
                        : l.stream === 'event'
                          ? 'text-[var(--accent-text)]'
                          : l.stream === 'system'
                            ? 'text-[var(--text-muted)] italic'
                            : 'text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="shrink-0 select-none text-[var(--text-muted)] tabular-nums">
                      {formatClock(l.ts)}
                    </span>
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
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">尚未产出最终文本报告</div>
            )}
          </div>
        )}

        {subTab === 'diff' && (
          <div className="p-4">
            <pre className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-3 font-mono text-xs text-[var(--text-primary)]">
              {run.diff_stat || '无文件改动'}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
