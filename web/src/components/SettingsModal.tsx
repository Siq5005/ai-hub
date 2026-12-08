import React, { useState } from 'react';
import { Check, Copy, Cpu, Plug, Settings2, Trash2, X } from 'lucide-react';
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
      onToast('已清理历史运行记录（对话消息完整保留）');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '清理失败');
    } finally {
      setClearing(false);
    }
  };

  const handleCopySnippet = () => {
    navigator.clipboard?.writeText(snippetJson).then(() => {
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1600);
    }).catch(() => {});
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#0e1118] shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Settings2 className="h-4 w-4 text-sky-400" />
            中台配置 · 适配器注册表 · 多宿主接入向导
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          {/* Host Setup Wizard */}
          <div className="rounded-xl border border-sky-400/20 bg-sky-500/[0.04] p-4">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-sky-200">
                <Plug className="h-3.5 w-3.5 text-sky-400" />
                任意宿主一键接入（Host-Agnostic MCP）
              </div>
              <div className="flex gap-1">
                {HOSTS.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => setWizardHost(h.id)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                      wizardHost === h.id
                        ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/40'
                        : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200'
                    }`}
                  >
                    {h.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="relative">
              <pre className="overflow-x-auto rounded-lg border border-white/[0.07] bg-[#080a0f] p-3 font-mono text-[11.5px] text-zinc-200">
                {snippetJson}
              </pre>
              <button
                type="button"
                onClick={handleCopySnippet}
                className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#141925] px-2 py-1 text-[11px] text-zinc-200 hover:bg-white/[0.1]"
              >
                {copiedSnippet ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {copiedSnippet ? '已复制' : '复制配置'}
              </button>
            </div>
          </div>

          {/* Adapter Registry */}
          {snapshot.adapters && snapshot.adapters.length > 0 && (
            <div className="rounded-xl border border-white/[0.07] bg-[#111520] p-4">
              <div className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                <Cpu className="h-3.5 w-3.5 text-indigo-400" />
                已注册适配器契约
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="text-[11px] text-zinc-500">
                    <tr className="border-b border-white/[0.07]">
                      <th className="py-1.5 pr-3 font-medium">适配器</th>
                      <th className="py-1.5 pr-3 font-medium">状态</th>
                      <th className="py-1.5 pr-3 font-medium">能力</th>
                      <th className="py-1.5 pr-3 font-medium">沙箱</th>
                      <th className="py-1.5 font-medium">用量来源</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05] text-zinc-300">
                    {snapshot.adapters.map((a) => (
                      <tr key={a.id}>
                        <td className="py-2 pr-3 font-mono font-medium text-zinc-100">{a.id}</td>
                        <td className="py-2 pr-3">
                          {a.kind === 'host' || a.found ? (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300">
                              就绪
                            </span>
                          ) : (
                            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-300">
                              未找到
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-zinc-400">
                          {a.capabilities.join(', ')}
                        </td>
                        <td className="py-2 pr-3 text-[11px] text-zinc-400">{a.sandbox}</td>
                        <td className="py-2 font-mono text-[11px] text-sky-300">{a.usageSource}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Editable Config Form */}
          <form onSubmit={handleSave} className="space-y-4 rounded-xl border border-white/[0.07] bg-[#111520] p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">角色预设（Persona）</label>
                <select
                  value={draft.persona || 'default'}
                  onChange={(e) => setDraft({ ...draft, persona: e.target.value as 'default' | 'neon-trio' })}
                  className="w-full rounded-lg border border-white/[0.09] bg-[#090b10] px-2.5 py-2 text-xs text-zinc-100 focus:border-sky-400/60 focus:outline-none"
                >
                  <option value="default">🎯 Neutral（开源中性）</option>
                  <option value="neon-trio">🐱 Neon Trio（氖基米 · 大肥龙 · 大肥鱼）</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">额外 CLI 搜索目录（逗号分隔）</label>
                <input
                  value={extraPathsText}
                  onChange={(e) => setExtraPathsText(e.target.value)}
                  placeholder="/usr/local/bin, /opt/custom/bin"
                  className="w-full rounded-lg border border-white/[0.09] bg-[#090b10] px-2.5 py-2 font-mono text-xs text-zinc-100 focus:border-sky-400/60 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">Codex CLI 路径</label>
                <input
                  value={draft.codex.bin}
                  onChange={(e) => setDraft({ ...draft, codex: { ...draft.codex, bin: e.target.value } })}
                  className="w-full rounded-lg border border-white/[0.09] bg-[#090b10] px-2.5 py-2 font-mono text-xs text-zinc-100 focus:border-sky-400/60 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">DSH CLI 路径</label>
                <input
                  value={draft.dsh.bin}
                  onChange={(e) => setDraft({ ...draft, dsh: { ...draft.dsh, bin: e.target.value } })}
                  className="w-full rounded-lg border border-white/[0.09] bg-[#090b10] px-2.5 py-2 font-mono text-xs text-zinc-100 focus:border-sky-400/60 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">Codex 执行超时（秒）</label>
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
                  className="w-full rounded-lg border border-white/[0.09] bg-[#090b10] px-2.5 py-2 text-xs text-zinc-100 focus:border-sky-400/60 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">DSH 超时（秒）</label>
                <input
                  type="number"
                  min={30}
                  max={3600}
                  value={draft.dsh.timeoutSec}
                  onChange={(e) =>
                    setDraft({ ...draft, dsh: { ...draft.dsh, timeoutSec: Number(e.target.value) || 600 } })
                  }
                  className="w-full rounded-lg border border-white/[0.09] bg-[#090b10] px-2.5 py-2 text-xs text-zinc-100 focus:border-sky-400/60 focus:outline-none"
                />
              </div>
            </div>

            <label className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#090b10] px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-zinc-200">演示模式（Demo Mode）</div>
                <div className="text-[11px] text-zinc-500">未安装本地 CLI 时可模拟完整多 Agent 作战流</div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(draft.demoMode)}
                onChange={(e) => setDraft({ ...draft, demoMode: e.target.checked })}
                className="h-4 w-4 accent-sky-500"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={handleClear}
                disabled={clearing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {clearing ? '清理中...' : '清理已完成运行日志'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
              >
                {saving ? '保存中...' : '保存并重新探测 CLI'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
