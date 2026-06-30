import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMe } from '../../lib/me';
import { useTasksList, useCreateTask } from '../tasks/use-tasks';
import { extractApiMessage } from '../runtime-config/use-runtime-config';

/**
 * v0.2 M13 PR4 · docs/v0.2/20-memory.md §9.5 · /calendar 月历视图
 *
 * 显示当前 workspace 的:
 *  - 普通 ScheduledTask(cronExpression != '@calendar' · 灰 dot)
 *  - 日历事件 ScheduledTask(cronExpression == '@calendar' · 蓝 dot · enabled=false 不真跑)
 *
 * 手动添加日历事件(workspace owner / member · viewer 后端 403 · 前端按钮 disable)。
 */

function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
function addMonths(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + n, 1);
}
function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

interface CalendarCell {
  date: Date;
  inMonth: boolean;
}

function buildMonthGrid(monthStart: Date): CalendarCell[] {
  // 6 周 × 7 天 = 42 cell · 从月首所在周的周一起
  const firstDay = monthStart.getDay(); // 0=Sun
  const startOffset = firstDay === 0 ? 6 : firstDay - 1; // 让周一是首列
  const start = new Date(monthStart);
  start.setDate(monthStart.getDate() - startOffset);
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    cells.push({ date: d, inMonth: d.getMonth() === monthStart.getMonth() });
  }
  return cells;
}

function formatMonthLabel(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function dateAtMidnight(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function CalendarPage() {
  const { t } = useTranslation();
  const me = useMe();
  const myWorkspaces = me.data?.workspaces ?? [];
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>('');
  const workspaceId = activeWorkspaceId || myWorkspaces[0]?.id || '';
  const activeWs = myWorkspaces.find((w) => w.id === workspaceId);
  const canWrite = activeWs ? activeWs.role !== 'viewer' : false;

  const [monthStart, setMonthStart] = useState<Date>(startOfMonth(new Date()));
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [showCreate, setShowCreate] = useState(false);

  const tasks = useTasksList(workspaceId);
  const grid = useMemo(() => buildMonthGrid(monthStart), [monthStart]);

  // 按日聚合 task(支持 @calendar.scheduledAt 与普通任务.nextRunAt)
  const byDay = useMemo(() => {
    const map = new Map<
      number,
      Array<{
        id: string;
        name: string;
        time: Date;
        isCalendar: boolean;
        description: string | null;
      }>
    >();
    for (const task of tasks.data ?? []) {
      const isCalendar = task.cronExpression === '@calendar';
      const isOnce = task.cronExpression === '@once';
      // 周期 cron(*/N / 0 9 * * * / @daily 等)是后台自动化,不属于用户日程,
      // 跟 EventContextService 注入策略保持一致:日历视图只显示用户主动安排的事件。
      if (!isCalendar && !isOnce) continue;
      const timeIso = isCalendar ? task.scheduledAt : task.scheduledAt ?? task.nextRunAt;
      if (!timeIso) continue;
      const time = new Date(timeIso);
      const key = dateAtMidnight(time);
      const list = map.get(key) ?? [];
      list.push({
        id: task.id,
        name: task.name,
        time,
        isCalendar,
        description: task.description,
      });
      map.set(key, list);
    }
    // 同日多事件按 time 升序排(早 → 晚)· 用户反馈:之前按 push 顺序显示困惑
    for (const list of map.values()) {
      list.sort((a, b) => a.time.getTime() - b.time.getTime());
    }
    return map;
  }, [tasks.data]);

  const selectedEvents = byDay.get(dateAtMidnight(selectedDate)) ?? [];

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">{t('calendar.title')}</h1>
        {myWorkspaces.length > 1 && (
          <select
            value={workspaceId}
            onChange={(e) => setActiveWorkspaceId(e.target.value)}
            className="h-7 px-2 rounded border border-hairline bg-canvas text-[12px] text-ink"
          >
            {myWorkspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={() => setMonthStart(addMonths(monthStart, -1))}
            className="h-7 w-7 rounded hover:bg-surface-soft text-stone"
            aria-label={t('calendar.prev_month_aria')}
          >
            ‹
          </button>
          <span className="text-[13px] font-medium text-ink min-w-[5rem] text-center">
            {formatMonthLabel(monthStart)}
          </span>
          <button
            onClick={() => setMonthStart(addMonths(monthStart, 1))}
            className="h-7 w-7 rounded hover:bg-surface-soft text-stone"
            aria-label={t('calendar.next_month_aria')}
          >
            ›
          </button>
          <button
            onClick={() => setMonthStart(startOfMonth(new Date()))}
            className="h-7 px-2 rounded border border-hairline text-[12px] text-stone hover:text-ink"
          >
            {t('calendar.today_btn')}
          </button>
          <button
            onClick={() => setShowCreate(true)}
            disabled={!canWrite}
            className="h-7 px-3 rounded bg-primary text-canvas text-[12px] font-medium hover:bg-primary/90 disabled:bg-muted"
            title={canWrite ? undefined : t('calendar.viewer_readonly')}
          >
            + {t('calendar.new_event')}
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
          <div className="grid grid-cols-7 gap-px bg-hairline rounded overflow-hidden">
            {['一', '二', '三', '四', '五', '六', '日'].map((wd) => (
              <div
                key={wd}
                className="bg-canvas px-2 py-1.5 text-[11px] text-muted text-center"
              >
                {wd}
              </div>
            ))}
            {grid.map((cell, idx) => {
              const events = byDay.get(dateAtMidnight(cell.date)) ?? [];
              const isToday = isSameDay(cell.date, new Date());
              const isSelected = isSameDay(cell.date, selectedDate);
              return (
                <button
                  key={idx}
                  onClick={() => setSelectedDate(cell.date)}
                  className={
                    'bg-canvas min-h-[72px] p-1.5 text-left flex flex-col gap-1 transition-colors ' +
                    (cell.inMonth ? 'text-ink' : 'text-muted') +
                    (isSelected ? ' ring-2 ring-primary ring-inset' : ' hover:bg-surface-soft')
                  }
                >
                  <div className="flex items-center gap-1">
                    <span
                      className={
                        'text-[12px] ' +
                        (isToday
                          ? 'inline-flex items-center justify-center h-5 w-5 rounded-full bg-primary text-canvas font-medium'
                          : 'font-medium')
                      }
                    >
                      {cell.date.getDate()}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {events.slice(0, 3).map((e) => (
                      <div
                        key={e.id}
                        className="flex items-center gap-1 truncate text-[10.5px]"
                      >
                        <span
                          className={
                            'w-1.5 h-1.5 rounded-full shrink-0 ' +
                            (e.isCalendar ? 'bg-primary' : 'bg-stone')
                          }
                        />
                        <span className="truncate">{e.name}</span>
                      </div>
                    ))}
                    {events.length > 3 && (
                      <span className="text-[10px] text-muted">
                        +{events.length - 3} {t('calendar.more')}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="w-[280px] shrink-0 border-l border-hairline-soft overflow-y-auto px-4 py-4">
          <h3 className="text-[13px] font-medium text-ink mb-2">
            {selectedDate.toLocaleDateString('zh-CN')}
          </h3>
          {selectedEvents.length === 0 ? (
            <p className="text-[12px] text-muted">{t('calendar.no_events')}</p>
          ) : (
            <div className="space-y-2">
              {selectedEvents.map((e) => (
                <div
                  key={e.id}
                  className="border border-hairline rounded p-2 bg-surface-soft"
                >
                  <div className="flex items-center gap-1 mb-1">
                    <span
                      className={
                        'w-1.5 h-1.5 rounded-full ' +
                        (e.isCalendar ? 'bg-primary' : 'bg-stone')
                      }
                    />
                    <span className="text-[12px] font-medium text-ink truncate">
                      {e.name}
                    </span>
                  </div>
                  <p className="text-[11px] text-stone">
                    {e.time.toLocaleString('zh-CN', { hour12: false })}
                  </p>
                  {e.description && (
                    <p className="text-[11px] text-muted mt-1 whitespace-pre-wrap">
                      {e.description}
                    </p>
                  )}
                  {!e.isCalendar && (
                    <p className="text-[10px] text-muted mt-1">
                      {t('calendar.kind_scheduled')}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {showCreate && workspaceId && (
        <CreateCalendarEventModal
          workspaceId={workspaceId}
          defaultDate={selectedDate}
          onClose={() => setShowCreate(false)}
        />
      )}
    </div>
  );
}

function CreateCalendarEventModal({
  workspaceId,
  defaultDate,
  onClose,
}: {
  workspaceId: string;
  defaultDate: Date;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const create = useCreateTask();
  const [name, setName] = useState('');
  const [scheduledAt, setScheduledAt] = useState(() => {
    // datetime-local 需 YYYY-MM-DDTHH:MM 格式 · 默认选当日 09:00
    const d = new Date(defaultDate);
    d.setHours(9, 0, 0, 0);
    return d.toISOString().slice(0, 16);
  });
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    if (!name.trim()) {
      setError(t('calendar.name_required'));
      return;
    }
    try {
      await create.mutateAsync({
        workspaceId,
        name: name.trim(),
        description: description.trim() || undefined,
        cronExpression: '@calendar',
        scheduledAt: new Date(scheduledAt).toISOString(),
        // @calendar 必须 promptTemplate 字段(schema 要求),但不会被执行 · 占位即可
        promptTemplate: '[calendar event · not executed]',
        conversationMode: 'new',
        enabled: false,
      });
      onClose();
    } catch (err) {
      setError(extractApiMessage(err) ?? t('calendar.create_fail'));
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/40 flex items-center justify-center z-50"
      onClick={onClose}
    >
      <div
        className="bg-canvas rounded-lg shadow-lg w-[480px] max-w-[90vw] p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-[15px] font-semibold text-ink">{t('calendar.modal_title')}</h2>
        {error && (
          <div className="px-3 py-2 rounded text-[12px] text-danger bg-danger/5 border border-danger/20">
            {error}
          </div>
        )}
        <div className="space-y-3">
          <div>
            <label className="block text-[12px] text-stone mb-1">
              {t('calendar.field_name')}
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={200}
              autoFocus
              placeholder={t('calendar.field_name_placeholder')}
              className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
            />
          </div>
          <div>
            <label className="block text-[12px] text-stone mb-1">
              {t('calendar.field_when')}
            </label>
            <input
              type="datetime-local"
              value={scheduledAt}
              onChange={(e) => setScheduledAt(e.target.value)}
              className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
            />
          </div>
          <div>
            <label className="block text-[12px] text-stone mb-1">
              {t('calendar.field_description')}
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              maxLength={1000}
              placeholder={t('calendar.field_description_placeholder')}
              className="w-full px-3 py-2 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary resize-none"
            />
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-hairline-soft">
          <button
            onClick={onClose}
            className="h-9 px-3 rounded text-[13px] text-stone hover:bg-surface-soft"
          >
            {t('calendar.btn_cancel')}
          </button>
          <button
            onClick={onSubmit}
            disabled={create.isPending}
            className="h-9 px-4 rounded bg-primary text-canvas text-[13px] font-medium hover:bg-primary/90 disabled:bg-muted"
          >
            {create.isPending ? t('calendar.btn_creating') : t('calendar.btn_create')}
          </button>
        </div>
      </div>
    </div>
  );
}
