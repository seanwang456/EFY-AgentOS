/**
 * docs/15-scheduler.md · M9 PR4 · 红线 34
 *
 * AES-256-GCM 字段级加密:
 *  - 入参:明文 string
 *  - 出参:`<iv-base64url>.<tag-base64url>.<ct-base64url>`
 *  - key 来源:env.dataEncryptionKey(32 字节 hex)
 *  - 缺失时 prod throw,dev 用 randomBytes(进程内一致,重启后不一致 → 重启后旧密文解不开)
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { env } from '../../config/env';

const KEY_LENGTH = 32; // AES-256
const IV_LENGTH = 12; // GCM standard
const TAG_LENGTH = 16;

const KEY: Buffer = (() => {
  const k = env.dataEncryptionKey;
  if (!k) {
    if (env.nodeEnv === 'production') {
      throw new Error(
        'EFY_DATA_ENCRYPTION_KEY required in production · openssl rand -hex 32',
      );
    }
    Logger.warn(
      '[crypto] EFY_DATA_ENCRYPTION_KEY missing, using random per-process · 进程重启后旧密文解不开',
      'CryptoUtil',
    );
    return randomBytes(KEY_LENGTH);
  }
  const buf = Buffer.from(k, 'hex');
  if (buf.length !== KEY_LENGTH) {
    throw new Error(
      `EFY_DATA_ENCRYPTION_KEY must be ${KEY_LENGTH * 2} hex chars (${KEY_LENGTH} bytes), got ${buf.length}`,
    );
  }
  return buf;
})();

export function encryptToString(plain: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${ct.toString('base64url')}`;
}

export function decryptFromString(stored: string): string {
  const parts = stored.split('.');
  if (parts.length !== 3) {
    throw new Error('ciphertext malformed (expected iv.tag.ct)');
  }
  const iv = Buffer.from(parts[0], 'base64url');
  const tag = Buffer.from(parts[1], 'base64url');
  const ct = Buffer.from(parts[2], 'base64url');
  if (iv.length !== IV_LENGTH || tag.length !== TAG_LENGTH) {
    throw new Error('ciphertext header lengths invalid');
  }
  const decipher = createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/** 把 key 末 4 位作为 mask;ciphertext 无法在不解密的情况下 mask,所以 mask 一定在 service 解密后回写 */
export function maskApiKey(plain: string | null): string | null {
  if (!plain) return null;
  if (plain.length <= 4) return '*'.repeat(plain.length);
  return `...${plain.slice(-4)}`;
}
