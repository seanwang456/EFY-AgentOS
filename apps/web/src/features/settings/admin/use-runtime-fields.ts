import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../lib/api';

export interface BashSandboxRules {
  customBlockPatterns?: string[];
  networkAuditEnabled?: boolean;
  /**
   * v0.2 M12 PR4 修订 · admin 显式关掉整体沙箱 · spawn 时落
   * AuditLog `extension.bash_guard.disabled_session_start` 高显著。
   */
  disabled?: boolean;
}

export interface RuntimeConfigDto {
  id: string;
  tenantId: string;
  userId: string;
  piPath: string | null;
  piNpmPackage: string;
  piVersion: string;
  workspaceRoot: string;
  sessionRoot: string;
  connectionMode: string;
  allowedTools: string[];
  disabledTools: string[];
  idleTimeoutSeconds: number;
  bashSandboxRules: BashSandboxRules | null;
  /** v0.2 M16 PR4 · 默认 runtime 名 · 仅影响新对话 */
  activeRuntime: string;
  createdAt: string;
  updatedAt: string;
  _notice?: string;
  _defaultAllowedTools?: string[];
}

export interface PatchRuntimeConfigInput {
  allowedTools?: string[];
  disabledTools?: string[];
  idleTimeoutSeconds?: number;
  piNpmPackage?: string;
  piVersion?: string;
  bashSandboxRules?: BashSandboxRules | null;
  activeRuntime?: string;
}

export interface RuntimeCapabilities {
  supportsRpc: boolean;
  supportsSessionFile: boolean;
  supportsTools: boolean;
  supportsSkills: boolean;
  supportsExtensions: boolean;
  supportsMcp: boolean;
  supportsStreaming: boolean;
  maxContextTokens: number;
}

export interface RuntimeInfo {
  name: string;
  capabilities: RuntimeCapabilities;
}

export function useRuntimes() {
  return useQuery<RuntimeInfo[]>({
    queryKey: ['runtime', 'runtimes'],
    queryFn: () => api<RuntimeInfo[]>('/api/runtime/runtimes'),
    staleTime: 60_000,
  });
}

export function useRuntimeConfig() {
  return useQuery<RuntimeConfigDto>({
    queryKey: ['runtime', 'config'],
    queryFn: () => api<RuntimeConfigDto>('/api/runtime/config'),
    staleTime: 5_000,
  });
}

export function useUpdateRuntimeConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: PatchRuntimeConfigInput) =>
      api<RuntimeConfigDto>('/api/runtime/config', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['runtime', 'config'] });
    },
  });
}
