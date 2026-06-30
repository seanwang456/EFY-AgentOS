import { mkdir, rename, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

export type TrashKind = 'files' | 'sessions';

/**
 * 把 absPath 原子 rename 到 ${trashRoot}/${kind}/<YYYYMMDD>/<basename>。
 * 目标已存在则追加 `-<unix-ts>` 后缀(简单冲突避免)。
 *
 * 红线 4:对话/文件删除必须是"移到 trash",不是 unlink。
 */
export async function moveToTrash(
  absPath: string,
  trashRoot: string,
  kind: TrashKind,
): Promise<{ trashedTo: string }> {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const targetDir = join(trashRoot, kind, day);
  await mkdir(targetDir, { recursive: true });

  let target = join(targetDir, basename(absPath));
  try {
    await stat(target);
    target = join(targetDir, `${basename(absPath)}-${Date.now()}`);
  } catch {
    /* 不存在,直接用 */
  }
  await rename(absPath, target);
  return { trashedTo: target };
}
