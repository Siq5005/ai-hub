import React, { useState } from 'react';
import { KeyRound, ShieldCheck, Terminal } from 'lucide-react';
import { api } from '../lib/api';

interface AuthGateProps {
  onAuthenticated: () => void;
  initialError?: string;
}

export function AuthGate({ onAuthenticated, initialError = '' }: AuthGateProps) {
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(initialError);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = token.trim();
    if (!cleaned) {
      setError('请粘贴 hub-auth.json 中的本地服务 Token');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await api.loginWithToken(cleaned);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : '认证失败，请核对 Token');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#090b10] p-6">
      <div className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-[#0e1118] p-7 shadow-2xl shadow-black/50">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-sky-400/20 bg-sky-500/10 text-sky-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-zinc-100">AI Hub Command Center</h1>
            <p className="text-xs text-zinc-400">本地回环安全会话 · 仅限当前主机授权访问</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="auth-token-input" className="mb-1.5 block text-xs font-medium text-zinc-300">
              本地服务令牌（来自 <code className="font-mono text-sky-300">hub-auth.json</code>）
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
              <input
                id="auth-token-input"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="粘贴 64 位 hex token..."
                className="w-full rounded-xl border border-white/[0.09] bg-[#090b10] py-2.5 pl-9 pr-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-sky-400/60 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
              />
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-sky-500 py-2.5 text-sm font-medium text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
          >
            {submitting ? '正在校验...' : '解锁进入作战室'}
          </button>
        </form>

        <div className="mt-6 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5 text-xs text-zinc-400">
          <div className="mb-1.5 flex items-center gap-1.5 font-medium text-zinc-300">
            <Terminal className="h-3.5 w-3.5 text-sky-400" />
            推荐免输一键打开
          </div>
          <p className="leading-relaxed">
            在终端执行 <code className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-sky-200">ai-hub serve</code>
            ，会自动通过一次性 60 秒引导码打开浏览器并完成安全鉴权。
          </p>
        </div>
      </div>
    </div>
  );
}
