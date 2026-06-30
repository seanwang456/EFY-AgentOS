import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { readdir, lstat, stat as fsStat } from 'node:fs/promises';
import path from 'node:path';
import { PrismaService } from '../db/prisma.service';
import { assertInsideWorkspace } from '@efy/storage';
import { env } from '../../config/env';
import type { CurrentUser, WorkspaceRole } from '../auth/types';
import type { WorkspaceListItemDto } from './dto';

const STORAGE_QUOTA_BYTES = Number(process.env.EFY_STORAGE_QUOTA_BYTES ?? 10_737_418_240); // 10 GB

interface TreeNode {
  name: string;
  /** workspace 内的相对路径,根为空字符串 */
  relativePath: string;
  kind: 'file' | 'directory';
  size?: number;
  children?: TreeNode[];
}

interface CachedTree {
  data: TreeNode;
  expiresAt: number;
}
interface CachedUsage {
  usedBytes: number;
  expiresAt: number;
}

@Injectable()
export class WorkspacesService {
  private readonly logger = new Logger(WorkspacesService.name);
  private readonly treeCache = new Map<string, CachedTree>();
  private readonly usageCache = new Map<string, CachedUsage>();

  constructor(private readonly prisma: PrismaService) {}

  async getCurrent(user: CurrentUser) {
    // M6 准备 §1
    const ws = await this.prisma.workspace.findFirst({
      where: { tenantId: user.tenantId, userId: user.id, type: 'private' },
    });
    if (!ws) throw new NotFoundException('current user has no private workspace');
    return {
      id: ws.id,
      name: ws.name,
      type: ws.type,
      rootPath: ws.rootPath,
    };
  }

  async listForUser(user: CurrentUser): Promise<WorkspaceListItemDto[]> {
    const items: WorkspaceListItemDto[] = user.workspaces.map((w) => ({
      id: w.id,
      name: w.name,
      type: 'private',
      scope: w.scope,
      rootPath: w.rootPath,
      role: w.role,
    }));

    if (user.systemRole === 'admin') {
      const memberIds = new Set(items.map((w) => w.id));
      const globals = await this.prisma.workspace.findMany({
        where: { scope: 'global', tenantId: user.tenantId },
        select: { id: true, name: true, type: true, scope: true, rootPath: true },
      });
      for (const g of globals) {
        if (memberIds.has(g.id)) continue;
        items.push({ ...g, role: 'admin' });
      }
    }
    return items;
  }

  async getTree(user: CurrentUser, workspaceId: string, depth: number) {
    const ws = await this.assertOwn(user, workspaceId);
    const key = `${ws.id}:${depth}`;
    const cached = this.treeCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.data;

    // PathGuard:根目录本身必须合法
    assertInsideWorkspace(ws.rootPath, '.');
    const root = await this.readDir(ws.rootPath, '', Math.max(1, Math.min(depth, 20)));
    this.treeCache.set(key, { data: root, expiresAt: Date.now() + 5_000 });
    return root;
  }

  async getStorageUsage(user: CurrentUser, workspaceId: string) {
    const ws = await this.assertOwn(user, workspaceId);
    const cached = this.usageCache.get(ws.id);
    if (cached && cached.expiresAt > Date.now()) {
      return this.formatUsage(cached.usedBytes);
    }
    const usedBytes = await this.recursiveSize(ws.rootPath);
    this.usageCache.set(ws.id, { usedBytes, expiresAt: Date.now() + 30_000 });
    return this.formatUsage(usedBytes);
  }

  /**
   * 写操作后调用 · 清掉指定 workspace 的 tree 缓存。
   * 不带 depth → 清全部 depth(treeCache key = `${wsId}:${depth}`)。
   */
  invalidateTreeCache(workspaceId: string): void {
    for (const key of this.treeCache.keys()) {
      if (key.startsWith(`${workspaceId}:`)) this.treeCache.delete(key);
    }
  }

  /** 写操作后调用 · 清掉指定 workspace 的存储用量缓存 */
  invalidateStorageUsageCache(workspaceId: string): void {
    this.usageCache.delete(workspaceId);
  }

  /* ---------- 内部 ---------- */

  private async assertOwn(user: CurrentUser, workspaceId: string) {
    // M6 准备 §1:admin / member 两条路径都加 tenantId(防 admin 跨租户)
    if (user.systemRole === 'admin') {
      const adminWs = await this.prisma.workspace.findFirst({
        where: { id: workspaceId, tenantId: user.tenantId },
      });
      if (!adminWs) throw new NotFoundException(`workspace ${workspaceId} not found`);
      return adminWs;
    }
    const membership = user.workspaces.find((w) => w.id === workspaceId);
    if (!membership) throw new ForbiddenException(`no access to workspace ${workspaceId}`);
    const ws = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, tenantId: user.tenantId },
    });
    if (!ws) throw new NotFoundException(`workspace ${workspaceId} not found`);
    return ws;
  }

  resolveRole(user: CurrentUser, workspaceId: string): WorkspaceRole | 'admin' | null {
    if (user.systemRole === 'admin') return 'admin';
    const m = user.workspaces.find((w) => w.id === workspaceId);
    return m ? m.role : null;
  }

  private async readDir(rootPath: string, relativePath: string, remaining: number): Promise<TreeNode> {
    const abs = relativePath ? assertInsideWorkspace(rootPath, relativePath) : rootPath;
    const lstatResult = await lstat(abs);

    // v0.2 M14 PR-A · 允许遍历 _shared / _collab 软链接(指向 tenant-shared)
    //  · 其他符号链接(用户自建)仍拒绝
    const isAllowedSharedSymlink =
      lstatResult.isSymbolicLink() &&
      (relativePath === '_shared' || relativePath === '_collab');

    if (lstatResult.isSymbolicLink() && !isAllowedSharedSymlink) {
      throw new BadRequestException(`refuse to traverse symlink: ${relativePath || '/'}`);
    }

    const stat = isAllowedSharedSymlink ? await fsStat(abs) : lstatResult;

    const baseName = relativePath ? path.basename(relativePath) : 'private';

    if (!stat.isDirectory()) {
      return {
        name: baseName,
        relativePath,
        kind: 'file',
        size: stat.size,
      };
    }

    if (remaining <= 0) {
      return { name: baseName, relativePath, kind: 'directory' };
    }

    let entries: string[] = [];
    try {
      entries = await readdir(abs);
    } catch (e) {
      this.logger.warn(`readdir failed ${abs}: ${(e as Error).message}`);
      return { name: baseName, relativePath, kind: 'directory' };
    }

    const children: TreeNode[] = [];
    for (const entry of entries.sort()) {
      const childRel = relativePath ? path.posix.join(relativePath, entry) : entry;
      try {
        const node = await this.readDir(rootPath, childRel, remaining - 1);
        children.push(node);
      } catch (e) {
        this.logger.warn(`skip ${childRel}: ${(e as Error).message}`);
      }
    }

    // 目录优先,按字母排
    children.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return { name: baseName, relativePath, kind: 'directory', children };
  }

  private async recursiveSize(absPath: string): Promise<number> {
    let total = 0;
    let stat;
    try {
      stat = await lstat(absPath);
    } catch {
      return 0;
    }
    if (stat.isSymbolicLink()) return 0;
    if (stat.isFile()) return stat.size;
    if (!stat.isDirectory()) return 0;
    let entries: string[] = [];
    try {
      entries = await readdir(absPath);
    } catch {
      return 0;
    }
    for (const entry of entries) {
      total += await this.recursiveSize(path.join(absPath, entry));
    }
    return total;
  }

  private formatUsage(usedBytes: number) {
    return {
      usedBytes,
      quotaBytes: STORAGE_QUOTA_BYTES,
      usedRatio: STORAGE_QUOTA_BYTES > 0 ? usedBytes / STORAGE_QUOTA_BYTES : 0,
      checkedAt: new Date().toISOString(),
    };
  }
}

void env; // 占位,后续可能用 env.workspaceRoot 做兜底
