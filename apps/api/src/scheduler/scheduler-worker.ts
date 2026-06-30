/**
 * docs/15-scheduler.md §4 · scheduler worker
 *
 * - 启动时拉所有 enabled task 注册 repeatable / delayed job 到 BullMQ
 * - 60s 轮询兜底 syncFromDb()(覆盖 worker 启动后 API 进程 add 的 task)
 * - handleJob() PR2 占位:写 succeeded placeholder;PR3 改真实 Pi 触发
 * - graceful shutdown:close worker + queue
 *
 * 红线 30/32 二次校验 PR3 在 handleJob 内落地。
 */
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Job, Queue, Worker } from 'bullmq';
import type { ScheduledTask } from '@efy/db';
import { PrismaService } from '../modules/db/prisma.service';
import {
  TASKS_QUEUE_NAME,
  createTasksQueue,
  createTasksWorker,
} from './bull-queue';
import { computeNextRunAt } from '../modules/scheduler/cron-validator';
import { expandCronShortcut, isCronShortcut } from '@efy/shared';
import { ConcurrencyError, SchedulerPiBridge } from './scheduler-pi-bridge';
import { renderPromptTemplate } from './prompt-renderer';

const SYNC_INTERVAL_MS = 60 * 1000;

@Injectable()
export class SchedulerWorker implements OnModuleDestroy {
  private readonly logger = new Logger(SchedulerWorker.name);
  private queue?: Queue;
  private worker?: Worker;
  private syncTimer?: NodeJS.Timeout;
  private shuttingDown = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly bridge: SchedulerPiBridge,
  ) {}

  async start() {
    this.queue = createTasksQueue();
    this.worker = createTasksWorker((job) => this.handleJob(job));

    this.worker.on('failed', (job, err) => {
      this.logger.error(`job ${job?.id} failed: ${err.message}`);
    });
    this.worker.on('completed', (job) => {
      this.logger.debug?.(`job ${job.id} completed`);
    });

    await this.reconcileZombieExecutions();
    await this.syncFromDb();
    await this.registerAuditRetention();

    this.syncTimer = setInterval(() => {
      this.syncFromDb().catch((err) => {
        this.logger.warn(`syncFromDb failed: ${(err as Error).message}`);
      });
    }, SYNC_INTERVAL_MS);

    this.logger.log(`scheduler worker ready · queue=${TASKS_QUEUE_NAME}`);
  }

  /**
   * v0.1.1 hotfix · 启动时回收孤儿 TaskExecution。
   * 上次 worker 进程在 triggerNew/triggerContinue 中途被 kill 时,exec.update
   * 没机会跑,留下 status='running' 的僵尸行(finishedAt/conversationId 均 null)。
   * 阈值 = max(triggerTimeoutMs, 10min) — 10 分钟前还 running 的肯定是僵尸。
   * 类比 conversations.service 的 reconcileOrphans。
   */
  private async reconcileZombieExecutions() {
    const threshold = new Date(Date.now() - 10 * 60 * 1000);
    const now = new Date();
    const r = await this.prisma.taskExecution.updateMany({
      where: { status: 'running', startedAt: { lt: threshold } },
      data: {
        status: 'failed',
        finishedAt: now,
        errorMessage: 'zombie (recovered on worker boot)',
      },
    });
    if (r.count > 0) {
      this.logger.log(`reconciled ${r.count} zombie TaskExecution(s) on boot`);
    }
  }

  /**
   * M10 PR3 · 注册 AuditLog 90 天 retention daily cron。
   * 凌晨 03:00 (Asia/Shanghai) 跑;按 tenant.auditRetentionDays 单独计算阈值。
   */
  private async registerAuditRetention() {
    if (!this.queue) return;
    await this.queue.add(
      'audit-retention',
      {},
      {
        repeat: { pattern: '0 3 * * *', tz: 'Asia/Shanghai' },
        jobId: 'audit-retention-daily',
      },
    );
    this.logger.log('audit-retention daily cron registered (03:00 Asia/Shanghai)');
  }

  private async handleAuditRetention() {
    const tenants = await this.prisma.tenant.findMany({
      select: { id: true, auditRetentionDays: true },
    });
    let total = 0;
    const perTenant: Record<string, number> = {};
    for (const t of tenants) {
      const threshold = new Date(Date.now() - t.auditRetentionDays * 86_400_000);
      const r = await this.prisma.auditLog.deleteMany({
        where: { tenantId: t.id, createdAt: { lt: threshold } },
      });
      total += r.count;
      perTenant[t.id] = r.count;
    }
    this.logger.log(
      `audit retention deleted=${total} across ${tenants.length} tenant(s) · ${JSON.stringify(perTenant)}`,
    );
    if (total > 0 && tenants[0]) {
      await this.prisma.auditLog.create({
        data: {
          tenantId: tenants[0].id,
          userId: null,
          action: 'audit.retention.executed',
          targetType: 'AuditLog',
          metadata: { totalDeleted: total, tenantCount: tenants.length, perTenant },
        },
      });
    }
  }

  /**
   * 拉 enabled + deletedAt=null 的 task,对每条:
   * - @once + scheduledAt 未来 → delayed job(jobId=once-<taskId>)
   * - 其他 → repeatable job(jobId=repeat-<taskId>)
   * BullMQ 内部按 jobId 去重,重复 add 不会重复触发。
   */
  private async syncFromDb() {
    if (!this.queue || this.shuttingDown) return;
    const tasks = await this.prisma.scheduledTask.findMany({
      where: { enabled: true, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    for (const t of tasks) {
      try {
        await this.registerJob(t);
      } catch (err) {
        this.logger.warn(`register task ${t.id} failed: ${(err as Error).message}`);
      }
    }
  }

  private async registerJob(task: ScheduledTask) {
    if (!this.queue) return;
    if (task.cronExpression === '@once') {
      if (!task.scheduledAt) return;
      const delay = task.scheduledAt.getTime() - Date.now();
      // 过去 60s 内的(syncFromDb 错过)立即触发;再老的认为彻底过期
      if (delay < -60_000) return;
      const effectiveDelay = Math.max(0, delay);
      await this.queue.add(
        'once',
        { taskId: task.id, mode: 'once' },
        { delay: effectiveDelay, jobId: `once-${task.id}` },
      );
      return;
    }

    const pattern = isCronShortcut(task.cronExpression)
      ? expandCronShortcut(task.cronExpression)
      : task.cronExpression;
    await this.queue.add(
      'repeat',
      { taskId: task.id, mode: 'repeat' },
      {
        repeat: { pattern, tz: task.timezone },
        jobId: `repeat-${task.id}`,
      },
    );
  }

  /**
   * 完整实现 · 红线 28/29/30 落地。
   *
   *  - 反查 task + creator user(构造 CurrentUser)
   *  - 并发上限校验 → skipped
   *  - 渲染 promptTemplate(5 变量)
   *  - 写 TaskExecution status='running'
   *  - 调 SchedulerPiBridge.triggerContinue / triggerNew
   *  - finally:更新 TaskExecution finishedAt / durationMs / outputSummary / status
   *  - 更新 task.lastRunAt + nextRunAt
   *  - AuditLog `task.execution`
   */
  private async handleJob(job: Job) {
    // M10 PR3 · 系统级 audit retention job 走独立分支
    if (job.name === 'audit-retention') {
      try {
        await this.handleAuditRetention();
      } catch (err) {
        this.logger.error(`audit-retention failed: ${(err as Error).message}`);
      }
      return;
    }

    const { taskId, mode: jobMode } = job.data as { taskId: string; mode?: string };
    const dispatchedAt = new Date();
    const task = await this.prisma.scheduledTask.findFirst({
      where: { id: taskId, deletedAt: null },
    });
    if (!task) {
      this.logger.warn(`job ${job.id} · task ${taskId} not found / deleted, skip`);
      return;
    }
    if (!task.enabled) {
      this.logger.debug?.(`job ${job.id} · task ${taskId} disabled, write skipped exec`);
      await this.writeSkipped(task, dispatchedAt, 'task disabled at trigger time');
      return;
    }

    // 红线 30 · 并发上限
    const running = await this.prisma.taskExecution.count({
      where: { taskId: task.id, status: { in: ['pending', 'running'] } },
    });
    if (running >= task.maxConcurrency) {
      await this.writeSkipped(
        task,
        dispatchedAt,
        `concurrency limit reached (${running}/${task.maxConcurrency})`,
      );
      return;
    }

    // 构造创建者身份(红线 28)
    let user;
    try {
      user = await this.bridge.loadCreatorAsCurrentUser(task);
    } catch (err) {
      await this.writeFailed(task, dispatchedAt, `creator load failed: ${(err as Error).message}`);
      return;
    }

    // 上一次 succeeded 的 outputSummary(供 {{lastResult}})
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

    // 写 running TaskExecution
    const exec = await this.prisma.taskExecution.create({
      data: {
        taskId: task.id,
        status: 'running',
        startedAt: dispatchedAt,
        promptUsed: rendered.slice(0, 2000),
      },
    });

    try {
      const result =
        task.conversationMode === 'continue'
          ? await this.bridge.triggerContinue(user, task, rendered)
          : await this.bridge.triggerNew(user, task, rendered);

      const finishedAt = new Date();
      await this.prisma.taskExecution.update({
        where: { id: exec.id },
        data: {
          status: result.status,
          finishedAt,
          durationMs: finishedAt.getTime() - dispatchedAt.getTime(),
          outputSummary: result.outputSummary,
          errorMessage: result.errorMessage,
          conversationId: result.conversationId,
        },
      });

      await this.prisma.scheduledTask.update({
        where: { id: task.id },
        data: {
          lastRunAt: finishedAt,
          nextRunAt: computeNextRunAt(task.cronExpression, task.scheduledAt, task.timezone),
        },
      });

      await this.prisma.auditLog.create({
        data: {
          tenantId: task.tenantId,
          userId: task.createdByUserId,
          action: 'task.execution',
          targetType: 'TaskExecution',
          targetId: exec.id,
          after: {
            taskId: task.id,
            status: result.status,
            mode: jobMode ?? task.conversationMode,
            conversationId: result.conversationId,
          },
        },
      });

      this.logger.log(
        `job ${job.id} · task ${task.id} ${result.status} · conv=${result.conversationId} · next=${task.nextRunAt?.toISOString() ?? '?'}`,
      );
    } catch (err) {
      const finishedAt = new Date();
      const isConcurrency = err instanceof ConcurrencyError;
      await this.prisma.taskExecution.update({
        where: { id: exec.id },
        data: {
          status: isConcurrency ? 'skipped' : 'failed',
          finishedAt,
          durationMs: finishedAt.getTime() - dispatchedAt.getTime(),
          errorMessage: (err as Error).message,
        },
      });
      await this.prisma.scheduledTask.update({
        where: { id: task.id },
        data: {
          lastRunAt: finishedAt,
          nextRunAt: computeNextRunAt(task.cronExpression, task.scheduledAt, task.timezone),
        },
      });
      await this.prisma.auditLog.create({
        data: {
          tenantId: task.tenantId,
          userId: task.createdByUserId,
          action: isConcurrency ? 'task.execution.skipped' : 'task.execution.failed',
          targetType: 'TaskExecution',
          targetId: exec.id,
          after: { taskId: task.id, error: (err as Error).message.slice(0, 200) },
        },
      });
      this.logger.warn(`job ${job.id} · task ${task.id} ${isConcurrency ? 'skipped' : 'failed'}: ${(err as Error).message}`);
    }
  }

  private async writeSkipped(task: ScheduledTask, dispatchedAt: Date, reason: string) {
    const finishedAt = new Date();
    const exec = await this.prisma.taskExecution.create({
      data: {
        taskId: task.id,
        status: 'skipped',
        startedAt: dispatchedAt,
        finishedAt,
        durationMs: 0,
        promptUsed: task.promptTemplate.slice(0, 200),
        errorMessage: reason,
      },
    });
    await this.prisma.auditLog.create({
      data: {
        tenantId: task.tenantId,
        userId: task.createdByUserId,
        action: 'task.execution.skipped',
        targetType: 'TaskExecution',
        targetId: exec.id,
        after: { taskId: task.id, reason },
      },
    });
  }

  private async writeFailed(task: ScheduledTask, dispatchedAt: Date, reason: string) {
    const finishedAt = new Date();
    const exec = await this.prisma.taskExecution.create({
      data: {
        taskId: task.id,
        status: 'failed',
        startedAt: dispatchedAt,
        finishedAt,
        durationMs: 0,
        promptUsed: task.promptTemplate.slice(0, 200),
        errorMessage: reason,
      },
    });
    await this.prisma.auditLog.create({
      data: {
        tenantId: task.tenantId,
        userId: task.createdByUserId,
        action: 'task.execution.failed',
        targetType: 'TaskExecution',
        targetId: exec.id,
        after: { taskId: task.id, error: reason.slice(0, 200) },
      },
    });
  }

  /**
   * 删除 task 时调用,确保 BullMQ 不再触发。
   * 由 SchedulerService 在 softDelete 后调(M9-PR3 加挂)。
   */
  async removeJob(taskId: string) {
    if (!this.queue) return;
    try {
      // 删 delayed once job
      await this.queue.remove(`once-${taskId}`).catch(() => undefined);
      // 删 repeatable
      const repeatables = await this.queue.getRepeatableJobs(0, 1000);
      for (const r of repeatables) {
        if (r.id === `repeat-${taskId}`) {
          await this.queue.removeRepeatableByKey(r.key);
        }
      }
    } catch (err) {
      this.logger.warn(`removeJob ${taskId} failed: ${(err as Error).message}`);
    }
  }

  async onModuleDestroy() {
    await this.close();
  }

  async close() {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    if (this.syncTimer) clearInterval(this.syncTimer);
    if (this.worker) await this.worker.close();
    if (this.queue) await this.queue.close();
    this.logger.log('scheduler worker shut down');
  }
}
