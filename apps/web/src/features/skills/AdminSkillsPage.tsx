import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ApiError } from '../../lib/api';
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
import { SkillTrashDrawer } from './SkillTrashDrawer';
import { PublishModal } from './PublishModal';

type EditorState =
  | { kind: 'closed' }
  | { kind: 'create' }
  | { kind: 'edit'; skill: SkillListItem };

export function AdminSkillsPage() {
  const { t } = useTranslation();
  const list = useSkillsList();
  const del = useDeleteSkill();
  const scan = useScanSkills();
  const importMutation = useImportSkill();
  const fileInput = useRef<HTMLInputElement>(null);
  const [editor, setEditor] = useState<EditorState>({ kind: 'closed' });
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  // v0.2 M14 PR-B · 发布按钮
  const [publishing, setPublishing] = useState<SkillListItem | null>(null);

  const systemSkills = useMemo(
    () => (list.data ?? []).filter((s) => s.scope === 'system'),
    [list.data],
  );

  const onScan = async () => {
    setError(null);
    setScanNote(null);
    try {
      const r = await scan.mutateAsync();
      setScanNote(t('skills.scan_note_admin', { added: r.added, existed: r.existed, scanned: r.scanned }));
    } catch (err) {
      setError(extractMessage(err) ?? t('skills.err_scan_fail'));
    }
  };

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
    if (!file) return;
    setError(null);
    try {
      await importMutation.mutateAsync({ file, scope: 'system' });
    } catch (err) {
      setError(extractMessage(err) ?? t('skills.err_import_fail'));
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">{t('skills.admin_title')}</h1>
        <span className="text-[12px] text-stone">{t('skills.admin_count_summary', { count: systemSkills.length })}</span>
        <div className="ml-auto flex items-center gap-2">
          <Link
            to="/skills/catalog"
            className="px-3 h-8 rounded border border-hairline text-[12px] text-charcoal hover:bg-surface-soft inline-flex items-center gap-1"
            title={t('skills.catalog_link_hint')}
          >
            🛒 {t('skills.catalog_link')}
          </Link>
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
            className="px-3 h-8 rounded border border-hairline text-[12px] text-charcoal hover:bg-surface-soft"
          >
            {t('skills.btn_trash')}
          </button>
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            disabled={importMutation.isPending}
            className="px-3 h-8 rounded border border-hairline text-[12px] text-charcoal hover:bg-surface-soft disabled:text-muted"
          >
            {importMutation.isPending ? t('skills.btn_upload_pending') : t('skills.btn_upload')}
          </button>
          <button
            type="button"
            onClick={onScan}
            disabled={scan.isPending}
            className="px-3 h-8 rounded border border-hairline text-[12px] text-charcoal hover:bg-surface-soft disabled:text-muted"
          >
            {scan.isPending ? t('skills.btn_scan_pending') : t('skills.btn_scan')}
          </button>
          <button
            type="button"
            onClick={() => setEditor({ kind: 'create' })}
            className="px-3 h-8 rounded bg-primary text-canvas text-[12px] font-medium hover:bg-primary/90"
          >
            {t('skills.btn_new')}
          </button>
        </div>
      </div>

      {scanNote && (
        <div className="px-6 py-2 text-[12px] text-success-text bg-success-bg/60 border-b border-success-text/20">
          {scanNote}
        </div>
      )}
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
        {list.data && systemSkills.length === 0 && (
          <div className="px-6 py-8 text-center">
            <p className="text-[13px] text-stone">{t('skills.admin_empty_title')}</p>
            <p className="text-[12px] text-muted mt-1">{t('skills.admin_empty_hint')}</p>
          </div>
        )}
        {list.data && systemSkills.length > 0 && (
          <table className="w-full text-[14px] table-fixed">
            <colgroup>
              <col className="w-[240px]" />
              <col />
              <col className="w-[120px]" />
              <col className="w-[180px]" />
            </colgroup>
            <thead className="text-[11px] text-stone uppercase tracking-wider sticky top-0 bg-surface z-10">
              <tr className="border-b border-hairline">
                <th className="px-4 py-2.5 text-left font-medium">{t('skills.col_name')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('skills.col_description')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('skills.col_tools')}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t('skills.col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {systemSkills.map((s) => (
                <tr key={s.id} className="border-b border-hairline-soft hover:bg-surface-soft">
                  <td className="px-4 py-3 text-[13px] text-ink truncate">
                    {s.name}
                    <SkillSourceBadge source={s.source} />
                  </td>
                  <td className="px-3 py-3 text-[13px] text-stone truncate" title={s.description}>
                    {s.description}
                  </td>
                  <td className="px-3 py-3 text-[12px] text-stone truncate">
                    {s.allowedTools && s.allowedTools.length > 0
                      ? s.allowedTools.join(', ')
                      : t('skills.tools_all_label')}
                  </td>
                  <td className="px-3 py-3 text-right whitespace-nowrap">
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
                    ) : (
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
                          onClick={() => setEditor({ kind: 'edit', skill: s })}
                          title={s.source === 'external' ? t('skills.btn_edit_title_external') : t('skills.btn_edit_title_normal')}
                          className="ml-1 px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink disabled:text-muted disabled:hover:bg-transparent"
                        >
                          {t('skills.btn_edit')}
                        </button>
                        {/* v0.2 M14 PR-B · admin 可发布任何 system skill 到租户库 */}
                        {!s.publishedToTenantAt && !s.sourceCatalogSkillId && (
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
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {editor.kind !== 'closed' && (
        <SkillEditorModal
          mode={editor.kind}
          scope="system"
          existing={editor.kind === 'edit' ? editor.skill : undefined}
          onClose={() => setEditor({ kind: 'closed' })}
          onSaved={() => setEditor({ kind: 'closed' })}
        />
      )}

      {trashOpen && <SkillTrashDrawer filterScope="system" onClose={() => setTrashOpen(false)} />}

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
