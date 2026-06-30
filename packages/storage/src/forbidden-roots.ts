import os from 'node:os';
import path from 'node:path';
import { PathEscapeError } from '@efy/shared';

// docs/06 §2.2 / docs/11 §5 — 禁止作为 cwd 的系统根。
// admin 模式下走 customCwd 时必须避开这些位置。
const COMMON_FORBIDDEN = ['/', '/etc', '/usr', '/bin', '/sbin', '/var', '/boot', '/dev', '/proc', '/sys'];
const DARWIN_FORBIDDEN = ['/System', '/Library/System', '/private/etc', '/private/var', '/Applications'];
const LINUX_FORBIDDEN = ['/lib', '/lib64', '/run'];

function platformForbidden(): string[] {
  const list = [...COMMON_FORBIDDEN];
  if (process.platform === 'darwin') list.push(...DARWIN_FORBIDDEN);
  if (process.platform === 'linux') list.push(...LINUX_FORBIDDEN);
  return list.map((p) => path.resolve(p));
}

/**
 * 校验 target 不在系统禁止根列表内。
 * - target 等于禁止根本身 → 拒
 * - target 是禁止根的子目录 → 拒
 * - homedir 本身 → 拒(避免 admin 把整个 home 当 cwd);子目录允许
 * 返回规范化后的绝对路径。
 */
export function assertNotInForbiddenRoot(target: string): string {
  const abs = path.resolve(target);
  const home = path.resolve(os.homedir());
  if (abs === home) {
    throw new PathEscapeError(`forbidden cwd: home directory itself`);
  }
  for (const forbidden of platformForbidden()) {
    if (abs === forbidden || abs.startsWith(forbidden + path.sep)) {
      throw new PathEscapeError(`forbidden cwd: ${abs} (matched ${forbidden})`);
    }
  }
  return abs;
}
