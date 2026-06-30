import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import { useMe } from '../../lib/me';
import {
  downloadSkill,
  useDeleteSkill,
  useImportSkill,
  useScanSkills,
  useSkillsList,
  type SkillListItem,
} from './use-skills';
import { SkillEditorModal } from './SkillEditorModal';
import { SkillSourceBadge } from './SkillSourceBadge';
import { SkillToggleCell } from './SkillToggleCell';
import { SkillTrashDrawer } from './SkillTrashDrawer';
import { PublishModal } from './PublishModal';

type EditorState =
  | { kind: 'closed' }
  | { kind: 'create'; scope: 'system' | 'workspace' }
  | { kind: 'edit'; scope: 'system' | 'workspace'; skill: SkillListItem };

export function WorkspaceSkillsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const currentWs = me.data?.workspaces[0];
  const list = useSkillsList(currentWs?.id);
  const del = useDeleteSkill();
  const importMutation = useImportSkill();
  const scan = useScanSkills();
  const fileInput = useRef<HTMLInputElement>(null);
  const sysFileInput = useRef<HTMLInputElement>(null);
  const isAdmin = me.data?.systemRole === 'admin';

  const [editor, setEditor] = useState<EditorState>({ kind: 'closed' });
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  // v0.2 M14 PR-B
  const [publishing, setPublishing] = useState<SkillListItem | null>(null);
  const [sourceFilter, setSourceFilter] = useState<'all' | 'self' | 'catalog'>('all');

  const systemSkills = useMemo(() => (list.data ?? []).filter((s) => s.scope === 'system'), [list.data]);
  const workspaceSkills = useMemo(() => {
    const base = (list.data ?? []).filter((s) => s.scope === 'workspace');
    if (sourceFilter === 'self') return base.filter((s) => !s.sourceCatalogSkillId);
    if (sourceFilter === 'catalog') return base.filter((s) => !!s.sourceCatalogSkillId);
    return base;
  }, [list.data, sourceFilter]);

  const canWrite = currentWs && currentWs.role !== 'viewer';
  const isOwner = currentWs?.role === 'owner';

  const onDelete = async (id: string) => {
    setError(null);
    setPendingDelete(id);
    try {
      await del.mutateAsync(id);
      setConfirmDelete(null);
    } catch (err) {
      setError(extractMessage(err) ?? t('skills.err_delete_fail'));
    } finally {
      setPendingDelete(null);
    }
  };

  const onDownload = async (id: string, format: 'md' | 'zip') => {
    setError(null);
    setDownloading(id);
    try {
      await downloadSkill(id, format);
    } catch (err) {
      setError(extractMessage(err) ?? t('skills.err_download_fail'));
    } finally {
      setDownloading(null);
    }
  };

  const onImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !currentWs) return;
    setError(null);
    try {
      await importMutation.mutateAsync({ file, scope: 'workspace', workspaceId: currentWs.id });
    } catch (err) {
      setError(extractMessage(err) ?? t('skills.err_import_fail'));
    }
  };

  const onImportSystemFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      await importMutation.mutateAsync({ file, scope: 'system' });
    } catch (err) {
      setError(extractMessage(err) ?? t('skills.err_import_fail'));
    }
  };

  if (me.isLoading) {
    return <p className="px-6 py-4 text-[13px] text-stone">{t('common.loading')}</p>;
  }
  if (!currentWs) {
    return <p className="px-6 py-4 text-[13px] text-danger">{t('skills.no_workspace')}</p>;
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">{t('skills.ws_page_title', { ws: currentWs.name })}</h1>
        <span className="text-[12px] text-stone">
          {t('skills.ws_count_summary', { sys: systemSkills.length, ws_count: workspaceSkills.length })}
        </span>
        <Link
          to="/skills/catalog"
          className="ml-auto px-3 h-8 rounded border border-hairline text-[12px] text-charcoal hover:bg-surface-soft inline-flex items-center gap-1"
          title={t('skills.catalog_link_hint')}
        >
          🛒 {t('skills.catalog_link')}
        </Link>
        <span className="px-2 py-0.5 rounded-full text-[11px] bg-hairline-soft text-stone">
          {t('skills.ws_role_tag', { role: currentWs.role })}
        </span>
      </div>

      {error && (
        <div className="px-6 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
          {error}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        <section className="px-6 py-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-[13px] font-semibold text-ink">{t('skills.ws_section_system')}</h2>
            {isAdmin && (
              <div className="flex items-center gap-2">
                <input
                  ref={sysFileInput}
                  type="file"
                  accept=".md,.zip,application/zip,text/markdown"
                  className="hidden"
                  onChange={onImportSystemFile}
                />
                <button
                  type="button"
                  onClick={async () => {
                    setError(null);
                    try {
                      const r = await scan.mutateAsync();
                      setError(
                        t('skills.scan_note', { added: r.added, existed: r.existed, scanned: r.scanned }),
                      );
                    } catch (e) {
                      setError(e instanceof Error ? e.message : t('skills.err_scan_fail'));
                    }
                  }}
                  disabled={scan.isPending}
                  className="px-3 h-7 rounded border border-hairline text-[12px] text-charcoal hover:bg-surface-soft disabled:text-muted"
                  title={t('skills.btn_scan_title')}
                >
                  {scan.isPending ? t('skills.btn_scan_pending') : t('skills.btn_scan')}
                </button>
                <button
                  type="button"
                  onClick={() => sysFileInput.current?.click()}
                  disabled={importMutation.isPending}
                  className="px-3 h-7 rounded border border-hairline text-[12px] text-charcoal hover:bg-surface-soft disabled:text-muted"
                  title={t('skills.btn_upload_title_system')}
                >
                  {importMutation.isPending ? t('skills.btn_upload_pending') : t('skills.btn_upload')}
                </button>
                <button
                  type="button"
                  onClick={() => setEditor({ kind: 'create', scope: 'system' })}
                  className="px-3 h-7 rounded bg-primary text-canvas text-[12px] font-medium hover:bg-primary/90"
                  title={t('skills.btn_new_title_system')}
                >
                  {t('skills.btn_new')}
                </button>
              </div>
            )}
          </div>
          {systemSkills.length === 0 ? (
            <p className="text-[12px] text-muted">{t('skills.ws_empty_system')}</p>
          ) : (
            <table className="w-full text-[14px] table-fixed">
              <colgroup>
                <col className="w-[220px]" />
                <col className="w-[140px]" />
                <col />
                <col className="w-[100px]" />
              </colgroup>
              <thead className="text-[11px] text-stone uppercase tracking-wider">
                <tr className="border-b border-hairline">
                  <th className="px-3 py-2 text-left font-medium">{t('skills.col_name')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('skills.col_enabled')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('skills.col_description')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('skills.col_tools')}</th>
                </tr>
              </thead>
              <tbody>
                {systemSkills.map((s) => (
                  <tr key={s.id} className="border-b border-hairline-soft hover:bg-surface-soft">
                    <td className="px-3 py-2.5 text-[13px] text-ink truncate">
                      {s.name}
                      <SkillSourceBadge source={s.source} />
                    </td>
                    <td className="px-3 py-2.5">
                      <SkillToggleCell
                        skill={s}
                        workspaceId={currentWs.id}
                        toggleScope="user"
                        disabled={!canWrite}
                      />
                    </td>
                    <td className="px-3 py-2.5 text-[13px] text-stone truncate" title={s.description}>
                      {s.description}
                    </td>
                    <td className="px-3 py-2.5 text-[12px] text-stone truncate">
                      {s.allowedTools && s.allowedTools.length > 0
                        ? s.allowedTools.join(', ')
                        : t('skills.tools_all_label')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="px-6 py-4 border-t border-hairline-soft">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-[13px] font-semibold text-ink">{t('skills.ws_section_workspace')}</h2>
            {canWrite && (
              <div className="flex items-center gap-2">
                <input
                  ref={fileInput}
                  type="file"
                  accept=".md,.zip,application/zip,text/markdown"
                  className="hidden"
                  onChange={onImportFile}
                />
                <button
                  type="button"
                  onClick={() => setTrashOpen(true)}
                  className="px-3 h-7 rounded border border-hairline text-[12px] text-charcoal hover:bg-surface-soft"
                >
                  {t('skills.btn_trash')}
                </button>
                <button
                  type="button"
                  onClick={() => fileInput.current?.click()}
                  disabled={importMutation.isPending}
                  className="px-3 h-7 rounded border border-hairline text-[12px] text-charcoal hover:bg-surface-soft disabled:text-muted"
                >
                  {importMutation.isPending ? t('skills.btn_upload_pending') : t('skills.btn_upload')}
                </button>
                <button
                  type="button"
                  onClick={() => setEditor({ kind: 'create', scope: 'workspace' })}
                  className="px-3 h-7 rounded bg-primary text-canvas text-[12px] font-medium hover:bg-primary/90"
                >
                  {t('skills.btn_new')}
                </button>
              </div>
            )}
          </div>
          {/* v0.2 M14 PR-B · 来源 filter tab */}
          <div className="flex items-center gap-1 mb-3">
            {(['all', 'self', 'catalog'] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => setSourceFilter(kind)}
                className={
                  'px-2 py-1 rounded text-[12px] ' +
                  (sourceFilter === kind
                    ? 'bg-primary/10 text-primary font-medium'
                    : 'text-stone hover:bg-surface')
                }
              >
                {t(`skills.source_${kind}`)}
              </button>
            ))}
          </div>
          {workspaceSkills.length === 0 ? (
            <p className="text-[12px] text-muted">{t('skills.ws_empty_workspace')}</p>
          ) : (
            <table className="w-full text-[14px] table-fixed">
              <colgroup>
                <col className="w-[200px]" />
                <col className="w-[120px]" />
                <col className="w-[280px]" />
                <col className="w-[100px]" />
                <col />
              </colgroup>
              <thead className="text-[11px] text-stone uppercase tracking-wider">
                <tr className="border-b border-hairline">
                  <th className="px-3 py-2 text-left font-medium">{t('skills.col_name')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('skills.col_enabled')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('skills.col_description')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('skills.col_tools')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('skills.col_actions')}</th>
                </tr>
              </thead>
              <tbody>
                {workspaceSkills.map((s) => (
                  <tr key={s.id} className="border-b border-hairline-soft hover:bg-surface-soft">
                    <td className="px-3 py-2.5 text-[13px] text-ink truncate">
                      {s.name}
                      <SkillSourceBadge source={s.source} />
                    </td>
                    <td className="px-3 py-2.5">
                      <SkillToggleCell
                        skill={s}
                        workspaceId={currentWs.id}
                        toggleScope={isOwner ? 'workspace' : 'user'}
                        disabled={!canWrite}
                      />
                    </td>
                    <td className="px-3 py-2.5 text-[13px] text-stone truncate" title={s.description}>
                      {s.description}
                    </td>
                    <td className="px-3 py-2.5 text-[12px] text-stone truncate">
                      {s.allowedTools && s.allowedTools.length > 0
                        ? s.allowedTools.join(', ')
                        : t('skills.tools_all_label')}
                    </td>
                    <td className="px-3 py-2.5 text-left whitespace-nowrap">
                      {confirmDelete === s.id ? (
                        <span className="inline-flex items-center gap-1">
                          <span className="text-[11px] text-stone">{t('skills.confirm_delete_label')}</span>
                          <button
                            type="button"
                            disabled={pendingDelete === s.id}
                            onClick={() => onDelete(s.id)}
                            className="px-2 py-1 rounded text-[12px] text-danger hover:bg-danger/10 disabled:text-muted"
                          >
                            {t('skills.confirm_yes')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(null)}
                            className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface"
                          >
                            {t('skills.confirm_no')}
                          </button>
                        </span>
                      ) : canWrite ? (
                        <>
                          <button
                            type="button"
                            disabled={downloading === s.id}
                            onClick={() => onDownload(s.id, 'md')}
                            title={t('skills.btn_md_title')}
                            className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink disabled:text-muted"
                          >
                            {t('skills.btn_md')}
                          </button>
                          <button
                            type="button"
                            disabled={downloading === s.id}
                            onClick={() => onDownload(s.id, 'zip')}
                            title={t('skills.btn_zip_title')}
                            className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink disabled:text-muted"
                          >
                            {t('skills.btn_zip')}
                          </button>
                          <button
                            type="button"
                            disabled={s.source === 'external'}
                            onClick={() => setEditor({ kind: 'edit', scope: 'workspace', skill: s })}
                            title={s.source === 'external' ? t('skills.btn_edit_title_external') : t('skills.btn_edit_title_normal')}
                            className="ml-1 px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink disabled:text-muted disabled:hover:bg-transparent"
                          >
                            {t('skills.btn_edit')}
                          </button>
                          {/* v0.2 M14 PR-B · 发布按钮 · 仅 creator/admin · 不能发布已从 catalog 安装的 */}
                          {!s.publishedToTenantAt &&
                            !s.sourceCatalogSkillId &&
                            (s.createdByUserId === me.data?.id || isAdmin) && (
                              <button
                                type="button"
                                onClick={() => setPublishing(s)}
                                className="ml-1 px-2 py-1 rounded text-[12px] text-primary hover:bg-primary/10"
                              >
                                {t('skills.btn_publish')}
                              </button>
                            )}
                          {s.publishedToTenantAt && (
                            <span
                              className="ml-1 px-2 py-1 inline-block text-[11px] text-success"
                              title={t('skills.published_at', { time: s.publishedToTenantAt })}
                            >
                              ✓ {t('skills.published_badge')} · {s.installCount}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(s.id)}
                            className="ml-1 px-2 py-1 rounded text-[12px] text-stone hover:bg-danger/10 hover:text-danger"
                          >
                            {t('skills.btn_delete')}
                          </button>
                        </>
                      ) : (
                        <span className="text-[11px] text-muted">{t('skills.viewer_readonly')}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      {editor.kind !== 'closed' && (
        <SkillEditorModal
          mode={editor.kind}
          scope="workspace"
          workspaceId={currentWs.id}
          existing={editor.kind === 'edit' ? editor.skill : undefined}
          onClose={() => setEditor({ kind: 'closed' })}
          onSaved={() => setEditor({ kind: 'closed' })}
        />
      )}

      {trashOpen && (
        <SkillTrashDrawer
          filterScope="workspace"
          filterWorkspaceId={currentWs.id}
          onClose={() => setTrashOpen(false)}
        />
      )}

      {/* v0.2 M14 PR-B · 发布到租户库 modal */}
      {publishing && (
        <PublishModal
          skill={publishing}
          onClose={() => setPublishing(null)}
          onPublished={() => list.refetch()}
        />
      )}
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
