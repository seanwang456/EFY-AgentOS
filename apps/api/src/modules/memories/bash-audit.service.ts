/**
 * docs/v0.2/22-sandbox.md §4 · v0.2 M12 PR3 起 · efy-bash-guard extension audit 上报
 *
 * 红线 26 · 跨租户隔离 · ctx.tenantId 从 extension token 解出
 * 红线 45 · 异步审计 · 不阻塞 tool_call handler(extension 端 fetch 不等返回)
 */
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../db/prisma.service';
import type { ExtensionContext } from './extension-token.guard';

export type BashAuditAction = 'blocked' | 'audited';

export interface BashAuditInput {
  action: BashAuditAction;
  command: string;
  reason: string;
}

@Injectable()
export class BashAuditService {
  private readonly logger = new Logger(BashAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(ctx: ExtensionContext, input: BashAuditInput): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          action: `extension.bash_guard.${input.action}`,
          targetType: 'Conversation',
          targetId: ctx.conversationId,
          after: {
            command: input.command.slice(0, 2_000),
            reason: input.reason.slice(0, 500),
          },
        },
      });
    } catch (err) {
      this.logger.warn(
        `bash-audit write failed (conv=${ctx.conversationId} action=${input.action}): ${(err as Error).message}`,
      );
    }
  }
}
