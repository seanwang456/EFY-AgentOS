import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../lib/me';
import { useWorkspacesList } from './use-workspaces';
import { useCreateConversation } from './use-sessions-list';
import { DirectoryPickerModal } from './DirectoryPickerModal';
import { useRuntimeConfig } from '../settings/admin/use-runtime-fields';

const LS_LAST_WORKSPACE = 'efy:lastNewConvWorkspace';
const LS_RECENT_CUSTOM_CWD = 'efy:lastCustomCwd';

type Mode = 'workspace' | 'custom';

/**
 * EFY 总允许工具(per-conversation override 候选)。
 * bash 默认不勾选;勾选后强制 AuditLog;运行时拦截依赖 Pi 自身校验
 */
/**
 * 工具显示顺序(实际可勾选的工具 = 此列表 ∩ RuntimeConfig.allowedTools · 见 render 处)。
 * 不允许 user 勾选 admin 没给的工具 · 跟红线 21 保持一致。
 */
const TOOL_DISPLAY_ORDER = ['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash'] as const;
const DANGEROUS_TOOLS = new Set(['bash']);

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (conversationId: string) => void;
}

export function NewConversationModal({ open, onClose, onCreated }: Props) {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = me.data?.systemRole === 'admin';
  const workspaces = useWorkspacesList();
  const create = useCreateConversation();
  // v0.2 M12 PR4 修订 · 默认 toolOverride = 当前 RuntimeConfig.allowedTools(admin 设置)
  const runtimeCfg = useRuntimeConfig();
  const adminAllowedTools = useMemo(
    () => runtimeCfg.data?.allowedTools ?? [],
    [runtimeCfg.data?.allowedTools],
  );

  const owned = useMemo(
    () => workspaces.data?.filter((w) => w.role !== 'viewer') ?? [],
    [workspaces.data],
  );

  const [mode, setMode] = useState<Mode>('workspace');
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [cwdSubpath, setCwdSubpath] = useState<string>('');
  const [customCwd, setCustomCwd] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const [thinking, setThinking] = useState<'off' | 'low' | 'medium' | 'high'>('medium');
  const [toolOverride, setToolOverride] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  /** picker 弹层 · 'ws' = workspace 子目录 / 'custom' = 自定义路径 / null = 关 */
  const [pickerMode, setPickerMode] = useState<'workspace' | 'custom' | null>(null);

  const webSearch = toolOverride.has('bash');
  const toggleWebSearch = () => {
    const next = new Set(toolOverride);
    if (webSearch) {
      next.delete('bash');
    } else {
      for (const tool of ['read', 'grep', 'find', 'ls', 'bash']) next.add(tool);
    }
    setToolOverride(next);
  };

  const toggleTool = (tool: string) => {
    if (tool === 'bash') {
      toggleWebSearch();
      return;
    }
    const next = new Set(toolOverride);
    if (next.has(tool)) next.delete(tool);
    else next.add(tool);
    setToolOverride(next);
  };

  useEffect(() => {
    if (!open || owned.length === 0) return;
    setError(null);
    const lastId = localStorage.getItem(LS_LAST_WORKSPACE);
    const fallback = owned[0]?.id ?? null;
    const initial = lastId && owned.some((w) => w.id === lastId) ? lastId : fallback;
    setWorkspaceId(initial);
    setMode('workspace');
    setCwdSubpath('');
    setTitle('');
    // v0.2 M12 PR4 修订 · 默认勾上 admin 配的所有工具(沙箱已落 · workspace 内自由)
    setToolOverride(new Set(adminAllowedTools));
    setCustomCwd(localStorage.getItem(LS_RECENT_CUSTOM_CWD) ?? '');
  }, [open, owned, adminAllowedTools]);

  if (!open) return null;

  const handleSubmit = async () => {
    setError(null);
    // 用户没改时(toolOverride 与 admin 设置完全相同)→ 不传 allowedTools · 后端沿用 RuntimeConfig
    // 用户改了 → 传 override 数组(可能更宽或更严)
    const adminToolSet = new Set(adminAllowedTools);
    const userChanged =
      toolOverride.size !== adminToolSet.size ||
      Array.from(toolOverride).some((t) => !adminToolSet.has(t));
    const allowedTools = userChanged ? Array.from(toolOverride) : undefined;
    try {
      const payload =
        mode === 'custom'
          ? {
              customCwd: customCwd.trim(),
              title: title.trim() || undefined,
              thinkingLevel: thinking,
              allowedTools,
            }
          : {
              workspaceId: workspaceId ?? undefined,
              cwdSubpath: cwdSubpath || undefined,
              title: title.trim() || undefined,
              thinkingLevel: thinking,
              allowedTools,
            };
      if (mode === 'custom' && !payload.customCwd) {
        setError(t('sessions.new_conv_path_required'));
        return;
      }
      const created = await create.mutateAsync(payload);
      if (mode === 'workspace' && workspaceId) {
        localStorage.setItem(LS_LAST_WORKSPACE, workspaceId);
      } else if (mode === 'custom') {
        localStorage.setItem(LS_RECENT_CUSTOM_CWD, customCwd.trim());
      }
      onCreated(created.id);
      onClose();
    } catch (e) {
      const msg = (e as Error & { body?: { message?: string } }).body?.message ?? (e as Error).message;
      setError(msg || t('sessions.new_conv_create_fail'));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-[480px] max-w-[92vw] bg-canvas border border-hairline rounded-xl shadow-soft p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[16px] font-semibold text-ink">{t('sessions.new_conv_title')}</h2>
          <button
            onClick={onClose}
            className="text-stone hover:text-ink w-6 h-6 flex items-center justify-center"
            aria-label={t('sessions.new_conv_aria_close')}
          >
            ✕
          </button>
        </div>

        {workspaces.isLoading ? (
          <p className="text-[13px] text-stone py-4">{t('sessions.new_conv_loading_ws')}</p>
        ) : owned.length === 0 && !isAdmin ? (
          <p className="text-[13px] text-danger py-4">{t('sessions.new_conv_no_ws')}</p>
        ) : (
          <>
            <div className="mb-4">
              <label className="block text-[12px] font-medium text-stone uppercase tracking-wider mb-2">
                {t('sessions.new_conv_workspace_label')}
              </label>
              <div className="space-y-1.5">
                {owned.map((w) => (
                  <label
                    key={w.id}
                    className={
                      'flex items-center gap-2 px-3 py-2 rounded-md text-[14px] cursor-pointer border transition-colors ' +
                      (mode === 'workspace' && workspaceId === w.id
                        ? 'border-brand bg-brand-50 text-ink'
                        : 'border-hairline hover:bg-surface-soft text-charcoal')
                    }
                  >
                    <input
                      type="radio"
                      name="ws"
                      checked={mode === 'workspace' && workspaceId === w.id}
                      onChange={() => {
                        setMode('workspace');
                        setWorkspaceId(w.id);
                        setCwdSubpath('');
                      }}
                      className="accent-brand"
                    />
                    <span className="font-medium">{w.name}</span>
                    <span className="text-[11px] text-stone">
                      {t('sessions.new_conv_ws_meta', { scope: w.scope, role: w.role })}
                    </span>
                  </label>
                ))}
                {isAdmin && (
                  <label
                    className={
                      'flex items-center gap-2 px-3 py-2 rounded-md text-[14px] cursor-pointer border transition-colors ' +
                      (mode === 'custom'
                        ? 'border-brand bg-brand-50 text-ink'
                        : 'border-hairline hover:bg-surface-soft text-charcoal')
                    }
                  >
                    <input
                      type="radio"
                      name="ws"
                      checked={mode === 'custom'}
                      onChange={() => setMode('custom')}
                      className="accent-brand"
                    />
                    <span className="font-medium">{t('sessions.new_conv_custom_path')}</span>
                    <span className="text-[11px] text-stone">{t('sessions.new_conv_admin_only')}</span>
                  </label>
                )}
              </div>
            </div>

            {mode === 'workspace' && workspaceId && (
              <div className="mb-4">
                <label className="block text-[12px] font-medium text-stone uppercase tracking-wider mb-2">
                  {t('sessions.new_conv_subdir_label')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={cwdSubpath ? `/${cwdSubpath}` : ''}
                    placeholder={t('sessions.new_conv_subdir_placeholder')}
                    onClick={() => setPickerMode('workspace')}
                    className="flex-1 px-3 h-9 rounded-md border border-hairline bg-canvas text-[14px] text-ink font-mono cursor-pointer focus:outline-none focus:border-brand"
                  />
                  <button
                    type="button"
                    onClick={() => setPickerMode('workspace')}
                    className="px-3 h-9 rounded-md border border-hairline text-[13px] text-charcoal hover:bg-surface-soft"
                  >
                    {t('sessions.new_conv_browse_btn')}
                  </button>
                </div>
              </div>
            )}

            {mode === 'custom' && (
              <div className="mb-4">
                <label className="block text-[12px] font-medium text-stone uppercase tracking-wider mb-2">
                  {t('sessions.new_conv_custom_cwd_label')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={customCwd}
                    onChange={(e) => setCustomCwd(e.target.value)}
                    placeholder="/Users/.../some-project"
                    className="flex-1 px-3 h-9 rounded-md border border-hairline bg-canvas text-[14px] text-ink font-mono focus:outline-none focus:border-brand"
                  />
                  <button
                    type="button"
                    onClick={() => setPickerMode('custom')}
                    className="px-3 h-9 rounded-md border border-hairline text-[13px] text-charcoal hover:bg-surface-soft"
                  >
                    {t('sessions.new_conv_browse_btn')}
                  </button>
                </div>
                <div className="text-[11px] text-muted mt-1.5">
                  {t('sessions.new_conv_custom_cwd_hint')}
                </div>
              </div>
            )}

            {pickerMode === 'workspace' && workspaceId && (
              <DirectoryPickerModal
                open
                mode="workspace"
                workspaceId={workspaceId}
                initialPath={cwdSubpath}
                onSelect={(p) => setCwdSubpath(p)}
                onClose={() => setPickerMode(null)}
              />
            )}
            {pickerMode === 'custom' && (
              <DirectoryPickerModal
                open
                mode="custom"
                initialPath={customCwd || '~'}
                onSelect={(p) => setCustomCwd(p)}
                onClose={() => setPickerMode(null)}
              />
            )}

            <div className="grid grid-cols-2 gap-3 mb-4">
              <div>
                <label className="block text-[12px] font-medium text-stone uppercase tracking-wider mb-2">
                  {t('sessions.new_conv_title_label')}
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t('sessions.new_conv_title_placeholder')}
                  className="w-full px-3 h-9 rounded-md border border-hairline bg-canvas text-[14px] text-ink focus:outline-none focus:border-brand"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-stone uppercase tracking-wider mb-2">
                  {t('sessions.new_conv_thinking_label')}
                </label>
                <select
                  value={thinking}
                  onChange={(e) => setThinking(e.target.value as typeof thinking)}
                  className="w-full px-3 h-9 rounded-md border border-hairline bg-canvas text-[14px] text-ink focus:outline-none focus:border-brand"
                >
                  <option value="off">{t('sessions.new_conv_thinking_off')}</option>
                  <option value="low">{t('sessions.new_conv_thinking_low')}</option>
                  <option value="medium">{t('sessions.new_conv_thinking_medium')}</option>
                  <option value="high">{t('sessions.new_conv_thinking_high')}</option>
                </select>
              </div>
            </div>

            <div className="mb-4 p-3 rounded-lg border border-hairline bg-surface-soft">
              <div className="flex items-center justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-semibold text-ink flex items-center gap-1.5">
                    {t('sessions.new_conv_web_search')}
                    {webSearch && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-danger/10 text-danger font-medium">
                        {t('sessions.new_conv_bash_tag')}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-stone mt-0.5">
                    {t('sessions.new_conv_web_search_hint_base')}
                    {webSearch ? t('sessions.new_conv_web_search_hint_bash') : ''}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={webSearch}
                  onClick={toggleWebSearch}
                  className={
                    'relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors ' +
                    (webSearch ? 'bg-primary' : 'bg-stone/30')
                  }
                  title={
                    webSearch
                      ? t('sessions.new_conv_web_search_toggle_on')
                      : t('sessions.new_conv_web_search_toggle_off')
                  }
                >
                  <span
                    className={
                      'inline-block h-5 w-5 mt-0.5 rounded-full bg-canvas shadow transition-transform ' +
                      (webSearch ? 'translate-x-[22px]' : 'translate-x-0.5')
                    }
                  />
                </button>
              </div>
              {webSearch && (
                <div className="mt-2 px-2.5 py-1.5 rounded bg-danger/5 border border-danger/20 text-[11px] text-danger">
                  {t('sessions.new_conv_web_search_warn')}
                </div>
              )}
            </div>

            <div className="mb-4">
              <label className="block text-[12px] font-medium text-stone uppercase tracking-wider mb-2">
                {t('sessions.new_conv_tools_label')}
              </label>
              <div className="flex flex-wrap gap-2">
                {TOOL_DISPLAY_ORDER.filter((tool) => adminAllowedTools.includes(tool)).map((tool) => {
                  const dangerous = DANGEROUS_TOOLS.has(tool);
                  const checked = toolOverride.has(tool);
                  return (
                    <label
                      key={tool}
                      title={dangerous ? t('sessions.new_conv_tools_dangerous_tip') : undefined}
                      className={
                        'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[12px] cursor-pointer ' +
                        (dangerous
                          ? checked
                            ? 'border-danger bg-danger/10 text-danger'
                            : 'border-danger/40 text-danger hover:bg-danger/5'
                          : 'border-hairline text-charcoal hover:bg-surface-soft')
                      }
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTool(tool)}
                        className={dangerous ? 'accent-danger' : 'accent-brand'}
                      />
                      {tool}
                      {dangerous && <span className="text-[10px]">⚠</span>}
                    </label>
                  );
                })}
              </div>
              <p className="text-[11px] text-muted mt-1.5">
                {t('sessions.new_conv_tools_hint')}
                {toolOverride.has('bash') && (
                  <span className="block mt-1 text-danger">
                    {t('sessions.new_conv_tools_bash_warn')}
                  </span>
                )}
              </p>
            </div>

            {error && <p className="text-[12px] text-danger mb-3">{error}</p>}

            <div className="flex justify-end gap-2 mt-2">
              <button
                onClick={onClose}
                className="px-4 h-9 rounded-md border border-hairline text-[14px] text-charcoal hover:bg-surface-soft"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={handleSubmit}
                disabled={create.isPending}
                className="px-4 h-9 rounded-md bg-primary text-canvas text-[14px] font-medium hover:bg-charcoal disabled:bg-hairline disabled:text-muted"
              >
                {create.isPending ? t('sessions.new_conv_creating') : t('sessions.new_conv_create')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

interface ButtonProps {
  label?: string;
  className?: string;
  onCreated?: (id: string) => void;
}

export function NewConversationButton({ label, className, onCreated }: ButtonProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const displayLabel = label ?? t('sessions.new_conv_btn_default');
  return (
    <>
      <button onClick={() => setOpen(true)} className={className}>
        {displayLabel}
      </button>
      <NewConversationModal
        open={open}
        onClose={() => setOpen(false)}
        onCreated={(id) => onCreated?.(id)}
      />
    </>
  );
}
