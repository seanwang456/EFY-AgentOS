import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type {
  ConversationDetailDto,
  ConversationListItemDto,
  ConversationListPageDto,
} from '../chat/types';

export type SessionStatusFilter = 'all' | 'active' | 'archived' | 'deleted';

/** 容忍 dev 期 API 旧版返数组(M4 paged 升级前的过渡)。 */
async function fetchPage(url: string): Promise<ConversationListPageDto> {
  const res = await api<ConversationListPageDto | ConversationListItemDto[]>(url);
  return Array.isArray(res) ? { items: res, nextCursor: null } : res;
}

/** 表格主数据:按 status + q 拉无限滚动。 */
export function useSessionsList(status: SessionStatusFilter, q: string) {
  return useInfiniteQuery({
    queryKey: ['conversations', 'list', { status, q }],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const sp = new URLSearchParams();
      sp.set('status', status);
      sp.set('limit', '50');
      if (q.trim()) sp.set('q', q.trim());
      if (pageParam) sp.set('cursor', pageParam);
      return fetchPage(`/api/conversations?${sp.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 5_000,
  });
}

/** Tab 计数:三个独立 limit=1 query 取 nextCursor 判断有没有更多。第一版精度够。 */
export function useSessionsCount(status: SessionStatusFilter) {
  return useQuery({
    queryKey: ['conversations', 'count', status],
    queryFn: async () => {
      // 直接拉一页大点的 (取 100 也够 — private 用户场景)
      const sp = new URLSearchParams();
      sp.set('status', status);
      sp.set('limit', '100');
      const page = await fetchPage(`/api/conversations?${sp.toString()}`);
      // 若有 nextCursor 说明 > 100,显示 "100+"
      return { count: page.items.length, more: page.nextCursor != null };
    },
    staleTime: 5_000,
    refetchInterval: 10_000,
  });
}

export function useArchive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ archived: true; archivedAt: string | null }>(
        `/api/conversations/${id}/archive`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useRestore() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ restored: true }>(`/api/conversations/${id}/restore`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useDeleteConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ deleted: true; trashedTo: string | null }>(`/api/conversations/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

/** 永久删除(回收站清理),仅 status='deleted' 允许。 */
export function usePurgeConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ purged: true; sessionFileRemoved: boolean }>(
        `/api/conversations/${id}/purge`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export interface CreateConversationOptions {
  workspaceId?: string;
  cwdSubpath?: string;
  customCwd?: string;
  title?: string;
  thinkingLevel?: 'off' | 'low' | 'medium' | 'high';
  /** 本会话工具白名单覆盖;不传或空数组 = 用 RuntimeConfig 默认 */
  allowedTools?: string[];
}

export function useCreateConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (opts: CreateConversationOptions = {}) =>
      api<ConversationDetailDto>('/api/conversations', {
        method: 'POST',
        body: JSON.stringify(opts),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}
