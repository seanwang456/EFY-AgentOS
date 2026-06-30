import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../lib/api';

export interface MemoryProviderCurrent {
  providerKind: string;
  enabled: boolean;
  namespaceId: string | null;
  hasApiKey: boolean;
  extraConfig: unknown;
  updatedAt: string | null;
}

export interface MemoryProviderListItem {
  name: string;
  implemented: boolean;
}

export interface MemoryProviderResponse {
  current: MemoryProviderCurrent;
  available: MemoryProviderListItem[];
}

export interface MemoryProviderPatch {
  providerKind?: 'builtin' | 'mem0' | 'honcho' | 'supermemory';
  enabled?: boolean;
  namespaceId?: string | null;
  apiKey?: string | null;
  extraConfig?: Record<string, unknown> | null;
}

export function useMemoryProvider() {
  return useQuery<MemoryProviderResponse>({
    queryKey: ['admin', 'memory-providers'],
    queryFn: () => api<MemoryProviderResponse>('/api/admin/memory-providers'),
    staleTime: 5_000,
  });
}

export function useUpdateMemoryProvider() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: MemoryProviderPatch) =>
      api<MemoryProviderCurrent>('/api/admin/memory-providers', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'memory-providers'] });
    },
  });
}
