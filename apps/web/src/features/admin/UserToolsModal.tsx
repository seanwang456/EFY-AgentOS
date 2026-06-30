/**
 * v0.2 M14 PR-B · admin 配置 target user 的 RuntimeConfig.allowedTools
 *
 * 用途:
 *  - member 装 skill 时需要的工具(write/edit)默认没给 · admin 在此勾选启用
 *  - 直接联动:本 modal 改 = NewConversationModal 用户可见的勾选项 = skill 安装时校验的白名单
 *
 * 危险工具(bash/write/edit)hover 有红色提示。
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../lib/api';
import { toast } from '../../components/Toaster';
import { usePatchUserTools, type UserListItem } from './use-admin';

const TOOL_OPTIONS = ['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash'] as const;
const DANGEROUS_TOOLS = new Set(['bash', 'write', 'edit']);

interface Props {
  user: UserListItem;
  onClose: () => void;
}

export function UserToolsModal({ user, onClose }: Props) {
  const { t } = useTranslation();
  const patch = usePatchUserTools();
  const [tools, setTools] = useState<Set<string>>(new Set(user.allowedTools));
  const [error, setError] = useState<string | null>(null);

  const toggle = (tool: string) => {
    const next = new Set(tools);
    if (next.has(tool)) next.delete(tool);
    else next.add(tool);
    setTools(next);
  };

  const onSave = async () => {
    setError(null);
    try {
      await patch.mutateAsync({ id: user.id, allowedTools: Array.from(tools) });
      toast.success(t('admin.user_tools_saved_toast', { name: user.name }));
      onClose();
    } catch (e) {
      let msg: string;
      if (e instanceof ApiError) {
        const body = e.body as { message?: string } | string | null;
        if (body && typeof body === 'object' && body.message) msg = body.message;
        else if (typeof body === 'string') msg = body;
        else msg = `请求失败(HTTP ${e.status})`;
      } else {
        msg = (e as Error).message;
      }
      setError(msg);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full max-w-[480px] bg-canvas rounded-lg border border-hairline shadow-xl flex flex-col">
        <div className="px-5 h-12 border-b border-hairline shrink-0 flex items-center">
          <h2 className="text-[14px] font-semibold text-ink">
            {t('admin.user_tools_title', { name: user.name })}
          </h2>
        </div>

        {error && (
          <div className="px-5 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
            {error}
          </div>
        )}

        <div className="px-5 py-4 space-y-4">
          <p className="text-[12px] text-muted">
            {t('admin.user_tools_hint')}
          </p>

          <div className="flex flex-wrap gap-2">
            {TOOL_OPTIONS.map((tool) => {
              const dangerous = DANGEROUS_TOOLS.has(tool);
              const checked = tools.has(tool);
              return (
                <label
                  key={tool}
                  title={dangerous ? t('admin.user_tools_dangerous_tip') : undefined}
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
                    onChange={() => toggle(tool)}
                    className={dangerous ? 'accent-danger' : 'accent-brand'}
                  />
                  {tool}
                  {dangerous && <span className="text-[10px]">⚠</span>}
                </label>
              );
            })}
          </div>

          <p className="text-[11px] text-muted">
            {t('admin.user_tools_current_label')}{' '}
            <code className="font-mono">{user.allowedTools.join(', ') || '(空)'}</code>
          </p>
        </div>

        <div className="px-5 h-12 border-t border-hairline shrink-0 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 rounded text-[12px] text-charcoal hover:bg-surface"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={patch.isPending}
            className="h-8 px-3 rounded bg-primary text-canvas text-[12px] font-medium hover:opacity-90 disabled:opacity-50"
          >
            {patch.isPending ? t('common.loading') : t('common.save')}
          </button>
        </div>
      </div>
    </div>
  );
}
