/**
 * docs/v0.2/21-collaboration.md §4 · v0.2.2 M14 PR5
 *
 * Pi extension(`efy-subagent.ts`)调用入口:
 *   POST /api/extensions/subagent/spawn  · 主 agent LLM 调 spawn_subagent tool → 立即 return childConvId
 *   GET  /api/extensions/subagent/status · extension setInterval(5s) 轮询
 *   POST /api/extensions/subagent/kill   · timeout / user abort 时 extension 主动调
 *
 * 红线:
 *  - 红线 25 · ExtensionTokenGuard 守护 · 反查 ctx.tenantId/userId/conversationId
 *  - 红线 40 · agentDepth=1 上限校验在 ConversationsService.spawnSubagent 入口
 *  - 红线 42 · EFY_SUBAGENT_ENABLED=false 时 spawn 端点返回 503
 *  - 红线 48 · poll/kill 端点 query 时强制 tenantId 匹配 + parentConversationId=ctx.conversationId
 */
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Logger,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Public } from '../auth/public.decorator';
import { ExtensionTokenGuard } from '../memories/extension-token.guard';
import type { ExtensionContext } from '../memories/extension-token.guard';
import { ConversationsService } from '../conversations/conversations.service';
import type {
  SubagentSpawnResponse,
  SubagentStatusResponse,
} from './types';

const SpawnSchema = z
  .object({
    task: z.string().min(1).max(5000),
    timeoutSeconds: z.coerce
      .number()
      .int()
      .min(30)
      .max(1800)
      .optional()
      .default(600),
  })
  .strict();

const KillSchema = z
  .object({
    childConvId: z.string().min(1),
    reason: z.enum(['timeout', 'user_abort']),
  })
  .strict();

@Controller()
@Public()
@UseGuards(ExtensionTokenGuard)
export class SubagentExtensionController {
  private readonly logger = new Logger(SubagentExtensionController.name);

  constructor(private readonly conversations: ConversationsService) {}

  @Post('api/extensions/subagent/spawn')
  async spawn(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<SubagentSpawnResponse> {
    const ctx = this.getCtx(req);
    const parsed = SpawnSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.conversations.spawnSubagent(ctx, parsed.data);
  }

  @Get('api/extensions/subagent/status')
  async status(
    @Req() req: FastifyRequest,
    @Query('id') childId: string,
  ): Promise<SubagentStatusResponse> {
    const ctx = this.getCtx(req);
    if (!childId) throw new BadRequestException('id required');
    return this.conversations.pollSubagentStatus(ctx, childId);
  }

  @Post('api/extensions/subagent/kill')
  async kill(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ killed: true }> {
    const ctx = this.getCtx(req);
    const parsed = KillSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    await this.conversations.killSubagent(
      ctx,
      parsed.data.childConvId,
      parsed.data.reason,
    );
    return { killed: true };
  }

  private getCtx(req: FastifyRequest): ExtensionContext {
    const ctx = (
      req as FastifyRequest & { extensionContext?: ExtensionContext }
    ).extensionContext;
    if (!ctx) {
      throw new ForbiddenException('extension context missing');
    }
    return ctx;
  }
}
