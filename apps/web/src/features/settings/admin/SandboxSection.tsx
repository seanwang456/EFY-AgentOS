import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { extractApiMessage } from '../../runtime-config/use-runtime-config';
import { useRuntimeConfig, useUpdateRuntimeConfig } from './use-runtime-fields';
import { SettingsField } from '../common';

// v0.2 M12 PR4 修订 · L1 只保留代码注入 / 反弹 shell 类(workspace 边界正交的攻击)
// 已删:rm -r/-R 通用 / sudo / mkfs / dd / shutdown / reboot / chmod 777(workspace 内自由)
const LAYER1_PATTERNS = [
  'curl | sh · wget | bash · pipe-to-shell',
  'base64 | sh · python | sh · perl | sh(编码/解释器绕过)',
  'nc -e · netcat reverse shell',
  '/dev/tcp/ · bash 反弹 shell',
];

export function SandboxSection() {
  const { t } = useTranslation();
  const cfg = useRuntimeConfig();
  const update = useUpdateRuntimeConfig();

  const [patternsText, setPatternsText] = useState('');
  const [networkAudit, setNetworkAudit] = useState(true);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  useEffect(() => {
    if (cfg.data) {
      const rules = cfg.data.bashSandboxRules ?? null;
      setPatternsText((rules?.customBlockPatterns ?? []).join('\n'));
      setNetworkAudit(rules?.networkAuditEnabled ?? true);
      setDisabled(rules?.disabled === true);
    }
  }, [cfg.data]);

  const dirty = useMemo(() => {
    if (!cfg.data) return false;
    const currentPatterns = patternsText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const savedPatterns = cfg.data.bashSandboxRules?.customBlockPatterns ?? [];
    const savedAudit = cfg.data.bashSandboxRules?.networkAuditEnabled ?? true;
    const savedDisabled = cfg.data.bashSandboxRules?.disabled === true;
    const patternsEq =
      JSON.stringify([...currentPatterns]) === JSON.stringify([...savedPatterns]);
    return !patternsEq || networkAudit !== savedAudit || disabled !== savedDisabled;
  }, [cfg.data, patternsText, networkAudit, disabled]);

  const onSave = async () => {
    setError(null);
    setOkMsg(null);
    try {
      const patterns = patternsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of patterns) {
        try {
          new RegExp(p, 'i');
        } catch {
          setError(t('settings_admin.sandbox_invalid_regex', { pat: p }));
          return;
        }
      }
      await update.mutateAsync({
        bashSandboxRules: {
          customBlockPatterns: patterns,
          networkAuditEnabled: networkAudit,
          disabled,
        },
      });
      setOkMsg(t('settings_admin.sandbox_saved_ok'));
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.save_fail'));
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
        <h2 className="text-[14px] font-medium text-ink mb-1">{t('settings_admin.sandbox_title')}</h2>
        <p className="text-[12px] text-stone">{t('settings_admin.sandbox_desc')}</p>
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

      {/* admin full-access toggle · 高显著红色警告 */}
      <div className={
        'p-4 rounded border-2 ' +
        (disabled
          ? 'border-danger bg-danger/5'
          : 'border-hairline bg-surface')
      }>
        <label className="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={disabled}
            onChange={(e) => setDisabled(e.target.checked)}
            className="mt-1 cursor-pointer"
          />
          <div className="flex-1">
            <div className="text-[13px] font-medium text-ink">
              {disabled
                ? <span className="text-danger">⚠️ {t('settings_admin.sandbox_disabled_on_title')}</span>
                : t('settings_admin.sandbox_disabled_off_title')
              }
            </div>
            <p className="text-[12px] text-stone mt-1">
              {t('settings_admin.sandbox_disabled_desc')}
            </p>
            {disabled && (
              <p className="text-[12px] text-danger mt-2">
                <strong>{t('settings_admin.sandbox_disabled_warning_strong')}</strong>
                {t('settings_admin.sandbox_disabled_warning_rest')}
              </p>
            )}
          </div>
        </label>
      </div>

      {/* L1/L3/L4 在 disabled 时 grey out · 视觉提示已被 bypass */}
      <div className={disabled ? 'opacity-40 pointer-events-none' : ''}>
        <SettingsField
          label={t('settings_admin.sandbox_layer1_label')}
          hint={t('settings_admin.sandbox_layer1_hint')}
        >
          <ul className="text-[12px] text-muted space-y-0.5 pl-4 list-disc">
            {LAYER1_PATTERNS.map((p) => (
              <li key={p}>
                <code className="text-[12px] bg-surface px-1 rounded">{p}</code>
              </li>
            ))}
          </ul>
        </SettingsField>

        <SettingsField
          label={t('settings_admin.sandbox_layer3_label')}
          hint={t('settings_admin.sandbox_layer3_hint')}
        >
          <textarea
            value={patternsText}
            onChange={(e) => setPatternsText(e.target.value)}
            placeholder={t('settings_admin.sandbox_layer3_placeholder')}
            className="w-full h-32 px-3 py-2 rounded border border-hairline bg-canvas text-[13px] text-ink font-mono focus:outline-none focus:border-primary"
            spellCheck={false}
            disabled={disabled}
          />
        </SettingsField>

        <SettingsField
          label={t('settings_admin.sandbox_layer4_label')}
          hint={t('settings_admin.sandbox_layer4_hint')}
        >
          <label className="inline-flex items-center gap-2 text-[13px] text-ink cursor-pointer">
            <input
              type="checkbox"
              checked={networkAudit}
              onChange={(e) => setNetworkAudit(e.target.checked)}
              className="cursor-pointer"
              disabled={disabled}
            />
            <span>{t('settings_admin.sandbox_layer4_toggle')}</span>
          </label>
        </SettingsField>
      </div>

      <div className="flex items-center gap-2 pt-2 border-t border-hairline-soft">
        <button
          type="button"
          onClick={onSave}
          disabled={update.isPending || !dirty}
          className="px-4 h-9 rounded bg-primary text-canvas text-[13px] font-medium hover:bg-primary/90 disabled:bg-muted disabled:text-canvas"
        >
          {update.isPending ? t('settings_admin.saving') : t('settings_admin.save')}
        </button>
        {!dirty && (
          <span className="text-[11px] text-muted ml-2">{t('settings_admin.no_change')}</span>
        )}
        {cfg.data?.updatedAt && (
          <span className="text-[11px] text-muted ml-2">
            {t('settings_admin.saved_at_prefix', { date: new Date(cfg.data.updatedAt).toLocaleString() })}
          </span>
        )}
      </div>
    </div>
  );
}
