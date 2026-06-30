import { z } from 'zod';

/**
 * v0.2.1 PR6 · Resource-as-File frontmatter schemas
 *
 * 设计变更(2026-05-20 拍板 · 详见 docs/v0.2/26-future-architecture-vision-v03.md):
 *  - 合并 `.efy/tasks/` + `.efy/calendar/` → `.efy/schedule/`(目录边界不是合适的语义抽象)
 *  - frontmatter `type: schedule` · `kind: cron | once | event` 三选一
 *    · cron / once → AI 主动跑(BullMQ scheduled)
 *    · event       → 不跑只记(用户参加的日历事件 · DB enabled=false + cronExpression='@event')
 *
 * 对照:
 *  - `.efy/schedule/<slug>.md`         → ScheduleFrontmatterSchema → ScheduledTask
 *  - `.efy/memories/<scope>/<slug>.md` → MemoryFrontmatterSchema   → Memory
 *
 * 兼容(过渡期):
 *  - 仍接受 type:task / type:event 旧 frontmatter(自动归并到 schedule 语义)
 *  - detectResourceType 仍识别 .efy/tasks/ + .efy/calendar/(由迁移脚本 mv 到 schedule/)
 */

const ISO_8601_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * Schedule frontmatter · 统一 schema(替代旧 Task + Event)。
 *
 * `kind` 决定行为:
 *  - cron  · cron 字段必填 · AI 跑
 *  - once  · at 字段必填   · AI 跑一次
 *  - event · at 字段必填   · AI 不跑 · DB enabled=false + cronExpression='@event'
 */
export const ScheduleFrontmatterSchema = z
  .object({
    // 兼容期 · 接受 type: schedule(新)/ task(旧)/ event(旧)
    type: z.enum(['schedule', 'task', 'event']),
    id: z.string().optional(),
    kind: z.enum(['cron', 'once', 'event']),
    cron: z.string().min(1).max(200).optional(),
    at: z.string().regex(ISO_8601_RE, 'at 必须是 ISO 8601 含 timezone offset').optional(),
    enabled: z.boolean().default(true),
    timezone: z.string().default('UTC'),
    thinkingLevel: z.enum(['off', 'low', 'medium', 'high']).default('medium'),
    conversationMode: z.enum(['new', 'continue']).default('new'),
    continueConvId: z.string().optional(),
    maxConcurrency: z.number().int().min(1).max(10).default(1),
    retryAttempts: z.number().int().min(0).max(5).default(0),
    autoArchiveAfterRun: z.boolean().default(false),
    description: z.string().max(2000).optional(),
    // event 专用 · 可选元数据
    duration: z.number().int().min(1).max(1440).optional(),
    location: z.string().max(500).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.kind === 'cron' && !val.cron) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'kind=cron 时 cron 字段必填(5 字段标准 cron 表达式)',
        path: ['cron'],
      });
    }
    if ((val.kind === 'once' || val.kind === 'event') && !val.at) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `kind=${val.kind} 时 at 字段必填(ISO 8601 含 timezone)`,
        path: ['at'],
      });
    }
    if (val.conversationMode === 'continue' && !val.continueConvId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'conversationMode=continue 时 continueConvId 必填',
        path: ['continueConvId'],
      });
    }
  });

export const MemoryFrontmatterSchema = z
  .object({
    type: z.literal('memory'),
    id: z.string().optional(),
    scope: z.enum(['user', 'workspace', 'tenant']).default('workspace'),
    category: z
      .enum(['general', 'task', 'preference', 'context', 'decision'])
      .default('general'),
    weight: z.number().int().min(0).max(100).default(50),
    enabled: z.boolean().default(true),
  })
  .strict();

export type ScheduleFrontmatter = z.infer<typeof ScheduleFrontmatterSchema>;
export type MemoryFrontmatter = z.infer<typeof MemoryFrontmatterSchema>;

/**
 * 路径前缀 → resource type 映射。
 *
 * v0.2.1 PR6 · 主路径合并为 `.efy/schedule/` · 兼容旧 `.efy/tasks/` + `.efy/calendar/`(迁移期)。
 * filePath 是 workspace 相对路径(不带前导 /)· 如 `.efy/schedule/foo.md`。
 */
export function detectResourceType(
  workspaceRelativePath: string,
): 'schedule' | 'memory' | null {
  if (workspaceRelativePath.startsWith('.efy/schedule/')) return 'schedule';
  if (workspaceRelativePath.startsWith('.efy/tasks/')) return 'schedule'; // 兼容旧路径
  if (workspaceRelativePath.startsWith('.efy/calendar/')) return 'schedule'; // 兼容旧路径
  if (workspaceRelativePath.startsWith('.efy/memories/')) return 'memory';
  return null;
}
