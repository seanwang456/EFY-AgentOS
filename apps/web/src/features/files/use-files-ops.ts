import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/**
 * M11 后增量 · 新建目录 + 重命名(文件 / 目录)
 *
 * 后端 API:
 *   POST /api/files/mkdir   · { workspaceId, parentPath, name }
 *   POST /api/files/rename  · { workspaceId, fromPath, toPath }
 */

interface MkdirBody {
  workspaceId: string;
  parentPath: string;
  name: string;
}
interface MkdirResp {
  relativePath: string;
  absolutePath: string;
}

export function useMkdir() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: MkdirBody) =>
      api<MkdirResp>('/api/files/mkdir', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: (_data, body) => {
      qc.invalidateQueries({ queryKey: ['workspaces', body.workspaceId, 'tree'] });
      qc.invalidateQueries({ queryKey: ['files', body.workspaceId] });
    },
  });
}

interface RenameBody {
  workspaceId: string;
  fromPath: string;
  toPath: string;
}
interface RenameResp {
  from: string;
  to: string;
  isDirectory: boolean;
}

export function useRename() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: RenameBody) =>
      api<RenameResp>('/api/files/rename', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: (_data, body) => {
      qc.invalidateQueries({ queryKey: ['workspaces', body.workspaceId, 'tree'] });
      qc.invalidateQueries({ queryKey: ['files', body.workspaceId] });
    },
  });
}
