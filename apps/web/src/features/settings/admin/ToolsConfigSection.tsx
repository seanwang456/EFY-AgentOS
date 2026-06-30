import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { extractApiMessage } from '../../runtime-config/use-runtime-config';
import { useRuntimeConfig, useUpdateRuntimeConfig } from './use-runtime-fields';
import { SettingsField } from '../common';

const BASIC_TOOLS = ['read', 'grep', 'find', 'ls'] as const;
const WRITE_TOOLS = ['write', 'edit'] as const;
const DANGER_TOOLS = ['bash'] as const;

export function ToolsConfigSection() {
  const { t } = useTranslation();
  const cfg = useRuntimeConfig();
  const update = useUpdateRuntimeConfig();

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  useEffect(() => {
    if (cfg.data) {
      setSelected(new Set(cfg.data.allowedTools));
    }
  }, [cfg.data]);

  const toggle = (tool: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(tool)) next.delete(tool);
      else next.add(tool);
      return next;
    });
  };

  const hasBash = selected.has('bash');

  const onSave = async () => {
    setError(null);
    setOkMsg(null);
    try {
      const next = await update.mutateAsync({ allowedTools: Array.from(selected) });
      setOkMsg(t('settings_admin.tools_saved_ok', { n: next.allowedTools.length, tools: next.allowedTools.join(', ') }));
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.save_fail'));
    }
  };

  const dirty = useMemo(() => {
    if (!cfg.data) return false;
    const a = Array.from(selected).sort();
    const b = [...cfg.data.allowedTools].sort();
    return JSON.stringify(a) !== JSON.stringify(b);
  }, [selected, cfg.data]);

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
        <h2 className="text-[14px] font-medium text-ink mb-1">{t('settings_admin.tools_title')}</h2>
        <p className="text-[12px] text-stone">
          {t('settings_admin.tools_desc_pre')}
          <strong>{t('settings_admin.tools_desc_em')}</strong>
          {t('settings_admin.tools_desc_post')}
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
        label={t('settings_admin.tools_basic_label')}
        hint={t('settings_admin.tools_basic_hint')}
      >
        <div className="flex gap-2 flex-wrap">
          {BASIC_TOOLS.map((tk) => (
            <label
              key={tk}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-hairline bg-surface text-[13px] text-muted cursor-not-allowed select-none"
            >
              <input type="checkbox" checked readOnly disabled className="cursor-not-allowed" />
              <span>{tk}</span>
            </label>
          ))}
        </div>
      </SettingsField>

      <SettingsField
        label={t('settings_admin.tools_write_label')}
        hint={t('settings_admin.tools_write_hint')}
      >
        <div className="flex gap-2 flex-wrap">
          {WRITE_TOOLS.map((tk) => (
            <label
              key={tk}
              className={
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded border text-[13px] cursor-pointer transition-colors ' +
                (selected.has(tk)
                  ? 'bg-surface text-ink border-hairline'
                  : 'bg-canvas text-charcoal border-hairline hover:bg-surface-soft')
              }
            >
              <input
                type="checkbox"
                checked={selected.has(tk)}
                onChange={() => toggle(tk)}
                className="cursor-pointer"
              />
              <span>{tk}</span>
            </label>
          ))}
        </div>
      </SettingsField>

      <SettingsField
        label={t('settings_admin.tools_danger_label')}
        hint={
          <span>
            {t('settings_admin.tools_danger_hint_pre')}
            <strong className="text-danger">{t('settings_admin.tools_danger_hint_em')}</strong>
            {t('settings_admin.tools_danger_hint_post')}
          </span>
        }
      >
        <div className="flex gap-2 flex-wrap">
          {DANGER_TOOLS.map((tk) => (
            <label
              key={tk}
              className={
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded border text-[13px] cursor-pointer transition-colors ' +
                (selected.has(tk)
                  ? 'bg-danger/10 text-danger border-danger/40'
                  : 'bg-canvas text-charcoal border-hairline hover:bg-surface-soft')
              }
            >
              <input
                type="checkbox"
                checked={selected.has(tk)}
                onChange={() => toggle(tk)}
                className="cursor-pointer"
              />
              <span>{tk}</span>
              {selected.has(tk) && (
                <span className="text-[10px] ml-0.5 px-1 py-0.5 rounded bg-danger text-canvas font-medium">
                  {t('settings_admin.tools_danger_badge')}
                </span>
              )}
            </label>
          ))}
        </div>
      </SettingsField>

      {hasBash && (
        <div className="px-3 py-2 rounded bg-danger/5 border border-danger/20 text-[12px] text-danger">
          {t('settings_admin.tools_bash_warn_pre')}
          <code className="px-1 bg-canvas rounded">runtime_config.tools_changed</code>
          {t('settings_admin.tools_bash_warn_post')}
        </div>
      )}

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
