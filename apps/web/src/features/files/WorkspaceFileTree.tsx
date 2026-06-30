import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { api } from '../../lib/api';
import { useConversation } from '../chat/conversation-context';
import { useFsChanged } from './use-fs-changed';
import { useFileUpload } from './use-file-upload';
import { useMkdir, useRename } from './use-files-ops';
import {
  useFilesTrash,
  usePurgeFile,
  useRestoreFile,
  type FileTrashItemDto,
} from './use-files-trash';
import { useMe } from '../../lib/me';

interface TreeNode {
  name: string;
  relativePath: string;
  kind: 'file' | 'directory';
  size?: number;
  children?: TreeNode[];
}
interface WorkspaceCurrentDto {
  id: string;
  rootPath?: string;
}

interface Props {
  onCollapse?: () => void;
}

const PREVIEW_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico',
  '.pdf',
  '.txt', '.md', '.markdown', '.csv', '.json', '.html', '.htm', '.xml',
  '.yaml', '.yml', '.toml',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.rb', '.go', '.rs', '.java', '.c', '.h', '.cpp', '.css', '.sh', '.log',
]);

function isPreviewable(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return false;
  return PREVIEW_EXT.has(name.slice(dot).toLowerCase());
}

export function WorkspaceFileTree({ onCollapse }: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { id: conversationId } = useConversation();
  const me = useMe();

  useFsChanged();

  const ws = useQuery({
    queryKey: ['workspaces', 'current'],
    queryFn: () => api<WorkspaceCurrentDto>('/api/workspaces/current'),
  });
  const tree = useQuery({
    queryKey: ['workspaces', ws.data?.id, 'tree'],
    queryFn: () => api<TreeNode>(`/api/workspaces/${ws.data!.id}/tree?depth=10`),
    enabled: !!ws.data?.id,
    refetchInterval: 5 * 60_000,
  });

  useEffect(() => {
    if (ws.data?.id) {
      queryClient.invalidateQueries({ queryKey: ['workspaces', ws.data.id, 'tree'] });
    }
  }, [conversationId, ws.data?.id, queryClient]);

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['']));
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [trashMode, setTrashMode] = useState(false);
  const [trashPendingAction, setTrashPendingAction] = useState<
    { id: string; type: 'restore' | 'purge' } | null
  >(null);
  const uploadTargetRef = useRef<string>('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);

  const workspaceId = ws.data?.id ?? null;
  const isViewer =
    me.data?.systemRole !== 'admin' &&
    workspaceId != null &&
    me.data?.workspaces.find((w) => w.id === workspaceId)?.role === 'viewer';

  const upload = useFileUpload();
  const mkdir = useMkdir();
  const rename = useRename();
  const trash = useFilesTrash(trashMode ? workspaceId : null);
  const restore = useRestoreFile(workspaceId);
  const purge = usePurgeFile(workspaceId);
  const trashCount = useFilesTrash(workspaceId);

  const deleteByPath = useMutation({
    mutationFn: ({ wsId, relPath }: { wsId: string; relPath: string }) => {
      const sp = new URLSearchParams();
      sp.set('workspaceId', wsId);
      sp.set('path', relPath);
      return api<{ deleted: true; trashedTo: string | null }>(
        `/api/files/by-path?${sp.toString()}`,
        { method: 'DELETE' },
      );
    },
    onSuccess: () => {
      if (workspaceId) {
        queryClient.invalidateQueries({ queryKey: ['workspaces', workspaceId, 'tree'] });
        queryClient.invalidateQueries({ queryKey: ['files', workspaceId] });
        queryClient.invalidateQueries({
          queryKey: ['workspaces', workspaceId, 'storage-usage'],
        });
      }
      setPendingDelete(null);
    },
  });

  const toggle = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleUpload = (files: File[]) => {
    if (!workspaceId || isViewer) return;
    const target = uploadTargetRef.current;
    for (const f of files) {
      upload.mutate({ workspaceId, relativePath: target, file: f });
    }
  };

  const openUploadDialog = (targetRelPath: string) => {
    if (!workspaceId || isViewer) return;
    uploadTargetRef.current = targetRelPath;
    fileInputRef.current?.click();
  };

  const handleMkdir = (parentRel: string) => {
    if (!workspaceId || isViewer) return;
    const promptMsg = parentRel
      ? t('files.prompt_mkdir_under', { parent: parentRel })
      : t('files.prompt_mkdir_root');
    const name = window.prompt(promptMsg, t('files.prompt_mkdir_default'));
    if (!name) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed.includes('/') || trimmed.includes('\\')) {
      window.alert(t('files.alert_name_empty_or_slash'));
      return;
    }
    mkdir.mutate(
      { workspaceId, parentPath: parentRel, name: trimmed },
      {
        onSuccess: (data) => {
          setExpanded((s) => new Set([...s, parentRel, data.relativePath]));
        },
        onError: (err) =>
          window.alert(t('files.alert_mkdir_fail', { msg: (err as Error).message })),
      },
    );
  };

  const submitRename = (fromPath: string, newName: string) => {
    if (!workspaceId) {
      setRenamingPath(null);
      return;
    }
    const trimmed = newName.trim();
    const oldName = fromPath.split('/').pop() ?? '';
    if (!trimmed || trimmed === oldName) {
      setRenamingPath(null);
      return;
    }
    if (trimmed.includes('/') || trimmed.includes('\\')) {
      window.alert(t('files.alert_name_slash'));
      return;
    }
    const parent = fromPath.includes('/')
      ? fromPath.slice(0, fromPath.lastIndexOf('/'))
      : '';
    const toPath = parent ? `${parent}/${trimmed}` : trimmed;
    rename.mutate(
      { workspaceId, fromPath, toPath },
      {
        onSuccess: () => setRenamingPath(null),
        onError: (err) => {
          window.alert(t('files.alert_rename_fail', { msg: (err as Error).message }));
          setRenamingPath(null);
        },
      },
    );
  };

  const openPreview = (relPath: string, fileName: string) => {
    if (!workspaceId) return;
    if (!isPreviewable(fileName)) return;
    const sp = new URLSearchParams();
    sp.set('workspaceId', workspaceId);
    sp.set('path', relPath);
    window.open(`/api/files/preview-by-path?${sp.toString()}`, '_blank', 'noopener,noreferrer');
  };

  const downloadFile = (relPath: string) => {
    if (!workspaceId) return;
    const sp = new URLSearchParams();
    sp.set('workspaceId', workspaceId);
    sp.set('path', relPath);
    window.location.href = `/api/files/download-by-path?${sp.toString()}`;
  };

  const exportZip = (relPath: string) => {
    if (!workspaceId) return;
    const sp = new URLSearchParams();
    sp.set('workspaceId', workspaceId);
    if (relPath) sp.set('path', relPath);
    window.location.href = `/api/files/export-zip?${sp.toString()}`;
  };

  const trashItemCount = trashCount.data?.length ?? 0;

  return (
    <div className="h-full w-[280px] flex flex-col">
      <div className="px-4 h-14 shrink-0 flex items-center gap-2 border-b border-hairline">
        {trashMode ? (
          <button
            type="button"
            onClick={() => {
              setTrashMode(false);
              setTrashPendingAction(null);
            }}
            className="w-7 h-7 rounded-full hover:bg-surface inline-flex items-center justify-center text-stone hover:text-ink shrink-0"
            title={t('files.btn_back_to_workspace')}
            aria-label={t('files.btn_back_to_workspace')}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M9 3l-4 4 4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ) : (
          <FolderIcon />
        )}
        <h3 className="flex-1 text-[14px] font-medium text-ink truncate">
          {trashMode ? t('files.header_trash') : t('files.header_workspace')}
        </h3>

        {!trashMode && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const fs = Array.from(e.target.files ?? []);
                if (fs.length > 0) handleUpload(fs);
                if (fileInputRef.current) fileInputRef.current.value = '';
              }}
            />
            <button
              type="button"
              disabled={!workspaceId}
              onClick={() => exportZip('')}
              className="w-7 h-7 rounded-full hover:bg-surface inline-flex items-center justify-center text-stone hover:text-ink disabled:text-muted disabled:hover:bg-transparent disabled:cursor-not-allowed"
              title={t('files.btn_export_zip_workspace_title')}
              aria-label={t('files.btn_export_zip_workspace_aria')}
            >
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M3.5 2h5l2 2v7.5a1 1 0 01-1 1h-6a1 1 0 01-1-1V3a1 1 0 011-1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                <path d="M7 5v1m0 1v1m0 1v1m0 1v0.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              disabled={!workspaceId || !!isViewer || mkdir.isPending}
              onClick={() => handleMkdir('')}
              className="w-7 h-7 rounded-full hover:bg-surface inline-flex items-center justify-center text-stone hover:text-ink disabled:text-muted disabled:hover:bg-transparent disabled:cursor-not-allowed"
              title={isViewer ? t('files.viewer_readonly') : t('files.btn_mkdir_root_title')}
              aria-label={t('files.btn_mkdir_root_aria')}
            >
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M1.5 4A1 1 0 012.5 3h2.5l1 1h4.5A1 1 0 0111.5 5v6.5a1 1 0 01-1 1H2.5a1 1 0 01-1-1V4z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                <path d="M6.5 7.5h-2M6.5 7.5h2M6.5 7.5v-2M6.5 7.5v2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              disabled={!workspaceId || !!isViewer || upload.isPending}
              onClick={() => openUploadDialog('')}
              className="w-7 h-7 rounded-full hover:bg-surface inline-flex items-center justify-center text-stone hover:text-ink disabled:text-muted disabled:hover:bg-transparent disabled:cursor-not-allowed"
              title={
                isViewer
                  ? t('files.viewer_readonly')
                  : upload.isPending
                    ? t('files.btn_upload_root_uploading')
                    : t('files.btn_upload_root_title')
              }
              aria-label={t('files.btn_upload_root_aria')}
            >
              {upload.isPending ? (
                <svg width="14" height="14" viewBox="0 0 14 14" className="animate-spin" aria-hidden="true">
                  <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.4" opacity="0.25" />
                  <path d="M12 7a5 5 0 0 0-5-5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                  <path d="M7 2.5v8M7 2.5L4 5.5M7 2.5L10 5.5M2.5 11.5h9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          </>
        )}

        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            className="w-7 h-7 rounded-full hover:bg-surface inline-flex items-center justify-center text-stone hover:text-ink"
            title={t('files.btn_collapse_title')}
            aria-label={t('files.btn_collapse_aria')}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M9 3l-4 4 4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>

      {!trashMode && upload.error && (
        <div
          className="px-3 py-2 text-[11px] text-danger bg-danger/5 border-b border-danger/20 truncate"
          title={(upload.error as Error).message}
        >
          {t('files.err_upload_prefix', { msg: (upload.error as Error).message })}
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-2 py-2 text-[13px] min-h-0">
        {trashMode ? (
          <TrashList
            data={trash.data}
            isLoading={trash.isLoading}
            error={trash.error as Error | null}
            pending={trashPendingAction}
            setPending={setTrashPendingAction}
            onRestore={(id) => restore.mutate(id)}
            onPurge={(id) => purge.mutate(id)}
            isViewer={!!isViewer}
            restoring={restore.isPending}
            purging={purge.isPending}
          />
        ) : (
          <>
            {tree.isLoading && <p className="px-2 py-1 text-[12px] text-stone">{t('files.tree_loading')}</p>}
            {tree.error && <p className="px-2 py-1 text-[12px] text-danger">{t('files.tree_load_failed')}</p>}
            {tree.data && (
              <TreeBranch
                node={tree.data}
                depth={0}
                expanded={expanded}
                onToggle={toggle}
                pendingDelete={pendingDelete}
                setPendingDelete={setPendingDelete}
                onDelete={(relPath) =>
                  workspaceId && deleteByPath.mutate({ wsId: workspaceId, relPath })
                }
                isViewer={!!isViewer}
                isAdmin={me.data?.systemRole === 'admin'}
                onOpenFile={openPreview}
                uploading={upload.isPending}
                deleting={deleteByPath.isPending}
                onUploadInto={openUploadDialog}
                onMkdirIn={handleMkdir}
                onDownloadFile={downloadFile}
                onExportZip={exportZip}
                renamingPath={renamingPath}
                setRenamingPath={setRenamingPath}
                submitRename={submitRename}
                renaming={rename.isPending}
              />
            )}
          </>
        )}
      </div>

      <div className="shrink-0 border-t border-hairline-soft px-2 py-1.5 flex items-center">
        <button
          type="button"
          onClick={() => {
            setTrashMode((m) => !m);
            setTrashPendingAction(null);
          }}
          className={
            'inline-flex items-center gap-1.5 px-2 h-7 rounded text-[12px] transition-colors ' +
            (trashMode
              ? 'bg-surface text-ink font-medium'
              : 'text-stone hover:bg-surface-soft hover:text-ink')
          }
          title={trashMode ? t('files.trash_title_back') : t('files.trash_title_view')}
        >
          <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true">
            <path d="M2.5 4h9M5 4V2.5h4V4M5.5 7v3M8.5 7v3M3.5 4l.5 8h6l.5-8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {t('files.footer_trash')}
          {trashItemCount > 0 && (
            <span
              className={
                'ml-0.5 text-[10px] px-1 rounded-full ' +
                (trashMode ? 'bg-ink/10 text-ink' : 'bg-hairline-soft text-stone')
              }
            >
              {trashItemCount}
            </span>
          )}
        </button>
      </div>
    </div>
  );
}

function TrashList({
  data,
  isLoading,
  error,
  pending,
  setPending,
  onRestore,
  onPurge,
  isViewer,
  restoring,
  purging,
}: {
  data: FileTrashItemDto[] | undefined;
  isLoading: boolean;
  error: Error | null;
  pending: { id: string; type: 'restore' | 'purge' } | null;
  setPending: (v: { id: string; type: 'restore' | 'purge' } | null) => void;
  onRestore: (id: string) => void;
  onPurge: (id: string) => void;
  isViewer: boolean;
  restoring: boolean;
  purging: boolean;
}) {
  const { t } = useTranslation();
  if (isLoading) return <p className="px-2 py-1 text-[12px] text-stone">{t('files.trash_loading')}</p>;
  if (error) return <p className="px-2 py-1 text-[12px] text-danger">{error.message}</p>;
  if (!data || data.length === 0) {
    return (
      <div className="px-3 py-6 text-center">
        <p className="text-[12px] text-stone">{t('files.trash_empty')}</p>
      </div>
    );
  }
  return (
    <ul className="space-y-0.5">
      {data.map((f) => {
        const isPendingThis = pending?.id === f.id;
        const isPurge = pending?.type === 'purge';
        return (
          <li
            key={f.id}
            className="py-1.5 px-2 rounded-sm hover:bg-surface group"
            title={f.relativePath}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <FileIcon className="text-stone shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="truncate text-[12px] text-ink leading-tight">{f.name}</div>
                <div className="text-[10px] text-muted truncate leading-tight">
                  {f.relativePath} · {formatRelative(f.deletedAt ?? f.updatedAt, t)}
                </div>
              </div>
            </div>
            {isPendingThis ? (
              <div className="mt-1 flex justify-end">
                <InlineConfirm
                  label={isPurge ? t('files.inline_label_purge_q') : t('files.inline_label_restore_q')}
                  confirmText={isPurge ? t('files.inline_btn_delete') : t('files.inline_btn_restore')}
                  danger={isPurge}
                  disabled={isPurge ? purging : restoring}
                  onConfirm={() => {
                    if (isPurge) onPurge(f.id);
                    else onRestore(f.id);
                    setPending(null);
                  }}
                  onCancel={() => setPending(null)}
                />
              </div>
            ) : (
              !isViewer && (
                <div className="mt-1 flex items-center justify-end gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    type="button"
                    onClick={() => setPending({ id: f.id, type: 'restore' })}
                    className="px-1.5 h-5 rounded text-[11px] text-stone hover:bg-surface-soft hover:text-ink"
                  >
                    {t('files.trash_action_restore')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPending({ id: f.id, type: 'purge' })}
                    className="px-1.5 h-5 rounded text-[11px] text-stone hover:bg-danger/10 hover:text-danger"
                  >
                    {t('files.trash_action_purge')}
                  </button>
                </div>
              )
            )}
          </li>
        );
      })}
    </ul>
  );
}

function formatRelative(iso: string, t: TFunction): string {
  const now = Date.now();
  const ts = new Date(iso).getTime();
  const diff = Math.max(0, now - ts);
  const m = Math.floor(diff / 60_000);
  if (m < 1) return t('files.time_just_now');
  if (m < 60) return t('files.time_min_ago', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('files.time_hour_ago', { n: h });
  const d = Math.floor(h / 24);
  return t('files.time_day_ago', { n: d });
}

function FolderIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="text-stone">
      <path d="M2 4.5A1.5 1.5 0 013.5 3h2.6c.4 0 .78.16 1.06.44L8.5 4.5h4A1.5 1.5 0 0114 6v5.5A1.5 1.5 0 0112.5 13h-9A1.5 1.5 0 012 11.5v-7z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

interface BranchProps {
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  onToggle: (key: string) => void;
  pendingDelete: string | null;
  setPendingDelete: (rel: string | null) => void;
  onDelete: (rel: string) => void;
  isViewer: boolean;
  /** v0.2 M14 PR-A · 用于 _shared/ 写入鉴权(admin-only) */
  isAdmin: boolean;
  onOpenFile: (rel: string, name: string) => void;
  uploading: boolean;
  deleting: boolean;
  onUploadInto: (relPath: string) => void;
  onMkdirIn: (parentRel: string) => void;
  onDownloadFile: (relPath: string) => void;
  onExportZip: (relPath: string) => void;
  renamingPath: string | null;
  setRenamingPath: (rel: string | null) => void;
  submitRename: (fromPath: string, newName: string) => void;
  renaming: boolean;
}

/**
 * v0.2 M14 PR-A · 检测相对路径是否在 _shared/ 或 _collab/ 软链接下。
 * 与后端 FilesService.detectSharedKindFromRel 对齐(前端额外做 UX 角标 + 按钮禁用)。
 */
function detectSharedKindFromRel(rel: string): 'readonly' | 'collab' | null {
  const norm = rel.replace(/^\/+/, '');
  if (norm === '_shared' || norm.startsWith('_shared/')) return 'readonly';
  if (norm === '_collab' || norm.startsWith('_collab/')) return 'collab';
  return null;
}

function TreeBranch(props: BranchProps) {
  const { t } = useTranslation();
  const {
    node,
    depth,
    expanded,
    onToggle,
    pendingDelete,
    setPendingDelete,
    onDelete,
    isViewer,
    isAdmin,
    onOpenFile,
    deleting,
    onUploadInto,
    onMkdirIn,
    renamingPath,
    setRenamingPath,
    submitRename,
  } = props;
  const isOpen = expanded.has(node.relativePath);
  const isDir = node.kind === 'directory';
  const indent = { paddingLeft: `${depth * 12 + 4}px` };
  const isPendingThis = pendingDelete === node.relativePath;
  const isRenamingThis = renamingPath === node.relativePath;
  const isRoot = node.relativePath === '';

  // v0.2 M14 PR-A · 共享文件夹角标 + 中文别名(仅 workspace 根下的 _shared / _collab)
  const sharedKind = detectSharedKindFromRel(node.relativePath);
  const isSharedRoot = (node.name === '_shared' || node.name === '_collab') && depth === 1;
  // 写入鉴权:_shared/* 仅 admin · _collab/* viewer 已被 isViewer 阻断
  const canWriteHere = isViewer
    ? false
    : sharedKind === 'readonly'
      ? isAdmin
      : true;

  if (!isDir) {
    const canPreview = isPreviewable(node.name);
    return (
      <div
        style={indent}
        onClick={() => {
          if (isRenamingThis) return;
          if (canPreview) onOpenFile(node.relativePath, node.name);
        }}
        onDoubleClick={(e) => {
          if (!canWriteHere || isRoot || isSharedRoot) return;
          e.stopPropagation();
          setRenamingPath(node.relativePath);
        }}
        onContextMenu={(e) => {
          if (!canWriteHere) return;
          e.preventDefault();
          setPendingDelete(node.relativePath);
        }}
        className={
          'py-1 pr-1 rounded-sm flex items-center gap-1.5 group ' +
          (canPreview && !isRenamingThis
            ? 'cursor-pointer text-charcoal hover:bg-surface hover:text-ink'
            : 'cursor-default text-charcoal hover:bg-surface')
        }
        title={
          isPendingThis || isRenamingThis
            ? ''
            : canPreview
              ? t('files.node_file_hint_preview', { path: node.relativePath })
              : t('files.node_file_hint_no_preview', { path: node.relativePath })
        }
      >
        <FileIcon className="text-stone shrink-0" />
        {isPendingThis ? (
          <InlineConfirm
            label={t('files.inline_label_move_trash')}
            confirmText={t('files.inline_btn_delete')}
            danger
            disabled={deleting}
            onConfirm={() => onDelete(node.relativePath)}
            onCancel={() => setPendingDelete(null)}
          />
        ) : isRenamingThis ? (
          <RenameInput
            initial={node.name}
            onSubmit={(v) => submitRename(node.relativePath, v)}
            onCancel={() => setRenamingPath(null)}
          />
        ) : (
          <>
            <span className="truncate flex-1 min-w-0">{node.name}</span>
            <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onDownloadFile(node.relativePath);
                }}
                className="w-5 h-5 rounded inline-flex items-center justify-center text-stone hover:bg-surface-soft hover:text-ink"
                title={t('files.node_file_download_title')}
                aria-label={t('files.node_file_download_aria')}
              >
                <svg width="11" height="11" viewBox="0 0 14 14" aria-hidden="true">
                  <path d="M7 2.5v6.5M7 9l-2.5-2.5M7 9l2.5-2.5M3 11.5h8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              {canWriteHere && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setPendingDelete(node.relativePath);
                  }}
                  className="w-5 h-5 rounded inline-flex items-center justify-center text-stone hover:bg-danger/10 hover:text-danger"
                  title={t('files.node_file_delete_title')}
                  aria-label={t('files.node_file_delete_aria')}
                >
                  <svg width="11" height="11" viewBox="0 0 14 14" aria-hidden="true">
                    <path d="M2.5 4h9M5 4V2.5h4V4M5.5 7v3M8.5 7v3M3.5 4l.5 8h6l.5-8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  // v0.2 M14 PR-A · 共享文件夹中文别名(仅 workspace 根下的一级别名)
  const displayName = isRoot
    ? t('files.node_dir_root_label')
    : isSharedRoot && sharedKind === 'readonly'
      ? `🔒 ${t('files.shared_alias')}`
      : isSharedRoot && sharedKind === 'collab'
        ? `🤝 ${t('files.collab_alias')}`
        : node.name;
  return (
    <div>
      <div
        style={indent}
        className="w-full py-1 rounded-sm flex items-center gap-1.5 group hover:bg-surface"
      >
        <button
          type="button"
          onClick={() => onToggle(node.relativePath)}
          onDoubleClick={(e) => {
            if (!canWriteHere || isRoot || isSharedRoot) return;
            e.stopPropagation();
            setRenamingPath(node.relativePath);
          }}
          className="flex items-center gap-1.5 flex-1 min-w-0 text-left text-ink"
          title={
            isRoot
              ? t('files.node_dir_root_label')
              : isRenamingThis
                ? ''
                : t('files.node_dir_open_rename', { path: node.relativePath })
          }
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            aria-hidden="true"
            className={'text-stone shrink-0 transition-transform ' + (isOpen ? 'rotate-90' : '')}
          >
            <path d="M3.5 2.5L6.5 5l-3 2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <FolderIconSmall className="text-stone shrink-0" />
          {isRenamingThis ? (
            <RenameInput
              initial={node.name}
              onSubmit={(v) => submitRename(node.relativePath, v)}
              onCancel={() => setRenamingPath(null)}
            />
          ) : (
            <span className="truncate font-medium">{displayName}</span>
          )}
        </button>
        {!isViewer && !isRenamingThis && (
          <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 shrink-0 pr-1">
            <button
              type="button"
              disabled={!canWriteHere}
              onClick={(e) => {
                e.stopPropagation();
                if (!canWriteHere) return;
                onUploadInto(node.relativePath);
              }}
              className={
                'w-5 h-5 rounded inline-flex items-center justify-center ' +
                (canWriteHere
                  ? 'text-stone hover:bg-surface-soft hover:text-ink'
                  : 'text-stone/40 cursor-not-allowed')
              }
              title={
                canWriteHere
                  ? t('files.node_dir_upload_into_title', { path: node.relativePath || t('files.root_workspace_path_label') })
                  : sharedKind === 'readonly'
                    ? t('files.shared_readonly_tooltip')
                    : ''
              }
              aria-label={t('files.node_dir_upload_into_aria')}
            >
              <svg width="11" height="11" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M7 2.5v6M7 2.5L4.5 5M7 2.5L9.5 5M3 10v1.5h8V10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button
              type="button"
              disabled={!canWriteHere}
              onClick={(e) => {
                e.stopPropagation();
                if (!canWriteHere) return;
                onMkdirIn(node.relativePath);
              }}
              className={
                'w-5 h-5 rounded inline-flex items-center justify-center ' +
                (canWriteHere
                  ? 'text-stone hover:bg-surface-soft hover:text-ink'
                  : 'text-stone/40 cursor-not-allowed')
              }
              title={
                canWriteHere
                  ? t('files.node_dir_mkdir_in_title', { path: node.relativePath || t('files.root_workspace_path_label') })
                  : sharedKind === 'readonly'
                    ? t('files.shared_readonly_tooltip')
                    : ''
              }
              aria-label={t('files.node_dir_mkdir_in_aria')}
            >
              <svg width="11" height="11" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M2 4.5A1 1 0 013 3.5h2.5l1 1H11A1 1 0 0112 5.5v5a1 1 0 01-1 1H3a1 1 0 01-1-1v-6z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
                <path d="M7 7.5h-1.5M7 7.5h1.5M7 7.5v-1.5M7 7.5v1.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                props.onExportZip(node.relativePath);
              }}
              className="w-5 h-5 rounded inline-flex items-center justify-center text-stone hover:bg-surface-soft hover:text-ink"
              title={t('files.node_dir_export_zip_title', { path: node.relativePath || t('files.root_workspace_path_label') })}
              aria-label={t('files.node_dir_export_zip_aria')}
            >
              <svg width="11" height="11" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M3.5 2h5l2 2v7.5a1 1 0 01-1 1h-6a1 1 0 01-1-1V3a1 1 0 011-1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                <path d="M7 5v1m0 1v1m0 1v1m0 1v0.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              </svg>
            </button>
            {!isRoot && !isSharedRoot && canWriteHere && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPendingDelete(node.relativePath);
                }}
                className="w-5 h-5 rounded inline-flex items-center justify-center text-stone hover:bg-danger/10 hover:text-danger"
                title={t('files.node_dir_delete_title')}
                aria-label={t('files.node_dir_delete_aria')}
              >
                <svg width="11" height="11" viewBox="0 0 14 14" aria-hidden="true">
                  <path d="M2.5 4h9M5 4V2.5h4V4M5.5 7v3M8.5 7v3M3.5 4l.5 8h6l.5-8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </div>
        )}
      </div>
      {isPendingThis && (
        <div style={indent} className="py-1 flex justify-end pr-2">
          <InlineConfirm
            label={t('files.inline_label_move_trash')}
            confirmText={t('files.inline_btn_delete')}
            danger
            disabled={deleting}
            onConfirm={() => onDelete(node.relativePath)}
            onCancel={() => setPendingDelete(null)}
          />
        </div>
      )}
      {isOpen && node.children && (
        <div>
          {node.children.map((child) => (
            <TreeBranch
              {...props}
              key={child.relativePath || child.name}
              node={child}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function RenameInput({
  initial,
  onSubmit,
  onCancel,
}: {
  initial: string;
  onSubmit: (v: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    const dot = initial.lastIndexOf('.');
    if (dot > 0) el.setSelectionRange(0, dot);
    else el.select();
  }, [initial]);

  return (
    <input
      ref={inputRef}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onSubmit(value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
      onBlur={() => onSubmit(value)}
      className="flex-1 min-w-0 px-1 py-0 h-5 text-[13px] bg-canvas border border-ink rounded-sm outline-none text-ink"
    />
  );
}

function FileIcon({ className }: { className?: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className={className}>
      <path d="M3 1.5h4l2.5 2.5V10a.5.5 0 01-.5.5h-6a.5.5 0 01-.5-.5V2a.5.5 0 01.5-.5z" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
    </svg>
  );
}

function FolderIconSmall({ className }: { className?: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className={className}>
      <path d="M1.5 3.5A1 1 0 012.5 2.5h2l1 1h4.5a1 1 0 011 1V9a1 1 0 01-1 1h-8a1 1 0 01-1-1v-5z" fill="currentColor" opacity="0.15" />
      <path d="M1.5 3.5A1 1 0 012.5 2.5h2l1 1h4.5a1 1 0 011 1V9a1 1 0 01-1 1h-8a1 1 0 01-1-1v-5z" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" />
    </svg>
  );
}

function InlineConfirm({
  label,
  confirmText,
  onConfirm,
  onCancel,
  danger,
  disabled,
}: {
  label: string;
  confirmText?: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const confirmLabel = confirmText ?? t('common.confirm');
  return (
    <div className="inline-flex items-center gap-1 text-[11px] whitespace-nowrap rounded-md border border-hairline bg-surface px-1 py-0.5">
      <span className={'leading-none ' + (danger ? 'text-danger' : 'text-stone')}>{label}</span>
      <button
        type="button"
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          onConfirm();
        }}
        className={
          'inline-flex items-center gap-0.5 px-1.5 h-5 rounded font-medium leading-none ' +
          (danger
            ? 'bg-danger text-canvas hover:bg-danger/85'
            : 'bg-primary text-canvas hover:bg-charcoal')
        }
      >
        {confirmLabel}
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onCancel();
        }}
        className="px-1.5 h-5 rounded text-stone hover:bg-canvas hover:text-ink leading-none"
      >
        {t('common.cancel')}
      </button>
    </div>
  );
}
