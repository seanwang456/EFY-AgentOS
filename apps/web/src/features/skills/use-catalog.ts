/**
 * v0.2 M14 PR-B · Skill 市场前端 hooks。
 *
 * - useCatalogList:GET /api/skills/catalog · 全 user 可见
 * - usePublishSkill:POST /api/skills/:id/publish · creator / admin
 * - useInstallSkill:POST /api/skills/catalog/:id/install · member+
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type { SkillListItem } from './use-skills';

export interface CatalogSkillDto {
  id: string;
  name: string;
  description: string;
  allowedTools: string[] | null;
  installCount: number;
  publishedToTenantAt: string;
  publisherUserId: string | null;
  publisherName: string | null;
  /** allowed-tools 含 bash/write/edit 任一时 true · 触发警告 modal */
  hasDangerousTool: boolean;
}

export function useCatalogList() {
  return useQuery<CatalogSkillDto[]>({
    queryKey: ['skills', 'catalog'],
    queryFn: () => api<CatalogSkillDto[]>('/api/skills/catalog'),
    staleTime: 5_000,
  });
}

export function usePublishSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<SkillListItem>(`/api/skills/${id}/publish`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['skills'] });
    },
  });
}

export function useInstallSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ catalogId, targetWorkspaceId }: { catalogId: string; targetWorkspaceId: string }) =>
      api<SkillListItem>(`/api/skills/catalog/${catalogId}/install`, {
        method: 'POST',
        body: JSON.stringify({ targetWorkspaceId }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['skills'] });
    },
  });
}
