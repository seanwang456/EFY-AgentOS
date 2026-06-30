import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api';

export type ConversationMode = 'new' | 'continue';
export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high';
export type TaskExecutionStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'timeout'
  | 'aborted'
  | 'skipped';

export interface ScheduledTaskDto {
  id: string;
  tenantId: string;
  workspaceId: string;
  workspaceName: string | null;
  createdByUserId: string;
  createdByName: string | null;
  name: string;
  description: string | null;
  cronExpression: string;
  scheduledAt: string | null;
  promptTemplate: string;
  conversationMode: ConversationMode;
  continueConvId: string | null;
  thinkingLevel: ThinkingLevel;
  timezone: string;
  enabled: boolean;
  maxConcurrency: number;
  retryAttempts: number;
  autoArchiveAfterRun: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTaskInput {
  workspaceId: string;
  name: string;
  description?: string;
  cronExpression: string;
  scheduledAt?: string | null;
  promptTemplate: string;
  conversationMode: ConversationMode;
  continueConvId?: string | null;
  thinkingLevel?: ThinkingLevel;
  timezone?: string;
  enabled?: boolean;
  maxConcurrency?: number;
  retryAttempts?: number;
  autoArchiveAfterRun?: boolean;
}

export type PatchTaskInput = Partial<Omit<CreateTaskInput, 'workspaceId'>>;

export interface TaskExecutionDto {
  id: string;
  taskId: string;
  conversationId: string | null;
  status: TaskExecutionStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  errorMessage: string | null;
  promptUsed: string;
  outputSummary: string | null;
}

const tasksKey = (workspaceId?: string, enabled?: boolean) =>
  ['tasks', { workspaceId, enabled }] as const;
const taskKey = (id: string) => ['tasks', id] as const;
const execsKey = (taskId: string, status?: TaskExecutionStatus) =>
  ['tasks', taskId, 'executions', { status }] as const;

export function useTasksList(workspaceId?: string, enabled?: boolean) {
  return useQuery<ScheduledTaskDto[]>({
    queryKey: tasksKey(workspaceId, enabled),
    queryFn: () => {
      const params = new URLSearchParams();
      if (workspaceId) params.set('workspaceId', workspaceId);
      if (enabled !== undefined) params.set('enabled', enabled ? '1' : '0');
      const s = params.toString();
      return api<ScheduledTaskDto[]>(`/api/tasks${s ? `?${s}` : ''}`);
    },
    staleTime: 5_000,
    refetchInterval: 10_000,
  });
}

export function useTaskExecutions(taskId: string | null, status?: TaskExecutionStatus) {
  return useQuery<TaskExecutionDto[]>({
    queryKey: taskId ? execsKey(taskId, status) : ['tasks', 'executions', 'none'],
    queryFn: () => {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      const s = params.toString();
      return api<TaskExecutionDto[]>(`/api/tasks/${taskId}/executions${s ? `?${s}` : ''}`);
    },
    enabled: Boolean(taskId),
    staleTime: 3_000,
    refetchInterval: 5_000,
  });
}

function invalidateTasks(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['tasks'] });
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateTaskInput) =>
      api<ScheduledTaskDto>('/api/tasks', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () => invalidateTasks(qc),
  });
}

export function useUpdateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: PatchTaskInput }) =>
      api<ScheduledTaskDto>(`/api/tasks/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: () => invalidateTasks(qc),
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/api/tasks/${id}`, { method: 'DELETE' }),
    onSuccess: () => invalidateTasks(qc),
  });
}

export function useToggleTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api<ScheduledTaskDto>(`/api/tasks/${id}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      }),
    onSuccess: () => invalidateTasks(qc),
  });
}

export type RunNowResult =
  | { inline: true; conversationId: string; prompt: string; executionId: string }
  | { enqueued: true; jobId: string };

export function useRunNowTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; inline?: boolean }) =>
      api<RunNowResult>(`/api/tasks/${args.id}/run-now`, {
        method: 'POST',
        body: JSON.stringify({ inline: args.inline ?? true }),
      }),
    onSuccess: () => invalidateTasks(qc),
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
