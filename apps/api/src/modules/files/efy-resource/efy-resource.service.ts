import { Injectable, Logger } from '@nestjs/common';
import matter from 'gray-matter';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { PrismaService } from '../../db/prisma.service';
import {
  ScheduleFrontmatterSchema,
  MemoryFrontmatterSchema,
  detectResourceType,
  type ScheduleFrontmatter,
  type MemoryFrontmatter,
} from './schemas';
import { trackSelfWrite } from './self-write-tracker';
import { normalizeScheduleFrontmatter } from './normalize';

const ERRORS_FILENAME = '.efy/.errors.md';
const ERRORS_HEADER =
  '<!-- EFY 同步错误记录 · 自动维护 · 你修复对应文件后会自动清理 -->\n\n';

interface WorkspaceContext {
  id: string;
  tenantId: string;
  rootPath: string;
  defaultUserId: string;
}

/**
 * v0.2.1 M17 PR1 · `.efy/` 目录文件 → DB 同步服务。
 *
 * PR1 范围(本服务):
 * - syncFile(file)：parse frontmatter + zod 校验 + upsert ScheduledTask/Memory
 *   · 校验失败 → appendError 写 .errors.md · DB row syncStatus='error' + syncError
 *   · 校验通过 + id 空 → 生成 cuid + writeBackFrontmatter
 *
 * 未在 PR1 范围(留 PR2):
 * - BullMQ create/update/remove repeatable job(SchedulerService 已有 · 复用 hook)
 * - DB → 文件反写(self-write-tracker · 防循环)
 * - rename 配对(unlink 500ms 等 add)
 * - trash 移动
 */
@Injectable()
export class EfyResourceService {
  private readonly logger = new Logger(EfyResourceService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 路径形如 `<workspace-root>/.efy/tasks/foo.md` · workspace ctx 调用方提供。
   * 返回值:'ok' | 'error' | 'skip'(非 .efy 资源类型)
   */
  async syncFile(
    absolutePath: string,
    ctx: WorkspaceContext,
  ): Promise<'ok' | 'error' | 'skip'> {
    const rel = path.relative(ctx.rootPath, absolutePath).replace(/\\/g, '/');
    const type = detectResourceType(rel);
    if (!type) return 'skip';

    let raw: string;
    try {
      raw = await readFile(absolutePath, 'utf8');
    } catch (err) {
      this.logger.warn(`readFile failed: ${absolutePath}: ${(err as Error).message}`);
      return 'error';
    }

    let parsed: ReturnType<typeof matter>;
    try {
      parsed = matter(raw);
    } catch (err) {
      await this.appendError(ctx.rootPath, rel, `frontmatter yaml 解析失败:${(err as Error).message}`);
      return 'error';
    }

    if (type === 'schedule') {
      return this.syncSchedule(absolutePath, rel, parsed, ctx);
    }
    if (type === 'memory') {
      return this.syncMemory(absolutePath, rel, parsed, ctx);
    }
    return 'skip';
  }

  // ────────────────────────── Schedule(统一 task + event · v0.2.1 PR6)──────────────────────────

  /**
   * 统一处理 `.efy/schedule/<slug>.md`(以及兼容期的 .efy/tasks/ + .efy/calendar/)。
   *
   * kind 决定 DB 字段:
   *  - cron  → cronExpression=cron 字段 + scheduledAt=null + enabled=fm.enabled
   *  - once  → cronExpression='@once' + scheduledAt=at + enabled=fm.enabled
   *  - event → cronExpression='@event' + scheduledAt=at + enabled=false(AI 不跑 · 仅记录)
   */
  private async syncSchedule(
    absolutePath: string,
    rel: string,
    parsed: ReturnType<typeof matter>,
    ctx: WorkspaceContext,
  ): Promise<'ok' | 'error'> {
    // v0.2.1 PR6 · 先 normalize LLM 常误写形式(daily/weekly/monthly · 旧 type=task/event)
    const norm = normalizeScheduleFrontmatter(parsed.data);
    if (norm.notes.length > 0) {
      this.logger.log(`[normalize] ${rel}: ${norm.notes.join(' · ')}`);
    }

    const result = ScheduleFrontmatterSchema.safeParse(norm.normalized);
    if (!result.success) {
      const msg = result.error.errors.map((e) => `${e.path.join('.')}:${e.message}`).join('; ');
      await this.appendError(ctx.rootPath, rel, `frontmatter 校验失败:${msg}`);
      return 'error';
    }
    const fm = result.data;
    const body = parsed.content.trim() || '(空 prompt)';

    // normalize 改了 frontmatter · 反写文件让 AI / 用户看到标准形式
    let needsWriteBack = norm.changed;

    if (!fm.id) {
      fm.id = createCuid();
      needsWriteBack = true;
    }

    if (needsWriteBack) {
      await this.writeBackFrontmatter(absolutePath, fm, parsed.content);
    }

    // kind → DB 字段
    let cronExpression: string;
    let scheduledAt: Date | null;
    let enabled: boolean;
    if (fm.kind === 'cron') {
      cronExpression = fm.cron!;
      scheduledAt = null;
      enabled = fm.enabled;
    } else if (fm.kind === 'once') {
      cronExpression = '@once';
      scheduledAt = new Date(fm.at!);
      enabled = fm.enabled;
    } else {
      // event · AI 不跑 · 仅日历记录
      cronExpression = '@event';
      scheduledAt = new Date(fm.at!);
      enabled = false;
    }
    const name = path.basename(rel, '.md');

    try {
      await this.prisma.scheduledTask.upsert({
        where: { id: fm.id },
        create: {
          id: fm.id,
          tenantId: ctx.tenantId,
          workspaceId: ctx.id,
          createdByUserId: ctx.defaultUserId,
          name,
          description: fm.description ?? fm.location ?? null,
          cronExpression,
          scheduledAt,
          promptTemplate: body,
          conversationMode: fm.conversationMode,
          continueConvId: fm.continueConvId ?? null,
          thinkingLevel: fm.thinkingLevel,
          timezone: fm.timezone,
          enabled,
          maxConcurrency: fm.maxConcurrency,
          retryAttempts: fm.retryAttempts,
          autoArchiveAfterRun: fm.autoArchiveAfterRun,
          filePath: rel,
          syncStatus: 'ok',
          syncError: null,
        },
        update: {
          name,
          description: fm.description ?? fm.location ?? null,
          cronExpression,
          scheduledAt,
          promptTemplate: body,
          conversationMode: fm.conversationMode,
          continueConvId: fm.continueConvId ?? null,
          thinkingLevel: fm.thinkingLevel,
          timezone: fm.timezone,
          enabled,
          maxConcurrency: fm.maxConcurrency,
          retryAttempts: fm.retryAttempts,
          autoArchiveAfterRun: fm.autoArchiveAfterRun,
          filePath: rel,
          syncStatus: 'ok',
          syncError: null,
        },
      });
      await this.clearError(ctx.rootPath, rel);
      return 'ok';
    } catch (err) {
      const msg = (err as Error).message;
      await this.appendError(ctx.rootPath, rel, `DB upsert 失败:${msg}`);
      await this.markRowError(fm.id, 'schedule', msg);
      return 'error';
    }
  }

  // ────────────────────────── Memory ──────────────────────────

  private async syncMemory(
    absolutePath: string,
    rel: string,
    parsed: ReturnType<typeof matter>,
    ctx: WorkspaceContext,
  ): Promise<'ok' | 'error'> {
    const result = MemoryFrontmatterSchema.safeParse(parsed.data);
    if (!result.success) {
      const msg = result.error.errors.map((e) => `${e.path.join('.')}:${e.message}`).join('; ');
      await this.appendError(ctx.rootPath, rel, `frontmatter 校验失败:${msg}`);
      return 'error';
    }
    const fm = result.data;
    const body = parsed.content.trim();

    if (!fm.id) {
      fm.id = createCuid();
      await this.writeBackFrontmatter(absolutePath, fm, parsed.content);
    }

    const title = path.basename(rel, '.md');
    // frontmatter.scope 映射 DB:
    //   user      → DB scope='workspace' + userId = ctx.defaultUserId
    //   workspace → DB scope='workspace' + userId = null
    //   tenant    → DB scope='global' + userId = null(v0.2.1 仅记录 · service 拒)
    const dbScope = fm.scope === 'tenant' ? 'global' : 'workspace';
    const dbUserId = fm.scope === 'user' ? ctx.defaultUserId : null;

    try {
      await this.prisma.memory.upsert({
        where: { id: fm.id },
        create: {
          id: fm.id,
          tenantId: ctx.tenantId,
          scope: dbScope,
          workspaceId: ctx.id,
          userId: dbUserId,
          kind: 'manual',
          category: fm.category,
          title,
          content: body,
          weight: fm.weight,
          enabled: fm.enabled,
          source: 'imported',
          createdByUserId: ctx.defaultUserId,
          filePath: rel,
          syncStatus: 'ok',
          syncError: null,
        },
        update: {
          scope: dbScope,
          userId: dbUserId,
          category: fm.category,
          title,
          content: body,
          weight: fm.weight,
          enabled: fm.enabled,
          filePath: rel,
          syncStatus: 'ok',
          syncError: null,
        },
      });
      await this.clearError(ctx.rootPath, rel);
      return 'ok';
    } catch (err) {
      const msg = (err as Error).message;
      await this.appendError(ctx.rootPath, rel, `DB upsert 失败:${msg}`);
      await this.markRowError(fm.id, 'memory', msg);
      return 'error';
    }
  }

  // ────────────────────────── error surface ──────────────────────────

  async appendError(workspaceRoot: string, rel: string, message: string): Promise<void> {
    const errorsPath = path.join(workspaceRoot, ERRORS_FILENAME);
    const ts = new Date().toISOString();
    const entry = `## ${rel}\n- ${ts} · ${message}\n\n`;

    try {
      await mkdir(path.dirname(errorsPath), { recursive: true });
      let current = '';
      if (existsSync(errorsPath)) current = await readFile(errorsPath, 'utf8');
      if (!current) current = ERRORS_HEADER;

      // 简化策略:同一 rel 追加新行(不去重)· PR2 可加去重 / 修复后清理逻辑
      await writeFile(errorsPath, current + entry, 'utf8');
    } catch (err) {
      this.logger.warn(`appendError failed: ${(err as Error).message}`);
    }
  }

  async clearError(workspaceRoot: string, rel: string): Promise<void> {
    // PR1 简化:仅删除该 rel 的整段 · 实际删 .errors.md 中 `## ${rel}` 段
    const errorsPath = path.join(workspaceRoot, ERRORS_FILENAME);
    if (!existsSync(errorsPath)) return;
    try {
      const current = await readFile(errorsPath, 'utf8');
      const sectionRe = new RegExp(
        `^## ${escapeRegExp(rel)}\\n(?:- .*\\n)*\\n?`,
        'gm',
      );
      const next = current.replace(sectionRe, '');
      if (next === current) return;
      await writeFile(errorsPath, next, 'utf8');
    } catch (err) {
      this.logger.warn(`clearError failed: ${(err as Error).message}`);
    }
  }

  private async markRowError(id: string, kind: 'schedule' | 'memory', msg: string): Promise<void> {
    try {
      if (kind === 'memory') {
        await this.prisma.memory.update({
          where: { id },
          data: { syncStatus: 'error', syncError: msg.slice(0, 1000) },
        });
      } else {
        await this.prisma.scheduledTask.update({
          where: { id },
          data: { syncStatus: 'error', syncError: msg.slice(0, 1000) },
        });
      }
    } catch {
      // row 不存在(从未 upsert 过)· 忽略
    }
  }

  // ────────────────────────── frontmatter write-back ──────────────────────────

  /**
   * 把生成 id 等字段反写回 md 文件。
   * v0.2.1 M17 PR2 起加 self-write-tracker · file-watcher 检测到 sig 命中即 skip 自循环。
   */
  async writeBackFrontmatter(
    absolutePath: string,
    frontmatter: ScheduleFrontmatter | MemoryFrontmatter,
    body: string,
  ): Promise<void> {
    const stringified = matter.stringify(body, frontmatter as Record<string, unknown>);
    trackSelfWrite(absolutePath, stringified);
    try {
      await writeFile(absolutePath, stringified, 'utf8');
    } catch (err) {
      this.logger.warn(`writeBackFrontmatter failed (${absolutePath}): ${(err as Error).message}`);
    }
  }

  // ────────────────────────── DB → 文件反写(PR-M17.2 暴露给 SchedulerService / MemoriesService)──────────────────────────

  /**
   * 把 ScheduledTask row 反写到 .efy/schedule/*.md(统一目录 · v0.2.1 PR6)。
   * - 若 task.filePath 为 null(legacy 未导出)→ 跳过(由 export-to-resource-files CLI 处理)
   * - cronExpression 决定 kind:
   *   · '@event'    → kind=event(用户参加 · AI 不跑)
   *   · '@calendar' → kind=event(兼容旧 @calendar)
   *   · '@once'     → kind=once
   *   · 其他        → kind=cron + cron=cronExpression
   */
  async writeBackTask(taskId: string): Promise<void> {
    const t = await this.prisma.scheduledTask.findUnique({ where: { id: taskId } });
    if (!t || !t.filePath || !t.workspaceId) return;
    const ws = await this.prisma.workspace.findUnique({
      where: { id: t.workspaceId },
      select: { rootPath: true },
    });
    if (!ws) return;
    const abs = path.join(ws.rootPath, t.filePath);

    const isEvent = t.cronExpression === '@event' || t.cronExpression === '@calendar';
    const isOnce = t.cronExpression === '@once';
    let kind: 'cron' | 'once' | 'event';
    if (isEvent) kind = 'event';
    else if (isOnce) kind = 'once';
    else kind = 'cron';

    const frontmatter: Record<string, unknown> = {
      type: 'schedule',
      id: t.id,
      kind,
      ...(kind === 'cron' ? { cron: t.cronExpression } : {}),
      ...(kind !== 'cron' && t.scheduledAt ? { at: t.scheduledAt.toISOString() } : {}),
      enabled: t.enabled,
      timezone: t.timezone,
      thinkingLevel: t.thinkingLevel,
      conversationMode: t.conversationMode,
      ...(t.continueConvId ? { continueConvId: t.continueConvId } : {}),
      maxConcurrency: t.maxConcurrency,
      retryAttempts: t.retryAttempts,
      autoArchiveAfterRun: t.autoArchiveAfterRun,
      ...(t.description ? { description: t.description } : {}),
    };
    const body = (t.promptTemplate ?? '').trim() || '(空 prompt)';
    const stringified = matter.stringify(body, frontmatter);
    trackSelfWrite(abs, stringified);
    try {
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, stringified, 'utf8');
    } catch (err) {
      this.logger.warn(`writeBackTask failed (${t.filePath}): ${(err as Error).message}`);
    }
  }

  /**
   * 把 Memory row 反写到 .efy/memories/<scope>/*.md
   */
  async writeBackMemory(memoryId: string): Promise<void> {
    const m = await this.prisma.memory.findUnique({ where: { id: memoryId } });
    if (!m || !m.filePath || !m.workspaceId) return;
    const ws = await this.prisma.workspace.findUnique({
      where: { id: m.workspaceId },
      select: { rootPath: true },
    });
    if (!ws) return;
    const abs = path.join(ws.rootPath, m.filePath);

    const frontmatterScope =
      m.scope === 'global' ? 'tenant' : m.userId ? 'user' : 'workspace';
    const frontmatter = {
      type: 'memory',
      id: m.id,
      scope: frontmatterScope,
      category: m.category,
      weight: m.weight,
      enabled: m.enabled,
    };
    const body = (m.content ?? '').trim();
    const stringified = matter.stringify(body, frontmatter);
    trackSelfWrite(abs, stringified);
    try {
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, stringified, 'utf8');
    } catch (err) {
      this.logger.warn(`writeBackMemory failed (${m.filePath}): ${(err as Error).message}`);
    }
  }
}

// ────────────────────────── helpers ──────────────────────────

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 资源 id 生成 · v0.2.1 用 UUIDv4(无 dash)· Prisma id 字段 String · 接受任意非空字符串 */
function createCuid(): string {
  return randomUUID().replace(/-/g, '');
}
