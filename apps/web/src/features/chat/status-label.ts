import type { ConversationStatus, RuntimeStatus } from '@efy/shared';
import i18n from '../../i18n';

export function runtimeStatusLabel(s: RuntimeStatus): string {
  return i18n.t(`status.runtime_${s}`, { defaultValue: s });
}

export function conversationStatusLabel(s: ConversationStatus): string {
  return i18n.t(`status.conv_${s}`, { defaultValue: s });
}
