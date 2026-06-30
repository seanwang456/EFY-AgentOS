/**
 * docs/14-memory.md §4.1 · ExtensionController
 * docs/v0.2/20-memory.md §4 · v0.2 M13 PR3 起新增 session_search 端点
 * docs/v0.2/20-memory.md §9 · v0.2 M13 PR4 起新增 event-context 端点
 * docs/v0.2/22-sandbox.md §4 · v0.2 M12 PR3 起新增 bash-audit 端点
 *
 * 红线 25(v0.2 演进 3→8)· 仅以下 8 端点接受 x-efy-extension-token,其它 controller 不挂 ExtensionTokenGuard:
 *   GET  /api/memories/personal-systemprompt
 *   POST /api/memories/auto
 *   POST /api/extensions/refresh-token
 *   GET  /api/extensions/llm-config
 *   POST /api/extensions/session-search   ← v0.2 M13 PR3 新增
 *   POST /api/extensions/event-context    ← v0.2 M13 PR4 新增
 *   POST /api/extensions/calendar-event   ← v0.2 M13 PR4 增强 · AI 主动创建日历事件
 *   POST /api/extensions/bash-audit       ← v0.2 M12 PR3 新增 · efy-bash-guard 审计上报
 */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Prisma } from '@efy/db';
import {
  MEMORY_CATEGORIES,
  MEMORY_CONTENT_MAX_LENGTH,
  MEMORY_TITLE_MAX_LENGTH,
  MEMORY_WEIGHT_MAX,
  MEMORY_WEIGHT_MIN,
} from '@efy/shared';
import { PrismaService } from '../db/prisma.service';
import { Public } from '../auth/public.decorator';
import { ExtensionTokenGuard } from './extension-token.guard';
import { generateExtensionToken, isWithinRefreshGrace } from './extension-token.util';
import { MemoriesService } from './memories.service';
import { BashAuditService } from './bash-audit.service';
import { TenantLlmConfigService } from '../tenant-llm-config/tenant-llm-config.service';
import { SessionSearchService } from '../conversations/session-search.service';

// v0.2.1 M17 PR3 · 删除 EventContextService import + EventContextBodySchema + CalendarEventBodySchema
// (端点已删 · tasks/calendar 改走 .efy/ 文件)

const AutoBodySchema = z
  .object({
    items: z
      .array(
        z
          .object({
            category: z.enum(MEMORY_CATEGORIES).optional(),
            title: z.string().min(1).max(MEMORY_TITLE_MAX_LENGTH),
            content: z.string().min(1).max(MEMORY_CONTENT_MAX_LENGTH),
            weight: z.number().int().min(MEMORY_WEIGHT_MIN).max(MEMORY_WEIGHT_MAX).optional(),
          })
          .strict(),
      )
      .max(20),
  })
  .strict();

const SessionSearchExtBodySchema = z
  .object({
    query: z.string().trim().min(1).max(200),
    daysBack: z.coerce.number().int().min(1).max(365).default(90),
    maxSessions: z.coerce.number().int().min(1).max(5).default(3),
  })
  .strict();

const BashAuditBodySchema = z
  .object({
    action: z.enum(['blocked', 'audited']),
    command: z.string().min(1).max(2_000),
    reason: z.string().min(1).max(500),
    conversationId: z.string().min(1).optional(),
  })
  .strict();

@Controller()
@Public() // 不走 cookie session;改由 ExtensionTokenGuard 验 HMAC token
@UseGuards(ExtensionTokenGuard)
export class ExtensionController {
  constructor(
    private readonly svc: MemoriesService,
    private readonly prisma: PrismaService,
    private readonly llmConfig: TenantLlmConfigService,
    private readonly sessionSearch: SessionSearchService,
    private readonly bashAudit: BashAuditService,
  ) {}

  /** GET /api/memories/personal-systemprompt — 返回该 user 在该 workspace 的偏好 markdown */
  @Get('api/memories/personal-systemprompt')
  async personalSystemPrompt(@Req() req: FastifyRequest) {
    const ctx = req.extensionContext;
    if (!ctx) throw new UnauthorizedException();
    if (ctx.expired) throw new UnauthorizedException('token expired, refresh first');

    const text = await this.svc.getPersonalSystemPrompt(ctx.tenantId, ctx.userId, ctx.workspaceId);
    return { content: text };
  }

  /** POST /api/memories/auto — extension 上送 auto archive 条目 */
  @Post('api/memories/auto')
  async auto(@Req() req: FastifyRequest, @Body() body: unknown) {
    const ctx = req.extensionContext;
    if (!ctx) throw new UnauthorizedException();
    if (ctx.expired) throw new UnauthorizedException('token expired, refresh first');

    const parsed = AutoBodySchema.safeParse(body ?? { items: [] });
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.autoArchive(ctx, parsed.data.items);
  }

  /**
   * GET /api/extensions/llm-config — 拉 tenant 级 LLM 配置(明文,供 efy-memory.ts agent_end 摸要)
   * 返回 null 表示该 tenant 未配 LLM(extension 静默跳过摸要)
   */
  @Get('api/extensions/llm-config')
  async llmConfigForExtension(@Req() req: FastifyRequest) {
    const ctx = req.extensionContext;
    if (!ctx) throw new UnauthorizedException();
    if (ctx.expired) throw new UnauthorizedException('token expired, refresh first');
    const cfg = await this.llmConfig.getForExtension(ctx.tenantId);
    return cfg ?? { configured: false };
  }

  /**
   * POST /api/extensions/session-search — v0.2 M13 PR3 新增。
   * Pi extension `efy-session-search.ts` 调用此端点查历史 conv。
   * 红线 35 收窄:只搜当前 conv 所属 workspace + 自己 personal conv。
   */
  @Post('api/extensions/session-search')
  async sessionSearchForExtension(@Req() req: FastifyRequest, @Body() body: unknown) {
    const ctx = req.extensionContext;
    if (!ctx) throw new UnauthorizedException();
    if (ctx.expired) throw new UnauthorizedException('token expired, refresh first');
    const parsed = SessionSearchExtBodySchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.sessionSearch.searchForExtension(ctx, parsed.data);
  }

  // v0.2.1 M17 PR3 · 删除 /api/extensions/event-context + /api/extensions/calendar-event
  // tasks / calendar 已迁 .efy/*.md 文件 + 通用 fs 工具操作。
  // 红线 25 端点 8 → 6。

  /**
   * POST /api/extensions/refresh-token — 续期。
   * 接受 expired token(若过期 < 60s);超过 grace 窗口 → 401(Pi 静默失败)
   */
  @Post('api/extensions/refresh-token')
  async refresh(@Req() req: FastifyRequest) {
    const ctx = req.extensionContext;
    if (!ctx) throw new UnauthorizedException();
    if (ctx.expired) {
      const within = isWithinRefreshGrace({
        conversationId: ctx.conversationId,
        expiresAt: ctx.expiresAt,
      });
      if (!within) {
        throw new UnauthorizedException('token expired beyond grace window');
      }
    }
    const fresh = generateExtensionToken(ctx.conversationId);
    await this.prisma.auditLog
      .create({
        data: {
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          action: 'extension.token.refresh',
          targetType: 'Conversation',
          targetId: ctx.conversationId,
          after: { expiresAt: fresh.expiresAt } as Prisma.InputJsonValue,
        },
      })
      .catch(() => {
        /* swallow */
      });
    return { token: fresh.token, expiresAt: fresh.expiresAt };
  }

  /**
   * POST /api/extensions/bash-audit — v0.2 M12 PR3 新增。
   * efy-bash-guard extension 在 block / audit 时异步上报。
   * 红线 26 · tenantId 由 ExtensionTokenGuard 解出;红线 45 · 异步审计不阻塞策略判定。
   */
  @Post('api/extensions/bash-audit')
  async bashAuditReport(@Req() req: FastifyRequest, @Body() body: unknown) {
    const ctx = req.extensionContext;
    if (!ctx) throw new UnauthorizedException();
    if (ctx.expired) throw new UnauthorizedException('token expired, refresh first');
    const parsed = BashAuditBodySchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    await this.bashAudit.record(ctx, {
      action: parsed.data.action,
      command: parsed.data.command,
      reason: parsed.data.reason,
    });
    return { ok: true };
  }
}
