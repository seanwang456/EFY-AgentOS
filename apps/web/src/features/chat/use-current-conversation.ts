import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type {
  ConversationDetailDto,
  ConversationListItemDto,
  ConversationListPageDto,
} from './types';

const STORAGE_KEY = 'efy:lastConversationId';

export function useCurrentConversation() {
  const [id, setId] = useState<string | null>(() => {
    return (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY)) || null;
  });
  const [detail, setDetail] = useState<ConversationDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        let resolved = id;
        // 1. URL ?conversationId 优先
        const sp = new URLSearchParams(location.search);
        const fromUrl = sp.get('conversationId');
        if (fromUrl) resolved = fromUrl;

        // 2. 若已有 id,直接 GET 详情(若 404 则视为无效,重新走列表)
        if (resolved) {
          try {
            const d = await api<ConversationDetailDto>(`/api/conversations/${resolved}`);
            if (cancelled) return;
            setId(d.id);
            setDetail(d);
            localStorage.setItem(STORAGE_KEY, d.id);
            return;
          } catch {
            /* fallthrough */
          }
        }

        // 3. 没有 — 取列表最新一条
        const raw = await api<ConversationListPageDto | ConversationListItemDto[]>(
          '/api/conversations?limit=1',
        );
        if (cancelled) return;
        const items = Array.isArray(raw) ? raw : raw.items;
        if (items.length > 0 && items[0]) {
          const d = await api<ConversationDetailDto>(`/api/conversations/${items[0].id}`);
          if (cancelled) return;
          setId(d.id);
          setDetail(d);
          localStorage.setItem(STORAGE_KEY, d.id);
          return;
        }

        // 4. 列表空 — 创建一个
        const created = await api<ConversationDetailDto>('/api/conversations', { method: 'POST' });
        if (cancelled) return;
        setId(created.id);
        setDetail(created);
        localStorage.setItem(STORAGE_KEY, created.id);
      } catch (e) {
        if (!cancelled) setError(e as Error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // 仅初始化时跑一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { id, detail, setDetail, loading, error };
}
