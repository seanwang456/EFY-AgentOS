import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { PrismaService } from '../db/prisma.service';
import { EventBusService } from './event-bus.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import type { PlatformAgentEvent } from '@efy/shared';

/**
 * 单 conversation 的 SSE 端点。
 * - Content-Type: text/event-stream
 * - 通过 `?after=<eventId>` 可重放该 cursor 之后的 AgentEvent(简版 Last-Event-ID 支持)
 * - reply 在 EventBus 中注册;客户端断开时清理订阅
 */
@Controller('api/conversations')
export class SseController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBusService,
  ) {}

  @Get(':id/events')
  async stream(
    @Param('id') conversationId: string,
    @Query('after') after: string | undefined,
    @CurrentUser() user: CurrentUserType,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    // 鉴权:M6 准备 §1 — 必须同租户 + 同用户(防 admin 跨租户)
    const conv = await this.prisma.conversation.findFirst({
      where: { id: conversationId, tenantId: user.tenantId, userId: user.id },
      select: { id: true },
    });
    if (!conv) {
      reply.status(404).send({ error: 'conversation not found' });
      return;
    }

    const raw = reply.raw;
    raw.statusCode = 200;
    raw.setHeader('Content-Type', 'text/event-stream');
    raw.setHeader('Cache-Control', 'no-cache, no-transform');
    raw.setHeader('Connection', 'keep-alive');
    raw.setHeader('X-Accel-Buffering', 'no');
    raw.flushHeaders?.();
    // M11 · 立刻写一个 :comment(SSE 标准注释 · 客户端忽略)强制中间 proxy(vite http-proxy)
    // 立即 flush headers + 首字节 · 否则 EventSource 端会因长时间无响应判 "未连接"。
    // 注:Cloudflare quick tunnel(免账号)对 SSE 仍有体系性 buffer 限制,padding 大小无效;
    // named tunnel 或 nginx 反代不受影响。详见 docs/17 §2.4。
    raw.write(`: connected ${Date.now()}\n\n`);

    // 重放(可选)
    if (after) {
      // 关键修复:用 createdAt 比较而非 id · agent_event.id 是 UUID v4(随机),
      // 字典序 ≠ 时间序 · 之前用 `id > after` 让 UUID 字典序 > after 的旧 events 被错误
      // replay · 工具调用对话的旧 runtime.state=streaming 被重发 · 前端 runtimeStatus 卡
      // streaming · 切回对话假"回复中" + 30s 后 stuck banner。
      const cursor = await this.prisma.agentEvent.findFirst({
        where: { id: after, conversationId },
        select: { createdAt: true },
      });
      const past = cursor
        ? await this.prisma.agentEvent.findMany({
            where: { conversationId, createdAt: { gt: cursor.createdAt } },
            orderBy: { createdAt: 'asc' },
            take: 200,
          })
        : [];
      for (const ev of past) {
        const data = ev.raw as unknown as PlatformAgentEvent;
        raw.write(
          `id: ${ev.id}\nevent: ${data?.type ?? 'unknown'}\ndata: ${JSON.stringify(data)}\n\n`,
        );
      }
    }

    // 注册并保持
    const unsubscribe = this.bus.subscribe(conversationId, raw);

    // 心跳:每 25s 一次 :ping,防代理超时
    const heartbeat = setInterval(() => {
      if (raw.writable) raw.write(`: ping ${Date.now()}\n\n`);
    }, 25_000);
    heartbeat.unref?.();

    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
    };
    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);
  }
}
