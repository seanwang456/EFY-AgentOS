import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

export function TrashLoading() {
  const { t } = useTranslation();
  return <p className="text-[13px] text-stone px-3 py-4">{t('common.loading')}</p>;
}

export function TrashEmpty({ label }: { label: string }) {
  return (
    <div className="px-3 py-8 text-center text-[13px] text-stone border border-hairline-soft rounded bg-surface">
      {label}
    </div>
  );
}

export function TrashSectionShell({
  headers,
  gridCols,
  children,
}: {
  headers: ReadonlyArray<string>;
  gridCols: string;
  children: ReactNode;
}) {
  return (
    <div className="rounded border border-hairline overflow-hidden">
      <div
        className={`grid ${gridCols} gap-2 px-3 py-1.5 bg-surface text-[11px] text-stone uppercase tracking-wider`}
      >
        {headers.map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
      {children}
    </div>
  );
}

export function TrashRowActions({
  onRestore,
  onPurge,
  disabled,
  confirmText,
}: {
  onRestore: () => void;
  onPurge: () => void;
  disabled?: boolean;
  confirmText: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={onRestore}
        disabled={disabled}
        className="px-2 h-7 rounded text-[12px] border border-hairline bg-canvas text-charcoal hover:bg-surface disabled:text-muted disabled:bg-surface"
      >
        {t('trash.action_restore')}
      </button>
      <button
        type="button"
        onClick={() => {
          if (confirm(confirmText)) onPurge();
        }}
        disabled={disabled}
        className="px-2 h-7 rounded text-[12px] border border-danger/30 bg-danger/5 text-danger hover:bg-danger/10 disabled:text-muted disabled:bg-surface"
      >
        {t('trash.action_purge')}
      </button>
    </div>
  );
}
