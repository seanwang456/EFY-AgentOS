import { Injectable, BadRequestException, ForbiddenException } from '@nestjs/common';
import { readdir, lstat } from 'node:fs/promises';
import nodePath from 'node:path';
import os from 'node:os';
import type { CurrentUser } from '../auth/types';

export interface FsEntry {
  name: string;
  kind: 'directory' | 'file' | 'symlink' | 'other';
  size?: number;
}

export interface BrowseResult {
  path: string;
  parent: string | null;
  homedir: string;
  entries: FsEntry[];
}

@Injectable()
export class AdminFsService {
  /**
   * 任意路径浏览,仅 admin 可调。
   * 不调 assertNotInForbiddenRoot(让 admin 自由浏览看目录结构);
   * conversations.create() 用 customCwd 时仍会兜底校验 forbidden roots,
   * 所以列目录信息泄漏边界与 cwd 边界解耦。
   */
  async browse(user: CurrentUser, requestedPath: string, showHidden = false): Promise<BrowseResult> {
    if (user.systemRole !== 'admin') {
      throw new ForbiddenException('admin only');
    }
    const homedir = os.homedir();
    let abs: string;
    const input = requestedPath?.trim() || '~';
    if (input === '~' || input.startsWith('~/')) {
      abs = nodePath.resolve(input.replace(/^~/, homedir));
    } else {
      abs = nodePath.resolve(input);
    }
    if (!abs.startsWith('/')) {
      throw new BadRequestException('path must be absolute');
    }

    let entries: FsEntry[];
    try {
      const items = await readdir(abs, { withFileTypes: true });
      const out: FsEntry[] = [];
      for (const it of items) {
        if (!showHidden && it.name.startsWith('.')) continue;
        let kind: FsEntry['kind'];
        if (it.isDirectory()) kind = 'directory';
        else if (it.isFile()) kind = 'file';
        else if (it.isSymbolicLink()) kind = 'symlink';
        else kind = 'other';
        const e: FsEntry = { name: it.name, kind };
        if (kind === 'file') {
          try {
            const s = await lstat(nodePath.join(abs, it.name));
            e.size = s.size;
          } catch {
            /* ignore stat error */
          }
        }
        out.push(e);
      }
      // 目录在前,同类型按名字升序
      out.sort((a, b) => {
        if (a.kind === 'directory' && b.kind !== 'directory') return -1;
        if (a.kind !== 'directory' && b.kind === 'directory') return 1;
        return a.name.localeCompare(b.name);
      });
      entries = out;
    } catch (err) {
      throw new BadRequestException(`failed to read ${abs}: ${(err as Error).message}`);
    }

    const parent = abs === '/' ? null : nodePath.dirname(abs);
    return { path: abs, parent, homedir, entries };
  }
}
