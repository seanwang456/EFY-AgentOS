import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export type SystemRole = 'admin' | 'member';
export type WorkspaceRole = 'owner' | 'member' | 'viewer';

export interface MeWorkspaceDto {
  id: string;
  name: string;
  rootPath: string;
  scope: string;
  role: WorkspaceRole;
}

export interface MeSessionInfo {
  id: string;
  expiresAt: string;
}

export interface MeDto {
  id: string;
  tenantId: string;
  tenantName: string | null;
  tenantSlug: string | null;
  email: string;
  name: string;
  role: string;
  systemRole: SystemRole;
  workspaces: MeWorkspaceDto[];
  session: MeSessionInfo | null;
}

export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: () => api<MeDto>('/api/me'),
    staleTime: 60_000,
  });
}
