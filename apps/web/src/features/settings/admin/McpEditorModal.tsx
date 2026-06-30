/**
 * docs/v0.2/23-mcp-bridge.md §6.1 · v0.2.2 M15 PR4
 * MCP server 基础配置编辑器(创建 + 编辑共用)。
 *
 * 字段:name / slug / transport(stdio/sse 二选一)/ command+args(stdio)/ url(sse)/ envVars(KV)
 * tool 白名单不在本 modal · 由 McpToolsModal 处理(创建完后再选)。
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../lib/api';
import {
  type CreateMcpServerInput,
  type McpServerDto,
  useCreateMcpServer,
  usePatchMcpServer,
} from './use-mcp';

interface Props {
  existing: McpServerDto | null;
  onClose: () => void;
  /** 传回保存后的 server · McpSection 用它判 "新建后是否要自动开 ToolsModal" */
  onSaved: (server: McpServerDto, wasCreate: boolean) => void;
}

interface EnvKv {
  key: string;
  value: string;
}

function emptyKv(): EnvKv {
  return { key: '', value: '' };
}

export function McpEditorModal({ existing, onClose, onSaved }: Props) {
  const { t } = useTranslation();
  const create = useCreateMcpServer();
  const patch = usePatchMcpServer();

  const [name, setName] = useState(existing?.name ?? '');
  const [slug, setSlug] = useState(existing?.slug ?? '');
  const [transport, setTransport] = useState<'stdio' | 'sse'>(
    existing?.transport ?? 'stdio',
  );
  const [command, setCommand] = useState(existing?.command ?? 'npx');
  const [argsText, setArgsText] = useState((existing?.args ?? []).join(' '));
  const [url, setUrl] = useState(existing?.url ?? '');
  // 编辑模式下 envVars 不预填(后端只回 mask 不回明文 · 改为"保留旧值"或"全替换")
  const [envKvs, setEnvKvs] = useState<EnvKv[]>(
    existing
      ? [emptyKv()]
      : [emptyKv()],
  );
  const [rotateEnvVars, setRotateEnvVars] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    if (!name.trim()) {
      setError(t('settings_admin.mcp_err_name_required'));
      return;
    }
    if (!/^[a-z0-9-]+$/.test(slug)) {
      setError(t('settings_admin.mcp_err_slug_format'));
      return;
    }
    if (transport === 'stdio' && !command.trim()) {
      setError(t('settings_admin.mcp_err_command_required'));
      return;
    }
    if (transport === 'sse' && !url.trim()) {
      setError(t('settings_admin.mcp_err_url_required'));
      return;
    }

    const args = transport === 'stdio'
      ? argsText.trim().split(/\s+/).filter((s) => s.length > 0)
      : undefined;

    // envVars:仅当创建或勾了 rotate 时才发(否则 undefined 表示不动)
    const envVars: Record<string, string> | undefined =
      !existing || rotateEnvVars
        ? Object.fromEntries(
            envKvs
              .map((kv) => [kv.key.trim(), kv.value.trim()] as const)
              .filter(([k, v]) => k.length > 0 && v.length > 0),
          )
        : undefined;

    const payload: CreateMcpServerInput = {
      name: name.trim(),
      slug: slug.trim(),
      transport,
      command: transport === 'stdio' ? command.trim() : undefined,
      args,
      url: transport === 'sse' ? url.trim() : undefined,
      envVars,
    };

    try {
      const saved = existing
        ? await patch.mutateAsync({ id: existing.id, input: payload })
        : await create.mutateAsync(payload);
      onSaved(saved, !existing);
    } catch (e) {
      if (e instanceof ApiError) {
        const body = e.body as { message?: string; formErrors?: string[] } | null;
        const msg =
          (body?.formErrors && body.formErrors[0]) ||
          body?.message ||
          `${e.status}`;
        setError(msg);
      } else {
        setError((e as Error).message);
      }
    }
  };

  const isPending = create.isPending || patch.isPending;

  return (
    <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4">
      <div className="bg-canvas border border-hairline rounded-md shadow-xl w-full max-w-[640px] max-h-[90vh] flex flex-col">
        <div className="px-5 h-12 border-b border-hairline shrink-0 flex items-center">
          <h2 className="text-[14px] font-semibold text-ink">
            {existing
              ? t('settings_admin.mcp_edit_title', { name: existing.name })
              : t('settings_admin.mcp_create_title')}
          </h2>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-[13px]">
          {error && (
            <div className="px-3 py-2 rounded text-[12px] text-danger bg-danger/5 border border-danger/20">
              {error}
            </div>
          )}

          <Field label={t('settings_admin.mcp_field_name')}>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="GitHub"
              maxLength={50}
              className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
            />
          </Field>

          <Field
            label={t('settings_admin.mcp_field_slug')}
            hint={t('settings_admin.mcp_field_slug_hint')}
          >
            <input
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
              placeholder="github"
              maxLength={30}
              disabled={!!existing}
              className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary disabled:text-muted disabled:bg-surface"
            />
          </Field>

          <Field label={t('settings_admin.mcp_field_transport')}>
            <div className="flex gap-3 text-[12px]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="transport"
                  value="stdio"
                  checked={transport === 'stdio'}
                  onChange={() => setTransport('stdio')}
                />
                <span>stdio</span>
                <span className="text-muted">
                  {t('settings_admin.mcp_field_transport_stdio_hint')}
                </span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="transport"
                  value="sse"
                  checked={transport === 'sse'}
                  onChange={() => setTransport('sse')}
                />
                <span>sse</span>
                <span className="text-muted">
                  {t('settings_admin.mcp_field_transport_sse_hint')}
                </span>
              </label>
            </div>
          </Field>

          {transport === 'stdio' ? (
            <>
              <Field label={t('settings_admin.mcp_field_command')}>
                <input
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx"
                  maxLength={200}
                  className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink font-mono focus:outline-none focus:border-primary"
                />
              </Field>
              <Field
                label={t('settings_admin.mcp_field_args')}
                hint={t('settings_admin.mcp_field_args_hint')}
              >
                <input
                  type="text"
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  placeholder="-y @modelcontextprotocol/server-github"
                  className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink font-mono focus:outline-none focus:border-primary"
                />
              </Field>
            </>
          ) : (
            <Field label={t('settings_admin.mcp_field_url')}>
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://mcp.example.com/sse"
                maxLength={500}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink font-mono focus:outline-none focus:border-primary"
              />
            </Field>
          )}

          {/* envVars · 编辑模式默认隐藏 · 点 "更换 envVars" 才展开 */}
          {existing && !rotateEnvVars ? (
            <div className="rounded border border-hairline-soft bg-surface-soft p-3 text-[12px]">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-stone mb-1">
                    {t('settings_admin.mcp_envvars_current_label')}
                  </p>
                  {existing.envVarsMasked &&
                  Object.keys(existing.envVarsMasked).length > 0 ? (
                    <ul className="space-y-0.5 font-mono text-[11px]">
                      {Object.entries(existing.envVarsMasked).map(([k, v]) => (
                        <li key={k}>
                          <span className="text-ink">{k}</span>
                          <span className="text-muted"> = {v}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-muted italic">
                      {t('settings_admin.mcp_envvars_none')}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setRotateEnvVars(true)}
                  className="text-[12px] text-primary hover:underline shrink-0"
                >
                  {t('settings_admin.mcp_envvars_rotate_btn')}
                </button>
              </div>
            </div>
          ) : (
            <Field
              label={t('settings_admin.mcp_field_envvars')}
              hint={
                existing
                  ? t('settings_admin.mcp_envvars_rotate_hint')
                  : t('settings_admin.mcp_envvars_hint')
              }
            >
              <div className="space-y-1.5">
                {envKvs.map((kv, idx) => (
                  <div key={idx} className="flex gap-1.5">
                    <input
                      type="text"
                      value={kv.key}
                      onChange={(e) => {
                        const next = [...envKvs];
                        next[idx] = { ...kv, key: e.target.value };
                        setEnvKvs(next);
                      }}
                      placeholder="GITHUB_TOKEN"
                      maxLength={100}
                      className="flex-1 h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink font-mono focus:outline-none focus:border-primary"
                    />
                    <input
                      type="password"
                      value={kv.value}
                      onChange={(e) => {
                        const next = [...envKvs];
                        next[idx] = { ...kv, value: e.target.value };
                        setEnvKvs(next);
                      }}
                      placeholder="ghp_xxx..."
                      maxLength={2000}
                      className="flex-1 h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
                    />
                    <button
                      type="button"
                      onClick={() => setEnvKvs(envKvs.filter((_, i) => i !== idx))}
                      disabled={envKvs.length === 1}
                      className="h-9 w-9 rounded text-stone hover:text-danger disabled:text-muted"
                    >
                      ×
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setEnvKvs([...envKvs, emptyKv()])}
                  className="text-[12px] text-primary hover:underline"
                >
                  + {t('settings_admin.mcp_envvars_add_btn')}
                </button>
                {existing && rotateEnvVars && (
                  <button
                    type="button"
                    onClick={() => {
                      setRotateEnvVars(false);
                      setEnvKvs([emptyKv()]);
                    }}
                    className="text-[12px] text-stone hover:text-ink ml-3"
                  >
                    {t('common.cancel')}
                  </button>
                )}
              </div>
            </Field>
          )}
        </div>

        <div className="px-5 h-12 border-t border-hairline shrink-0 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isPending}
            className="h-8 px-3 rounded text-[12px] text-charcoal hover:bg-surface disabled:text-muted"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={onSubmit}
            disabled={isPending}
            className="h-8 px-3 rounded bg-primary text-canvas text-[12px] font-medium hover:opacity-90 disabled:opacity-50"
          >
            {isPending
              ? t('common.loading')
              : existing
                ? t('common.save')
                : t('settings_admin.mcp_create_btn')}
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="block text-[12px] font-medium text-charcoal mb-1">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-[11px] text-muted">{hint}</p>}
    </div>
  );
}
