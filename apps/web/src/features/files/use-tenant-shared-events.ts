/**
 * v0.2 M14 PR-A · 订阅租户共享文件夹事件 + 推 sonner toast。
 *
 * AppShell 顶层挂一次 · 全局生效。订阅:
 *  - tenant.shared_file.added   → toast 提示某人上传 + invalidate workspace 查询
 *  - tenant.shared_file.removed → invalidate(不弹 toast 避免噪音)
 *  - tenant.unauthorized_write  → 仅 admin 收到 · toast.error
 *
 * 与 useFsChanged(WorkspaceFileTree 内)并行存在 · 两个 EventSource · 后端 refCount 复用。
 * PR-B 会再追加 tenant.skill_published / tenant.skill_installed_count 监听。
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { subscribeUserStream } from '../../lib/sse';
import { toast } from '../../components/Toaster';

function basename(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx === -1 ? p : p.substring(idx + 1);
}

export function useTenantSharedEvents() {
  const qc = useQueryClient();
  const { t } = useTranslation();

  useEffect(() => {
    const unsub = subscribeUserStream({
      onEvent: (event) => {
        if (event.type === 'tenant.shared_file.added') {
          const who = event.uploaderName ?? t('common.someone');
          const file = basename(event.path);
          const kindLabel = t(
            event.kind === 'readonly' ? 'files.shared_alias' : 'files.collab_alias',
          );
          toast.success(t('files.shared_file_added_toast', { who, file, kind: kindLabel }));
          qc.invalidateQueries({ queryKey: ['workspaces'] });
          qc.invalidateQueries({ queryKey: ['files'] });
        } else if (event.type === 'tenant.shared_file.removed') {
          qc.invalidateQueries({ queryKey: ['workspaces'] });
          qc.invalidateQueries({ queryKey: ['files'] });
        } else if (event.type === 'tenant.unauthorized_write') {
          toast.error(t('files.unauthorized_write_toast', { path: event.path }));
        }
      },
    });
    return unsub;
  }, [qc, t]);
}
