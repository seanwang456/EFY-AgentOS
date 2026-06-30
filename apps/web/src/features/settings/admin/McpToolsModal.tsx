/**
 * docs/v0.2/23-mcp-bridge.md §6.2 · v0.2.2 M15 PR4
 * admin tool 白名单编辑器 · 拉 MCP server 暴露的 tool list 渲染 checkbox。
 *
 * 红线 47 严格 · 未勾选 tool 不暴露给 LLM · 调用直接 403。
 * 空白名单 = admin 未策划 = 该 server 实际不会注入任何 mcp_*_<tool> 给 Pi。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../lib/api';
import {
  type McpServerDto,
  useMcpServerTools,
  usePatchMcpServer,
  useRefreshMcpServer,
} from './use-mcp';

interface Props {
  server: McpServerDto;
  onClose: () => void;
  onSaved: () => void;
}

const DANGEROUS_TOOL_KEYWORDS = ['write', 'delete', 'exec', 'shell', 'create', 'update'];

function isDangerous(toolName: string): boolean {
  const lower = toolName.toLowerCase();
  return DANGEROUS_TOOL_KEYWORDS.some((kw) => lower.includes(kw));
}

export function McpToolsModal({ server, onClose, onSaved }: Props) {
  const { t } = useTranslation();
  const toolsQ = useMcpServerTools(server.id, true);
  const patch = usePatchMcpServer();
  const refresh = useRefreshMcpServer();
  const [checked, setChecked] = useState<Set<string>>(
    new Set(server.enabledTools),
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setChecked(new Set(server.enabledTools));
  }, [server.enabledTools]);

  const toggle = (name: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const selectAll = () => {
    if (!toolsQ.data) return;
    setChecked(new Set(toolsQ.data.tools.map((t) => t.name)));
  };
  const clearAll = () => setChecked(new Set());

  const onSubmit = async () => {
    setError(null);
    try {
      await patch.mutateAsync({
        id: server.id,
        input: { enabledTools: Array.from(checked) },
      });
      onSaved();
      onClose();
    } catch (e) {
      setError(
        e instanceof ApiError
          ? ((e.body as { message?: string } | null)?.message ?? `${e.status}`)
          : (e as Error).message,
      );
    }
  };

  const onRefresh = async () => {
    setError(null);
    try {
      await refresh.mutateAsync(server.id);
    } catch (e) {
      setError(
        e instanceof ApiError
          ? ((e.body as { message?: string } | null)?.message ?? `${e.status}`)
          : (e as Error).message,
      );
    }
  };

  const tools = toolsQ.data?.tools ?? [];
  const dangerousChecked = Array.from(checked).filter(isDangerous);

  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
      <div className="bg-canvas border border-hairline rounded-md shadow-xl w-full max-w-[720px] max-h-[90vh] flex flex-col">
        <div className="px-5 h-12 border-b border-hairline shrink-0 flex items-center gap-3">
          <h2 className="text-[14px] font-semibold text-ink">
            {t('settings_admin.mcp_tools_title', { name: server.name })}
          </h2>
          <span className="text-[11px] text-muted">
            {t('settings_admin.mcp_tools_subtitle', { slug: server.slug })}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={refresh.isPending}
              className="h-7 px-2 rounded border border-hairline text-[12px] text-charcoal hover:bg-surface disabled:text-muted"
            >
              {refresh.isPending
                ? t('settings_admin.mcp_tools_refreshing')
                : t('settings_admin.mcp_tools_refresh_btn')}
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3 text-[13px]">
          {/* UX 引导 · 首次进入(enabledTools=[]) 时显示醒目提示 · 否则隐藏 */}
          {server.enabledTools.length === 0 && (
            <div className="px-3 py-2 rounded text-[12px] text-warning bg-warning/5 border border-warning/30">
              ⚠ {t('settings_admin.mcp_tools_first_setup_hint')}
            </div>
          )}

          {error && (
            <div className="px-3 py-2 rounded text-[12px] text-danger bg-danger/5 border border-danger/20">
              {error}
            </div>
          )}

          {toolsQ.isLoading || refresh.isPending ? (
            <p className="text-[12px] text-stone italic">
              {t('settings_admin.mcp_tools_loading')}
            </p>
          ) : toolsQ.error ? (
            <div className="px-3 py-2 rounded text-[12px] text-danger bg-danger/5 border border-danger/20">
              <p className="font-medium mb-1">{t('settings_admin.mcp_tools_fetch_fail')}</p>
              <p className="text-stone">
                {toolsQ.error instanceof ApiError
                  ? ((toolsQ.error.body as { message?: string } | null)?.message ?? `${toolsQ.error.status}`)
                  : (toolsQ.error as Error).message}
              </p>
              <p className="mt-2 text-[11px] text-muted">
                {t('settings_admin.mcp_tools_fetch_fail_hint')}
              </p>
            </div>
          ) : tools.length === 0 ? (
            <p className="text-[12px] text-stone italic">
              {t('settings_admin.mcp_tools_empty')}
            </p>
          ) : (
            <>
              <div className="flex items-center gap-3 text-[11px] text-stone pb-2 border-b border-hairline-soft">
                <span>
                  {t('settings_admin.mcp_tools_count_summary', {
                    selected: checked.size,
                    total: tools.length,
                  })}
                </span>
                <div className="ml-auto flex gap-2">
                  <button
                    type="button"
                    onClick={selectAll}
                    className="text-primary hover:underline"
                  >
                    {t('settings_admin.mcp_tools_select_all')}
                  </button>
                  <button
                    type="button"
                    onClick={clearAll}
                    className="text-stone hover:text-ink"
                  >
                    {t('settings_admin.mcp_tools_clear_all')}
                  </button>
                </div>
              </div>

              <ul className="space-y-1.5">
                {tools.map((tool) => {
                  const isChecked = checked.has(tool.name);
                  const dangerous = isDangerous(tool.name);
                  return (
                    <li
                      key={tool.name}
                      className={
                        'flex items-start gap-2 p-2 rounded border ' +
                        (isChecked
                          ? dangerous
                            ? 'border-warning/40 bg-warning/5'
                            : 'border-primary/40 bg-primary/5'
                          : 'border-hairline bg-canvas hover:bg-surface-soft')
                      }
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggle(tool.name)}
                        className="mt-0.5 shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <code className="text-[12px] font-mono text-ink">
                            mcp_{server.slug}_{tool.name}
                          </code>
                          {dangerous && (
                            <span className="text-[10px] px-1 py-0.5 rounded bg-warning/15 text-warning border border-warning/30">
                              ⚠ {t('settings_admin.mcp_tools_dangerous_badge')}
                            </span>
                          )}
                        </div>
                        {tool.description && (
                          <p className="text-[11px] text-stone mt-0.5">
                            {tool.description}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>

              {dangerousChecked.length > 0 && (
                <div className="rounded border border-warning/30 bg-warning/5 p-2.5 text-[11px] text-warning">
                  ⚠ {t('settings_admin.mcp_tools_dangerous_warning', { count: dangerousChecked.length })}
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-5 h-12 border-t border-hairline shrink-0 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={patch.isPending}
            className="h-8 px-3 rounded text-[12px] text-charcoal hover:bg-surface disabled:text-muted"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={onSubmit}
            disabled={patch.isPending || toolsQ.isLoading}
            className="h-8 px-3 rounded bg-primary text-canvas text-[12px] font-medium hover:opacity-90 disabled:opacity-50"
          >
            {patch.isPending
              ? t('common.loading')
              : t('settings_admin.mcp_tools_save_btn')}
          </button>
        </div>
      </div>
    </div>
  );
}
