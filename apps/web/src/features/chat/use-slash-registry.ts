import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import {
  getClientCommands,
  getPiBuiltinPending,
  wrapServerCommand,
  type SlashCommand,
  type ServerCommandDto,
} from './slash-commands';

/**
 * 合并 client 注册的命令 + 后端 GET /api/runtime/commands 返回的 server 命令。
 * 后端命令可由 mcp / extension 动态注入,前端不预设。
 * factory 模式:i18n.language 变化时重 build,desc 用最新语言。
 */
export function useSlashRegistry(): ReadonlyArray<SlashCommand> {
  const { i18n } = useTranslation();
  const { data } = useQuery({
    queryKey: ['runtime', 'commands'],
    queryFn: () => api<ServerCommandDto[]>('/api/runtime/commands'),
    staleTime: 60_000,
  });

  return useMemo(() => {
    const client = getClientCommands();
    const pi = getPiBuiltinPending();
    const server = (data ?? []).map(wrapServerCommand);
    // 顺序:client → efy-shortcut → pi-builtin。同名去重(先到的优先,避免后端覆盖 client)
    const seen = new Set<string>();
    const merged: SlashCommand[] = [];
    for (const c of [...client, ...server, ...pi]) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      merged.push(c);
    }
    return merged;
  }, [data, i18n.language]);
}
