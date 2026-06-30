import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../lib/api';
import { useLogin } from './use-auth';

export function LoginPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const login = useLogin();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await login.mutateAsync({ email, password });
      const next = searchParams.get('next') || '/workspace/private/chat';
      navigate(next, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) setError(t('auth.err_invalid'));
        else if (err.status === 403) setError(t('auth.err_suspended'));
        else if (err.status === 429) setError(t('auth.err_rate_limit'));
        else setError(extractMessage(err.body) ?? t('auth.err_default'));
      } else {
        setError((err as Error).message);
      }
    }
  };

  return (
    <div className="min-h-screen bg-canvas flex items-center justify-center px-6">
      <div className="w-full max-w-[380px]">
        <div className="flex items-center gap-3 mb-8">
          <div className="w-10 h-10 rounded-lg bg-primary text-canvas flex items-center justify-center font-bold text-[18px]">
            π
          </div>
          <div>
            <div className="text-[16px] font-semibold text-ink leading-tight">EFY Agent OS</div>
            <div className="text-[12px] text-stone leading-tight">{t('auth.app_subtitle')}</div>
          </div>
        </div>

        <h1 className="text-[20px] font-semibold text-ink mb-1">{t('auth.login_title')}</h1>
        <p className="text-[13px] text-stone mb-6">{t('auth.login_hint')}</p>

        <form onSubmit={onSubmit} className="space-y-3">
          <div>
            <label className="block text-[12px] text-stone mb-1">{t('auth.email_label')}</label>
            <input
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full h-10 px-3 rounded-md bg-surface border border-hairline text-[14px] text-ink focus:outline-none focus:border-stone"
              placeholder="admin@example.local"
            />
          </div>
          <div>
            <label className="block text-[12px] text-stone mb-1">{t('auth.password_label')}</label>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full h-10 px-3 rounded-md bg-surface border border-hairline text-[14px] text-ink focus:outline-none focus:border-stone"
              placeholder="••••••••"
            />
          </div>
          {error && (
            <div className="text-[12px] text-danger bg-danger/5 border border-danger/20 rounded-md px-3 py-2">
              {error}
            </div>
          )}
          <button
            type="submit"
            disabled={login.isPending}
            className="w-full h-10 rounded-md bg-primary text-canvas text-[14px] font-medium hover:bg-charcoal disabled:bg-stone disabled:cursor-not-allowed"
          >
            {login.isPending ? t('auth.submitting') : t('auth.submit')}
          </button>
        </form>

        <p className="text-[11px] text-muted mt-6 text-center">{t('auth.forgot')}</p>
      </div>
    </div>
  );
}

function extractMessage(body: unknown): string | null {
  if (body && typeof body === 'object' && 'message' in body) {
    return String((body as { message: unknown }).message);
  }
  return null;
}
