import { useTranslation } from 'react-i18next';
import type { MemoryKind } from './use-memories';

interface Props {
  kind: MemoryKind;
}

export function MemoryKindBadge({ kind }: Props) {
  const { t } = useTranslation();
  if (kind === 'auto') {
    return (
      <span
        className="ml-2 inline-block px-1.5 py-0.5 rounded-full text-[10px] bg-primary/10 text-primary align-middle"
        title={t('memories.kind_auto_title')}
      >
        auto
      </span>
    );
  }
  return (
    <span
      className="ml-2 inline-block px-1.5 py-0.5 rounded-full text-[10px] bg-hairline-soft text-stone align-middle"
      title={t('memories.kind_manual_title')}
    >
      manual
    </span>
  );
}
