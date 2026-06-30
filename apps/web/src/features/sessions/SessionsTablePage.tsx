import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SessionRow } from './SessionRow';
import {
  useSessionsCount,
  useSessionsList,
  type SessionStatusFilter,
} from './use-sessions-list';
import { useConversation } from '../chat/conversation-context';
import { NewConversationModal } from './NewConversationModal';

const TAB_KEYS: ReadonlyArray<{ key: SessionStatusFilter; labelKey: string }> = [
  { key: 'all', labelKey: 'sessions.table_tab_all' },
  { key: 'active', labelKey: 'sessions.table_tab_active' },
  { key: 'archived', labelKey: 'sessions.table_tab_archived' },
  { key: 'deleted', labelKey: 'sessions.table_tab_deleted' },
];

export function SessionsTablePage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialStatus = (searchParams.get('status') as SessionStatusFilter | null) ?? 'all';
  const [status, setStatus] = useState<SessionStatusFilter>(initialStatus);
  const [q, setQ] = useState('');

  // 搜索 = 纯前端即时过滤(在已加载的 items 上做 includes 子串匹配)。
  // 后端不传 q 参数:1) 即时无延迟 2) 不依赖 API 重启 3) 私单用户 < 1000 会话,
  // 默认拉一页 50 + 加载更多就能覆盖全部。后端 q 能力保留用于将来大数据集场景。
  const list = useSessionsList(status, '');
  const allItems = list.data?.pages.flatMap((p) => p.items) ?? [];
  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return allItems;
    return allItems.filter(
      (c) =>
        (c.title ?? '').toLowerCase().includes(needle) ||
        (c.cwd ?? '').toLowerCase().includes(needle),
    );
  }, [allItems, q]);

  const [modalOpen, setModalOpen] = useState(false);
  const { switchConversation } = useConversation();
  const navigate = useNavigate();
  const handleCreated = (id: string) => {
    switchConversation(id);
    navigate('/workspace/private/chat');
  };

  const onSwitchTab = (key: SessionStatusFilter) => {
    setStatus(key);
    if (key === 'all') {
      searchParams.delete('status');
    } else {
      searchParams.set('status', key);
    }
    setSearchParams(searchParams, { replace: true });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <NewConversationModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onCreated={handleCreated}
      />
      {/* 顶部工具条 · 高度与工作空间 header (h-14) 统一 */}
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-4">
        <div className="flex items-center gap-1">
          {TAB_KEYS.map((tab) => (
            <TabButton
              key={tab.key}
              label={t(tab.labelKey)}
              active={status === tab.key}
              onClick={() => onSwitchTab(tab.key)}
              filter={tab.key}
            />
          ))}
        </div>

        <div className="flex-1 max-w-[420px] relative">
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('sessions.table_search_placeholder')}
            className="w-full h-9 px-3 pr-8 rounded-md bg-surface border border-hairline text-[13px] text-ink placeholder:text-muted focus:outline-none focus:border-stone"
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-stone hover:text-ink text-[12px]"
              aria-label={t('sessions.table_search_clear_aria')}
            >
              ✕
            </button>
          )}
        </div>

        <div className="ml-auto flex items-center gap-3">
          <span className="text-[12px] text-stone">
            {list.isLoading
              ? t('common.loading')
              : t('sessions.table_count', { count: items.length, plus: list.hasNextPage ? '+' : '' })}
          </span>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="h-9 px-4 rounded-full bg-primary text-canvas text-[13px] font-medium hover:bg-charcoal"
          >
            {t('sessions.table_new_session')}
          </button>
        </div>
      </div>

      {/* 错误 */}
      {list.error && (
        <div className="px-6 py-4 text-[13px] text-danger">
          {t('common.load_failed', { msg: (list.error as Error).message })}
        </div>
      )}

      {/* 表格 */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {items.length === 0 && !list.isLoading ? (
          <div className="h-full flex flex-col items-center justify-center text-center">
            <p className="text-[14px] text-stone mb-3">
              {q
                ? t('sessions.table_empty_filter', { q })
                : status === 'archived'
                  ? t('sessions.table_empty_archived')
                  : status === 'deleted'
                    ? t('sessions.table_empty_deleted')
                    : t('sessions.table_empty_default')}
            </p>
            {!q && (
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="h-10 px-5 rounded-full bg-primary text-canvas text-[14px] font-medium hover:bg-charcoal"
              >
                {t('sessions.table_new_session_start')}
              </button>
            )}
          </div>
        ) : (
          <table className="w-full text-[14px] table-fixed">
            <colgroup>
              <col className="w-[280px]" />
              <col className="w-[100px]" />
              <col />
              <col className="w-[100px]" />
              <col className="w-[60px]" />
              <col className="w-[220px]" />
            </colgroup>
            <thead className="text-[11px] text-stone uppercase tracking-wider sticky top-0 bg-surface z-10">
              <tr className="border-b border-hairline">
                <th className="px-4 py-2.5 text-left font-medium">{t('sessions.table_col_title')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('sessions.table_col_status')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('sessions.table_col_cwd')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('sessions.table_col_recent')}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t('sessions.table_col_msgs')}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t('sessions.table_col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <SessionRow key={c.id} conv={c} />
              ))}
            </tbody>
          </table>
        )}

        {list.hasNextPage && (
          <div className="px-6 py-4 text-center">
            <button
              type="button"
              onClick={() => list.fetchNextPage()}
              disabled={list.isFetchingNextPage}
              className="px-4 h-9 rounded-md border border-hairline text-[13px] text-stone hover:bg-surface-soft hover:text-ink disabled:text-muted"
            >
              {list.isFetchingNextPage ? t('common.loading') : t('common.load_more')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function TabButton({
  label,
  active,
  onClick,
  filter,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  filter: SessionStatusFilter;
}) {
  const count = useSessionsCount(filter);
  const display = count.data
    ? `${count.data.count}${count.data.more ? '+' : ''}`
    : '…';
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        'h-9 px-4 rounded-md text-[13px] transition-colors ' +
        (active
          ? 'bg-ink text-canvas'
          : 'text-stone hover:bg-surface-soft hover:text-ink')
      }
    >
      {label}
      <span className={'ml-1.5 text-[11px] ' + (active ? 'text-canvas/70' : 'text-muted')}>
        {display}
      </span>
    </button>
  );
}
