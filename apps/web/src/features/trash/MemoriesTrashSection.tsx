import { useTranslation } from 'react-i18next';
import { useMe } from '../../lib/me';
import {
  useMemoriesTrash,
  useRestoreMemory,
  usePurgeMemory,
} from '../memories/use-memories';
import { TrashSectionShell, TrashEmpty, TrashLoading, TrashRowActions } from './common';

export function MemoriesTrashSection() {
  const { t } = useTranslation();
  const me = useMe();
  const wsId = me.data?.workspaces[0]?.id ?? null;
  const list = useMemoriesTrash(wsId);
  const restore = useRestoreMemory();
  const purge = usePurgeMemory();

  if (!wsId) return <TrashEmpty label={t('trash.no_workspace')} />;
  if (list.isLoading) return <TrashLoading />;
  if (list.error) {
    return (
      <p className="text-[13px] text-danger">
        {t('common.load_failed', { msg: (list.error as Error).message })}
      </p>
    );
  }
  const items = list.data ?? [];
  if (items.length === 0) return <TrashEmpty label={t('trash.empty_memories')} />;

  return (
    <TrashSectionShell
      headers={[t('trash.col_title'), t('trash.col_kind'), t('trash.col_archived_at'), t('trash.col_actions')]}
      gridCols="grid-cols-[1fr_100px_180px_180px]"
    >
      {items.map((m) => (
        <div
          key={m.id}
          className="grid grid-cols-[1fr_100px_180px_180px] gap-2 px-3 py-2 text-[13px] border-t border-hairline-soft items-center"
        >
          <span className="truncate text-ink" title={m.title}>
            {m.title}
          </span>
          <span className="text-stone text-[12px]">
            {m.kind === 'auto' ? 'auto' : m.userId ? t('trash.scope_personal') : t('trash.scope_shared')}
          </span>
          <span className="text-stone tabular-nums">
            {m.archivedAt ? new Date(m.archivedAt).toLocaleString() : '—'}
          </span>
          <TrashRowActions
            onRestore={() => restore.mutate(m.id)}
            onPurge={() => purge.mutate(m.id)}
            disabled={restore.isPending || purge.isPending}
            confirmText={t('trash.purge_confirm', { name: m.title })}
          />
        </div>
      ))}
    </TrashSectionShell>
  );
}
