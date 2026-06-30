import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../lib/me';
import { ApiError } from '../../lib/api';
import { useAdminUsers, usePatchUser, type UserListItem } from './use-admin';
import { UserToolsModal } from './UserToolsModal';

export function AdminUsersPage() {
  const { t } = useTranslation();
  const me = useMe();
  const list = useAdminUsers();
  const patch = usePatchUser();
  const [error, setError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [toolsModalUser, setToolsModalUser] = useState<UserListItem | null>(null);

  const onToggleSuspend = async (u: UserListItem) => {
    setError(null);
    const nextStatus = u.status === 'active' ? 'suspended' : 'active';
    setPendingId(u.id);
    try {
      await patch.mutateAsync({ id: u.id, patch: { status: nextStatus } });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError(extractMessage(err.body) ?? t('common.operation_forbidden'));
      } else {
        setError((err as Error).message);
      }
    } finally {
      setPendingId(null);
    }
  };

  const onToggleAdmin = async (u: UserListItem) => {
    setError(null);
    const nextRole = u.systemRole === 'admin' ? 'member' : 'admin';
    setPendingId(u.id);
    try {
      await patch.mutateAsync({ id: u.id, patch: { systemRole: nextRole } });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError(extractMessage(err.body) ?? t('common.operation_forbidden'));
      } else {
        setError((err as Error).message);
      }
    } finally {
      setPendingId(null);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">{t('admin.users_title')}</h1>
        <span className="text-[12px] text-stone">
          {t('admin.users_count', { count: list.data?.length ?? 0 })}
        </span>
      </div>

      {error && (
        <div className="px-6 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
          {error}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        {list.isLoading && <p className="px-6 py-4 text-[13px] text-stone">{t('common.loading')}</p>}
        {list.error && (
          <p className="px-6 py-4 text-[13px] text-danger">
            {t('common.load_failed', { msg: (list.error as Error).message })}
          </p>
        )}
        {list.data && (
          <table className="w-full text-[14px] table-fixed">
            <colgroup>
              <col className="w-[220px]" />
              <col />
              <col className="w-[100px]" />
              <col className="w-[100px]" />
              <col className="w-[140px]" />
              <col className="w-[200px]" />
            </colgroup>
            <thead className="text-[11px] text-stone uppercase tracking-wider sticky top-0 bg-surface z-10">
              <tr className="border-b border-hairline">
                <th className="px-4 py-2.5 text-left font-medium">{t('admin.users_col_email')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('admin.users_col_name')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('admin.users_col_role')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('admin.users_col_status')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('admin.users_col_last_login')}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t('admin.users_col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((u) => {
                const isMe = u.id === me.data?.id;
                const isPending = pendingId === u.id;
                return (
                  <tr key={u.id} className="border-b border-hairline-soft hover:bg-surface-soft">
                    <td className="px-4 py-3 text-[13px] text-ink truncate" title={u.email}>
                      {u.email}
                      {isMe && (
                        <span className="ml-1.5 text-[10px] text-muted px-1 py-0.5 rounded bg-hairline-soft">
                          {t('common.you_tag')}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-[13px] text-ink truncate">{u.name}</td>
                    <td className="px-3 py-3">
                      <span
                        className={
                          'inline-flex px-2 py-0.5 rounded-full text-[11px] ' +
                          (u.systemRole === 'admin'
                            ? 'bg-primary/10 text-primary'
                            : 'bg-hairline-soft text-stone')
                        }
                      >
                        {u.systemRole}
                      </span>
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={
                          'inline-flex px-2 py-0.5 rounded-full text-[11px] ' +
                          (u.status === 'active'
                            ? 'bg-success-bg text-success-text'
                            : 'bg-danger/10 text-danger')
                        }
                      >
                        {u.status === 'active' ? t('admin.user_status_active') : t('admin.user_status_suspended')}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-[12px] text-stone">
                      {u.lastLoginAt ? formatRelative(u.lastLoginAt, t) : '—'}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setToolsModalUser(u)}
                        className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink"
                        title={t('admin.user_tools_btn_title')}
                      >
                        🛠 {t('admin.user_tools_btn')}
                      </button>
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={() => onToggleAdmin(u)}
                        className="ml-1 px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink disabled:text-muted"
                        title={u.systemRole === 'admin' ? t('admin.user_demote_admin') : t('admin.user_promote_admin')}
                      >
                        {u.systemRole === 'admin' ? t('admin.user_demote_admin') : t('admin.user_promote_admin')}
                      </button>
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={() => onToggleSuspend(u)}
                        className={
                          'ml-1 px-2 py-1 rounded text-[12px] disabled:text-muted ' +
                          (u.status === 'active'
                            ? 'text-stone hover:bg-danger/10 hover:text-danger'
                            : 'text-stone hover:bg-surface hover:text-ink')
                        }
                      >
                        {u.status === 'active' ? t('admin.user_suspend') : t('admin.user_resume')}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {toolsModalUser && (
        <UserToolsModal
          user={toolsModalUser}
          onClose={() => setToolsModalUser(null)}
        />
      )}
    </div>
  );
}

function extractMessage(body: unknown): string | null {
  if (body && typeof body === 'object' && 'message' in body) {
    return String((body as { message: unknown }).message);
  }
  return null;
}

import type { TFunction } from 'i18next';

function formatRelative(iso: string, t: TFunction): string {
  const now = Date.now();
  const ts = new Date(iso).getTime();
  const diff = Math.max(0, now - ts);
  const m = Math.floor(diff / 60_000);
  if (m < 1) return t('time.just_now');
  if (m < 60) return t('time.min_ago', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('time.hour_ago', { n: h });
  const d = Math.floor(h / 24);
  return t('time.day_ago', { n: d });
}
