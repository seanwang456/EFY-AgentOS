import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import {
  extractApiMessage,
  useCreateTask,
  useUpdateTask,
  type ConversationMode,
  type CreateTaskInput,
  type ScheduledTaskDto,
  type ThinkingLevel,
} from './use-tasks';

const FREQUENCY_PRESETS = [
  { key: 'daily', labelKey: 'tasks.freq_daily' },
  { key: 'hourly', labelKey: 'tasks.freq_hourly' },
  { key: 'weekly', labelKey: 'tasks.freq_weekly' },
  { key: 'monthly', labelKey: 'tasks.freq_monthly' },
  { key: 'once', labelKey: 'tasks.freq_once' },
  { key: 'custom', labelKey: 'tasks.freq_custom' },
] as const;

type FrequencyKey = (typeof FREQUENCY_PRESETS)[number]['key'];

const WEEKDAY_KEYS = [
  'tasks.weekday_sun',
  'tasks.weekday_mon',
  'tasks.weekday_tue',
  'tasks.weekday_wed',
  'tasks.weekday_thu',
  'tasks.weekday_fri',
  'tasks.weekday_sat',
] as const;

const THINKING_KEYS: ReadonlyArray<{ key: ThinkingLevel; labelKey: string }> = [
  { key: 'off', labelKey: 'tasks.thinking_off' },
  { key: 'low', labelKey: 'tasks.thinking_low' },
  { key: 'medium', labelKey: 'tasks.thinking_medium' },
  { key: 'high', labelKey: 'tasks.thinking_high' },
];

interface MiniConv {
  id: string;
  title: string;
  status: string;
  workspaceId: string;
}

interface Props {
  mode: 'create' | 'edit';
  workspaceId: string;
  existing?: ScheduledTaskDto;
  onClose: () => void;
  onSaved: () => void;
}

interface ParsedSchedule {
  freq: FrequencyKey;
  hour: number;
  minute: number;
  weekday: number; // 0=Sun ... 6=Sat
  dayOfMonth: number; // 1-28
  customCron: string;
}

const DEFAULT_SCHEDULE: ParsedSchedule = {
  freq: 'daily',
  hour: 9,
  minute: 0,
  weekday: 1,
  dayOfMonth: 1,
  customCron: '0 9 * * *',
};

/** 把已有 cron 表达式反填到 builder 字段;无法识别则落到 custom 高级模式。 */
function parseSchedule(cron: string | undefined): ParsedSchedule {
  if (!cron) return DEFAULT_SCHEDULE;
  if (cron === '@once') return { ...DEFAULT_SCHEDULE, freq: 'once' };
  let exp = cron.trim();
  if (exp === '@daily') exp = '0 0 * * *';
  else if (exp === '@hourly') exp = '0 * * * *';
  else if (exp === '@weekly') exp = '0 0 * * 0';
  else if (exp === '@monthly') exp = '0 0 1 * *';

  // hourly: M * * * *
  let m = exp.match(/^(\d{1,2}) \* \* \* \*$/);
  if (m) return { ...DEFAULT_SCHEDULE, freq: 'hourly', minute: clamp(+m[1]!, 0, 59), customCron: cron };
  // daily: M H * * *
  m = exp.match(/^(\d{1,2}) (\d{1,2}) \* \* \*$/);
  if (m) return { ...DEFAULT_SCHEDULE, freq: 'daily', minute: clamp(+m[1]!, 0, 59), hour: clamp(+m[2]!, 0, 23), customCron: cron };
  // weekly: M H * * D
  m = exp.match(/^(\d{1,2}) (\d{1,2}) \* \* (\d)$/);
  if (m) return { ...DEFAULT_SCHEDULE, freq: 'weekly', minute: clamp(+m[1]!, 0, 59), hour: clamp(+m[2]!, 0, 23), weekday: clamp(+m[3]!, 0, 6), customCron: cron };
  // monthly: M H D * *
  m = exp.match(/^(\d{1,2}) (\d{1,2}) (\d{1,2}) \* \*$/);
  if (m) return { ...DEFAULT_SCHEDULE, freq: 'monthly', minute: clamp(+m[1]!, 0, 59), hour: clamp(+m[2]!, 0, 23), dayOfMonth: clamp(+m[3]!, 1, 28), customCron: cron };
  return { ...DEFAULT_SCHEDULE, freq: 'custom', customCron: cron };
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Number.isFinite(n) ? n : min));
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function TaskEditorModal({ mode, workspaceId, existing, onClose, onSaved }: Props) {
  const { t } = useTranslation();
  const create = useCreateTask();
  const update = useUpdateTask();
  const isEdit = mode === 'edit';

  const [name, setName] = useState(existing?.name ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const initialSchedule = useMemo(() => parseSchedule(existing?.cronExpression), [existing?.cronExpression]);
  const [frequency, setFrequency] = useState<FrequencyKey>(initialSchedule.freq);
  const [hour, setHour] = useState(initialSchedule.hour);
  const [minute, setMinute] = useState(initialSchedule.minute);
  const [weekday, setWeekday] = useState(initialSchedule.weekday);
  const [dayOfMonth, setDayOfMonth] = useState(initialSchedule.dayOfMonth);
  const [customCron, setCustomCron] = useState(initialSchedule.customCron);
  const [scheduledAt, setScheduledAt] = useState(
    existing?.scheduledAt ? toLocalDatetime(existing.scheduledAt) : defaultFutureDatetime(),
  );
  const [timezone, setTimezone] = useState(
    existing?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC',
  );
  const [promptTemplate, setPromptTemplate] = useState(existing?.promptTemplate ?? '');
  const [conversationMode, setConversationMode] = useState<ConversationMode>(
    existing?.conversationMode ?? 'new',
  );
  const [continueConvId, setContinueConvId] = useState<string>(existing?.continueConvId ?? '');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>(
    existing?.thinkingLevel ?? 'medium',
  );
  const [maxConcurrency, setMaxConcurrency] = useState(existing?.maxConcurrency ?? 1);
  const [retryAttempts, setRetryAttempts] = useState(existing?.retryAttempts ?? 0);
  const [autoArchiveAfterRun, setAutoArchiveAfterRun] = useState(
    existing?.autoArchiveAfterRun ?? false,
  );
  const [enabled, setEnabled] = useState(existing?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);

  const convsQuery = useQuery<{ items: MiniConv[] }>({
    queryKey: ['conversations', 'active', workspaceId],
    queryFn: () =>
      api<{ items: MiniConv[] }>(`/api/conversations?status=active&limit=50`),
    enabled: conversationMode === 'continue',
    staleTime: 10_000,
  });

  useEffect(() => {
    if (conversationMode === 'continue' && autoArchiveAfterRun) setAutoArchiveAfterRun(false);
  }, [conversationMode, autoArchiveAfterRun]);

  const effectiveCron = useMemo(() => {
    switch (frequency) {
      case 'once':
        return '@once';
      case 'hourly':
        return `${minute} * * * *`;
      case 'daily':
        return `${minute} ${hour} * * *`;
      case 'weekly':
        return `${minute} ${hour} * * ${weekday}`;
      case 'monthly':
        return `${minute} ${hour} ${dayOfMonth} * *`;
      case 'custom':
        return customCron.trim();
    }
  }, [frequency, hour, minute, weekday, dayOfMonth, customCron]);

  const timeStr = `${pad2(hour)}:${pad2(minute)}`;
  const onTimeChange = (v: string) => {
    const [h, m] = v.split(':');
    if (h) setHour(clamp(parseInt(h, 10), 0, 23));
    if (m) setMinute(clamp(parseInt(m, 10), 0, 59));
  };

  const onSave = async () => {
    setError(null);
    if (!name.trim() || name.length > 200) return setError(t('tasks.err_name'));
    if (!promptTemplate.trim() || promptTemplate.length > 8000)
      return setError(t('tasks.err_prompt'));
    if (frequency === 'once' && !scheduledAt) return setError(t('tasks.err_scheduled_required'));
    if (frequency === 'custom' && !customCron.trim()) return setError(t('tasks.err_custom_cron_required'));
    if (conversationMode === 'continue' && !continueConvId)
      return setError(t('tasks.err_continue_required'));

    const payload: CreateTaskInput = {
      workspaceId,
      name: name.trim(),
      description: description.trim() || undefined,
      cronExpression: effectiveCron,
      scheduledAt: frequency === 'once' ? new Date(scheduledAt).toISOString() : null,
      promptTemplate: promptTemplate.trim(),
      conversationMode,
      continueConvId: conversationMode === 'continue' ? continueConvId : null,
      thinkingLevel,
      timezone,
      enabled,
      maxConcurrency,
      retryAttempts,
      autoArchiveAfterRun: conversationMode === 'new' ? autoArchiveAfterRun : false,
    };

    try {
      if (isEdit && existing) {
        await update.mutateAsync({ id: existing.id, patch: payload });
      } else {
        await create.mutateAsync(payload);
      }
      onSaved();
    } catch (err) {
      setError(extractApiMessage(err) ?? t('tasks.err_save_fail'));
    }
  };

  const isPending = create.isPending || update.isPending;
  const showScheduledAt = frequency === 'once';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full max-w-[820px] max-h-[92vh] bg-canvas rounded-lg border border-hairline shadow-xl flex flex-col">
        <div className="px-5 h-12 border-b border-hairline shrink-0 flex items-center">
          <h2 className="text-[14px] font-semibold text-ink">
            {isEdit ? t('tasks.editor_edit_title') : t('tasks.editor_create_title')}
          </h2>
        </div>

        {error && (
          <div className="px-5 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
            {error}
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
          <Field label={t('tasks.field_name')}>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('tasks.field_name_placeholder')}
              className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
            />
          </Field>

          <Field label={t('tasks.field_description')}>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className="w-full px-3 py-2 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary resize-y"
            />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label={t('tasks.field_frequency')}>
              <select
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as FrequencyKey)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              >
                {FREQUENCY_PRESETS.map((p) => (
                  <option key={p.key} value={p.key}>
                    {t(p.labelKey)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('tasks.field_timezone')}>
              <input
                type="text"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder={t('tasks.field_timezone_placeholder')}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              />
            </Field>
          </div>

          {frequency === 'daily' && (
            <Field label={t('tasks.field_at_time')}>
              <input
                type="time"
                value={timeStr}
                onChange={(e) => onTimeChange(e.target.value)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              />
            </Field>
          )}

          {frequency === 'hourly' && (
            <Field label={t('tasks.field_hourly_minute')}>
              <input
                type="number"
                min={0}
                max={59}
                value={minute}
                onChange={(e) => setMinute(clamp(parseInt(e.target.value, 10), 0, 59))}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              />
            </Field>
          )}

          {frequency === 'weekly' && (
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('tasks.field_weekday')}>
                <select
                  value={weekday}
                  onChange={(e) => setWeekday(clamp(parseInt(e.target.value, 10), 0, 6))}
                  className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
                >
                  {WEEKDAY_KEYS.map((k, i) => (
                    <option key={k} value={i}>
                      {t(k)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t('tasks.field_at_time')}>
                <input
                  type="time"
                  value={timeStr}
                  onChange={(e) => onTimeChange(e.target.value)}
                  className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
                />
              </Field>
            </div>
          )}

          {frequency === 'monthly' && (
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('tasks.field_day_of_month')}>
                <input
                  type="number"
                  min={1}
                  max={28}
                  value={dayOfMonth}
                  onChange={(e) => setDayOfMonth(clamp(parseInt(e.target.value, 10), 1, 28))}
                  className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
                />
              </Field>
              <Field label={t('tasks.field_at_time')}>
                <input
                  type="time"
                  value={timeStr}
                  onChange={(e) => onTimeChange(e.target.value)}
                  className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
                />
              </Field>
            </div>
          )}

          {frequency === 'custom' && (
            <Field label={t('tasks.field_cron')}>
              <input
                type="text"
                value={customCron}
                onChange={(e) => setCustomCron(e.target.value)}
                placeholder={t('tasks.field_cron_placeholder')}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas font-mono text-[13px] text-ink focus:outline-none focus:border-primary"
              />
              <p className="text-[11px] text-muted mt-1">{t('tasks.field_cron_hint')}</p>
            </Field>
          )}

          {showScheduledAt && (
            <Field label={t('tasks.field_scheduled_at')}>
              <input
                type="datetime-local"
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              />
            </Field>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label={t('tasks.field_conv_mode')}>
              <select
                value={conversationMode}
                onChange={(e) => setConversationMode(e.target.value as ConversationMode)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              >
                <option value="new">{t('tasks.field_conv_mode_new')}</option>
                <option value="continue">{t('tasks.field_conv_mode_continue')}</option>
              </select>
            </Field>
            <Field label={t('tasks.field_thinking_level')}>
              <select
                value={thinkingLevel}
                onChange={(e) => setThinkingLevel(e.target.value as ThinkingLevel)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              >
                {THINKING_KEYS.map((o) => (
                  <option key={o.key} value={o.key}>
                    {t(o.labelKey)}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          {conversationMode === 'continue' && (
            <Field label={t('tasks.field_continue_conv')}>
              <select
                value={continueConvId}
                onChange={(e) => setContinueConvId(e.target.value)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              >
                <option value="">{t('tasks.field_continue_placeholder')}</option>
                {(convsQuery.data?.items ?? [])
                  .filter((c) => c.workspaceId === workspaceId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title || t('tasks.field_conv_untitled')}
                    </option>
                  ))}
              </select>
              {convsQuery.isLoading && (
                <p className="text-[11px] text-muted mt-1">{t('tasks.field_continue_loading')}</p>
              )}
            </Field>
          )}

          <Field
            label={t('tasks.field_prompt')}
            info={
              <PromptVarsTooltipContent
                title={t('tasks.prompt_vars_title')}
                rows={[
                  ['{{date}}', t('tasks.var_date_desc')],
                  ['{{datetime}}', t('tasks.var_datetime_desc')],
                  ['{{user}}', t('tasks.var_user_desc')],
                  ['{{workspace}}', t('tasks.var_workspace_desc')],
                  ['{{lastResult}}', t('tasks.var_last_result_desc')],
                ]}
              />
            }
            infoAria={t('tasks.info_aria')}
          >
            <textarea
              value={promptTemplate}
              onChange={(e) => setPromptTemplate(e.target.value)}
              rows={6}
              placeholder={t('tasks.field_prompt_placeholder')}
              className="w-full px-3 py-2 rounded border border-hairline bg-canvas font-mono text-[12px] text-ink focus:outline-none focus:border-primary resize-y"
            />
            <p className="text-[11px] text-muted mt-1">
              {t('tasks.field_prompt_hint', { count: promptTemplate.length })}
            </p>
          </Field>

          <div className="grid grid-cols-3 gap-3">
            <Field label={t('tasks.field_max_concurrency')}>
              <input
                type="number"
                min={1}
                max={50}
                value={maxConcurrency}
                onChange={(e) => setMaxConcurrency(Number(e.target.value) || 1)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              />
            </Field>
            <Field label={t('tasks.field_retry_attempts')}>
              <input
                type="number"
                min={0}
                max={10}
                value={retryAttempts}
                onChange={(e) => setRetryAttempts(Number(e.target.value) || 0)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              />
            </Field>
            <Field label={t('tasks.field_enabled')}>
              <label className="inline-flex items-center h-9 gap-2 text-[13px] text-charcoal cursor-pointer">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="accent-primary"
                />
                <span>{t('tasks.field_enabled_caption')}</span>
              </label>
            </Field>
          </div>

          {conversationMode === 'new' && (
            <Field label={t('tasks.field_auto_archive')}>
              <label className="inline-flex items-center gap-2 text-[13px] text-charcoal cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoArchiveAfterRun}
                  onChange={(e) => setAutoArchiveAfterRun(e.target.checked)}
                  className="accent-primary"
                />
                <span>{t('tasks.field_auto_archive_caption')}</span>
              </label>
            </Field>
          )}
        </div>

        <div className="px-5 h-14 border-t border-hairline shrink-0 flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted">
            {t('tasks.footer_effective_cron')} <code className="text-charcoal">{effectiveCron || t('tasks.footer_unknown_cron')}</code>
            {timezone && ` ${t('tasks.footer_tz_prefix')}${timezone}`}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isPending}
              className="px-3 h-8 rounded text-[13px] text-charcoal hover:bg-surface disabled:text-muted"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={onSave}
              disabled={isPending}
              className="px-4 h-8 rounded bg-primary text-canvas text-[13px] font-medium hover:bg-primary/90 disabled:bg-muted"
            >
              {isPending ? t('tasks.save_pending') : isEdit ? t('tasks.save_edit') : t('tasks.save_create')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Field({
  label,
  children,
  info,
  infoAria,
}: {
  label: string;
  children: ReactNode;
  info?: ReactNode;
  infoAria?: string;
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5 mb-1.5">
        <label className="block text-[11px] text-stone font-medium uppercase tracking-wider">
          {label}
        </label>
        {info && <InfoIcon ariaLabel={infoAria ?? 'info'}>{info}</InfoIcon>}
      </div>
      {children}
    </div>
  );
}

function InfoIcon({ children, ariaLabel }: { children: ReactNode; ariaLabel: string }) {
  return (
    <span className="relative inline-flex items-center group align-middle">
      <button
        type="button"
        className="text-stone hover:text-ink focus:outline-none focus:text-ink"
        aria-label={ariaLabel}
      >
        <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true">
          <circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" strokeWidth="1.1" />
          <rect x="6.4" y="6" width="1.2" height="4" rx="0.3" fill="currentColor" />
          <circle cx="7" cy="4.3" r="0.7" fill="currentColor" />
        </svg>
      </button>
      <span
        role="tooltip"
        className="absolute hidden group-hover:block group-focus-within:block top-full left-0 mt-1.5 px-3 py-2 rounded-md bg-ink text-canvas text-[11px] z-30 w-72 whitespace-normal shadow-soft pointer-events-none"
      >
        {children}
      </span>
    </span>
  );
}

function PromptVarsTooltipContent({
  title,
  rows,
}: {
  title: string;
  rows: ReadonlyArray<readonly [string, string]>;
}) {
  return (
    <div>
      <div className="font-semibold mb-1.5">{title}</div>
      <dl className="space-y-1">
        {rows.map(([name, desc]) => (
          <div key={name} className="flex gap-1.5">
            <dt className="font-mono text-canvas/90 whitespace-nowrap">{name}</dt>
            <dd className="text-canvas/80">— {desc}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function defaultFutureDatetime(): string {
  const d = new Date(Date.now() + 10 * 60 * 1000);
  return toLocalDatetime(d.toISOString());
}

function toLocalDatetime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
