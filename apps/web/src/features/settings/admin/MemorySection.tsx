import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { extractApiMessage } from '../../runtime-config/use-runtime-config';
import {
  useMemoryProvider,
  useUpdateMemoryProvider,
  type MemoryProviderPatch,
} from './use-memory-provider';
import { SettingsField } from '../common';

/**
 * v0.2 M13 PR6 · Memory Provider section · 红线 36' admin-only。
 *
 * 当前只能选 builtin · 其他 mem0 / honcho / supermemory 选项 disabled "Coming Soon"。
 */
export function MemorySection() {
  const { t } = useTranslation();
  const cfg = useMemoryProvider();
  const update = useUpdateMemoryProvider();

  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  if (cfg.isLoading) {
    return <p className="text-[13px] text-stone">{t('settings_admin.loading')}</p>;
  }
  if (cfg.error) {
    return (
      <p className="text-[13px] text-danger">
        {t('settings_admin.load_failed_prefix', { msg: (cfg.error as Error).message })}
      </p>
    );
  }

  const current = cfg.data?.current;
  const available = cfg.data?.available ?? [];

  const handleSetProvider = async (kind: MemoryProviderPatch['providerKind']) => {
    setError(null);
    setOkMsg(null);
    try {
      await update.mutateAsync({ providerKind: kind });
      setOkMsg(t('settings_admin.memory_saved_ok'));
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.save_fail'));
    }
  };

  const toggleEnabled = async () => {
    if (!current) return;
    setError(null);
    setOkMsg(null);
    try {
      await update.mutateAsync({ enabled: !current.enabled });
      setOkMsg(t('settings_admin.memory_saved_ok'));
    } catch (err) {
      setError(extractApiMessage(err) ?? t('settings_admin.save_fail'));
    }
  };

  return (
    <div className="max-w-[720px] space-y-5">
      <div>
        <h2 className="text-[14px] font-medium text-ink mb-1">
          {t('settings_admin.memory_title')}
        </h2>
        <p className="text-[12px] text-stone whitespace-pre-wrap leading-relaxed">
          {t('settings_admin.memory_help')}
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

      <SettingsField label={t('settings_admin.memory_field_current')}>
        <div className="space-y-2">
          {available.map((p) => {
            const isActive = current?.providerKind === p.name;
            return (
              <button
                key={p.name}
                type="button"
                onClick={() => p.implemented && handleSetProvider(p.name as MemoryProviderPatch['providerKind'])}
                disabled={!p.implemented || update.isPending}
                className={`w-full flex items-center justify-between px-3 h-10 rounded border text-[13px] transition-colors ${
                  isActive
                    ? 'border-primary bg-primary/5 text-ink'
                    : p.implemented
                      ? 'border-hairline bg-canvas text-ink hover:border-primary/50'
                      : 'border-hairline-soft bg-surface text-muted cursor-not-allowed'
                }`}
              >
                <span className="font-medium">{p.name}</span>
                <span className="text-[11px]">
                  {!p.implemented
                    ? t('settings_admin.memory_coming_soon')
                    : isActive
                      ? t('settings_admin.memory_active')
                      : t('settings_admin.memory_switch_to')}
                </span>
              </button>
            );
          })}
        </div>
      </SettingsField>

      <SettingsField
        label={t('settings_admin.memory_field_enabled')}
        hint={t('settings_admin.memory_field_enabled_hint')}
      >
        <button
          type="button"
          onClick={toggleEnabled}
          disabled={update.isPending}
          className={`px-3 h-9 rounded text-[13px] font-medium border transition-colors ${
            current?.enabled
              ? 'border-primary bg-primary text-canvas hover:bg-primary/90'
              : 'border-hairline bg-canvas text-ink hover:border-primary/50'
          }`}
        >
          {current?.enabled
            ? t('settings_admin.memory_btn_disable')
            : t('settings_admin.memory_btn_enable')}
        </button>
      </SettingsField>

      {current?.updatedAt && (
        <p className="text-[11px] text-muted">
          {t('settings_admin.saved_at_prefix', {
            date: new Date(current.updatedAt).toLocaleString(),
          })}
        </p>
      )}
    </div>
  );
}
