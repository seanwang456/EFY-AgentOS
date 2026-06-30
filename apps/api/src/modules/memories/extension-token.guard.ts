/**
 * docs/14-memory.md §4.1 · ExtensionTokenGuard
 *
 * 红线 25 · 仅挂在 ExtensionController(/api/memories/auto, /personal-systemprompt, /extensions/refresh-token)
 *
 * 行为:
 *  - 读 `x-efy-extension-token` 头 → verify
 *  - 反查 conversation 拿 tenantId/userId/workspaceId · 校 status != deleted
 *  - 把 ctx 绑到 request.extensionContext
 *  - **不**在这里拒 expired(refresh 端点要接受 expired) — 由 controller 方法决定
 */
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { PrismaService } from '../db/prisma.service';
import { verifyExtensionToken } from './extension-token.util';

export interface ExtensionContext {
  conversationId: string;
  tenantId: string;
  userId: string;
  workspaceId: string;
  expired: boolean;
  expiresAt: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    extensionContext?: ExtensionContext;
  }
}

@Injectable()
export class ExtensionTokenGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<FastifyRequest>();
    const tokenHeader = req.headers['x-efy-extension-token'];
    const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
    if (!token) throw new UnauthorizedException('missing extension token');

    const v = verifyExtensionToken(token);
    if (!v.valid || !v.payload) throw new UnauthorizedException('invalid extension token');

    // 反查 conversation 拿到 tenantId/userId/workspaceId · 红线 26 自然带 tenantId
    const conv = await this.prisma.conversation.findUnique({
      where: { id: v.payload.conversationId },
      select: {
        id: true,
        tenantId: true,
        userId: true,
        workspaceId: true,
        status: true,
      },
    });
    if (!conv || conv.status === 'deleted') {
      throw new UnauthorizedException('conversation not found or deleted');
    }

    req.extensionContext = {
      conversationId: conv.id,
      tenantId: conv.tenantId,
      userId: conv.userId,
      workspaceId: conv.workspaceId,
      expired: v.expired,
      expiresAt: v.payload.expiresAt,
    };
    return true;
  }
}
