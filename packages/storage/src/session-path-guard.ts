import path from 'node:path';
import { lstatSync, existsSync, realpathSync } from 'node:fs';
import { SessionFileInvalidError } from '@efy/shared';
import { SESSION_FILE_SUFFIX } from '@efy/shared';

/**
 * 校验 Pi 报告的 sessionFile(docs/04 §8 / docs/06 §6.1)。
 *
 * 实测发现 Pi 0.73 在 get_state 时返回的 sessionFile 是一个 declared path:
 * Pi 只在真正写入第一条消息时才落盘 jsonl,所以校验时**不能要求文件已存在**。
 *
 * 必须满足:
 *   1. 在 sessionDir 下(不允许 ../ 逃逸)
 *   2. 后缀 .jsonl
 *   3. 父目录(即 sessionDir)真实存在
 *   4. 若文件已经存在,必须是普通文件而不是 symlink
 *
 * 返回规范化后的绝对路径(用 sessionDir realpath 作为前缀)。
 */
export function assertSessionFileInsideSessionDir(
  sessionDir: string,
  candidate: string,
): string {
  if (!candidate.endsWith(SESSION_FILE_SUFFIX)) {
    throw new SessionFileInvalidError(`sessionFile must end with ${SESSION_FILE_SUFFIX}: ${candidate}`);
  }

  const root = path.resolve(sessionDir);
  const target = path.resolve(candidate);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new SessionFileInvalidError(
      `sessionFile escapes sessionDir: file=${target} dir=${root}`,
    );
  }

  // sessionDir 本身必须真实存在(防止误传一个不存在的目录)
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch (err) {
    throw new SessionFileInvalidError(
      `sessionDir does not exist: ${root} (${(err as Error).message})`,
    );
  }

  // 如果 sessionDir 是 symlink,realpath 应仍属合法 — 但目标必须 stem 于 realRoot
  if (existsSync(target)) {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) {
      throw new SessionFileInvalidError(`sessionFile is a symlink, refusing: ${target}`);
    }
    if (!stat.isFile()) {
      throw new SessionFileInvalidError(`sessionFile exists but is not a regular file: ${target}`);
    }
    const real = realpathSync(target);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
      throw new SessionFileInvalidError(
        `sessionFile realpath escapes sessionDir realpath: ${real} not under ${realRoot}`,
      );
    }
    return real;
  }

  // 文件尚未落盘:返回基于 sessionDir realpath 重组后的路径
  return path.join(realRoot, path.relative(root, target));
}
