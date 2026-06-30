import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../../lib/api';
import { useMe } from '../../../lib/me';
import { useTasksList } from '../../tasks/use-tasks';
import { useAuditLogs } from './use-audit-logs';

interface StorageUsageDto {
  usedBytes: number;
  quotaBytes: number;
  usedRatio: number;
  checkedAt: string;
}

interface AdminUserItem {
  id: string;
  status: string;
}

function formatBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`;
  return `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

const COST_PER_LLM_CALL_USD = 0.001;

export function QuotaSection() {
  const { t } = useTranslation();
  const me = useMe();
  const wsId = me.data?.workspaces[0]?.id;

  const storage = useQuery<StorageUsageDto>({
    queryKey: ['workspaces', wsId, 'storage-usage'],
    queryFn: () => api<StorageUsageDto>(`/api/workspaces/${wsId}/storage-usage`),
    enabled: !!wsId,
    refetchInterval: 60_000,
  });

  const users = useQuery<AdminUserItem[]>({
    queryKey: ['admin', 'users'],
    queryFn: () => api<AdminUserItem[]>('/api/admin/users'),
  });

  const tasks = useTasksList(wsId);

  const llmCalls = useAuditLogs({ action: 'extension.llm.summarize', pageSize: 1 });

  const activeUsers = users.data?.filter((u) => u.status === 'active').length ?? 0;
  const allUsers = users.data?.length ?? 0;
  const enabledTasks = tasks.data?.filter((tk) => tk.enabled).length ?? 0;
  const allTasks = tasks.data?.length ?? 0;
  const llmTotal = llmCalls.data?.total ?? 0;
  const estCostUsd = llmTotal * COST_PER_LLM_CALL_USD;

  return (
    <div className="max-w-[960px] space-y-5">
      <div>
        <h2 className="text-[14px] font-medium text-ink mb-1">{t('settings_admin.quota_title')}</h2>
        <p className="text-[12px] text-stone">
          {t('settings_admin.quota_desc_pre')}
          <strong>{t('settings_admin.quota_desc_em')}</strong>
          {t('settings_admin.quota_desc_post')}
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <Card label={t('settings_admin.quota_storage_label')} hint={t('settings_admin.quota_storage_hint')}>
          {storage.data ? (
            <>
              <Number text={`${formatBytes(storage.data.usedBytes)}`} />
              <Bar ratio={storage.data.usedRatio} />
              <Hint
                text={`${formatBytes(storage.data.usedBytes)} / ${formatBytes(
                  storage.data.quotaBytes,
                )} · ${Math.round(storage.data.usedRatio * 100)}%`}
              />
            </>
          ) : (
            <Loading />
          )}
        </Card>

        <Card label={t('settings_admin.quota_users_label')} hint={t('settings_admin.quota_users_hint')}>
          {users.data ? (
            <>
              <Number text={`${activeUsers}`} suffix={` / ${allUsers}`} />
              <Hint text={t('settings_admin.quota_users_suspended', { n: allUsers - activeUsers })} />
            </>
          ) : (
            <Loading />
          )}
        </Card>

        <Card label={t('settings_admin.quota_tasks_label')} hint={t('settings_admin.quota_tasks_hint')}>
          {tasks.data ? (
            <>
              <Number text={`${enabledTasks}`} suffix={` / ${allTasks}`} />
              <Hint
                text={
                  allTasks === 0
                    ? t('settings_admin.quota_tasks_none')
                    : t('settings_admin.quota_tasks_disabled', { n: allTasks - enabledTasks })
                }
              />
            </>
          ) : (
            <Loading />
          )}
        </Card>

        <Card label={t('settings_admin.quota_llm_label')} hint={t('settings_admin.quota_llm_hint')}>
          {llmCalls.data ? (
            <>
              <Number text={`${llmTotal}`} suffix={t('settings_admin.quota_llm_count_suffix')} />
              <Hint
                text={t('settings_admin.quota_llm_cost_hint', {
                  cost: estCostUsd.toFixed(3),
                  unit: COST_PER_LLM_CALL_USD,
                })}
              />
            </>
          ) : (
            <Loading />
          )}
        </Card>
      </div>

      <div className="px-3 py-2 rounded bg-surface-soft border border-hairline-soft text-[12px] text-stone">
        {t('settings_admin.quota_info_cost')}
      </div>
    </div>
  );
}

function Card({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="p-4 rounded border border-hairline bg-canvas">
      <div className="flex items-baseline justify-between mb-2">
        <span className="text-[12px] text-stone font-medium uppercase tracking-wider">
          {label}
        </span>
        {hint && <span className="text-[10px] text-muted">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

function Number({ text, suffix }: { text: string; suffix?: string }) {
  return (
    <div className="flex items-baseline gap-1">
      <span className="text-[24px] font-semibold text-ink tabular-nums">{text}</span>
      {suffix && <span className="text-[14px] text-stone">{suffix}</span>}
    </div>
  );
}

function Hint({ text }: { text: string }) {
  return <p className="text-[11px] text-stone mt-1.5">{text}</p>;
}

function Bar({ ratio }: { ratio: number }) {
  const pct = Math.min(100, Math.round(ratio * 100));
  return (
    <div className="h-1.5 rounded-full bg-surface overflow-hidden mt-2">
      <div
        className={
          'h-full rounded-full ' +
          (pct >= 90 ? 'bg-danger' : pct >= 70 ? 'bg-coral' : 'bg-primary')
        }
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function Loading() {
  const { t } = useTranslation();
  return <p className="text-[12px] text-stone">{t('settings_admin.loading')}</p>;
}
