import { useTranslation } from 'react-i18next';

interface Props {
  source: 'efy' | 'external' | 'imported';
}

export function SkillSourceBadge({ source }: Props) {
  const { t } = useTranslation();
  if (source === 'efy') return null;
  return (
    <span
      className="ml-1.5 inline-flex px-1.5 py-0.5 rounded-full text-[10px] bg-hairline-soft text-stone"
      title={t('skills.source_badge_title')}
    >
      external
    </span>
  );
}
