import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type { FileObjectDto } from '@efy/shared';

export type FileTrashItemDto = FileObjectDto & { deletedAt: string | null };

const listKey = (workspaceId: string) => ['files', workspaceId, 'trash'] as const;

function invalidateAll(qc: ReturnType<typeof useQueryClient>, workspaceId: string) {
  qc.invalidateQueries({ queryKey: listKey(workspaceId) });
  qc.invalidateQueries({ queryKey: ['workspaces', workspaceId, 'tree'] });
  qc.invalidateQueries({ queryKey: ['files', workspaceId] });
  qc.invalidateQueries({ queryKey: ['workspaces', workspaceId, 'storage-usage'] });
}

export function useFilesTrash(workspaceId: string | null | undefined) {
  return useQuery<FileTrashItemDto[]>({
    queryKey: workspaceId ? listKey(workspaceId) : ['files', '', 'trash'],
    enabled: !!workspaceId,
    queryFn: () => {
      const sp = new URLSearchParams();
      sp.set('workspaceId', workspaceId!);
      return api<FileTrashItemDto[]>(`/api/files/trash?${sp.toString()}`);
    },
    staleTime: 5_000,
  });
}

export function useRestoreFile(workspaceId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ restored: true; restoredTo: string; relativePath: string }>(
        `/api/files/${id}/restore`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      if (workspaceId) invalidateAll(qc, workspaceId);
    },
  });
}

export function usePurgeFile(workspaceId: string | null | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ purged: true; rmTrash: boolean }>(`/api/files/${id}/purge`, { method: 'POST' }),
    onSuccess: () => {
      if (workspaceId) invalidateAll(qc, workspaceId);
    },
  });
}
