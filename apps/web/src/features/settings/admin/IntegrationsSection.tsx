import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  extractApiMessage,
  useLlmConfig,
  useUpdateLlmConfig,
} from '../../runtime-config/use-runtime-config';
import {
  useInstallWebSearch,
  useTestWebSearch,
  useWebSearchStatus,
} from './use-integrations';
import { SettingsField } from '../common';

export function IntegrationsSection() {
  const { t } = useTranslation();
  const cfg = useLlmConfig();
  const update = useUpdateLlmConfig();
  const status = useWebSearchStatus();
  const install = useInstallWebSearch();
  const test = useTestWebSearch();

  const [tavilyInput, setTavilyInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const onSaveTavily = async () => {
    setError(null);
    setOkMsg(null);
    if (!tavilyInput.trim()) {
      setError(t('settings_admin.integrations_tavily_required'));
      return;
    }
    try {
      const r = await update.mutateAsync({ tavilyApiKey: tavilyInput.trim() });
      setTavilyInput('');
      setOkMsg(
        r.tavilyApiKeyMask
          ? t('settings_admin.integrations_tavily_saved_with_mask', { mask: r.tavilyApiKeyMask })
          : t('settings_admin.integrations_tavily_saved_no_key'),
      );
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.save_fail'));
    }
  };

  const onClearTavily = async () => {
    setError(null);
    setOkMsg(null);
    if (!confirm(t('settings_admin.integrations_tavily_clear_confirm'))) return;
    try {
      await update.mutateAsync({ tavilyApiKey: null });
      setOkMsg(t('settings_admin.integrations_tavily_cleared'));
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.llm_clear_fail'));
    }
  };

  const onInstall = async () => {
    setError(null);
    setOkMsg(null);
    try {
      const r = await install.mutateAsync();
      setOkMsg(
        t('settings_admin.integrations_skill_install_ok', {
          verb: r.created
            ? t('settings_admin.integrations_skill_install_verb_created')
            : t('settings_admin.integrations_skill_install_verb_reset'),
          path: r.skillMdPath,
        }),
      );
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.integrations_skill_install_fail'));
    }
  };

  const onTest = async () => {
    setError(null);
    setOkMsg(null);
    try {
      const r = await test.mutateAsync('what is EFY Agent OS');
      if (r.ok) {
        setOkMsg(
          t('settings_admin.integrations_test_ok', {
            ms: r.elapsedMs,
            count: r.resultCount,
            title: r.results?.[0]?.title?.slice(0, 60) ?? '—',
          }),
        );
      } else {
        setError(
          t('settings_admin.integrations_test_fail', { status: r.status, err: JSON.stringify(r.error).slice(0, 200) }),
        );
      }
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.integrations_test_default_fail'));
    }
  };

  const tavilyMask = cfg.data?.tavilyApiKeyMask ?? null;
  const tavilyConfigured = !!tavilyMask;

  return (
    <div className="max-w-[760px] space-y-6">
      <div>
        <h2 className="text-[14px] font-medium text-ink mb-1">{t('settings_admin.integrations_title')}</h2>
        <p className="text-[12px] text-stone">{t('settings_admin.integrations_desc')}</p>
      </div>

      {error && (
        <div className="px-3 py-2 rounded text-[12px] text-danger bg-danger/5 border border-danger/20">
          {error}
        </div>
      )}
      {okMsg && (
        <div className="px-3 py-2 rounded text-[12px] text-success-text bg-success-bg border border-hairline-soft whitespace-pre-wrap">
          {okMsg}
        </div>
      )}

      <div className="p-4 rounded border border-hairline bg-canvas space-y-4">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[13px] font-semibold text-ink">{t('settings_admin.integrations_tavily_title')}</h3>
          <span className="text-[11px] text-muted">{t('settings_admin.integrations_tavily_subtitle')}</span>
        </div>

        <SettingsField
          label={t('settings_admin.llm_field_apikey')}
          hint={
            tavilyConfigured
              ? t('settings_admin.integrations_apikey_hint_configured', { mask: tavilyMask })
              : t('settings_admin.integrations_apikey_hint_unset')
          }
        >
          <div className="flex items-center gap-2">
            <input
              type="password"
              value={tavilyInput}
              onChange={(e) => setTavilyInput(e.target.value)}
              placeholder={
                tavilyConfigured
                  ? `••••••••••••${(tavilyMask ?? '').replace(/^\.+/, '')}`
                  : t('settings_admin.integrations_apikey_placeholder_unset')
              }
              className="flex-1 h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
            />
            {tavilyConfigured && (
              <button
                type="button"
                onClick={onClearTavily}
                disabled={update.isPending}
                className="px-3 h-9 rounded text-[12px] text-stone hover:bg-danger/10 hover:text-danger disabled:text-muted"
              >
                {t('settings_admin.integrations_btn_clear')}
              </button>
            )}
          </div>
        </SettingsField>

        <div className="flex items-center gap-2 pt-2 border-t border-hairline-soft">
          <button
            type="button"
            onClick={onSaveTavily}
            disabled={update.isPending || !tavilyInput.trim()}
            className="px-4 h-9 rounded bg-primary text-canvas text-[13px] font-medium hover:bg-primary/90 disabled:bg-muted"
          >
            {update.isPending ? t('settings_admin.integrations_btn_saving') : t('settings_admin.integrations_btn_save')}
          </button>
          <button
            type="button"
            onClick={onTest}
            disabled={!tavilyConfigured || test.isPending}
            className="px-4 h-9 rounded border border-hairline text-[13px] text-charcoal hover:bg-surface disabled:text-muted disabled:bg-surface"
          >
            {test.isPending ? t('settings_admin.integrations_btn_testing') : t('settings_admin.integrations_btn_test')}
          </button>
        </div>
      </div>

      <div className="p-4 rounded border border-hairline bg-canvas space-y-3">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[13px] font-semibold text-ink">{t('settings_admin.integrations_skill_title')}</h3>
          <span className="text-[11px] text-muted">{t('settings_admin.integrations_skill_subtitle')}</span>
        </div>

        {status.isLoading ? (
          <p className="text-[12px] text-stone">{t('settings_admin.integrations_skill_loading')}</p>
        ) : status.data ? (
          <div className="grid grid-cols-2 gap-3 text-[12px]">
            <Cell
              label={t('settings_admin.integrations_skill_cell_db')}
              value={status.data.skillInstalled ? t('settings_admin.integrations_skill_installed') : t('settings_admin.integrations_skill_uninstalled')}
              bad={!status.data.skillInstalled}
            />
            <Cell
              label={t('settings_admin.integrations_skill_cell_md')}
              value={status.data.skillMdExists ? t('settings_admin.integrations_skill_md_exists') : t('settings_admin.integrations_skill_md_missing')}
              bad={!status.data.skillMdExists}
            />
            <Cell
              label={t('settings_admin.integrations_skill_cell_tavily')}
              value={status.data.tavilyConfigured ? t('settings_admin.integrations_skill_tavily_set') : t('settings_admin.integrations_skill_tavily_unset')}
              bad={!status.data.tavilyConfigured}
            />
            <Cell
              label={t('settings_admin.integrations_skill_cell_updated')}
              value={
                status.data.skillUpdatedAt
                  ? new Date(status.data.skillUpdatedAt).toLocaleString()
                  : '—'
              }
            />
            {status.data.skillPath && (
              <div className="col-span-2">
                <span className="text-stone uppercase tracking-wider text-[10px]">
                  {t('settings_admin.integrations_skill_path')}
                </span>
                <p className="font-mono text-[11px] text-charcoal break-all mt-0.5">
                  {status.data.skillPath}/SKILL.md
                </p>
              </div>
            )}
          </div>
        ) : null}

        <div className="flex items-center gap-2 pt-3 border-t border-hairline-soft">
          <button
            type="button"
            onClick={onInstall}
            disabled={install.isPending}
            className="px-4 h-9 rounded bg-primary text-canvas text-[13px] font-medium hover:bg-primary/90 disabled:bg-muted"
          >
            {install.isPending
              ? t('settings_admin.integrations_skill_installing')
              : status.data?.skillInstalled
                ? t('settings_admin.integrations_skill_reset')
                : t('settings_admin.integrations_skill_install')}
          </button>
          {status.data?.skillInstalled && status.data.skillRowId && (
            <a
              href={`/admin/skills`}
              className="px-4 h-9 inline-flex items-center rounded border border-hairline text-[13px] text-charcoal hover:bg-surface"
            >
              {t('settings_admin.integrations_skill_view_link')}
            </a>
          )}
        </div>

        <div className="px-3 py-2 rounded bg-surface-soft border border-hairline-soft text-[11px] text-stone">
          {t('settings_admin.integrations_skill_info')}
        </div>
      </div>
    </div>
  );
}

function Cell({
  label,
  value,
  bad,
}: {
  label: string;
  value: string;
  bad?: boolean;
}) {
  return (
    <div>
      <div className="text-stone uppercase tracking-wider text-[10px] mb-0.5">
        {label}
      </div>
      <div
        className={
          'text-[13px] ' + (bad ? 'text-danger' : 'text-ink font-medium')
        }
      >
        {value}
      </div>
    </div>
  );
}
