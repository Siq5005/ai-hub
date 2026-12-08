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
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="ui-pane ui-modal w-full max-w-md rounded-2xl p-7">
        <div className="mb-6 flex items-center gap-3.5 border-b border-[var(--border-subtle)] pb-5">
          <div className="ui-btn-primary flex h-11 w-11 shrink-0 items-center justify-center rounded-xl shadow-sm">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
              AI Hub 工作台
            </h1>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              本地回环隔离保护 · 仅授权当前主机访问
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="auth-token-input"
              className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]"
            >
              本地访问令牌（hub-auth.json）
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                id="auth-token-input"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="粘贴 64 位本地安全令牌..."
                className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-input)] py-2.5 pl-9 pr-3 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-solid)] focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <div
              className="rounded-xl border px-3 py-2 text-xs"
              style={{
                background: 'var(--badge-err-bg)',
                borderColor: 'var(--badge-err-border)',
                color: 'var(--badge-err-fg)',
              }}
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="ui-btn ui-btn-primary w-full rounded-xl py-2.5 text-xs font-semibold disabled:opacity-50"
          >
            {submitting ? '正在验证...' : '进入工作台'}
          </button>
        </form>

        <div className="mt-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5 text-xs text-[var(--text-secondary)]">
          <div className="mb-1.5 flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
            <Terminal className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            快捷免密打开
          </div>
          <p className="leading-relaxed">
            在终端运行{' '}
            <code className="rounded-md bg-[var(--bg-code)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent-text)]">
              ai-hub serve
            </code>
            ，系统将签发 60 秒一次性引导链接并自动完成会话建立。
          </p>
        </div>
      </div>
    </div>
  );
}
