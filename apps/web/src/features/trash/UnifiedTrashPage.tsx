import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SessionsTrashSection } from './SessionsTrashSection';
import { FilesTrashSection } from './FilesTrashSection';
import { SkillsTrashSection } from './SkillsTrashSection';
import { MemoriesTrashSection } from './MemoriesTrashSection';

type TrashTab = 'sessions' | 'files' | 'skills' | 'memories';

const TAB_KEYS: ReadonlyArray<{ key: TrashTab; labelKey: string }> = [
  { key: 'sessions', labelKey: 'trash.tab_sessions' },
  { key: 'files', labelKey: 'trash.tab_files' },
  { key: 'skills', labelKey: 'trash.tab_skills' },
  { key: 'memories', labelKey: 'trash.tab_memories' },
];

function isTrashTab(v: string | null): v is TrashTab {
  return v === 'sessions' || v === 'files' || v === 'skills' || v === 'memories';
}

export function UnifiedTrashPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const tab: TrashTab = isTrashTab(tabParam) ? tabParam : 'sessions';

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">{t('trash.page_title')}</h1>
      </div>

      <div className="px-6 pt-4 shrink-0 border-b border-hairline-soft">
        <nav className="flex gap-1">
          {TAB_KEYS.map((tk) => {
            const active = tab === tk.key;
            return (
              <button
                key={tk.key}
                type="button"
                onClick={() => setSearchParams({ tab: tk.key }, { replace: true })}
                className={
                  'px-3 py-1.5 -mb-px text-[13px] border-b-2 transition-colors ' +
                  (active
                    ? 'border-ink text-ink font-medium'
                    : 'border-transparent text-stone hover:text-charcoal')
                }
              >
                {t(tk.labelKey)}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5">
        {tab === 'sessions' && <SessionsTrashSection />}
        {tab === 'files' && <FilesTrashSection />}
        {tab === 'skills' && <SkillsTrashSection />}
        {tab === 'memories' && <MemoriesTrashSection />}
      </div>
    </div>
  );
}
