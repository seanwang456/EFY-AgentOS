/**
 * v0.2 M14 PR-B · 发布 skill 到租户库的确认 modal。
 *
 * - 显示 allowed-tools 列表
 * - 含 bash/write/edit 任一时高亮警告(红线 39)
 * - 确认 → POST /api/skills/:id/publish · 失败弹错误
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../lib/api';
import { toast } from '../../components/Toaster';
import { usePublishSkill } from './use-catalog';
import type { SkillListItem } from './use-skills';

const DANGEROUS_TOOLS = new Set(['bash', 'write', 'edit']);

interface Props {
  skill: SkillListItem;
  onClose: () => void;
  onPublished: () => void;
}

export function PublishModal({ skill, onClose, onPublished }: Props) {
  const { t } = useTranslation();
  const publish = usePublishSkill();
  const [error, setError] = useState<string | null>(null);

  const tools = skill.allowedTools ?? [];
  const dangerous = tools.filter((x) => DANGEROUS_TOOLS.has(x));
  const benign = tools.filter((x) => !DANGEROUS_TOOLS.has(x));

  const onSubmit = async () => {
    setError(null);
    try {
      await publish.mutateAsync(skill.id);
      toast.success(t('skills.publish_success_toast', { name: skill.name }));
      onPublished();
      onClose();
    } catch (e) {
      let msg: string;
      if (e instanceof ApiError) {
        const body = e.body as { code?: string; message?: string } | string | null;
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
            {t('skills.publish_title', { name: skill.name })}
          </h2>
        </div>

        {error && (
          <div className="px-5 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
            {error}
          </div>
        )}

        <div className="px-5 py-4 space-y-4">
          <p className="text-[13px] text-charcoal">{t('skills.publish_description')}</p>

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

          {tools.length === 0 && (
            <p className="text-[12px] text-muted">{t('skills.no_tools_restricted')}</p>
          )}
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
            disabled={publish.isPending}
            className="h-8 px-3 rounded bg-primary text-canvas text-[12px] font-medium hover:opacity-90 disabled:opacity-50"
          >
            {publish.isPending ? t('common.loading') : t('skills.confirm_publish')}
          </button>
        </div>
      </div>
    </div>
  );
}
