import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export function SettingsField({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div>
      <label className="block text-[11px] text-stone font-medium uppercase tracking-wider mb-1.5">
        {label}
      </label>
      {children}
      {hint && <p className="text-[11px] text-muted mt-1">{hint}</p>}
    </div>
  );
}

export function SettingsPlaceholder({ pr, hint }: { pr: string; hint: string }) {
  const { t } = useTranslation();
  return (
    <div className="p-4 rounded border border-hairline-soft bg-surface text-[13px] text-stone">
      <p className="font-medium text-ink mb-1">{hint}</p>
      <p className="text-[12px]">{t('settings_user.placeholder_will_arrive', { pr })}</p>
    </div>
  );
}
