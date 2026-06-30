import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { assertInsideWorkspace } from './path-guard';

export type DirectoryEntryKind = 'file' | 'directory';

export interface DirectoryEntry {
  name: string;
  /** 相对 workspaceRoot 的 POSIX 路径 */
  relativePath: string;
  kind: DirectoryEntryKind;
  size: number;
  modifiedAt: string;
}

const IGNORED_BASENAMES = new Set(['.git', '.pi', 'node_modules', '.DS_Store']);

/**
 * 扫描 workspaceRoot 下指定相对路径的一层目录(不递归)。
 * 跳过 .git / .pi / node_modules / .DS_Store。
 * 返回顺序:目录优先 + 名字升序。
 *
 * 路径经 PathGuard 校验,relPath 越界抛 PathEscapeError。
 */
export async function scanOneLevel(
  workspaceRoot: string,
  relPath: string,
): Promise<DirectoryEntry[]> {
  const safeRel = relPath.replace(/^\/+/, '');
  const absDir = safeRel
    ? assertInsideWorkspace(workspaceRoot, path.join(workspaceRoot, safeRel))
    : workspaceRoot;

  let names: string[] = [];
  try {
    names = await readdir(absDir);
  } catch {
    return [];
  }

  const entries: DirectoryEntry[] = [];
  for (const name of names) {
    if (IGNORED_BASENAMES.has(name)) continue;
    const abs = path.join(absDir, name);
    let st;
    try {
      st = await lstat(abs);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    const kind: DirectoryEntryKind = st.isDirectory() ? 'directory' : 'file';
    entries.push({
      name,
      relativePath: safeRel ? path.posix.join(safeRel, name) : name,
      kind,
      size: st.isFile() ? st.size : 0,
      modifiedAt: st.mtime.toISOString(),
    });
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return entries;
}
