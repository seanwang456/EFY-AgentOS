import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useWorkspaceTree, type WorkspaceTreeNode } from './use-workspaces';

interface FsEntryDto {
  name: string;
  kind: 'directory' | 'file' | 'symlink' | 'other';
  size?: number;
}

interface BrowseResultDto {
  path: string;
  parent: string | null;
  homedir: string;
  entries: FsEntryDto[];
}

interface Props {
  open: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
  mode: 'workspace' | 'custom';
  /** mode='workspace' 必填 */
  workspaceId?: string;
  /** workspace 模式:relativePath(空 = 根);custom 模式:绝对路径 */
  initialPath?: string;
}

interface ViewData {
  /** 当前 path · workspace 模式是 relativePath,custom 模式是绝对路径 */
  path: string;
  parent: string | null;
  entries: FsEntryDto[];
  breadcrumbs: ReadonlyArray<{ label: string; path: string }>;
}

function buildWsBreadcrumbs(relPath: string): ReadonlyArray<{ label: string; path: string }> {
  const crumbs: { label: string; path: string }[] = [{ label: '/', path: '' }];
  if (!relPath) return crumbs;
  const parts = relPath.split('/').filter(Boolean);
  let acc = '';
  for (const p of parts) {
    acc = acc ? `${acc}/${p}` : p;
    crumbs.push({ label: p, path: acc });
  }
  return crumbs;
}

function buildAbsBreadcrumbs(abs: string): ReadonlyArray<{ label: string; path: string }> {
  if (abs === '/') return [{ label: '/', path: '/' }];
  const parts = abs.split('/').filter(Boolean);
  const crumbs: { label: string; path: string }[] = [{ label: '/', path: '/' }];
  let acc = '';
  for (const p of parts) {
    acc = `${acc}/${p}`;
    crumbs.push({ label: p, path: acc });
  }
  return crumbs;
}

function findWsNode(root: WorkspaceTreeNode, relPath: string): WorkspaceTreeNode | null {
  if (!relPath) return root;
  const parts = relPath.split('/').filter(Boolean);
  let cur: WorkspaceTreeNode | undefined = root;
  for (const p of parts) {
    cur = cur?.children?.find((c) => c.name === p);
    if (!cur) return null;
  }
  return cur;
}

function parentRel(relPath: string): string {
  if (!relPath) return '';
  const idx = relPath.lastIndexOf('/');
  return idx <= 0 ? '' : relPath.slice(0, idx);
}

export function DirectoryPickerModal({
  open,
  onClose,
  onSelect,
  mode,
  workspaceId,
  initialPath,
}: Props) {
  const { t } = useTranslation();
  const [currentPath, setCurrentPath] = useState(initialPath ?? (mode === 'custom' ? '~' : ''));
  const [showHidden, setShowHidden] = useState(false);
  const [manualInput, setManualInput] = useState('');

  // 重置 state 当 open / mode 切换
  useEffect(() => {
    if (open) {
      setCurrentPath(initialPath ?? (mode === 'custom' ? '~' : ''));
      setShowHidden(false);
      setManualInput('');
    }
  }, [open, mode, initialPath]);

  // workspace 模式:整棵树(后端 depth.max=5,够大多数 workspace 子目录场景)
  const wsTree = useWorkspaceTree(
    open && mode === 'workspace' ? (workspaceId ?? null) : null,
    5,
  );

  // custom 模式:按当前 path 拉一层
  const fsBrowse = useQuery({
    queryKey: ['admin', 'fs', 'browse', currentPath, showHidden],
    queryFn: () =>
      api<BrowseResultDto>(
        `/api/admin/fs/browse?path=${encodeURIComponent(currentPath || '~')}${
          showHidden ? '&showHidden=1' : ''
        }`,
      ),
    enabled: open && mode === 'custom',
    retry: false,
  });

  const view: ViewData | null = useMemo(() => {
    if (mode === 'workspace') {
      if (!wsTree.data) return null;
      const node = findWsNode(wsTree.data, currentPath);
      if (!node || node.kind !== 'directory') return null;
      const entries = (node.children ?? []).map((c) => ({
        name: c.name,
        kind: c.kind as FsEntryDto['kind'],
        size: c.size,
      }));
      entries.sort((a, b) => {
        if (a.kind === 'directory' && b.kind !== 'directory') return -1;
        if (a.kind !== 'directory' && b.kind === 'directory') return 1;
        return a.name.localeCompare(b.name);
      });
      return {
        path: currentPath,
        parent: currentPath ? parentRel(currentPath) : null,
        entries,
        breadcrumbs: buildWsBreadcrumbs(currentPath),
      };
    } else {
      if (!fsBrowse.data) return null;
      return {
        path: fsBrowse.data.path,
        parent: fsBrowse.data.parent,
        entries: fsBrowse.data.entries,
        breadcrumbs: buildAbsBreadcrumbs(fsBrowse.data.path),
      };
    }
  }, [mode, currentPath, wsTree.data, fsBrowse.data]);

  const loading = mode === 'workspace' ? wsTree.isLoading : fsBrowse.isLoading;
  const error =
    mode === 'workspace' ? (wsTree.error as Error | null) : (fsBrowse.error as Error | null);

  const enterDir = (name: string) => {
    if (mode === 'workspace') {
      setCurrentPath(currentPath ? `${currentPath}/${name}` : name);
    } else {
      const base = view?.path ?? currentPath;
      setCurrentPath(base === '/' ? `/${name}` : `${base}/${name}`);
    }
  };

  const goParent = () => {
    if (mode === 'workspace') {
      setCurrentPath(parentRel(currentPath));
    } else if (view?.parent) {
      setCurrentPath(view.parent);
    }
  };

  const goHome = () => {
    setCurrentPath('~');
  };

  const handleConfirm = () => {
    onSelect(view?.path ?? currentPath);
    onClose();
  };

  const handleManualGo = () => {
    const v = manualInput.trim();
    if (!v) return;
    setCurrentPath(v);
    setManualInput('');
  };

  if (!open) return null;

  const isWsRoot = mode === 'workspace' && !currentPath;
  const selectBtnLabel = isWsRoot ? t('picker.select_btn_root') : t('picker.select_btn');
  const titleKey = mode === 'workspace' ? 'picker.title_workspace' : 'picker.title_custom';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/40"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-[560px] max-w-[92vw] bg-canvas border border-hairline rounded-xl shadow-soft flex flex-col"
           style={{ height: 520 }}>
        {/* 标题 */}
        <div className="px-5 h-12 border-b border-hairline shrink-0 flex items-center justify-between">
          <h2 className="text-[14px] font-semibold text-ink">{t(titleKey)}</h2>
          <button
            type="button"
            onClick={onClose}
            className="w-6 h-6 inline-flex items-center justify-center text-stone hover:text-ink"
            aria-label={t('picker.close_aria')}
          >
            ✕
          </button>
        </div>

        {/* 面包屑 + 工具栏 */}
        <div className="px-4 py-2 border-b border-hairline-soft shrink-0 flex items-center gap-1.5 flex-wrap text-[12px]">
          {view ? (
            view.breadcrumbs.map((c, i, arr) => (
              <span key={`${c.path}-${i}`} className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCurrentPath(c.path)}
                  className={
                    'px-1.5 py-0.5 rounded hover:bg-surface ' +
                    (i === arr.length - 1 ? 'text-ink font-medium' : 'text-stone hover:text-ink')
                  }
                  title={c.path || '/'}
                >
                  {i === 0 && mode === 'workspace' ? t('picker.ws_root_label') : c.label}
                </button>
                {i < arr.length - 1 && <span className="text-muted">/</span>}
              </span>
            ))
          ) : (
            <span className="text-muted">…</span>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            {mode === 'custom' && (
              <button
                type="button"
                onClick={goHome}
                className="px-2 h-6 rounded text-[11px] text-stone hover:bg-surface hover:text-ink"
              >
                {t('picker.home')}
              </button>
            )}
            {view?.parent != null && (
              <button
                type="button"
                onClick={goParent}
                className="px-2 h-6 rounded text-[11px] text-stone hover:bg-surface hover:text-ink"
              >
                {t('picker.up')}
              </button>
            )}
            {(!view || view.entries.length === 0) && mode === 'workspace' && currentPath === '' && (
              <span className="text-[11px] text-muted">{t('picker.workspace_only_hint')}</span>
            )}
          </div>
        </div>

        {/* 列表 */}
        <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2">
          {loading && <p className="px-3 py-2 text-[12px] text-stone">{t('picker.loading')}</p>}
          {error && (
            <p className="px-3 py-2 text-[12px] text-danger">
              {t('picker.load_failed', { msg: error.message })}
            </p>
          )}
          {view && view.entries.length === 0 && !loading && !error && (
            <p className="px-3 py-4 text-[12px] text-muted text-center">{t('picker.empty')}</p>
          )}
          {view && view.entries.length > 0 && (
            <ul className="text-[13px]">
              {view.entries.map((e) => {
                const isDir = e.kind === 'directory';
                return (
                  <li key={e.name}>
                    <button
                      type="button"
                      disabled={!isDir}
                      onClick={() => isDir && enterDir(e.name)}
                      title={!isDir ? t('picker.file_disabled_tip') : undefined}
                      className={
                        'w-full text-left px-3 py-1.5 rounded flex items-center gap-1.5 ' +
                        (isDir
                          ? 'text-charcoal hover:bg-surface hover:text-ink cursor-pointer'
                          : 'text-muted cursor-not-allowed')
                      }
                    >
                      {isDir ? (
                        <FolderIconSmall className="text-stone shrink-0" />
                      ) : (
                        <FileIcon className="text-stone shrink-0" />
                      )}
                      <span className="flex-1 truncate">{e.name}</span>
                      {!isDir && e.size != null && (
                        <span className="text-[11px] text-muted tabular-nums shrink-0">
                          {formatBytes(e.size)}
                        </span>
                      )}
                      {isDir && <span className="text-stone shrink-0">›</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* 手动输入(仅 custom)*/}
        {mode === 'custom' && (
          <div className="px-4 py-2 border-t border-hairline-soft shrink-0 flex items-center gap-2 text-[11px]">
            <span className="text-stone shrink-0">{t('picker.manual_input_label')}</span>
            <input
              type="text"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleManualGo();
                }
              }}
              placeholder={t('picker.manual_input_placeholder')}
              className="flex-1 h-7 px-2 rounded border border-hairline bg-canvas text-[12px] font-mono text-ink focus:outline-none focus:border-stone"
            />
            <button
              type="button"
              onClick={handleManualGo}
              disabled={!manualInput.trim()}
              className="px-2 h-7 rounded text-[12px] text-stone border border-hairline hover:bg-surface disabled:text-muted disabled:hover:bg-transparent"
            >
              {t('picker.manual_input_go')}
            </button>
            <label className="inline-flex items-center gap-1 text-stone cursor-pointer">
              <input
                type="checkbox"
                checked={showHidden}
                onChange={(e) => setShowHidden(e.target.checked)}
                className="accent-primary"
              />
              <span>{t('picker.show_hidden')}</span>
            </label>
          </div>
        )}

        {/* footer */}
        <div className="px-5 h-14 border-t border-hairline shrink-0 flex items-center justify-between gap-2">
          <div className="text-[12px] text-stone truncate flex-1">
            {t('picker.selected_label')}{' '}
            <code className="text-ink font-mono text-[11px]" title={view?.path || ''}>
              {view ? (mode === 'workspace' ? `/${view.path || ''}` : view.path) : '…'}
            </code>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 h-9 rounded text-[13px] text-charcoal hover:bg-surface"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!view}
            className="px-4 h-9 rounded bg-primary text-canvas text-[13px] font-medium hover:bg-charcoal disabled:bg-muted"
          >
            {selectBtnLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 2 : 1)} ${units[i]}`;
}

// 复制自 WorkspaceFileTree.tsx · 视觉风格与左侧栏文件树对齐
function FileIcon({ className }: { className?: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className={className}>
      <path
        d="M3 1.5h4l2.5 2.5V10a.5.5 0 01-.5.5h-6a.5.5 0 01-.5-.5V2a.5.5 0 01.5-.5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FolderIconSmall({ className }: { className?: string }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className={className}>
      <path
        d="M1.5 3.5A1 1 0 012.5 2.5h2l1 1h4.5a1 1 0 011 1V9a1 1 0 01-1 1h-8a1 1 0 01-1-1v-5z"
        fill="currentColor"
        opacity="0.15"
      />
      <path
        d="M1.5 3.5A1 1 0 012.5 2.5h2l1 1h4.5a1 1 0 011 1V9a1 1 0 01-1 1h-8a1 1 0 01-1-1v-5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  );
}
