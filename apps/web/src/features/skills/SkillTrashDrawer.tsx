import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../lib/api';
import {
  usePurgeSkill,
  useRestoreSkill,
  useSkillsTrash,
} from './use-skills';

interface Props {
  /** 只展示这个 scope 的回收站项;不传 = 全部(系统级 + workspace) */
  filterScope?: 'system' | 'workspace';
  /** workspace 场景下限定到这个 workspaceId */
  filterWorkspaceId?: string;
  onClose: () => void;
}

export function SkillTrashDrawer({ filterScope, filterWorkspaceId, onClose }: Props) {
  const { t } = useTranslation();
  const list = useSkillsTrash();
  const restore = useRestoreSkill();
  const purge = usePurgeSkill();
  const [pending, setPending] = useState<string | null>(null);
  const [confirmPurge, setConfirmPurge] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const items = (list.data ?? []).filter((s) => {
    if (filterScope && s.scope !== filterScope) return false;
    if (filterWorkspaceId && s.scope === 'workspace' && s.workspaceId !== filterWorkspaceId) return false;
    return true;
  });

  const onRestore = async (id: string) => {
    setError(null);
    setPending(id);
    try {
      await restore.mutateAsync(id);
    } catch (err) {
      setError(extractMessage(err) ?? t('skills.err_restore_fail'));
    } finally {
      setPending(null);
    }
  };

  const onPurge = async (id: string) => {
    setError(null);
    setPending(id);
    try {
      await purge.mutateAsync(id);
      setConfirmPurge(null);
    } catch (err) {
      setError(extractMessage(err) ?? t('skills.err_purge_fail'));
    } finally {
      setPending(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full max-w-[640px] max-h-[80vh] bg-canvas rounded-lg border border-hairline shadow-xl flex flex-col">
        <div className="px-5 h-12 border-b border-hairline shrink-0 flex items-center justify-between">
          <h2 className="text-[14px] font-semibold text-ink">{t('skills.trash_title')}</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-stone hover:text-ink text-[18px] leading-none"
            aria-label={t('skills.trash_close')}
          >
            ×
          </button>
        </div>

        {error && (
          <div className="px-5 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
            {error}
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto">
          {list.isLoading && <p className="px-5 py-4 text-[13px] text-stone">{t('common.loading')}</p>}
          {list.error && (
            <p className="px-5 py-4 text-[13px] text-danger">
              {t('common.load_failed', { msg: (list.error as Error).message })}
            </p>
          )}
          {list.data && items.length === 0 && (
            <p className="px-5 py-8 text-center text-[13px] text-muted">{t('skills.trash_empty')}</p>
          )}
          {items.length > 0 && (
            <table className="w-full text-[14px]">
              <thead className="text-[11px] text-stone uppercase tracking-wider sticky top-0 bg-surface z-10">
                <tr className="border-b border-hairline">
                  <th className="px-3 py-2 text-left font-medium">{t('skills.trash_col_name')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('skills.trash_col_source')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('skills.trash_col_actions')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id} className="border-b border-hairline-soft hover:bg-surface-soft">
                    <td className="px-3 py-2.5 text-[13px] text-ink truncate" title={s.description}>
                      {s.name}
                      <span className="ml-1.5 text-[10px] text-muted">
                        ({s.scope}
                        {s.workspaceName ? ` · ${s.workspaceName}` : ''})
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-[12px] text-stone truncate">{s.source}</td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      {confirmPurge === s.id ? (
                        <span className="inline-flex items-center gap-1">
                          <span className="text-[11px] text-stone">{t('skills.confirm_delete_label')}</span>
                          <button
                            type="button"
                            disabled={pending === s.id}
                            onClick={() => onPurge(s.id)}
                            className="px-2 py-1 rounded text-[12px] text-danger hover:bg-danger/10 disabled:text-muted"
                          >
                            {t('skills.confirm_yes')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmPurge(null)}
                            className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface"
                          >
                            {t('skills.confirm_no')}
                          </button>
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={pending === s.id}
                            onClick={() => onRestore(s.id)}
                            className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink disabled:text-muted"
                          >
                            {t('skills.trash_action_restore')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmPurge(s.id)}
                            className="ml-1 px-2 py-1 rounded text-[12px] text-stone hover:bg-danger/10 hover:text-danger"
                          >
                            {t('skills.trash_action_purge')}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

function extractMessage(err: unknown): string | null {
  if (err instanceof ApiError) {
    const body = err.body;
    if (body && typeof body === 'object' && 'message' in body) {
      const m = (body as { message: unknown }).message;
      if (typeof m === 'string') return m;
      return JSON.stringify(m);
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return null;
}
