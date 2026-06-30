import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { subscribeUserStream } from '../../lib/sse';
import type { FsChangedEvent } from '@efy/shared';

const DEBOUNCE_MS = 800;

/**
 * 订阅 /api/stream/user · 收到 fs.changed 后按 workspaceId 聚合,800ms debounce
 * 后批量 invalidate ['files', workspaceId] / ['workspaces', workspaceId, 'tree']
 * / ['workspaces', workspaceId, 'storage-usage']。
 *
 * 防 git checkout 风暴:同一 workspaceId 内的多次事件合并成一次 invalidate。
 *
 * 上线后 WorkspaceFileTree 的 20s polling 可彻底删除。
 */
export function useFsChanged() {
  const qc = useQueryClient();
  const pendingByWorkspace = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const unsub = subscribeUserStream({
      onEvent: (event) => {
        if (event.type !== 'fs.changed') return;
        const fs: FsChangedEvent = event;
        const existing = pendingByWorkspace.current.get(fs.workspaceId);
        if (existing) clearTimeout(existing);
        const timer = setTimeout(() => {
          pendingByWorkspace.current.delete(fs.workspaceId);
          qc.invalidateQueries({ queryKey: ['files', fs.workspaceId] });
          qc.invalidateQueries({ queryKey: ['workspaces', fs.workspaceId, 'tree'] });
          qc.invalidateQueries({ queryKey: ['workspaces', fs.workspaceId, 'storage-usage'] });
        }, DEBOUNCE_MS);
        pendingByWorkspace.current.set(fs.workspaceId, timer);
      },
    });

    const timersSnapshot = pendingByWorkspace.current;
    return () => {
      unsub();
      for (const t of timersSnapshot.values()) clearTimeout(t);
      timersSnapshot.clear();
    };
  }, [qc]);
}
