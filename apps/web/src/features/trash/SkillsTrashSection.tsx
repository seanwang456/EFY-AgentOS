import { useTranslation } from 'react-i18next';
import { useSkillsTrash, useRestoreSkill, usePurgeSkill } from '../skills/use-skills';
import { TrashSectionShell, TrashEmpty, TrashLoading, TrashRowActions } from './common';

export function SkillsTrashSection() {
  const { t } = useTranslation();
  const list = useSkillsTrash();
  const restore = useRestoreSkill();
  const purge = usePurgeSkill();

  if (list.isLoading) return <TrashLoading />;
  if (list.error) {
    return (
      <p className="text-[13px] text-danger">
        {t('common.load_failed', { msg: (list.error as Error).message })}
      </p>
    );
  }
  const items = list.data ?? [];
  if (items.length === 0) return <TrashEmpty label={t('trash.empty_skills')} />;

  return (
    <TrashSectionShell
      headers={[t('trash.col_name'), t('trash.col_scope'), t('trash.col_updated_at'), t('trash.col_actions')]}
      gridCols="grid-cols-[1fr_120px_180px_180px]"
    >
      {items.map((s) => (
        <div
          key={s.id}
          className="grid grid-cols-[1fr_120px_180px_180px] gap-2 px-3 py-2 text-[13px] border-t border-hairline-soft items-center"
        >
          <span className="truncate text-ink" title={s.name}>
            {s.name}
          </span>
          <span className="text-stone text-[12px]">{s.scope}</span>
          <span className="text-stone tabular-nums">
            {s.updatedAt ? new Date(s.updatedAt).toLocaleString() : '—'}
          </span>
          <TrashRowActions
            onRestore={() => restore.mutate(s.id)}
            onPurge={() => purge.mutate(s.id)}
            disabled={restore.isPending || purge.isPending}
            confirmText={t('trash.purge_confirm', { name: s.name })}
          />
        </div>
      ))}
    </TrashSectionShell>
  );
}
