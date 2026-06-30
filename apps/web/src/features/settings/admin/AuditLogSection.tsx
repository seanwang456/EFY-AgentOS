import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { extractApiMessage } from '../../runtime-config/use-runtime-config';
import { useAuditLogs, useUpdateAuditRetention, type AuditLogQuery } from './use-audit-logs';
import { SettingsField } from '../common';

const DANGER_ACTIONS = new Set([
  'conversation.create.bash_enabled',
  'conversation.create.custom_cwd',
]);

const QUICK_FILTER_KEYS: ReadonlyArray<{ labelKey: string; action: string }> = [
  { labelKey: 'settings_admin.audit_quick_all', action: '' },
  { labelKey: 'settings_admin.audit_quick_bash', action: 'conversation.create.bash_enabled' },
  { labelKey: 'settings_admin.audit_quick_cwd', action: 'conversation.create.custom_cwd' },
  { labelKey: 'settings_admin.audit_quick_task', action: 'task.execution' },
  { labelKey: 'settings_admin.audit_quick_llm', action: 'extension.llm.summarize' },
  { labelKey: 'settings_admin.audit_quick_config', action: 'runtime_config' },
];

function toLocalInput(iso: string | undefined): string {
  if (!iso) return '';
  return iso.slice(0, 16);
}

function fromLocalInput(local: string): string | undefined {
  if (!local) return undefined;
  return new Date(local).toISOString();
}

export function AuditLogSection() {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<AuditLogQuery>({ page: 1, pageSize: 50 });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const query = useAuditLogs(filter);
  const updateRetention = useUpdateAuditRetention();

  const [retentionInput, setRetentionInput] = useState(90);
  const [retentionMsg, setRetentionMsg] = useState<string | null>(null);

  useEffect(() => {
    if (query.data) setRetentionInput(query.data.retentionDays);
  }, [query.data?.retentionDays]);

  const onSaveRetention = async () => {
    setRetentionMsg(null);
    try {
      const r = await updateRetention.mutateAsync(retentionInput);
      setRetentionMsg(t('settings_admin.audit_retention_saved', { days: r.auditRetentionDays }));
    } catch (err) {
      setRetentionMsg(extractApiMessage(err) ?? t('settings_admin.save_fail'));
    }
  };

  const totalPages = useMemo(() => {
    if (!query.data) return 1;
    return Math.max(1, Math.ceil(query.data.total / query.data.pageSize));
  }, [query.data]);

  const items = query.data?.items ?? [];

  return (
    <div className="max-w-[1080px] space-y-4">
      <div>
        <h2 className="text-[14px] font-medium text-ink mb-1">{t('settings_admin.audit_title')}</h2>
        <p className="text-[12px] text-stone">{t('settings_admin.audit_desc')}</p>
      </div>

      <div className="p-3 rounded border border-hairline-soft bg-surface space-y-2">
        <SettingsField
          label={t('settings_admin.audit_retention_label')}
          hint={t('settings_admin.audit_retention_hint')}
        >
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={7}
              max={365}
              value={retentionInput}
              onChange={(e) => setRetentionInput(parseInt(e.target.value || '0', 10))}
              className="w-24 h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
            />
            <button
              type="button"
              onClick={onSaveRetention}
              disabled={updateRetention.isPending || retentionInput < 7 || retentionInput > 365}
              className="px-3 h-9 rounded bg-primary text-canvas text-[13px] font-medium hover:bg-primary/90 disabled:bg-muted"
            >
              {updateRetention.isPending ? t('settings_admin.saving') : t('settings_admin.save')}
            </button>
            {retentionMsg && <span className="text-[12px] text-stone">{retentionMsg}</span>}
          </div>
        </SettingsField>
      </div>

      <div className="flex gap-1.5 flex-wrap items-center">
        <span className="text-[11px] text-stone uppercase tracking-wider mr-1">{t('settings_admin.audit_quick_prefix')}</span>
        {QUICK_FILTER_KEYS.map((f) => {
          const active = (filter.action ?? '') === f.action;
          return (
            <button
              key={f.labelKey}
              type="button"
              onClick={() => setFilter({ ...filter, action: f.action || undefined, page: 1 })}
              className={
                'px-2.5 py-1 rounded-full text-[12px] transition-colors ' +
                (active
                  ? 'bg-primary text-canvas'
                  : 'bg-surface text-charcoal hover:bg-surface-soft border border-hairline')
              }
            >
              {t(f.labelKey)}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
        <div>
          <label className="block text-[11px] text-stone mb-0.5">{t('settings_admin.audit_filter_action')}</label>
          <input
            type="text"
            value={filter.action ?? ''}
            onChange={(e) => setFilter({ ...filter, action: e.target.value || undefined, page: 1 })}
            placeholder={t('settings_admin.audit_filter_action_placeholder')}
            className="w-full h-8 px-2 rounded border border-hairline bg-canvas text-[12px] focus:outline-none focus:border-primary"
          />
        </div>
        <div>
          <label className="block text-[11px] text-stone mb-0.5">{t('settings_admin.audit_filter_target')}</label>
          <input
            type="text"
            value={filter.targetType ?? ''}
            onChange={(e) =>
              setFilter({ ...filter, targetType: e.target.value || undefined, page: 1 })
            }
            placeholder={t('settings_admin.audit_filter_target_placeholder')}
            className="w-full h-8 px-2 rounded border border-hairline bg-canvas text-[12px] focus:outline-none focus:border-primary"
          />
        </div>
        <div>
          <label className="block text-[11px] text-stone mb-0.5">{t('settings_admin.audit_filter_from')}</label>
          <input
            type="datetime-local"
            value={toLocalInput(filter.from)}
            onChange={(e) =>
              setFilter({ ...filter, from: fromLocalInput(e.target.value), page: 1 })
            }
            className="w-full h-8 px-2 rounded border border-hairline bg-canvas text-[12px] focus:outline-none focus:border-primary"
          />
        </div>
        <div>
          <label className="block text-[11px] text-stone mb-0.5">{t('settings_admin.audit_filter_to')}</label>
          <input
            type="datetime-local"
            value={toLocalInput(filter.to)}
            onChange={(e) =>
              setFilter({ ...filter, to: fromLocalInput(e.target.value), page: 1 })
            }
            className="w-full h-8 px-2 rounded border border-hairline bg-canvas text-[12px] focus:outline-none focus:border-primary"
          />
        </div>
      </div>

      {query.isLoading && <p className="text-[13px] text-stone">{t('settings_admin.loading')}</p>}
      {query.error && (
        <p className="text-[13px] text-danger">
          {t('settings_admin.load_failed_prefix', { msg: (query.error as Error).message })}
        </p>
      )}

      {query.data && (
        <div className="rounded border border-hairline overflow-hidden">
          <div className="grid grid-cols-[170px_240px_140px_1fr_30px] gap-2 px-3 py-1.5 bg-surface border-b border-hairline text-[11px] text-stone uppercase tracking-wider">
            <span>{t('settings_admin.audit_col_time')}</span>
            <span>{t('settings_admin.audit_col_action')}</span>
            <span>{t('settings_admin.audit_col_user')}</span>
            <span>{t('settings_admin.audit_col_target')}</span>
            <span></span>
          </div>
          {items.length === 0 ? (
            <div className="px-3 py-6 text-center text-[13px] text-stone">{t('settings_admin.audit_empty')}</div>
          ) : (
            items.map((row) => {
              const isDanger = DANGER_ACTIONS.has(row.action);
              const isOpen = expanded.has(row.id);
              return (
                <div key={row.id} className="border-b border-hairline-soft last:border-b-0">
                  <button
                    type="button"
                    onClick={() => {
                      const next = new Set(expanded);
                      if (next.has(row.id)) next.delete(row.id);
                      else next.add(row.id);
                      setExpanded(next);
                    }}
                    className={
                      'w-full grid grid-cols-[170px_240px_140px_1fr_30px] gap-2 px-3 py-1.5 text-left text-[12px] hover:bg-surface ' +
                      (isDanger ? 'bg-danger/5' : '')
                    }
                  >
                    <span className="text-stone tabular-nums">
                      {new Date(row.createdAt).toLocaleString()}
                    </span>
                    <span
                      className={
                        'font-mono ' +
                        (isDanger ? 'text-danger font-medium' : 'text-ink')
                      }
                    >
                      {row.action}
                    </span>
                    <span className="text-charcoal truncate" title={row.userEmail ?? ''}>
                      {row.userName ?? <em className="text-muted">{t('settings_admin.audit_system_actor')}</em>}
                    </span>
                    <span className="text-charcoal truncate">
                      <span className="text-stone">{row.targetType}</span>
                      {row.targetId && (
                        <span className="ml-1 text-muted font-mono">
                          {row.targetId.slice(0, 8)}…
                        </span>
                      )}
                    </span>
                    <span className="text-muted">{isOpen ? '▾' : '▸'}</span>
                  </button>
                  {isOpen && (
                    <div className="px-3 py-2 bg-canvas border-t border-hairline-soft text-[11px]">
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <DetailBlock label="before" value={row.before} />
                        <DetailBlock label="after" value={row.after} />
                        <DetailBlock label="metadata" value={row.metadata} />
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {query.data && (
        <div className="flex items-center justify-between text-[12px] text-stone">
          <span>
            {t('settings_admin.audit_pagination', {
              total: query.data.total,
              page: query.data.page,
              totalPages,
              days: query.data.retentionDays,
            })}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={query.data.page <= 1}
              onClick={() => setFilter({ ...filter, page: Math.max(1, (filter.page ?? 1) - 1) })}
              className="px-2.5 h-7 rounded border border-hairline text-[12px] hover:bg-surface disabled:text-muted disabled:bg-surface"
            >
              {t('settings_admin.audit_prev')}
            </button>
            <button
              type="button"
              disabled={query.data.page >= totalPages}
              onClick={() =>
                setFilter({ ...filter, page: Math.min(totalPages, (filter.page ?? 1) + 1) })
              }
              className="px-2.5 h-7 rounded border border-hairline text-[12px] hover:bg-surface disabled:text-muted disabled:bg-surface"
            >
              {t('settings_admin.audit_next')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function DetailBlock({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <div className="text-stone uppercase tracking-wider text-[10px] mb-1">{label}</div>
      <pre className="px-2 py-1.5 rounded bg-surface text-[11px] text-ink overflow-x-auto whitespace-pre-wrap break-words">
        {value == null ? '—' : JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}
