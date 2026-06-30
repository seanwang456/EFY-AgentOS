import { useTranslation } from 'react-i18next';

export function UserPreferencesSection() {
  const { t } = useTranslation();
  return (
    <div className="max-w-[640px] space-y-5">
      <div>
        <h2 className="text-[14px] font-medium text-ink mb-1">{t('settings_user.preferences_title')}</h2>
        <p className="text-[12px] text-stone">{t('settings_user.preferences_hint')}</p>
      </div>
      <div className="p-4 rounded border border-hairline-soft bg-surface text-[13px] text-stone">
        <p className="font-medium text-ink mb-1">{t('settings_user.preferences_coming_soon_title')}</p>
        <p className="text-[12px]">{t('settings_user.preferences_coming_soon_body')}</p>
      </div>
    </div>
  );
}
