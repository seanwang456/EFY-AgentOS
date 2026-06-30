// M9 · docs/15-scheduler.md 校验规则。前后端共享。

export const CONVERSATION_MODES = ['new', 'continue'] as const;
export type ConversationMode = (typeof CONVERSATION_MODES)[number];

export const THINKING_LEVELS = ['off', 'low', 'medium', 'high'] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const TASK_EXECUTION_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'timeout',
  'aborted',
  'skipped',
] as const;
export type TaskExecutionStatus = (typeof TASK_EXECUTION_STATUSES)[number];

export const CRON_SHORTCUTS = [
  '@once',
  '@hourly',
  '@daily',
  '@weekly',
  '@monthly',
  // v0.2 M13 PR4 · docs/v0.2/20-memory.md §9.5 · 日历事件 · 不真跑 · 不入 BullMQ ·
  // service 强 enabled=false · efy-memory.ts before_agent_start 注入 system prompt
  '@calendar',
] as const;
export type CronShortcut = (typeof CRON_SHORTCUTS)[number];

/** v0.2 M13 PR4 · 判定一个表达式是否为日历事件(纯投影,不自动执行) */
export function isCalendarExpression(v: string): boolean {
  return v === '@calendar';
}

export const TASK_NAME_MAX_LENGTH = 200;
export const TASK_DESCRIPTION_MAX_LENGTH = 1000;
export const PROMPT_TEMPLATE_MAX_LENGTH = 8000;
export const TASK_MAX_CONCURRENCY = 50;
export const TASK_MAX_RETRY = 10;
export const EXECUTION_OUTPUT_SUMMARY_LENGTH = 500;

/** 摸要前对话最少 message 数(extension agent_end hook 的成本控制门槛) */
export const AUTO_ARCHIVE_MIN_MESSAGES = 4;

export function isValidConversationMode(v: string): v is ConversationMode {
  return (CONVERSATION_MODES as readonly string[]).includes(v);
}

export function isValidThinkingLevel(v: string): v is ThinkingLevel {
  return (THINKING_LEVELS as readonly string[]).includes(v);
}

export function isValidTaskExecutionStatus(v: string): v is TaskExecutionStatus {
  return (TASK_EXECUTION_STATUSES as readonly string[]).includes(v);
}

export function isCronShortcut(v: string): v is CronShortcut {
  return (CRON_SHORTCUTS as readonly string[]).includes(v);
}

/**
 * 把 cron 简写转成标准 5 字段表达式。
 * 与 cron-parser 内置 alias 一致,但显式控制以免库行为漂移。
 */
export function expandCronShortcut(expr: string): string {
  switch (expr) {
    case '@hourly':
      return '0 * * * *';
    case '@daily':
      return '0 0 * * *';
    case '@weekly':
      return '0 0 * * 0';
    case '@monthly':
      return '0 0 1 * *';
    // @once / @calendar 不展开 · 由 cron-validator + service 单独处理
    default:
      return expr;
  }
}
