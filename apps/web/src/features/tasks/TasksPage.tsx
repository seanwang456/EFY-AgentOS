import { useMemo, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../lib/me';
import {
  extractApiMessage,
  useDeleteTask,
  useRunNowTask,
  useTasksList,
  useToggleTask,
  type ScheduledTaskDto,
} from './use-tasks';
import { TaskEditorModal } from './TaskEditorModal';
import { ExecutionHistoryDrawer } from './ExecutionHistoryDrawer';

type FilterKey = 'all' | 'enabled' | 'disabled';

const FILTER_KEYS: ReadonlyArray<{ key: FilterKey; labelKey: string }> = [
  { key: 'all', labelKey: 'tasks.filter_all' },
  { key: 'enabled', labelKey: 'tasks.filter_enabled' },
  { key: 'disabled', labelKey: 'tasks.filter_disabled' },
];

type EditorState =
  | { kind: 'closed' }
  | { kind: 'create' }
  | { kind: 'edit'; task: ScheduledTaskDto };

export function TasksPage() {
  const { t } = useTranslation();
  const me = useMe();
  const currentWs = me.data?.workspaces[0];
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const filter = (searchParams.get('filter') as FilterKey | null) ?? 'all';

  const enabledFilter = filter === 'enabled' ? true : filter === 'disabled' ? false : undefined;
  const list = useTasksList(currentWs?.id, enabledFilter);
  const toggle = useToggleTask();
  const runNow = useRunNowTask();
  const del = useDeleteTask();

  const [editor, setEditor] = useState<EditorState>({ kind: 'closed' });
  const [historyTaskId, setHistoryTaskId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const switchFilter = (next: FilterKey) => {
    const sp = new URLSearchParams(searchParams);
    if (next === 'all') sp.delete('filter');
    else sp.set('filter', next);
    setSearchParams(sp, { replace: true });
  };

  const tasks = list.data ?? [];
  const canWrite = currentWs?.role !== 'viewer';
  const activeCount = useMemo(() => tasks.filter((tk) => tk.enabled).length, [tasks]);
  const historyTask = useMemo(
    () => tasks.find((tk) => tk.id === historyTaskId) ?? null,
    [tasks, historyTaskId],
  );

  if (me.isLoading) {
    return <p className="px-6 py-4 text-[13px] text-stone">{t('common.loading')}</p>;
  }
  if (!currentWs) {
    return <p className="px-6 py-4 text-[13px] text-danger">{t('tasks.no_workspace')}</p>;
  }

  const onToggle = async (tk: ScheduledTaskDto) => {
    setError(null);
    try {
      await toggle.mutateAsync({ id: tk.id, enabled: !tk.enabled });
    } catch (err) {
      setError(extractApiMessage(err) ?? t('tasks.err_toggle_fail'));
    }
  };

  const onRunNow = async (tk: ScheduledTaskDto) => {
    setError(null);
    setInfo(null);
    try {
      const result = await runNow.mutateAsync({ id: tk.id, inline: true });
      if ('inline' in result) {
        // inline 模式:后端只 create 了 conv,prompt 由前端 sendMessage 触发(让 SSE 在
        // Pi 启动前已订阅,实时事件不会丢)。
        sessionStorage.setItem(
          `efy:pendingPrompt:${result.conversationId}`,
          result.prompt,
        );
        navigate(`/workspace/private/chat?conversationId=${result.conversationId}`);
      } else {
        // worker 路径兜底(理论上 inline=true 不会走到这里)
        setHistoryTaskId(tk.id);
        setInfo(t('tasks.run_now_dispatched', { name: tk.name }));
        window.setTimeout(() => setInfo(null), 5_000);
      }
    } catch (err) {
      setError(extractApiMessage(err) ?? t('tasks.err_run_fail'));
    }
  };

  const onDelete = async (id: string) => {
    setError(null);
    try {
      await del.mutateAsync(id);
      setConfirmDelete(null);
    } catch (err) {
      setError(extractApiMessage(err) ?? t('tasks.err_delete_fail'));
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">
          {t('tasks.page_title', { ws: currentWs.name })}
        </h1>
        <span className="text-[12px] text-stone">
          {t('tasks.count_summary', { total: tasks.length, active: activeCount })}
        </span>
        <span className="ml-auto px-2 py-0.5 rounded-full text-[11px] bg-hairline-soft text-stone">
          {t('tasks.role_tag', { role: currentWs.role })}
        </span>
      </div>

      <div className="px-6 py-3 border-b border-hairline-soft flex items-center gap-2">
        {FILTER_KEYS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => switchFilter(f.key)}
            className={
              'h-8 px-3 rounded-md text-[13px] transition-colors ' +
              (filter === f.key
                ? 'bg-ink text-canvas'
                : 'text-stone hover:bg-surface-soft hover:text-ink')
            }
          >
            {t(f.labelKey)}
          </button>
        ))}
        <div className="ml-auto">
          {canWrite && (
            <button
              type="button"
              onClick={() => setEditor({ kind: 'create' })}
              className="h-8 px-3 rounded-md bg-primary text-canvas text-[12px] font-medium hover:bg-primary/90"
            >
              {t('tasks.new_btn')}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="px-6 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
          {error}
        </div>
      )}
      {info && (
        <div className="px-6 py-2 text-[12px] text-success-text bg-success-bg border-b border-success-text/20">
          {info}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        {list.isLoading && <p className="px-6 py-4 text-[13px] text-stone">{t('common.loading')}</p>}
        {list.error && (
          <p className="px-6 py-4 text-[13px] text-danger">
            {t('common.load_failed', { msg: (list.error as Error).message })}
          </p>
        )}
        {!list.isLoading && tasks.length === 0 && (
          <div className="px-6 py-8 text-center">
            <p className="text-[13px] text-stone">{t('tasks.empty_text')}</p>
            {canWrite && (
              <p className="text-[12px] text-muted mt-1">{t('tasks.empty_hint')}</p>
            )}
          </div>
        )}

        <div className="px-6 py-3 space-y-2">
          {tasks.map((tk) => (
            <TaskCard
              key={tk.id}
              task={tk}
              canWrite={canWrite}
              busy={runNow.isPending || toggle.isPending}
              confirmDelete={confirmDelete === tk.id}
              onEdit={() => setEditor({ kind: 'edit', task: tk })}
              onToggle={() => onToggle(tk)}
              onRunNow={() => onRunNow(tk)}
              onShowHistory={() => setHistoryTaskId(tk.id)}
              onDeleteRequest={() => setConfirmDelete(tk.id)}
              onDeleteConfirm={() => onDelete(tk.id)}
              onDeleteCancel={() => setConfirmDelete(null)}
            />
          ))}
        </div>
      </div>

      {editor.kind !== 'closed' && (
        <TaskEditorModal
          mode={editor.kind}
          workspaceId={currentWs.id}
          existing={editor.kind === 'edit' ? editor.task : undefined}
          onClose={() => setEditor({ kind: 'closed' })}
          onSaved={() => setEditor({ kind: 'closed' })}
        />
      )}

      {historyTaskId && historyTask && (
        <ExecutionHistoryDrawer
          taskId={historyTaskId}
          taskName={historyTask.name}
          onClose={() => setHistoryTaskId(null)}
        />
      )}
    </div>
  );
}

interface CardProps {
  task: ScheduledTaskDto;
  canWrite: boolean;
  busy: boolean;
  confirmDelete: boolean;
  onEdit: () => void;
  onToggle: () => void;
  onRunNow: () => void;
  onShowHistory: () => void;
  onDeleteRequest: () => void;
  onDeleteConfirm: () => void;
  onDeleteCancel: () => void;
}

function TaskCard(props: CardProps) {
  const { t } = useTranslation();
  const { task: tk, canWrite, busy, confirmDelete } = props;
  return (
    <div className="border border-hairline rounded-lg p-4 bg-canvas hover:border-hairline-soft transition-colors">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[14px] font-medium text-ink truncate">{tk.name}</span>
            <span
              className={
                'inline-flex px-1.5 py-0.5 rounded-full text-[10px] ' +
                (tk.enabled
                  ? 'bg-success-bg text-success-text'
                  : 'bg-hairline-soft text-stone')
              }
            >
              {tk.enabled ? t('tasks.card_status_enabled') : t('tasks.card_status_disabled')}
            </span>
            <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] bg-surface text-charcoal border border-hairline">
              {tk.conversationMode === 'new' ? t('tasks.card_mode_new') : t('tasks.card_mode_continue')}
            </span>
            {tk.autoArchiveAfterRun && (
              <span
                title={t('tasks.card_auto_archive_tip')}
                className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] bg-primary/10 text-primary"
              >
                auto-archive
              </span>
            )}
          </div>
          <div className="text-[12px] text-stone space-x-2">
            <code className="text-charcoal">{tk.cronExpression}</code>
            <span>·</span>
            <span>{tk.timezone}</span>
            {tk.scheduledAt && (
              <>
                <span>·</span>
                <span>{t('tasks.card_scheduled_at', { date: new Date(tk.scheduledAt).toLocaleString() })}</span>
              </>
            )}
          </div>
          {tk.description && (
            <p className="text-[12px] text-stone mt-1 line-clamp-2">{tk.description}</p>
          )}
          <div className="text-[11px] text-muted mt-1.5 space-x-3">
            {tk.nextRunAt && <span>{t('tasks.card_next_run', { date: new Date(tk.nextRunAt).toLocaleString() })}</span>}
            {tk.lastRunAt && <span>{t('tasks.card_last_run', { date: new Date(tk.lastRunAt).toLocaleString() })}</span>}
            <span>{t('tasks.card_concurrency_le', { n: tk.maxConcurrency })}</span>
            {tk.retryAttempts > 0 && <span>{t('tasks.card_retry_n', { n: tk.retryAttempts })}</span>}
          </div>
        </div>

        <div className="shrink-0 flex flex-col items-end gap-1.5 text-[12px]">
          {confirmDelete ? (
            <div className="inline-flex items-center gap-1">
              <span className="text-[11px] text-stone">{t('tasks.card_confirm_delete_label')}</span>
              <button
                type="button"
                onClick={props.onDeleteConfirm}
                className="px-2 py-1 rounded text-danger hover:bg-danger/10"
              >
                {t('common.confirm')}
              </button>
              <button
                type="button"
                onClick={props.onDeleteCancel}
                className="px-2 py-1 rounded text-stone hover:bg-surface"
              >
                {t('common.cancel')}
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1">
              {canWrite && (
                <button
                  type="button"
                  onClick={props.onRunNow}
                  disabled={busy || !tk.enabled}
                  title={!tk.enabled ? t('tasks.run_now_disabled_tip') : undefined}
                  className="px-2 py-1 rounded text-stone hover:bg-surface hover:text-ink disabled:text-muted disabled:hover:bg-transparent"
                >
                  {t('tasks.card_action_run')}
                </button>
              )}
              <button
                type="button"
                onClick={props.onShowHistory}
                className="px-2 py-1 rounded text-stone hover:bg-surface hover:text-ink"
              >
                {t('tasks.card_action_history')}
              </button>
              {canWrite && (
                <>
                  <button
                    type="button"
                    onClick={props.onEdit}
                    className="px-2 py-1 rounded text-stone hover:bg-surface hover:text-ink"
                  >
                    {t('tasks.card_action_edit')}
                  </button>
                  <button
                    type="button"
                    onClick={props.onToggle}
                    disabled={busy}
                    className="px-2 py-1 rounded text-stone hover:bg-surface hover:text-ink disabled:text-muted"
                  >
                    {tk.enabled ? t('tasks.card_action_disable') : t('tasks.card_action_enable')}
                  </button>
                  <button
                    type="button"
                    onClick={props.onDeleteRequest}
                    className="px-2 py-1 rounded text-stone hover:bg-danger/10 hover:text-danger"
                  >
                    {t('tasks.card_action_delete')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
