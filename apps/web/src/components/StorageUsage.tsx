import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';

interface WorkspaceCurrentDto {
  id: string;
  name: string;
  type: string;
  rootPath: string;
}
interface StorageUsageDto {
  usedBytes: number;
  quotaBytes: number;
  usedRatio: number;
  checkedAt: string;
}

export function StorageUsage() {
  const { t } = useTranslation();
  const ws = useQuery({
    queryKey: ['workspaces', 'current'],
    queryFn: () => api<WorkspaceCurrentDto>('/api/workspaces/current'),
  });
  const usage = useQuery({
    queryKey: ['workspaces', ws.data?.id, 'storage-usage'],
    queryFn: () => api<StorageUsageDto>(`/api/workspaces/${ws.data!.id}/storage-usage`),
    enabled: !!ws.data?.id,
    refetchInterval: 60_000,
  });

  if (!usage.data) {
    return (
      <div className="px-4 py-3 text-[12px] text-stone">
        {usage.isLoading ? t('components.storage_loading') : t('components.storage_unavailable')}
      </div>
    );
  }

  const { usedBytes, quotaBytes, usedRatio } = usage.data;
  const pct = Math.min(100, Math.round(usedRatio * 100));

  return (
    <div className="px-4 py-3">
      <div className="flex items-baseline justify-between mb-1.5">
        <span className="text-[12px] text-stone">{t('components.storage_label')}</span>
        <span className="text-[12px] text-ink font-medium">
          {formatBytes(usedBytes)} / {formatBytes(quotaBytes)}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-surface overflow-hidden">
        <div
          className={
            'h-full transition-all ' +
            (pct >= 90 ? 'bg-danger' : pct >= 70 ? 'bg-coral' : 'bg-ink')
          }
          style={{ width: `${Math.max(2, pct)}%` }}
        />
      </div>
      <div className="text-[11px] text-stone mt-1">{t('components.storage_used_suffix', { pct })}</div>
    </div>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 2 : 1)} ${units[i]}`;
}
