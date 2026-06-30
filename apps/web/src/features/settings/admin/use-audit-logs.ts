import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../lib/api';

export interface AuditLogItemDto {
  id: string;
  tenantId: string;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  before: unknown;
  after: unknown;
  metadata: unknown;
  createdAt: string;
}

export interface AuditLogPageDto {
  items: AuditLogItemDto[];
  total: number;
  page: number;
  pageSize: number;
  retentionDays: number;
}

export interface AuditLogQuery {
  action?: string;
  from?: string;
  to?: string;
  userId?: string;
  targetType?: string;
  page?: number;
  pageSize?: number;
}

export function useAuditLogs(query: AuditLogQuery) {
  return useQuery<AuditLogPageDto>({
    queryKey: ['admin', 'audit-logs', query],
    queryFn: () => {
      const sp = new URLSearchParams();
      Object.entries(query).forEach(([k, v]) => {
        if (v !== undefined && v !== '' && v !== null) sp.set(k, String(v));
      });
      const qs = sp.toString();
      return api<AuditLogPageDto>(`/api/admin/audit-logs${qs ? `?${qs}` : ''}`);
    },
    staleTime: 5_000,
  });
}

export function useUpdateAuditRetention() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (days: number) =>
      api<{ auditRetentionDays: number }>('/api/admin/audit-logs/retention', {
        method: 'PATCH',
        body: JSON.stringify({ auditRetentionDays: days }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'audit-logs'] });
    },
  });
}
