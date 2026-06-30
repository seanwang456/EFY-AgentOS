/**
 * docs/14-memory.md §4.1 · HMAC extension token
 *
 * 红线 25:HMAC-SHA256(`<convId>:<expiresAtMs>`, secret) · 30 min · 仅 3 端点
 *
 * Token 格式:`<convId>.<expiresAtMs>.<base64url-mac>`
 *  - 解析无需后端拿额外信息(convId 嵌在 token,直接反查 conversation 拿 user/ws/tenant)
 *  - timingSafeEqual 防 timing attack
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { env } from '../../config/env';

const TTL_MS = 30 * 60 * 1000;
/** 续期窗口:token 过期后多少毫秒内仍允许换新 token(覆盖网络抖动 / 时钟漂移) */
const REFRESH_GRACE_MS = 60 * 1000;

const logger = new Logger('extension-token');

let resolvedSecret: string;
if (env.extensionSecret) {
  resolvedSecret = env.extensionSecret;
} else if (env.nodeEnv === 'production') {
  // 生产环境必须显式配
  throw new Error('EFY_EXTENSION_SECRET is required in production');
} else {
  resolvedSecret = randomBytes(32).toString('hex');
  logger.warn(
    'EFY_EXTENSION_SECRET not set; using a random per-process secret (dev only). Pi extension tokens reset on each api restart.',
  );
}

export interface ExtensionTokenPayload {
  conversationId: string;
  expiresAt: number;
}

export interface VerifyResult {
  valid: boolean;
  expired: boolean;
  payload?: ExtensionTokenPayload;
}

export function generateExtensionToken(conversationId: string, ttlMs = TTL_MS): {
  token: string;
  expiresAt: number;
} {
  const expiresAt = Date.now() + ttlMs;
  const inner = `${conversationId}:${expiresAt}`;
  const mac = createHmac('sha256', resolvedSecret).update(inner).digest('base64url');
  return { token: `${conversationId}.${expiresAt}.${mac}`, expiresAt };
}

/**
 * 校验 token 完整性 + 过期。expired=true 时仍返回 payload,
 * 但仅 refresh-token 端点接受 expired=true(在 grace 窗口内)。
 */
export function verifyExtensionToken(token: string): VerifyResult {
  if (typeof token !== 'string' || token.length === 0) return { valid: false, expired: false };
  const parts = token.split('.');
  if (parts.length !== 3) return { valid: false, expired: false };
  const [convId, expiresAtStr, providedMac] = parts;
  if (!convId || !expiresAtStr || !providedMac) return { valid: false, expired: false };
  const expiresAt = Number(expiresAtStr);
  if (!Number.isFinite(expiresAt)) return { valid: false, expired: false };

  const expectedMac = createHmac('sha256', resolvedSecret)
    .update(`${convId}:${expiresAt}`)
    .digest('base64url');
  const a = Buffer.from(providedMac);
  const b = Buffer.from(expectedMac);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { valid: false, expired: false };
  }
  const expired = Date.now() > expiresAt;
  return { valid: true, expired, payload: { conversationId: convId, expiresAt } };
}

/** 续期 grace 窗口内仍允许换新 token */
export function isWithinRefreshGrace(payload: ExtensionTokenPayload): boolean {
  const overdue = Date.now() - payload.expiresAt;
  return overdue <= REFRESH_GRACE_MS;
}

export const EXTENSION_TOKEN_TTL_MS = TTL_MS;
