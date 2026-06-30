import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../lib/api';

export interface WebSearchStatusDto {
  skillInstalled: boolean;
  skillRowId: string | null;
  skillPath: string | null;
  skillMdExists: boolean;
  skillUpdatedAt: string | null;
  tavilyConfigured: boolean;
}

export interface WebSearchInstallResult {
  skillId: string;
  skillMdPath: string;
  created: boolean;
}

export interface WebSearchTestResult {
  ok: boolean;
  status: number;
  elapsedMs: number;
  query?: string;
  answer?: string | null;
  resultCount?: number;
  results?: Array<{ title: string; url: string; score: number }>;
  usage?: unknown;
  error?: unknown;
}

export function useWebSearchStatus() {
  return useQuery<WebSearchStatusDto>({
    queryKey: ['admin', 'integrations', 'web-search', 'status'],
    queryFn: () => api<WebSearchStatusDto>('/api/admin/integrations/web-search/status'),
    staleTime: 5_000,
  });
}

export function useInstallWebSearch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<WebSearchInstallResult>('/api/admin/integrations/web-search/install', {
        method: 'POST',
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'integrations'] });
      qc.invalidateQueries({ queryKey: ['skills'] });
    },
  });
}

export function useTestWebSearch() {
  return useMutation({
    mutationFn: (query: string) =>
      api<WebSearchTestResult>('/api/admin/integrations/web-search/test', {
        method: 'POST',
        body: JSON.stringify({ query }),
      }),
  });
}
