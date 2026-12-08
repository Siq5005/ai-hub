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
      setError(err instanceof Error ? err.message : '加载代码差异失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSelectedFile('all');
    load();
  }, [workspaceId]);

  if (!workspaceId) {
    return <div className="p-6 text-center text-xs text-zinc-500">请先在左侧接入项目工作区</div>;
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
    <div className="flex h-full flex-col bg-[#0b0b0d]">
      <div className="flex items-center justify-between border-b border-white/[0.08] bg-[#0e0e10] px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <GitBranch className="h-3.5 w-3.5 text-[#F4B400]" />
          <span className="font-mono font-semibold text-zinc-100">{diff?.branch || '非 Git 目录'}</span>
          {diff?.is_git && (
            <span className="rounded-[2px] border border-white/[0.09] bg-white/[0.04] px-2 py-0.5 font-mono text-[10.5px] text-zinc-400 tabular-nums">
              {diff.files.length} FILES
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="prts-btn inline-flex items-center gap-1 rounded-[2px] border border-white/[0.1] bg-white/[0.03] px-2 py-1 text-xs text-zinc-300 hover:border-[#F4B400]/50 hover:text-[#F4B400]"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          同步
        </button>
      </div>

      {error && (
        <div className="m-3 border-l-2 border-rose-500 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {diff && !diff.is_git ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-zinc-500">
          <AlertTriangle className="h-5 w-5 text-[#F4B400]/70" />
          当前部署目录不是 Git 仓库，无法检视代码差异。
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {diff && diff.files.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-b border-white/[0.07] bg-[#0a0a0c] px-3 py-2">
              <button
                type="button"
                onClick={() => setSelectedFile('all')}
                className={`prts-btn rounded-[2px] border px-2 py-1 text-[11px] font-medium ${
                  selectedFile === 'all'
                    ? 'border-[#F4B400]/50 bg-[#F4B400]/15 text-[#F4B400]'
                    : 'border-white/[0.07] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'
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
                    className={`prts-btn inline-flex items-center gap-1.5 rounded-[2px] border px-2 py-1 font-mono text-[11px] ${
                      selectedFile === f.path
                        ? 'border-[#F4B400]/50 bg-[#F4B400]/15 text-[#FDE68A]'
                        : 'border-white/[0.07] bg-white/[0.03] text-zinc-400 hover:text-zinc-200'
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

          <div className="min-h-0 flex-1 overflow-auto bg-[#070708] p-3 font-mono text-[11.5px] leading-relaxed">
            {diff?.truncated && (
              <div className="mb-2 border-l-2 border-[#F4B400] bg-[#F4B400]/10 px-2.5 py-1.5 text-[11px] text-[#FDE68A]">
                差异超过 256 KB 上限，已自动脱敏并截断显示。
              </div>
            )}
            {!diff?.diff_text ? (
              <div className="py-12 text-center font-sans text-xs text-zinc-500">工作区干净，暂无未提交改动</div>
            ) : (
              visibleLines.map((line, idx) => {
                let cls = 'text-zinc-300';
                if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
                  cls = 'font-semibold text-zinc-100 bg-white/[0.05]';
                } else if (line.startsWith('@@')) {
                  cls = 'text-[#F4B400] bg-[#F4B400]/10';
                } else if (line.startsWith('+')) {
                  cls = 'text-emerald-300 bg-emerald-500/[0.11]';
                } else if (line.startsWith('-')) {
                  cls = 'text-rose-300 bg-rose-500/[0.11]';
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
