/**
 * docs/v0.2/23-mcp-bridge.md §6 · v0.2.2 M15 PR4
 * MCP servers admin CRUD + 触发连接 + 工具白名单 react-query hooks。
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../lib/api';

export type McpTransport = 'stdio' | 'sse';
export type McpStatus = 'active' | 'disabled';
export type McpBridgeStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'failed';

export interface McpServerDto {
  id: string;
  name: string;
  slug: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  url: string | null;
  envVarsMasked: Record<string, string> | null;
  enabledTools: string[];
  status: McpStatus;
  toolCount: number | null;
  bridgeStatus: McpBridgeStatus;
  bridgeError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMcpServerInput {
  name: string;
  slug: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  envVars?: Record<string, string>;
  enabledTools?: string[];
}

export interface PatchMcpServerInput {
  name?: string;
  slug?: string;
  transport?: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  envVars?: Record<string, string>;
  enabledTools?: string[];
  status?: McpStatus;
}

export interface McpToolDto {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolListDto {
  slug: string;
  tools: McpToolDto[];
  fetchedAt: string;
}

export function useMcpServers() {
  return useQuery<McpServerDto[]>({
    queryKey: ['admin', 'mcp-servers'],
    queryFn: () => api<McpServerDto[]>('/api/admin/mcp-servers'),
    staleTime: 3_000,
  });
}

export function useCreateMcpServer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateMcpServerInput) =>
      api<McpServerDto>('/api/admin/mcp-servers', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['admin', 'mcp-servers'] }),
  });
}

export function usePatchMcpServer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: PatchMcpServerInput }) =>
      api<McpServerDto>(`/api/admin/mcp-servers/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['admin', 'mcp-servers'] }),
  });
}

export function useDeleteMcpServer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<void>(`/api/admin/mcp-servers/${id}`, { method: 'DELETE' }),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['admin', 'mcp-servers'] }),
  });
}

/** 命中 5min 缓存(后端 McpBridgeService 内缓存)· admin 在 ToolsModal 打开时调一次 */
export function useMcpServerTools(id: string | null, enabled: boolean) {
  return useQuery<McpToolListDto>({
    queryKey: ['admin', 'mcp-servers', id, 'tools'],
    queryFn: () =>
      api<McpToolListDto>(`/api/admin/mcp-servers/${id}/tools`),
    enabled: !!id && enabled,
    staleTime: 60_000,
  });
}

/** 强制重连 · admin 改 envVars/command 后用此触发刷新 */
export function useRefreshMcpServer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<McpToolListDto>(`/api/admin/mcp-servers/${id}/refresh`, {
        method: 'POST',
      }),
    onSuccess: (_, id) => {
      qc.invalidateQueries({ queryKey: ['admin', 'mcp-servers'] });
      qc.invalidateQueries({ queryKey: ['admin', 'mcp-servers', id, 'tools'] });
    },
  });
}
