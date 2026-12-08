import React, { useState } from 'react';
import { Check, Copy, Cpu, Plug, Settings, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import type { DashboardSnapshot, HubConfig } from '../lib/types';

interface SettingsModalProps {
  snapshot: DashboardSnapshot;
  onClose: () => void;
  onSaved: (snap: DashboardSnapshot) => void;
  onToast: (msg: string) => void;
}

const HOSTS = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'windsurf', label: 'Windsurf' },
  { id: 'antigravity', label: 'Antigravity' },
] as const;

export function SettingsModal({ snapshot, onClose, onSaved, onToast }: SettingsModalProps) {
  const [draft, setDraft] = useState<HubConfig>(() => JSON.parse(JSON.stringify(snapshot.config)));
  const [extraPathsText, setExtraPathsText] = useState((snapshot.config.extraPaths || []).join(', '));
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [wizardHost, setWizardHost] = useState<string>('claude-code');
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const dataDir = snapshot.dataDir || '~/.gemini/config/plugins/ai-hub/data';
  const snippetObj = {
    mcpServers: {
      'ai-hub': {
        ...(wizardHost === 'claude-code' ? { type: 'stdio' } : {}),
        command: 'ai-hub',
        args: ['mcp', `--data_dir=${dataDir}`],
      },
    },
  };
  const snippetJson = JSON.stringify(snippetObj, null, 2);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const extraPaths = extraPathsText
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await api.updateConfig({
        persona: draft.persona || 'default',
        extraPaths,
        codex: draft.codex,
        dsh: draft.dsh,
        antigravity: draft.antigravity,
        demoMode: Boolean(draft.demoMode),
      });
      onSaved(updated);
      onToast('配置已保存并完成 CLI 重探');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存配置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    setClearing(true);
    try {
      const updated = await api.clearHistory();
      onSaved(updated);
      onToast('已清理历史运行日志（对话记录完整保留）');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '清理失败');
    } finally {
      setClearing(false);
    }
  };

  const handleCopySnippet = () => {
    navigator.clipboard
      ?.writeText(snippetJson)
      .then(() => {
        setCopiedSnippet(true);
        setTimeout(() => setCopiedSnippet(false), 1600);
      })
      .catch(() => {});
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="ui-pane ui-modal flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-pane-header)] px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Settings className="h-4 w-4 text-[var(--accent-text)]" />
            设置 · 适配器注册表 · 多宿主接入
          </div>
          <button
            type="button"
            onClick={onClose}
            className="ui-btn ui-hover-surface rounded-lg p-1 text-[var(--text-muted)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {/* Host Setup Wizard */}
          <div className="rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-text)]">
                <Plug className="h-3.5 w-3.5" />
                任意主窗口一键接入（Standard MCP）
              </div>
              <div className="flex gap-1">
                {HOSTS.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => setWizardHost(h.id)}
                    className={`ui-btn rounded-lg border px-2 py-0.5 text-[11px] font-medium ${
                      wizardHost === h.id
                        ? 'border-[var(--accent-border)] bg-[var(--bg-surface)] text-[var(--accent-text)]'
                        : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]'
                    }`}
                  >
                    {h.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="relative">
              <pre className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-3 font-mono text-[11.5px] text-[var(--text-primary)]">
                {snippetJson}
              </pre>
              <button
                type="button"
                onClick={handleCopySnippet}
                className="ui-btn ui-hover-surface absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
              >
                {copiedSnippet ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                {copiedSnippet ? '已复制' : '复制配置'}
              </button>
            </div>
          </div>

          {/* Adapter Registry */}
          {snapshot.adapters && snapshot.adapters.length > 0 && (
            <div className="ui-card rounded-2xl p-4">
              <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Cpu className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                已注册 Agent 适配器
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="text-[11px] text-[var(--text-muted)]">
                    <tr className="border-b border-[var(--border-subtle)]">
                      <th className="py-1.5 pr-3 font-medium">ID</th>
                      <th className="py-1.5 pr-3 font-medium">状态</th>
                      <th className="py-1.5 pr-3 font-medium">能力</th>
                      <th className="py-1.5 pr-3 font-medium">沙箱</th>
                      <th className="py-1.5 font-medium">用量来源</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)]">
                    {snapshot.adapters.map((a) => (
                      <tr key={a.id}>
                        <td className="py-2 pr-3 font-mono font-semibold text-[var(--text-primary)]">{a.id}</td>
                        <td className="py-2 pr-3">
                          {a.kind === 'host' || a.found ? (
                            <span
                              className="rounded-full border px-2 py-0.5 text-[10px] font-medium"
                              style={{
                                background: 'var(--badge-ok-bg)',
                                borderColor: 'var(--badge-ok-border)',
                                color: 'var(--badge-ok-fg)',
                              }}
                            >
                              就绪
                            </span>
                          ) : (
                            <span
                              className="rounded-full border px-2 py-0.5 text-[10px] font-medium"
                              style={{
                                background: 'var(--badge-warn-bg)',
                                borderColor: 'var(--badge-warn-border)',
                                color: 'var(--badge-warn-fg)',
                              }}
                            >
                              未检测到
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px]">{a.capabilities.join(', ')}</td>
                        <td className="py-2 pr-3 text-[11px]">{a.sandbox}</td>
                        <td className="py-2 font-mono text-[11px] text-[var(--accent-text)]">{a.usageSource}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Editable Config Form */}
          <form onSubmit={handleSave} className="ui-card space-y-4 rounded-2xl p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  名称预设（Persona）
                </label>
                <select
                  value={draft.persona || 'default'}
                  onChange={(e) => setDraft({ ...draft, persona: e.target.value as 'default' | 'neon-trio' })}
                  className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-solid)] focus:outline-none"
                >
                  <option value="default">Neutral（开源中性：Lead / Codex / DSH）</option>
                  <option value="neon-trio">Neon Trio（氖基米 · 大肥龙 · 大肥鱼）</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  额外 CLI 搜索目录（逗号分隔）
                </label>
                <input
                  value={extraPathsText}
                  onChange={(e) => setExtraPathsText(e.target.value)}
                  placeholder="/usr/local/bin, /opt/custom/bin"
                  className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-solid)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">Codex CLI 路径</label>
                <input
                  value={draft.codex.bin}
                  onChange={(e) => setDraft({ ...draft, codex: { ...draft.codex, bin: e.target.value } })}
                  className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-solid)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">DSH CLI 路径</label>
                <input
                  value={draft.dsh.bin}
                  onChange={(e) => setDraft({ ...draft, dsh: { ...draft.dsh, bin: e.target.value } })}
                  className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-solid)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  Codex 执行超时（秒）
                </label>
                <input
                  type="number"
                  min={30}
                  max={3600}
                  value={draft.codex.execTimeoutSec}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      codex: { ...draft.codex, execTimeoutSec: Number(e.target.value) || 1200 },
                    })
                  }
                  className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-solid)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  DSH 超时（秒）
                </label>
                <input
                  type="number"
                  min={30}
                  max={3600}
                  value={draft.dsh.timeoutSec}
                  onChange={(e) =>
                    setDraft({ ...draft, dsh: { ...draft.dsh, timeoutSec: Number(e.target.value) || 600 } })
                  }
                  className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-solid)] focus:outline-none"
                />
              </div>
            </div>

            <label className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3.5 py-2.5">
              <div>
                <div className="text-xs font-medium text-[var(--text-primary)]">模拟演示模式（Demo Mode）</div>
                <div className="text-[11px] text-[var(--text-muted)]">无本地 CLI 时自动模拟多 Agent 流式协作</div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(draft.demoMode)}
                onChange={(e) => setDraft({ ...draft, demoMode: e.target.checked })}
                className="h-4 w-4 accent-[var(--accent-solid)]"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={handleClear}
                disabled={clearing}
                className="ui-btn inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                style={{
                  background: 'var(--badge-err-bg)',
                  borderColor: 'var(--badge-err-border)',
                  color: 'var(--badge-err-fg)',
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {clearing ? '清理中...' : '清理已完成日志'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="ui-btn ui-btn-primary rounded-xl px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                {saving ? '保存中...' : '保存配置并重探'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
