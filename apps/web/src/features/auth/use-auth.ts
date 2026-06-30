import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export interface LoginInput {
  email: string;
  password: string;
}
export interface RegisterInput {
  invitationToken: string;
  email: string;
  password: string;
  name: string;
}
export interface LoginResponse {
  userId: string;
  sessionId: string;
  expiresAt: string;
}
export interface InvitationPreview {
  email: string;
  tenantName: string;
  inviterName: string;
  expiresAt: string;
  workspaceName: string | null;
  workspaceRole: string | null;
  systemRole: string;
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: LoginInput) =>
      api<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
}

export function useRegister() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RegisterInput) =>
      api<LoginResponse>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      // logout 端点没 body,api() 会自动不设 content-type
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    },
    onSuccess: () => {
      qc.clear(); // 清所有缓存(包括 me、conversations、files)
    },
  });
}

export function useInvitationPreview(token: string | null) {
  return useQuery<InvitationPreview>({
    queryKey: ['invitation-preview', token ?? ''],
    enabled: !!token,
    queryFn: () => api<InvitationPreview>(`/api/auth/invitations/${token}/preview`),
    retry: false,
  });
}
