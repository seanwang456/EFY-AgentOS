/**
 * docs/v0.2/23-mcp-bridge.md §6 · v0.2.2 M15 PR4
 * admin /settings?tab=mcp · MCP Servers 列表 + 创建 / 编辑 / 工具白名单 / 删除 / 测试连接。
 *
 * 工作流:
 *  1. 点 "添加 MCP server" → McpEditorModal · 填基础配置(无 envVars 也可)
 *  2. 创建后 row toolCount=null + bridgeStatus=idle
 *  3. 点 "工具" 按钮 → McpToolsModal · 拉 server 暴露的 tool list · checkbox 勾选启用
 *  4. 保存后 enabledTools 非空 → 新建对话时 LLM 看见 mcp_<slug>_<tool>
 *  5. row 显示 toolCount + bridgeStatus 实时刷新(staleTime 3s)
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type McpBridgeStatus,
  type McpServerDto,
  useDeleteMcpServer,
  useMcpServers,
} from './use-mcp';
import { McpEditorModal } from './McpEditorModal';
import { McpToolsModal } from './McpToolsModal';

export function McpSection() {
  const { t } = useTranslation();
  const servers = useMcpServers();
  const deleteSv = useDeleteMcpServer();

  const [editing, setEditing] = useState<McpServerDto | null>(null);
  const [creating, setCreating] = useState(false);
  const [toolsFor, setToolsFor] = useState<McpServerDto | null>(null);

  const onDelete = async (s: McpServerDto) => {
    if (!confirm(t('settings_admin.mcp_delete_confirm', { name: s.name }))) return;
    await deleteSv.mutateAsync(s.id);
  };

  const rows = servers.data ?? [];

  return (
    <div className="max-w-[820px] space-y-5">
      <div>
        <h2 className="text-[14px] font-medium text-ink mb-1">
          {t('settings_admin.mcp_title')}
        </h2>
        <p className="text-[12px] text-stone whitespace-pre-line">
          {t('settings_admin.mcp_desc')}
        </p>
      </div>

      <div className="flex items-center">
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="h-9 px-4 rounded bg-primary text-canvas text-[13px] font-medium hover:opacity-90"
        >
          + {t('settings_admin.mcp_add_btn')}
        </button>
        <button
          type="button"
          onClick={() => servers.refetch()}
          className="ml-auto h-9 px-3 text-[12px] text-stone hover:text-ink"
        >
          ↻ {t('settings_admin.mcp_refresh_list_btn')}
        </button>
      </div>

      {servers.isLoading ? (
        <p className="text-[12px] text-stone italic">
          {t('settings_admin.mcp_list_loading')}
        </p>
      ) : rows.length === 0 ? (
        <div className="rounded border border-hairline-soft bg-surface-soft p-6 text-center">
          <p className="text-[12px] text-stone mb-2">
            {t('settings_admin.mcp_list_empty')}
          </p>
          <p className="text-[11px] text-muted whitespace-pre-line">
            {t('settings_admin.mcp_list_empty_hint')}
          </p>
        </div>
      ) : (
        <div className="border border-hairline rounded overflow-hidden">
          <table className="w-full text-[12px]">
            <thead className="bg-surface-soft text-stone uppercase text-[10px] tracking-wider">
              <tr>
                <th className="text-left px-3 h-9">{t('settings_admin.mcp_col_name')}</th>
                <th className="text-left px-3 h-9">{t('settings_admin.mcp_col_transport')}</th>
                <th className="text-left px-3 h-9">{t('settings_admin.mcp_col_status')}</th>
                <th className="text-left px-3 h-9">{t('settings_admin.mcp_col_tools')}</th>
                <th className="text-right px-3 h-9">{t('settings_admin.mcp_col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr
                  key={s.id}
                  className="border-t border-hairline-soft hover:bg-surface-soft/50"
                >
                  <td className="px-3 py-2">
                    <div className="font-medium text-ink">{s.name}</div>
                    <div className="text-[11px] text-muted font-mono">{s.slug}</div>
                  </td>
                  <td className="px-3 py-2">
                    <div className="text-charcoal">{s.transport}</div>
                    <div className="text-[11px] text-muted font-mono break-all">
                      {s.transport === 'stdio'
                        ? `${s.command} ${s.args.join(' ')}`.trim()
                        : s.url}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <StatusBadge status={s.bridgeStatus} error={s.bridgeError} />
                  </td>
                  <td className="px-3 py-2">
                    {s.enabledTools.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => setToolsFor(s)}
                        className="text-warning text-[11px] hover:underline whitespace-nowrap"
                      >
                        ⚠ {t('settings_admin.mcp_unconfigured_warning')}
                      </button>
                    ) : s.toolCount !== null ? (
                      <div className="text-charcoal">
                        {t('settings_admin.mcp_tools_count_short', {
                          enabled: s.enabledTools.length,
                          total: s.toolCount,
                        })}
                      </div>
                    ) : (
                      <span className="text-muted italic">
                        {t('settings_admin.mcp_tools_not_loaded')}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => setToolsFor(s)}
                      className="px-2 h-7 rounded text-[11px] text-primary hover:bg-primary/10"
                    >
                      🛠 {t('settings_admin.mcp_action_tools')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditing(s)}
                      className="px-2 h-7 rounded text-[11px] text-stone hover:bg-surface"
                    >
                      {t('settings_admin.mcp_action_edit')}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(s)}
                      disabled={deleteSv.isPending}
                      className="px-2 h-7 rounded text-[11px] text-danger hover:bg-danger/10 disabled:text-muted"
                    >
                      {t('settings_admin.mcp_action_delete')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(creating || editing) && (
        <McpEditorModal
          existing={editing}
          onClose={() => {
            setEditing(null);
            setCreating(false);
          }}
          onSaved={(saved, wasCreate) => {
            setEditing(null);
            setCreating(false);
            servers.refetch();
            // UX 引导:新建场景下自动接着开工具白名单 modal · 避免 admin 误以为"创建完就能用"
            // 红线 47 严格白名单:不勾 enabledTools = 任何 mcp_* 调用都 403 · 必须显式勾选
            if (wasCreate && saved.enabledTools.length === 0) {
              setToolsFor(saved);
            }
          }}
        />
      )}
      {toolsFor && (
        <McpToolsModal
          server={toolsFor}
          onClose={() => setToolsFor(null)}
          onSaved={() => {
            setToolsFor(null);
            servers.refetch();
          }}
        />
      )}
    </div>
  );
}

function StatusBadge({
  status,
  error,
}: {
  status: McpBridgeStatus;
  error: string | null;
}) {
  const colorMap: Record<McpBridgeStatus, string> = {
    idle: 'bg-surface text-stone border-hairline',
    connecting: 'bg-primary/10 text-primary border-primary/30',
    connected: 'bg-success-bg text-success-text border-hairline-soft',
    reconnecting: 'bg-warning/10 text-warning border-warning/30',
    failed: 'bg-danger/5 text-danger border-danger/30',
  };
  return (
    <div className="inline-flex items-center gap-1">
      <span
        className={
          'inline-block px-1.5 py-0.5 rounded text-[10px] uppercase tracking-wider border ' +
          colorMap[status]
        }
      >
        {status}
      </span>
      {error && (
        <span
          className="text-[10px] text-danger truncate max-w-[200px]"
          title={error}
        >
          {error.slice(0, 30)}…
        </span>
      )}
    </div>
  );
}
