import React, { useState } from 'react';
import { KeyRound, ShieldCheck, TerminalSquare } from 'lucide-react';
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
      setError('请输入 hub-auth.json 中的本地服务令牌');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await api.loginWithToken(cleaned);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : '认证失败，请核对令牌');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="prts-grid-bg flex min-h-screen items-center justify-center p-6">
      <div className="prts-frame prts-modal w-full max-w-md border border-white/[0.12] bg-[#0e0e10] p-7 shadow-2xl shadow-black/80">
        <div className="mb-1 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-500">
          <span>PRTS // NEURAL LINK</span>
          <span className="text-[#F4B400]">AUTH.REQUIRED</span>
        </div>

        <div className="mb-6 mt-3 flex items-center gap-3.5 border-b border-white/[0.08] pb-5">
          <div className="prts-chamfer-sm flex h-11 w-11 items-center justify-center bg-[#F4B400] text-black">
            <ShieldCheck className="h-5 w-5 stroke-[2.2]" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight text-zinc-100">AI HUB 战术终端</h1>
            <p className="text-xs text-zinc-400">本地回环隔离验证 · 仅授权当前主机接入</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="auth-token-input" className="mb-1.5 block font-mono text-[11px] uppercase tracking-wider text-zinc-400">
              ACCESS TOKEN // <span className="text-zinc-300 normal-case">hub-auth.json</span>
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
              <input
                id="auth-token-input"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="粘贴 64 位本地安全令牌..."
                className="w-full rounded-[3px] border border-white/[0.12] bg-[#080809] py-2.5 pl-9 pr-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-[#F4B400] focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <div className="border-l-2 border-rose-500 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="prts-btn prts-chamfer w-full bg-[#F4B400] py-2.5 text-xs font-bold uppercase tracking-[0.14em] text-black hover:bg-[#fbbf24] disabled:opacity-50"
          >
            {submitting ? 'VERIFYING...' : '连接终端 // CONNECT'}
          </button>
        </form>

        <div className="mt-6 border border-white/[0.08] bg-[#141417] p-3.5 text-xs text-zinc-400">
          <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-zinc-300">
            <TerminalSquare className="h-3.5 w-3.5 text-[#F4B400]" />
            快捷免输接入
          </div>
          <p className="leading-relaxed">
            终端执行 <code className="bg-black px-1.5 py-0.5 font-mono text-[#F4B400]">ai-hub serve</code>
            ，自动签发 60 秒一次性引导码并直接进入作战室。
          </p>
        </div>
      </div>
    </div>
  );
}
