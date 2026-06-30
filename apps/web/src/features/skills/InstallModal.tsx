/**
 * v0.2 M14 PR-B · 从租户库安装 skill 的确认 modal。
 *
 * - 显示 catalog skill 元数据(发布者 · 描述 · allowed-tools)
 * - 含 bash/write/edit 时高亮警告(红线 39)
 * - 选择目标 workspace · viewer 角色被前端过滤(后端再 403 兜底)
 * - 确认 → POST /api/skills/catalog/:id/install
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../lib/api';
import { useMe } from '../../lib/me';
import { toast } from '../../components/Toaster';
import { useInstallSkill, type CatalogSkillDto } from './use-catalog';

const DANGEROUS_TOOLS = new Set(['bash', 'write', 'edit']);

interface Props {
  skill: CatalogSkillDto;
  onClose: () => void;
  onInstalled: () => void;
}

export function InstallModal({ skill, onClose, onInstalled }: Props) {
  const { t } = useTranslation();
  const me = useMe();
  const install = useInstallSkill();
  const writeableWorkspaces = (me.data?.workspaces ?? []).filter((w) => w.role !== 'viewer');
  const [targetWsId, setTargetWsId] = useState<string>(writeableWorkspaces[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);

  const tools = skill.allowedTools ?? [];
  const dangerous = tools.filter((x) => DANGEROUS_TOOLS.has(x));
  const benign = tools.filter((x) => !DANGEROUS_TOOLS.has(x));

  const onSubmit = async () => {
    setError(null);
    if (!targetWsId) {
      setError(t('skills.err_no_writeable_workspace'));
      return;
    }
    try {
      await install.mutateAsync({ catalogId: skill.id, targetWorkspaceId: targetWsId });
      toast.success(t('skills.install_success_toast', { name: skill.name }));
      onInstalled();
      onClose();
    } catch (e) {
      // 友好化错误:ApiError.body 可能是 { code, message, missingTools, currentAllowed }
      let msg: string;
      if (e instanceof ApiError) {
        const body = e.body as { code?: string; message?: string } | string | null;
        if (body && typeof body === 'object' && body.message) {
          msg = body.message;
        } else if (typeof body === 'string') {
          msg = body;
        } else {
          msg = `请求失败(HTTP ${e.status})`;
        }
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
            {t('skills.install_title', { name: skill.name })}
          </h2>
        </div>

        {error && (
          <div className="px-5 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
            {error}
          </div>
        )}

        <div className="px-5 py-4 space-y-4">
          <div>
            <p className="text-[12px] text-muted mb-1">{t('skills.field_description')}</p>
            <p className="text-[13px] text-charcoal">{skill.description}</p>
            {skill.publisherName && (
              <p className="text-[11px] text-muted mt-2">
                {t('skills.publisher_label', { name: skill.publisherName })}
              </p>
            )}
          </div>

          {dangerous.length > 0 && (
            <div className="rounded border border-warning/30 bg-warning/5 p-3">
              <p className="text-[12px] font-semibold text-warning mb-2">
                ⚠ {t('skills.bash_warning')}
              </p>
              <ul className="text-[12px] text-charcoal space-y-1">
                {dangerous.map((tool) => (
                  <li key={tool}>
                    <code className="font-mono">{tool}</code> ·{' '}
                    {t(`skills.tool_warning_${tool}` as const, { defaultValue: t('skills.tool_warning_generic') })}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {benign.length > 0 && (
            <div>
              <p className="text-[12px] text-muted mb-1">{t('skills.benign_tools_label')}</p>
              <div className="flex flex-wrap gap-1">
                {benign.map((tool) => (
                  <span key={tool} className="px-2 py-0.5 rounded bg-surface text-[11px] font-mono text-charcoal">
                    {tool}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div>
            <label className="block text-[12px] text-muted mb-1">{t('skills.target_workspace')}</label>
            {writeableWorkspaces.length === 0 ? (
              <p className="text-[12px] text-danger">{t('skills.err_no_writeable_workspace')}</p>
            ) : (
              <select
                value={targetWsId}
                onChange={(e) => setTargetWsId(e.target.value)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              >
                {writeableWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.role})
                  </option>
                ))}
              </select>
            )}
          </div>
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
            onClick={onSubmit}
            disabled={install.isPending || writeableWorkspaces.length === 0}
            className="h-8 px-3 rounded bg-primary text-canvas text-[12px] font-medium hover:opacity-90 disabled:opacity-50"
          >
            {install.isPending ? t('common.loading') : t('skills.confirm_install')}
          </button>
        </div>
      </div>
    </div>
  );
}
