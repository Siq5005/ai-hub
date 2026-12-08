import React, { useEffect, useState } from 'react';
import { Gauge, Radar, RefreshCw } from 'lucide-react';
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
      onToast(res.updated > 0 ? `已回补 ${res.updated} 条历史真实 Token` : '历史算力数据已全部同步');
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
    <div className="h-full space-y-4 overflow-y-auto bg-[#0b0b0d] p-4">
      {/* Dynamic N-Agent PRTS Neural Topology */}
      <div className="prts-frame rounded-[3px] border border-white/[0.1] bg-[#101013] p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-100">
            <Radar className="h-3.5 w-3.5 text-[#F4B400]" />
            干员协同拓扑
            <span className="font-mono text-[10px] font-normal uppercase tracking-widest text-zinc-500">
              // NET
            </span>
          </div>
          <span className="font-mono text-[10.5px] text-zinc-500">{agents.length} NODES</span>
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
                  d={`M 230 56 L 230 78 L ${cx} 78 L ${cx} 98`}
                  fill="none"
                  stroke={busy ? '#F4B400' : 'rgba(255,255,255,0.18)'}
                  strokeWidth={busy ? 2 : 1.2}
                  className={busy ? 'topo-edge-active' : ''}
                />
                <rect
                  x={cx - 88}
                  y={98}
                  width={176}
                  height={50}
                  rx={3}
                  fill="#0a0a0c"
                  stroke={busy ? '#F4B400' : w.status === 'error' ? '#ef4444' : 'rgba(255,255,255,0.14)'}
                  strokeWidth={1.3}
                />
                <rect
                  x={cx - 88}
                  y={98}
                  width={3}
                  height={50}
                  fill={busy ? '#22d3ee' : w.status === 'error' ? '#ef4444' : '#10b981'}
                />
                <text x={cx - 75} y={118} fill="#f4f4f5" fontSize="11.5" fontWeight="600">
                  {agentDisplay(w.id).icon} {w.name}
                </text>
                <text x={cx - 75} y={136} fill="#71717a" fontSize="9.5" fontFamily="monospace">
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
                rx={3}
                fill="#14130f"
                stroke={isBusy(lead.status) ? '#F4B400' : 'rgba(244,180,0,0.45)'}
                strokeWidth={1.5}
              />
              <rect x={125} y={6} width={4} height={50} fill="#F4B400" />
              <text x={140} y={26} fill="#f4f4f5" fontSize="12" fontWeight="700">
                {agentDisplay(lead.id).icon} {lead.name}
              </text>
              <text x={140} y={44} fill="#a1a1aa" fontSize="9.5" fontFamily="monospace">
                {(lead.current_task || lead.model_label).slice(0, 24)}
              </text>
            </g>
          )}
        </svg>
      </div>

      {/* Real Usage & Delegation Telemetry */}
      <div className="rounded-[3px] border border-white/[0.1] bg-[#101013] p-3.5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-zinc-100">
            <Gauge className="h-3.5 w-3.5 text-[#F4B400]" />
            算力与外援分担监测
          </div>
          <div className="flex items-center gap-1">
            {(['24h', '7d', '30d', 'all'] as const).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setWindowKey(w)}
                className={`prts-btn rounded-[2px] border px-2 py-0.5 font-mono text-[10.5px] font-medium ${
                  windowKey === w
                    ? 'border-[#F4B400]/55 bg-[#F4B400]/15 text-[#F4B400]'
                    : 'border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
                }`}
              >
                {w === 'all' ? 'ALL' : w}
              </button>
            ))}
          </div>
        </div>

        {totals && (
          <>
            <div className="mb-3 grid grid-cols-3 gap-2">
              <div className="rounded-[2px] border border-white/[0.08] bg-[#0a0a0c] p-2.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">外援分担</div>
                <div className="mt-0.5 text-lg font-bold text-[#F4B400] tabular-nums">{delegationPct}%</div>
                <div className="font-mono text-[10px] text-zinc-500 tabular-nums">
                  {totals.delegated_runs}/{totals.total_runs} OPS
                </div>
              </div>
              <div className="rounded-[2px] border border-white/[0.08] bg-[#0a0a0c] p-2.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">真实算力</div>
                <div className="mt-0.5 text-lg font-bold text-zinc-100 tabular-nums">
                  {formatTokens(totals.tokens_in + totals.tokens_out)}
                </div>
                <div className="font-mono text-[10px] text-zinc-500 tabular-nums">
                  上报 {totals.usage_reported}/{totals.total_runs}
                </div>
              </div>
              <div className="rounded-[2px] border border-white/[0.08] bg-[#0a0a0c] p-2.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">成功率</div>
                <div className="mt-0.5 text-lg font-bold text-emerald-400 tabular-nums">
                  {totals.total_runs > 0 ? `${Math.round((totals.succeeded / totals.total_runs) * 100)}%` : '-'}
                </div>
                <div className="font-mono text-[10px] text-zinc-500 tabular-nums">
                  演示 {totals.demo_runs}
                </div>
              </div>
            </div>

            <div className="mb-3 h-1.5 overflow-hidden bg-white/[0.07]">
              <div
                className="h-full bg-[#F4B400]"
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
                  <div key={g.agent_id} className="rounded-[2px] border border-white/[0.07] bg-[#0a0a0c] p-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-zinc-100">
                        {disp.icon} {disp.name}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-300 tabular-nums">
                        {known
                          ? `${formatTokens(total)} (${formatTokens(g.tokens_in)}↑ / ${formatTokens(g.tokens_out)}↓)`
                          : '未知（未上报）'}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden bg-white/[0.06]">
                      <div
                        className={`h-full ${
                          g.agent_id === 'codex'
                            ? 'bg-[#F4B400]'
                            : g.agent_id === 'dsh'
                              ? 'bg-emerald-400'
                              : 'bg-zinc-200'
                        }`}
                        style={{ width: `${width}%` }}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-zinc-500 tabular-nums">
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

            <div className="mt-3 flex items-center justify-between border-t border-white/[0.07] pt-2.5 text-[11px] text-zinc-500">
              <span>仅统计真实落库用量</span>
              <button
                type="button"
                onClick={handleBackfill}
                disabled={backfilling}
                className="prts-btn inline-flex items-center gap-1 rounded-[2px] border border-white/[0.1] bg-white/[0.04] px-2 py-1 text-[11px] text-zinc-300 hover:border-[#F4B400]/50 hover:text-[#F4B400] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${backfilling ? 'animate-spin' : ''}`} />
                回补历史算力
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
