import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import type { WorkspaceRole } from '../../lib/me';

export interface WorkspaceListItem {
  id: string;
  name: string;
  type: string;
  scope: string;
  rootPath: string;
  role: WorkspaceRole | 'admin';
}

export interface WorkspaceTreeNode {
  name: string;
  relativePath: string;
  kind: 'file' | 'directory';
  size?: number;
  children?: WorkspaceTreeNode[];
}

export function useWorkspacesList() {
  return useQuery({
    queryKey: ['workspaces', 'list'],
    queryFn: () => api<WorkspaceListItem[]>('/api/workspaces'),
    staleTime: 30_000,
  });
}

export function useWorkspaceTree(workspaceId: string | null, depth = 3) {
  return useQuery({
    queryKey: ['workspaces', 'tree', workspaceId, depth],
    queryFn: () => api<WorkspaceTreeNode>(`/api/workspaces/${workspaceId}/tree?depth=${depth}`),
    enabled: !!workspaceId,
    staleTime: 10_000,
  });
}
