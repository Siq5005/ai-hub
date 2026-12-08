import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  BookMarked,
  ChevronRight,
  FolderKanban,
  FolderPlus,
  GitCompareArrows,
  History,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Radar,
  Radio,
  SlidersHorizontal,
  TerminalSquare,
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

function PrtsEmblem() {
  return (
    <svg className="h-6 w-6 shrink-0" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
      <polygon points="14,1.5 26.5,14 14,26.5 1.5,14" stroke="#F4B400" strokeWidth="1.6" fill="#141417" />
      <polygon points="14,6.5 21.5,14 14,21.5 6.5,14" fill="#F4B400" />
      <rect x="12.5" y="12.5" width="3" height="3" fill="#080809" />
    </svg>
  );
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
            setAuthError(err instanceof Error ? err.message : '一次性引导码已过期，请使用本地令牌接入');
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
            ? '◆'
            : id === 'codex'
              ? '▲'
              : '●');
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
        showToast('弹窗被浏览器拦截，已自动切至右侧干员终端分屏');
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
      showToast(`已接入部署目录：${res.workspace.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '接入目录失败');
    }
  };

  const handleCreateConversation = async () => {
    if (!activeWorkspaceId) {
      setShowAddWs(true);
      showToast('请先在左侧接入项目部署目录');
      return;
    }
    try {
      const res = await api.createConversation({
        workspace_id: activeWorkspaceId,
        title: `作战会话 #${conversations.length + 1}`,
        mode: 'war_room',
        lead_adapter_id: 'codex',
      });
      await refreshConversations(activeWorkspaceId);
      setActiveConversationId(res.conversation.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建会话失败');
    }
  };

  const handleArchiveConversation = async (id: string) => {
    try {
      await api.updateConversation(id, { archived: true });
      await refreshConversations(activeWorkspaceId);
      showToast('已归档作战会话');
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
      <div className="flex h-screen items-center justify-center bg-[#080809] font-mono text-xs uppercase tracking-widest text-zinc-500">
        PRTS // VERIFYING SESSION...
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

  if (standaloneRunId) {
    return (
      <div className="h-screen w-screen overflow-hidden bg-[#080809]">
        <RunProcessView standalone runId={standaloneRunId} />
      </div>
    );
  }

  const activeRunCount = snapshot?.activeRuns?.length || 0;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#080809] text-zinc-100">
      {/* PRTS Tactical Top Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-white/[0.09] bg-[#0e0e10] px-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setLeftOpen((o) => !o)}
            title="折叠/展开左侧栏"
            className="prts-btn rounded-[2px] p-1.5 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100"
          >
            {leftOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
          </button>

          <div className="flex items-center gap-2.5">
            <PrtsEmblem />
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-bold tracking-tight text-zinc-100">AI HUB</span>
              <span className="hidden font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500 sm:inline">
                PRTS // v3.0
              </span>
            </div>
          </div>

          <span
            className={`hidden items-center gap-1.5 rounded-[2px] border px-2 py-0.5 font-mono text-[10.5px] sm:inline-flex ${
              activeRunCount > 0
                ? 'border-cyan-400/35 bg-cyan-500/10 text-cyan-300'
                : 'border-white/[0.09] bg-[#141417] text-zinc-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                activeRunCount > 0 ? 'bg-cyan-400 animate-live-dot' : 'bg-emerald-400'
              }`}
            />
            {activeRunCount > 0 ? `ACTIVE · ${activeRunCount} 干员执行中` : 'SYS.ONLINE · 待命'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Right pane tactical navigation */}
          <div className="hidden items-center gap-0.5 rounded-[3px] border border-white/[0.09] bg-[#080809] p-0.5 md:flex">
            {[
              { id: 'process', label: '干员终端', icon: TerminalSquare, badge: openRunTabs.length || undefined },
              { id: 'diff', label: '代码差异', icon: GitCompareArrows },
              { id: 'contracts', label: '协议档案', icon: BookMarked, badge: snapshot?.contracts?.length || undefined },
              { id: 'analytics', label: '算力拓扑', icon: Radar },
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
                  className={`prts-btn inline-flex items-center gap-1.5 rounded-[2px] px-2.5 py-1 text-xs font-medium ${
                    active
                      ? 'bg-[#F4B400] font-semibold text-black'
                      : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                  {item.badge ? (
                    <span
                      className={`rounded-[2px] px-1 font-mono text-[10px] tabular-nums ${
                        active ? 'bg-black/20 text-black' : 'bg-white/[0.08] text-zinc-300'
                      }`}
                    >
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
            title="终端配置与多宿主接入"
            className="prts-btn inline-flex items-center gap-1.5 rounded-[2px] border border-white/[0.1] bg-[#141417] px-2.5 py-1.5 text-xs text-zinc-300 hover:border-[#F4B400]/50 hover:text-[#F4B400]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">终端配置</span>
          </button>

          <button
            type="button"
            onClick={() => setRightOpen((o) => !o)}
            title="折叠/展开右侧检视栏"
            className="prts-btn rounded-[2px] p-1.5 text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100"
          >
            {rightOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={handleLogout}
            title="锁定终端会话"
            className="prts-btn rounded-[2px] p-1.5 text-zinc-500 hover:bg-white/[0.06] hover:text-rose-400"
          >
            <Lock className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Interruptible PRTS Toast */}
      {toast && (
        <div className="prts-toast fixed bottom-5 right-5 z-50 border border-[#F4B400]/45 border-l-2 border-l-[#F4B400] bg-[#121215]/95 px-4 py-2.5 text-xs font-medium text-zinc-100 shadow-2xl backdrop-blur">
          {toast}
        </div>
      )}

      {/* Main 3-Column Tactical Layout */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar */}
        {leftOpen && (
          <aside className="flex w-64 shrink-0 flex-col border-r border-white/[0.08] bg-[#0c0c0e]">
            {/* Workspaces */}
            <div className="border-b border-white/[0.08] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                  <FolderKanban className="h-3 w-3 text-[#F4B400]" />
                  部署目录
                </span>
                <button
                  type="button"
                  onClick={() => setShowAddWs((v) => !v)}
                  className="prts-btn inline-flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[11px] font-medium text-[#F4B400] hover:bg-[#F4B400]/10"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  接入
                </button>
              </div>

              {showAddWs && (
                <form
                  onSubmit={handleAddWorkspace}
                  className="mb-2.5 space-y-1.5 rounded-[3px] border border-white/[0.1] bg-[#080809] p-2.5"
                >
                  <input
                    value={wsPathInput}
                    onChange={(e) => setWsPathInput(e.target.value)}
                    placeholder="/abs/path/to/project"
                    className="w-full rounded-[2px] border border-white/[0.1] bg-[#121215] px-2 py-1 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-[#F4B400] focus:outline-none"
                  />
                  <input
                    value={wsNameInput}
                    onChange={(e) => setWsNameInput(e.target.value)}
                    placeholder="目录代号（可选）"
                    className="w-full rounded-[2px] border border-white/[0.1] bg-[#121215] px-2 py-1 text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-[#F4B400] focus:outline-none"
                  />
                  <div className="flex justify-end gap-1 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setShowAddWs(false)}
                      className="prts-btn rounded-[2px] px-2 py-0.5 text-[11px] text-zinc-400 hover:text-zinc-200"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="prts-btn rounded-[2px] bg-[#F4B400] px-2.5 py-0.5 text-[11px] font-bold text-black hover:bg-[#fbbf24]"
                    >
                      确认接入
                    </button>
                  </div>
                </form>
              )}

              <div className="space-y-1">
                {workspaces.length === 0 ? (
                  <div className="rounded-[2px] border border-dashed border-white/[0.1] p-2.5 text-center text-[11px] text-zinc-500">
                    尚未接入代码目录
                  </div>
                ) : (
                  workspaces.map((ws) => {
                    const selected = ws.id === activeWorkspaceId;
                    return (
                      <button
                        key={ws.id}
                        type="button"
                        onClick={() => setActiveWorkspaceId(ws.id)}
                        className={`prts-btn flex w-full items-center gap-2 rounded-[2px] border-l-2 px-2.5 py-1.5 text-left text-xs ${
                          selected
                            ? 'border-l-[#F4B400] bg-[#18181c] font-semibold text-zinc-100'
                            : 'border-l-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                        }`}
                      >
                        <FolderKanban className={`h-3.5 w-3.5 shrink-0 ${selected ? 'text-[#F4B400]' : 'text-zinc-500'}`} />
                        <span className="truncate">{ws.name}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* War Room Sessions */}
            <div className="flex min-h-0 flex-1 flex-col p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                  <Radio className="h-3 w-3 text-[#F4B400]" />
                  作战会话
                </span>
                <button
                  type="button"
                  onClick={handleCreateConversation}
                  className="prts-btn inline-flex items-center gap-1 rounded-[2px] border border-[#F4B400]/40 bg-[#F4B400]/15 px-2 py-0.5 text-[11px] font-semibold text-[#F4B400] hover:bg-[#F4B400]/25"
                >
                  <Plus className="h-3 w-3" />
                  新建
                </button>
              </div>

              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
                {conversations.length === 0 ? (
                  <div className="py-6 text-center text-[11px] text-zinc-500">点击「新建」开启作战会话</div>
                ) : (
                  conversations.map((conv) => {
                    const selected = conv.id === activeConversationId;
                    return (
                      <div
                        key={conv.id}
                        className={`group flex items-center justify-between gap-1 rounded-[2px] border-l-2 px-2.5 py-2 text-xs ${
                          selected
                            ? 'border-l-[#F4B400] bg-[#18181c] font-medium text-zinc-100'
                            : 'border-l-transparent text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveConversationId(conv.id)}
                          className="min-w-0 flex-1 truncate text-left"
                        >
                          <div className="truncate">{conv.title}</div>
                          <div className="mt-0.5 font-mono text-[10px] text-zinc-500 tabular-nums">
                            {formatClock(conv.updated_at)}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleArchiveConversation(conv.id)}
                          title="归档会话"
                          className="prts-btn hidden rounded-[2px] p-1 text-zinc-500 hover:bg-white/[0.08] hover:text-zinc-200 group-hover:inline-flex"
                        >
                          <Archive className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Recent Global Runs */}
            <div className="border-t border-white/[0.08] p-3">
              <div className="mb-1.5 flex items-center justify-between font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                <span className="inline-flex items-center gap-1.5">
                  <History className="h-3 w-3" />
                  近期记录 ({snapshot?.recentRuns?.length || 0})
                </span>
              </div>
              <div className="max-h-36 space-y-1 overflow-y-auto">
                {(snapshot?.recentRuns || []).slice(0, 6).map((r) => {
                  const disp = agentDisplay(r.agent_id);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => handleInspectRun(r.id)}
                      className="prts-btn flex w-full items-center justify-between gap-2 rounded-[2px] px-2 py-1 text-left text-[11px] text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100"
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

        {/* Center Stage: Unified Eta-Style Tactical War Room */}
        <main className="min-w-0 flex-1 bg-[#080809]">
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

        {/* Right Split Inspector */}
        {rightOpen && (
          <aside className="flex w-[420px] shrink-0 flex-col border-l border-white/[0.08] bg-[#0c0c0e] xl:w-[460px]">
            <div className="flex items-center gap-1 border-b border-white/[0.08] px-2.5 py-2 md:hidden">
              {(['process', 'diff', 'contracts', 'analytics'] as RightTab[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setRightTab(t)}
                  className={`prts-btn rounded-[2px] px-2 py-1 text-[11px] font-medium ${
                    rightTab === t ? 'bg-[#F4B400] font-semibold text-black' : 'text-zinc-400'
                  }`}
                >
                  {t === 'process' ? '终端' : t === 'diff' ? '差异' : t === 'contracts' ? '档案' : '拓扑'}
                </button>
              ))}
            </div>

            {rightTab === 'process' && (
              <div className="flex min-h-0 flex-1 flex-col">
                {openRunTabs.length > 0 && (
                  <div className="flex items-center gap-1 overflow-x-auto border-b border-white/[0.08] bg-[#080809] px-2 py-1.5">
                    {openRunTabs.map((rid) => {
                      const run = snapshot?.recentRuns?.find((r) => r.id === rid);
                      const active = rid === activeRunTab;
                      return (
                        <div
                          key={rid}
                          className={`inline-flex shrink-0 items-center gap-1 rounded-[2px] border px-2 py-1 text-[11px] ${
                            active
                              ? 'border-[#F4B400]/55 bg-[#F4B400]/15 text-[#F4B400]'
                              : 'border-white/[0.07] bg-[#121215] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setActiveRunTab(rid)}
                            className="max-w-[120px] truncate font-medium"
                          >
                            {run ? `${agentDisplay(run.agent_id).icon} ${run.title}` : rid.slice(0, 12)}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCloseRunTab(rid)}
                            className="rounded-[2px] p-0.5 hover:bg-white/[0.1]"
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
                    <div className="font-mono text-[10.5px] uppercase tracking-widest text-zinc-500">
                      SELECT OPERATOR STREAM
                    </div>
                    {(snapshot?.recentRuns || []).slice(0, 15).map((r) => {
                      const disp = agentDisplay(r.agent_id);
                      return (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => handleInspectRun(r.id)}
                          className="prts-btn prts-card-hover flex w-full flex-col rounded-[3px] border border-white/[0.08] bg-[#121215] p-3 text-left"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-zinc-100">
                              {disp.icon} {r.title}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-zinc-400">{r.status}</span>
                          </div>
                          <div className="mt-1 flex items-center gap-2 font-mono text-[10.5px] text-zinc-500 tabular-nums">
                            <span>{formatClock(r.started_at)}</span>
                            <span>{formatDuration(r.duration_ms)}</span>
                            <span>{r.action}</span>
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

      {/* Settings & Multi-Host Setup Modal */}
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
