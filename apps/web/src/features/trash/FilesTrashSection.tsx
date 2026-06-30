import { useTranslation } from 'react-i18next';
import { useMe } from '../../lib/me';
import { useFilesTrash, useRestoreFile, usePurgeFile } from '../files/use-files-trash';
import { TrashSectionShell, TrashEmpty, TrashLoading, TrashRowActions } from './common';

function formatBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

export function FilesTrashSection() {
  const { t } = useTranslation();
  const me = useMe();
  const wsId = me.data?.workspaces[0]?.id ?? null;
  const list = useFilesTrash(wsId);
  const restore = useRestoreFile(wsId);
  const purge = usePurgeFile(wsId);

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
  if (items.length === 0) return <TrashEmpty label={t('trash.empty_files')} />;

  return (
    <TrashSectionShell
      headers={[t('trash.col_path'), t('trash.col_size'), t('trash.col_deleted_at'), t('trash.col_actions')]}
      gridCols="grid-cols-[1fr_80px_180px_180px]"
    >
      {items.map((f) => (
        <div
          key={f.id}
          className="grid grid-cols-[1fr_80px_180px_180px] gap-2 px-3 py-2 text-[13px] border-t border-hairline-soft items-center"
        >
          <span className="truncate text-ink font-mono text-[12px]" title={f.relativePath}>
            {f.relativePath}
          </span>
          <span className="text-stone tabular-nums">{formatBytes(f.size)}</span>
          <span className="text-stone tabular-nums">
            {f.deletedAt ? new Date(f.deletedAt).toLocaleString() : '—'}
          </span>
          <TrashRowActions
            onRestore={() => restore.mutate(f.id)}
            onPurge={() => purge.mutate(f.id)}
            disabled={restore.isPending || purge.isPending}
            confirmText={t('trash.purge_confirm', { name: f.relativePath })}
          />
        </div>
      ))}
    </TrashSectionShell>
  );
}
