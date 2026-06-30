import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { extractApiMessage } from '../../runtime-config/use-runtime-config';
import { useRuntimeConfig, useUpdateRuntimeConfig } from './use-runtime-fields';
import { SettingsField } from '../common';

export function PiConfigSection() {
  const { t } = useTranslation();
  const cfg = useRuntimeConfig();
  const update = useUpdateRuntimeConfig();

  const [npmPackage, setNpmPackage] = useState('');
  const [version, setVersion] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  useEffect(() => {
    if (cfg.data) {
      setNpmPackage(cfg.data.piNpmPackage);
      setVersion(cfg.data.piVersion);
    }
  }, [cfg.data]);

  const onSave = async () => {
    setError(null);
    setOkMsg(null);
    try {
      const next = await update.mutateAsync({
        piNpmPackage: npmPackage.trim(),
        piVersion: version.trim(),
      });
      setOkMsg(t('settings_admin.saved_ok_pi', { pkg: next.piNpmPackage, version: next.piVersion }));
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.save_fail'));
    }
  };

  const dirty = useMemo(() => {
    if (!cfg.data) return false;
    return (
      npmPackage.trim() !== cfg.data.piNpmPackage ||
      version.trim() !== cfg.data.piVersion
    );
  }, [npmPackage, version, cfg.data]);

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
        <h2 className="text-[14px] font-medium text-ink mb-1">{t('settings_admin.pi_title')}</h2>
        <p className="text-[12px] text-stone">
          {t('settings_admin.pi_desc_pre')}
          <strong>{t('settings_admin.pi_desc_em')}</strong>
          {t('settings_admin.pi_desc_post')}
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
        label={t('settings_admin.pi_field_pkg')}
        hint={t('settings_admin.pi_field_pkg_hint')}
      >
        <input
          type="text"
          value={npmPackage}
          onChange={(e) => setNpmPackage(e.target.value)}
          placeholder="@mariozechner/pi-coding-agent"
          className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
        />
      </SettingsField>

      <SettingsField
        label={t('settings_admin.pi_field_version')}
        hint={t('settings_admin.pi_field_version_hint')}
      >
        <input
          type="text"
          value={version}
          onChange={(e) => setVersion(e.target.value)}
          placeholder="0.73.1"
          className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
        />
      </SettingsField>

      <div className="px-3 py-2 rounded bg-surface-soft border border-hairline-soft text-[12px] text-stone">
        {t('settings_admin.pi_info_running')}
      </div>

      <div className="flex items-center gap-2 pt-2 border-t border-hairline-soft">
        <button
          type="button"
          onClick={onSave}
          disabled={update.isPending || !dirty || !npmPackage.trim() || !version.trim()}
          className="px-4 h-9 rounded bg-primary text-canvas text-[13px] font-medium hover:bg-primary/90 disabled:bg-muted disabled:text-canvas"
        >
          {update.isPending ? t('settings_admin.saving') : t('settings_admin.save')}
        </button>
        {!dirty && <span className="text-[11px] text-muted ml-2">{t('settings_admin.no_change')}</span>}
      </div>
    </div>
  );
}
