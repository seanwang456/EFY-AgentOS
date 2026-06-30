import { useTranslation } from 'react-i18next';
import { useMe } from '../../lib/me';
import { SettingsField } from './common';

export function UserProfileSection() {
  const { t } = useTranslation();
  const me = useMe();
  if (me.isLoading) return <p className="text-[13px] text-stone">{t('common.loading')}</p>;
  if (!me.data)
    return (
      <p className="text-[13px] text-danger">
        {t('settings_user.load_failed_prefix', { msg: (me.error as Error)?.message })}
      </p>
    );

  const d = me.data;

  return (
    <div className="max-w-[640px] space-y-5">
      <div>
        <h2 className="text-[14px] font-medium text-ink mb-1">{t('settings_user.profile_title')}</h2>
        <p className="text-[12px] text-stone">{t('settings_user.profile_hint')}</p>
      </div>

      <SettingsField label={t('settings_user.profile_name')}>
        <div className="h-9 px-3 rounded border border-hairline bg-surface flex items-center text-[13px] text-ink">
          {d.name}
        </div>
      </SettingsField>

      <SettingsField label={t('settings_user.profile_email')}>
        <div className="h-9 px-3 rounded border border-hairline bg-surface flex items-center text-[13px] text-ink">
          {d.email}
        </div>
      </SettingsField>

      <SettingsField label={t('settings_user.profile_systemrole')}>
        <div className="h-9 px-3 rounded border border-hairline bg-surface flex items-center">
          <span
            className={
              'inline-flex px-2 py-0.5 rounded-full text-[11px] ' +
              (d.systemRole === 'admin'
                ? 'bg-primary/10 text-primary'
                : 'bg-hairline-soft text-stone')
            }
          >
            {d.systemRole}
          </span>
        </div>
      </SettingsField>

      <SettingsField label={t('settings_user.profile_tenant')}>
        <div className="h-9 px-3 rounded border border-hairline bg-surface flex items-center text-[13px] text-ink">
          {d.tenantName ?? '—'}
          {d.tenantSlug && <span className="ml-2 text-[11px] text-stone">({d.tenantSlug})</span>}
        </div>
      </SettingsField>

      <SettingsField label={t('settings_user.profile_workspaces')}>
        <div className="space-y-1">
          {d.workspaces.length === 0 ? (
            <p className="text-[12px] text-muted">{t('settings_user.profile_no_workspaces')}</p>
          ) : (
            d.workspaces.map((w) => (
              <div
                key={w.id}
                className="px-3 py-2 rounded border border-hairline bg-surface text-[13px] text-ink flex items-center gap-2"
              >
                <span className="font-medium">{w.name}</span>
                <span className="text-[11px] text-stone">{w.scope}</span>
                <span className="ml-auto text-[11px] text-muted">{w.role}</span>
              </div>
            ))
          )}
        </div>
      </SettingsField>

      {d.session && (
        <SettingsField label={t('settings_user.profile_session')}>
          <div className="text-[12px] text-stone">
            {t('settings_user.profile_session_expires', { date: new Date(d.session.expiresAt).toLocaleString() })}
          </div>
        </SettingsField>
      )}
    </div>
  );
}
