import { Injectable, Logger } from '@nestjs/common';
import type { UserStreamEvent } from '@efy/shared';
import { PrismaService } from '../db/prisma.service';

export type UserStreamSubscriber = (event: UserStreamEvent) => void;

/**
 * 按 userId 广播 UserStreamEvent(fs.changed / session.changed / tenant.* )。
 * 与 conversation 级 EventBus 平级,但作用域是单个用户在所有 workspace 的事件。
 *
 * Map<userId, Set<Subscriber>>:fire-and-forget,出错不影响其他订阅者。
 *
 * v0.2 M14 PR-A · broadcastToTenant / broadcastToTenantAdmins · 一对多到同租户在线 user。
 */
@Injectable()
export class UserStreamService {
  private readonly logger = new Logger(UserStreamService.name);
  private readonly subscribers = new Map<string, Set<UserStreamSubscriber>>();

  constructor(private readonly prisma: PrismaService) {}

  publishToUser(userId: string, event: UserStreamEvent): void {
    const set = this.subscribers.get(userId);
    if (!set) return;
    for (const cb of set) {
      try {
        cb(event);
      } catch (err) {
        this.logger.warn(`user stream send failed for ${userId}: ${(err as Error).message}`);
      }
    }
  }

  subscribe(userId: string, cb: UserStreamSubscriber): () => void {
    let set = this.subscribers.get(userId);
    if (!set) {
      set = new Set();
      this.subscribers.set(userId, set);
    }
    set.add(cb);

    return () => {
      const s = this.subscribers.get(userId);
      if (!s) return;
      s.delete(cb);
      if (s.size === 0) this.subscribers.delete(userId);
    };
  }

  subscriberCount(userId: string): number {
    return this.subscribers.get(userId)?.size ?? 0;
  }

  /** docs/v0.2/21 §6.3 · 推到同 tenant 所有在线 user。O(n) 遍历 subscribers + DB JOIN 过滤 tenant。 */
  async broadcastToTenant(tenantId: string, event: UserStreamEvent): Promise<void> {
    const onlineUserIds = Array.from(this.subscribers.keys());
    if (onlineUserIds.length === 0) return;
    const users = await this.prisma.user.findMany({
      where: { id: { in: onlineUserIds }, tenantId },
      select: { id: true },
    });
    for (const u of users) this.publishToUser(u.id, event);
  }

  /** docs/v0.2/21 §6.2 · 越权写入只推给 admin(避免普通 user 看到 admin 警报) */
  async broadcastToTenantAdmins(tenantId: string, event: UserStreamEvent): Promise<void> {
    const onlineUserIds = Array.from(this.subscribers.keys());
    if (onlineUserIds.length === 0) return;
    const admins = await this.prisma.user.findMany({
      where: { id: { in: onlineUserIds }, tenantId, systemRole: 'admin' },
      select: { id: true },
    });
    for (const a of admins) this.publishToUser(a.id, event);
  }
}
