import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  ChevronRight,
  FileDiff,
  FolderGit2,
  FolderPlus,
  Layers,
  LogOut,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  ScrollText,
  Settings,
  Terminal,
  X,
} from 'lucide-react';
import { api, formatClock, formatDuration, setCsrfToken } from './lib/api';
import type {
  ConversationRecord,
  DashboardSnapshot,
  WorkspaceRecord,
} from './lib/types';
import { AnalyticsPane } from './components/AnalyticsPane';
import { AuthGate } from './components/AuthGate';
import { ContractsPane } from './components/ContractsPane';
import { DiffViewer } from './components/DiffViewer';
import { RunProcessView } from './components/RunProcessView';
import { SettingsModal } from './components/SettingsModal';
import { WarRoom } from './components/WarRoom';

type RightTab = 'process' | 'diff' | 'contracts' | 'analytics';

function matchStandaloneRunId(): string | null {
  const m = window.location.pathname.match(/^\/runs\/([^/]+)$/);
  return m ? decodeURIComponent(m[1]) : null;
}

export function App() {
  const standaloneRunId = useMemo(() => matchStandaloneRunId(), []);

  const [authReady, setAuthReady] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [authError, setAuthError] = useState('');

  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);

  const [leftOpen, setLeftOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1024 : true));
  const [rightOpen, setRightOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1200 : true));
  const [rightTab, setRightTab] = useState<RightTab>('analytics');
  const [openRunTabs, setOpenRunTabs] = useState<string[]>([]);
  const [activeRunTab, setActiveRunTab] = useState<string | null>(null);

  const [showAddWs, setShowAddWs] = useState(false);
  const [wsPathInput, setWsPathInput] = useState('');
  const [wsNameInput, setWsNameInput] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [toast, setToast] = useState('');

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? '' : curr));
    }, 3200);
  }, []);

  // Bootstrap / session check
  useEffect(() => {
    const initAuth = async () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const bootstrap = params.get('bootstrap');
        if (bootstrap) {
          params.delete('bootstrap');
          const cleanUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
          window.history.replaceState({}, '', cleanUrl);
          try {
            await api.exchangeBootstrap(bootstrap);
            setAuthenticated(true);
            setAuthReady(true);
            return;
          } catch (err) {
            setAuthError(err instanceof Error ? err.message : '一次性引导码已过期，请使用本地 Token 登录');
          }
        }
        const sess = await api.getSession();
        if (sess.authenticated && sess.csrfToken) {
          setCsrfToken(sess.csrfToken);
          setAuthenticated(true);
        } else {
          setAuthenticated(false);
        }
      } catch {
        setAuthenticated(false);
      } finally {
        setAuthReady(true);
      }
    };
    initAuth();
  }, []);

  const refreshHubState = useCallback(async () => {
    try {
      const [snap, wsRes] = await Promise.all([api.getState(), api.listWorkspaces()]);
      setSnapshot(snap);
      setWorkspaces(wsRes.workspaces);
      setActiveWorkspaceId((prev) => {
        if (prev && wsRes.workspaces.some((w) => w.id === prev)) return prev;
        return wsRes.workspaces[0]?.id ?? null;
      });
    } catch {
      // ignore transient error
    }
  }, []);

  const refreshConversations = useCallback(async (workspaceId: string | null) => {
    if (!workspaceId) {
      setConversations([]);
      setActiveConversationId(null);
      return;
    }
    try {
      const res = await api.listConversations(workspaceId);
      setConversations(res.conversations);
      setActiveConversationId((prev) => {
        if (prev && res.conversations.some((c) => c.id === prev)) return prev;
        return res.conversations[0]?.id ?? null;
      });
    } catch {
      // ignore
    }
  }, []);

  // Connect live SSE once authenticated (main workspace mode)
  useEffect(() => {
    if (!authenticated || standaloneRunId) return;
    refreshHubState();

    const es = new EventSource('/api/events');
    es.addEventListener('state', (evt) => {
      try {
        const snap = JSON.parse((evt as MessageEvent).data) as DashboardSnapshot;
        setSnapshot(snap);
      } catch {
        // ignore
      }
    });
    return () => es.close();
  }, [authenticated, standaloneRunId, refreshHubState]);

  useEffect(() => {
    if (!authenticated || standaloneRunId) return;
    refreshConversations(activeWorkspaceId);
  }, [authenticated, standaloneRunId, activeWorkspaceId, refreshConversations]);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId]
  );

  const agentDisplay = useCallback(
    (id: string) => {
      const agent = snapshot?.agents?.find((a) => a.id === id);
      const isNeon =
        snapshot?.config?.persona === 'neon-trio' ||
        snapshot?.agents?.find((a) => a.id === 'antigravity')?.name === '氖基米';
      const preset = snapshot?.personaPresets?.[isNeon ? 'neon-trio' : 'default'];
      const icon =
        preset?.[id]?.icon ||
        (isNeon
          ? id === 'antigravity'
            ? '🐱'
            : id === 'codex'
              ? '🐉'
              : '🐳'
          : id === 'antigravity'
            ? '🎯'
            : id === 'codex'
              ? '⚙️'
              : '🔍');
      const name = agent?.name || preset?.[id]?.name || id;
      return { icon, name };
    },
    [snapshot]
  );

  const handleInspectRun = useCallback((runId: string) => {
    setOpenRunTabs((prev) => (prev.includes(runId) ? prev : [runId, ...prev].slice(0, 8)));
    setActiveRunTab(runId);
    setRightTab('process');
    setRightOpen(true);
  }, []);

  const handlePopOutRun = useCallback(
    (runId: string) => {
      const url = `/runs/${encodeURIComponent(runId)}`;
      const win = window.open(url, `ai_hub_run_${runId}`, 'width=940,height=740,noopener');
      if (!win) {
        handleInspectRun(runId);
        showToast('浏览器拦截了弹窗，已自动在右侧子代理分屏打开');
      }
    },
    [handleInspectRun, showToast]
  );

  const handleCloseRunTab = (runId: string) => {
    setOpenRunTabs((prev) => {
      const next = prev.filter((id) => id !== runId);
      setActiveRunTab((curr) => (curr === runId ? next[0] ?? null : curr));
      return next;
    });
  };

  const handleAddWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = wsPathInput.trim();
    if (!cleaned) return;
    try {
      const res = await api.upsertWorkspace({
        root_path: cleaned,
        name: wsNameInput.trim() || undefined,
      });
      setWsPathInput('');
      setWsNameInput('');
      setShowAddWs(false);
      await refreshHubState();
      setActiveWorkspaceId(res.workspace.id);
      showToast(`已接入工作区：${res.workspace.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '添加工作区失败');
    }
  };

  const handleCreateConversation = async () => {
    if (!activeWorkspaceId) {
      setShowAddWs(true);
      showToast('请先添加一个本地项目工作区');
      return;
    }
    try {
      const res = await api.createConversation({
        workspace_id: activeWorkspaceId,
        title: `作战室 #${conversations.length + 1}`,
        mode: 'war_room',
        lead_adapter_id: 'codex',
      });
      await refreshConversations(activeWorkspaceId);
      setActiveConversationId(res.conversation.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建对话失败');
    }
  };

  const handleArchiveConversation = async (id: string) => {
    try {
      await api.updateConversation(id, { archived: true });
      await refreshConversations(activeWorkspaceId);
      showToast('已归档会话');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '归档失败');
    }
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } finally {
      setAuthenticated(false);
    }
  };

  if (!authReady) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#090b10] text-xs text-zinc-400">
        正在验证安全会话...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <AuthGate
        initialError={authError}
        onAuthenticated={() => {
          setAuthenticated(true);
          setAuthError('');
        }}
      />
    );
  }

  // Dedicated pop-out sub-agent process sub-window (/runs/:id)
  if (standaloneRunId) {
    return (
      <div className="h-screen w-screen overflow-hidden bg-[#090b10]">
        <RunProcessView standalone runId={standaloneRunId} />
      </div>
    );
  }

  const activeRunCount = snapshot?.activeRuns?.length || 0;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#090b10] text-zinc-100">
      {/* Top Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-white/[0.07] bg-[#0c0f16] px-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setLeftOpen((o) => !o)}
            title="切换左侧工作区栏"
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
          >
            {leftOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
          </button>
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-sky-400/25 bg-sky-500/10 text-sm">
              {agentDisplay('antigravity').icon}
            </span>
            <span className="text-sm font-semibold tracking-tight text-zinc-100">AI Hub</span>
            <span className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-zinc-400">
              v3.0
            </span>
          </div>
          <span className="hidden items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 py-0.5 text-[11px] text-zinc-300 sm:inline-flex">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                activeRunCount > 0 ? 'bg-sky-400 animate-live-dot' : 'bg-emerald-400'
              }`}
            />
            {activeRunCount > 0 ? `运行中 (${activeRunCount})` : '核心在线'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Right pane quick switchers */}
          <div className="hidden items-center gap-1 rounded-lg border border-white/[0.07] bg-[#090b10] p-0.5 md:flex">
            {[
              { id: 'process', label: '子代理过程', icon: Terminal, badge: openRunTabs.length || undefined },
              { id: 'diff', label: 'Git Diff', icon: FileDiff },
              { id: 'contracts', label: '契约决策', icon: ScrollText, badge: snapshot?.contracts?.length || undefined },
              { id: 'analytics', label: '拓扑用量', icon: Activity },
            ].map((item) => {
              const Icon = item.icon;
              const active = rightOpen && rightTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setRightTab(item.id as RightTab);
                    setRightOpen(true);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'bg-sky-500/20 text-sky-200'
                      : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                  {item.badge ? (
                    <span className="rounded bg-white/[0.08] px-1 text-[10px] tabular-nums text-zinc-300">
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setShowSettings(true)}
            title="中台设置与宿主接入向导"
            className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1.5 text-xs text-zinc-300 transition hover:bg-white/[0.08]"
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">设置</span>
          </button>

          <button
            type="button"
            onClick={() => setRightOpen((o) => !o)}
            title="切换右侧检视栏"
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
          >
            {rightOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={handleLogout}
            title="锁定会话"
            className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-white/[0.06] hover:text-rose-300"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Toast Banner */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 rounded-xl border border-sky-400/30 bg-[#141a29]/95 px-4 py-2.5 text-xs font-medium text-sky-100 shadow-2xl backdrop-blur">
          {toast}
        </div>
      )}

      {/* Main 3-Column Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar: Workspaces & Conversations */}
        {leftOpen && (
          <aside className="flex w-64 shrink-0 flex-col border-r border-white/[0.07] bg-[#0b0e15]">
            {/* Workspaces Section */}
            <div className="border-b border-white/[0.07] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">
                  项目工作区
                </span>
                <button
                  type="button"
                  onClick={() => setShowAddWs((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-sky-400 hover:bg-sky-500/10"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  添加
                </button>
              </div>

              {showAddWs && (
                <form onSubmit={handleAddWorkspace} className="mb-2.5 space-y-1.5 rounded-lg border border-white/[0.08] bg-[#090b10] p-2">
                  <input
                    value={wsPathInput}
                    onChange={(e) => setWsPathInput(e.target.value)}
                    placeholder="/abs/path/to/project"
                    className="w-full rounded border border-white/[0.08] bg-[#0e1118] px-2 py-1 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-sky-400/50 focus:outline-none"
                  />
                  <input
                    value={wsNameInput}
                    onChange={(e) => setWsNameInput(e.target.value)}
                    placeholder="显示名称（可选）"
                    className="w-full rounded border border-white/[0.08] bg-[#0e1118] px-2 py-1 text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-sky-400/50 focus:outline-none"
                  />
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setShowAddWs(false)}
                      className="rounded px-2 py-0.5 text-[11px] text-zinc-400 hover:text-zinc-200"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="rounded bg-sky-500 px-2.5 py-0.5 text-[11px] font-semibold text-slate-950 hover:bg-sky-400"
                    >
                      接入
                    </button>
                  </div>
                </form>
              )}

              <div className="space-y-1">
                {workspaces.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-white/[0.08] p-2.5 text-center text-[11px] text-zinc-500">
                    暂无工作区，点击右上角「添加」
                  </div>
                ) : (
                  workspaces.map((ws) => {
                    const selected = ws.id === activeWorkspaceId;
                    return (
                      <button
                        key={ws.id}
                        type="button"
                        onClick={() => setActiveWorkspaceId(ws.id)}
                        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                          selected
                            ? 'bg-sky-500/15 font-medium text-sky-200 ring-1 ring-sky-400/25'
                            : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                        }`}
                      >
                        <FolderGit2 className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{ws.name}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Conversations Section */}
            <div className="flex min-h-0 flex-1 flex-col p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">
                  作战室会话
                </span>
                <button
                  type="button"
                  onClick={handleCreateConversation}
                  className="inline-flex items-center gap-1 rounded-md bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25"
                >
                  <MessageSquarePlus className="h-3 w-3" />
                  新建
                </button>
              </div>

              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
                {conversations.length === 0 ? (
                  <div className="py-6 text-center text-[11px] text-zinc-500">点击「新建」开启多 Agent 作战室</div>
                ) : (
                  conversations.map((conv) => {
                    const selected = conv.id === activeConversationId;
                    return (
                      <div
                        key={conv.id}
                        className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-2 text-xs transition ${
                          selected
                            ? 'bg-white/[0.08] font-medium text-zinc-100'
                            : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveConversationId(conv.id)}
                          className="min-w-0 flex-1 truncate text-left"
                        >
                          <div className="truncate">{conv.title}</div>
                          <div className="mt-0.5 text-[10px] text-zinc-500 tabular-nums">
                            {formatClock(conv.updated_at)}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleArchiveConversation(conv.id)}
                          title="归档会话"
                          className="hidden rounded p-1 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200 group-hover:inline-flex"
                        >
                          <Archive className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Recent Global Runs Quick Strip */}
            <div className="border-t border-white/[0.07] p-3">
              <div className="mb-1.5 flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">
                <span>近期任务 ({snapshot?.recentRuns?.length || 0})</span>
                <Layers className="h-3 w-3" />
              </div>
              <div className="max-h-36 space-y-1 overflow-y-auto">
                {(snapshot?.recentRuns || []).slice(0, 6).map((r) => {
                  const disp = agentDisplay(r.agent_id);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => handleInspectRun(r.id)}
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] text-zinc-400 transition hover:bg-white/[0.05] hover:text-zinc-100"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span>{disp.icon}</span>
                        <span className="truncate">{r.title}</span>
                      </span>
                      <ChevronRight className="h-3 w-3 shrink-0 text-zinc-600" />
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>
        )}

        {/* Center Stage: Unified Eta-Style War Room */}
        <main className="min-w-0 flex-1 bg-[#090b10]">
          <WarRoom
            workspace={activeWorkspace}
            conversationId={activeConversationId}
            agentDisplay={agentDisplay}
            onInspectRun={handleInspectRun}
            onPopOutRun={handlePopOutRun}
            onToast={showToast}
            onCreateConversation={handleCreateConversation}
          />
        </main>

        {/* Right Split Panel: Multi-Tab Sub-Agent Process / Git Diff / Contracts / Analytics */}
        {rightOpen && (
          <aside className="flex w-[420px] shrink-0 flex-col border-l border-white/[0.07] bg-[#0c0f16] xl:w-[460px]">
            {/* Mobile/Compact tab bar */}
            <div className="flex items-center gap-1 border-b border-white/[0.07] px-2.5 py-2 md:hidden">
              {(['process', 'diff', 'contracts', 'analytics'] as RightTab[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setRightTab(t)}
                  className={`rounded-md px-2 py-1 text-[11px] font-medium ${
                    rightTab === t ? 'bg-sky-500/20 text-sky-200' : 'text-zinc-400'
                  }`}
                >
                  {t === 'process' ? '过程' : t === 'diff' ? 'Diff' : t === 'contracts' ? '契约' : '用量'}
                </button>
              ))}
            </div>

            {rightTab === 'process' && (
              <div className="flex min-h-0 flex-1 flex-col">
                {openRunTabs.length > 0 && (
                  <div className="flex items-center gap-1 overflow-x-auto border-b border-white/[0.07] bg-[#090b10] px-2 py-1.5">
                    {openRunTabs.map((rid) => {
                      const run = snapshot?.recentRuns?.find((r) => r.id === rid);
                      const active = rid === activeRunTab;
                      return (
                        <div
                          key={rid}
                          className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] transition ${
                            active
                              ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/30'
                              : 'bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setActiveRunTab(rid)}
                            className="max-w-[110px] truncate"
                          >
                            {run ? `${agentDisplay(run.agent_id).icon} ${run.title}` : rid.slice(0, 12)}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCloseRunTab(rid)}
                            className="rounded p-0.5 hover:bg-white/[0.1]"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {activeRunTab ? (
                  <div className="min-h-0 flex-1">
                    <RunProcessView
                      runId={activeRunTab}
                      onClose={() => handleCloseRunTab(activeRunTab)}
                      onPopOut={handlePopOutRun}
                      onAgentLabel={(id) => `${agentDisplay(id).icon} ${agentDisplay(id).name}`}
                    />
                  </div>
                ) : (
                  <div className="flex-1 space-y-2 overflow-y-auto p-4">
                    <div className="text-xs font-semibold text-zinc-300">选择一条任务查看子代理过程</div>
                    {(snapshot?.recentRuns || []).slice(0, 15).map((r) => {
                      const disp = agentDisplay(r.agent_id);
                      return (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => handleInspectRun(r.id)}
                          className="flex w-full flex-col rounded-xl border border-white/[0.07] bg-[#111520] p-3 text-left transition hover:border-sky-400/35"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-zinc-100">
                              {disp.icon} {r.title}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-zinc-400">{r.status}</span>
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-[10.5px] text-zinc-500 tabular-nums">
                            <span>{formatClock(r.started_at)}</span>
                            <span>{formatDuration(r.duration_ms)}</span>
                            <span className="font-mono">{r.action}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {rightTab === 'diff' && <DiffViewer workspaceId={activeWorkspaceId} />}

            {rightTab === 'contracts' && (
              <ContractsPane
                contracts={snapshot?.contracts || []}
                activeWorkspacePath={activeWorkspace?.root_path}
                onRefresh={refreshHubState}
                onToast={showToast}
              />
            )}

            {rightTab === 'analytics' && snapshot && (
              <AnalyticsPane
                snapshot={snapshot}
                agentDisplay={agentDisplay}
                onRefresh={refreshHubState}
                onToast={showToast}
              />
            )}
          </aside>
        )}
      </div>

      {/* Settings & Host Setup Wizard Modal */}
      {showSettings && snapshot && (
        <SettingsModal
          snapshot={snapshot}
          onClose={() => setShowSettings(false)}
          onSaved={(updated) => setSnapshot(updated)}
          onToast={showToast}
        />
      )}
    </div>
  );
}
