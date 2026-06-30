/**
 * v0.2.2 M14 PR6 · 拉本租户活跃 Pi 进程列表(主 agent + sub-agent 父子树)。
 * 配合 useSubagentEvents 自动 invalidate(子 agent spawned/completed/failed 时刷新)。
 * 30s polling 兜底 · admin only。
 */
import { useQuery } from '@tanstack/react-query';
import { api } from '../../../lib/api';

export interface RuntimeProcessNode {
  id: string;
  title: string;
  userId: string;
  userName: string;
  userEmail: string;
  workspaceId: string;
  workspaceName: string;
  runtime: string;
  runtimeStatus: string;
  agentDepth: number;
  parentConversationId: string | null;
  startedAt: string;
  children: RuntimeProcessNode[];
}

export function useRuntimeProcesses() {
  return useQuery<RuntimeProcessNode[]>({
    queryKey: ['admin', 'runtime-processes'],
    queryFn: () => api<RuntimeProcessNode[]>('/api/admin/runtime/processes'),
    refetchInterval: 30_000,
  });
}
