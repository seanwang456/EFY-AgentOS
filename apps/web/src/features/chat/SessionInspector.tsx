import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useConversation } from './conversation-context';
import { runtimeStatusLabel } from './status-label';
import type { RuntimeHealthDto, RuntimeStatus } from '@efy/shared';

export function SessionInspector() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { id, detail, runtimeStatus, rename, messages } = useConversation();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingTitle) {
      setTitleDraft(detail?.title ?? '');
      setTimeout(() => titleInputRef.current?.select(), 0);
    }
  }, [editingTitle, detail?.title]);

  const submitRename = async () => {
    const v = titleDraft.trim();
    setEditingTitle(false);
    if (!v || v === detail?.title) return;
    await rename(v);
  };

  const health = useQuery({
    queryKey: ['runtime', 'health'],
    queryFn: () => api<RuntimeHealthDto>('/api/runtime/health'),
    refetchInterval: 15_000,
  });

  const del = useMutation({
    mutationFn: () =>
      api<{ deleted: boolean }>(`/api/conversations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['conversations', 'recent'] });
      window.location.assign('/workspace/private/chat');
    },
  });

  if (!detail || !id) {
    return <div className="p-4 text-xs text-ink-muted">{t('chat.inspector_no_conv')}</div>;
  }

  const sessionFileShort = detail.piSessionFile?.split('/').pop() ?? t('chat.inspector_session_unbound');

  let totalAiMs = 0;
  let totalTokens = 0;
  let totalCost = 0;
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    if (typeof m._durationMs === 'number') totalAiMs += m._durationMs;
    if (m._usage?.totalTokens) totalTokens += m._usage.totalTokens;
    if (m._usage?.costUsd) totalCost += m._usage.costUsd;
  }
  const wallClockMs = Date.now() - new Date(detail.createdAt).getTime();

  return (
    <div className="h-full flex flex-col">
      <div className="p-4 space-y-4">
        <section className="rounded-xl border border-hairline bg-canvas p-4">
          <h3 className="text-[11px] font-semibold text-stone uppercase tracking-wider mb-2.5">
            {t('chat.inspector_current_session')}
          </h3>
          {editingTitle ? (
            <input
              ref={titleInputRef}
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => void submitRename()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void submitRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditingTitle(false);
                }
              }}
              maxLength={200}
              className="w-full text-[14px] font-semibold border border-ink rounded-md px-2 py-1 outline-none"
            />
          ) : (
            <button
              onClick={() => setEditingTitle(true)}
              title={t('chat.inspector_rename_title')}
              className="w-full text-left text-[14px] font-semibold truncate hover:bg-surface rounded-md px-2 py-1 -mx-2 transition-colors text-ink"
            >
              {detail.title}
              <span className="ml-1.5 text-stone text-[11px] align-middle">✎</span>
            </button>
          )}
          <dl className="mt-3 space-y-2 text-[12px]">
            <Field label={t('chat.inspector_field_created')}>{formatTime(detail.createdAt)}</Field>
            <Field label={t('chat.inspector_field_msgs')}>{detail.messageCount}</Field>
            <Field label={t('chat.inspector_field_status')}>
              <StatusBadge status={runtimeStatus} />
            </Field>
            <Field label={t('chat.inspector_field_ai_work')}>{formatDuration(totalAiMs)}</Field>
            <Field label={t('chat.inspector_field_wallclock')}>{formatDuration(wallClockMs)}</Field>
            <Field label={t('chat.inspector_field_tokens')}>
              {totalTokens > 0 ? totalTokens.toLocaleString() : '—'}
            </Field>
            {totalCost > 0 && (
              <Field label={t('chat.inspector_field_cost')}>${totalCost.toFixed(4)}</Field>
            )}
            <Field label={t('chat.inspector_field_session_file')} title={detail.piSessionFile ?? ''}>
              <code className="text-[10px] bg-surface px-1.5 py-0.5 rounded text-charcoal">
                {sessionFileShort}
              </code>
            </Field>
          </dl>
        </section>

        <section className="rounded-xl border border-hairline bg-canvas p-4">
          <h3 className="text-[11px] font-semibold text-stone uppercase tracking-wider mb-2.5">
            {t('chat.inspector_cwd_title')}
          </h3>
          <code className="text-[11px] text-slate break-all bg-surface rounded-md px-2 py-1.5 block">
            {detail.cwd}
          </code>
        </section>

        <section className="space-y-2">
          {confirmDelete ? (
            <div className="rounded-xl border border-danger/40 bg-canvas p-3 text-[12px]">
              <p className="text-danger mb-2.5">{t('chat.inspector_delete_confirm')}</p>
              <div className="flex gap-2">
                <button
                  onClick={() => del.mutate()}
                  disabled={del.isPending}
                  className="flex-1 h-8 rounded-full bg-danger text-canvas text-[12px] font-semibold disabled:opacity-50 hover:opacity-90"
                >
                  {del.isPending ? t('chat.inspector_delete_pending') : t('chat.inspector_delete_confirm_btn')}
                </button>
                <button
                  onClick={() => setConfirmDelete(false)}
                  className="flex-1 h-8 rounded-full border border-hairline bg-canvas text-[12px] font-medium hover:bg-surface"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => setConfirmDelete(true)}
              className="w-full h-9 rounded-full border border-hairline text-charcoal hover:text-danger hover:border-danger hover:bg-canvas text-[13px] font-medium transition-colors"
            >
              {t('chat.inspector_delete_btn')}
            </button>
          )}
        </section>
      </div>

      <div className="mt-auto p-4 border-t border-hairline-soft text-[11px] text-stone">
        <p>
          {t('chat.inspector_pi_runtime')}{' '}
          <code className="text-[10px] bg-surface px-1 py-0.5 rounded text-charcoal">
            {health.data?.version ?? '–'}
          </code>
        </p>
        <p className="mt-1">{t('chat.inspector_active_session', { n: health.data?.activeSessionCount ?? '–' })}</p>
      </div>
    </div>
  );
}

function Field({
  label,
  children,
  title,
}: {
  label: string;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-2" title={title}>
      <dt className="text-stone shrink-0">{label}</dt>
      <dd className="text-ink truncate text-right">{children}</dd>
    </div>
  );
}

function StatusBadge({ status }: { status: RuntimeStatus }) {
  const cls =
    status === 'streaming'
      ? 'bg-coral/10 text-coral'
      : status === 'error'
        ? 'bg-danger/10 text-danger'
        : status === 'stopped'
          ? 'bg-surface text-stone'
          : 'bg-success-bg text-success-text';
  return (
    <span
      className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold ${cls}`}
      title={status}
    >
      {runtimeStatusLabel(status)}
    </span>
  );
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDuration(ms: number): string {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m}m${s.toString().padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${h}h${mm.toString().padStart(2, '0')}m`;
}
