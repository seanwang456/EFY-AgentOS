/**
 * docs/15-scheduler.md §4.3 · worker 触发 Pi 的桥接
 *
 * - continue 模式:校 conv 存在 + streaming 检测 → ConversationsService.sendMessage → 等 idle
 * - new 模式:ConversationsService.create → sendMessage → 等 idle → (可选)archive
 *
 * 红线落地:
 *  28 · spawn Pi 用 task.createdByUserId 反查的 CurrentUser
 *  29 · 走 ConversationsService 通路,自动经 PathGuard + 完整 env 注入
 *  30 · 上游 worker.handleJob 在 dispatch 前做并发检查;本桥假设可执行
 *
 * 等待 idle 用 DB polling(每 1s 查 conv.runtimeStatus),timeout=5min;
 * timeout 后写 status='timeout',不强杀 Pi(它可能继续跑后台,assistant.completed 仍写入 conv)。
 */
import { Injectable, Logger } from '@nestjs/common';
import type { ScheduledTask } from '@efy/db';
import { PrismaService } from '../modules/db/prisma.service';
import { ConversationsService } from '../modules/conversations/conversations.service';
import type { CurrentUser, SystemRole, WorkspaceRole } from '../modules/auth/types';
import { EXECUTION_OUTPUT_SUMMARY_LENGTH } from '@efy/shared';

const POLL_INTERVAL_MS = 1_000;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export class ConcurrencyError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}

export interface TriggerResult {
  status: 'succeeded' | 'failed' | 'timeout';
  conversationId: string;
  outputSummary: string;
  errorMessage?: string;
}

@Injectable()
export class SchedulerPiBridge {
  private readonly logger = new Logger(SchedulerPiBridge.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly conversations: ConversationsService,
  ) {}

  /**
   * 反查 task.createdByUserId 构造 CurrentUser(红线 28)。
   * - workspaces 字段只含本次触发涉及的 workspace(其他不需要);
   *   ConversationsService 内部会校 workspaceId 是否在 memberships 内。
   */
  async loadCreatorAsCurrentUser(task: ScheduledTask): Promise<CurrentUser> {
    const u = await this.prisma.user.findFirst({
      where: { id: task.createdByUserId, tenantId: task.tenantId, status: 'active' },
      select: {
        id: true,
        tenantId: true,
        email: true,
        name: true,
        role: true,
        systemRole: true,
        tenant: { select: { slug: true } },
        memberships: {
          select: {
            role: true,
            workspace: { select: { id: true, name: true, rootPath: true, scope: true } },
          },
        },
      },
    });
    if (!u) {
      throw new Error(`task creator user ${task.createdByUserId} not found / suspended`);
    }
    return {
      id: u.id,
      tenantId: u.tenantId,
      tenantSlug: u.tenant.slug,
      email: u.email,
      name: u.name,
      role: u.role,
      systemRole: u.systemRole as SystemRole,
      workspaces: u.memberships.map((m) => ({
        id: m.workspace.id,
        name: m.workspace.name,
        rootPath: m.workspace.rootPath,
        scope: m.workspace.scope,
        role: m.role as WorkspaceRole,
      })),
      session: null,
    };
  }

  /**
   * continue 模式:在既有 conversation 内发新 prompt。
   *  - conv 必须存在 + 同 tenant/workspace + status!=deleted
   *  - 如果 runtimeStatus='streaming':wait 60s + 重读 → 仍 streaming 则抛 ConcurrencyError(上层写 skipped)
   *  - sendMessage(异步触发 Pi prompt) → poll 等 idle
   *  - 拿最新 assistant message 内容作 outputSummary
   */
  async triggerContinue(
    user: CurrentUser,
    task: ScheduledTask,
    prompt: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<TriggerResult> {
    if (!task.continueConvId) {
      throw new Error('continueConvId missing');
    }
    const conv = await this.prisma.conversation.findFirst({
      where: {
        id: task.continueConvId,
        tenantId: task.tenantId,
        workspaceId: task.workspaceId,
        status: { not: 'deleted' },
      },
    });
    if (!conv) {
      throw new Error(`continue conversation ${task.continueConvId} not found or deleted`);
    }
    if (conv.status === 'archived') {
      throw new Error('continue conversation is archived; user must restore first');
    }

    // streaming 检测(规范 §4.3)
    if (conv.runtimeStatus === 'streaming') {
      this.logger.warn(`conv ${conv.id} streaming, wait 60s + retry`);
      await new Promise((r) => setTimeout(r, 60_000));
      const fresh = await this.prisma.conversation.findUnique({ where: { id: conv.id } });
      if (fresh?.runtimeStatus === 'streaming') {
        throw new ConcurrencyError('conv being used by user (streaming)');
      }
    }

    const baseline = Date.now();
    await this.conversations.sendMessage(user, conv.id, prompt, {
      thinkingLevel: (task.thinkingLevel as 'off' | 'low' | 'medium' | 'high') ?? 'medium',
    });

    const wait = await this.waitForAssistant(conv.id, baseline, timeoutMs);
    return {
      status: wait.status,
      conversationId: conv.id,
      outputSummary: wait.summary ?? `[${wait.status} · ${wait.errorMessage ?? 'no detail'}]`,
      ...(wait.errorMessage ? { errorMessage: wait.errorMessage } : {}),
    };
  }

  /**
   * new 模式:新建 conv → sendMessage → 等 idle → (可选)archive。
   */
  async triggerNew(
    user: CurrentUser,
    task: ScheduledTask,
    prompt: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<TriggerResult> {
    const created = await this.conversations.create(user, {
      title: `[Task] ${task.name}`,
      workspaceId: task.workspaceId,
    });
    const convId = created.id;

    const baseline = Date.now();
    await this.conversations.sendMessage(user, convId, prompt, {
      thinkingLevel: (task.thinkingLevel as 'off' | 'low' | 'medium' | 'high') ?? 'medium',
    });
    const wait = await this.waitForAssistant(convId, baseline, timeoutMs);

    if (task.autoArchiveAfterRun && wait.status === 'succeeded') {
      try {
        await this.conversations.archive(user, convId);
      } catch (err) {
        this.logger.warn(`autoArchive ${convId} failed: ${(err as Error).message}`);
      }
    }

    return {
      status: wait.status,
      conversationId: convId,
      outputSummary: wait.summary ?? `[${wait.status} · ${wait.errorMessage ?? 'no detail'}]`,
      ...(wait.errorMessage ? { errorMessage: wait.errorMessage } : {}),
    };
  }

  /**
   * 轮询 conv.runtimeStatus + 最新 assistant message(createdAt > baseline)。
   *
   * 三态返回:
   *  - `'succeeded'`:runtimeStatus → idle 且找到 baseline 后的 completed assistant message
   *  - `'failed'`:runtimeStatus → error,或 idle 但 5s 内仍找不到 assistant message
   *    (常见原因:Pi 启动失败 / web-search 缺 bash / LLM API 错)
   *  - `'timeout'`:超过 timeoutMs(默认 5 min)
   *
   * 之前所有失败路径都标 'timeout',产生 "14s 后 timeout 但说 5 min" 的误导文案;现已区分。
   */
  private async waitForAssistant(
    conversationId: string,
    baselineMs: number,
    timeoutMs: number,
  ): Promise<{ status: 'succeeded' | 'failed' | 'timeout'; summary: string | null; errorMessage?: string }> {
    const deadline = Date.now() + timeoutMs;
    let lastStatus = 'starting';
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      const fresh = await this.prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { runtimeStatus: true, status: true },
      });
      if (!fresh) {
        return { status: 'failed', summary: null, errorMessage: 'conversation deleted before completion' };
      }
      lastStatus = fresh.runtimeStatus;
      if (fresh.runtimeStatus === 'idle' || fresh.runtimeStatus === 'error') {
        const msg = await this.prisma.message.findFirst({
          where: {
            conversationId,
            role: 'assistant',
            status: 'completed',
            createdAt: { gt: new Date(baselineMs) },
          },
          orderBy: { createdAt: 'desc' },
          select: { content: true },
        });
        if (msg && msg.content) {
          return { status: 'succeeded', summary: msg.content.slice(0, EXECUTION_OUTPUT_SUMMARY_LENGTH) };
        }
        // error 状态:Pi runtime 已经报错,捞最新 runtime.error 事件作 errorMessage
        if (fresh.runtimeStatus === 'error') {
          const errEv = await this.prisma.agentEvent.findFirst({
            where: { conversationId, type: 'runtime.error' },
            orderBy: { createdAt: 'desc' },
            select: { raw: true },
          });
          const msg =
            (errEv?.raw as { message?: string } | null)?.message ?? 'Pi runtime reported error';
          return { status: 'failed', summary: null, errorMessage: msg };
        }
        // idle 但没 assistant message 时,继续等 5s(可能 message persist 慢)
        const extraDeadline = Math.min(Date.now() + 5_000, deadline);
        while (Date.now() < extraDeadline) {
          await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
          const retry = await this.prisma.message.findFirst({
            where: {
              conversationId,
              role: 'assistant',
              status: 'completed',
              createdAt: { gt: new Date(baselineMs) },
            },
            orderBy: { createdAt: 'desc' },
            select: { content: true },
          });
          if (retry?.content) {
            return { status: 'succeeded', summary: retry.content.slice(0, EXECUTION_OUTPUT_SUMMARY_LENGTH) };
          }
        }
        return {
          status: 'failed',
          summary: null,
          errorMessage: 'conversation ended (idle) without producing assistant message',
        };
      }
    }
    this.logger.warn(`waitForAssistant timeout convId=${conversationId} lastStatus=${lastStatus}`);
    return {
      status: 'timeout',
      summary: null,
      errorMessage: `timeout waiting for assistant.completed (>${Math.round(timeoutMs / 1000)}s, lastStatus=${lastStatus})`,
    };
  }
}
