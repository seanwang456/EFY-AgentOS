import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { extractApiMessage } from '../../runtime-config/use-runtime-config';
import {
  useRuntimeConfig,
  useUpdateRuntimeConfig,
  useRuntimes,
} from './use-runtime-fields';
import { SettingsField } from '../common';
import { RuntimeProcessTable } from './RuntimeProcessTable';

/**
 * v0.2 M16 PR4 · admin /settings?tab=runtime · agent runtime backend 选择。
 *
 * 红线 50/51:Conversation.runtime 创建时锁定 · 切换 activeRuntime 仅影响新对话。
 * v0.2 仅 'pi' 已注册;'claude-code' / 'direct-llm' v0.3+ 引入(此处显示但 disabled)。
 */
export function RuntimeSection() {
  const { t } = useTranslation();
  const cfg = useRuntimeConfig();
  const runtimes = useRuntimes();
  const update = useUpdateRuntimeConfig();

  const [activeRuntime, setActiveRuntime] = useState<string>('pi');
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  useEffect(() => {
    if (cfg.data) setActiveRuntime(cfg.data.activeRuntime || 'pi');
  }, [cfg.data]);

  const dirty = cfg.data ? activeRuntime !== cfg.data.activeRuntime : false;

  const onSave = async () => {
    setError(null);
    setOkMsg(null);
    try {
      await update.mutateAsync({ activeRuntime });
      setOkMsg(t('settings_admin.runtime_saved_ok'));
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

  const registered = new Set((runtimes.data ?? []).map((r) => r.name));
  // 已知 runtime 候选 · 未注册的显示但 disabled
  const candidates: Array<{ name: string; labelKey: string; tagKey: string }> = [
    { name: 'pi', labelKey: 'settings_admin.runtime_pi_label', tagKey: 'settings_admin.runtime_pi_tag' },
    { name: 'claude-code', labelKey: 'settings_admin.runtime_claude_label', tagKey: 'settings_admin.runtime_future_tag' },
    { name: 'direct-llm', labelKey: 'settings_admin.runtime_direct_label', tagKey: 'settings_admin.runtime_future_tag' },
  ];

  return (
    <div className="max-w-[720px] space-y-5">
      <div>
        <h2 className="text-[14px] font-medium text-ink mb-1">
          {t('settings_admin.runtime_title')}
        </h2>
        <p className="text-[12px] text-stone">{t('settings_admin.runtime_desc')}</p>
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
        label={t('settings_admin.runtime_active_label')}
        hint={t('settings_admin.runtime_active_hint')}
      >
        <div className="space-y-2">
          {candidates.map((c) => {
            const isRegistered = registered.has(c.name);
            return (
              <label
                key={c.name}
                className={
                  'flex items-center gap-3 px-3 py-2 rounded border ' +
                  (activeRuntime === c.name
                    ? 'border-primary bg-primary/5'
                    : 'border-hairline bg-surface') +
                  (isRegistered ? ' cursor-pointer' : ' opacity-50 cursor-not-allowed')
                }
              >
                <input
                  type="radio"
                  name="activeRuntime"
                  value={c.name}
                  checked={activeRuntime === c.name}
                  disabled={!isRegistered}
                  onChange={() => setActiveRuntime(c.name)}
                  className="cursor-pointer disabled:cursor-not-allowed"
                />
                <div className="flex-1">
                  <div className="text-[13px] text-ink font-medium">{t(c.labelKey)}</div>
                  <div className="text-[11px] text-stone">
                    {t(c.tagKey)}
                    {!isRegistered && (
                      <span className="ml-2 text-muted">
                        · {t('settings_admin.runtime_not_registered')}
                      </span>
                    )}
                  </div>
                </div>
              </label>
            );
          })}
        </div>
      </SettingsField>

      <div className="px-3 py-2 rounded text-[12px] text-muted bg-canvas border border-hairline-soft">
        {t('settings_admin.runtime_note_new_conv_only')}
      </div>

      <div>
        <button
          type="button"
          onClick={onSave}
          disabled={!dirty || update.isPending}
          className="px-4 py-1.5 rounded bg-primary text-canvas text-[13px] font-medium disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {update.isPending
            ? t('settings_admin.saving')
            : t('settings_admin.save')}
        </button>
      </div>

      {/* v0.2.2 M14 PR6 · sub-agent 启用状态 + 进程监控 */}
      <div className="pt-4 border-t border-hairline-soft space-y-3">
        <div>
          <h3 className="text-[13px] font-medium text-ink mb-1">
            {t('settings_admin.subagent_section_title')}
          </h3>
          <p className="text-[12px] text-stone">
            {t('settings_admin.subagent_section_desc')}
          </p>
        </div>
        <div className="px-3 py-2 rounded text-[12px] text-muted bg-canvas border border-hairline-soft">
          {t('settings_admin.subagent_env_hint')}
        </div>
        <RuntimeProcessTable />
      </div>
    </div>
  );
}
