import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { ConversationListItemDto } from '../chat/types';
import { conversationStatusLabel, runtimeStatusLabel } from '../chat/status-label';
import { useConversation } from '../chat/conversation-context';
import { useMe } from '../../lib/me';
import {
  useArchive,
  useRestore,
  useDeleteConversation,
  usePurgeConversation,
} from './use-sessions-list';

interface Props {
  conv: ConversationListItemDto;
}

export function SessionRow({ conv }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { switchConversation } = useConversation();
  const me = useMe();
  const archive = useArchive();
  const restore = useRestore();
  const del = useDeleteConversation();
  const purge = usePurgeConversation();

  const isViewer =
    me.data?.systemRole !== 'admin' &&
    me.data?.workspaces.find((w) => w.id === conv.workspace?.id)?.role === 'viewer';

  const [pendingAction, setPendingAction] = useState<null | 'delete' | 'restoreOpen' | 'purge'>(
    null,
  );

  const openInChat = () => {
    switchConversation(conv.id);
    navigate('/workspace/private/chat');
  };

  const isArchived = conv.status === 'archived';
  const isDeleted = conv.status === 'deleted';

  const onRowClick = () => {
    if (isDeleted) {
      setPendingAction('restoreOpen');
      return;
    }
    if (isArchived) {
      setPendingAction('restoreOpen');
      return;
    }
    openInChat();
  };

  const lastTime = isDeleted
    ? (conv.deletedAt ?? conv.updatedAt)
    : (conv.lastOpenedAt ?? conv.updatedAt);

  return (
    <tr
      onClick={onRowClick}
      className="border-b border-hairline-soft hover:bg-surface-soft cursor-pointer group"
    >
      <td className="px-4 py-3 align-middle">
        <div className="flex items-center gap-2">
          <div className="truncate text-[14px] text-ink font-medium">
            {conv.title || t('sessions.quick_untitled')}
          </div>
          {conv.lineageReason && <LineageBadge reason={conv.lineageReason} />}
        </div>
      </td>
      <td className="px-3 py-3 align-middle w-[100px]">
        <span
          className={
            'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] ' +
            (conv.status === 'active'
              ? 'bg-surface-soft text-ink'
              : conv.status === 'archived'
                ? 'bg-hairline-soft text-stone'
                : 'bg-hairline-soft text-muted')
          }
        >
          {conversationStatusLabel(conv.status)}
        </span>
        {conv.status === 'active' && conv.runtimeStatus !== 'idle' && (
          <span className="ml-1 text-[10px] text-stone">
            {runtimeStatusLabel(conv.runtimeStatus)}
          </span>
        )}
      </td>
      <td className="px-3 py-3 align-middle w-[240px]">
        <code
          className="block text-[11px] text-stone font-mono truncate"
          title={conv.cwd}
        >
          {conv.cwd}
        </code>
      </td>
      <td className="px-3 py-3 align-middle w-[120px] text-[12px] text-stone">
        {formatRelative(lastTime, t)}
      </td>
      <td className="px-3 py-3 align-middle w-[70px] text-right text-[12px] text-stone tabular-nums">
        {conv.messageCount}
      </td>
      <td
        className="px-3 py-3 align-middle text-right whitespace-nowrap"
        onClick={(e) => e.stopPropagation()}
      >
        {pendingAction === 'delete' ? (
          <InlineConfirm
            label={t('sessions.row_delete_confirm_label')}
            confirmText={t('sessions.row_action_delete')}
            onConfirm={() => {
              del.mutate(conv.id);
              setPendingAction(null);
            }}
            onCancel={() => setPendingAction(null)}
            danger
          />
        ) : pendingAction === 'purge' ? (
          <InlineConfirm
            label={t('sessions.row_purge_confirm_label')}
            confirmText={t('sessions.row_action_delete')}
            onConfirm={() => {
              purge.mutate(conv.id);
              setPendingAction(null);
            }}
            onCancel={() => setPendingAction(null)}
            danger
          />
        ) : pendingAction === 'restoreOpen' ? (
          <InlineConfirm
            label={isDeleted ? t('sessions.row_restore_label_deleted') : t('sessions.row_restore_label_archived')}
            confirmText={t('sessions.row_action_restore')}
            onConfirm={async () => {
              await restore.mutateAsync(conv.id);
              setPendingAction(null);
              if (!isDeleted) openInChat();
            }}
            onCancel={() => setPendingAction(null)}
          />
        ) : isDeleted ? (
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              disabled={restore.isPending || isViewer}
              onClick={() => setPendingAction('restoreOpen')}
              className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink disabled:text-muted disabled:hover:bg-transparent"
              title={isViewer ? t('sessions.row_viewer_readonly') : t('sessions.row_title_restore_from_deleted')}
            >
              {restore.isPending ? t('sessions.row_action_restore_pending') : t('sessions.row_action_restore')}
            </button>
            <button
              type="button"
              disabled={isViewer || purge.isPending}
              onClick={() => setPendingAction('purge')}
              className="px-2 py-1 rounded text-[12px] text-stone hover:bg-danger/10 hover:text-danger disabled:text-muted disabled:hover:bg-transparent"
              title={isViewer ? t('sessions.row_viewer_readonly') : t('sessions.row_title_purge')}
            >
              {t('sessions.row_action_purge')}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              onClick={openInChat}
              className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink"
              title={t('sessions.row_title_open')}
            >
              {t('sessions.row_action_open')}
            </button>
            {isArchived ? (
              <button
                type="button"
                disabled={restore.isPending || isViewer}
                onClick={() => restore.mutate(conv.id)}
                className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink disabled:text-muted disabled:hover:bg-transparent"
                title={isViewer ? t('sessions.row_viewer_readonly') : t('sessions.row_title_restore')}
              >
                {restore.isPending ? t('sessions.row_action_restore_pending') : t('sessions.row_action_restore')}
              </button>
            ) : (
              <button
                type="button"
                disabled={archive.isPending || isViewer}
                onClick={() => archive.mutate(conv.id)}
                className="px-2 py-1 rounded text-[12px] text-stone hover:bg-surface hover:text-ink disabled:text-muted disabled:hover:bg-transparent"
                title={isViewer ? t('sessions.row_viewer_readonly') : t('sessions.row_title_archive')}
              >
                {archive.isPending ? t('sessions.row_action_archive_pending') : t('sessions.row_action_archive')}
              </button>
            )}
            <button
              type="button"
              disabled={isViewer}
              onClick={() => setPendingAction('delete')}
              className="px-2 py-1 rounded text-[12px] text-stone hover:bg-danger/10 hover:text-danger disabled:text-muted disabled:hover:bg-transparent"
              title={isViewer ? t('sessions.row_viewer_readonly') : t('sessions.row_title_delete_hint')}
            >
              {t('sessions.row_action_delete')}
            </button>
          </div>
        )}
      </td>
    </tr>
  );
}

function InlineConfirm({
  label,
  confirmText,
  onConfirm,
  onCancel,
  danger,
}: {
  label: string;
  confirmText?: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
}) {
  const { t } = useTranslation();
  const confirmLabel = confirmText ?? t('common.confirm');
  return (
    <div className="inline-flex items-center gap-1.5 text-[12px] whitespace-nowrap rounded-md border border-hairline bg-surface px-1.5 py-0.5">
      <span className={'leading-none ' + (danger ? 'text-danger' : 'text-stone')}>{label}</span>
      <button
        type="button"
        onClick={onConfirm}
        className={
          'inline-flex items-center gap-1 px-2 h-6 rounded font-medium leading-none transition-colors ' +
          (danger
            ? 'bg-danger text-canvas hover:bg-danger/85'
            : 'bg-primary text-canvas hover:bg-charcoal')
        }
      >
        {danger && (
          <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true">
            <path d="M2.5 4h9M5 4V2.5h4V4M5.5 7v3M8.5 7v3M3.5 4l.5 8h6l.5-8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        {confirmLabel}
      </button>
      <button
        type="button"
        onClick={onCancel}
        className="px-2 h-6 rounded text-stone hover:bg-canvas hover:text-ink leading-none transition-colors"
      >
        {t('common.cancel')}
      </button>
    </div>
  );
}

/** v0.2 M13 PR5 + v0.2.2 M14 PR6 · 会话血缘徽标 · branch / resume / compress / subagent */
function LineageBadge({ reason }: { reason: string }) {
  const { t } = useTranslation();
  const variant: Record<string, string> = {
    branch: 'bg-blue-50 text-blue-700 border-blue-200',
    resume: 'bg-amber-50 text-amber-700 border-amber-200',
    compress: 'bg-purple-50 text-purple-700 border-purple-200',
    subagent: 'bg-orange-50 text-orange-700 border-orange-200',
  };
  const cls = variant[reason] ?? 'bg-hairline-soft text-stone border-hairline';
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border shrink-0 ${cls}`}
      title={t(`sessions.lineage_tip_${reason}`)}
    >
      {t(`sessions.lineage_${reason}`)}
    </span>
  );
}

function formatRelative(iso: string, t: TFunction): string {
  const now = Date.now();
  const ts = new Date(iso).getTime();
  const diff = Math.max(0, now - ts);
  const m = Math.floor(diff / 60_000);
  if (m < 1) return t('time.just_now');
  if (m < 60) return t('time.min_ago', { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t('time.hour_ago', { n: h });
  const d = Math.floor(h / 24);
  return t('time.day_ago', { n: d });
}
