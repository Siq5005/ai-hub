import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, GitCompareArrows, Plus, X } from 'lucide-react';
import { api, formatClock } from '../lib/api';
import type { ContractDetail, ContractSummary } from '../lib/types';
import { SafeMarkdown } from './SafeMarkdown';

interface ContractsPaneProps {
  contracts: ContractSummary[];
  activeWorkspacePath?: string;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

const KIND_LABELS: Record<string, { label: string; style: React.CSSProperties }> = {
  contract: {
    label: '接口契约',
    style: { background: 'var(--accent-soft)', borderColor: 'var(--accent-border)', color: 'var(--accent-text)' },
  },
  decision: {
    label: '架构决策',
    style: { background: 'var(--badge-run-bg)', borderColor: 'var(--badge-run-border)', color: 'var(--badge-run-fg)' },
  },
  pitfall: {
    label: '踩坑记录',
    style: { background: 'var(--badge-err-bg)', borderColor: 'var(--badge-err-border)', color: 'var(--badge-err-fg)' },
  },
  guardrail: {
    label: '机械守卫',
    style: { background: 'var(--badge-ok-bg)', borderColor: 'var(--badge-ok-border)', color: 'var(--badge-ok-fg)' },
  },
};

function computeSimpleLineDiff(prevText: string, nextText: string) {
  const a = prevText.split('\n');
  const b = nextText.split('\n');
  const aSet = new Set(a);
  const bSet = new Set(b);
  const rows: Array<{ kind: 'same' | 'add' | 'del'; line: string }> = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      rows.push({ kind: 'same', line: a[i] });
      i++;
      j++;
    } else if (i < a.length && !bSet.has(a[i])) {
      rows.push({ kind: 'del', line: a[i] });
      i++;
    } else if (j < b.length && !aSet.has(b[j])) {
      rows.push({ kind: 'add', line: b[j] });
      j++;
    } else if (i < a.length) {
      rows.push({ kind: 'del', line: a[i] });
      i++;
    } else if (j < b.length) {
      rows.push({ kind: 'add', line: b[j] });
      j++;
    }
  }
  return rows;
}

export function ContractsPane({
  contracts,
  activeWorkspacePath,
  onRefresh,
  onToast,
}: ContractsPaneProps) {
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [details, setDetails] = useState<Record<string, ContractDetail>>({});
  const [selectedRev, setSelectedRev] = useState<Record<string, number>>({});
  const [diffMode, setDiffMode] = useState<Record<string, boolean>>({});
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'contract' | 'decision' | 'pitfall' | 'guardrail'>('decision');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);

  const filtered = useMemo(() => {
    return contracts.filter((c) => {
      if (kindFilter !== 'all' && (c.kind || 'contract') !== kindFilter) return false;
      return true;
    });
  }, [contracts, kindFilter]);

  const toggleExpand = async (id: string) => {
    if (details[id]) {
      setDetails((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    try {
      const full = await api.getContract(id);
      setDetails((prev) => ({ ...prev, [id]: full }));
      setSelectedRev((prev) => ({ ...prev, [id]: full.revision || 1 }));
    } catch (err) {
      onToast(err instanceof Error ? err.message : '加载记录失败');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    try {
      await api.saveContract({
        title: title.trim(),
        kind,
        status: 'aligned',
        workspace_id: activeWorkspacePath || '',
        content: content.trim(),
        change_note: '从工作台新建',
      });
      setTitle('');
      setContent('');
      setShowCreate(false);
      onToast('已保存版本化记录');
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-pane-header)] px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-1">
          {[
            ['all', `全部 (${contracts.length})`],
            ['contract', '契约'],
            ['decision', '决策'],
            ['pitfall', '踩坑'],
            ['guardrail', '守卫'],
          ].map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setKindFilter(k)}
              className={`ui-btn rounded-lg border px-2 py-1 text-[11px] font-medium ${
                kindFilter === k
                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((s) => !s)}
          className="ui-btn ui-btn-primary inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold"
        >
          {showCreate ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          {showCreate ? '取消' : '新建'}
        </button>
      </div>

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="space-y-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3"
        >
          <div className="flex gap-2">
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as 'contract' | 'decision' | 'pitfall' | 'guardrail')}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-input)] px-2 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none"
            >
              <option value="contract">接口契约</option>
              <option value="decision">架构决策</option>
              <option value="pitfall">踩坑记录</option>
              <option value="guardrail">机械守卫</option>
            </select>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="标题..."
              className="flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-solid)] focus:outline-none"
            />
          </div>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={4}
            placeholder="支持 Markdown，保存后自动生成 v1 不可变修订快照..."
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-input)] p-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-solid)] focus:outline-none"
          />
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="ui-btn ui-btn-primary rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
            >
              {saving ? '保存中...' : '保存记录'}
            </button>
          </div>
        </form>
      )}

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
        {filtered.length === 0 ? (
          <div className="py-12 text-center text-xs text-[var(--text-muted)]">该分类下暂无契约或决策记录</div>
        ) : (
          filtered.map((c) => {
            const detail = details[c.id];
            const km = KIND_LABELS[c.kind || 'contract'] || KIND_LABELS.contract;
            const revisions = detail?.revisions || [];
            const activeRev = selectedRev[c.id] || detail?.revision || c.revision || 1;
            const activeRevObj = revisions.find((r) => r.revision === activeRev);
            const prevRevObj = revisions.find((r) => r.revision === activeRev - 1);
            const showDiff = Boolean(diffMode[c.id] && activeRevObj && prevRevObj);

            return (
              <div key={c.id} className="ui-card ui-hover-border rounded-xl p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="rounded-md border px-1.5 py-0.5 text-[10px] font-medium"
                        style={km.style}
                      >
                        {km.label}
                      </span>
                      <span className="rounded-md bg-[var(--bg-surface-2)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                        v{c.revision || 1}
                      </span>
                      <span className="truncate text-xs font-semibold text-[var(--text-primary)]">{c.title}</span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                      <span>{formatClock(c.updated_at)}</span>
                      {c.workspace_id && (
                        <span className="truncate" title={c.workspace_id}>
                          · {c.workspace_id.split('/').filter(Boolean).pop()}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleExpand(c.id)}
                    className="ui-btn ui-hover-surface inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                  >
                    {detail ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    {detail ? '收起' : '展开'}
                  </button>
                </div>

                {!detail ? (
                  <p className="mt-2 line-clamp-2 text-xs text-[var(--text-secondary)]">
                    {c.preview || c.content || ''}
                  </p>
                ) : (
                  <div className="mt-3 space-y-2.5 border-t border-[var(--border-subtle)] pt-2.5">
                    {revisions.length > 1 && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1">
                          {revisions.map((rev) => (
                            <button
                              key={rev.revision}
                              type="button"
                              onClick={() => setSelectedRev((p) => ({ ...p, [c.id]: rev.revision }))}
                              className={`ui-btn rounded-lg border px-2 py-0.5 font-mono text-[10.5px] ${
                                rev.revision === activeRev
                                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]'
                              }`}
                            >
                              v{rev.revision}
                            </button>
                          ))}
                        </div>
                        {prevRevObj && (
                          <button
                            type="button"
                            onClick={() => setDiffMode((p) => ({ ...p, [c.id]: !p[c.id] }))}
                            className={`ui-btn inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] ${
                              showDiff
                                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]'
                            }`}
                          >
                            <GitCompareArrows className="h-3 w-3" />
                            对比 v{prevRevObj.revision} → v{activeRev}
                          </button>
                        )}
                      </div>
                    )}

                    {activeRevObj?.change_note && (
                      <div className="text-[11px] text-[var(--text-muted)]">修订说明：{activeRevObj.change_note}</div>
                    )}

                    {showDiff && prevRevObj && activeRevObj ? (
                      <div className="max-h-72 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-2 font-mono text-[11px]">
                        {computeSimpleLineDiff(prevRevObj.content, activeRevObj.content).map((row, idx) => (
                          <div
                            key={idx}
                            className="whitespace-pre-wrap px-1.5"
                            style={
                              row.kind === 'add'
                                ? { background: 'var(--diff-add-bg)', color: 'var(--diff-add-fg)' }
                                : row.kind === 'del'
                                  ? { background: 'var(--diff-del-bg)', color: 'var(--diff-del-fg)' }
                                  : { color: 'var(--text-secondary)' }
                            }
                          >
                            {row.kind === 'add' ? '+ ' : row.kind === 'del' ? '- ' : '  '}
                            {row.line}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="max-h-72 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] p-3">
                        <SafeMarkdown content={activeRevObj?.content ?? detail.content} />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
