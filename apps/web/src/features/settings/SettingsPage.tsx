import { Navigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../lib/me';
import {
  SettingsSubNav,
  type SettingsSubNavItem,
  type SettingsSubNavSection,
} from './SettingsSubNav';
import { UserProfileSection } from './UserProfileSection';
import { UserPreferencesSection } from './UserPreferencesSection';
import { LlmConfigSection } from './admin/LlmConfigSection';
import { IntegrationsSection } from './admin/IntegrationsSection';
import { ToolsConfigSection } from './admin/ToolsConfigSection';
import { PiConfigSection } from './admin/PiConfigSection';
import { AuditLogSection } from './admin/AuditLogSection';
import { QuotaSection } from './admin/QuotaSection';
import { MemorySection } from './admin/MemorySection';
import { SandboxSection } from './admin/SandboxSection';
import { RuntimeSection } from './admin/RuntimeSection';
import { McpSection } from './admin/McpSection';

const USER_TAB_KEYS = ['profile', 'preferences'] as const;
const ADMIN_TAB_KEYS_ARR = [
  'llm',
  'integrations',
  'tools',
  'sandbox',
  'runtime',
  'mcp',
  'pi',
  'memory',
  'audit',
  'quota',
] as const;
const ADMIN_TAB_KEYS = new Set<string>(ADMIN_TAB_KEYS_ARR);

export function SettingsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const [searchParams] = useSearchParams();
  const tab = searchParams.get('tab') ?? 'profile';
  const isAdmin = me.data?.systemRole === 'admin';

  // member 试访问 admin tab → redirect 到 profile(防御 admin 降级 / 用户手敲 URL)
  if (!me.isLoading && me.data && !isAdmin && ADMIN_TAB_KEYS.has(tab)) {
    return <Navigate to="/settings?tab=profile" replace />;
  }

  const userTabs: ReadonlyArray<SettingsSubNavItem> = USER_TAB_KEYS.map((k) => ({
    key: k,
    label: t(`settings.tab_${k}`),
  }));
  const adminTabs: ReadonlyArray<SettingsSubNavItem> = ADMIN_TAB_KEYS_ARR.map((k) => ({
    key: k,
    label: t(`settings.tab_${k}`),
  }));

  const sections: SettingsSubNavSection[] = [{ label: t('settings.sec_user'), items: userTabs }];
  if (isAdmin) {
    sections.push({ label: t('settings.sec_admin'), items: adminTabs });
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">{t('settings.title')}</h1>
        <a
          href="/workspace/private/trash"
          className="ml-auto text-[12px] text-stone hover:text-ink"
        >
          {t('settings.trash_link')}
        </a>
      </div>
      <div className="flex-1 min-h-0 flex">
        <SettingsSubNav sections={sections} active={tab} />
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5">
          {tab === 'profile' && <UserProfileSection />}
          {tab === 'preferences' && <UserPreferencesSection />}
          {tab === 'llm' && isAdmin && <LlmConfigSection />}
          {tab === 'integrations' && isAdmin && <IntegrationsSection />}
          {tab === 'tools' && isAdmin && <ToolsConfigSection />}
          {tab === 'sandbox' && isAdmin && <SandboxSection />}
          {tab === 'runtime' && isAdmin && <RuntimeSection />}
          {tab === 'mcp' && isAdmin && <McpSection />}
          {tab === 'pi' && isAdmin && <PiConfigSection />}
          {tab === 'memory' && isAdmin && <MemorySection />}
          {tab === 'audit' && isAdmin && <AuditLogSection />}
          {tab === 'quota' && isAdmin && <QuotaSection />}
        </div>
      </div>
    </div>
  );
}
