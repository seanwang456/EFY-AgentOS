import { useTranslation } from 'react-i18next';
import { useSessionsList, useRestore, usePurgeConversation } from '../sessions/use-sessions-list';
import { TrashSectionShell, TrashEmpty, TrashLoading, TrashRowActions } from './common';

export function SessionsTrashSection() {
  const { t } = useTranslation();
  const list = useSessionsList('deleted', '');
  const restore = useRestore();
  const purge = usePurgeConversation();
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (list.isLoading) return <TrashLoading />;
  if (list.error) {
    return (
      <p className="text-[13px] text-danger">
        {t('common.load_failed', { msg: (list.error as Error).message })}
      </p>
    );
  }
  if (items.length === 0) return <TrashEmpty label={t('trash.empty_sessions')} />;

  return (
    <TrashSectionShell
      headers={[t('trash.col_title'), t('trash.col_deleted_at'), t('trash.col_actions')]}
      gridCols="grid-cols-[1fr_180px_180px]"
    >
      {items.map((c) => (
        <div
          key={c.id}
          className="grid grid-cols-[1fr_180px_180px] gap-2 px-3 py-2 text-[13px] border-t border-hairline-soft items-center"
        >
          <span className="truncate text-ink" title={c.title}>
            {c.title || <em className="text-muted">{t('trash.untitled')}</em>}
          </span>
          <span className="text-stone tabular-nums">
            {c.deletedAt ? new Date(c.deletedAt).toLocaleString() : '—'}
          </span>
          <TrashRowActions
            onRestore={() => restore.mutate(c.id)}
            onPurge={() => purge.mutate(c.id)}
            disabled={restore.isPending || purge.isPending}
            confirmText={t('trash.purge_confirm', { name: c.title || c.id.slice(0, 8) })}
          />
        </div>
      ))}
      {list.hasNextPage && (
        <div className="px-3 py-2 text-center">
          <button
            type="button"
            onClick={() => list.fetchNextPage()}
            disabled={list.isFetchingNextPage}
            className="px-3 h-8 rounded text-[12px] border border-hairline hover:bg-surface"
          >
            {list.isFetchingNextPage ? t('common.loading') : t('common.load_more')}
          </button>
        </div>
      )}
    </TrashSectionShell>
  );
}
