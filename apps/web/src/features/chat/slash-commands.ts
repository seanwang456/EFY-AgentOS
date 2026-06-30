import { api } from '../../lib/api';
import type { RuntimeHealthDto } from '@efy/shared';
import type { CompactDetails, StreamMessage } from './conversation-context';
import i18n from '../../i18n';

export interface SlashContext {
  conversationId: string;
  abort: () => Promise<void>;
  createNew: () => Promise<void>;
  /** 追加 system message,返回该 message 的 id 用于后续 update */
  appendSystemMessage: (
    content: string,
    extra?: Partial<Pick<StreamMessage, '_compacting' | '_compactDetails'>>,
  ) => string;
  updateMessage: (messageId: string, patch: Partial<StreamMessage>) => void;
  /** 合并后的完整注册表(client + 后端 /api/runtime/commands + pi-builtin),供 /help 列举 */
  registry: ReadonlyArray<SlashCommand>;
}

export type SlashKind = 'client' | 'efy-shortcut' | 'pi-builtin';

export interface SlashCommand {
  name: string;
  desc: string;
  /**
   * client       — 纯前端实现
   * efy-shortcut — EFY 在 Pi 之上加的便捷端点(走 /api/...)
   * pi-builtin   — Pi 内置命令(在 EFY 中暂未启用,只展示 + 提示)
   */
  kind: SlashKind;
  exec: (ctx: SlashContext) => void | Promise<void>;
  /** pi-builtin 在 EFY 暂未启用时 true,菜单 muted、点击只提示 */
  disabled?: boolean;
}

/**
 * 客户端注册的命令。factory 模式 — desc 在调用时通过 i18n.t 取最新语言,
 * use-slash-registry 通过 useMemo + i18n.language 依赖触发重 build。
 */
export function getClientCommands(): ReadonlyArray<SlashCommand> {
  return [
    {
      name: 'abort',
      desc: i18n.t('slash.abort_desc'),
      kind: 'client',
      exec: async (ctx) => {
        await ctx.abort();
        ctx.appendSystemMessage(i18n.t('slash.abort_sent'));
      },
    },
    {
      name: 'new',
      desc: i18n.t('slash.new_desc'),
      kind: 'client',
      exec: async (ctx) => {
        await ctx.createNew();
      },
    },
    {
      name: 'help',
      desc: i18n.t('slash.help_desc'),
      kind: 'client',
      exec: (ctx) => {
        const groups: Record<SlashKind, SlashCommand[]> = {
          client: [],
          'efy-shortcut': [],
          'pi-builtin': [],
        };
        for (const c of ctx.registry) groups[c.kind].push(c);

        const colCmd = i18n.t('slash.help_col_cmd');
        const colDesc = i18n.t('slash.help_col_desc');
        const unavailableTag = i18n.t('slash.help_unavailable_tag');

        const renderGroup = (title: string, list: SlashCommand[]): string[] => {
          if (list.length === 0) return [];
          return [
            `### ${title}`,
            '',
            `| ${colCmd} | ${colDesc} |`,
            '|---|---|',
            ...list.map(
              (c) =>
                `| \`/${c.name}\`${c.disabled ? ` *${unavailableTag}*` : ''} | ${c.desc} |`,
            ),
            '',
          ];
        };

        ctx.appendSystemMessage(
          [
            ...renderGroup(i18n.t('slash.help_section_client'), groups.client),
            ...renderGroup(i18n.t('slash.help_section_shortcut'), groups['efy-shortcut']),
            ...renderGroup(i18n.t('slash.help_section_pi'), groups['pi-builtin']),
            i18n.t('slash.help_footer'),
          ].join('\n'),
        );
      },
    },
    {
      name: 'compact',
      desc: i18n.t('slash.compact_desc'),
      kind: 'efy-shortcut',
      exec: async (ctx) => {
        const placeholderId = ctx.appendSystemMessage(i18n.t('chat.compact_placeholder'), {
          _compacting: true,
        });
        const startedAt = Date.now();
        const timeout = window.setTimeout(() => {
          ctx.updateMessage(placeholderId, {
            _compacting: false,
            _compactError: {
              error: i18n.t('chat.compact_timeout_msg'),
              durationMs: Date.now() - startedAt,
            },
            content: i18n.t('chat.compact_timeout_label'),
          });
        }, 90_000);

        try {
          await api(`/api/conversations/${ctx.conversationId}/compact`, { method: 'POST' });
        } catch (e) {
          ctx.updateMessage(placeholderId, {
            _compacting: false,
            _compactError: {
              error: (e as Error).message || i18n.t('chat.unknown_error'),
              durationMs: Date.now() - startedAt,
            },
            content: i18n.t('chat.compact_fail_label'),
          });
        } finally {
          window.clearTimeout(timeout);
        }
      },
    },
    {
      name: 'runtime',
      desc: i18n.t('slash.runtime_desc'),
      kind: 'client',
      exec: async (ctx) => {
        try {
          const h = await api<RuntimeHealthDto>('/api/runtime/health');
          const bytes =
            h.fileStorageAvailableBytes != null
              ? i18n.t('slash.runtime_disk_gb_available', {
                  gb: (h.fileStorageAvailableBytes / 1_073_741_824).toFixed(2),
                })
              : '–';
          ctx.appendSystemMessage(
            [
              `### ${i18n.t('slash.runtime_title')}`,
              i18n.t('slash.runtime_status_label_line', {
                status: h.connected
                  ? i18n.t('slash.runtime_status_connected')
                  : i18n.t('slash.runtime_status_disconnected'),
              }),
              i18n.t('slash.runtime_pipath_line', { path: h.piPath ?? '–' }),
              i18n.t('slash.runtime_version_line', { version: h.version ?? '–' }),
              i18n.t('slash.runtime_active_session_line', { n: h.activeSessionCount }),
              i18n.t('slash.runtime_workspace_root_line', { path: h.workspaceRoot }),
              i18n.t('slash.runtime_session_root_line', { path: h.sessionRoot }),
              i18n.t('slash.runtime_disk_line', { info: bytes }),
              i18n.t('slash.runtime_checked_at_line', { time: h.checkedAt }),
            ].join('\n'),
          );
        } catch (e) {
          ctx.appendSystemMessage(
            i18n.t('slash.runtime_fail', { msg: (e as Error).message }),
          );
        }
      },
    },
  ];
}

/** 后端返回的服务端命令描述(/api/runtime/commands)。 */
export interface ServerCommandDto {
  name: string;
  desc: string;
  /** M4 起返回 kind: 'efy-shortcut'(默认)| 'pi-builtin'。旧后端不返时默认 efy-shortcut */
  kind?: 'efy-shortcut' | 'pi-builtin';
  /** 命令对应的 API 路径(支持 :id 占位) */
  path?: string;
  /** HTTP 方法,默认 POST */
  method?: 'POST' | 'PATCH' | 'DELETE';
}

export function wrapServerCommand(s: ServerCommandDto): SlashCommand {
  const kind: SlashKind = s.kind ?? 'efy-shortcut';
  return {
    name: s.name,
    desc: s.desc,
    kind,
    exec: async (ctx) => {
      if (!s.path) {
        ctx.appendSystemMessage(i18n.t('slash.server_no_path', { name: s.name }));
        return;
      }
      const url = s.path.replace(':id', ctx.conversationId);
      try {
        ctx.appendSystemMessage(i18n.t('slash.server_executing', { name: s.name }));
        await api(url, { method: s.method ?? 'POST' });
        ctx.appendSystemMessage(i18n.t('slash.server_done', { name: s.name }));
      } catch (e) {
        ctx.appendSystemMessage(
          i18n.t('slash.server_fail', { name: s.name, msg: (e as Error).message }),
        );
      }
    },
  };
}

/**
 * Pi 内置 slash 命令清单。M4 实测自 @mariozechner/pi-coding-agent 0.73.1 (2026-05-14)。
 * dist/core/slash-commands.js 中导出 21 条;`new` 已被 EFY client 命令占用,`compact` 已被 EFY
 * server 命令占用,故剩 19 条以 disabled: true 列在此处 — 仅供 /help 展示和 SlashCommandMenu
 * 列举,点击仅提示"该命令在 Pi TUI 模式才可用"。
 */
function notifyPending(name: string) {
  return (ctx: SlashContext) => {
    ctx.appendSystemMessage(i18n.t('slash.pending_hint', { name }));
  };
}

const PI_BUILTIN_DESC_KEYS: ReadonlyArray<{ name: string; descKey: string }> = [
  { name: 'settings', descKey: 'slash.pi_settings_desc' },
  { name: 'model', descKey: 'slash.pi_model_desc' },
  { name: 'scoped-models', descKey: 'slash.pi_scoped_models_desc' },
  { name: 'export', descKey: 'slash.pi_export_desc' },
  { name: 'import', descKey: 'slash.pi_import_desc' },
  { name: 'share', descKey: 'slash.pi_share_desc' },
  { name: 'copy', descKey: 'slash.pi_copy_desc' },
  { name: 'name', descKey: 'slash.pi_name_desc' },
  { name: 'session', descKey: 'slash.pi_session_desc' },
  { name: 'changelog', descKey: 'slash.pi_changelog_desc' },
  { name: 'hotkeys', descKey: 'slash.pi_hotkeys_desc' },
  { name: 'fork', descKey: 'slash.pi_fork_desc' },
  { name: 'clone', descKey: 'slash.pi_clone_desc' },
  { name: 'tree', descKey: 'slash.pi_tree_desc' },
  { name: 'login', descKey: 'slash.pi_login_desc' },
  { name: 'logout', descKey: 'slash.pi_logout_desc' },
  { name: 'resume', descKey: 'slash.pi_resume_desc' },
  { name: 'reload', descKey: 'slash.pi_reload_desc' },
  { name: 'quit', descKey: 'slash.pi_quit_desc' },
];

export function getPiBuiltinPending(): ReadonlyArray<SlashCommand> {
  return PI_BUILTIN_DESC_KEYS.map(({ name, descKey }) => ({
    name,
    desc: i18n.t(descKey),
    kind: 'pi-builtin',
    disabled: true,
    exec: notifyPending(name),
  }));
}

/** 严格匹配 `/<name>` 或 `/<name> ...`(v1 没参数) */
export function tryParseCommand(
  text: string,
  registry: ReadonlyArray<SlashCommand>,
): SlashCommand | null {
  if (!text.startsWith('/')) return null;
  const rest = text.slice(1).trim();
  if (!rest) return null;
  const [name] = rest.split(/\s+/, 1);
  return registry.find((c) => c.name === name) ?? null;
}

export function filterCommands(
  query: string,
  registry: ReadonlyArray<SlashCommand>,
): ReadonlyArray<SlashCommand> {
  const q = query.toLowerCase().trim();
  if (!q) return registry;
  return registry.filter((c) => c.name.includes(q) || c.desc.toLowerCase().includes(q));
}
