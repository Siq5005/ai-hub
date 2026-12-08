import { callMcpTool, isEmbeddedMcpApp } from './mcpBridge';
import type {
  ContractDetail,
  ConversationDetail,
  ConversationRecord,
  DashboardSnapshot,
  RunDetail,
  TurnMode,
  UsageReport,
  WorkspaceDiffResult,
  WorkspaceRecord,
} from './types';

let csrfToken = '';

export function setCsrfToken(token: string) {
  csrfToken = token || '';
}

export function getCsrfToken() {
  return csrfToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  if (method !== 'GET' && method !== 'HEAD') {
    if (!headers['Content-Type'] && init.body) {
      headers['Content-Type'] = 'application/json';
    }
    if (csrfToken && !headers['X-AI-Hub-CSRF']) {
      headers['X-AI-Hub-CSRF'] = csrfToken;
    }
  }
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(data?.error || `HTTP ${res.status}`, res.status, data?.code);
  }
  return data as T;
}

export const api = {
  // Auth
  getSession: () => requestJson<{ authenticated: boolean; csrfToken?: string }>('/api/auth/session'),
  exchangeBootstrap: async (bootstrap_token: string) => {
    const res = await requestJson<{ ok: boolean; csrfToken: string }>('/api/auth/exchange', {
      method: 'POST',
      body: JSON.stringify({ bootstrap_token }),
    });
    setCsrfToken(res.csrfToken);
    return res;
  },
  loginWithToken: async (token: string) => {
    const res = await requestJson<{ ok: boolean; csrfToken: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
    setCsrfToken(res.csrfToken);
    return res;
  },
  logout: async () => {
    await requestJson('/api/auth/logout', { method: 'POST', body: '{}' });
    setCsrfToken('');
  },

  // Hub state, runs, usage, contracts, config (transparently routed to MCP App host when embedded)
  getState: () =>
    isEmbeddedMcpApp
      ? callMcpTool<DashboardSnapshot>('app_get_dashboard_state')
      : requestJson<DashboardSnapshot>('/api/state'),
  getRunDetail: (runId: string) =>
    isEmbeddedMcpApp
      ? callMcpTool<RunDetail>('app_get_run_logs', { run_id: runId })
      : requestJson<RunDetail>(`/api/runs/${encodeURIComponent(runId)}`),
  killRun: (runId: string) =>
    isEmbeddedMcpApp
      ? callMcpTool<{ killed: boolean }>('app_kill_run', { run_id: runId })
      : requestJson<{ killed: boolean }>(`/api/runs/${encodeURIComponent(runId)}/kill`, {
          method: 'POST',
          body: '{}',
        }),
  getUsage: (window: string) =>
    isEmbeddedMcpApp
      ? callMcpTool<UsageReport>('hub_get_usage', { window })
      : requestJson<UsageReport>(`/api/usage?window=${encodeURIComponent(window)}`),
  backfillUsage: () =>
    isEmbeddedMcpApp
      ? callMcpTool<{
          scanned: number;
          updated: number;
          dshUpdated: number;
          antigravityUpdated: number;
          usage7d?: UsageReport;
        }>('app_backfill_usage')
      : requestJson<{
          scanned: number;
          updated: number;
          dshUpdated: number;
          antigravityUpdated: number;
          usage7d?: UsageReport;
        }>('/api/usage/backfill', { method: 'POST', body: '{}' }),
  getContract: (id: string) =>
    isEmbeddedMcpApp
      ? callMcpTool<ContractDetail>('app_get_contract', { id })
      : requestJson<ContractDetail>(`/api/contracts/${encodeURIComponent(id)}`),
  saveContract: (payload: {
    id?: string;
    title: string;
    status?: string;
    kind?: string;
    workspace_id?: string;
    file_path?: string;
    content: string;
    expected_revision?: number;
    change_note?: string;
  }) =>
    isEmbeddedMcpApp
      ? callMcpTool<{ contract: ContractDetail }>('hub_create_contract', payload)
      : requestJson<{ contract: ContractDetail }>('/api/contracts', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
  updateConfig: (payload: Record<string, unknown>) =>
    isEmbeddedMcpApp
      ? callMcpTool<DashboardSnapshot>('app_update_config', payload)
      : requestJson<DashboardSnapshot>('/api/config', {
          method: 'POST',
          body: JSON.stringify(payload),
        }),
  clearHistory: () =>
    isEmbeddedMcpApp
      ? callMcpTool<DashboardSnapshot>('app_clear_history')
      : requestJson<DashboardSnapshot>('/api/clear', { method: 'POST', body: '{}' }),

  // v3 War Room Workspaces & Conversations (Standalone Browser Mode)
  listWorkspaces: () => requestJson<{ workspaces: WorkspaceRecord[] }>('/api/v3/workspaces'),
  upsertWorkspace: (payload: { root_path: string; name?: string; default_branch?: string }) =>
    requestJson<{ workspace: WorkspaceRecord }>('/api/v3/workspaces', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getWorkspaceDiff: (workspaceId: string) =>
    requestJson<WorkspaceDiffResult>(`/api/v3/workspaces/${encodeURIComponent(workspaceId)}/diff`),

  listConversations: (workspaceId?: string) => {
    const qs = workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : '';
    return requestJson<{ conversations: ConversationRecord[] }>(`/api/v3/conversations${qs}`);
  },
  createConversation: (payload: {
    workspace_id: string;
    title?: string;
    mode?: string;
    lead_adapter_id?: string;
  }) =>
    requestJson<{ conversation: ConversationRecord }>('/api/v3/conversations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getConversation: (id: string) =>
    requestJson<ConversationDetail>(`/api/v3/conversations/${encodeURIComponent(id)}`),
  updateConversation: (id: string, payload: { title?: string; archived?: boolean }) =>
    requestJson<{ conversation: ConversationRecord }>(`/api/v3/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  submitTurn: (
    conversationId: string,
    payload: {
      prompt: string;
      idempotency_key: string;
      mode: TurnMode;
      targets?: string[];
      resume?: boolean;
      use_worktree?: boolean;
      high_risk?: boolean;
    }
  ) =>
    requestJson<{ turn: unknown; message: unknown; jobs: unknown[]; duplicate: boolean }>(
      `/api/v3/conversations/${encodeURIComponent(conversationId)}/turns`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  cancelJob: (jobId: string) =>
    requestJson<{ job: unknown }>(`/api/v3/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      body: '{}',
    }),
};

export function formatTokens(n: number | null | undefined): string {
  if (n === null || n === undefined) return '未知';
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 10_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

export function formatDuration(ms: number | null | undefined): string {
  if (!ms) return '0.0s';
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s >= 60) {
    const mins = Math.floor(s / 60);
    const rem = Math.round(s % 60);
    return `${mins}m ${rem}s`;
  }
  return `${s.toFixed(1)}s`;
}

export function formatClock(ts: number | null | undefined): string {
  if (!ts) return '-';
  return new Date(ts).toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `turn_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}
