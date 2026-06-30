/**
 * docs/15-scheduler.md §3.2 · cron 表达式校验。
 * 仅支持标准 5 字段(分时日月周)+ '@once' / '@hourly' / '@daily' / '@weekly' / '@monthly' 简写。
 * 6 字段(秒级)拒绝。
 */
import cronParser from 'cron-parser';
import { expandCronShortcut, isCronShortcut } from '@efy/shared';

export interface CronValidationResult {
  valid: boolean;
  /** 接下来 N 次触发时间(本地按 timezone 解释)。校验通过才会有。 */
  nextRuns?: Date[];
  /** 失败时的提示。 */
  error?: string;
}

const FIELD_RE = /^[^\s]+$/;

/**
 * 校验 cron 表达式 + 计算前 N 次触发。
 *
 * - `@once` 不在这里处理(由 service 单独检查 scheduledAt)。
 * - `@hourly/@daily/@weekly/@monthly` 简写自动展开。
 * - 拒绝任何非 5 字段(秒级不允许)。
 */
export function validateCronExpression(
  expr: string,
  timezone = 'UTC',
  nextCount = 5,
): CronValidationResult {
  if (!expr || typeof expr !== 'string') {
    return { valid: false, error: 'cronExpression is required' };
  }
  if (expr === '@once' || expr === '@calendar') {
    // @once · 由 service 校验 scheduledAt;这里直接通过。
    // @calendar · v0.2 M13 PR4 · 日历事件 · scheduledAt 必填 · service 强 enabled=false · 不真跑。
    return { valid: true, nextRuns: [] };
  }

  const expanded = isCronShortcut(expr) ? expandCronShortcut(expr) : expr;

  // 必须严格 5 字段(分时日月周)
  const fields = expanded.trim().split(/\s+/);
  if (fields.length !== 5) {
    return {
      valid: false,
      error: `cron must have exactly 5 fields (got ${fields.length}); seconds-level not supported`,
    };
  }
  if (!fields.every((f) => FIELD_RE.test(f))) {
    return { valid: false, error: 'cron fields cannot contain whitespace' };
  }

  try {
    const interval = cronParser.parseExpression(expanded, { tz: timezone });
    const nextRuns: Date[] = [];
    for (let i = 0; i < nextCount; i += 1) {
      nextRuns.push(interval.next().toDate());
    }
    return { valid: true, nextRuns };
  } catch (err) {
    return { valid: false, error: (err as Error).message };
  }
}

/**
 * 计算下一次触发时间(单次)。失败返回 null。
 */
export function computeNextRunAt(
  expr: string,
  scheduledAt: Date | null | undefined,
  timezone = 'UTC',
): Date | null {
  if (expr === '@once') {
    if (!scheduledAt) return null;
    return scheduledAt > new Date() ? scheduledAt : null;
  }
  // @calendar · v0.2 M13 PR4 · 日历事件不入 BullMQ · 永不计算 nextRunAt
  if (expr === '@calendar') return null;
  const expanded = isCronShortcut(expr) ? expandCronShortcut(expr) : expr;
  try {
    const interval = cronParser.parseExpression(expanded, { tz: timezone });
    return interval.next().toDate();
  } catch {
    return null;
  }
}
