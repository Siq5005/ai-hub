import React, { useEffect, useState } from 'react';
import { GitBranch, RefreshCw, FileCode2, AlertTriangle } from 'lucide-react';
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
      setError(err instanceof Error ? err.message : '加载 Git Diff 失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSelectedFile('all');
    load();
  }, [workspaceId]);

  if (!workspaceId) {
    return <div className="p-6 text-center text-xs text-zinc-500">请先在左侧选择或添加一个项目工作区</div>;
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
      <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <GitBranch className="h-3.5 w-3.5 text-sky-400" />
          <span className="font-mono font-medium text-zinc-200">{diff?.branch || '非 Git 目录'}</span>
          {diff?.is_git && (
            <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-zinc-400 tabular-nums">
              {diff.files.length} 个变更文件
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-xs text-zinc-300 transition hover:bg-white/[0.08]"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </button>
      </div>

      {error && (
        <div className="m-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {diff && !diff.is_git ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-zinc-500">
          <AlertTriangle className="h-5 w-5 text-amber-400/70" />
          当前工作区不是 Git 仓库，无法展示实时 Diff。
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {diff && diff.files.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-white/[0.06] bg-[#0a0d14] px-3 py-2">
              <button
                type="button"
                onClick={() => setSelectedFile('all')}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition ${
                  selectedFile === 'all'
                    ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-400/30'
                    : 'bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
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
                    className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-[11px] transition ${
                      selectedFile === f.path
                        ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/30'
                        : 'bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <FileCode2 className="h-3 w-3 shrink-0" />
                    <span className="max-w-[140px] truncate">{f.path.split('/').pop()}</span>
                    {typeof added === 'number' && added > 0 && <span className="text-emerald-400">+{added}</span>}
                    {typeof deleted === 'number' && deleted > 0 && <span className="text-rose-400">-{deleted}</span>}
                  </button>
                );
              })}
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-auto bg-[#07090e] p-3 font-mono text-[11.5px] leading-relaxed">
            {diff?.truncated && (
              <div className="mb-2 rounded border border-amber-400/25 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                Diff 超过 256 KB 保护阈值，已安全截断并脱敏。
              </div>
            )}
            {!diff?.diff_text ? (
              <div className="py-12 text-center font-sans text-xs text-zinc-500">
                工作区干净，暂无未提交改动 ✨
              </div>
            ) : (
              visibleLines.map((line, idx) => {
                let cls = 'text-zinc-300';
                if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
                  cls = 'font-semibold text-zinc-100 bg-white/[0.04]';
                } else if (line.startsWith('@@')) {
                  cls = 'text-indigo-300 bg-indigo-500/10';
                } else if (line.startsWith('+')) {
                  cls = 'text-emerald-300 bg-emerald-500/[0.10]';
                } else if (line.startsWith('-')) {
                  cls = 'text-rose-300 bg-rose-500/[0.10]';
                }
                return (
                  <div key={idx} className={`whitespace-pre px-2 ${cls}`}>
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
