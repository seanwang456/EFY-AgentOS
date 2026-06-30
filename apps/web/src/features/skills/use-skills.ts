import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api';

export interface SkillListItem {
  id: string;
  scope: 'system' | 'workspace';
  workspaceId: string | null;
  workspaceName: string | null;
  name: string;
  description: string;
  allowedTools: string[] | null;
  disableModelInvocation: boolean;
  source: 'efy' | 'external' | 'imported';
  path: string;
  enabled: boolean;
  effectiveSource: 'user' | 'workspace' | 'global' | 'default';
  /** v0.2 M14 PR-B · 用于"发布"按钮的可见性(createdBy === me 或 admin)*/
  createdByUserId: string | null;
  /** v0.2 M14 PR-B · 已发布到租户库的时间戳 · null = 未发布 */
  publishedToTenantAt: string | null;
  /** v0.2 M14 PR-B · 被安装次数 · 发布者徽章显示 */
  installCount: number;
  /** v0.2 M14 PR-B · 来自租户库时的反查指针 · null = 自创建/scan 来 */
  sourceCatalogSkillId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSkillInput {
  scope: 'system' | 'workspace';
  workspaceId?: string;
  name: string;
  description: string;
  allowedTools?: string[] | null;
  disableModelInvocation?: boolean;
  body: string;
}

export interface PatchSkillInput {
  description?: string;
  allowedTools?: string[] | null;
  disableModelInvocation?: boolean;
  body?: string;
}

export interface ToggleSkillInput {
  scope: 'workspace' | 'user';
  workspaceId: string;
  enabled: boolean;
}

export interface ScanResult {
  added: number;
  existed: number;
  scanned: number;
}

const skillsKey = (workspaceId?: string) =>
  workspaceId ? (['skills', workspaceId] as const) : (['skills'] as const);

export function useSkillsList(workspaceId?: string) {
  return useQuery<SkillListItem[]>({
    queryKey: skillsKey(workspaceId),
    queryFn: () =>
      api<SkillListItem[]>(
        workspaceId ? `/api/skills?workspaceId=${encodeURIComponent(workspaceId)}` : '/api/skills',
      ),
    staleTime: 5_000,
  });
}

function invalidateSkills(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['skills'] });
}

export function useCreateSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateSkillInput) =>
      api<SkillListItem>('/api/skills', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => invalidateSkills(qc),
  });
}

export function useUpdateSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: PatchSkillInput }) =>
      api<SkillListItem>(`/api/skills/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: () => invalidateSkills(qc),
  });
}

export function useDeleteSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/skills/${id}`, { method: 'DELETE' }),
    onSuccess: () => invalidateSkills(qc),
  });
}

export function useToggleSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: ToggleSkillInput }) =>
      api(`/api/skills/${id}/toggle`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => invalidateSkills(qc),
  });
}

export function useScanSkills() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<ScanResult>('/api/skills/scan', { method: 'POST' }),
    onSuccess: () => invalidateSkills(qc),
  });
}

/** trash 列表 */
export function useSkillsTrash() {
  return useQuery<SkillListItem[]>({
    queryKey: ['skills', 'trash'],
    queryFn: () => api<SkillListItem[]>('/api/skills/trash'),
    staleTime: 5_000,
  });
}

export function useRestoreSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<SkillListItem>(`/api/skills/${id}/restore`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['skills'] });
    },
  });
}

export function usePurgeSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/skills/${id}/purge`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['skills'] });
    },
  });
}

/** 下载 SKILL.md 或整 zip · 触发浏览器 saveAs */
export async function downloadSkill(id: string, format: 'md' | 'zip' = 'md'): Promise<void> {
  const res = await fetch(`/api/skills/${id}/download?format=${format}`, {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new ApiError(res.status, await res.text().catch(() => null), `download ${id} → ${res.status}`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const cd = res.headers.get('content-disposition') ?? '';
  const m = cd.match(/filename="?([^";]+)"?/);
  a.download = m?.[1] ? decodeURIComponent(m[1]) : `skill.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface ImportSkillInput {
  file: File;
  scope: 'system' | 'workspace';
  workspaceId?: string;
  name?: string;
}

export function useImportSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: ImportSkillInput) => {
      const fd = new FormData();
      fd.append('file', input.file);
      const params = new URLSearchParams({ scope: input.scope });
      if (input.workspaceId) params.set('workspaceId', input.workspaceId);
      if (input.name) params.set('name', input.name);
      const res = await fetch(`/api/skills/import?${params.toString()}`, {
        method: 'POST',
        body: fd,
        credentials: 'include',
      });
      const text = await res.text();
      const body = text ? safeJson(text) : null;
      if (!res.ok) throw new ApiError(res.status, body, `import → ${res.status}`);
      return body as SkillListItem;
    },
    onSuccess: () => invalidateSkills(qc),
  });
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
