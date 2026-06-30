import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SessionQuickList } from '../features/sessions/SessionQuickList';
import { StorageUsage } from './StorageUsage';

const NAV_ITEMS: ReadonlyArray<{
  to: string;
  i18nKey: string;
  enabled: boolean;
}> = [
  { to: '/workspace/private/chat', i18nKey: 'nav.chat', enabled: true },
  { to: '/workspace/private/sessions', i18nKey: 'nav.sessions', enabled: true },
  { to: '/workspace/private/tasks', i18nKey: 'nav.tasks', enabled: true },
  { to: '/workspace/private/calendar', i18nKey: 'nav.calendar', enabled: true },
  { to: '/workspace/private/skills', i18nKey: 'nav.skills', enabled: true },
  { to: '/workspace/private/memories', i18nKey: 'nav.memories', enabled: true },
];

export function SidebarNav() {
  const { t } = useTranslation();
  return (
    <div className="h-full flex flex-col">
      <nav className="px-3 py-3 space-y-0.5">
        {NAV_ITEMS.map((item) =>
          item.enabled ? (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                'block px-3 py-1.5 rounded-md text-[14px] transition-colors ' +
                (isActive
                  ? 'bg-surface text-ink font-medium'
                  : 'text-charcoal hover:bg-surface-soft')
              }
            >
              {t(item.i18nKey)}
            </NavLink>
          ) : (
            <span
              key={item.to}
              className="block px-3 py-1.5 rounded-md text-[14px] text-stone cursor-not-allowed select-none"
              title={t('nav.coming_soon')}
            >
              {t(item.i18nKey)}
              <span className="ml-1.5 text-[10px] text-muted">{t('nav.coming_soon')}</span>
            </span>
          ),
        )}
      </nav>
      <div className="flex-1 min-h-0 border-t border-hairline-soft">
        <SessionQuickList />
      </div>
      <div className="border-t border-hairline-soft">
        <StorageUsage />
      </div>
    </div>
  );
}
