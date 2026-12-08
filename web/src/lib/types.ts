export interface AgentRecord {
  id: string;
  name: string;
  role: string;
  model_label: string;
  status: 'idle' | 'planning' | 'running' | 'reviewing' | 'error' | string;
  current_task: string;
  current_run_id: string | null;
  notes: string;
  updated_at: number;
}

export interface RunRecord {
  id: string;
  agent_id: string;
  action: string;
  title: string;
  prompt: string;
  workdir: string;
  status: 'running' | 'succeeded' | 'failed' | 'timeout' | 'cancelled' | string;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  exit_code: number | null;
  tokens_in: number;
  tokens_out: number;
  findings_count: number;
  readonly_ok: number | boolean | null;
  diff_stat: string;
  summary: string;
  output_text: string;
  error_text: string;
  thread_id: string | null;
  execution_kind?: string;
  usage_state?: 'reported' | 'partial' | 'unknown';
  source?: string;
}

export interface RunLogEntry {
  id: number;
  run_id: string;
  ts: number;
  stream: 'stdout' | 'stderr' | 'event' | 'system' | string;
  line: string;
}

export interface RunDetail {
  run: RunRecord;
  logs: RunLogEntry[];
}

export interface ContractSummary {
  id: string;
  title: string;
  status: 'draft' | 'aligned' | 'implemented' | 'verified' | string;
  kind?: 'contract' | 'decision' | 'pitfall' | 'guardrail';
  workspace_id?: string;
  revision?: number;
  file_path: string;
  preview?: string;
  content?: string;
  content_length?: number;
  created_at: number;
  updated_at: number;
}

export interface ContractRevision {
  revision: number;
  title: string;
  status: string;
  kind: string;
  workspace_id: string;
  file_path: string;
  content: string;
  change_note: string;
  created_at: number;
}

export interface ContractDetail extends ContractSummary {
  content: string;
  revisions: ContractRevision[];
}

export interface UsageAgentRow {
  agent_id: string;
  runs: number;
  succeeded: number;
  failed: number;
  timeout: number;
  cancelled: number;
  avg_duration_ms: number;
  tokens_in: number | null;
  tokens_out: number | null;
  usage_reported: number;
  usage_unknown: number;
}

export interface UsageReport {
  window: '24h' | '7d' | '30d' | 'all' | string;
  from: number | null;
  to: number;
  totals: {
    total_runs: number;
    delegated_runs: number;
    delegation_ratio: number;
    succeeded: number;
    failed: number;
    timeout: number;
    cancelled: number;
    tokens_in: number;
    tokens_out: number;
    usage_reported: number;
    usage_unknown: number;
    demo_runs: number;
  };
  by_agent: UsageAgentRow[];
}

export interface AdapterDescriptor {
  id: string;
  name?: string;
  kind: 'host' | 'cli';
  capabilities: string[];
  sandbox: string;
  envAllowPrefixes: string[];
  usageSource: string | null;
  supportsResume?: boolean;
  enabled?: boolean;
  isCustom?: boolean;
  bin?: string;
  resolvedBin?: string | null;
  found: boolean;
  version: string | null;
  resolvedPath: string | null;
  modelLabel: string | null;
  timeoutSec: number | null;
}

export interface CustomAdapterConfig {
  id: string;
  name: string;
  bin: string;
  modelLabel: string;
  capabilities: string[];
  readOnlyArgs: string[];
  execArgs: string[];
  envAllowPrefixes: string[];
  timeoutSec: number;
  enabled: boolean;
}

export interface CliAdapterConfig {
  bin: string;
  modelLabel: string;
  extraArgs?: string[];
  timeoutSec: number;
  enabled?: boolean;
}

export interface PersonaEntry {
  name: string;
  role: string;
  icon: string;
}

export interface HubConfig {
  persona?: 'default' | 'neon-trio';
  extraPaths?: string[];
  codex: {
    bin: string;
    modelLabel: string;
    extraArgs?: string[];
    planTimeoutSec: number;
    execTimeoutSec: number;
  };
  dsh: {
    bin: string;
    modelLabel: string;
    profile: string;
    extraArgs?: string[];
    timeoutSec: number;
  };
  claude?: CliAdapterConfig;
  gemini?: CliAdapterConfig;
  customAdapters?: CustomAdapterConfig[];
  antigravity: {
    modelLabel: string;
  };
  concurrency?: Record<string, number>;
  httpPort?: number;
  enableHttpServer?: boolean;
  demoMode: boolean;
}

export interface DashboardSnapshot {
  agents: AgentRecord[];
  activeRuns: RunRecord[];
  recentRuns: RunRecord[];
  latestLogs: RunLogEntry[];
  contracts: ContractSummary[];
  usage7d?: UsageReport;
  metrics: {
    totalRuns: number;
    succeeded: number;
    totalTokensIn: number;
    totalTokensOut: number;
    totalFindings: number;
    perAgent: Record<string, {
      totalRuns: number;
      succeeded: number;
      avgDurationMs: number;
      totalTokensIn: number;
      totalTokensOut: number;
      totalFindings: number;
    }>;
  };
  config: HubConfig;
  clis: Record<string, { found: boolean; resolvedPath?: string | null; version?: string | null }>;
  adapters?: AdapterDescriptor[];
  personaPresets?: Record<string, Record<string, PersonaEntry>>;
  httpUrl: string;
  dataDir?: string;
}

export interface WorkspaceRecord {
  id: string;
  root_path: string;
  name: string;
  default_branch: string;
  created_at: number;
  updated_at: number;
}

export interface WorkspaceDiffResult {
  is_git: boolean;
  branch: string;
  files: Array<{
    path: string;
    status: string;
    added?: number | null;
    deleted?: number | null;
    additions?: number | null;
    deletions?: number | null;
  }>;
  diff_text: string;
  truncated?: boolean;
}

export interface ConversationRecord {
  id: string;
  workspace_id: string;
  title: string;
  mode: string;
  lead_adapter_id: string;
  lead_config_json: string;
  source: string;
  archived: number;
  created_at: number;
  updated_at: number;
}

export interface TurnRecord {
  id: string;
  conversation_id: string;
  seq: number;
  idempotency_key: string;
  payload_hash: string;
  user_prompt: string;
  status: string;
  created_at: number;
  finished_at: number | null;
}

export interface MessageRecord {
  id: string;
  conversation_id: string;
  turn_id: string;
  role: 'user' | 'assistant' | 'system' | 'blind_compare' | string;
  agent_id: string;
  job_id: string;
  run_id: string;
  content: string;
  metadata_json: string;
  status: string;
  created_at: number;
  updated_at: number;
}

export interface AgentJobRecord {
  id: string;
  conversation_id: string;
  turn_id: string;
  parent_job_id: string | null;
  agent_id: string;
  adapter_id: string;
  role: string;
  action: string;
  run_id: string | null;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'timeout' | 'cancelled' | string;
  summary: string;
  process_cleared: number;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

export interface AdapterSessionRecord {
  id: string;
  conversation_id: string;
  workspace_id: string;
  agent_slot: string;
  adapter_id: string;
  profile_key: string;
  permission_level: string;
  native_session_id: string;
  last_run_id: string;
  status: string;
  updated_at: number;
}

export interface ConversationDetail {
  conversation: ConversationRecord;
  turns: TurnRecord[];
  messages: MessageRecord[];
  jobs: AgentJobRecord[];
  sessions: AdapterSessionRecord[];
  lastSeq: number;
}

export interface ConversationEvent {
  seq: number;
  conversation_id: string;
  turn_id: string;
  job_id: string;
  run_id: string;
  type: string;
  log_id: number | null;
  payload_json: string;
  ts: number;
}

export type TurnMode =
  | 'chat'
  | 'inspect'
  | 'plan'
  | 'exec'
  | 'review'
  | 'blind_plan'
  | 'blind_review';
