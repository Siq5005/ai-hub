import React, { useEffect, useState } from 'react';
import { AlertTriangle, FileCode2, GitBranch, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import type { WorkspaceDiffResult } from '../lib/types';

export function DiffViewer({ workspaceId }: { workspaceId: string | null }) {
  const [diff, setDiff] = useState<WorkspaceDiffResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedFile, setSelectedFile] = useState<string>('all');

  const load = async () => {
    if (!workspaceId) return;
    setLoading(true);
    setError('');
    try {
      const res = await api.getWorkspaceDiff(workspaceId);
      setDiff(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载代码变更失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSelectedFile('all');
    load();
  }, [workspaceId]);

  if (!workspaceId) {
    return <div className="p-6 text-center text-xs text-[var(--text-muted)]">请先在左侧添加项目目录</div>;
  }

  const rawLines = (diff?.diff_text || '').split('\n');
  let currentFile = '';
  const visibleLines = rawLines.filter((line) => {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/ b\/(.+)$/);
      currentFile = m ? m[1] : '';
    }
    if (selectedFile === 'all') return true;
    return currentFile === selectedFile;
  });

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-pane-header)] px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <GitBranch className="h-3.5 w-3.5 text-[var(--accent-text)]" />
          <span className="font-mono font-semibold text-[var(--text-primary)]">{diff?.branch || '非 Git 目录'}</span>
          {diff?.is_git && (
            <span className="rounded-md bg-[var(--bg-surface-2)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums">
              {diff.files.length} 个文件
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="ui-btn ui-hover-surface inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)]"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </button>
      </div>

      {error && (
        <div
          className="m-3 rounded-xl border px-3 py-2 text-xs"
          style={{
            background: 'var(--badge-err-bg)',
            borderColor: 'var(--badge-err-border)',
            color: 'var(--badge-err-fg)',
          }}
        >
          {error}
        </div>
      )}

      {diff && !diff.is_git ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-[var(--text-muted)]">
          <AlertTriangle className="h-5 w-5 text-amber-500" />
          当前目录不是 Git 仓库，无法查看代码变更。
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {diff && diff.files.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-2">
              <button
                type="button"
                onClick={() => setSelectedFile('all')}
                className={`ui-btn rounded-lg border px-2 py-1 text-[11px] font-medium ${
                  selectedFile === 'all'
                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                }`}
              >
                全部 ({diff.files.length})
              </button>
              {diff.files.map((f) => {
                const added = f.added ?? f.additions;
                const deleted = f.deleted ?? f.deletions;
                return (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setSelectedFile(f.path)}
                    className={`ui-btn inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-[11px] ${
                      selectedFile === f.path
                        ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <FileCode2 className="h-3 w-3 shrink-0" />
                    <span className="max-w-[140px] truncate">{f.path.split('/').pop()}</span>
                    {typeof added === 'number' && added > 0 && <span className="text-emerald-500">+{added}</span>}
                    {typeof deleted === 'number' && deleted > 0 && <span className="text-rose-500">-{deleted}</span>}
                  </button>
                );
              })}
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-auto bg-[var(--bg-code)] p-3 font-mono text-[11.5px] leading-relaxed">
            {diff?.truncated && (
              <div
                className="mb-2 rounded-lg border px-2.5 py-1.5 font-sans text-[11px]"
                style={{
                  background: 'var(--badge-warn-bg)',
                  borderColor: 'var(--badge-warn-border)',
                  color: 'var(--badge-warn-fg)',
                }}
              >
                变更体积超过 256 KB 上限，已自动脱敏并截断显示。
              </div>
            )}
            {!diff?.diff_text ? (
              <div className="py-12 text-center font-sans text-xs text-[var(--text-muted)]">
                工作区干净，暂无未提交改动
              </div>
            ) : (
              visibleLines.map((line, idx) => {
                let style: React.CSSProperties = { color: 'var(--text-secondary)' };
                if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
                  style = { color: 'var(--text-primary)', background: 'var(--bg-surface-2)', fontWeight: 600 };
                } else if (line.startsWith('@@')) {
                  style = { color: 'var(--diff-hunk-fg)', background: 'var(--diff-hunk-bg)' };
                } else if (line.startsWith('+')) {
                  style = { color: 'var(--diff-add-fg)', background: 'var(--diff-add-bg)' };
                } else if (line.startsWith('-')) {
                  style = { color: 'var(--diff-del-fg)', background: 'var(--diff-del-bg)' };
                }
                return (
                  <div key={idx} className="whitespace-pre px-2" style={style}>
                    {line || ' '}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
