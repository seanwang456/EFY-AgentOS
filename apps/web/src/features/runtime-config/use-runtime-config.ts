import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api';

export interface AdminLlmConfigDto {
  llmProvider: string;
  llmBaseUrl: string | null;
  llmModel: string | null;
  llmApiKeyMask: string | null;
  /** M10.5 · Tavily Search API key 末 4 位 · null = 未设置 */
  tavilyApiKeyMask: string | null;
  updatedAt: string | null;
}

export interface PatchLlmConfigInput {
  llmBaseUrl?: string | null;
  llmModel?: string | null;
  llmApiKey?: string | null;
  /** M10.5 · Tavily Search API key · undefined 保留 / null 清空 / string 替换 */
  tavilyApiKey?: string | null;
}

export function useLlmConfig() {
  return useQuery<AdminLlmConfigDto>({
    queryKey: ['admin', 'runtime-config'],
    queryFn: () => api<AdminLlmConfigDto>('/api/admin/runtime-config'),
    staleTime: 5_000,
  });
}

export function useUpdateLlmConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: PatchLlmConfigInput) =>
      api<AdminLlmConfigDto>('/api/admin/runtime-config', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'runtime-config'] });
    },
  });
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
