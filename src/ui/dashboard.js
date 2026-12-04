import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import { APP_VERSION } from '../version.mjs';

const isEmbeddedMcpApp = window.parent !== window;

function getHubToken() {
  return document.querySelector('meta[name="ai-hub-token"]')?.getAttribute('content') || '';
}

function authHeaders(extra = {}) {
  const token = getHubToken();
  return token ? { 'X-AI-Hub-Token': token, ...extra } : { ...extra };
}

const state = {
  tab: 'overview',
  showTopology: true,
  snapshot: null,
  usageWindow: '7d',
  usageReport: null,
  selectedRunId: null,
  selectedRunDetail: null,
  contractFilterKind: 'all',
  contractDetails: {},
  contractRevisionView: {},
  capabilities: {},
  statusToast: '',
  quickKind: 'dsh_inspect',
  quickPrompt: '',
  quickWorkdir: '',
  configDraft: null,
};

let mcpApp = null;
let pollTimer = null;
let eventSource = null;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtTime(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function fmtDuration(ms) {
  if (!ms) return '0.0s';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function fmtNum(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 10_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

function agentIcon(id, snap = state.snapshot) {
  const persona = snap?.config?.persona;
  const agyName = snap?.agents?.find((a) => a.id === 'antigravity')?.name || '';
  const isNeon = persona === 'neon-trio' || agyName === '氖基米';
  const preset = snap?.personaPresets?.[isNeon ? 'neon-trio' : 'default'];
  if (preset?.[id]?.icon) return preset[id].icon;
  if (isNeon) {
    if (id === 'antigravity') return '🐱';
    if (id === 'codex') return '🐉';
    return '🐳';
  }
  if (id === 'antigravity') return '🎯';
  if (id === 'codex') return '⚙️';
  return '🔍';
}

function statusLabel(s) {
  const map = {
    idle: '空闲待命',
    planning: '规划中',
    running: '执行中',
    reviewing: '只读审查中',
    succeeded: '已完成',
    failed: '失败',
    timeout: '超时',
    cancelled: '已终止',
    error: '异常',
    draft: '草稿',
    aligned: '已对齐',
    implemented: '已实现',
    verified: '已验收',
  };
  return map[s] || s;
}

async function readBackendResponse(response) {
  if (response.ok) return response.json();
  const body = await response.json().catch(() => null);
  throw new Error(body?.error || `HTTP ${response.status}`);
}

async function callBackend(toolName, args = {}) {
  if (isEmbeddedMcpApp && mcpApp) {
    const res = await mcpApp.callServerTool({ name: toolName, arguments: args });
    if (res?.isError) throw new Error(res.structuredContent?.error || res.content?.[0]?.text || '后端请求失败');
    return res?.structuredContent ?? null;
  }
  // Standalone browser / CC GUI HTTP mode
  if (toolName === 'app_get_dashboard_state') {
    const r = await fetch('/api/state', { headers: authHeaders() });
    return readBackendResponse(r);
  }
  if (toolName === 'app_get_run_logs') {
    const r = await fetch(`/api/runs/${encodeURIComponent(args.run_id)}`, { headers: authHeaders() });
    return readBackendResponse(r);
  }
  if (toolName === 'app_get_contract') {
    const r = await fetch(`/api/contracts/${encodeURIComponent(args.id)}`, { headers: authHeaders() });
    return readBackendResponse(r);
  }
  if (toolName === 'hub_get_usage') {
    const win = encodeURIComponent(args.window || '7d');
    const r = await fetch(`/api/usage?window=${win}`, { headers: authHeaders() });
    return readBackendResponse(r);
  }
  if (toolName === 'app_update_config') {
    const r = await fetch('/api/config', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(args),
    });
    return readBackendResponse(r);
  }
  if (toolName === 'app_quick_dispatch') {
    const r = await fetch('/api/dispatch', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(args),
    });
    return readBackendResponse(r);
  }
  if (toolName === 'app_kill_run') {
    const r = await fetch(`/api/runs/${encodeURIComponent(args.run_id)}/kill`, {
      method: 'POST',
      headers: authHeaders(),
    });
    return readBackendResponse(r);
  }
  if (toolName === 'app_clear_history') {
    const r = await fetch('/api/clear', { method: 'POST', headers: authHeaders() });
    return readBackendResponse(r);
  }
  if (toolName === 'app_backfill_usage') {
    const r = await fetch('/api/usage/backfill', { method: 'POST', headers: authHeaders() });
    return readBackendResponse(r);
  }
  return null;
}

function showToast(msg) {
  state.statusToast = msg;
  render();
  setTimeout(() => {
    if (state.statusToast === msg) {
      state.statusToast = '';
      render();
    }
  }, 3000);
}

function syncConfigDraft(snapshot) {
  if (!snapshot?.config) return;
  if (!state.configDraft) {
    state.configDraft = JSON.parse(JSON.stringify(snapshot.config));
  }
}

async function refreshState() {
  try {
    const snap = await callBackend('app_get_dashboard_state');
    if (snap && snap.agents) {
      state.snapshot = snap;
      if (state.usageWindow === '7d' && snap.usage7d) {
        state.usageReport = snap.usage7d;
      }
      syncConfigDraft(snap);
      if (state.selectedRunId) {
        const detail = await callBackend('app_get_run_logs', { run_id: state.selectedRunId });
        if (detail?.run) state.selectedRunDetail = detail;
      }
      render();
      scheduleNextPoll();
    }
  } catch (err) {
    console.error('[ai-hub] refresh failed:', err);
  }
}

function scheduleNextPoll() {
  if (!isEmbeddedMcpApp) return; // Standalone uses SSE
  clearTimeout(pollTimer);
  if (document.visibilityState === 'hidden') return; // Visibility-gated polling (inspired by dsh-better-sidebar)
  const hasActive = (state.snapshot?.activeRuns?.length || 0) > 0;
  pollTimer = setTimeout(refreshState, hasActive ? 2000 : 10000);
}

document.addEventListener('visibilitychange', () => {
  if (!isEmbeddedMcpApp) return;
  if (document.visibilityState === 'visible') {
    refreshState();
  } else {
    clearTimeout(pollTimer);
  }
});

async function selectRun(runId) {
  state.selectedRunId = runId;
  state.tab = 'runs';
  render();
  try {
    const detail = await callBackend('app_get_run_logs', { run_id: runId });
    if (detail?.run) {
      state.selectedRunDetail = detail;
      render();
    }
  } catch (err) {
    showToast(`加载日志失败: ${err.message}`);
  }
}

async function handleQuickDispatch(e) {
  e.preventDefault();
  const prompt = state.quickPrompt.trim();
  if (!prompt) {
    showToast('请先输入任务描述喵~');
    return;
  }
  try {
    await callBackend('app_quick_dispatch', {
      kind: state.quickKind,
      prompt,
      workdir: state.quickWorkdir.trim() || undefined,
      title: `快捷任务: ${prompt.slice(0, 24)}`,
    });
    state.quickPrompt = '';
    showToast('已派发任务，正在实时追踪...');
    setTimeout(refreshState, 350);
  } catch (err) {
    showToast(`派发失败: ${err.message}`);
  }
}

async function handleSaveConfig(e) {
  e.preventDefault();
  if (!state.configDraft) return;
  try {
    const extraPaths = Array.isArray(state.configDraft.extraPaths)
      ? state.configDraft.extraPaths
      : String(state.configDraft.extraPathsText || '')
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter(Boolean);
    const snap = await callBackend('app_update_config', {
      persona: state.configDraft.persona || 'default',
      extraPaths,
      codex: state.configDraft.codex,
      dsh: state.configDraft.dsh,
      antigravity: state.configDraft.antigravity,
      demoMode: Boolean(state.configDraft.demoMode),
    });
    if (snap?.agents) {
      state.snapshot = snap;
      state.configDraft = JSON.parse(JSON.stringify(snap.config));
    }
    showToast('配置已保存并完成 CLI 重新探测！');
    render();
  } catch (err) {
    showToast(`保存失败: ${err.message}`);
  }
}

async function handleKillRun(runId) {
  if (!runId) return;
  try {
    const snap = await callBackend('app_kill_run', { run_id: runId });
    if (snap?.agents) state.snapshot = snap;
    showToast('🛑 已发送强制终止信号');
    render();
    setTimeout(refreshState, 400);
  } catch (err) {
    showToast(`终止失败: ${err.message}`);
  }
}

function extractFilePaths(run) {
  const seen = new Set();
  const results = [];
  const workdir = (run.workdir || '').replace(/\/+$/, '');
  const addPath = (raw) => {
    const cleaned = String(raw || '').trim().replace(/^['"`(]+|['"`),:;]+$/g, '');
    if (!cleaned || cleaned.length > 260 || cleaned.startsWith('http://') || cleaned.startsWith('https://')) return;
    if (!/\.[a-zA-Z0-9]{1,8}$/.test(cleaned)) return;
    const abs = cleaned.startsWith('/') ? cleaned : workdir ? `${workdir}/${cleaned.replace(/^\.\//, '')}` : cleaned;
    if (!abs.startsWith('/') || seen.has(abs)) return;
    seen.add(abs);
    const label = cleaned.split('/').slice(-2).join('/');
    results.push({ abs, label });
  };

  if (run.diff_stat) {
    for (const line of String(run.diff_stat).split('\n')) {
      const m = line.match(/^\s*([^\s|]+)\s*\|/);
      if (m) addPath(m[1]);
    }
  }
  if (run.output_text) {
    const regex = /(?:\/[A-Za-z0-9._\-\u4e00-\u9fa5/]+\.[A-Za-z0-9]{1,8}|(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,8})/g;
    for (const m of String(run.output_text).matchAll(regex)) {
      addPath(m[0]);
      if (results.length >= 12) break;
    }
  }
  return results.slice(0, 12);
}

async function openFileInSidePane(absPath) {
  if (!absPath) return;
  const uri = `file://${encodeURI(absPath)}`;
  if (isEmbeddedMcpApp && mcpApp) {
    try {
      const result = await mcpApp.request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        },
        z.object({ isError: z.boolean().optional() }).passthrough()
      );
      if (result?.isError) {
        showToast(`当前全页视图不支持侧栏预览，文件路径：${absPath}`);
      } else {
        showToast(`已在侧边栏打开：${absPath.split('/').pop()}`);
      }
    } catch {
      showToast(`路径：${absPath}`);
    }
  } else {
    try {
      await navigator.clipboard?.writeText(absPath);
      showToast(`已复制文件路径：${absPath}`);
    } catch {
      showToast(`路径：${absPath}`);
    }
  }
}

function renderTopologySvg(snap) {
  const byId = Object.fromEntries((snap.agents || []).map((a) => [a.id, a]));
  const agy = byId.antigravity || { status: 'idle', current_task: '', model_label: 'Gemini 4 Neon' };
  const codex = byId.codex || { status: 'idle', current_task: '', model_label: 'GPT 6.2-sol' };
  const dsh = byId.dsh || { status: 'idle', current_task: '', model_label: 'DeepSeek v4.1 Flash' };

  const isBusy = (a) => ['running', 'planning', 'reviewing'].includes(a.status);
  const strokeFor = (a) =>
    isBusy(a) ? '#38bdf8' : a.status === 'error' ? '#ef4444' : 'rgba(148,163,184,0.35)';
  const dotFor = (a) =>
    isBusy(a) ? '#38bdf8' : a.status === 'error' ? '#ef4444' : '#22c55e';
  const shortTask = (a, fallback) => {
    const t = (a.current_task || '').trim();
    if (!t) return fallback;
    return t.length > 16 ? `${t.slice(0, 15)}…` : t;
  };

  return `
    <div class="card">
      <div class="section-title">
        <span>三家协作实时拓扑</span>
        <button class="btn sm" id="btn-toggle-topo">${state.showTopology ? '收起拓扑' : '展开拓扑'}</button>
      </div>
      ${
        state.showTopology
          ? `<div class="topo-wrap">
              <svg class="topo-svg" viewBox="0 0 560 162" xmlns="http://www.w3.org/2000/svg">
                <path class="topo-edge ${isBusy(codex) ? 'active' : ''}" d="M 240 62 C 175 76, 150 90, 145 104" />
                <path class="topo-edge ${isBusy(dsh) ? 'active' : ''}" d="M 320 62 C 385 76, 410 90, 415 104" />
                <text x="155" y="84" fill="currentColor" opacity="0.65" font-size="10" text-anchor="middle">后端规划 / 执行 / L2终审</text>
                <text x="405" y="84" fill="currentColor" opacity="0.65" font-size="10" text-anchor="middle">L1 只读质检 / 战前侦察</text>

                <!-- Center Lead: Antigravity -->
                <rect x="175" y="10" width="210" height="52" rx="10" fill="rgba(56,189,248,0.10)" stroke="${strokeFor(agy)}" stroke-width="1.8" />
                <circle cx="191" cy="28" r="4.5" fill="${dotFor(agy)}" />
                <text x="202" y="32" fill="currentColor" font-size="12" font-weight="700">${agentIcon('antigravity', snap)} ${esc(agy.name || 'Lead Orchestrator')}</text>
                <text x="191" y="50" fill="currentColor" opacity="0.72" font-size="10">${esc(statusLabel(agy.status))} · ${esc(shortTask(agy, agy.model_label))}</text>

                <!-- Left Worker: Codex -->
                <rect x="20" y="104" width="245" height="50" rx="10" fill="rgba(129,140,248,0.08)" stroke="${strokeFor(codex)}" stroke-width="1.8" />
                <circle cx="36" cy="122" r="4.5" fill="${dotFor(codex)}" />
                <text x="47" y="126" fill="currentColor" font-size="12" font-weight="700">${agentIcon('codex', snap)} ${esc(codex.name || 'Codex Worker')}</text>
                <text x="36" y="143" fill="currentColor" opacity="0.72" font-size="10">${esc(statusLabel(codex.status))} · ${esc(shortTask(codex, codex.model_label))}</text>

                <!-- Right Worker: DSH -->
                <rect x="295" y="104" width="245" height="50" rx="10" fill="rgba(34,197,94,0.08)" stroke="${strokeFor(dsh)}" stroke-width="1.8" />
                <circle cx="311" cy="122" r="4.5" fill="${dotFor(dsh)}" />
                <text x="322" y="126" fill="currentColor" font-size="12" font-weight="700">${agentIcon('dsh', snap)} ${esc(dsh.name || 'DSH Inspector')}</text>
                <text x="311" y="143" fill="currentColor" opacity="0.72" font-size="10">${esc(statusLabel(dsh.status))} · ${esc(shortTask(dsh, dsh.model_label))}</text>
              </svg>
            </div>`
          : ''
      }
    </div>
  `;
}

async function handleClearHistory() {
  try {
    const snap = await callBackend('app_clear_history');
    if (snap?.agents) state.snapshot = snap;
    state.selectedRunId = null;
    state.selectedRunDetail = null;
    showToast('已清理历史运行记录');
    render();
  } catch (err) {
    showToast(`清理失败: ${err.message}`);
  }
}

async function sendRunToChat(run) {
  if (!mcpApp || !state.capabilities?.message) return;
  const text = [
    `氖基米，请查看这条来自 AI 中台的任务记录并继续跟进：`,
    `- Run ID: ${run.id} (${run.agent_id} / ${run.action})`,
    `- 标题: ${run.title}`,
    `- 状态: ${run.status}`,
    `- 摘要: ${run.summary || run.error_text || '无'}`,
  ].join('\n');
  try {
    await mcpApp.sendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
    });
    showToast('已发送到主聊天窗，氖基米马上处理喵~');
  } catch (err) {
    showToast(`发送失败: ${err.message}`);
  }
}

function fmtOptionalTokens(tin, tout) {
  if (tin === null && tout === null) return '<span class="muted">未知（未上报）</span>';
  const total = (Number(tin) || 0) + (Number(tout) || 0);
  return `${fmtNum(total)} <span class="muted">(${fmtNum(tin || 0)}↑ / ${fmtNum(tout || 0)}↓)</span>`;
}

function agentDisplayName(id, snap = state.snapshot) {
  const agent = snap?.agents?.find((a) => a.id === id);
  const icon = agentIcon(id, snap);
  if (agent?.name) return `${icon} ${esc(agent.name)}`;
  if (id === 'antigravity') return `${icon} Lead Orchestrator`;
  if (id === 'codex') return `${icon} Codex Worker`;
  if (id === 'dsh') return `${icon} DSH Inspector`;
  return esc(id);
}

async function selectUsageWindow(win) {
  state.usageWindow = win;
  if (win === '7d' && state.snapshot?.usage7d) {
    state.usageReport = state.snapshot.usage7d;
    render();
    return;
  }
  render();
  try {
    const report = await callBackend('hub_get_usage', { window: win });
    if (report?.totals) {
      state.usageReport = report;
      render();
    }
  } catch (err) {
    showToast(`加载用量失败: ${err.message}`);
  }
}

function kindMeta(kind) {
  const map = {
    contract: { icon: '📜', label: '接口契约' },
    decision: { icon: '🧭', label: '架构决策' },
    pitfall: { icon: '🚧', label: '踩坑记录' },
    guardrail: { icon: '🛡️', label: '机械守卫' },
  };
  return map[kind] || map.contract;
}

async function handleBackfillUsage() {
  try {
    const res = await callBackend('app_backfill_usage');
    if (res?.snapshot?.agents) {
      state.snapshot = res.snapshot;
    }
    if (state.usageWindow === '7d' && res?.usage7d) {
      state.usageReport = res.usage7d;
    } else {
      await selectUsageWindow(state.usageWindow);
    }
    const updated = Number(res?.updated || 0);
    showToast(updated > 0 ? `✅ 已回补 ${updated} 条历史真实 Token 用量` : '历史用量均已同步，无需新增回补');
    await refreshState();
  } catch (err) {
    showToast(`回补失败: ${err.message}`);
  }
}

async function toggleContractDetail(id) {
  if (state.contractDetails[id]) {
    delete state.contractDetails[id];
    delete state.contractRevisionView[id];
    render();
    return;
  }
  try {
    const detail = await callBackend('app_get_contract', { id });
    if (detail?.content !== undefined) {
      state.contractDetails[id] = detail;
      state.contractRevisionView[id] = detail.revision || 1;
      render();
    }
  } catch (err) {
    showToast(`加载契约全文失败: ${err.message}`);
  }
}

function renderUsageCard(snap) {
  const report = (state.usageReport && state.usageReport.window === state.usageWindow)
    ? state.usageReport
    : snap.usage7d;
  if (!report?.totals) return '';
  const t = report.totals;
  const pct = t.total_runs > 0 ? Math.round((t.delegation_ratio || 0) * 100) : 0;
  const rows = (report.by_agent || [])
    .map((g) => {
      const rate = g.runs > 0 ? `${Math.round((g.succeeded / g.runs) * 100)}%` : '-';
      const cov = g.runs > 0 ? `${g.usage_reported}/${g.runs}` : '0/0';
      return `
        <tr>
          <td>${agentDisplayName(g.agent_id)}</td>
          <td>${g.runs} 次</td>
          <td>${rate}</td>
          <td>${fmtDuration(g.avg_duration_ms)}</td>
          <td>${fmtOptionalTokens(g.tokens_in, g.tokens_out)}</td>
          <td>${cov}</td>
        </tr>
      `;
    })
    .join('');

  const windows = [
    ['24h', '24h'],
    ['7d', '7 天'],
    ['30d', '30 天'],
    ['all', '全部'],
  ];

  return `
    <div class="card">
      <div class="section-title">
        <span>真实用量与省额度看板</span>
        <span class="window-pills">
          ${windows.map(([w, label]) => `<button type="button" class="btn sm usage-win-btn ${state.usageWindow === w ? 'primary' : ''}" data-window="${w}">${label}</button>`).join('')}
        </span>
      </div>
      <div class="delegation-bar-wrap">
        <div class="delegation-meta">
          <span>外援分担率（Codex + DSH / 总真实任务）</span>
          <strong>${pct}%（${t.delegated_runs} / ${t.total_runs} 次）</strong>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%"></div>
        </div>
      </div>
      ${
        rows
          ? `<div class="usage-table-wrap">
               <table class="usage-table">
                 <thead>
                   <tr><th>执行方</th><th>任务数</th><th>成功率</th><th>均耗</th><th>真实 Token</th><th>上报覆盖</th></tr>
                 </thead>
                 <tbody>${rows}</tbody>
               </table>
             </div>`
          : `<div class="empty-state" style="padding:12px 0">当前时间窗口内暂无真实运行记录</div>`
      }
      <div class="usage-footnote" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <span>统计口径：已剔除演示模式记录（${t.demo_runs || 0} 条）· 已上报用量 ${t.usage_reported} 次 / 未上报 ${t.usage_unknown} 次（未知项不估算、不造假）</span>
        <button type="button" class="btn sm" id="btn-backfill-usage">回补历史用量</button>
      </div>
    </div>
  `;
}

function renderOverview(snap) {
  const perAgent = snap.metrics?.perAgent || {};
  const clis = snap.clis || {};
  const missingCli = (!clis.codex?.found || !clis.dsh?.found) && !snap.config?.demoMode;

  const cardsHtml = snap.agents
    .map((a) => {
      const m = perAgent[a.id] || { totalRuns: 0, succeeded: 0, avgDurationMs: 0, totalTokensIn: 0, totalTokensOut: 0, totalFindings: 0 };
      const cli = clis[a.id];
      const cliBadge =
        a.id === 'antigravity'
          ? `<span class="badge ok">宿主在线</span>`
          : cli?.found
            ? `<span class="badge ok">CLI 就绪</span>`
            : snap.config?.demoMode
              ? `<span class="badge warning">演示模式</span>`
              : `<span class="badge warning">未配置路径</span>`;

      const extraMetric =
        a.id === 'dsh'
          ? `检出 ${m.totalFindings} 条`
          : a.id === 'codex'
            ? `Token ${fmtNum(m.totalTokensIn + m.totalTokensOut)}`
            : `契约 ${snap.contracts?.length || 0} 份`;

      return `
        <div class="card">
          <div class="card-header">
            <div>
              <div class="agent-name">${agentIcon(a.id)} ${esc(a.name)}</div>
              <div class="agent-model">${esc(a.model_label)}</div>
            </div>
            <span class="badge ${esc(a.status)}">${esc(statusLabel(a.status))}</span>
          </div>
          <div class="agent-role">${esc(a.role)} · ${cliBadge}</div>
          <div class="agent-task ${a.current_task ? '' : 'empty'}">
            ${a.current_task ? esc(a.current_task) : a.notes ? esc(a.notes) : '等待总控分配任务...'}
          </div>
          ${
            a.current_run_id && a.id !== 'antigravity'
              ? `<div style="display:flex;justify-content:flex-end"><button class="btn danger sm btn-kill-run" data-run-id="${esc(a.current_run_id)}">强制终止</button></div>`
              : ''
          }
          <div class="mini-stats">
            <span>执行 ${m.totalRuns} 次</span>
            <span>均耗 ${fmtDuration(m.avgDurationMs)}</span>
            <span>${extraMetric}</span>
          </div>
        </div>
      `;
    })
    .join('');

  const totalRuns = snap.metrics?.totalRuns || 0;
  const successRate = totalRuns > 0 ? `${Math.round(((snap.metrics?.succeeded || 0) / totalRuns) * 100)}%` : '-';
  const totalTokens = (snap.metrics?.totalTokensIn || 0) + (snap.metrics?.totalTokensOut || 0);

  const logsHtml =
    snap.latestLogs && snap.latestLogs.length > 0
      ? snap.latestLogs
          .map(
            (l) =>
              `<div class="log-line ${esc(l.stream)}"><span class="ts">${fmtTime(l.ts)}</span>${esc(l.line)}</div>`
          )
          .join('')
      : `<div class="empty-state">暂无实时运行日志。派发一个 DSH 审查或 Codex 后端任务试试喵~</div>`;

  return `
    ${
      missingCli
        ? `<div class="notice">
            检测到本地 <strong>${!clis.codex?.found ? 'codex ' : ''}${!clis.dsh?.found ? 'dsh' : ''}</strong> 尚未在默认 PATH 中找到。
            请点上方「<strong>配置</strong>」填写真实可执行路径，或先开启「演示模式」跑通大屏！
          </div>`
        : ''
    }
    ${renderTopologySvg(snap)}
    <div class="grid-agents">${cardsHtml}</div>

    <div class="kpi-grid">
      <div class="kpi-box">
        <div class="kpi-label">累计协同任务</div>
        <div class="kpi-value">${totalRuns}</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">任务成功率</div>
        <div class="kpi-value">${successRate}</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">外部 CLI Token</div>
        <div class="kpi-value">${fmtNum(totalTokens)}</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">DSH 累计发现</div>
        <div class="kpi-value">${snap.metrics?.totalFindings || 0}</div>
      </div>
    </div>

    ${renderUsageCard(snap)}

    <div class="card">
      <div class="section-title">
        <span>快捷派发（后台直跑）</span>
        <span style="font-weight:400;text-transform:none">结果自动落库并实时上屏</span>
      </div>
      <form id="quick-dispatch-form" class="dispatch-bar">
        <div class="dispatch-row">
          <select id="quick-kind" class="select">
            <option value="dsh_inspect" ${state.quickKind === 'dsh_inspect' ? 'selected' : ''}>🐳 大肥鱼 L1 只读审查 (v4.1 Flash)</option>
            <option value="codex_plan" ${state.quickKind === 'codex_plan' ? 'selected' : ''}>🐉 大肥龙 后端规划 (只读)</option>
            <option value="codex_exec" ${state.quickKind === 'codex_exec' ? 'selected' : ''}>🐉 大肥龙 后端执行 (可写)</option>
            <option value="codex_review" ${state.quickKind === 'codex_review' ? 'selected' : ''}>🛡️ 大肥龙 L2 红线终审 (GPT 6.2-sol)</option>
          </select>
          <input id="quick-workdir" class="input flex-1" placeholder="工作目录（可选，默认当前目录）" value="${esc(state.quickWorkdir)}" />
        </div>
        <div class="dispatch-row">
          <input id="quick-prompt" class="input flex-1" placeholder="输入审查要点或后端任务描述..." value="${esc(state.quickPrompt)}" />
          <button type="submit" class="btn primary">立即派发</button>
        </div>
      </form>
    </div>

    <div class="card">
      <div class="section-title">
        <span>实时动态日志流</span>
        <span style="display:flex;align-items:center;gap:8px;font-weight:400;text-transform:none">
          <span>${snap.activeRuns?.length ? `运行中: ${esc(snap.activeRuns[0].title)}` : '最近一次任务尾流'}</span>
          ${snap.activeRuns?.length && snap.activeRuns[0].agent_id !== 'antigravity' ? `<button class="btn danger sm btn-kill-run" data-run-id="${esc(snap.activeRuns[0].id)}">强制终止</button>` : ''}
        </span>
      </div>
      <div class="log-box" id="live-log-box">${logsHtml}</div>
    </div>
  `;
}

function renderRuns(snap) {
  const listHtml =
    snap.recentRuns && snap.recentRuns.length > 0
      ? snap.recentRuns
          .map(
            (r) => `
          <div class="run-item ${state.selectedRunId === r.id ? 'selected' : ''}" data-run-id="${esc(r.id)}">
            <div class="card-header">
              <strong>${agentIcon(r.agent_id)} ${esc(r.title)}</strong>
              <span class="badge ${esc(r.status)}">${esc(statusLabel(r.status))}</span>
            </div>
            <div class="run-meta">
              <span>${fmtTime(r.started_at)}</span>
              <span>耗时 ${fmtDuration(r.duration_ms)}</span>
              ${r.tokens_in + r.tokens_out > 0 ? `<span>Tokens ${fmtNum(r.tokens_in + r.tokens_out)}</span>` : ''}
              ${r.action === 'dsh_inspect' ? `<span>检出 ${r.findings_count} 条 · ${r.readonly_ok === 1 || r.readonly_ok === true ? '✅ 只读安全' : r.readonly_ok === null || r.readonly_ok === undefined ? '❔ 未校验（非Git）' : '⚠️ 文件有改动'}</span>` : ''}
              ${r.action === 'codex_review' ? `<span>${r.findings_count > 0 ? `🚫 阻断 ${r.findings_count} 条` : '✅ 0 阻断'}</span>` : ''}
              ${r.thread_id ? `<span>Thread: ${esc(r.thread_id.slice(0, 12))}</span>` : ''}
            </div>
            ${r.summary ? `<div style="margin-top:5px;font-size:12px;color:var(--text-2)">${esc(r.summary)}</div>` : ''}
          </div>
        `
          )
          .join('')
      : `<div class="empty-state">还没有任务记录。去「总览」发起一次快捷任务，或者在聊天窗口里让氖基米派活吧！</div>`;

  let detailHtml = '';
  if (state.selectedRunDetail?.run) {
    const r = state.selectedRunDetail.run;
    const logs = state.selectedRunDetail.logs || [];
    const files = extractFilePaths(r);
    detailHtml = `
      <div class="card">
        <div class="card-header">
          <strong>任务详情 · ${esc(r.title)}</strong>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${r.status === 'running' && r.agent_id !== 'antigravity' ? `<button class="btn danger sm btn-kill-run" data-run-id="${esc(r.id)}">强制终止</button>` : ''}
            ${
              state.capabilities?.message
                ? `<button class="btn primary sm" id="btn-send-to-chat">发给氖基米跟进</button>`
                : ''
            }
            <button class="btn sm" id="btn-close-detail">收起</button>
          </div>
        </div>
        <div class="run-meta">
          <span>ID: ${esc(r.id)}</span>
          ${r.thread_id ? `<span>Codex Thread: <code>${esc(r.thread_id)}</code></span>` : ''}
          <span>目录: ${esc(r.workdir || '-')}</span>
          <span>退出码: ${r.exit_code ?? '-'}</span>
        </div>
        ${
          files.length > 0
            ? `<div class="section-title">涉及文件（点击侧栏预览）</div>
               <div class="file-chips">
                 ${files.map((f) => `<button type="button" class="file-chip" data-file-path="${esc(f.abs)}" title="${esc(f.abs)}">📄 ${esc(f.label)}</button>`).join('')}
               </div>`
            : ''
        }
        ${r.diff_stat ? `<div class="section-title">Git Diff 摘要</div><pre class="output-pre">${esc(r.diff_stat)}</pre>` : ''}
        <div class="section-title">最终输出</div>
        <pre class="output-pre">${esc(r.output_text || r.error_text || '（暂无输出）')}</pre>
        <div class="section-title">执行日志 (${logs.length} 行)</div>
        <div class="log-box">
          ${
            logs.length
              ? logs.map((l) => `<div class="log-line ${esc(l.stream)}"><span class="ts">${fmtTime(l.ts)}</span>${esc(l.line)}</div>`).join('')
              : '<div class="empty-state">无日志</div>'
          }
        </div>
      </div>
    `;
  }

  return `${detailHtml}<div class="run-list">${listHtml}</div>`;
}

function renderContracts(snap) {
  const all = snap.contracts || [];
  if (all.length === 0) {
    return `<div class="card"><div class="empty-state">暂无前后端共享契约或决策/踩坑记录。氖基米在拆解需求或沉淀守卫时会自动调用 <code>hub_create_contract</code> 写入这里喵~</div></div>`;
  }
  const filters = [
    ['all', `全部 (${all.length})`],
    ['contract', '📜 契约'],
    ['decision', '🧭 决策'],
    ['pitfall', '🚧 踩坑'],
    ['guardrail', '🛡️ 守卫'],
  ];
  const list = state.contractFilterKind === 'all'
    ? all
    : all.filter((c) => (c.kind || 'contract') === state.contractFilterKind);

  const filterBar = `
    <div class="card" style="padding:10px 12px;margin-bottom:10px">
      <div class="window-pills" style="flex-wrap:wrap">
        ${filters.map(([k, label]) => `<button type="button" class="btn sm contract-kind-btn ${state.contractFilterKind === k ? 'primary' : ''}" data-kind="${k}">${label}</button>`).join('')}
      </div>
    </div>
  `;

  if (list.length === 0) {
    return `${filterBar}<div class="card"><div class="empty-state">该分类下暂无记录</div></div>`;
  }

  return (
    filterBar +
    list
      .map((c) => {
        const detail = state.contractDetails[c.id];
        const km = kindMeta(c.kind || 'contract');
        const revisions = detail?.revisions || [];
        const activeRev = state.contractRevisionView[c.id] || detail?.revision || c.revision || 1;
        const activeRevObj = revisions.find((r) => r.revision === activeRev);
        const text = detail
          ? (activeRevObj?.content ?? detail.content ?? '')
          : (c.content ?? c.preview ?? '');
        const wsLabel = c.workspace_id ? c.workspace_id.split('/').filter(Boolean).pop() : '';
        return `
      <div class="card">
        <div class="card-header">
          <strong>${km.icon} ${esc(c.title)} <span class="version-tag">v${esc(c.revision || 1)}</span></strong>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <span class="badge">${esc(km.label)}</span>
            <span class="badge ${esc(c.status)}">${esc(statusLabel(c.status))}</span>
            <button type="button" class="btn sm btn-toggle-contract" data-contract-id="${esc(c.id)}">${detail ? '收起' : `展开与版本 (${c.content_length || String(text).length} 字)`}</button>
          </div>
        </div>
        <div class="run-meta">
          <span>ID: ${esc(c.id)}</span>
          ${wsLabel ? `<span title="${esc(c.workspace_id)}">项目: ${esc(wsLabel)}</span>` : ''}
          <span>更新: ${fmtTime(c.updated_at)}</span>
          ${c.file_path ? `<span>文件: ${esc(c.file_path)}</span>` : ''}
        </div>
        ${
          detail && revisions.length > 1
            ? `<div class="revision-bar">
                 <span class="muted">历史修订：</span>
                 ${revisions
                   .map(
                     (rev) =>
                       `<button type="button" class="btn sm btn-select-rev ${rev.revision === activeRev ? 'primary' : ''}" data-contract-id="${esc(c.id)}" data-rev="${rev.revision}">v${rev.revision}${rev.change_note ? ` · ${esc(rev.change_note.slice(0, 18))}` : ''}</button>`
                   )
                   .join('')}
               </div>`
            : ''
        }
        ${activeRevObj?.change_note ? `<div class="usage-footnote" style="margin:4px 0 6px">修订说明：${esc(activeRevObj.change_note)}（${fmtTime(activeRevObj.created_at)}）</div>` : ''}
        <pre class="output-pre">${esc(text)}</pre>
      </div>
    `;
      })
      .join('')
  );
}

function renderSettings(snap) {
  const d = state.configDraft || snap.config;
  const clis = snap.clis || {};
  return `
    <div class="card">
      <div class="section-title">CLI 连通性与中台设置</div>
      <form id="config-form" style="display:flex;flex-direction:column;gap:12px">
        <div class="form-grid">
          <div class="field">
            <label>Codex CLI 路径（当前：${clis.codex?.found ? `✅ ${esc(clis.codex.resolvedPath)}` : '⚠️ 未找到'}）</label>
            <input class="input" id="cfg-codex-bin" value="${esc(d.codex.bin)}" placeholder="codex 或 /abs/path/to/codex" />
          </div>
          <div class="field">
            <label>Codex 模型显示名</label>
            <input class="input" id="cfg-codex-model" value="${esc(d.codex.modelLabel)}" />
          </div>
          <div class="field">
            <label>DSH CLI 路径（当前：${clis.dsh?.found ? `✅ ${esc(clis.dsh.resolvedPath)}` : '⚠️ 未找到'}）</label>
            <input class="input" id="cfg-dsh-bin" value="${esc(d.dsh.bin)}" placeholder="dsh 或 /abs/path/to/dsh" />
          </div>
          <div class="field">
            <label>DSH Profile（默认 headless）</label>
            <input class="input" id="cfg-dsh-profile" value="${esc(d.dsh.profile)}" />
          </div>
          <div class="field">
            <label>DSH 模型显示名</label>
            <input class="input" id="cfg-dsh-model" value="${esc(d.dsh.modelLabel)}" />
          </div>
          <div class="field">
            <label>Antigravity 模型显示名</label>
            <input class="input" id="cfg-agy-model" value="${esc(d.antigravity.modelLabel)}" />
          </div>
          <div class="field">
            <label>角色展示预设（Persona）</label>
            <select class="select" id="cfg-persona">
              <option value="default" ${(d.persona || 'default') === 'default' ? 'selected' : ''}>🎯 Neutral（开源中性：Lead / Codex / DSH）</option>
              <option value="neon-trio" ${d.persona === 'neon-trio' ? 'selected' : ''}>🐱 Neon Trio（氖基米 · 大肥龙 · 大肥鱼）</option>
            </select>
          </div>
          <div class="field">
            <label>额外 CLI 搜索目录（可选，逗号分隔绝对路径）</label>
            <input class="input" id="cfg-extra-paths" value="${esc(Array.isArray(d.extraPaths) ? d.extraPaths.join(', ') : '')}" placeholder="/usr/local/bin, /opt/custom/bin" />
          </div>
          <div class="field">
            <label>DSH 超时 (秒，默认 600)</label>
            <input class="input" type="number" min="30" max="3600" step="30" id="cfg-dsh-timeout" value="${esc(d.dsh.timeoutSec ?? 600)}" />
          </div>
          <div class="field">
            <label>Codex 规划/审查超时 (秒，默认 600)</label>
            <input class="input" type="number" min="30" max="3600" step="30" id="cfg-codex-plan-timeout" value="${esc(d.codex.planTimeoutSec ?? 600)}" />
          </div>
          <div class="field">
            <label>Codex 执行超时 (秒，默认 1200)</label>
            <input class="input" type="number" min="30" max="3600" step="30" id="cfg-codex-exec-timeout" value="${esc(d.codex.execTimeoutSec ?? 1200)}" />
          </div>
        </div>

        <div class="toggle-row">
          <div>
            <strong>演示模式 (Demo Mode)</strong>
            <div style="font-size:11px;color:var(--text-2)">未找到真实 codex/dsh 时自动模拟执行流，方便先验收中台体验</div>
          </div>
          <input type="checkbox" id="cfg-demo-mode" ${d.demoMode ? 'checked' : ''} />
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="submit" class="btn primary">保存并重新探测 CLI</button>
          <button type="button" class="btn danger" id="btn-clear-history">清空已完成记录</button>
        </div>
      </form>
    </div>

    ${
      Array.isArray(snap.adapters) && snap.adapters.length > 0
        ? `<div class="card">
             <div class="section-title">已注册多 CLI 适配器契约</div>
             <div class="usage-table-wrap">
               <table class="usage-table">
                 <thead>
                   <tr><th>适配器</th><th>状态</th><th>能力</th><th>沙箱策略</th><th>用量来源</th></tr>
                 </thead>
                 <tbody>
                   ${snap.adapters
                     .map(
                       (ad) => `
                     <tr>
                       <td><strong>${agentIcon(ad.id, snap)} ${esc(ad.id)}</strong> <span class="muted">(${esc(ad.kind)})</span></td>
                       <td>${ad.kind === 'host' || ad.found ? '<span class="badge ok">就绪</span>' : '<span class="badge warning">未找到</span>'}</td>
                       <td><code>${esc((ad.capabilities || []).join(', '))}</code></td>
                       <td>${esc(ad.sandbox)}</td>
                       <td><code>${esc(ad.usageSource)}</code></td>
                     </tr>
                   `
                     )
                     .join('')}
                 </tbody>
               </table>
             </div>
           </div>`
        : ''
    }

    <div class="card">
      <div class="section-title">解耦数据服务地址（供 CC GUI / 浏览器接入）</div>
      <div style="font-size:12px;color:var(--text-2)">
        <div>实时网页大屏：<code>${esc(snap.httpUrl)}</code></div>
        <div>状态快照 API：<code>${esc(snap.httpUrl)}/api/state</code></div>
        <div>SSE 实时事件流：<code>${esc(snap.httpUrl)}/api/events</code></div>
        <div>SQLite 数据目录：<code>${esc(snap.dataDir || '')}</code></div>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;
  const snap = state.snapshot;
  if (!snap) {
    root.innerHTML = `<div class="hub-shell"><div class="empty-state">正在连接 AI 数据中台喵...</div></div>`;
    return;
  }

  const busy = (snap.activeRuns?.length || 0) > 0;
  let bodyHtml = '';
  if (state.tab === 'overview') bodyHtml = renderOverview(snap);
  else if (state.tab === 'runs') bodyHtml = renderRuns(snap);
  else if (state.tab === 'contracts') bodyHtml = renderContracts(snap);
  else bodyHtml = renderSettings(snap);

  const agyAgent = (snap.agents || []).find((a) => a.id === 'antigravity');
  const codexAgent = (snap.agents || []).find((a) => a.id === 'codex');
  const dshAgent = (snap.agents || []).find((a) => a.id === 'dsh');
  const headerSubtitle = [
    `${agentIcon('antigravity', snap)} ${agyAgent?.name || 'Lead Orchestrator'}`,
    `${agentIcon('codex', snap)} ${codexAgent?.name || 'Codex Worker'}`,
    `${agentIcon('dsh', snap)} ${dshAgent?.name || 'DSH Inspector'}`,
  ].join(' · ');

  root.innerHTML = `
    <div class="hub-shell">
      <div class="hub-header">
        <div class="hub-title-group">
          <div class="cat-badge">${agentIcon('antigravity', snap)}</div>
          <div>
            <h1 class="hub-title">AI 三家数据中台 <span class="version-tag">v${esc(APP_VERSION)}</span></h1>
            <div class="hub-subtitle">${esc(headerSubtitle)}</div>
          </div>
        </div>
        <div class="header-actions">
          <span class="live-pill">
            <span class="pulse-dot ${busy ? 'busy' : ''}"></span>
            ${busy ? `运行中 (${snap.activeRuns.length})` : '实时在线'}
          </span>
          <button class="btn sm" id="btn-refresh">刷新</button>
        </div>
      </div>

      ${state.statusToast ? `<div class="notice">${esc(state.statusToast)}</div>` : ''}

      <div class="tabs">
        <button class="tab-btn ${state.tab === 'overview' ? 'active' : ''}" data-tab="overview">总览</button>
        <button class="tab-btn ${state.tab === 'runs' ? 'active' : ''}" data-tab="runs">任务流 (${snap.recentRuns?.length || 0})</button>
        <button class="tab-btn ${state.tab === 'contracts' ? 'active' : ''}" data-tab="contracts">接口契约 (${snap.contracts?.length || 0})</button>
        <button class="tab-btn ${state.tab === 'settings' ? 'active' : ''}" data-tab="settings">配置</button>
      </div>

      ${bodyHtml}
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      render();
    });
  });

  document.getElementById('btn-refresh')?.addEventListener('click', refreshState);
  document.getElementById('btn-toggle-topo')?.addEventListener('click', () => {
    state.showTopology = !state.showTopology;
    render();
  });

  document.querySelectorAll('.btn-kill-run').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      handleKillRun(btn.dataset.runId);
    });
  });

  document.querySelectorAll('.usage-win-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectUsageWindow(btn.dataset.window));
  });

  document.getElementById('btn-backfill-usage')?.addEventListener('click', handleBackfillUsage);

  document.querySelectorAll('.contract-kind-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.contractFilterKind = btn.dataset.kind;
      render();
    });
  });

  document.querySelectorAll('.btn-select-rev').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.contractRevisionView[btn.dataset.contractId] = Number(btn.dataset.rev);
      render();
    });
  });

  document.querySelectorAll('.btn-toggle-contract').forEach((btn) => {
    btn.addEventListener('click', () => toggleContractDetail(btn.dataset.contractId));
  });

  document.querySelectorAll('.file-chip').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openFileInSidePane(btn.dataset.filePath);
    });
  });

  document.getElementById('quick-kind')?.addEventListener('change', (e) => {
    state.quickKind = e.target.value;
  });
  document.getElementById('quick-workdir')?.addEventListener('input', (e) => {
    state.quickWorkdir = e.target.value;
  });
  document.getElementById('quick-prompt')?.addEventListener('input', (e) => {
    state.quickPrompt = e.target.value;
  });
  document.getElementById('quick-dispatch-form')?.addEventListener('submit', handleQuickDispatch);

  document.querySelectorAll('.run-item').forEach((el) => {
    el.addEventListener('click', () => selectRun(el.dataset.runId));
  });

  document.getElementById('btn-close-detail')?.addEventListener('click', () => {
    state.selectedRunId = null;
    state.selectedRunDetail = null;
    render();
  });

  document.getElementById('btn-send-to-chat')?.addEventListener('click', () => {
    if (state.selectedRunDetail?.run) sendRunToChat(state.selectedRunDetail.run);
  });

  if (state.tab === 'settings' && state.configDraft) {
    document.getElementById('cfg-codex-bin')?.addEventListener('input', (e) => {
      state.configDraft.codex.bin = e.target.value;
    });
    document.getElementById('cfg-codex-model')?.addEventListener('input', (e) => {
      state.configDraft.codex.modelLabel = e.target.value;
    });
    document.getElementById('cfg-dsh-bin')?.addEventListener('input', (e) => {
      state.configDraft.dsh.bin = e.target.value;
    });
    document.getElementById('cfg-dsh-profile')?.addEventListener('input', (e) => {
      state.configDraft.dsh.profile = e.target.value;
    });
    document.getElementById('cfg-dsh-model')?.addEventListener('input', (e) => {
      state.configDraft.dsh.modelLabel = e.target.value;
    });
    document.getElementById('cfg-agy-model')?.addEventListener('input', (e) => {
      state.configDraft.antigravity.modelLabel = e.target.value;
    });
    document.getElementById('cfg-persona')?.addEventListener('change', (e) => {
      state.configDraft.persona = e.target.value;
    });
    document.getElementById('cfg-extra-paths')?.addEventListener('input', (e) => {
      state.configDraft.extraPaths = e.target.value
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
    });
    document.getElementById('cfg-dsh-timeout')?.addEventListener('input', (e) => {
      state.configDraft.dsh.timeoutSec = Number(e.target.value) || 600;
    });
    document.getElementById('cfg-codex-plan-timeout')?.addEventListener('input', (e) => {
      state.configDraft.codex.planTimeoutSec = Number(e.target.value) || 600;
    });
    document.getElementById('cfg-codex-exec-timeout')?.addEventListener('input', (e) => {
      state.configDraft.codex.execTimeoutSec = Number(e.target.value) || 900;
    });
    document.getElementById('cfg-demo-mode')?.addEventListener('change', (e) => {
      state.configDraft.demoMode = e.target.checked;
    });
    document.getElementById('config-form')?.addEventListener('submit', handleSaveConfig);
    document.getElementById('btn-clear-history')?.addEventListener('click', handleClearHistory);
  }

  const logBox = document.getElementById('live-log-box');
  if (logBox) logBox.scrollTop = logBox.scrollHeight;
}

async function boot() {
  render();
  if (isEmbeddedMcpApp) {
    mcpApp = new App({ name: 'AI 中台', version: APP_VERSION }, {});
    mcpApp.ontoolinput = ({ arguments: args }) => {
      if (args?.tab) state.tab = args.tab;
      render();
    };
    mcpApp.ontoolresult = (result) => {
      if (result?.structuredContent?.agents) {
        if (result.structuredContent.initialTab) state.tab = result.structuredContent.initialTab;
        state.snapshot = result.structuredContent;
        syncConfigDraft(state.snapshot);
        render();
        scheduleNextPoll();
      }
    };
    mcpApp.onhostcontextchanged = (ctx) => {
      if (ctx?.theme) applyDocumentTheme(ctx.theme);
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };

    await mcpApp.connect();
    const ctx = mcpApp.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    state.capabilities = mcpApp.getHostCapabilities() || {};
    await refreshState();
  } else {
    await refreshState();
    try {
      eventSource = new EventSource('/api/events');
      eventSource.addEventListener('state', (evt) => {
        try {
          const snap = JSON.parse(evt.data);
          state.snapshot = snap;
          if (state.usageWindow === '7d' && snap.usage7d) {
            state.usageReport = snap.usage7d;
          }
          syncConfigDraft(snap);
          render();
        } catch {
          // ignore parse error
        }
      });
      eventSource.addEventListener('log', (evt) => {
        try {
          const entry = JSON.parse(evt.data);
          if (state.snapshot) {
            state.snapshot.latestLogs = [...(state.snapshot.latestLogs || []).slice(-39), entry];
            render();
          }
        } catch {
          // ignore
        }
      });
    } catch {
      setInterval(refreshState, 3000);
    }
  }
}

boot();
