import { Injectable, Logger } from '@nestjs/common';

const WINDOW_MS = 60_000; // 1 分钟窗口
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000; // 锁 15 分钟

interface AttemptRecord {
  count: number;
  firstAt: number;
  lockedUntil: number; // 0 → 未锁
}

/**
 * 同 IP + email 组合的登录失败计数。1 分钟窗口 > 5 次失败 → 锁定 15 分钟,期间登录直接 429。
 * 成功登录 → 清空记录。
 *
 * 红线 18:登录速率限制(in-memory,M10 改 Redis 跨进程)。
 */
@Injectable()
export class LoginRateLimitService {
  private readonly logger = new Logger(LoginRateLimitService.name);
  private readonly attempts = new Map<string, AttemptRecord>();

  private key(ip: string, email: string): string {
    return `${ip || 'unknown'}::${email.toLowerCase()}`;
  }

  /** 锁定中返回 ms-until-unlock,否则 0 */
  isLocked(ip: string, email: string): number {
    const rec = this.attempts.get(this.key(ip, email));
    if (!rec) return 0;
    const remaining = rec.lockedUntil - Date.now();
    return remaining > 0 ? remaining : 0;
  }

  recordFailure(ip: string, email: string): { locked: boolean; remainingMs: number } {
    const k = this.key(ip, email);
    const now = Date.now();
    const rec = this.attempts.get(k);
    if (!rec) {
      this.attempts.set(k, { count: 1, firstAt: now, lockedUntil: 0 });
      return { locked: false, remainingMs: 0 };
    }
    // 窗口外 → 重置
    if (now - rec.firstAt > WINDOW_MS) {
      rec.count = 1;
      rec.firstAt = now;
      rec.lockedUntil = 0;
      return { locked: false, remainingMs: 0 };
    }
    rec.count += 1;
    if (rec.count >= MAX_FAILURES) {
      rec.lockedUntil = now + LOCK_MS;
      this.logger.warn(`login locked · key=${k} · until=${new Date(rec.lockedUntil).toISOString()}`);
      return { locked: true, remainingMs: LOCK_MS };
    }
    return { locked: false, remainingMs: 0 };
  }

  clear(ip: string, email: string): void {
    this.attempts.delete(this.key(ip, email));
  }
}
