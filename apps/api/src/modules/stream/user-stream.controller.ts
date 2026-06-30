import { Controller, Get, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { UserStreamService } from './user-stream.service';
import { FileWatcherService } from '../files/file-watcher.service';

/**
 * GET /api/stream/user · 用户级 SSE。
 *
 * 单连接订阅当前用户所有 workspace 的 fs.changed + 后续 session.changed(M9 留口)。
 * 连接建立时 lazy 起 chokidar watcher,断连 5 分钟后回收(防短暂刷新反复创建)。
 */
@Controller('api/stream')
export class UserStreamController {
  constructor(
    private readonly userStream: UserStreamService,
    private readonly fileWatcher: FileWatcherService,
  ) {}

  @Get('user')
  async stream(
    @CurrentUser() user: CurrentUserType,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const raw = reply.raw;
    raw.statusCode = 200;
    raw.setHeader('Content-Type', 'text/event-stream');
    raw.setHeader('Cache-Control', 'no-cache, no-transform');
    raw.setHeader('Connection', 'keep-alive');
    raw.setHeader('X-Accel-Buffering', 'no');
    raw.flushHeaders?.();
    // v0.1.1 · 立写 :comment(SSE 标准注释 · 客户端忽略)触发中间代理立即 flush headers + 首字节,
    // 避免 EventSource 端等到 25s 心跳前判 "未连接"。与 sse.controller.ts:46-51 对齐。
    // 注:cloudflare quick tunnel 对 SSE body 仍有体系性 buffer · padding 大小无效;named tunnel 不受影响。
    raw.write(`: connected ${Date.now()}\n\n`);

    const workspaces = user.workspaces.map((w) => ({ id: w.id, rootPath: w.rootPath }));
    this.fileWatcher.ensureWatcher(user.id, workspaces);
    // v0.2 M14 PR-A · tenant-shared 跨 user 共享 watcher · refCount 复用
    this.fileWatcher.ensureTenantWatcher(user.tenantSlug, user.tenantId);

    const unsubscribe = this.userStream.subscribe(user.id, (event) => {
      if (!raw.writable) return;
      raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    });

    // 心跳 25s
    const heartbeat = setInterval(() => {
      if (raw.writable) raw.write(`: ping ${Date.now()}\n\n`);
    }, 25_000);
    heartbeat.unref?.();

    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
      this.fileWatcher.releaseWatcher(user.id);
      this.fileWatcher.releaseTenantWatcher(user.tenantSlug);
    };
    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);
  }
}
