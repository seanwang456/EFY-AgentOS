import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api';

export type MemoryKind = 'manual' | 'auto';
export type MemoryCategory = 'general' | 'task' | 'preference' | 'context' | 'decision';
export type MemoryEffectiveSource = 'shared' | 'personal' | 'auto';

export interface MemoryListItem {
  id: string;
  scope: string;
  workspaceId: string | null;
  workspaceName: string | null;
  userId: string | null;
  createdByUserId: string | null;
  kind: MemoryKind;
  category: MemoryCategory;
  title: string;
  content: string;
  weight: number;
  enabled: boolean;
  source: string;
  sourceConvId: string | null;
  effectiveSource: MemoryEffectiveSource;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMemoryInput {
  scope: 'workspace';
  workspaceId: string;
  personal?: boolean;
  category?: MemoryCategory;
  title: string;
  content: string;
  weight?: number;
  enabled?: boolean;
}

export interface PatchMemoryInput {
  category?: MemoryCategory;
  title?: string;
  content?: string;
  weight?: number;
  enabled?: boolean;
}

export interface MemoryListFilter {
  workspaceId?: string;
  view?: 'shared' | 'personal';
  kind?: MemoryKind;
  category?: MemoryCategory;
  archived?: boolean;
}

const memoriesKey = (filter: MemoryListFilter) => ['memories', filter] as const;
const adminKey = (filter: { workspaceId?: string; archived?: boolean }) => ['admin', 'memories', filter] as const;

function toQuery(filter: MemoryListFilter): string {
  const params = new URLSearchParams();
  if (filter.workspaceId) params.set('workspaceId', filter.workspaceId);
  if (filter.view) params.set('view', filter.view);
  if (filter.kind) params.set('kind', filter.kind);
  if (filter.category) params.set('category', filter.category);
  if (filter.archived) params.set('archived', '1');
  const s = params.toString();
  return s ? `?${s}` : '';
}

export function useMemoriesList(filter: MemoryListFilter) {
  return useQuery<MemoryListItem[]>({
    queryKey: memoriesKey(filter),
    queryFn: () => api<MemoryListItem[]>(`/api/memories${toQuery(filter)}`),
    staleTime: 5_000,
  });
}

export function useAdminMemoriesList(filter: { workspaceId?: string; archived?: boolean }) {
  return useQuery<MemoryListItem[]>({
    queryKey: adminKey(filter),
    queryFn: () => {
      const params = new URLSearchParams();
      if (filter.workspaceId) params.set('workspaceId', filter.workspaceId);
      if (filter.archived) params.set('archived', '1');
      const s = params.toString();
      return api<MemoryListItem[]>(`/api/admin/memories${s ? `?${s}` : ''}`);
    },
    staleTime: 5_000,
  });
}

function invalidateMemories(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['memories'] });
  qc.invalidateQueries({ queryKey: ['admin', 'memories'] });
}

export function useCreateMemory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateMemoryInput) =>
      api<MemoryListItem>('/api/memories', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => invalidateMemories(qc),
  });
}

export function useUpdateMemory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: PatchMemoryInput }) =>
      api<MemoryListItem>(`/api/memories/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: () => invalidateMemories(qc),
  });
}

export function useDeleteMemory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/memories/${id}`, { method: 'DELETE' }),
    onSuccess: () => invalidateMemories(qc),
  });
}

export function useRestoreMemory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<MemoryListItem>(`/api/memories/${id}/restore`, { method: 'POST' }),
    onSuccess: () => invalidateMemories(qc),
  });
}

export function usePurgeMemory() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api(`/api/memories/${id}/purge`, { method: 'DELETE' }),
    onSuccess: () => invalidateMemories(qc),
  });
}

export function useMemoriesTrash(workspaceId: string | null | undefined) {
  return useMemoriesList({ workspaceId: workspaceId ?? undefined, archived: true });
}

export function extractApiMessage(err: unknown): string | null {
  if (err instanceof ApiError) {
    const body = err.body;
    if (body && typeof body === 'object' && 'message' in body) {
      const m = (body as { message: unknown }).message;
      if (typeof m === 'string') return m;
      return JSON.stringify(m);
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return null;
}
