/**
 * docs/15-scheduler.md · ScheduledTask CRUD service
 *
 * 红线落地:
 *  28 · task 创建者 = 触发执行身份(createdByUserId 落库)— PR3 触发时强校验
 *  29 · 触发的 prompt 必经红线 8 — PR3 通过 ConversationsService.create() 间接落
 *  30 · maxConcurrency 强约束 — schema 字段就位,worker 强校验(PR3)
 *  31 · scheduledAt 不在过去 — create() / patch() 双向校验
 *  32 · 跨租户 task 隔离 — 所有 query 显式 where: { tenantId }
 *  33 · viewer 不可创建 task — requireWritableWorkspace
 */
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type ScheduledTask, type TaskExecution } from '@efy/db';
import {
  isValidConversationMode,
  isValidThinkingLevel,
  isValidTaskExecutionStatus,
  PROMPT_TEMPLATE_MAX_LENGTH,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_MAX_CONCURRENCY,
  TASK_MAX_RETRY,
  TASK_NAME_MAX_LENGTH,
  type TaskExecutionStatus,
} from '@efy/shared';
import { PrismaService } from '../db/prisma.service';
import { ConversationsService } from '../conversations/conversations.service';
import { EfyResourceService } from '../files/efy-resource/efy-resource.service';
import { EfyResourceTrashService } from '../files/efy-resource/trash.service';
import type { CurrentUser } from '../auth/types';
import { computeNextRunAt, validateCronExpression } from './cron-validator';
import { renderPromptTemplate } from '../../scheduler/prompt-renderer';
import {
  TASKS_QUEUE_NAME,
  createTasksQueue,
  getRedisConnection,
} from '../../scheduler/bull-queue';
import type { Queue } from 'bullmq';

export interface CreateTaskInput {
  workspaceId: string;
  name: string;
  description?: string;
  cronExpression: string;
  scheduledAt?: string; // ISO 字符串
  promptTemplate: string;
  conversationMode: 'new' | 'continue';
  continueConvId?: string;
  thinkingLevel?: 'off' | 'low' | 'medium' | 'high';
  timezone?: string;
  enabled?: boolean;
  maxConcurrency?: number;
  retryAttempts?: number;
  autoArchiveAfterRun?: boolean;
}

export type PatchTaskInput = Partial<Omit<CreateTaskInput, 'workspaceId'>>;

export interface ListTasksFilter {
  workspaceId?: string;
  enabled?: boolean;
}

export interface ListExecutionsFilter {
  status?: TaskExecutionStatus;
  limit?: number;
}

export interface ScheduledTaskDto {
  id: string;
  tenantId: string;
  workspaceId: string;
  workspaceName: string | null;
  createdByUserId: string;
  createdByName: string | null;
  name: string;
  description: string | null;
  cronExpression: string;
  scheduledAt: Date | null;
  promptTemplate: string;
  conversationMode: string;
  continueConvId: string | null;
  thinkingLevel: string;
  timezone: string;
  enabled: boolean;
  maxConcurrency: number;
  retryAttempts: number;
  autoArchiveAfterRun: boolean;
  lastRunAt: Date | null;
  nextRunAt: Date | null;
  /** v0.2.1 M17 PR1 起 · workspace 相对路径 · 文件已落地时填 */
  filePath: string | null;
  /** v0.2.1 M17 PR1 起 · 'ok' | 'error' */
  syncStatus: string;
  /** v0.2.1 M17 PR1 起 · syncStatus='error' 时具体原因 */
  syncError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);
  /**
   * API 进程也持有一个 Queue(共享 Redis 连接)用来 add immediate job(run-now)
   * 和清理 repeatable job(softDelete)。
   * worker 进程那边有独立的 Queue + Worker(执行 job)。
   */
  private queue: Queue;

  constructor(
    private readonly prisma: PrismaService,
    private readonly conversations: ConversationsService,
    private readonly efyResource: EfyResourceService,
    private readonly trash: EfyResourceTrashService,
  ) {
    this.queue = createTasksQueue();
  }

  /**
   * v0.2.1 PR6 · DB 写入后反写 .efy/schedule/*.md(统一目录 · 不再分 tasks/calendar)
   * 文件 filePath 由 syncFile 首次写入或 export 脚本填 · 若仍 null(legacy)→ 自动建 .efy/schedule/<slug>.md
   * event(cronExpression='@event' / '@calendar')也走 .efy/schedule/<YYYY-MM-DD>-<slug>.md(可读性)
   */
  private async writeBackTask(taskId: string): Promise<void> {
    const t = await this.prisma.scheduledTask.findUnique({
      where: { id: taskId },
      select: { id: true, filePath: true, name: true, cronExpression: true, scheduledAt: true, workspaceId: true },
    });
    if (!t) return;
    if (!t.filePath) {
      const slug = slugifyName(t.name);
      const isEvent = t.cronExpression === '@event' || t.cronExpression === '@calendar';
      const datePrefix = isEvent && t.scheduledAt ? `${t.scheduledAt.toISOString().slice(0, 10)}-` : '';
      const filePath = `.efy/schedule/${datePrefix}${slug}.md`;
      await this.prisma.scheduledTask.update({
        where: { id: t.id },
        data: { filePath },
      });
    }
    await this.efyResource.writeBackTask(taskId);
  }

  // ────────────────────────── 公共校验 ──────────────────────────

  private async requireWritableWorkspace(user: CurrentUser, workspaceId: string) {
    const ws = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, tenantId: user.tenantId },
      include: { memberships: { where: { userId: user.id } } },
    });
    if (!ws) throw new NotFoundException('workspace not found');
    const role = ws.memberships[0]?.role;
    if (!role) throw new ForbiddenException('not a member of workspace');
    if (role === 'viewer') throw new ForbiddenException('viewer cannot write tasks');
    return ws;
  }

  private async requireWorkspaceAccess(user: CurrentUser, workspaceId: string) {
    const ws = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, tenantId: user.tenantId },
      include: { memberships: { where: { userId: user.id } } },
    });
    if (!ws) throw new NotFoundException('workspace not found');
    if (!ws.memberships[0]) throw new ForbiddenException('not a member of workspace');
    return ws;
  }

  private validateInput(input: CreateTaskInput | PatchTaskInput, isCreate: boolean) {
    if ('name' in input && input.name !== undefined) {
      if (!input.name || input.name.length > TASK_NAME_MAX_LENGTH) {
        throw new BadRequestException(`name must be 1-${TASK_NAME_MAX_LENGTH} chars`);
      }
    } else if (isCreate) {
      throw new BadRequestException('name required');
    }

    if (input.description !== undefined && input.description !== null) {
      if (input.description.length > TASK_DESCRIPTION_MAX_LENGTH) {
        throw new BadRequestException(`description too long (>${TASK_DESCRIPTION_MAX_LENGTH})`);
      }
    }

    if ('promptTemplate' in input && input.promptTemplate !== undefined) {
      if (!input.promptTemplate || input.promptTemplate.length > PROMPT_TEMPLATE_MAX_LENGTH) {
        throw new BadRequestException(
          `promptTemplate must be 1-${PROMPT_TEMPLATE_MAX_LENGTH} chars`,
        );
      }
    } else if (isCreate) {
      throw new BadRequestException('promptTemplate required');
    }

    if (input.conversationMode !== undefined) {
      if (!isValidConversationMode(input.conversationMode)) {
        throw new BadRequestException('invalid conversationMode (must be new | continue)');
      }
    } else if (isCreate) {
      throw new BadRequestException('conversationMode required');
    }

    if (input.thinkingLevel !== undefined && !isValidThinkingLevel(input.thinkingLevel)) {
      throw new BadRequestException('invalid thinkingLevel');
    }

    if (input.maxConcurrency !== undefined) {
      if (
        !Number.isInteger(input.maxConcurrency) ||
        input.maxConcurrency < 1 ||
        input.maxConcurrency > TASK_MAX_CONCURRENCY
      ) {
        throw new BadRequestException(`maxConcurrency must be 1-${TASK_MAX_CONCURRENCY}`);
      }
    }

    if (input.retryAttempts !== undefined) {
      if (
        !Number.isInteger(input.retryAttempts) ||
        input.retryAttempts < 0 ||
        input.retryAttempts > TASK_MAX_RETRY
      ) {
        throw new BadRequestException(`retryAttempts must be 0-${TASK_MAX_RETRY}`);
      }
    }
  }

  /**
   * 红线 31 · @once 必须 scheduledAt > now;非 @once cron 表达式必须合法。
   * v0.2 M13 PR4 · @calendar 必须 scheduledAt(可以过去 · 表示历史事件);service 后续强 enabled=false。
   */
  private validateScheduling(
    cronExpression: string,
    scheduledAt: string | Date | undefined | null,
    timezone: string,
  ) {
    if (cronExpression === '@once') {
      if (!scheduledAt) {
        throw new BadRequestException('@once requires scheduledAt');
      }
      const at = scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt);
      if (Number.isNaN(at.getTime())) {
        throw new BadRequestException('scheduledAt invalid datetime');
      }
      if (at.getTime() <= Date.now()) {
        throw new BadRequestException('scheduledAt must be in the future');
      }
      return at;
    }
    if (cronExpression === '@calendar') {
      if (!scheduledAt) {
        throw new BadRequestException('@calendar requires scheduledAt');
      }
      const at = scheduledAt instanceof Date ? scheduledAt : new Date(scheduledAt);
      if (Number.isNaN(at.getTime())) {
        throw new BadRequestException('scheduledAt invalid datetime');
      }
      return at;
    }
    const v = validateCronExpression(cronExpression, timezone);
    if (!v.valid) throw new BadRequestException(v.error ?? 'invalid cron expression');
    return null;
  }

  /** continue 模式 conv 必须属本 workspace + 未删除 */
  private async assertContinueConvBelongsToWorkspace(
    tenantId: string,
    workspaceId: string,
    convId: string,
  ) {
    const conv = await this.prisma.conversation.findFirst({
      where: {
        id: convId,
        tenantId,
        workspaceId,
        status: { not: 'deleted' },
      },
    });
    if (!conv) throw new BadRequestException('continueConvId not in workspace or deleted');
  }

  // ────────────────────────── DTO ──────────────────────────

  private toDto(
    task: ScheduledTask & { workspace?: { name: string } | null; createdBy?: { name: string } | null },
  ): ScheduledTaskDto {
    return {
      id: task.id,
      tenantId: task.tenantId,
      workspaceId: task.workspaceId,
      workspaceName: task.workspace?.name ?? null,
      createdByUserId: task.createdByUserId,
      createdByName: task.createdBy?.name ?? null,
      name: task.name,
      description: task.description,
      cronExpression: task.cronExpression,
      scheduledAt: task.scheduledAt,
      promptTemplate: task.promptTemplate,
      conversationMode: task.conversationMode,
      continueConvId: task.continueConvId,
      thinkingLevel: task.thinkingLevel,
      timezone: task.timezone,
      enabled: task.enabled,
      maxConcurrency: task.maxConcurrency,
      retryAttempts: task.retryAttempts,
      autoArchiveAfterRun: task.autoArchiveAfterRun,
      lastRunAt: task.lastRunAt,
      nextRunAt: task.nextRunAt,
      filePath: task.filePath,
      syncStatus: task.syncStatus,
      syncError: task.syncError,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  }

  // ────────────────────────── CRUD ──────────────────────────

  async list(user: CurrentUser, filter: ListTasksFilter): Promise<ScheduledTaskDto[]> {
    const where: Prisma.ScheduledTaskWhereInput = {
      tenantId: user.tenantId,
      deletedAt: null,
    };
    if (filter.workspaceId) {
      await this.requireWorkspaceAccess(user, filter.workspaceId);
      where.workspaceId = filter.workspaceId;
    } else {
      // 不指定 workspaceId · 只看用户能访问的 workspace
      const myWsIds = await this.prisma.workspaceMembership.findMany({
        where: { userId: user.id },
        select: { workspaceId: true },
      });
      where.workspaceId = { in: myWsIds.map((m) => m.workspaceId) };
    }
    if (filter.enabled !== undefined) where.enabled = filter.enabled;

    const rows = await this.prisma.scheduledTask.findMany({
      where,
      include: { workspace: { select: { name: true } }, createdBy: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.toDto(r));
  }

  async getById(user: CurrentUser, id: string): Promise<ScheduledTaskDto> {
    const task = await this.prisma.scheduledTask.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: null },
      include: { workspace: { select: { name: true } }, createdBy: { select: { name: true } } },
    });
    if (!task) throw new NotFoundException();
    await this.requireWorkspaceAccess(user, task.workspaceId);
    return this.toDto(task);
  }

  async create(user: CurrentUser, input: CreateTaskInput): Promise<ScheduledTaskDto> {
    const ws = await this.requireWritableWorkspace(user, input.workspaceId);

    this.validateInput(input, true);
    const timezone = input.timezone ?? 'UTC';
    const at = this.validateScheduling(input.cronExpression, input.scheduledAt, timezone);

    if (input.conversationMode === 'continue') {
      if (!input.continueConvId) throw new BadRequestException('continueConvId required');
      await this.assertContinueConvBelongsToWorkspace(
        user.tenantId,
        ws.id,
        input.continueConvId,
      );
      // continue 模式不支持 autoArchive(无意义)
      if (input.autoArchiveAfterRun) {
        throw new BadRequestException('autoArchiveAfterRun is for new mode only');
      }
    }

    const nextRunAt = computeNextRunAt(input.cronExpression, at, timezone);
    // v0.2 M13 PR4 · @calendar 日历事件强 enabled=false 不入 BullMQ · 仅 efy-memory 注入提示
    const isCalendar = input.cronExpression === '@calendar';
    const enabled = isCalendar ? false : (input.enabled ?? true);

    const task = await this.prisma.scheduledTask.create({
      data: {
        tenantId: user.tenantId,
        workspaceId: ws.id,
        createdByUserId: user.id,
        name: input.name,
        description: input.description,
        cronExpression: input.cronExpression,
        scheduledAt: at,
        promptTemplate: input.promptTemplate,
        conversationMode: input.conversationMode,
        continueConvId: input.continueConvId,
        thinkingLevel: input.thinkingLevel ?? 'medium',
        timezone,
        enabled,
        maxConcurrency: input.maxConcurrency ?? 1,
        retryAttempts: input.retryAttempts ?? 0,
        autoArchiveAfterRun: input.autoArchiveAfterRun ?? false,
        nextRunAt,
      },
      include: { workspace: { select: { name: true } }, createdBy: { select: { name: true } } },
    });

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'task.create',
        targetType: 'ScheduledTask',
        targetId: task.id,
        after: {
          workspaceId: ws.id,
          name: task.name,
          cronExpression: task.cronExpression,
          conversationMode: task.conversationMode,
          enabled: task.enabled,
        } as Prisma.InputJsonValue,
      },
    });

    // @once 任务立即 add(不等 worker 60s 轮询);repeatable cron 等 worker syncFromDb 注册
    if (task.enabled && task.cronExpression === '@once' && task.scheduledAt) {
      const delay = Math.max(0, task.scheduledAt.getTime() - Date.now());
      try {
        await this.queue.add(
          'once',
          { taskId: task.id, mode: 'once' },
          { delay, jobId: `once-${task.id}` },
        );
      } catch (err) {
        this.logger.warn(`enqueue once for ${task.id} failed: ${(err as Error).message}`);
      }
    }

    // v0.2.1 M17 PR2 · DB → 文件反写(create 路径)
    await this.writeBackTask(task.id).catch((err) =>
      this.logger.warn(`writeBackTask after create failed: ${(err as Error).message}`),
    );

    return this.toDto(task);
  }

  async patch(
    user: CurrentUser,
    id: string,
    input: PatchTaskInput,
  ): Promise<ScheduledTaskDto> {
    const existing = await this.prisma.scheduledTask.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException();
    await this.requireWritableWorkspace(user, existing.workspaceId);

    this.validateInput(input, false);

    // 若改了 cronExpression / scheduledAt / timezone,重算 nextRunAt
    const newCron = input.cronExpression ?? existing.cronExpression;
    const newAt = input.scheduledAt !== undefined ? input.scheduledAt : existing.scheduledAt;
    const newTz = input.timezone ?? existing.timezone;
    let nextRunAt: Date | null = existing.nextRunAt;
    if (
      input.cronExpression !== undefined ||
      input.scheduledAt !== undefined ||
      input.timezone !== undefined
    ) {
      const at = this.validateScheduling(newCron, newAt as any, newTz);
      nextRunAt = computeNextRunAt(newCron, at, newTz);
    }

    if (input.conversationMode === 'continue' && input.continueConvId !== undefined) {
      if (input.continueConvId) {
        await this.assertContinueConvBelongsToWorkspace(
          user.tenantId,
          existing.workspaceId,
          input.continueConvId,
        );
      }
    }

    const before = {
      name: existing.name,
      cronExpression: existing.cronExpression,
      enabled: existing.enabled,
      promptTemplate: existing.promptTemplate.slice(0, 100),
    };

    // v0.2 M13 PR4 · 切换到 / 保持 @calendar 时强 enabled=false 不入 BullMQ
    const isCalendar = newCron === '@calendar';
    const effectiveEnabled = isCalendar ? false : (input.enabled ?? existing.enabled);

    const updated = await this.prisma.scheduledTask.update({
      where: { id: existing.id },
      data: {
        name: input.name ?? existing.name,
        description: input.description !== undefined ? input.description : existing.description,
        cronExpression: newCron,
        scheduledAt: input.scheduledAt !== undefined ? (input.scheduledAt ? new Date(input.scheduledAt) : null) : existing.scheduledAt,
        promptTemplate: input.promptTemplate ?? existing.promptTemplate,
        conversationMode: input.conversationMode ?? existing.conversationMode,
        continueConvId:
          input.continueConvId !== undefined ? input.continueConvId : existing.continueConvId,
        thinkingLevel: input.thinkingLevel ?? existing.thinkingLevel,
        timezone: newTz,
        enabled: effectiveEnabled,
        maxConcurrency: input.maxConcurrency ?? existing.maxConcurrency,
        retryAttempts: input.retryAttempts ?? existing.retryAttempts,
        autoArchiveAfterRun: input.autoArchiveAfterRun ?? existing.autoArchiveAfterRun,
        nextRunAt,
      },
      include: { workspace: { select: { name: true } }, createdBy: { select: { name: true } } },
    });

    // 若 cron / scheduledAt / timezone 改了 → 清掉旧 job;worker 60s 轮询会重新注册
    if (
      input.cronExpression !== undefined ||
      input.scheduledAt !== undefined ||
      input.timezone !== undefined
    ) {
      await this.cleanupBullJob(existing.id);
    }

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'task.update',
        targetType: 'ScheduledTask',
        targetId: updated.id,
        before: before as Prisma.InputJsonValue,
        after: {
          name: updated.name,
          cronExpression: updated.cronExpression,
          enabled: updated.enabled,
          promptTemplate: updated.promptTemplate.slice(0, 100),
        } as Prisma.InputJsonValue,
      },
    });

    // v0.2.1 M17 PR2 · DB → 文件反写(patch 路径)
    await this.writeBackTask(updated.id).catch((err) =>
      this.logger.warn(`writeBackTask after patch failed: ${(err as Error).message}`),
    );

    return this.toDto(updated);
  }

  async softDelete(user: CurrentUser, id: string): Promise<void> {
    const existing = await this.prisma.scheduledTask.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException();
    await this.requireWritableWorkspace(user, existing.workspaceId);

    await this.prisma.scheduledTask.update({
      where: { id: existing.id },
      data: { deletedAt: new Date(), enabled: false },
    });

    await this.cleanupBullJob(existing.id);

    // v0.2.1 M17 PR2 · softDelete 路径 → 文件移到 .efy/.trash/
    if (existing.filePath) {
      const ws = await this.prisma.workspace.findUnique({
        where: { id: existing.workspaceId },
        select: { rootPath: true },
      });
      if (ws) {
        await this.trash
          .moveToTrash(ws.rootPath, existing.filePath)
          .catch((err) => this.logger.warn(`moveToTrash after softDelete failed: ${(err as Error).message}`));
      }
    }

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'task.delete',
        targetType: 'ScheduledTask',
        targetId: existing.id,
        before: { enabled: existing.enabled } as Prisma.InputJsonValue,
      },
    });
  }

  async toggle(user: CurrentUser, id: string, enabled: boolean): Promise<ScheduledTaskDto> {
    const existing = await this.prisma.scheduledTask.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException();
    await this.requireWritableWorkspace(user, existing.workspaceId);

    const updated = await this.prisma.scheduledTask.update({
      where: { id: existing.id },
      data: { enabled },
      include: { workspace: { select: { name: true } }, createdBy: { select: { name: true } } },
    });

    if (!enabled) {
      await this.cleanupBullJob(existing.id);
    }
    // enable=true 走 worker 60s 轮询 syncFromDb 兜底注册

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'task.toggle',
        targetType: 'ScheduledTask',
        targetId: existing.id,
        before: { enabled: existing.enabled } as Prisma.InputJsonValue,
        after: { enabled: updated.enabled } as Prisma.InputJsonValue,
      },
    });

    // v0.2.1 M17 PR2 · DB → 文件反写(toggle 路径)
    await this.writeBackTask(updated.id).catch((err) =>
      this.logger.warn(`writeBackTask after toggle failed: ${(err as Error).message}`),
    );

    return this.toDto(updated);
  }

  /**
   * 立即触发。
   *
   * - `inline=true`(默认 · 前端 ▶ 立即执行):直接复用用户身份创建 conv + 渲染 prompt,
   *   不走 BullMQ worker。前端拿到 conversationId 后跳到 /chat 自动 sendMessage —— 跟手动
   *   新建对话一致,SSE 从一开始就订阅,事件全程实时。后端 background watcher 异步监听
   *   conv 状态更新 TaskExecution。
   *
   * - `inline=false`(定时调度内部使用):走 BullMQ,worker 独立 spawn Pi(用户不在场也跑)。
   */
  async runNow(
    user: CurrentUser,
    id: string,
    opts: { inline?: boolean } = {},
  ): Promise<
    | { inline: true; conversationId: string; prompt: string; executionId: string }
    | { enqueued: true; jobId: string }
  > {
    const existing = await this.prisma.scheduledTask.findFirst({
      where: { id, tenantId: user.tenantId, deletedAt: null },
    });
    if (!existing) throw new NotFoundException();
    if (!existing.enabled) {
      throw new BadRequestException('task disabled — enable it before running');
    }
    await this.requireWritableWorkspace(user, existing.workspaceId);

    if (opts.inline) {
      return this.runNowInline(user, existing);
    }

    const jobId = `runnow-${existing.id}-${Date.now()}`;
    await this.queue.add(
      'run-now',
      { taskId: existing.id, mode: 'run-now' },
      { jobId, removeOnComplete: true, removeOnFail: false },
    );

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'task.run_now',
        targetType: 'ScheduledTask',
        targetId: existing.id,
        after: { jobId, mode: 'run-now' } as Prisma.InputJsonValue,
      },
    });

    return { enqueued: true, jobId };
  }

  /**
   * inline 模式:创建 conv + 渲染 prompt + 写 TaskExecution(running)+ 异步 watcher。
   * **不** 在这里调 sendMessage —— 由前端走用户 send 流程触发(让 SSE 在 Pi 启动前已订阅)。
   */
  private async runNowInline(
    user: CurrentUser,
    task: ScheduledTask,
  ): Promise<{ inline: true; conversationId: string; prompt: string; executionId: string }> {
    const dispatchedAt = new Date();

    // 渲染 prompt(复用 worker 同款 renderer)
    const lastSuccess = await this.prisma.taskExecution.findFirst({
      where: { taskId: task.id, status: 'succeeded' },
      orderBy: { startedAt: 'desc' },
      select: { outputSummary: true },
    });
    const wsRow = await this.prisma.workspace.findUnique({
      where: { id: task.workspaceId },
      select: { name: true },
    });
    const rendered = renderPromptTemplate(task.promptTemplate, {
      now: dispatchedAt,
      timezone: task.timezone,
      userName: user.name,
      workspaceName: wsRow?.name ?? '?',
      lastResult: lastSuccess?.outputSummary ?? null,
    });

    // 决定 conv:new 模式新建,continue 模式用 task.continueConvId
    let conversationId: string;
    if (task.conversationMode === 'continue') {
      if (!task.continueConvId) {
        throw new BadRequestException('continue mode but continueConvId missing');
      }
      const conv = await this.prisma.conversation.findFirst({
        where: {
          id: task.continueConvId,
          tenantId: task.tenantId,
          userId: user.id,
          status: { not: 'deleted' },
        },
        select: { id: true, status: true },
      });
      if (!conv) {
        throw new BadRequestException('continue conversation not found / not accessible');
      }
      if (conv.status === 'archived') {
        throw new BadRequestException('continue conversation is archived — restore first');
      }
      conversationId = conv.id;
    } else {
      const created = await this.conversations.create(user, {
        title: `[Task] ${task.name}`,
        workspaceId: task.workspaceId,
      });
      conversationId = created.id;
    }

    const exec = await this.prisma.taskExecution.create({
      data: {
        taskId: task.id,
        status: 'running',
        startedAt: dispatchedAt,
        promptUsed: rendered.slice(0, 2000),
        conversationId,
      },
    });

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'task.run_now',
        targetType: 'ScheduledTask',
        targetId: task.id,
        after: {
          mode: 'inline',
          executionId: exec.id,
          conversationId,
        } as Prisma.InputJsonValue,
      },
    });

    // background watcher · 不阻塞 HTTP response。错误吞掉(已 log)避免 unhandledRejection。
    void this.watchInlineExecution(exec.id, conversationId, dispatchedAt, task).catch((err) =>
      this.logger.error(`inline watcher ${exec.id}: ${(err as Error).message}`),
    );

    return { inline: true, conversationId, prompt: rendered, executionId: exec.id };
  }

  /**
   * 监听 inline 模式 conv 的最终状态,更新 TaskExecution。
   *
   * 跟 worker 的 waitForAssistant 同思路,但不 spawn Pi —— Pi 由前端 sendMessage 触发。
   * 超时 10min(给 multi-turn web-search 足够时间)。
   */
  private async watchInlineExecution(
    executionId: string,
    conversationId: string,
    dispatchedAt: Date,
    task: ScheduledTask,
  ): Promise<void> {
    const POLL_MS = 2_000;
    const TIMEOUT_MS = 10 * 60 * 1000;
    const baseline = dispatchedAt.getTime();
    const deadline = baseline + TIMEOUT_MS;
    // 等用户的前端发出 sendMessage 触发 Pi 进入 streaming 之前,
    // conv.runtimeStatus 可能是 idle/starting —— 必须先观察到 streaming/starting 才认为
    // task 真正在跑。如 5 分钟内还没观察到 streaming,认为用户没发消息,标 aborted。
    const STREAMING_GRACE_MS = 5 * 60 * 1000;
    let sawActive = false;

    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const fresh = await this.prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { runtimeStatus: true, status: true },
      });
      if (!fresh || fresh.status === 'deleted') {
        await this.prisma.taskExecution.update({
          where: { id: executionId },
          data: {
            status: 'failed',
            finishedAt: new Date(),
            durationMs: Date.now() - baseline,
            errorMessage: 'conversation deleted before completion',
          },
        });
        return;
      }
      if (fresh.runtimeStatus === 'streaming' || fresh.runtimeStatus === 'starting') {
        sawActive = true;
      }
      if (!sawActive && Date.now() - baseline > STREAMING_GRACE_MS) {
        await this.prisma.taskExecution.update({
          where: { id: executionId },
          data: {
            status: 'aborted',
            finishedAt: new Date(),
            durationMs: Date.now() - baseline,
            errorMessage: 'user never sent prompt within grace period (5 min)',
          },
        });
        return;
      }
      if (sawActive && fresh.runtimeStatus === 'idle') {
        const msg = await this.prisma.message.findFirst({
          where: {
            conversationId,
            role: 'assistant',
            status: 'completed',
            createdAt: { gt: dispatchedAt },
          },
          orderBy: { createdAt: 'desc' },
          select: { content: true },
        });
        const summary = msg?.content?.slice(0, 500) ?? '';
        await this.prisma.taskExecution.update({
          where: { id: executionId },
          data: {
            status: 'succeeded',
            finishedAt: new Date(),
            durationMs: Date.now() - baseline,
            outputSummary: summary,
          },
        });
        await this.prisma.scheduledTask.update({
          where: { id: task.id },
          data: { lastRunAt: new Date() },
        });
        return;
      }
      if (fresh.runtimeStatus === 'error') {
        const errEv = await this.prisma.agentEvent.findFirst({
          where: { conversationId, type: 'runtime.error' },
          orderBy: { createdAt: 'desc' },
          select: { raw: true },
        });
        const errMsg =
          (errEv?.raw as { message?: string } | null)?.message ?? 'Pi runtime reported error';
        await this.prisma.taskExecution.update({
          where: { id: executionId },
          data: {
            status: 'failed',
            finishedAt: new Date(),
            durationMs: Date.now() - baseline,
            errorMessage: errMsg,
          },
        });
        return;
      }
    }
    // timeout
    await this.prisma.taskExecution.update({
      where: { id: executionId },
      data: {
        status: 'timeout',
        finishedAt: new Date(),
        durationMs: Date.now() - baseline,
        errorMessage: `inline watcher timeout (>${Math.round(TIMEOUT_MS / 1000)}s)`,
      },
    });
  }

  /**
   * softDelete 后清掉 BullMQ 中的 repeatable / delayed job,避免触发已删 task。
   * worker 那边的 handleJob 也会校验 deletedAt + enabled,这里是双保险。
   */
  /**
   * 清掉 BullMQ 中该 task 关联的 job · best-effort。
   *
   *  - delayed once · jobId='once-<taskId>',直接 queue.remove
   *  - repeatable  · BullMQ v5 的内部 hash 不直接索引 jobId,完美清理需要扫描每个 r.id
   *    对应的 timestamped 子 hash 读 opts.repeat.jobId 匹配。这里做兜底实现 +
   *    依赖 worker.handleJob 内对 deletedAt != null / enabled=false 的二次校验跳过。
   *    Redis 残留 hash 由 BullMQ removeOnComplete (24h) + 配置 PR3 加 bullRepeatKey 字段
   *    实现稳定清理。
   */
  private async cleanupBullJob(taskId: string) {
    try {
      await this.queue.remove(`once-${taskId}`).catch(() => undefined);

      const repeatables = await this.queue.getRepeatableJobs(0, 1000);
      const targetJobId = `repeat-${taskId}`;
      const conn = (await this.queue.client) as unknown as {
        keys: (pattern: string) => Promise<string[]>;
        hget: (key: string, field: string) => Promise<string | null>;
      };
      for (const r of repeatables) {
        try {
          // 逐个反查 timestamped 副本的 opts.repeat.jobId
          const keys = await conn.keys(`bull:${TASKS_QUEUE_NAME}:repeat:${r.id}:*`);
          let matched = false;
          for (const k of keys) {
            const optsStr = await conn.hget(k, 'opts');
            if (!optsStr) continue;
            try {
              const parsed = JSON.parse(optsStr) as { repeat?: { jobId?: string } };
              if (parsed.repeat?.jobId === targetJobId) {
                matched = true;
                break;
              }
            } catch {
              /* ignore */
            }
          }
          if (matched) {
            await this.queue.removeRepeatableByKey(r.key);
          }
        } catch {
          /* ignore */
        }
      }
    } catch (err) {
      this.logger.warn(`cleanupBullJob ${taskId} failed: ${(err as Error).message}`);
    }
  }

  async listExecutions(
    user: CurrentUser,
    taskId: string,
    filter: ListExecutionsFilter,
  ): Promise<TaskExecution[]> {
    const task = await this.prisma.scheduledTask.findFirst({
      where: { id: taskId, tenantId: user.tenantId },
    });
    if (!task) throw new NotFoundException();
    await this.requireWorkspaceAccess(user, task.workspaceId);

    const where: Prisma.TaskExecutionWhereInput = { taskId };
    if (filter.status && isValidTaskExecutionStatus(filter.status)) {
      where.status = filter.status;
    }
    const limit = Math.min(filter.limit ?? 50, 200);

    return this.prisma.taskExecution.findMany({
      where,
      orderBy: { startedAt: 'desc' },
      take: limit,
    });
  }

  async getExecution(user: CurrentUser, executionId: string): Promise<TaskExecution> {
    const exec = await this.prisma.taskExecution.findFirst({
      where: { id: executionId, task: { tenantId: user.tenantId } },
      include: { task: true },
    });
    if (!exec) throw new NotFoundException();
    await this.requireWorkspaceAccess(user, exec.task.workspaceId);
    return exec;
  }
}

/** v0.2.1 M17 PR2 · 任务名 → 文件 slug · 保留中文 · 其他字符替换为 - */
function slugifyName(name: string): string {
  return (
    name
      .trim()
      .replace(/[^一-龥a-zA-Z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/-{2,}/g, '-')
      .slice(0, 80) || 'untitled'
  );
}
