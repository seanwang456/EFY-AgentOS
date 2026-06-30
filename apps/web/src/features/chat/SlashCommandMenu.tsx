import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { SlashCommand } from './slash-commands';

interface Props {
  items: ReadonlyArray<SlashCommand>;
  selectedIndex: number;
  onSelect: (cmd: SlashCommand) => void;
  onHover: (index: number) => void;
}

export function SlashCommandMenu({ items, selectedIndex, onSelect, onHover }: Props) {
  const { t } = useTranslation();
  const itemsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = itemsRef.current?.children[selectedIndex] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  if (items.length === 0) {
    return (
      <div className="absolute bottom-full left-6 right-6 mb-2 rounded-xl border border-hairline bg-canvas shadow-soft overflow-hidden">
        <div className="px-4 py-3 text-[12px] text-stone">{t('slash.menu_empty')}</div>
      </div>
    );
  }

  return (
    <div className="absolute bottom-full left-6 right-6 mb-2 rounded-xl border border-hairline bg-canvas shadow-soft overflow-hidden">
      <div className="px-4 py-2 text-[11px] text-stone font-medium border-b border-hairline-soft bg-surface">
        {t('slash.menu_hint')}
      </div>
      <div ref={itemsRef} className="max-h-64 overflow-y-auto">
        {items.map((cmd, i) => {
          const active = i === selectedIndex;
          const disabled = cmd.disabled === true;
          const kindLabel =
            cmd.kind === 'efy-shortcut'
              ? t('slash.kind_efy_shortcut')
              : cmd.kind === 'pi-builtin'
                ? t('slash.kind_pi_builtin')
                : t('slash.kind_client');
          const kindClass =
            cmd.kind === 'efy-shortcut'
              ? 'bg-success-bg text-success-text'
              : cmd.kind === 'pi-builtin'
                ? 'bg-surface text-muted border border-hairline'
                : 'bg-brand-200 text-brand-deep';
          return (
            <div
              key={cmd.name}
              onClick={() => onSelect(cmd)}
              onMouseEnter={() => onHover(i)}
              className={
                'px-4 py-2.5 cursor-pointer flex items-baseline gap-3 transition-colors ' +
                (active ? 'bg-surface' : 'hover:bg-surface-soft')
              }
            >
              <code
                className={
                  'text-[14px] font-semibold w-20 shrink-0 ' +
                  (disabled ? 'text-muted' : active ? 'text-ink' : 'text-charcoal')
                }
              >
                /{cmd.name}
              </code>
              <span
                className={
                  'text-[13px] truncate flex-1 ' + (disabled ? 'text-muted' : 'text-slate')
                }
              >
                {cmd.desc}
              </span>
              {disabled && (
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-hairline-soft text-muted">
                  {t('slash.disabled_label')}
                </span>
              )}
              <span className={'text-[10px] px-1.5 py-0.5 rounded-full ' + kindClass}>
                {kindLabel}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
