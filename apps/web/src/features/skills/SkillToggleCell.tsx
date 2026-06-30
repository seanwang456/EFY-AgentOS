import { useTranslation } from 'react-i18next';
import { useToggleSkill, type SkillListItem } from './use-skills';

interface Props {
  skill: SkillListItem;
  workspaceId: string;
  /** 'user' · 普通成员设置自己个人覆盖;'workspace' · owner 设 workspace 默认 */
  toggleScope: 'user' | 'workspace';
  disabled?: boolean;
}

export function SkillToggleCell({ skill, workspaceId, toggleScope, disabled }: Props) {
  const { t } = useTranslation();
  const toggle = useToggleSkill();

  const captionKey: Record<SkillListItem['effectiveSource'], string> = {
    user: 'skills.source_caption_user',
    workspace: 'skills.source_caption_workspace',
    global: 'skills.source_caption_global',
    default: 'skills.source_caption_default',
  };

  const onClick = async () => {
    if (disabled || toggle.isPending) return;
    await toggle.mutateAsync({
      id: skill.id,
      input: {
        scope: toggleScope,
        workspaceId,
        enabled: !skill.enabled,
      },
    });
  };

  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled || toggle.isPending}
        className={
          'inline-flex w-9 h-5 rounded-full transition-colors px-0.5 items-center disabled:opacity-50 ' +
          (skill.enabled ? 'bg-primary justify-end' : 'bg-hairline justify-start')
        }
        title={skill.enabled ? t('skills.toggle_title_disable') : t('skills.toggle_title_enable')}
        aria-label={t('skills.toggle_aria')}
      >
        <span className="w-4 h-4 rounded-full bg-canvas shadow" />
      </button>
      <span className="text-[10px] text-muted whitespace-nowrap">{t(captionKey[skill.effectiveSource])}</span>
    </div>
  );
}
