import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import chokidar, { type FSWatcher } from 'chokidar';
import path from 'node:path';
import os from 'node:os';
import { UserStreamService } from '../stream/user-stream.service';
import type { FsChangeOp, TenantSharedKind } from '@efy/shared';
import matter from 'gray-matter';
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { EfyResourceService } from './efy-resource/efy-resource.service';
import { EfyResourceTrashService } from './efy-resource/trash.service';
import { isSelfWrite } from './efy-resource/self-write-tracker';
import { PrismaService } from '../db/prisma.service';

interface WatchedWorkspace {
  id: string;
  rootPath: string;
}

interface WatcherEntry {
  watcher: FSWatcher;
  workspaces: WatchedWorkspace[];
  refCount: number;
  closeTimer: ReturnType<typeof setTimeout> | null;
}

/** v0.2 M14 PR-A · tenant-shared 单 tenant 一个 watcher · 跨 user 共享 */
interface TenantWatcherEntry {
  watcher: FSWatcher;
  tenantId: string;
  tenantSlug: string;
  refCount: number;
  closeTimer: ReturnType<typeof setTimeout> | null;
}

interface UploaderHint {
  userId: string;
  name: string | null;
  isAdmin: boolean;
  expiresAt: number;
}

const CLOSE_GRACE_MS = 5 * 60_000;
const IGNORED_GLOBS = ['**/.git/**', '**/node_modules/**', '**/.pi/**', '**/.DS_Store'];

const EVENT_TO_OP: Readonly<Record<string, FsChangeOp | undefined>> = {
  add: 'create',
  addDir: 'create',
  change: 'modify',
  unlink: 'delete',
  unlinkDir: 'delete',
};

const HOME = os.homedir();
const RUNTIME_ROOT = (process.env.EFY_RUNTIME_ROOT ?? path.join(HOME, 'EFY-AgentOS', 'runtime'))
  .replace(/\$\{HOME\}|\$HOME/g, HOME);

/** docs/v0.2/21 §2 · tenant-shared 物理路径 · 与 init-local-user 对齐 */
export function tenantSharedRoot(tenantSlug: string): string {
  return path.join(RUNTIME_ROOT, 'tenant-shared', tenantSlug);
}

export function tenantSharedSubdir(tenantSlug: string, kind: TenantSharedKind): string {
  return path.join(tenantSharedRoot(tenantSlug), kind === 'readonly' ? 'readonly' : 'collab');
}

/** 检测一个绝对路径是否在 tenant-shared 内 · 返回 kind 或 null */
export function detectTenantSharedKindFromAbs(
  absPath: string,
  tenantSlug: string,
): { kind: TenantSharedKind; rel: string } | null {
  const sharedRoot = tenantSharedRoot(tenantSlug);
  if (!absPath.startsWith(sharedRoot + path.sep)) return null;
  const rest = absPath.substring(sharedRoot.length + 1);
  const idx = rest.indexOf(path.sep);
  const first = idx === -1 ? rest : rest.substring(0, idx);
  const tail = idx === -1 ? '' : rest.substring(idx + 1);
  if (first === 'readonly') return { kind: 'readonly', rel: tail };
  if (first === 'collab') return { kind: 'collab', rel: tail };
  return null;
}

/**
 * 用户级 chokidar watcher 池。每个 active user 一个 FSWatcher 实例,监听该用户
 * 所有 workspace.rootPath 多 root。
 *
 * - lazy 起:用户首次连 GET /api/stream/user 时调 ensureWatcher;
 * - refCount 复用:同一 userId 多 tab 共享一个 watcher;
 * - 5 分钟 grace close:用户全部断开后延迟回收,避免短暂刷新反复创建;
 * - OnApplicationShutdown:进程退出时全部 close,避免 inotify 句柄泄漏。
 */
@Injectable()
export class FileWatcherService implements OnApplicationShutdown {
  private readonly logger = new Logger(FileWatcherService.name);
  private readonly entries = new Map<string, WatcherEntry>();

  /** workspace.id → tenantId 缓存 · ensureWatcher 时填(避免 .efy/ 同步每次查 DB) */
  private readonly tenantIdByWorkspace = new Map<string, string>();

  /** v0.2 M14 PR-A · tenant-shared watcher 池 · key = tenantSlug */
  private readonly tenantWatchers = new Map<string, TenantWatcherEntry>();

  /**
   * v0.2 M14 PR-A · 上传方提示 · key = 绝对路径 · TTL 5s。
   * FilesService.upload 写入前 setUploaderHint(absPath, userId, name, isAdmin),
   * tenant watcher 在 add 事件触发时 consume 并附到广播事件。
   * 5s 内未触发即 GC。
   */
  private readonly uploaderHints = new Map<string, UploaderHint>();
  private static readonly UPLOADER_HINT_TTL_MS = 5000;

  /**
   * v0.2.1 M17 PR2 · unlink 配对处理 · 0.5s 内若同 frontmatter.id 的 add 出现 → rename。
   * key = posixRel(file-watcher 推 SSE 用的 workspace 相对 posix 路径)
   */
  private readonly pendingUnlinks = new Map<
    string,
    { ws: WatchedWorkspace; rowId: string | null; timer: ReturnType<typeof setTimeout> }
  >();
  private static readonly UNLINK_PAIR_GRACE_MS = 500;

  constructor(
    private readonly userStream: UserStreamService,
    private readonly efyResource: EfyResourceService,
    private readonly trash: EfyResourceTrashService,
    private readonly prisma: PrismaService,
  ) {}

  ensureWatcher(userId: string, workspaces: WatchedWorkspace[]): void {
    if (workspaces.length === 0) return;

    const existing = this.entries.get(userId);
    if (existing) {
      existing.refCount += 1;
      if (existing.closeTimer) {
        clearTimeout(existing.closeTimer);
        existing.closeTimer = null;
      }
      return;
    }

    const roots = workspaces.map((w) => w.rootPath);
    const watcher = chokidar.watch(roots, {
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
      ignored: IGNORED_GLOBS,
      depth: 5,
      followSymlinks: false,
    });

    const entry: WatcherEntry = {
      watcher,
      workspaces: [...workspaces],
      refCount: 1,
      closeTimer: null,
    };
    watcher.on('all', (event, fullPath) => this.handleEvent(userId, entry, event, fullPath));
    watcher.on('error', (err) => {
      this.logger.warn(`chokidar error for user ${userId}: ${(err as Error).message}`);
    });

    this.entries.set(userId, entry);
    this.logger.log(`watcher started · user=${userId} roots=${roots.length}`);
  }

  releaseWatcher(userId: string): void {
    const e = this.entries.get(userId);
    if (!e) return;
    e.refCount = Math.max(0, e.refCount - 1);
    if (e.refCount > 0 || e.closeTimer) return;

    e.closeTimer = setTimeout(() => {
      e.watcher.close().catch((err) => {
        this.logger.warn(`watcher close failed for ${userId}: ${(err as Error).message}`);
      });
      this.entries.delete(userId);
      this.logger.log(`watcher stopped · user=${userId}`);
    }, CLOSE_GRACE_MS);
  }

  /**
   * v0.2 M14 PR-A · 起 tenant-shared watcher(同 tenant 多 user 共享一个实例)。
   * lazy + refCount + 5min grace close。
   */
  ensureTenantWatcher(tenantSlug: string, tenantId: string): void {
    const existing = this.tenantWatchers.get(tenantSlug);
    if (existing) {
      existing.refCount += 1;
      if (existing.closeTimer) {
        clearTimeout(existing.closeTimer);
        existing.closeTimer = null;
      }
      return;
    }
    const sharedRoot = tenantSharedRoot(tenantSlug);
    const roots = [
      path.join(sharedRoot, 'readonly'),
      path.join(sharedRoot, 'collab'),
    ];
    const watcher = chokidar.watch(roots, {
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
      ignored: ['**/.DS_Store'],
      depth: 5,
      followSymlinks: false,
    });
    const entry: TenantWatcherEntry = {
      watcher,
      tenantId,
      tenantSlug,
      refCount: 1,
      closeTimer: null,
    };
    watcher.on('all', (event, fullPath) =>
      this.handleTenantSharedEvent(entry, event, fullPath),
    );
    watcher.on('error', (err) => {
      this.logger.warn(
        `tenant-shared chokidar error · tenant=${tenantSlug}: ${(err as Error).message}`,
      );
    });
    this.tenantWatchers.set(tenantSlug, entry);
    this.logger.log(
      `tenant-shared watcher started · tenant=${tenantSlug} roots=${roots.length}`,
    );
  }

  releaseTenantWatcher(tenantSlug: string): void {
    const e = this.tenantWatchers.get(tenantSlug);
    if (!e) return;
    e.refCount = Math.max(0, e.refCount - 1);
    if (e.refCount > 0 || e.closeTimer) return;
    e.closeTimer = setTimeout(() => {
      e.watcher.close().catch((err) => {
        this.logger.warn(
          `tenant-shared close failed for ${tenantSlug}: ${(err as Error).message}`,
        );
      });
      this.tenantWatchers.delete(tenantSlug);
      this.logger.log(`tenant-shared watcher stopped · tenant=${tenantSlug}`);
    }, CLOSE_GRACE_MS);
  }

  /**
   * v0.2 M14 PR-A · FilesService.upload 写入前调用 · 让 tenant watcher 知道
   * "这次 add 是 admin/member 通过 API 上传的,带上 uploader 名"。
   * 不在 FilesService.upload 直接广播(避免双发 · 因为 chokidar 也会触发)。
   */
  setUploaderHint(
    absPath: string,
    userId: string,
    name: string | null,
    isAdmin: boolean,
  ): void {
    const hint: UploaderHint = {
      userId,
      name,
      isAdmin,
      expiresAt: Date.now() + FileWatcherService.UPLOADER_HINT_TTL_MS,
    };
    this.uploaderHints.set(absPath, hint);
    // 写入路径可能是 workspace 软链接 _shared/foo · chokidar 看到的是 realpath
    //  (<runtime>/tenant-shared/<slug>/readonly/foo) · 同时按 realpath 索引一次
    try {
      const parent = path.dirname(absPath);
      const real = realpathSync(parent);
      const realFull = path.join(real, path.basename(absPath));
      if (realFull !== absPath) this.uploaderHints.set(realFull, hint);
    } catch {
      /* 父目录不存在 · 跳过 realpath 索引 */
    }
  }

  private consumeUploaderHint(absPath: string): UploaderHint | null {
    const hint = this.uploaderHints.get(absPath);
    if (!hint) return null;
    this.uploaderHints.delete(absPath);
    if (hint.expiresAt < Date.now()) return null;
    return hint;
  }

  /**
   * 手动推送 fs.changed(给 files.service.upload/delete 用,绕过 chokidar 500ms
   * awaitWriteFinish 让前端立即响应)。前端 800ms dedupe 窗口会合并 chokidar 后到的同事件。
   */
  publishManual(userId: string, workspaceId: string, relPath: string, op: FsChangeOp): void {
    this.userStream.publishToUser(userId, {
      type: 'fs.changed',
      workspaceId,
      path: relPath,
      op,
    });
  }

  /* ---------- 内部 ---------- */

  private handleEvent(
    userId: string,
    entry: WatcherEntry,
    event: string,
    fullPath: string,
  ): void {
    const op = EVENT_TO_OP[event];
    if (!op) return;

    const ws = entry.workspaces.find(
      (w) => fullPath === w.rootPath || fullPath.startsWith(w.rootPath + path.sep),
    );
    if (!ws) return;

    const rel = fullPath === ws.rootPath ? '' : path.relative(ws.rootPath, fullPath);
    const posixRel = rel.split(path.sep).join('/');
    this.userStream.publishToUser(userId, {
      type: 'fs.changed',
      workspaceId: ws.id,
      path: posixRel,
      op,
    });

    // v0.2.1 M17 PR1+2 · .efy/ 资源文件 → DB 同步 + unlink → trash / rename
    if (
      posixRel.startsWith('.efy/') &&
      posixRel.endsWith('.md') &&
      !posixRel.startsWith('.efy/.trash/')   // 不处理 trash 内文件
    ) {
      if (event === 'add' || event === 'change') {
        void this.handleEfyAddOrChange(userId, ws, fullPath, posixRel);
      } else if (event === 'unlink') {
        void this.handleEfyUnlink(ws, posixRel);
      }
    }
  }

  /**
   * v0.2.1 M17 PR2 · add 事件 · 优先检查是否是 rename 的另一半(同 id pendingUnlink)。
   * - 匹配到 → cancel pending unlink + update DB.filePath(透明 rename · BullMQ 不重建)
   * - 否则走 syncEfyResource(普通 add / change)
   */
  private async handleEfyAddOrChange(
    userId: string,
    ws: WatchedWorkspace,
    fullPath: string,
    posixRel: string,
  ): Promise<void> {
    // 尝试匹配 rename
    let fmId: string | undefined;
    try {
      const raw = await readFile(fullPath, 'utf8');
      const { data } = matter(raw);
      fmId = (data as { id?: string }).id;
    } catch {
      // 文件被立即覆盖 / 删除 · skip
    }

    if (fmId) {
      for (const [oldRel, pending] of this.pendingUnlinks) {
        if (pending.rowId === fmId && pending.ws.id === ws.id) {
          clearTimeout(pending.timer);
          this.pendingUnlinks.delete(oldRel);
          await this.applyRename(ws, oldRel, posixRel, fmId);
          return;
        }
      }
    }
    await this.syncEfyResource(userId, ws, fullPath, posixRel);
  }

  /**
   * v0.2.1 M17 PR2 · unlink 事件 · 500ms 等 add 配对(rename)· 超时则真删 → trash + softDelete。
   */
  private async handleEfyUnlink(ws: WatchedWorkspace, posixRel: string): Promise<void> {
    // 查 row.id 供 rename 配对用
    const row = await this.findRowByFilePath(posixRel);
    const timer = setTimeout(() => {
      this.pendingUnlinks.delete(posixRel);
      void this.trash
        .handleUnlink(ws.rootPath, posixRel)
        .catch((err) => this.logger.warn(`trash.handleUnlink: ${(err as Error).message}`));
    }, FileWatcherService.UNLINK_PAIR_GRACE_MS);
    this.pendingUnlinks.set(posixRel, { ws, rowId: row?.id ?? null, timer });
  }

  private async findRowByFilePath(posixRel: string): Promise<{ id: string } | null> {
    const t = await this.prisma.scheduledTask.findFirst({
      where: { filePath: posixRel, deletedAt: null },
      select: { id: true },
    });
    if (t) return t;
    const m = await this.prisma.memory.findFirst({
      where: { filePath: posixRel, archivedAt: null },
      select: { id: true },
    });
    return m;
  }

  private async applyRename(
    ws: WatchedWorkspace,
    oldRel: string,
    newRel: string,
    rowId: string,
  ): Promise<void> {
    // task 优先 · 否则 memory
    try {
      const t = await this.prisma.scheduledTask.findUnique({ where: { id: rowId } });
      if (t) {
        await this.prisma.scheduledTask.update({
          where: { id: rowId },
          data: { filePath: newRel },
        });
        this.logger.log(`rename task ${rowId}: ${oldRel} → ${newRel}`);
        return;
      }
      const m = await this.prisma.memory.findUnique({ where: { id: rowId } });
      if (m) {
        await this.prisma.memory.update({
          where: { id: rowId },
          data: { filePath: newRel },
        });
        this.logger.log(`rename memory ${rowId}: ${oldRel} → ${newRel}`);
        return;
      }
    } catch (err) {
      this.logger.warn(`applyRename failed (${rowId}): ${(err as Error).message}`);
    }
  }

  /**
   * v0.2.1 M17 PR1+2 · 触发 EfyResourceService.syncFile。
   * - PR2 加 self-write check:若是 EFY 自己刚写的(签名命中)→ skip
   * - syncFile 内部已 try/catch + 写 .errors.md · 错误不阻塞 watcher
   */
  private async syncEfyResource(
    userId: string,
    ws: WatchedWorkspace,
    fullPath: string,
    posixRel: string,
  ): Promise<void> {
    // PR-M17.2 防循环 · 读文件内容计算 sig · 命中 self-write 则跳过
    try {
      const content = await readFile(fullPath, 'utf8');
      if (isSelfWrite(fullPath, content)) {
        this.logger.debug?.(`skip self-write ${posixRel}`);
        return;
      }
    } catch {
      // 文件刚被删 / 读不到 · 让 syncFile 自己 try/catch
    }

    let tenantId = this.tenantIdByWorkspace.get(ws.id);
    if (!tenantId) {
      try {
        const row = await this.prisma.workspace.findUnique({
          where: { id: ws.id },
          select: { tenantId: true },
        });
        if (!row) return;
        tenantId = row.tenantId;
        this.tenantIdByWorkspace.set(ws.id, tenantId);
      } catch (err) {
        this.logger.warn(`workspace lookup failed for sync: ${(err as Error).message}`);
        return;
      }
    }

    try {
      await this.efyResource.syncFile(fullPath, {
        id: ws.id,
        tenantId,
        rootPath: ws.rootPath,
        defaultUserId: userId,
      });
    } catch (err) {
      this.logger.warn(`syncFile failed (${posixRel}): ${(err as Error).message}`);
    }
  }

  /**
   * v0.2 M14 PR-A · tenant-shared 文件事件分发:
   *  - add/addDir/unlink/unlinkDir → 广播给同 tenant 所有在线 user
   *  - readonly 路径下检测到无 uploader hint 或 hint.isAdmin=false → 广播 unauthorized_write 给 admin
   */
  private handleTenantSharedEvent(
    entry: TenantWatcherEntry,
    event: string,
    fullPath: string,
  ): void {
    const op = EVENT_TO_OP[event];
    if (!op) return;
    const detected = detectTenantSharedKindFromAbs(fullPath, entry.tenantSlug);
    if (!detected) return;

    // workspace 视角的 posix 路径(_shared/<rel> 或 _collab/<rel>)
    const aliasPrefix = detected.kind === 'readonly' ? '_shared' : '_collab';
    const tail = detected.rel.split(path.sep).join('/');
    const sharedPosix = tail ? `${aliasPrefix}/${tail}` : aliasPrefix;

    if (op === 'create') {
      const hint = this.consumeUploaderHint(fullPath);
      void this.userStream.broadcastToTenant(entry.tenantId, {
        type: 'tenant.shared_file.added',
        path: sharedPosix,
        kind: detected.kind,
        uploaderUserId: hint?.userId ?? null,
        uploaderName: hint?.name ?? null,
        uploadedAt: new Date().toISOString(),
      });
      // 越权检测:readonly 写入但无 hint(=Pi bash 旁路)或 hint 非 admin → 警告 admin
      if (detected.kind === 'readonly' && (!hint || !hint.isAdmin)) {
        void this.userStream.broadcastToTenantAdmins(entry.tenantId, {
          type: 'tenant.unauthorized_write',
          path: sharedPosix,
          attemptedAt: new Date().toISOString(),
        });
        // 落 AuditLog(异步 · 不阻塞)
        void this.prisma.auditLog
          .create({
            data: {
              tenantId: entry.tenantId,
              userId: hint?.userId ?? null,
              action: 'tenant_shared.unauthorized_write',
              targetType: 'tenant_shared',
              targetId: null,
              metadata: { path: sharedPosix, hadHint: !!hint, hintAdmin: hint?.isAdmin ?? null },
            },
          })
          .catch((err) =>
            this.logger.warn(`audit unauthorized_write: ${(err as Error).message}`),
          );
      }
    } else if (op === 'delete') {
      void this.userStream.broadcastToTenant(entry.tenantId, {
        type: 'tenant.shared_file.removed',
        path: sharedPosix,
        kind: detected.kind,
      });
    }
    // modify 不广播 · 避免噪音(文件内容变化前端没即时刷新需求)
  }

  async onApplicationShutdown(): Promise<void> {
    const closers = [...this.entries.values()].map((e) => {
      if (e.closeTimer) clearTimeout(e.closeTimer);
      return e.watcher.close().catch(() => undefined);
    });
    const tenantClosers = [...this.tenantWatchers.values()].map((e) => {
      if (e.closeTimer) clearTimeout(e.closeTimer);
      return e.watcher.close().catch(() => undefined);
    });
    await Promise.allSettled([...closers, ...tenantClosers]);
    this.entries.clear();
    this.tenantWatchers.clear();
  }
}
