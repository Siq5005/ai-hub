import React, { useEffect, useState } from 'react';
import { Activity, RefreshCw, Sparkles } from 'lucide-react';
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
      onToast(res.updated > 0 ? `已回补 ${res.updated} 条历史真实 Token` : '历史用量已全部同步');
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
    <div className="h-full space-y-4 overflow-y-auto p-4">
      {/* Dynamic N-Agent Live Topology */}
      <div className="rounded-xl border border-white/[0.07] bg-[#111520] p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Activity className="h-3.5 w-3.5 text-sky-400" />
            多 Agent 实时协同拓扑
          </div>
          <span className="text-[11px] text-zinc-500">{agents.length} 个已注册节点</span>
        </div>

        <svg className="w-full" viewBox="0 0 460 154" xmlns="http://www.w3.org/2000/svg">
          {workers.map((w, idx) => {
            const count = Math.max(1, workers.length);
            const spacing = 420 / count;
            const cx = 20 + spacing * idx + spacing / 2;
            const busy = isBusy(w.status);
            return (
              <g key={w.id}>
                <path
                  d={`M 230 54 C 230 82, ${cx} 76, ${cx} 98`}
                  fill="none"
                  stroke={busy ? '#38bdf8' : 'rgba(148,163,184,0.28)'}
                  strokeWidth={busy ? 2 : 1.4}
                  className={busy ? 'topo-edge-active' : ''}
                />
                <rect
                  x={cx - 88}
                  y={98}
                  width={176}
                  height={48}
                  rx={10}
                  fill="rgba(255,255,255,0.03)"
                  stroke={busy ? '#38bdf8' : w.status === 'error' ? '#f43f5e' : 'rgba(255,255,255,0.1)'}
                  strokeWidth={1.4}
                />
                <circle
                  cx={cx - 72}
                  cy={115}
                  r={4}
                  fill={busy ? '#38bdf8' : w.status === 'error' ? '#f43f5e' : '#22c55e'}
                />
                <text x={cx - 62} y={119} fill="#f4f4f5" fontSize="11.5" fontWeight="600">
                  {agentDisplay(w.id).icon} {w.name}
                </text>
                <text x={cx - 72} y={136} fill="#94a3b8" fontSize="9.5">
                  {(w.current_task || w.model_label).slice(0, 22)}
                </text>
              </g>
            );
          })}

          {lead && (
            <g>
              <rect
                x={130}
                y={6}
                width={200}
                height={48}
                rx={10}
                fill="rgba(56,189,248,0.10)"
                stroke={isBusy(lead.status) ? '#38bdf8' : 'rgba(56,189,248,0.35)'}
                strokeWidth={1.6}
              />
              <circle
                cx={146}
                cy={23}
                r={4}
                fill={isBusy(lead.status) ? '#38bdf8' : '#22c55e'}
              />
              <text x={156} y={27} fill="#f4f4f5" fontSize="12" fontWeight="600">
                {agentDisplay(lead.id).icon} {lead.name}
              </text>
              <text x={146} y={43} fill="#94a3b8" fontSize="9.5">
                {(lead.current_task || lead.model_label).slice(0, 24)}
              </text>
            </g>
          )}
        </svg>
      </div>

      {/* Real Usage & Delegation Analytics */}
      <div className="rounded-xl border border-white/[0.07] bg-[#111520] p-3.5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
            真实用量与外援分担率
          </div>
          <div className="flex items-center gap-1">
            {(['24h', '7d', '30d', 'all'] as const).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setWindowKey(w)}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                  windowKey === w
                    ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-400/30'
                    : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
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
              <div className="rounded-lg border border-white/[0.06] bg-[#0b0e15] p-2.5">
                <div className="text-[10px] text-zinc-500">外援分担率</div>
                <div className="mt-0.5 text-lg font-semibold text-sky-300 tabular-nums">{delegationPct}%</div>
                <div className="text-[10px] text-zinc-500 tabular-nums">
                  {totals.delegated_runs}/{totals.total_runs} 次
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-[#0b0e15] p-2.5">
                <div className="text-[10px] text-zinc-500">真实总 Token</div>
                <div className="mt-0.5 text-lg font-semibold text-zinc-100 tabular-nums">
                  {formatTokens(totals.tokens_in + totals.tokens_out)}
                </div>
                <div className="text-[10px] text-zinc-500 tabular-nums">
                  覆盖 {totals.usage_reported}/{totals.total_runs}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-[#0b0e15] p-2.5">
                <div className="text-[10px] text-zinc-500">任务成功率</div>
                <div className="mt-0.5 text-lg font-semibold text-emerald-300 tabular-nums">
                  {totals.total_runs > 0 ? `${Math.round((totals.succeeded / totals.total_runs) * 100)}%` : '-'}
                </div>
                <div className="text-[10px] text-zinc-500 tabular-nums">
                  剔除演示 {totals.demo_runs}
                </div>
              </div>
            </div>

            <div className="mb-3 h-2 overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-gradient-to-r from-sky-400 to-indigo-400 transition-all duration-300"
                style={{ width: `${delegationPct}%` }}
              />
            </div>

            <div className="space-y-2.5">
              {(usage?.by_agent || []).map((g) => {
                const disp = agentDisplay(g.agent_id);
                const known = g.tokens_in !== null || g.tokens_out !== null;
                const total = (g.tokens_in || 0) + (g.tokens_out || 0);
                const width = known ? Math.max(4, Math.round((total / maxAgentTokens) * 100)) : 0;
                const rate = g.runs > 0 ? Math.round((g.succeeded / g.runs) * 100) : 0;
                return (
                  <div key={g.agent_id} className="rounded-lg border border-white/[0.05] bg-[#0b0e15] p-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-zinc-200">
                        {disp.icon} {disp.name}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-300 tabular-nums">
                        {known
                          ? `${formatTokens(total)} (${formatTokens(g.tokens_in)}↑ / ${formatTokens(g.tokens_out)}↓)`
                          : '未知（未上报）'}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/[0.05]">
                      <div
                        className={`h-full rounded-full ${
                          g.agent_id === 'codex'
                            ? 'bg-indigo-400'
                            : g.agent_id === 'dsh'
                              ? 'bg-emerald-400'
                              : 'bg-sky-400'
                        }`}
                        style={{ width: `${width}%` }}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-zinc-500 tabular-nums">
                      <span>
                        {g.runs} 次 · 成功 {rate}% · 均耗 {formatDuration(g.avg_duration_ms)}
                      </span>
                      <span>
                        上报 {g.usage_reported}/{g.runs}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-2.5 text-[11px] text-zinc-500">
              <span>严格区分显式 0 与未上报</span>
              <button
                type="button"
                onClick={handleBackfill}
                disabled={backfilling}
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/[0.08] disabled:opacity-50"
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
