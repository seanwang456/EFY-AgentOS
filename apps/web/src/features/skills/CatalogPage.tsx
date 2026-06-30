/**
 * v0.2 M14 PR-B · 租户 Skill 共享库页面 /skills/catalog
 *
 * - 全 user 可见(viewer 也能浏览 · 安装时再 403 兜底)
 * - 列表按 installCount DESC · publishedAt DESC 排序
 * - 点击安装 → InstallModal · 选目标 workspace · 弹 bash 警告
 * - 监听 SSE tenant.skill_published 自动刷新
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { subscribeUserStream } from '../../lib/sse';
import { useCatalogList, type CatalogSkillDto } from './use-catalog';
import { InstallModal } from './InstallModal';

export function CatalogPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const list = useCatalogList();
  const [installing, setInstalling] = useState<CatalogSkillDto | null>(null);

  // SSE listener · publish / install_count 变化时刷新
  useEffect(() => {
    return subscribeUserStream({
      onEvent: (evt) => {
        if (evt.type === 'tenant.skill_published' || evt.type === 'tenant.skill_installed_count') {
          qc.invalidateQueries({ queryKey: ['skills', 'catalog'] });
        }
      },
    });
  }, [qc]);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-6 h-14 border-b border-hairline shrink-0 flex items-center gap-3">
        <h1 className="text-[15px] font-semibold text-ink">{t('skills.catalog_title')}</h1>
        <span className="text-[12px] text-stone">
          {t('skills.catalog_count_summary', { count: list.data?.length ?? 0 })}
        </span>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
        {list.isLoading && <p className="text-[12px] text-stone">{t('common.loading')}</p>}
        {list.error && <p className="text-[12px] text-danger">{t('skills.catalog_load_failed')}</p>}
        {list.data && list.data.length === 0 && (
          <p className="text-[13px] text-stone">{t('skills.catalog_empty')}</p>
        )}
        {list.data && list.data.length > 0 && (
          <table className="w-full text-[13px] border border-hairline rounded-md overflow-hidden">
            <thead className="bg-surface-soft text-[11px] text-stone uppercase">
              <tr>
                <th className="px-4 py-2.5 text-left font-medium">{t('skills.col_name')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('skills.col_description')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('skills.col_tools')}</th>
                <th className="px-3 py-2.5 text-left font-medium">{t('skills.col_publisher')}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t('skills.col_install_count')}</th>
                <th className="px-3 py-2.5 text-right font-medium">{t('skills.col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((s) => (
                <tr key={s.id} className="border-b border-hairline-soft hover:bg-surface-soft">
                  <td className="px-4 py-3 text-[13px] text-ink truncate">
                    {s.name}
                    {s.hasDangerousTool && (
                      <span
                        className="ml-2 inline-block px-1.5 py-0.5 rounded bg-warning/10 text-warning text-[10px]"
                        title={t('skills.bash_warning')}
                      >
                        ⚠ {t('skills.dangerous_badge')}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-[13px] text-stone truncate" title={s.description}>
                    {s.description}
                  </td>
                  <td className="px-3 py-3 text-[12px] text-stone truncate">
                    {s.allowedTools && s.allowedTools.length > 0
                      ? s.allowedTools.join(', ')
                      : t('skills.tools_all_label')}
                  </td>
                  <td className="px-3 py-3 text-[12px] text-stone truncate">
                    {s.publisherName ?? '—'}
                  </td>
                  <td className="px-3 py-3 text-[12px] text-stone text-right">{s.installCount}</td>
                  <td className="px-3 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => setInstalling(s)}
                      className="px-3 py-1 rounded bg-primary text-canvas text-[12px] font-medium hover:opacity-90"
                    >
                      {t('skills.btn_install')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {installing && (
        <InstallModal
          skill={installing}
          onClose={() => setInstalling(null)}
          onInstalled={() => list.refetch()}
        />
      )}
    </div>
  );
}
