/**
 * v0.2.2 M14 PR6 · 订阅 sub-agent 事件 + 刷新 admin 进程面板 + 子 agent toast。
 *
 * AppShell 顶层挂一次 · 全局生效。订阅:
 *  - subagent.spawned   → toast(主 agent 派遣子任务)+ invalidate admin runtime
 *  - subagent.completed → invalidate admin runtime(主对话 UI 通过 conv 级 SSE 自动刷 ToolCard)
 *  - subagent.failed    → toast.error(error 上报)+ invalidate admin runtime
 *
 * 与 useTenantSharedEvents 并行(独立 EventSource · 后端 refCount 复用)。
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { subscribeUserStream } from '../../lib/sse';
import { toast } from '../../components/Toaster';

export function useSubagentEvents() {
  const qc = useQueryClient();
  const { t } = useTranslation();

  useEffect(() => {
    const unsub = subscribeUserStream({
      onEvent: (event) => {
        if (event.type === 'subagent.spawned') {
          toast.info(
            t('chat.subagent_spawned_toast', { task: event.task.slice(0, 50) }),
          );
          qc.invalidateQueries({ queryKey: ['admin', 'runtime-processes'] });
        } else if (event.type === 'subagent.completed') {
          qc.invalidateQueries({ queryKey: ['admin', 'runtime-processes'] });
        } else if (event.type === 'subagent.failed') {
          toast.error(t('chat.subagent_failed_toast', { error: event.error }));
          qc.invalidateQueries({ queryKey: ['admin', 'runtime-processes'] });
        }
      },
    });
    return unsub;
  }, [qc, t]);
}
