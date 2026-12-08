import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Archive,
  ChevronRight,
  ExternalLink,
  FileText,
  Folder,
  FolderPlus,
  GitCompareArrows,
  History,
  Lock,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Settings,
  Sun,
  Terminal,
  X,
} from 'lucide-react';
import { api, formatClock, formatDuration, setCsrfToken } from './lib/api';
import { connectMcpApp, isEmbeddedMcpApp, onMcpInitialTab, onMcpSnapshot, onMcpTheme } from './lib/mcpBridge';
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
type ThemeMode = 'dark' | 'light';

function matchStandaloneRunId(): string | null {
  const m = window.location.pathname.match(/^\/runs\/([^/]+)$/);
  return m ? decodeURIComponent(m[1]) : null;
}

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem('ai-hub-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore
  }
  return 'dark';
}

function BrandMark() {
  return (
    <div className="ui-btn-primary flex h-7 w-7 shrink-0 items-center justify-center rounded-lg shadow-xs">
      <Terminal className="h-3.5 w-3.5 stroke-[2.4]" />
    </div>
  );
}

export function App() {
  const standaloneRunId = useMemo(() => matchStandaloneRunId(), []);

  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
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
  const [mcpConnected, setMcpConnected] = useState(!isEmbeddedMcpApp);
  const convReqSeqRef = useRef(0);

  const selectWorkspace = useCallback((workspaceId: string | null) => {
    setActiveWorkspaceId((prev) => {
      if (prev === workspaceId) return prev;
      setConversations([]);
      setActiveConversationId(null);
      return workspaceId;
    });
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      window.localStorage.setItem('ai-hub-theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? '' : curr));
    }, 3200);
  }, []);

  useEffect(() => {
    if (isEmbeddedMcpApp) {
      let active = true;
      const offSnap = onMcpSnapshot((snap) => {
        if (active) {
          setSnapshot(snap);
          setMcpConnected(true);
        }
      });
      const offTheme = onMcpTheme((t) => {
        if (active) setTheme(t);
      });
      const offTab = onMcpInitialTab((tab) => {
        if (!active) return;
        if (tab === 'settings') setShowSettings(true);
        else if (tab === 'runs' || tab === 'process') setRightTab('process');
        else if (tab === 'contracts') setRightTab('contracts');
        else setRightTab('analytics');
      });
      connectMcpApp()
        .then((app) => {
          if (!app) throw new Error('bridge unavailable');
          if (active) setMcpConnected(true);
          return api.getState();
        })
        .then((snap) => {
          if (active) setSnapshot(snap);
        })
        .catch(() => {
          if (active) setMcpConnected(false);
        })
        .finally(() => {
          if (active) {
            setAuthenticated(true);
            setAuthReady(true);
          }
        });
      return () => {
        active = false;
        offSnap();
        offTheme();
        offTab();
      };
    }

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
            setAuthError(err instanceof Error ? err.message : '一次性引导码已过期，请使用本地令牌登录');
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
      if (isEmbeddedMcpApp) {
        const snap = await api.getState();
        setSnapshot(snap);
        setMcpConnected(true);
        return;
      }
      const [snap, wsRes] = await Promise.all([api.getState(), api.listWorkspaces()]);
      setSnapshot(snap);
      setWorkspaces(wsRes.workspaces);
      setActiveWorkspaceId((prev) => {
        if (prev && wsRes.workspaces.some((w) => w.id === prev)) return prev;
        return wsRes.workspaces[0]?.id ?? null;
      });
    } catch {
      if (isEmbeddedMcpApp) setMcpConnected(false);
    }
  }, []);

  const refreshConversations = useCallback(async (workspaceId: string | null) => {
    const reqId = ++convReqSeqRef.current;
    if (!workspaceId) {
      setConversations([]);
      setActiveConversationId(null);
      return;
    }
    try {
      const res = await api.listConversations(workspaceId);
      if (reqId !== convReqSeqRef.current) return;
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
    if (isEmbeddedMcpApp) {
      const timer = setInterval(refreshHubState, 4000);
      return () => clearInterval(timer);
    }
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
    if (!authenticated || standaloneRunId || isEmbeddedMcpApp) return;
    refreshConversations(activeWorkspaceId);
  }, [authenticated, standaloneRunId, activeWorkspaceId, refreshConversations]);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId]
  );

  const agentDisplay = useCallback(
    (id: string) => {
      const agent = snapshot?.agents?.find((a) => a.id === id);
      const adapter = snapshot?.adapters?.find((a) => a.id === id);
      const isNeon =
        snapshot?.config?.persona === 'neon-trio' ||
        snapshot?.agents?.find((a) => a.id === 'antigravity')?.name === '氖基米';
      const preset = snapshot?.personaPresets?.[isNeon ? 'neon-trio' : 'default'];
      const icon =
        preset?.[id]?.icon ||
        (id === 'claude'
          ? '✦'
          : id === 'gemini'
            ? '◈'
            : adapter?.isCustom
              ? '⚡'
              : isNeon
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
      const name = agent?.name || adapter?.name || preset?.[id]?.name || id;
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
        showToast('浏览器拦截了弹窗，已在右侧分屏打开过程终端');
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
      selectWorkspace(res.workspace.id);
      showToast(`已添加项目目录：${res.workspace.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '添加项目目录失败');
    }
  };

  const handleCreateConversation = async () => {
    if (!activeWorkspaceId) {
      setShowAddWs(true);
      showToast('请先在左侧添加项目目录');
      return;
    }
    try {
      const res = await api.createConversation({
        workspace_id: activeWorkspaceId,
        title: `新对话 #${conversations.length + 1}`,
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
      showToast('已归档对话');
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
      <div className="flex h-screen items-center justify-center text-xs text-[var(--text-muted)]">
        正在校验本地会话...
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
      <div className="h-screen w-screen overflow-hidden p-2.5">
        <div className="ui-pane h-full overflow-hidden rounded-2xl">
          <RunProcessView standalone runId={standaloneRunId} />
        </div>
      </div>
    );
  }

  const activeRunCount = snapshot?.activeRuns?.length || 0;

  if (isEmbeddedMcpApp) {
    return (
      <div className="flex h-screen w-screen flex-col gap-2.5 overflow-hidden p-2.5">
        <header className="ui-pane flex h-12 shrink-0 items-center justify-between rounded-2xl px-3">
          <div className="flex items-center gap-2.5">
            <BrandMark />
            <div className="flex items-baseline gap-2">
              <span className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">AI Hub</span>
              <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                v3.0
              </span>
            </div>
            <span
              className="hidden items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium sm:inline-flex"
              style={
                activeRunCount > 0
                  ? {
                      background: 'var(--badge-run-bg)',
                      borderColor: 'var(--badge-run-border)',
                      color: 'var(--badge-run-fg)',
                    }
                  : {
                      background: 'var(--bg-surface-2)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                    }
              }
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  !mcpConnected
                    ? 'bg-amber-400'
                    : activeRunCount > 0
                      ? 'bg-sky-400 animate-live-dot'
                      : 'bg-emerald-500'
                }`}
              />
              {!mcpConnected ? '等待宿主连接...' : activeRunCount > 0 ? `${activeRunCount} 个任务执行中` : '在线 · MCP 协同'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <div className="flex items-center gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-0.5">
              {[
                { id: 'analytics', label: '拓扑用量', icon: Activity },
                { id: 'process', label: '运行过程', icon: Terminal, badge: snapshot?.recentRuns?.length || undefined },
                { id: 'contracts', label: '契约决策', icon: FileText, badge: snapshot?.contracts?.length || undefined },
              ].map((item) => {
                const Icon = item.icon;
                const active = rightTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setRightTab(item.id as RightTab)}
                    className={`ui-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium ${
                      active
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              className="ui-btn ui-hover-surface rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-secondary)]"
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="ui-btn ui-hover-surface inline-flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)]"
            >
              <Settings className="h-3.5 w-3.5" />
              设置
            </button>
            {snapshot?.httpUrl && (
              <a
                href={snapshot.httpUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ui-btn ui-btn-primary inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                独立工作台
              </a>
            )}
          </div>
        </header>

        {toast && (
          <div className="ui-pane ui-toast fixed bottom-5 right-5 z-50 rounded-xl px-4 py-2.5 text-xs font-medium text-[var(--text-primary)]">
            {toast}
          </div>
        )}

        <div className="ui-pane min-h-0 flex-1 overflow-hidden rounded-2xl">
          {rightTab === 'analytics' && snapshot && (
            <AnalyticsPane
              snapshot={snapshot}
              agentDisplay={agentDisplay}
              onRefresh={refreshHubState}
              onToast={showToast}
            />
          )}
          {rightTab === 'contracts' && (
            <ContractsPane
              contracts={snapshot?.contracts || []}
              onRefresh={refreshHubState}
              onToast={showToast}
            />
          )}
          {rightTab === 'process' && (
            <div className="flex h-full">
              <div className="w-64 shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] p-3 space-y-1.5">
                <div className="text-xs font-semibold text-[var(--text-muted)] mb-2">近期任务</div>
                {(snapshot?.recentRuns || []).slice(0, 20).map((r) => {
                  const disp = agentDisplay(r.agent_id);
                  const active = activeRunTab === r.id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setActiveRunTab(r.id)}
                      className={`ui-btn flex w-full flex-col rounded-xl border p-2.5 text-left ${
                        active
                          ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                      }`}
                    >
                      <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                        {disp.icon} {r.title}
                      </span>
                      <span className="mt-1 font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                        {r.status} · {formatDuration(r.duration_ms)}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="min-w-0 flex-1">
                {activeRunTab ? (
                  <RunProcessView
                    runId={activeRunTab}
                    onAgentLabel={(id) => `${agentDisplay(id).icon} ${agentDisplay(id).name}`}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-[var(--text-muted)]">
                    选择左侧任务查看实时日志与报告
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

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

  return (
    <div className="flex h-screen w-screen flex-col gap-2.5 overflow-hidden p-2.5">
      {/* Native Desktop Top Bar */}
      <header className="ui-pane flex h-12 shrink-0 items-center justify-between rounded-2xl px-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setLeftOpen((o) => !o)}
            title="折叠/展开左侧边栏"
            className="ui-btn ui-hover-surface rounded-lg p-1.5 text-[var(--text-secondary)]"
          >
            {leftOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeftOpen className="h-4 w-4" />}
          </button>

          <div className="flex items-center gap-2.5">
            <BrandMark />
            <div className="flex items-baseline gap-2">
              <span className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
                AI Hub
              </span>
              <span className="hidden rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] sm:inline">
                v3.0
              </span>
            </div>
          </div>

          <span
            className="hidden items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium sm:inline-flex"
            style={
              activeRunCount > 0
                ? {
                    background: 'var(--badge-run-bg)',
                    borderColor: 'var(--badge-run-border)',
                    color: 'var(--badge-run-fg)',
                  }
                : {
                    background: 'var(--bg-surface-2)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }
            }
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                activeRunCount > 0 ? 'bg-sky-400 animate-live-dot' : 'bg-emerald-500'
              }`}
            />
            {activeRunCount > 0 ? `${activeRunCount} 个任务执行中` : '在线 · 就绪'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Segmented Right Inspector Tabs */}
          <div className="hidden items-center gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-0.5 md:flex">
            {[
              { id: 'process', label: '运行过程', icon: Terminal, badge: openRunTabs.length || undefined },
              { id: 'diff', label: '代码变更', icon: GitCompareArrows },
              { id: 'contracts', label: '契约决策', icon: FileText, badge: snapshot?.contracts?.length || undefined },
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
                  className={`ui-btn inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium ${
                    active
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                  {item.badge ? (
                    <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--accent-text)] tabular-nums">
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* 1-Click Theme Switch (OxideTerm Dark <-> 智办 Light) */}
          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? '切换至浅色工作台' : '切换至深色桌面模式'}
            className="ui-btn ui-hover-surface inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)]"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            <span className="hidden lg:inline">{theme === 'dark' ? '浅色' : '深色'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSettings(true)}
            title="设置与多宿主接入"
            className="ui-btn ui-hover-surface inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)]"
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">设置</span>
          </button>

          <button
            type="button"
            onClick={() => setRightOpen((o) => !o)}
            title="折叠/展开右侧面板"
            className="ui-btn ui-hover-surface rounded-lg p-1.5 text-[var(--text-secondary)]"
          >
            {rightOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={handleLogout}
            title="锁定会话"
            className="ui-btn ui-hover-surface rounded-lg p-1.5 text-[var(--text-muted)] hover:text-rose-400"
          >
            <Lock className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Interruptible Toast */}
      {toast && (
        <div className="ui-pane ui-toast fixed bottom-5 right-5 z-50 rounded-xl px-4 py-2.5 text-xs font-medium text-[var(--text-primary)]">
          {toast}
        </div>
      )}

      {/* Main 3-Pane Floating Workbench */}
      <div className="flex min-h-0 flex-1 gap-2.5 overflow-hidden">
        {/* Left Navigation & Workspace Sidebar */}
        {leftOpen && (
          <aside className="ui-pane flex w-64 shrink-0 flex-col overflow-hidden rounded-2xl">
            {/* Workspaces */}
            <div className="border-b border-[var(--border-subtle)] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                  <Folder className="h-3.5 w-3.5" />
                  项目目录
                </span>
                <button
                  type="button"
                  onClick={() => setShowAddWs((v) => !v)}
                  className="ui-btn inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)]"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  添加
                </button>
              </div>

              {showAddWs && (
                <form
                  onSubmit={handleAddWorkspace}
                  className="mb-2.5 space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2.5"
                >
                  <input
                    value={wsPathInput}
                    onChange={(e) => setWsPathInput(e.target.value)}
                    placeholder="/abs/path/to/project"
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-solid)] focus:outline-none"
                  />
                  <input
                    value={wsNameInput}
                    onChange={(e) => setWsNameInput(e.target.value)}
                    placeholder="显示名称（可选）"
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-solid)] focus:outline-none"
                  />
                  <div className="flex justify-end gap-1 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setShowAddWs(false)}
                      className="ui-btn rounded-lg px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="ui-btn ui-btn-primary rounded-lg px-2.5 py-1 text-[11px] font-semibold"
                    >
                      确认添加
                    </button>
                  </div>
                </form>
              )}

              <div className="space-y-1">
                {workspaces.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border-strong)] p-3 text-center text-[11px] text-[var(--text-muted)]">
                    尚未添加本地项目目录
                  </div>
                ) : (
                  workspaces.map((ws) => {
                    const selected = ws.id === activeWorkspaceId;
                    return (
                      <button
                        key={ws.id}
                        type="button"
                        onClick={() => selectWorkspace(ws.id)}
                        className={`ui-btn flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs ${
                          selected
                            ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent-text)]'
                            : 'ui-hover-surface text-[var(--text-secondary)]'
                        }`}
                      >
                        <Folder className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{ws.name}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Conversations */}
            <div className="flex min-h-0 flex-1 flex-col p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
                  <MessageSquare className="h-3.5 w-3.5" />
                  对话
                </span>
                <button
                  type="button"
                  onClick={handleCreateConversation}
                  className="ui-btn ui-btn-primary inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold"
                >
                  <Plus className="h-3 w-3" />
                  新建
                </button>
              </div>

              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
                {conversations.length === 0 ? (
                  <div className="py-6 text-center text-[11px] text-[var(--text-muted)]">
                    点击「新建」开始多 Agent 协作
                  </div>
                ) : (
                  conversations.map((conv) => {
                    const selected = conv.id === activeConversationId;
                    return (
                      <div
                        key={conv.id}
                        className={`group flex items-center justify-between gap-1 rounded-xl px-2.5 py-2 text-xs ${
                          selected
                            ? 'bg-[var(--bg-surface-2)] font-medium text-[var(--text-primary)]'
                            : 'ui-hover-surface text-[var(--text-secondary)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveConversationId(conv.id)}
                          className="min-w-0 flex-1 truncate text-left"
                        >
                          <div className="truncate">{conv.title}</div>
                          <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                            {formatClock(conv.updated_at)}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleArchiveConversation(conv.id)}
                          title="归档对话"
                          className="ui-btn hidden rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] group-hover:inline-flex"
                        >
                          <Archive className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Recent Runs */}
            <div className="border-t border-[var(--border-subtle)] p-3">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <History className="h-3.5 w-3.5" />
                  近期任务 ({snapshot?.recentRuns?.length || 0})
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
                      className="ui-btn ui-hover-surface flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-[var(--text-secondary)]"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span>{disp.icon}</span>
                        <span className="truncate">{r.title}</span>
                      </span>
                      <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>
        )}

        {/* Center Main Workspace */}
        <main className="ui-pane min-w-0 flex-1 overflow-hidden rounded-2xl">
          <WarRoom
            workspace={activeWorkspace}
            conversationId={activeConversationId}
            adapters={snapshot?.adapters}
            agentDisplay={agentDisplay}
            onInspectRun={handleInspectRun}
            onPopOutRun={handlePopOutRun}
            onToast={showToast}
            onCreateConversation={handleCreateConversation}
          />
        </main>

        {/* Right Split Inspector (OxideTerm Editor-Tab Style) */}
        {rightOpen && (
          <aside className="ui-pane flex w-[420px] shrink-0 flex-col overflow-hidden rounded-2xl xl:w-[460px]">
            <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] px-2.5 py-2 md:hidden">
              {(['process', 'diff', 'contracts', 'analytics'] as RightTab[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setRightTab(t)}
                  className={`ui-btn rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                    rightTab === t
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {t === 'process' ? '过程' : t === 'diff' ? '变更' : t === 'contracts' ? '契约' : '拓扑'}
                </button>
              ))}
            </div>

            {rightTab === 'process' && (
              <div className="flex min-h-0 flex-1 flex-col">
                {openRunTabs.length > 0 && (
                  <div className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-pane-header)] px-2.5 py-1.5">
                    {openRunTabs.map((rid) => {
                      const run = snapshot?.recentRuns?.find((r) => r.id === rid);
                      const active = rid === activeRunTab;
                      return (
                        <div
                          key={rid}
                          className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] ${
                            active
                              ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setActiveRunTab(rid)}
                            className="max-w-[125px] truncate font-medium"
                          >
                            {run ? `${agentDisplay(run.agent_id).icon} ${run.title}` : rid.slice(0, 12)}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCloseRunTab(rid)}
                            className="rounded p-0.5 hover:bg-black/10"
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
                    <div className="text-xs font-semibold text-[var(--text-muted)]">
                      选择运行记录查看完整过程
                    </div>
                    {(snapshot?.recentRuns || []).slice(0, 15).map((r) => {
                      const disp = agentDisplay(r.agent_id);
                      return (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => handleInspectRun(r.id)}
                          className="ui-btn ui-card ui-hover-border flex w-full flex-col rounded-xl p-3 text-left"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                              {disp.icon} {r.title}
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                              {r.status}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-2 font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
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
