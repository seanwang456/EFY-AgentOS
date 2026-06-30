// 与 docs/04 §3 默认工具集对齐
export const DEFAULT_ALLOWED_TOOLS = ['read', 'grep', 'find', 'ls'] as const;
export const WRITE_TOOLS = ['write', 'edit'] as const;
export const FORBIDDEN_TOOLS_DEFAULT = ['bash'] as const;
/**
 * v0.2 M12 PR4 起 · 沙箱已就绪 · 新建 tenant 默认 allowedTools 包含 bash。
 * 现有 tenant 仍用 DEFAULT_ALLOWED_TOOLS · admin 自决在 /settings?tab=tools 加 bash(红线 3)。
 * 运行时拦截:packages/pi-runtime/extensions/efy-bash-guard.ts(四层策略 · 红线 43-45)。
 */
export const DEFAULT_ALLOWED_TOOLS_NEW_TENANT = [...DEFAULT_ALLOWED_TOOLS, 'bash'] as const;

// 与 docs/06 §2.2 禁止路径列表对齐
export const FORBIDDEN_WORKSPACE_ROOTS = [
  '/',
  '/Users',
  '/Applications',
  '/System',
  '/Library',
] as const;

export const SESSION_FILE_SUFFIX = '.jsonl';

export const SSE_EVENT_TYPES = [
  'runtime.ready',
  'runtime.state',
  'message.user.created',
  'message.system.created',
  'message.assistant.started',
  'message.assistant.delta',
  'message.assistant.completed',
  'tool.started',
  'tool.updated',
  'tool.completed',
  'runtime.error',
  'conversation.updated',
] as const;

/**
 * 用户级 SSE channel(/api/stream/user)事件类型。
 * - fs.changed: chokidar 监听 user 全部 workspace 多 root 推送
 * - session.changed: M9 心跳/定时任务触发对话变更(本期留口)
 */
export const USER_STREAM_EVENT_TYPES = ['fs.changed', 'session.changed'] as const;
