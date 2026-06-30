import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { ApiError } from '../../lib/api';
import { useInvitationPreview, useRegister } from './use-auth';

export function RegisterPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  const navigate = useNavigate();
  const preview = useInvitationPreview(token);
  const register = useRegister();

  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!token) {
    return (
      <CenterCard>
        <h1 className="text-[20px] font-semibold text-ink mb-2">{t('register.invalid_link_title')}</h1>
        <p className="text-[13px] text-stone">{t('register.invalid_link_hint')}</p>
      </CenterCard>
    );
  }

  if (preview.isLoading) {
    return (
      <CenterCard>
        <p className="text-[13px] text-stone">{t('register.loading_invite')}</p>
      </CenterCard>
    );
  }

  if (preview.error) {
    const msg =
      preview.error instanceof ApiError
        ? (extractMessage(preview.error.body) ?? t('register.invite_default_err'))
        : (preview.error as Error).message;
    return (
      <CenterCard>
        <h1 className="text-[20px] font-semibold text-ink mb-2">{t('register.invite_unavailable_title')}</h1>
        <p className="text-[13px] text-danger mb-4">{msg}</p>
        <p className="text-[12px] text-stone">{t('register.invite_contact_admin')}</p>
      </CenterCard>
    );
  }

  const inv = preview.data;
  if (!inv) return null;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError(t('register.err_password_too_short'));
      return;
    }
    if (password !== confirm) {
      setError(t('register.err_password_mismatch'));
      return;
    }
    if (!name.trim()) {
      setError(t('register.err_name_required'));
      return;
    }
    try {
      await register.mutateAsync({
        invitationToken: token,
        email: inv.email,
        password,
        name: name.trim(),
      });
      navigate('/workspace/private/chat', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 409) setError(t('register.err_email_taken'));
        else if (err.status === 400) setError(extractMessage(err.body) ?? t('register.invite_default_err'));
        else setError(extractMessage(err.body) ?? t('register.err_default'));
      } else {
        setError((err as Error).message);
      }
    }
  };

  return (
    <CenterCard>
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-lg bg-primary text-canvas flex items-center justify-center font-bold text-[18px]">
          π
        </div>
        <div>
          <div className="text-[16px] font-semibold text-ink leading-tight">EFY Agent OS</div>
          <div className="text-[12px] text-stone leading-tight">{inv.tenantName}</div>
        </div>
      </div>

      <h1 className="text-[20px] font-semibold text-ink mb-1">{t('register.title')}</h1>
      <p className="text-[13px] text-stone mb-1">
        <Trans
          i18nKey="register.invited_by"
          values={{ name: inv.inviterName, tenant: inv.tenantName }}
          components={[
            <span key="0" className="text-ink font-medium" />,
            <span key="1" className="text-ink font-medium" />,
          ]}
        />
      </p>
      {inv.workspaceName && (
        <p className="text-[12px] text-stone mb-1">
          {t('register.workspace_role_line', { ws: inv.workspaceName, role: inv.workspaceRole })}
        </p>
      )}
      <p className="text-[11px] text-muted mb-6">
        {t('register.expires_at', { date: formatDate(inv.expiresAt) })}
      </p>

      <form onSubmit={onSubmit} className="space-y-3">
        <div>
          <label className="block text-[12px] text-stone mb-1">{t('register.email_label')}</label>
          <input
            type="email"
            value={inv.email}
            readOnly
            className="w-full h-10 px-3 rounded-md bg-hairline-soft border border-hairline text-[14px] text-stone cursor-not-allowed"
          />
        </div>
        <div>
          <label className="block text-[12px] text-stone mb-1">{t('register.name_label')}</label>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full h-10 px-3 rounded-md bg-surface border border-hairline text-[14px] text-ink focus:outline-none focus:border-stone"
            placeholder={t('register.name_placeholder')}
            maxLength={120}
          />
        </div>
        <div>
          <label className="block text-[12px] text-stone mb-1">{t('register.password_label')}</label>
          <input
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full h-10 px-3 rounded-md bg-surface border border-hairline text-[14px] text-ink focus:outline-none focus:border-stone"
            placeholder="••••••••"
            minLength={8}
            maxLength={128}
          />
        </div>
        <div>
          <label className="block text-[12px] text-stone mb-1">{t('register.password_confirm_label')}</label>
          <input
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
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
          disabled={register.isPending}
          className="w-full h-10 rounded-md bg-primary text-canvas text-[14px] font-medium hover:bg-charcoal disabled:bg-stone disabled:cursor-not-allowed"
        >
          {register.isPending ? t('register.submitting') : t('register.submit')}
        </button>
      </form>
    </CenterCard>
  );
}

function CenterCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-canvas flex items-center justify-center px-6">
      <div className="w-full max-w-[380px]">{children}</div>
    </div>
  );
}

function extractMessage(body: unknown): string | null {
  if (body && typeof body === 'object' && 'message' in body) {
    return String((body as { message: unknown }).message);
  }
  return null;
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return iso;
  }
}
