import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useTaskExecutions, type TaskExecutionStatus } from './use-tasks';

const STATUS_CLS: Record<TaskExecutionStatus, string> = {
  pending: 'bg-hairline-soft text-stone',
  running: 'bg-primary/10 text-primary',
  succeeded: 'bg-success-bg text-success-text',
  failed: 'bg-danger/10 text-danger',
  timeout: 'bg-danger/10 text-danger',
  aborted: 'bg-hairline-soft text-stone',
  skipped: 'bg-surface text-stone',
};

interface Props {
  taskId: string;
  taskName: string;
  onClose: () => void;
}

export function ExecutionHistoryDrawer({ taskId, taskName, onClose }: Props) {
  const { t } = useTranslation();
  const list = useTaskExecutions(taskId);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-[640px] max-w-[90vw] h-full bg-canvas border-l border-hairline flex flex-col">
        <div className="px-5 h-14 border-b border-hairline shrink-0 flex items-center justify-between">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">{t('tasks.history_title')}</h2>
            <p className="text-[11px] text-stone">{taskName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 h-8 rounded text-[13px] text-stone hover:bg-surface"
          >
            {t('tasks.history_close')}
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto">
          {list.isLoading && (
            <p className="px-5 py-4 text-[13px] text-stone">{t('tasks.history_loading')}</p>
          )}
          {list.error && (
            <p className="px-5 py-4 text-[13px] text-danger">
              {t('common.load_failed', { msg: (list.error as Error).message })}
            </p>
          )}
          {!list.isLoading && (list.data?.length ?? 0) === 0 && (
            <p className="px-5 py-8 text-center text-[13px] text-stone">
              {t('tasks.history_empty')}
            </p>
          )}
          {(list.data ?? []).map((exec) => {
            const cls = STATUS_CLS[exec.status as TaskExecutionStatus];
            return (
              <div
                key={exec.id}
                className="px-5 py-3 border-b border-hairline-soft hover:bg-surface-soft"
              >
                <div className="flex items-center gap-2 mb-1.5">
                  <span className={'inline-flex px-1.5 py-0.5 rounded-full text-[10px] ' + cls}>
                    {t(`tasks.history_status_${exec.status}`)}
                  </span>
                  <span className="text-[12px] text-stone">
                    {new Date(exec.startedAt).toLocaleString()}
                  </span>
                  {exec.durationMs !== null && (
                    <span className="text-[11px] text-muted">
                      ({(exec.durationMs / 1000).toFixed(1)}s)
                    </span>
                  )}
                </div>
                {exec.outputSummary && (
                  <p className="text-[13px] text-charcoal whitespace-pre-wrap break-words">
                    {exec.outputSummary}
                  </p>
                )}
                {exec.errorMessage && (
                  <p className="text-[12px] text-danger mt-1">{exec.errorMessage}</p>
                )}
                {exec.conversationId && (
                  <p className="text-[11px] mt-1">
                    <Link
                      to={`/workspace/private/chat?conversationId=${exec.conversationId}`}
                      className="text-primary hover:underline"
                    >
                      {t('tasks.history_jump_to_conv')}
                    </Link>
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
