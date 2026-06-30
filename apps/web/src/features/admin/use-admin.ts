import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export interface UserListItem {
  id: string;
  email: string;
  name: string;
  systemRole: string;
  status: string;
  lastLoginAt: string | null;
  createdAt: string;
  /** v0.2 M14 PR-B · 工具白名单(空 = 走默认 DEFAULT_ALLOWED_TOOLS) */
  allowedTools: string[];
}

export interface InvitationListItem {
  id: string;
  email: string;
  systemRole: string;
  workspaceId: string | null;
  workspaceRole: string | null;
  workspaceName: string | null;
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  inviterName: string;
}

export interface CreateInvitationInput {
  email: string;
  systemRole?: 'admin' | 'member';
  workspaceId?: string;
  workspaceRole?: 'owner' | 'member' | 'viewer';
}

export interface CreateInvitationResponse {
  invitationId: string;
  inviteUrl: string;
  expiresAt: string;
}

/* ---------- Users ---------- */

export function useAdminUsers() {
  return useQuery<UserListItem[]>({
    queryKey: ['admin', 'users'],
    queryFn: () => api<UserListItem[]>('/api/admin/users'),
    staleTime: 5_000,
  });
}

export function usePatchUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      patch: { systemRole?: 'admin' | 'member'; status?: 'active' | 'suspended' };
    }) =>
      api(`/api/admin/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });
}

/** v0.2 M14 PR-B · admin 改 target user 的工具白名单 */
export function usePatchUserTools() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, allowedTools }: { id: string; allowedTools: string[] }) =>
      api<{ userId: string; allowedTools: string[] }>(`/api/admin/users/${id}/runtime-tools`, {
        method: 'PATCH',
        body: JSON.stringify({ allowedTools }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });
}

/* ---------- Invitations ---------- */

export function useAdminInvitations() {
  return useQuery<InvitationListItem[]>({
    queryKey: ['admin', 'invitations'],
    queryFn: () => api<InvitationListItem[]>('/api/admin/invitations'),
    staleTime: 5_000,
  });
}

export function useCreateInvitation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateInvitationInput) =>
      api<CreateInvitationResponse>('/api/admin/invitations', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'invitations'] }),
  });
}

export function useRevokeInvitation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api(`/api/admin/invitations/${id}/revoke`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'invitations'] }),
  });
}
