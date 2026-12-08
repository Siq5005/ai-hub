import React, { useEffect, useState } from 'react';
import { Activity, BarChart3, RefreshCw } from 'lucide-react';
import { api, formatDuration, formatTokens } from '../lib/api';
import type { DashboardSnapshot, UsageReport } from '../lib/types';

interface AnalyticsPaneProps {
  snapshot: DashboardSnapshot;
  agentDisplay: (id: string) => { icon: string; name: string };
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

export function AnalyticsPane({
  snapshot,
  agentDisplay,
  onRefresh,
  onToast,
}: AnalyticsPaneProps) {
  const [windowKey, setWindowKey] = useState<'24h' | '7d' | '30d' | 'all'>('7d');
  const [usage, setUsage] = useState<UsageReport | null>(snapshot.usage7d ?? null);
  const [backfilling, setBackfilling] = useState(false);

  useEffect(() => {
    if (windowKey === '7d' && snapshot.usage7d) {
      setUsage(snapshot.usage7d);
      return;
    }
    api
      .getUsage(windowKey)
      .then(setUsage)
      .catch(() => {});
  }, [windowKey, snapshot.usage7d]);

  const handleBackfill = async () => {
    setBackfilling(true);
    try {
      const res = await api.backfillUsage();
      onToast(res.updated > 0 ? `已回补 ${res.updated} 条历史真实 Token` : '历史用量均已同步');
      if (windowKey === '7d' && res.usage7d) setUsage(res.usage7d);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '回补失败');
    } finally {
      setBackfilling(false);
    }
  };

  const agents = snapshot.agents || [];
  const lead = agents.find((a) => a.id === 'antigravity') || agents[0];
  const workers = agents.filter((a) => a.id !== lead?.id);
  const isBusy = (status?: string) => ['running', 'planning', 'reviewing'].includes(status || '');

  const totals = usage?.totals;
  const delegationPct = totals && totals.total_runs > 0 ? Math.round((totals.delegation_ratio || 0) * 100) : 0;
  const maxAgentTokens = Math.max(
    1,
    ...(usage?.by_agent || []).map((g) => (g.tokens_in || 0) + (g.tokens_out || 0))
  );

  return (
    <div className="h-full space-y-3.5 overflow-y-auto p-3.5">
      {/* Dynamic N-Agent Collaboration Topology */}
      <div className="ui-card rounded-2xl p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
            <Activity className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            多 Agent 协同拓扑
          </div>
          <span className="font-mono text-[10.5px] text-[var(--text-muted)]">{agents.length} 节点</span>
        </div>

        <svg className="w-full" viewBox="0 0 460 156" xmlns="http://www.w3.org/2000/svg">
          {workers.map((w, idx) => {
            const count = Math.max(1, workers.length);
            const spacing = 420 / count;
            const cx = 20 + spacing * idx + spacing / 2;
            const busy = isBusy(w.status);
            return (
              <g key={w.id}>
                <path
                  d={`M 230 56 C 230 82, ${cx} 74, ${cx} 98`}
                  fill="none"
                  stroke={busy ? 'var(--accent-solid)' : 'var(--border-strong)'}
                  strokeWidth={busy ? 2 : 1.3}
                  className={busy ? 'topo-edge-active' : ''}
                />
                <rect
                  x={cx - 88}
                  y={98}
                  width={176}
                  height={50}
                  rx={12}
                  fill="var(--bg-surface-2)"
                  stroke={busy ? 'var(--accent-solid)' : w.status === 'error' ? '#f43f5e' : 'var(--border-subtle)'}
                  strokeWidth={1.3}
                />
                <circle
                  cx={cx - 72}
                  cy={116}
                  r={3.5}
                  fill={busy ? '#38bdf8' : w.status === 'error' ? '#f43f5e' : '#10b981'}
                />
                <text x={cx - 62} y={120} fill="var(--text-primary)" fontSize="11.5" fontWeight="600">
                  {agentDisplay(w.id).icon} {w.name}
                </text>
                <text x={cx - 75} y={137} fill="var(--text-muted)" fontSize="9.5" fontFamily="monospace">
                  {(w.current_task || w.model_label).slice(0, 22)}
                </text>
              </g>
            );
          })}

          {lead && (
            <g>
              <rect
                x={125}
                y={6}
                width={210}
                height={50}
                rx={12}
                fill="var(--bg-surface-2)"
                stroke={isBusy(lead.status) ? 'var(--accent-solid)' : 'var(--accent-border)'}
                strokeWidth={1.5}
              />
              <circle
                cx={142}
                cy={24}
                r={3.5}
                fill={isBusy(lead.status) ? '#38bdf8' : '#10b981'}
              />
              <text x={152} y={28} fill="var(--text-primary)" fontSize="12" fontWeight="700">
                {agentDisplay(lead.id).icon} {lead.name}
              </text>
              <text x={140} y={45} fill="var(--text-muted)" fontSize="9.5" fontFamily="monospace">
                {(lead.current_task || lead.model_label).slice(0, 24)}
              </text>
            </g>
          )}
        </svg>
      </div>

      {/* Real Token Usage & Delegation Ratio */}
      <div className="ui-card rounded-2xl p-3.5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
            <BarChart3 className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            Token 用量与外援分担
          </div>
          <div className="flex items-center gap-1">
            {(['24h', '7d', '30d', 'all'] as const).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setWindowKey(w)}
                className={`ui-btn rounded-lg border px-2 py-0.5 font-mono text-[10.5px] font-medium ${
                  windowKey === w
                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)]'
                }`}
              >
                {w === 'all' ? '全部' : w}
              </button>
            ))}
          </div>
        </div>

        {totals && (
          <>
            <div className="mb-3 grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2.5">
                <div className="text-[10.5px] text-[var(--text-muted)]">外援分担</div>
                <div className="mt-0.5 text-lg font-bold text-[var(--accent-text)] tabular-nums">
                  {delegationPct}%
                </div>
                <div className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                  {totals.delegated_runs}/{totals.total_runs} 次
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2.5">
                <div className="text-[10.5px] text-[var(--text-muted)]">真实 Token</div>
                <div className="mt-0.5 text-lg font-bold text-[var(--text-primary)] tabular-nums">
                  {formatTokens(totals.tokens_in + totals.tokens_out)}
                </div>
                <div className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                  上报 {totals.usage_reported}/{totals.total_runs}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2.5">
                <div className="text-[10.5px] text-[var(--text-muted)]">成功率</div>
                <div className="mt-0.5 text-lg font-bold text-emerald-500 tabular-nums">
                  {totals.total_runs > 0 ? `${Math.round((totals.succeeded / totals.total_runs) * 100)}%` : '-'}
                </div>
                <div className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                  演示 {totals.demo_runs}
                </div>
              </div>
            </div>

            <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-[var(--bg-surface-2)]">
              <div
                className="h-full rounded-full bg-[var(--accent-solid)]"
                style={{ width: `${delegationPct}%` }}
              />
            </div>

            <div className="space-y-2">
              {(usage?.by_agent || []).map((g) => {
                const disp = agentDisplay(g.agent_id);
                const known = g.tokens_in !== null || g.tokens_out !== null;
                const total = (g.tokens_in || 0) + (g.tokens_out || 0);
                const width = known ? Math.max(4, Math.round((total / maxAgentTokens) * 100)) : 0;
                const rate = g.runs > 0 ? Math.round((g.succeeded / g.runs) * 100) : 0;
                return (
                  <div
                    key={g.agent_id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2.5"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[var(--text-primary)]">
                        {disp.icon} {disp.name}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                        {known
                          ? `${formatTokens(total)} (${formatTokens(g.tokens_in)}↑ / ${formatTokens(g.tokens_out)}↓)`
                          : '未知（未上报）'}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--bg-code)]">
                      <div
                        className={`h-full rounded-full ${
                          g.agent_id === 'codex'
                            ? 'bg-blue-500'
                            : g.agent_id === 'dsh'
                              ? 'bg-emerald-500'
                              : 'bg-zinc-400'
                        }`}
                        style={{ width: `${width}%` }}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                      <span>
                        {g.runs} 次 · 成功 {rate}% · 均耗 {formatDuration(g.avg_duration_ms)}
                      </span>
                      <span>
                        覆盖 {g.usage_reported}/{g.runs}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2.5 text-[11px] text-[var(--text-muted)]">
              <span>仅统计真实落库用量</span>
              <button
                type="button"
                onClick={handleBackfill}
                disabled={backfilling}
                className="ui-btn ui-hover-surface inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${backfilling ? 'animate-spin' : ''}`} />
                回补历史用量
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
