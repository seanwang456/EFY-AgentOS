import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  extractApiMessage,
  useAdminMemoriesList,
  useDeleteMemory,
  useRestoreMemory,
} from './use-memories';
import { MemoryKindBadge } from './MemoryKindBadge';

/**
 * docs/14-memory.md · admin 视角:全租户共享 memory(不含 personal,隐私)
 * - 只读 + emergency 软删 / 恢复
 * - 不直接编辑 — 让 owner 在 /workspace/<id>/memories 改
 */
export function AdminMemoriesPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const archived = searchParams.get('archived') === '1';
  const list = useAdminMemoriesList({ archived });
  const del = useDeleteMemory();
  const restore = useRestoreMemory();

  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const items = list.data ?? [];

  const onDelete = async (id: string) => {
    setError(null);
    setPendingDelete(id);
    try {
      await del.mutateAsync(id);
      setConfirmDelete(null);
    } catch (err) {
      setError(extractApiMessage(err) ?? t('memories.err_archive_fail'));
    } finally {
      setPendingDelete(null);
    }
  };

  const onRestore = async (id: string) => {
    setError(null);
    try {
      await restore.mutateAsync(id);
    } catch (err) {
      setError(extractApiMessage(err) ?? t('memories.err_restore_fail'));
    }
  };

  const toggleArchived = () => {
    const sp = new URLSearchParams(searchParams);
    if (archived) sp.delete('archived');
    else sp.set('archived', '1');
    setSearchParams(sp, { replace: true });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">{t('memories.admin_title')}</h1>
        <span className="text-[12px] text-stone">
          {archived ? t('memories.admin_count_archived', { n: items.length }) : t('memories.admin_count', { n: items.length })}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={toggleArchived}
            className={
              'h-8 px-3 rounded-md text-[12px] border ' +
              (archived
                ? 'bg-surface text-ink border-hairline'
                : 'border-hairline text-stone hover:bg-surface-soft')
            }
          >
            {archived ? t('memories.view_active') : t('memories.view_archived')}
          </button>
        </div>
      </div>

      {error && (
        <div className="px-6 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
          {error}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        {list.isLoading && <p className="px-6 py-4 text-[13px] text-stone">{t('common.loading')}</p>}
        {list.error && (
          <p className="px-6 py-4 text-[13px] text-danger">
            {t('common.load_failed', { msg: (list.error as Error).message })}
          </p>
        )}
        {!list.isLoading && items.length === 0 && (
          <div className="px-6 py-8 text-center">
            <p className="text-[13px] text-stone">
              {archived ? t('memories.admin_empty_archived') : t('memories.admin_empty_active')}
            </p>
          </div>
        )}
        {items.length > 0 && (
          <table className="w-full text-[14px] table-fixed">
            <colgroup>
              <col className="w-[160px]" />
              <col className="w-[120px]" />
              <col />
              <col className="w-[80px]" />
              <col className="w-[140px]" />
            </colgroup>
            <thead className="text-[11px] text-stone uppercase tracking-wider sticky top-0 bg-canvas z-10">
              <tr className="border-b border-hairline">
                <th className="px-4 py-2.5 text-left font-medium">{t('memories.col_workspace')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('memories.col_category')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('memories.col_title_summary')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('memories.col_weight')}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t('memories.col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((m) => (
                <tr key={m.id} className="border-b border-hairline-soft hover:bg-surface-soft">
                  <td className="px-4 py-3 text-[13px] text-stone truncate">
                    {m.workspaceName ?? '—'}
                  </td>
                  <td className="px-3 py-3 text-[13px] text-stone truncate">
                    {m.category}
                    <MemoryKindBadge kind={m.kind} />
                  </td>
                  <td className="px-3 py-3 text-[13px] text-ink truncate">
                    <div className="font-medium truncate">{m.title}</div>
                    <div className="text-[12px] text-stone truncate" title={m.content}>
                      {m.content.split('\n')[0]}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-[12px] text-stone">
                    {m.weight}
                    {!m.enabled && <span className="ml-1.5 text-[10px] text-muted">{t('memories.off_caption')}</span>}
                  </td>
                  <td className="px-3 py-3 text-right whitespace-nowrap">
                    {archived ? (
                      <button
                        type="button"
                        onClick={() => onRestore(m.id)}
                        className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink"
                      >
                        {t('memories.action_restore')}
                      </button>
                    ) : confirmDelete === m.id ? (
                      <span className="inline-flex items-center gap-1">
                        <span className="text-[11px] text-stone">{t('memories.inline_confirm_label_archive')}</span>
                        <button
                          type="button"
                          disabled={pendingDelete === m.id}
                          onClick={() => onDelete(m.id)}
                          className="px-2 py-1 rounded text-[12px] text-danger hover:bg-danger/10 disabled:text-muted"
                        >
                          {t('common.confirm')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(null)}
                          className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface"
                        >
                          {t('common.cancel')}
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(m.id)}
                        className="px-2 py-1 rounded text-[12px] text-stone hover:bg-danger/10 hover:text-danger"
                        title={t('memories.archive_title_admin')}
                      >
                        {t('memories.action_archive')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
