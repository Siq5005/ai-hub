import React, { useState } from 'react';
import { Check, Copy, Cpu, Plug, SlidersHorizontal, Trash2, X } from 'lucide-react';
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
      onToast('终端配置已保存并完成 CLI 重探');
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
      onToast('已清理历史运行日志（作战对话完整保留）');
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="prts-frame prts-modal flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-[3px] border border-white/[0.14] bg-[#0e0e10] shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/[0.09] bg-[#141417] px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-bold text-zinc-100">
            <SlidersHorizontal className="h-4 w-4 text-[#F4B400]" />
            终端配置 · 适配器注册表 · 多宿主接入
            <span className="font-mono text-[10px] font-normal uppercase tracking-widest text-zinc-500">
              // CONFIG
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="prts-btn rounded-[2px] p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          {/* Host Setup Wizard */}
          <div className="rounded-[3px] border border-[#F4B400]/30 bg-[#F4B400]/[0.04] p-4">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#F4B400]">
                <Plug className="h-3.5 w-3.5" />
                任意主窗口一键接入（Standard MCP）
              </div>
              <div className="flex gap-1">
                {HOSTS.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => setWizardHost(h.id)}
                    className={`prts-btn rounded-[2px] border px-2 py-0.5 text-[11px] font-medium ${
                      wizardHost === h.id
                        ? 'border-[#F4B400]/55 bg-[#F4B400]/20 text-[#F4B400]'
                        : 'border-transparent text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200'
                    }`}
                  >
                    {h.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="relative">
              <pre className="overflow-x-auto rounded-[2px] border border-white/[0.08] bg-[#070708] p-3 font-mono text-[11.5px] text-zinc-200">
                {snippetJson}
              </pre>
              <button
                type="button"
                onClick={handleCopySnippet}
                className="prts-btn absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-[2px] border border-white/[0.12] bg-[#141417] px-2 py-1 text-[11px] text-zinc-200 hover:border-[#F4B400]/50 hover:text-[#F4B400]"
              >
                {copiedSnippet ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {copiedSnippet ? '已复制' : '复制配置'}
              </button>
            </div>
          </div>

          {/* Adapter Registry */}
          {snapshot.adapters && snapshot.adapters.length > 0 && (
            <div className="rounded-[3px] border border-white/[0.09] bg-[#121215] p-4">
              <div className="mb-2.5 flex items-center gap-1.5 text-xs font-bold text-zinc-200">
                <Cpu className="h-3.5 w-3.5 text-[#F4B400]" />
                已注册干员适配器
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="font-mono text-[10.5px] uppercase text-zinc-500">
                    <tr className="border-b border-white/[0.08]">
                      <th className="py-1.5 pr-3 font-medium">ID</th>
                      <th className="py-1.5 pr-3 font-medium">状态</th>
                      <th className="py-1.5 pr-3 font-medium">能力</th>
                      <th className="py-1.5 pr-3 font-medium">沙箱</th>
                      <th className="py-1.5 font-medium">算力源</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06] text-zinc-300">
                    {snapshot.adapters.map((a) => (
                      <tr key={a.id}>
                        <td className="py-2 pr-3 font-mono font-semibold text-zinc-100">{a.id}</td>
                        <td className="py-2 pr-3">
                          {a.kind === 'host' || a.found ? (
                            <span className="rounded-[2px] border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                              READY
                            </span>
                          ) : (
                            <span className="rounded-[2px] border border-[#F4B400]/35 bg-[#F4B400]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#F4B400]">
                              OFFLINE
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-zinc-400">
                          {a.capabilities.join(', ')}
                        </td>
                        <td className="py-2 pr-3 text-[11px] text-zinc-400">{a.sandbox}</td>
                        <td className="py-2 font-mono text-[11px] text-[#F4B400]">{a.usageSource}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Editable Config Form */}
          <form onSubmit={handleSave} className="space-y-4 rounded-[3px] border border-white/[0.09] bg-[#121215] p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">干员人设预设（Persona）</label>
                <select
                  value={draft.persona || 'default'}
                  onChange={(e) => setDraft({ ...draft, persona: e.target.value as 'default' | 'neon-trio' })}
                  className="w-full rounded-[2px] border border-white/[0.12] bg-[#080809] px-2.5 py-2 text-xs text-zinc-100 focus:border-[#F4B400] focus:outline-none"
                >
                  <option value="default">Neutral（开源中性：Lead / Codex / DSH）</option>
                  <option value="neon-trio">Neon Trio（氖基米 · 大肥龙 · 大肥鱼）</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">额外 CLI 搜索目录（逗号分隔）</label>
                <input
                  value={extraPathsText}
                  onChange={(e) => setExtraPathsText(e.target.value)}
                  placeholder="/usr/local/bin, /opt/custom/bin"
                  className="w-full rounded-[2px] border border-white/[0.12] bg-[#080809] px-2.5 py-2 font-mono text-xs text-zinc-100 focus:border-[#F4B400] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">Codex CLI 路径</label>
                <input
                  value={draft.codex.bin}
                  onChange={(e) => setDraft({ ...draft, codex: { ...draft.codex, bin: e.target.value } })}
                  className="w-full rounded-[2px] border border-white/[0.12] bg-[#080809] px-2.5 py-2 font-mono text-xs text-zinc-100 focus:border-[#F4B400] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">DSH CLI 路径</label>
                <input
                  value={draft.dsh.bin}
                  onChange={(e) => setDraft({ ...draft, dsh: { ...draft.dsh, bin: e.target.value } })}
                  className="w-full rounded-[2px] border border-white/[0.12] bg-[#080809] px-2.5 py-2 font-mono text-xs text-zinc-100 focus:border-[#F4B400] focus:outline-none"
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
                  className="w-full rounded-[2px] border border-white/[0.12] bg-[#080809] px-2.5 py-2 font-mono text-xs text-zinc-100 focus:border-[#F4B400] focus:outline-none"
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
                  className="w-full rounded-[2px] border border-white/[0.12] bg-[#080809] px-2.5 py-2 font-mono text-xs text-zinc-100 focus:border-[#F4B400] focus:outline-none"
                />
              </div>
            </div>

            <label className="flex items-center justify-between rounded-[2px] border border-white/[0.08] bg-[#080809] px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-zinc-200">模拟演示模式（Demo Mode）</div>
                <div className="text-[11px] text-zinc-500">无本地 CLI 时自动模拟多干员流式推演</div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(draft.demoMode)}
                onChange={(e) => setDraft({ ...draft, demoMode: e.target.checked })}
                className="h-4 w-4 accent-[#F4B400]"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={handleClear}
                disabled={clearing}
                className="prts-btn inline-flex items-center gap-1.5 rounded-[2px] border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {clearing ? '清理中...' : '清理已完成日志'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="prts-btn prts-chamfer-sm bg-[#F4B400] px-4 py-1.5 text-xs font-bold text-black hover:bg-[#fbbf24] disabled:opacity-50"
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
