/**
 * v0.2.2 M14 PR6 · admin /settings?tab=runtime · 当前活跃 Pi 进程列表。
 * 主 agent 为根 · sub-agent 缩进显示 · SSE 自动刷新(useSubagentEvents invalidate)。
 */
import { useTranslation } from 'react-i18next';
import {
  useRuntimeProcesses,
  type RuntimeProcessNode,
} from './use-runtime-processes';

function formatElapsed(startedAt: string): string {
  const ms = Date.now() - new Date(startedAt).getTime();
  if (ms < 0) return '0s';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h${m % 60}m`;
}

function statusVariant(status: string): string {
  switch (status) {
    case 'streaming':
      return 'bg-blue-50 text-blue-700 border-blue-200';
    case 'starting':
      return 'bg-amber-50 text-amber-700 border-amber-200';
    case 'idle':
      return 'bg-hairline-soft text-stone border-hairline';
    default:
      return 'bg-hairline-soft text-stone border-hairline';
  }
}

function ProcessRow({
  node,
  depth,
  t,
}: {
  node: RuntimeProcessNode;
  depth: number;
  t: (k: string, v?: Record<string, unknown>) => string;
}) {
  const indent = depth > 0 ? 'pl-8' : 'pl-3';
  const isSubagent = node.agentDepth > 0;
  return (
    <>
      <tr className="border-b border-hairline-soft hover:bg-surface/50">
        <td className={`${indent} py-2 pr-3`}>
          <div className="flex items-center gap-2">
            {isSubagent && (
              <span className="text-coral text-[11px]">↳</span>
            )}
            <span className="text-[13px] text-ink font-medium truncate max-w-[280px]">
              {node.title}
            </span>
            {isSubagent && (
              <span className="text-[10px] px-1.5 py-0.5 rounded border bg-orange-50 text-orange-700 border-orange-200">
                {t('settings_admin.runtime_subagent_badge')}
              </span>
            )}
          </div>
          <div className="text-[11px] text-stone mt-0.5">
            {node.userName} · {node.userEmail} · {node.workspaceName}
          </div>
        </td>
        <td className="py-2 px-3">
          <span
            className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border ${statusVariant(node.runtimeStatus)}`}
          >
            {node.runtimeStatus}
          </span>
        </td>
        <td className="py-2 px-3 text-[11px] text-stone font-mono">
          {node.runtime}
        </td>
        <td className="py-2 px-3 text-[11px] text-stone font-mono">
          {formatElapsed(node.startedAt)}
        </td>
      </tr>
      {node.children.map((child) => (
        <ProcessRow key={child.id} node={child} depth={depth + 1} t={t} />
      ))}
    </>
  );
}

export function RuntimeProcessTable() {
  const { t } = useTranslation();
  const { data, isLoading, error, refetch } = useRuntimeProcesses();

  if (isLoading) {
    return (
      <p className="text-[12px] text-stone">{t('settings_admin.loading')}</p>
    );
  }
  if (error) {
    return (
      <p className="text-[12px] text-danger">
        {t('settings_admin.load_failed_prefix', { msg: (error as Error).message })}
      </p>
    );
  }
  const nodes = data ?? [];

  return (
    <div className="border border-hairline rounded overflow-hidden">
      <div className="px-3 py-2 flex items-center justify-between border-b border-hairline-soft bg-canvas">
        <h3 className="text-[13px] font-medium text-ink">
          {t('settings_admin.runtime_processes_title')}
        </h3>
        <button
          type="button"
          onClick={() => refetch()}
          className="text-[11px] text-stone hover:text-ink"
        >
          {t('settings_admin.runtime_processes_refresh')}
        </button>
      </div>
      {nodes.length === 0 ? (
        <p className="px-3 py-4 text-[12px] text-stone">
          {t('settings_admin.runtime_processes_empty')}
        </p>
      ) : (
        <table className="w-full text-[12px]">
          <thead className="bg-surface">
            <tr className="text-left text-[10px] uppercase tracking-wider text-stone">
              <th className="py-2 pl-3 pr-3 font-medium">
                {t('settings_admin.runtime_processes_col_conv')}
              </th>
              <th className="py-2 px-3 font-medium">
                {t('settings_admin.runtime_processes_col_status')}
              </th>
              <th className="py-2 px-3 font-medium">
                {t('settings_admin.runtime_processes_col_runtime')}
              </th>
              <th className="py-2 px-3 font-medium">
                {t('settings_admin.runtime_processes_col_elapsed')}
              </th>
            </tr>
          </thead>
          <tbody>
            {nodes.map((n) => (
              <ProcessRow key={n.id} node={n} depth={0} t={t} />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
