import path from 'node:path';
import { PathEscapeError } from '@efy/shared';

// docs/06 §2.1 PathGuard。所有写入/读取 workspace 的代码必须经此校验。
export function assertInsideWorkspace(workspaceRoot: string, targetPath: string): string {
  const root = path.resolve(workspaceRoot);
  const target = path.resolve(root, targetPath);

  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new PathEscapeError(`target=${target} root=${root}`);
  }

  return target;
}

/**
 * docs/11 §5.1 多 root 校验。
 * 依次尝试用每个 root 校验 target;有一个命中即放行,全部失败则抛 PathEscapeError。
 * 用于 M4.5+ admin 自定义 cwd 时,Pi 可能跨多个 root(customCwd ∪ user 各 workspace)。
 */
export function assertInsideAnyWorkspace(roots: readonly string[], target: string): string {
  if (roots.length === 0) {
    throw new PathEscapeError(`assertInsideAnyWorkspace: no roots provided`);
  }
  for (const root of roots) {
    try {
      return assertInsideWorkspace(root, target);
    } catch {
      /* try next */
    }
  }
  throw new PathEscapeError(`target=${target} not in any allowed root (${roots.join(', ')})`);
}

export type AccessMode = 'read' | 'write';

/**
 * docs/v0.2/21 §2.3 共享文件夹读写隔离。
 * mode=write:target 必须落在 writeRoots
 * mode=read :target 必须落在 writeRoots ∪ readRoots(可读 = 可读已写 + 可读只读)
 *
 * 用于 FilesController 区分 workspace 自有(可写)/ tenant_collab(可写)/ tenant_readonly(仅 admin 可写,member 只读)。
 * 不动现有 assertInsideWorkspace / assertInsideAnyWorkspace(避免现有 caller 改动)。
 */
export function assertInsideAllowedPaths(
  writeRoots: readonly string[],
  readRoots: readonly string[],
  target: string,
  mode: AccessMode,
): string {
  const roots = mode === 'write' ? writeRoots : [...writeRoots, ...readRoots];
  if (roots.length === 0) {
    throw new PathEscapeError(`assertInsideAllowedPaths: mode=${mode} no roots`);
  }
  for (const root of roots) {
    try {
      return assertInsideWorkspace(root, target);
    } catch {
      /* try next */
    }
  }
  throw new PathEscapeError(
    `mode=${mode} target=${target} not in allowed roots (${roots.join(', ')})`,
  );
}
