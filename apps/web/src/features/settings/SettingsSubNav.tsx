import { useSearchParams } from 'react-router-dom';

export interface SettingsSubNavItem {
  key: string;
  label: string;
}

export interface SettingsSubNavSection {
  /** 段标题(可选 · 只有 1 个段时不显示)*/
  label?: string;
  items: ReadonlyArray<SettingsSubNavItem>;
}

export function SettingsSubNav({
  sections,
  active,
}: {
  sections: ReadonlyArray<SettingsSubNavSection>;
  active: string;
}) {
  const [, setSearchParams] = useSearchParams();
  const showLabels = sections.length > 1;
  return (
    <nav className="w-[180px] shrink-0 border-r border-hairline py-4 px-2 space-y-3">
      {sections.map((section, idx) => (
        <div key={section.label ?? `s${idx}`}>
          {showLabels && section.label && (
            <div className="text-[10px] text-muted uppercase tracking-wider px-3 mb-1">
              {section.label}
            </div>
          )}
          <ul className="space-y-0.5">
            {section.items.map((item) => {
              const isActive = item.key === active;
              return (
                <li key={item.key}>
                  <button
                    type="button"
                    onClick={() =>
                      setSearchParams({ tab: item.key }, { replace: true })
                    }
                    className={
                      'w-full text-left px-3 py-1.5 rounded-md text-[13px] transition-colors ' +
                      (isActive
                        ? 'bg-surface text-ink font-medium'
                        : 'text-charcoal hover:bg-surface-soft')
                    }
                  >
                    {item.label}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
