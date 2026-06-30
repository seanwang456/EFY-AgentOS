import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { api } from '../../lib/api';
import type { ConversationListItemDto, ConversationListPageDto } from '../chat/types';
import { useConversation } from '../chat/conversation-context';
import { runtimeStatusLabel } from '../chat/status-label';
import type { RuntimeStatus } from '@efy/shared';
import { NewConversationModal } from './NewConversationModal';

export function SessionQuickList() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { id: currentId, runtimeStatus: liveRuntimeStatus, switchConversation } = useConversation();

  // 点击最近会话:切 conversationId,如果不在 chat 页则 navigate 回 chat,
  // 否则用户在 sessions 表格 / 未来其他子页时点最近会话就回不到对话窗口
  const openConv = (id: string) => {
    switchConversation(id);
    if (!location.pathname.endsWith('/chat')) {
      navigate('/workspace/private/chat');
    }
  };

  const list = useQuery({
    queryKey: ['conversations', 'recent'],
    queryFn: async () => {
      // 容忍 dev 期 API 旧版返数组(M4 paged 升级前的过渡)
      const res = await api<ConversationListPageDto | ConversationListItemDto[]>(
        '/api/conversations?status=active&limit=8',
      );
      return Array.isArray(res)
        ? { items: res, nextCursor: null as string | null }
        : res;
    },
    refetchInterval: 3_000,
  });

  const [modalOpen, setModalOpen] = useState(false);

  return (
    <div className="h-full flex flex-col">
      <NewConversationModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={(id) => {
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
          openConv(id);
        }}
      />
      <div className="px-3 h-14 shrink-0 flex items-center border-b border-hairline">
        <button
          onClick={() => setModalOpen(true)}
          className="w-full px-4 h-9 rounded-full bg-primary text-canvas text-[14px] font-medium hover:bg-charcoal transition-colors flex items-center justify-center gap-1.5"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <path
              d="M7 2v10M2 7h10"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
          {t('sessions.quick_new')}
        </button>
      </div>
      <div className="px-4 pt-3 pb-1">
        <h3 className="text-[11px] font-semibold text-stone uppercase tracking-wider">{t('sessions.quick_recent_title')}</h3>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-3">
        {list.isLoading && <p className="px-2 py-1 text-[12px] text-stone">{t('common.loading')}</p>}
        {list.error && <p className="px-2 py-1 text-[12px] text-danger">{t('sessions.quick_load_failed')}</p>}
        {list.data && list.data.items.length === 0 && (
          <p className="px-2 py-3 text-[12px] text-stone">{t('sessions.quick_empty')}</p>
        )}
        {list.data?.items.map((c) => {
          // 当前会话用 context 里的实时 status,其它走拉表快照
          const rs: RuntimeStatus = c.id === currentId ? liveRuntimeStatus : c.runtimeStatus;
          return (
            <button
              key={c.id}
              onClick={() => openConv(c.id)}
              className={
                'w-full text-left px-3 py-2 rounded-md text-[14px] mb-0.5 transition-colors ' +
                (c.id === currentId
                  ? 'bg-surface text-ink font-medium'
                  : 'text-charcoal hover:bg-surface-soft')
              }
            >
              <div className="truncate">{c.title || t('sessions.quick_untitled')}</div>
              <div className="text-[11px] text-stone flex items-center gap-1.5 mt-0.5">
                <span>{t('sessions.quick_msg_count', { count: c.messageCount })}</span>
                <span className="text-muted">·</span>
                <span>{formatRelative(c.updatedAt, t)}</span>
                <RuntimeBadge status={rs} />
              </div>
            </button>
          );
        })}
      </div>
      <div className="px-3 py-2 border-t border-hairline shrink-0">
        <Link
          to="/workspace/private/sessions"
          className="block text-[12px] text-stone hover:text-ink transition-colors"
        >
          {t('sessions.quick_view_all')}
        </Link>
      </div>
    </div>
  );
}

function RuntimeBadge({ status }: { status: RuntimeStatus }) {
  // streaming 用绿色(success) 表"运行中",starting 用品牌蓝表"启动",其它走中性灰/红
  const map: Record<RuntimeStatus, { dot: string; text: string; pulse?: boolean }> = {
    starting: { dot: 'bg-brand', text: 'text-brand', pulse: true },
    idle: { dot: 'bg-stone/50', text: 'text-stone' },
    streaming: { dot: 'bg-[#1ba673]', text: 'text-[#1ba673]', pulse: true },
    error: { dot: 'bg-danger', text: 'text-danger' },
    stopped: { dot: 'bg-stone/40', text: 'text-muted' },
  };
  const cfg = map[status];
  return (
    <span className={`ml-auto flex items-center gap-1 text-[10px] ${cfg.text}`}>
      <span className="relative flex w-1.5 h-1.5">
        {cfg.pulse && (
          <span className={`absolute inset-0 rounded-full ${cfg.dot} opacity-60 animate-ping`} />
        )}
        <span className={`relative w-1.5 h-1.5 rounded-full ${cfg.dot}`} />
      </span>
      {runtimeStatusLabel(status)}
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
