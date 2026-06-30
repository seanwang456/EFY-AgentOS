import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  extractApiMessage,
  useLlmConfig,
  useUpdateLlmConfig,
  type PatchLlmConfigInput,
} from '../../runtime-config/use-runtime-config';
import { SettingsField } from '../common';

export function LlmConfigSection() {
  const { t } = useTranslation();
  const cfg = useLlmConfig();
  const update = useUpdateLlmConfig();

  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  useEffect(() => {
    if (cfg.data) {
      setBaseUrl(cfg.data.llmBaseUrl ?? '');
      setModel(cfg.data.llmModel ?? '');
    }
  }, [cfg.data]);

  const onSave = async () => {
    setError(null);
    setOkMsg(null);
    const patch: PatchLlmConfigInput = {
      llmBaseUrl: baseUrl.trim() || null,
      llmModel: model.trim() || null,
    };
    if (apiKey.trim()) {
      patch.llmApiKey = apiKey.trim();
    }
    try {
      const next = await update.mutateAsync(patch);
      setApiKey('');
      setOkMsg(
        next.llmApiKeyMask
          ? t('settings_admin.llm_saved_with_key', { mask: next.llmApiKeyMask })
          : t('settings_admin.llm_saved_no_key'),
      );
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.save_fail'));
    }
  };

  const onClearKey = async () => {
    setError(null);
    setOkMsg(null);
    if (!confirm(t('settings_admin.llm_clear_confirm'))) return;
    try {
      await update.mutateAsync({ llmApiKey: null });
      setApiKey('');
      setOkMsg(t('settings_admin.llm_cleared_ok'));
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.llm_clear_fail'));
    }
  };

  if (cfg.isLoading) return <p className="text-[13px] text-stone">{t('settings_admin.loading')}</p>;
  if (cfg.error) {
    return (
      <p className="text-[13px] text-danger">
        {t('settings_admin.load_failed_prefix', { msg: (cfg.error as Error).message })}
      </p>
    );
  }

  return (
    <div className="max-w-[720px] space-y-5">
      <div>
        <h2 className="text-[14px] font-medium text-ink mb-1">{t('settings_admin.llm_title')}</h2>
        <p className="text-[12px] text-stone whitespace-pre-wrap leading-relaxed">
          {t('settings_admin.llm_help')}
        </p>
      </div>

      {error && (
        <div className="px-3 py-2 rounded text-[12px] text-danger bg-danger/5 border border-danger/20">
          {error}
        </div>
      )}
      {okMsg && (
        <div className="px-3 py-2 rounded text-[12px] text-success-text bg-success-bg border border-hairline-soft">
          {okMsg}
        </div>
      )}

      <SettingsField
        label={t('settings_admin.llm_field_provider')}
        hint={t('settings_admin.llm_field_provider_hint')}
      >
        <input
          type="text"
          value={cfg.data?.llmProvider ?? 'openai-compatible'}
          disabled
          className="w-full h-9 px-3 rounded border border-hairline bg-surface text-[13px] text-muted"
        />
      </SettingsField>

      <SettingsField label={t('settings_admin.llm_field_base_url')}>
        <input
          type="text"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://api.deepseek.com/v1"
          className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
        />
      </SettingsField>

      <SettingsField label={t('settings_admin.llm_field_model')}>
        <input
          type="text"
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder="deepseek-chat / gpt-4o-mini / moonshot-v1-8k"
          className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
        />
      </SettingsField>

      <SettingsField
        label={t('settings_admin.llm_field_apikey')}
        hint={
          cfg.data?.llmApiKeyMask
            ? t('settings_admin.llm_apikey_hint_configured', { mask: cfg.data.llmApiKeyMask })
            : t('settings_admin.llm_apikey_hint_unset')
        }
      >
        <div className="flex items-center gap-2">
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              cfg.data?.llmApiKeyMask
                ? `••••••••••••${cfg.data.llmApiKeyMask.replace(/^\.+/, '')}`
                : t('settings_admin.llm_apikey_placeholder_unset')
            }
            className="flex-1 h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
          />
          {cfg.data?.llmApiKeyMask && (
            <button
              type="button"
              onClick={onClearKey}
              disabled={update.isPending}
              className="px-3 h-9 rounded text-[12px] text-stone hover:bg-danger/10 hover:text-danger disabled:text-muted"
            >
              {t('settings_admin.llm_btn_clear')}
            </button>
          )}
        </div>
      </SettingsField>

      <div className="flex items-center gap-2 pt-2 border-t border-hairline-soft">
        <button
          type="button"
          onClick={onSave}
          disabled={update.isPending}
          className="px-4 h-9 rounded bg-primary text-canvas text-[13px] font-medium hover:bg-primary/90 disabled:bg-muted"
        >
          {update.isPending ? t('settings_admin.saving') : t('settings_admin.save')}
        </button>
        {cfg.data?.updatedAt && (
          <span className="text-[11px] text-muted ml-2">
            {t('settings_admin.saved_at_prefix', { date: new Date(cfg.data.updatedAt).toLocaleString() })}
          </span>
        )}
      </div>
    </div>
  );
}
