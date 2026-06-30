import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ApiError } from '../../lib/api';
import {
  useAdminInvitations,
  useCreateInvitation,
  useRevokeInvitation,
  type CreateInvitationResponse,
  type InvitationListItem,
} from './use-admin';

type InvitationStatus = 'active' | 'accepted' | 'revoked' | 'expired';

function statusOf(inv: InvitationListItem): InvitationStatus {
  if (inv.revokedAt) return 'revoked';
  if (inv.acceptedAt) return 'accepted';
  if (new Date(inv.expiresAt) < new Date()) return 'expired';
  return 'active';
}

export function AdminInvitationsPage() {
  const { t } = useTranslation();
  const list = useAdminInvitations();
  const create = useCreateInvitation();
  const revoke = useRevokeInvitation();
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateInvitationResponse | null>(null);

  const [email, setEmail] = useState('');
  const [systemRole, setSystemRole] = useState<'admin' | 'member'>('member');

  const onCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreated(null);
    try {
      const r = await create.mutateAsync({ email, systemRole });
      setCreated(r);
      setEmail('');
    } catch (err) {
      if (err instanceof ApiError) {
        setError(extractMessage(err.body) ?? t('admin.invitation_create_fail'));
      } else {
        setError((err as Error).message);
      }
    }
  };

  const onRevoke = async (id: string) => {
    setError(null);
    try {
      await revoke.mutateAsync(id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const onCopy = (url: string) => {
    void navigator.clipboard.writeText(url);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">{t('admin.invitations_title')}</h1>
        <span className="text-[12px] text-stone">
          {t('admin.invitations_count', { count: list.data?.length ?? 0 })}
        </span>
      </div>

      {/* 创建邀请 */}
      <div className="px-6 py-4 border-b border-hairline shrink-0 bg-canvas">
        <form onSubmit={onCreate} className="flex items-end gap-3 flex-wrap">
          <div className="flex-1 min-w-[200px]">
            <label className="block text-[11px] text-stone mb-1">{t('admin.invitation_email_label')}</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full h-9 px-3 rounded-md bg-surface border border-hairline text-[13px] text-ink focus:outline-none focus:border-stone"
              placeholder="alice@example.com"
            />
          </div>
          <div>
            <label className="block text-[11px] text-stone mb-1">{t('admin.invitation_role_label')}</label>
            <select
              value={systemRole}
              onChange={(e) => setSystemRole(e.target.value as 'admin' | 'member')}
              className="h-9 px-3 rounded-md bg-surface border border-hairline text-[13px] text-ink focus:outline-none focus:border-stone"
            >
              <option value="member">member</option>
              <option value="admin">admin</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={create.isPending}
            className="h-9 px-4 rounded-md bg-primary text-canvas text-[13px] font-medium hover:bg-charcoal disabled:bg-stone"
          >
            {create.isPending ? t('admin.invitation_creating') : t('admin.invitation_create')}
          </button>
        </form>

        {error && (
          <div className="mt-3 text-[12px] text-danger bg-danger/5 border border-danger/20 rounded-md px-3 py-2">
            {error}
          </div>
        )}

        {created && (
          <div className="mt-3 bg-success-bg border border-success-text/20 rounded-md px-3 py-2">
            <div className="text-[12px] text-success-text mb-1.5">{t('admin.invitation_created_hint')}</div>
            <div className="flex items-center gap-2">
              <code
                className="flex-1 text-[11px] text-ink font-mono bg-canvas border border-hairline rounded px-2 py-1 truncate"
                title={created.inviteUrl}
              >
                {created.inviteUrl}
              </code>
              <button
                type="button"
                onClick={() => onCopy(created.inviteUrl)}
                className="h-7 px-2 rounded text-[12px] text-stone border border-hairline hover:bg-surface hover:text-ink"
              >
                {t('admin.invitation_copy')}
              </button>
              <button
                type="button"
                onClick={() => setCreated(null)}
                className="h-7 px-2 rounded text-[12px] text-stone hover:bg-surface hover:text-ink"
              >
                {t('common.close')}
              </button>
            </div>
            <div className="mt-1 text-[10px] text-muted">
              {t('admin.invitation_expires_at', { date: formatDate(created.expiresAt) })}
            </div>
          </div>
        )}
      </div>

      {/* 列表 */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {list.isLoading && <p className="px-6 py-4 text-[13px] text-stone">{t('common.loading')}</p>}
        {list.data && list.data.length === 0 && (
          <div className="h-full flex items-center justify-center">
            <p className="text-[13px] text-stone">{t('admin.invitation_empty')}</p>
          </div>
        )}
        {list.data && list.data.length > 0 && (
          <table className="w-full text-[14px] table-fixed">
            <colgroup>
              <col className="w-[240px]" />
              <col className="w-[100px]" />
              <col className="w-[100px]" />
              <col />
              <col className="w-[140px]" />
              <col className="w-[120px]" />
            </colgroup>
            <thead className="text-[11px] text-stone uppercase tracking-wider sticky top-0 bg-surface z-10">
              <tr className="border-b border-hairline">
                <th className="px-4 py-2.5 text-left font-medium">{t('admin.invitation_col_email')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('admin.invitation_col_role')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('admin.invitation_col_status')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('admin.invitation_col_inviter')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('admin.invitation_col_expires')}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t('admin.invitation_col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((inv) => {
                const st = statusOf(inv);
                return (
                  <tr key={inv.id} className="border-b border-hairline-soft hover:bg-surface-soft">
                    <td className="px-4 py-3 text-[13px] text-ink truncate" title={inv.email}>
                      {inv.email}
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={
                          'inline-flex px-2 py-0.5 rounded-full text-[11px] ' +
                          (inv.systemRole === 'admin'
                            ? 'bg-primary/10 text-primary'
                            : 'bg-hairline-soft text-stone')
                        }
                      >
                        {inv.systemRole}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <StatusBadge status={st} />
                    </td>
                    <td className="px-3 py-3 text-[13px] text-stone truncate">
                      {inv.inviterName}
                    </td>
                    <td className="px-3 py-3 text-[12px] text-stone">
                      {formatRelative(inv.expiresAt, t)}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap">
                      {st === 'active' ? (
                        <button
                          type="button"
                          onClick={() => onRevoke(inv.id)}
                          disabled={revoke.isPending}
                          className="px-2 py-1 rounded text-[12px] text-stone hover:bg-danger/10 hover:text-danger disabled:text-muted"
                        >
                          {t('admin.invitation_revoke')}
                        </button>
                      ) : (
                        <span className="text-[11px] text-muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: InvitationStatus }) {
  const { t } = useTranslation();
  const style: Record<InvitationStatus, string> = {
    active: 'bg-success-bg text-success-text',
    accepted: 'bg-surface text-stone',
    revoked: 'bg-danger/10 text-danger',
    expired: 'bg-hairline-soft text-muted',
  };
  const labelKey: Record<InvitationStatus, string> = {
    active: 'admin.invitation_status_active',
    accepted: 'admin.invitation_status_accepted',
    revoked: 'admin.invitation_status_revoked',
    expired: 'admin.invitation_status_expired',
  };
  return (
    <span className={'inline-flex px-2 py-0.5 rounded-full text-[11px] ' + style[status]}>
      {t(labelKey[status])}
    </span>
  );
}

function extractMessage(body: unknown): string | null {
  if (body && typeof body === 'object' && 'message' in body) {
    return String((body as { message: unknown }).message);
  }
  return null;
}

function formatRelative(iso: string, t: TFunction): string {
  const now = Date.now();
  const ts = new Date(iso).getTime();
  const diff = ts - now;
  if (diff > 0) {
    const m = Math.ceil(diff / 60_000);
    if (m < 60) return t('time.min_until', { n: m });
    const h = Math.ceil(m / 60);
    if (h < 24) return t('time.hour_until', { n: h });
    return t('time.day_until', { n: Math.ceil(h / 24) });
  }
  const past = -diff;
  const m = Math.floor(past / 60_000);
  if (m < 1) return t('time.just_expired');
  if (m < 60) return t('time.min_ago_expired', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('time.hour_ago_expired', { n: h });
  return t('time.day_ago_expired', { n: Math.floor(h / 24) });
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return iso;
  }
}
