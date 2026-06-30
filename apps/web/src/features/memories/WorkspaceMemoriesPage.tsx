import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../lib/me';
import {
  extractApiMessage,
  useAdminMemoriesList,
  useDeleteMemory,
  useMemoriesList,
  useRestoreMemory,
  type MemoryListItem,
} from './use-memories';
import { MemoryEditorModal } from './MemoryEditorModal';
import { MemoryKindBadge } from './MemoryKindBadge';

type TabKey = 'shared' | 'personal' | 'auto';

const TAB_KEYS: ReadonlyArray<{ key: TabKey; labelKey: string; hintKey: string }> = [
  { key: 'shared', labelKey: 'memories.tab_shared', hintKey: 'memories.tab_shared_hint' },
  { key: 'personal', labelKey: 'memories.tab_personal', hintKey: 'memories.tab_personal_hint' },
  { key: 'auto', labelKey: 'memories.tab_auto', hintKey: 'memories.tab_auto_hint' },
];

type EditorState =
  | { kind: 'closed' }
  | { kind: 'create'; tab: 'shared' | 'personal' }
  | { kind: 'edit'; memory: MemoryListItem };

export function WorkspaceMemoriesPage() {
  const { t } = useTranslation();
  const me = useMe();
  const currentWs = me.data?.workspaces[0];
  const isAdmin = me.data?.systemRole === 'admin';
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = (searchParams.get('tab') as TabKey | null) ?? 'shared';
  const archived = searchParams.get('archived') === '1';
  const tenantWide = isAdmin && tab === 'shared' && searchParams.get('scope') === 'tenant';

  const filter = useMemo(() => {
    if (tab === 'shared') return { workspaceId: currentWs?.id, view: 'shared' as const, archived };
    if (tab === 'personal')
      return { workspaceId: currentWs?.id, view: 'personal' as const, archived };
    return { workspaceId: currentWs?.id, view: 'shared' as const, kind: 'auto' as const, archived };
  }, [tab, currentWs?.id, archived]);

  const wsList = useMemoriesList(filter);
  const adminList = useAdminMemoriesList({ archived });
  const list = tenantWide ? adminList : wsList;

  const del = useDeleteMemory();
  const restore = useRestoreMemory();

  const [editor, setEditor] = useState<EditorState>({ kind: 'closed' });
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const switchTab = (next: TabKey) => {
    const sp = new URLSearchParams(searchParams);
    sp.set('tab', next);
    setSearchParams(sp, { replace: true });
  };

  const toggleArchived = () => {
    const sp = new URLSearchParams(searchParams);
    if (archived) sp.delete('archived');
    else sp.set('archived', '1');
    setSearchParams(sp, { replace: true });
  };

  if (me.isLoading) {
    return <p className="px-6 py-4 text-[13px] text-stone">{t('common.loading')}</p>;
  }
  if (!currentWs) {
    return <p className="px-6 py-4 text-[13px] text-danger">{t('memories.no_workspace')}</p>;
  }

  const canWrite = currentWs.role !== 'viewer';
  const items = list.data ?? [];

  const onDelete = async (id: string) => {
    setError(null);
    setPendingDelete(id);
    try {
      await del.mutateAsync(id);
      setConfirmDelete(null);
    } catch (err) {
      setError(extractApiMessage(err) ?? t('memories.err_delete_fail'));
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

  const countSuffix =
    (archived ? t('memories.count_archived_suffix') : '') +
    (tenantWide ? t('memories.count_tenant_wide_suffix') : '');

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">
          {t('memories.ws_title', { ws: tenantWide ? t('memories.ws_tenant_label') : currentWs.name })}
        </h1>
        <span className="text-[12px] text-stone">
          {t('memories.count_normal', { n: items.length })}{countSuffix}
        </span>
        <span className="ml-auto px-2 py-0.5 rounded-full text-[11px] bg-hairline-soft text-stone">
          {t('memories.role_tag', { role: currentWs.role })}
        </span>
      </div>

      <div className="px-6 py-3 border-b border-hairline-soft flex items-center gap-2">
        {TAB_KEYS.map((tk) => (
          <button
            key={tk.key}
            type="button"
            onClick={() => switchTab(tk.key)}
            title={t(tk.hintKey)}
            className={
              'h-8 px-3 rounded-md text-[13px] transition-colors ' +
              (tab === tk.key
                ? 'bg-ink text-canvas'
                : 'text-stone hover:bg-surface-soft hover:text-ink')
            }
          >
            {t(tk.labelKey)}
          </button>
        ))}
        {isAdmin && tab === 'shared' && (
          <button
            type="button"
            onClick={() => {
              const sp = new URLSearchParams(searchParams);
              if (tenantWide) sp.delete('scope');
              else sp.set('scope', 'tenant');
              setSearchParams(sp, { replace: true });
            }}
            title={t('memories.toggle_tenant_title')}
            className={
              'h-8 px-3 rounded-md text-[12px] border ' +
              (tenantWide
                ? 'bg-primary/10 text-primary border-primary/30'
                : 'border-hairline text-stone hover:bg-surface-soft')
            }
          >
            {tenantWide ? t('memories.toggle_workspace') : t('memories.toggle_tenant')}
          </button>
        )}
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
          {canWrite && tab !== 'auto' && !archived && !tenantWide && (
            <button
              type="button"
              onClick={() =>
                setEditor({ kind: 'create', tab: tab === 'personal' ? 'personal' : 'shared' })
              }
              className="h-8 px-3 rounded-md bg-primary text-canvas text-[12px] font-medium hover:bg-primary/90"
            >
              {t('memories.new_btn')}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="px-6 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
          {error}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        {tab === 'auto' && !archived && (
          <div className="px-6 py-8 text-center">
            <p className="text-[13px] text-stone">{t('memories.auto_empty_title')}</p>
            <p className="text-[12px] text-muted mt-1">
              {t('memories.auto_empty_hint')}
              {items.length > 0 && t('memories.auto_empty_hint_with_items')}
            </p>
          </div>
        )}
        {list.isLoading && <p className="px-6 py-4 text-[13px] text-stone">{t('common.loading')}</p>}
        {list.error && (
          <p className="px-6 py-4 text-[13px] text-danger">
            {t('common.load_failed', { msg: (list.error as Error).message })}
          </p>
        )}
        {!list.isLoading && items.length === 0 && tab !== 'auto' && (
          <div className="px-6 py-8 text-center">
            <p className="text-[13px] text-stone">
              {archived
                ? t('memories.empty_archived')
                : tab === 'personal'
                  ? t('memories.empty_personal')
                  : t('memories.empty_shared')}
            </p>
            {!archived && canWrite && (
              <p className="text-[12px] text-muted mt-1">{t('memories.empty_hint')}</p>
            )}
          </div>
        )}
        {items.length > 0 && (
          <table className="w-full text-[14px] table-fixed">
            <colgroup>
              {tenantWide && <col className="w-[140px]" />}
              <col className="w-[140px]" />
              <col />
              <col className="w-[80px]" />
              <col className="w-[200px]" />
            </colgroup>
            <thead className="text-[11px] text-stone uppercase tracking-wider sticky top-0 bg-canvas z-10">
              <tr className="border-b border-hairline">
                {tenantWide && (
                  <th className="px-4 py-2.5 text-left font-medium">{t('memories.col_workspace')}</th>
                )}
                <th className="px-4 py-2.5 text-left font-medium">{t('memories.col_category')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('memories.col_title_summary')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('memories.col_weight')}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t('memories.col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((m) => (
                <tr key={m.id} className="border-b border-hairline-soft hover:bg-surface-soft">
                  {tenantWide && (
                    <td className="px-4 py-3 text-[13px] text-stone truncate">
                      {m.workspaceName ?? '—'}
                    </td>
                  )}
                  <td className="px-4 py-3 text-[13px] text-stone truncate">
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
                    {!m.enabled && (
                      <span className="ml-1.5 text-[10px] text-muted">{t('memories.off_caption')}</span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-right whitespace-nowrap">
                    {archived ? (
                      canWrite ? (
                        <button
                          type="button"
                          onClick={() => onRestore(m.id)}
                          className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink"
                        >
                          {t('memories.action_restore')}
                        </button>
                      ) : (
                        <span className="text-[11px] text-muted">{t('memories.viewer_readonly')}</span>
                      )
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
                    ) : canWrite ? (
                      <>
                        {!tenantWide && (
                          <button
                            type="button"
                            onClick={() => setEditor({ kind: 'edit', memory: m })}
                            className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink"
                          >
                            {t('memories.action_edit')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(m.id)}
                          title={tenantWide ? t('memories.archive_title_tenant') : undefined}
                          className="ml-1 px-2 py-1 rounded text-[12px] text-stone hover:bg-danger/10 hover:text-danger"
                        >
                          {t('memories.action_archive')}
                        </button>
                      </>
                    ) : (
                      <span className="text-[11px] text-muted">{t('memories.viewer_readonly')}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {editor.kind !== 'closed' && (
        <MemoryEditorModal
          mode={editor.kind}
          workspaceId={currentWs.id}
          defaultPersonal={editor.kind === 'create' ? editor.tab === 'personal' : false}
          existing={editor.kind === 'edit' ? editor.memory : undefined}
          onClose={() => setEditor({ kind: 'closed' })}
          onSaved={() => setEditor({ kind: 'closed' })}
        />
      )}
    </div>
  );
}
