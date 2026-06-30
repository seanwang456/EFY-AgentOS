import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import JSZip from 'jszip';
import {
  assertInsideAnyWorkspace,
  hashFile,
  moveToTrash,
  scanOneLevel,
} from '@efy/storage';
import {
  PathEscapeError,
  type FileEntryDto,
  type FileKind,
  type FileObjectDto,
  type FileStatus,
} from '@efy/shared';
import type { FileObject, Prisma } from '@efy/db';
import { PrismaService } from '../db/prisma.service';
import { env } from '../../config/env';
import { FileWatcherService } from './file-watcher.service';
import type { TenantSharedKind } from '@efy/shared';
import { WorkspacesService } from '../workspaces/workspaces.service';
import type { CurrentUser } from '../auth/types';

/** Fastify multipart file 子集(避免直接依赖 @fastify/multipart 类型,简化跨包) */
export interface MultipartFile {
  file: Readable;
  filename: string;
  mimetype: string;
  /** 上传超过 limits.fileSize 时,fastify 把 file.truncated 设 true */
  readonly truncated?: boolean;
}

const PREVIEW_TYPE_PREFIXES: ReadonlyArray<string> = ['image/', 'text/'];
const PREVIEW_EXACT_TYPES: ReadonlySet<string> = new Set(['application/pdf', 'application/json']);

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.xml': 'text/xml',
  '.yaml': 'text/plain',
  '.yml': 'text/plain',
  '.toml': 'text/plain',
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.js': 'text/plain',
  '.jsx': 'text/plain',
  '.mjs': 'text/plain',
  '.cjs': 'text/plain',
  '.py': 'text/plain',
  '.rb': 'text/plain',
  '.go': 'text/plain',
  '.rs': 'text/plain',
  '.java': 'text/plain',
  '.c': 'text/plain',
  '.h': 'text/plain',
  '.cpp': 'text/plain',
  '.css': 'text/css',
  '.sh': 'text/plain',
  '.log': 'text/plain',
};

function detectMime(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fileWatcher: FileWatcherService,
    private readonly workspaces: WorkspacesService,
  ) {}

  /** 写操作后统一调用 · 失效 tree 与 storage usage 的后端 cache */
  private invalidateWorkspaceCaches(workspaceId: string): void {
    this.workspaces.invalidateTreeCache(workspaceId);
    this.workspaces.invalidateStorageUsageCache(workspaceId);
  }

  /* ---------- public API ---------- */

  async upload(
    user: CurrentUser,
    q: { workspaceId: string; relativePath: string },
    multipart: MultipartFile,
  ): Promise<FileObjectDto> {
    if (!multipart.filename || multipart.filename.includes('/') || multipart.filename.includes('\\')) {
      throw new BadRequestException('invalid filename');
    }

    const ws = await this.assertWorkspaceWriteAccess(user, q.workspaceId);

    const targetRel = q.relativePath.replace(/^\/+/, '');
    // v0.2 M14 PR-A · 共享文件夹写入鉴权(_shared/ 仅 admin · _collab/ viewer 已被上面 viewer 阻断)
    const sharedKind = this.detectSharedKindFromRel(
      [targetRel, multipart.filename].filter(Boolean).join('/'),
    );
    this.assertCanWriteSharedKind(user, sharedKind);

    const targetAbs = this.safeJoin(ws.rootPath, targetRel, multipart.filename);

    await mkdir(path.dirname(targetAbs), { recursive: true });

    // v0.2 M14 PR-A · 共享路径 · 告知 tenant watcher 这是授权写入(避免误报 unauthorized_write)
    if (sharedKind) {
      this.fileWatcher.setUploaderHint(
        targetAbs,
        user.id,
        user.name,
        user.systemRole === 'admin',
      );
    }

    try {
      await pipeline(multipart.file, createWriteStream(targetAbs));
    } catch (err) {
      // 失败时清理半写入文件
      await unlink(targetAbs).catch(() => {});
      throw new BadRequestException(`upload failed: ${(err as Error).message}`);
    }

    if (multipart.truncated || multipart.file.destroyed === false && (multipart as { file: { truncated?: boolean } }).file.truncated) {
      await unlink(targetAbs).catch(() => {});
      throw new PayloadTooLargeException('file exceeds the upload size limit');
    }

    const [sha, md5, st] = await Promise.all([
      hashFile(targetAbs, 'sha256'),
      hashFile(targetAbs, 'md5'),
      stat(targetAbs),
    ]);

    const relativePath = path.posix.normalize(
      [targetRel, multipart.filename].filter(Boolean).join('/'),
    );
    const ext = path.extname(multipart.filename);
    const mimeType = multipart.mimetype && multipart.mimetype !== 'application/octet-stream'
      ? multipart.mimetype
      : detectMime(multipart.filename);

    // upsert 覆盖同 relativePath(@@unique([workspaceId, relativePath]))
    const row = await this.prisma.fileObject.upsert({
      where: { workspaceId_relativePath: { workspaceId: ws.id, relativePath } },
      update: {
        userId: user.id,
        name: multipart.filename,
        absolutePath: targetAbs,
        kind: 'file',
        mimeType,
        extension: ext || null,
        size: BigInt(st.size),
        checksumSha256: sha,
        checksumMd5: md5,
        status: 'active',
        deletedAt: null,
        tenantSharedKind: sharedKind,
      },
      create: {
        tenantId: user.tenantId, // M6 准备 §1
        userId: user.id,
        workspaceId: ws.id,
        name: multipart.filename,
        relativePath,
        absolutePath: targetAbs,
        kind: 'file',
        mimeType,
        extension: ext || null,
        size: BigInt(st.size),
        checksumSha256: sha,
        checksumMd5: md5,
        status: 'active',
        tenantSharedKind: sharedKind,
      },
    });

    await this.audit(user, 'file.upload', null, {
      id: row.id,
      workspaceId: ws.id,
      relativePath: row.relativePath,
      size: st.size,
    });

    // 立即推 fs.changed,绕过 chokidar awaitWriteFinish 500ms 延迟
    this.fileWatcher.publishManual(user.id, ws.id, row.relativePath, 'create');
    this.invalidateWorkspaceCaches(ws.id);

    return this.toFileObjectDto(row);
  }

  async list(
    user: CurrentUser,
    q: { workspaceId: string; path: string },
  ): Promise<FileEntryDto[]> {
    const ws = await this.assertWorkspaceReadAccess(user, q.workspaceId);
    const safeRel = q.path.replace(/^\/+/, '');

    // 1. 磁盘扫一层(优先,红线 1)
    let diskEntries;
    try {
      diskEntries = await scanOneLevel(ws.rootPath, safeRel);
    } catch (err) {
      if (err instanceof PathEscapeError) throw new BadRequestException(err.message);
      throw err;
    }

    // 2. DB 行(M6 准备 §1:tenantId 必带)
    const dbRows = await this.prisma.fileObject.findMany({
      where: {
        tenantId: user.tenantId,
        workspaceId: ws.id,
        status: 'active',
        // 同一层下的(相对路径形如 "<safeRel>/<basename>",或根下直接 "<basename>")
        relativePath: {
          startsWith: safeRel ? `${safeRel}/` : '',
        },
      },
    });
    const dbBySlash = new Map<string, FileObject>();
    for (const r of dbRows) dbBySlash.set(r.relativePath, r);

    return diskEntries.map((d) => {
      const db = dbBySlash.get(d.relativePath);
      const status: FileStatus = (db?.status as FileStatus | undefined) ?? 'active';
      const entry: FileEntryDto = {
        id: db?.id,
        name: d.name,
        relativePath: d.relativePath,
        kind: d.kind as FileKind,
        size: db?.size != null ? Number(db.size) : d.size,
        mimeType: db?.mimeType ?? (d.kind === 'file' ? detectMime(d.name) : undefined),
        extension: db?.extension ?? (d.kind === 'file' ? path.extname(d.name) || undefined : undefined),
        checksumSha256: db?.checksumSha256 ?? undefined,
        checksumMd5: db?.checksumMd5 ?? undefined,
        modifiedAt: d.modifiedAt,
        status,
      };
      return entry;
    });
  }

  async getForDownload(
    user: CurrentUser,
    id: string,
  ): Promise<{ row: FileObject; absolutePath: string; mimeType: string; name: string }> {
    const row = await this.fetchActiveById(user, id);
    await this.assertWorkspaceReadAccess(user, row.workspaceId);
    return {
      row,
      absolutePath: row.absolutePath,
      mimeType: row.mimeType || detectMime(row.name),
      name: row.name,
    };
  }

  /**
   * 单文件按相对路径下载 · 不依赖 FileObject 行(适合 Pi/终端创建的没行的文件)
   * 与 getForPreviewByPath 对应,只是 Content-Disposition: attachment
   */
  async getForDownloadByPath(
    user: CurrentUser,
    workspaceId: string,
    relativePath: string,
  ): Promise<{ absolutePath: string; name: string; size: number }> {
    const ws = await this.assertWorkspaceReadAccess(user, workspaceId);
    const safeRel = relativePath.replace(/^\/+/, '');
    if (!safeRel) throw new BadRequestException('path 不能为空');
    const absPath = this.safeJoinPath(ws.rootPath, safeRel);
    const st = await stat(absPath).catch(() => null);
    if (!st || !st.isFile()) throw new NotFoundException(`文件不存在: ${safeRel}`);
    return { absolutePath: absPath, name: path.basename(safeRel), size: st.size };
  }

  /**
   * 打包目录为 ZIP 流式下载 · path 空 = workspace 根
   * - 跳隐藏文件 / 目录(以 . 开头,如 .pi · 避免泄漏 skill / AGENTS 备份)
   * - 用 jszip 一次性 buffer 再 send · 大目录(>100 MB)留 v0.2 改 stream-zip
   */
  async getForExportZip(
    user: CurrentUser,
    workspaceId: string,
    relativePath: string,
  ): Promise<{ buffer: Buffer; name: string }> {
    const ws = await this.assertWorkspaceReadAccess(user, workspaceId);
    const safeRel = relativePath.replace(/^\/+/, '');
    const rootAbs = safeRel ? this.safeJoinPath(ws.rootPath, safeRel) : ws.rootPath;
    const st = await stat(rootAbs).catch(() => null);
    if (!st || !st.isDirectory()) {
      throw new NotFoundException(`目录不存在: ${safeRel || '根'}`);
    }
    const zip = new JSZip();
    await this.addDirToZip(zip, rootAbs, '');
    const buffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });
    const baseName = safeRel ? path.basename(safeRel) : 'workspace';
    return { buffer, name: `${baseName}.zip` };
  }

  /** 递归把目录内容塞入 zip · 跳 . 开头的 隐藏文件(如 .pi) */
  private async addDirToZip(zip: JSZip, baseAbs: string, relInZip: string): Promise<void> {
    const dirAbs = relInZip ? path.join(baseAbs, relInZip) : baseAbs;
    const entries = await readdir(dirAbs, { withFileTypes: true });
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const childRel = relInZip ? `${relInZip}/${e.name}` : e.name;
      const childAbs = path.join(dirAbs, e.name);
      if (e.isDirectory()) {
        zip.folder(childRel);
        await this.addDirToZip(zip, baseAbs, childRel);
      } else if (e.isFile()) {
        zip.file(childRel, await readFile(childAbs));
      }
    }
  }

  async getForPreview(
    user: CurrentUser,
    id: string,
  ): Promise<{ row: FileObject; absolutePath: string; mimeType: string }> {
    const row = await this.fetchActiveById(user, id);
    await this.assertWorkspaceReadAccess(user, row.workspaceId);
    const mimeType = row.mimeType || detectMime(row.name);
    if (!this.isPreviewable(mimeType)) {
      throw new BadRequestException(`preview not supported for mimeType=${mimeType}`);
    }
    return { row, absolutePath: row.absolutePath, mimeType };
  }

  /**
   * 按 (workspaceId, relativePath) 预览,不要求 FileObject 行已存在。
   * 用于 WorkspaceFileTree 等"由 tree endpoint 来的文件"场景 —— Pi 写的 / 终端创建的
   * 文件没有 FileObject id,但仍要能预览。
   */
  async getForPreviewByPath(
    user: CurrentUser,
    workspaceId: string,
    relativePath: string,
  ): Promise<{ absolutePath: string; mimeType: string; name: string }> {
    const ws = await this.assertWorkspaceReadAccess(user, workspaceId);
    const safeRel = relativePath.replace(/^\/+/, '');
    if (!safeRel) throw new BadRequestException('path is required');

    const absPath = this.safeJoinPath(ws.rootPath, safeRel);
    const st = await stat(absPath).catch(() => null);
    if (!st || !st.isFile()) throw new NotFoundException(`file not found: ${safeRel}`);

    const name = path.basename(safeRel);
    // 优先用 DB row 的 mimeType(如果存在),否则用扩展名推断
    const row = await this.prisma.fileObject.findFirst({
      where: { tenantId: user.tenantId, workspaceId, relativePath: safeRel, status: 'active' },
      select: { mimeType: true },
    });
    const mimeType = row?.mimeType || detectMime(name);
    if (!this.isPreviewable(mimeType)) {
      throw new BadRequestException(`preview not supported for mimeType=${mimeType}`);
    }
    return { absolutePath: absPath, mimeType, name };
  }

  /**
   * 按 (workspaceId, relativePath) 删除磁盘文件 + upsert FileObject 为 deleted。
   * tree endpoint 来的文件可能没 FileObject id,但 trash 仍要走、审计仍要落。
   */
  async deleteByPath(
    user: CurrentUser,
    workspaceId: string,
    relativePath: string,
  ): Promise<{ deleted: true; trashedTo: string | null }> {
    const ws = await this.assertWorkspaceWriteAccess(user, workspaceId);
    const safeRel = relativePath.replace(/^\/+/, '');
    if (!safeRel) throw new BadRequestException('path is required');

    // v0.2 M14 PR-A · 共享文件夹写入鉴权
    this.assertCanWriteSharedKind(user, this.detectSharedKindFromRel(safeRel));

    const absPath = this.safeJoinPath(ws.rootPath, safeRel);
    const st = await stat(absPath).catch(() => null);
    if (!st || (!st.isFile() && !st.isDirectory())) {
      throw new NotFoundException(`path not found: ${safeRel}`);
    }
    const isDirectory = st.isDirectory();

    let trashedTo: string | null = null;
    try {
      const result = await moveToTrash(absPath, env.trashRoot, 'files');
      trashedTo = result.trashedTo;
    } catch (err) {
      this.logger.warn(
        `moveToTrash failed for ${workspaceId}:${safeRel}: ${(err as Error).message}`,
      );
    }

    // upsert 把 FileObject 标 deleted(已有则更新,未注册则创建一条 'deleted' 记录留底)
    const name = path.basename(safeRel);
    const ext = isDirectory ? null : path.extname(name);
    const mimeType = isDirectory ? null : detectMime(name);
    const row = await this.prisma.fileObject.upsert({
      where: { workspaceId_relativePath: { workspaceId: ws.id, relativePath: safeRel } },
      update: {
        status: 'deleted',
        deletedAt: new Date(),
        ...(trashedTo ? { absolutePath: trashedTo } : {}),
      },
      create: {
        tenantId: user.tenantId, // M6 准备 §1
        userId: user.id,
        workspaceId: ws.id,
        name,
        relativePath: safeRel,
        absolutePath: trashedTo ?? absPath,
        kind: isDirectory ? 'directory' : 'file',
        mimeType,
        extension: ext || null,
        size: isDirectory ? BigInt(0) : BigInt(st.size),
        status: 'deleted',
        deletedAt: new Date(),
      },
    });

    await this.audit(
      user,
      'file.delete',
      { relativePath: safeRel, byPath: true },
      { id: row.id, trashedTo },
    );

    this.fileWatcher.publishManual(user.id, ws.id, safeRel, 'delete');
    this.invalidateWorkspaceCaches(ws.id);

    return { deleted: true, trashedTo };
  }

  async delete(user: CurrentUser, id: string): Promise<{ deleted: true; trashedTo: string | null }> {
    const row = await this.fetchActiveById(user, id);
    await this.assertWorkspaceWriteAccess(user, row.workspaceId);
    // v0.2 M14 PR-A · 共享文件夹写入鉴权
    this.assertCanWriteSharedKind(user, this.detectSharedKindFromRel(row.relativePath));

    let trashedTo: string | null = null;
    try {
      const result = await moveToTrash(row.absolutePath, env.trashRoot, 'files');
      trashedTo = result.trashedTo;
    } catch (err) {
      this.logger.warn(`moveToTrash failed for file ${id}: ${(err as Error).message}`);
      // 即便磁盘文件已不存在,也允许把 DB row 标 deleted —— 用户角度看是"消失"
    }

    await this.prisma.fileObject.update({
      where: { id },
      data: {
        status: 'deleted',
        deletedAt: new Date(),
        ...(trashedTo ? { absolutePath: trashedTo } : {}),
      },
    });

    await this.audit(user, 'file.delete', { relativePath: row.relativePath }, { trashedTo });

    // 立即推 fs.changed delete
    this.fileWatcher.publishManual(user.id, row.workspaceId, row.relativePath, 'delete');
    this.invalidateWorkspaceCaches(row.workspaceId);

    return { deleted: true, trashedTo };
  }

  /* ---------- 文件回收站 ---------- */

  /** 列出 workspace 下 status='deleted' 的文件,按 deletedAt 倒序 */
  /**
   * 新建目录 · `<workspace>/<parentPath>/<name>/`
   * - PathGuard 校验:必须落在 workspace 根下
   * - 父目录不必预先存在(recursive:true)
   * - 已存在同名目录 → 409(避免误覆盖)
   */
  async mkdir(
    user: CurrentUser,
    body: { workspaceId: string; parentPath: string; name: string },
  ): Promise<{ relativePath: string; absolutePath: string }> {
    const ws = await this.assertWorkspaceWriteAccess(user, body.workspaceId);
    const parentRel = body.parentPath.replace(/^\/+/, '');
    const relativePath = path.posix.normalize(
      [parentRel, body.name].filter(Boolean).join('/'),
    );
    // v0.2 M14 PR-A · 共享文件夹写入鉴权
    this.assertCanWriteSharedKind(user, this.detectSharedKindFromRel(relativePath));

    const targetAbs = this.safeJoinPath(ws.rootPath, relativePath);
    const exist = await stat(targetAbs).catch(() => null);
    if (exist) {
      throw new BadRequestException(`目录或文件已存在: ${relativePath}`);
    }
    await mkdir(targetAbs, { recursive: true });
    await this.audit(user, 'file.mkdir', null, {
      workspaceId: ws.id,
      relativePath,
    });
    this.fileWatcher.publishManual(user.id, ws.id, relativePath, 'create');
    this.invalidateWorkspaceCaches(ws.id);
    return { relativePath, absolutePath: targetAbs };
  }

  /**
   * 重命名 / 移动文件或目录。
   * - PathGuard 校验:from/to 必须落在 workspace 根下
   * - 物理 rename 后同步更新 DB 中所有受影响 FileObject 的 relativePath/absolutePath
   *   (目录情况下子文件的 relativePath 也要 prefix 替换)
   * - to 路径已存在 → 409
   */
  async rename(
    user: CurrentUser,
    body: { workspaceId: string; fromPath: string; toPath: string },
  ): Promise<{ from: string; to: string; isDirectory: boolean }> {
    const ws = await this.assertWorkspaceWriteAccess(user, body.workspaceId);
    const fromRel = body.fromPath.replace(/^\/+/, '');
    const toRel = body.toPath.replace(/^\/+/, '');
    if (!fromRel || !toRel) {
      throw new BadRequestException('fromPath / toPath 必须非空');
    }
    if (fromRel === toRel) {
      throw new BadRequestException('fromPath 与 toPath 相同');
    }
    // v0.2 M14 PR-A · 共享文件夹写入鉴权 · 源 + 目的双侧校验
    this.assertCanWriteSharedKind(user, this.detectSharedKindFromRel(fromRel));
    this.assertCanWriteSharedKind(user, this.detectSharedKindFromRel(toRel));

    const fromAbs = this.safeJoinPath(ws.rootPath, fromRel);
    const toAbs = this.safeJoinPath(ws.rootPath, toRel);

    const srcStat = await stat(fromAbs).catch(() => null);
    if (!srcStat) {
      throw new NotFoundException(`源路径不存在: ${fromRel}`);
    }
    const dstStat = await stat(toAbs).catch(() => null);
    if (dstStat) {
      throw new BadRequestException(`目标路径已存在: ${toRel}`);
    }

    await mkdir(path.dirname(toAbs), { recursive: true });
    await rename(fromAbs, toAbs);

    const isDirectory = srcStat.isDirectory();
    if (isDirectory) {
      // 子文件 FileObject 全 prefix 替换
      const children = await this.prisma.fileObject.findMany({
        where: {
          tenantId: user.tenantId,
          workspaceId: ws.id,
          relativePath: { startsWith: `${fromRel}/` },
        },
      });
      for (const c of children) {
        const newRel = toRel + c.relativePath.slice(fromRel.length);
        const newAbs = toAbs + c.absolutePath.slice(fromAbs.length);
        await this.prisma.fileObject.update({
          where: { id: c.id },
          data: { relativePath: newRel, absolutePath: newAbs },
        });
      }
    } else {
      // file:可能有也可能没有 FileObject(Pi/终端创建的没行)· updateMany 兼容
      await this.prisma.fileObject.updateMany({
        where: {
          tenantId: user.tenantId,
          workspaceId: ws.id,
          relativePath: fromRel,
        },
        data: {
          relativePath: toRel,
          absolutePath: toAbs,
          name: path.basename(toRel),
        },
      });
    }

    await this.audit(user, 'file.rename', { relativePath: fromRel }, { relativePath: toRel, isDirectory });
    this.fileWatcher.publishManual(user.id, ws.id, fromRel, 'delete');
    this.fileWatcher.publishManual(user.id, ws.id, toRel, 'create');
    this.invalidateWorkspaceCaches(ws.id);
    return { from: fromRel, to: toRel, isDirectory };
  }

  async listTrash(
    user: CurrentUser,
    workspaceId: string,
  ): Promise<Array<FileObjectDto & { deletedAt: string | null }>> {
    await this.assertWorkspaceReadAccess(user, workspaceId);
    const rows = await this.prisma.fileObject.findMany({
      where: {
        tenantId: user.tenantId, // M6 准备 §1
        workspaceId,
        status: 'deleted',
      },
      orderBy: { deletedAt: 'desc' },
      take: 200,
    });
    return rows.map((r) => ({
      ...this.toFileObjectDto(r),
      deletedAt: r.deletedAt ? r.deletedAt.toISOString() : null,
    }));
  }

  /**
   * 把 trash 文件移回原 relativePath,冲突时加 -restored-<ts> 后缀。
   * status → active,absolutePath 改回 workspace 内的目标路径。
   */
  async restoreFromTrash(
    user: CurrentUser,
    fileId: string,
  ): Promise<{ restored: true; restoredTo: string; relativePath: string }> {
    const row = await this.prisma.fileObject.findFirst({
      where: { id: fileId, tenantId: user.tenantId, status: 'deleted' },
    });
    if (!row) throw new NotFoundException(`deleted file ${fileId} not found`);
    const ws = await this.assertWorkspaceWriteAccess(user, row.workspaceId);

    // trash 文件可能已被 M10 cron / 用户手动清理
    const trashSt = await stat(row.absolutePath).catch(() => null);
    if (!trashSt || !trashSt.isFile()) {
      throw new BadRequestException(`trash file already gone: ${row.absolutePath}`);
    }

    // 目标 = workspaceRoot + 原 relativePath,经 PathGuard
    let targetRel = row.relativePath;
    let targetAbs = this.safeJoinPath(ws.rootPath, targetRel);

    // 冲突时(同名被重新上传/创建过)→ 加 -restored-<ms> 后缀
    if (await stat(targetAbs).catch(() => null)) {
      const ext = path.extname(targetRel);
      const stem = targetRel.slice(0, targetRel.length - ext.length);
      const suffix = `-restored-${Date.now()}`;
      targetRel = `${stem}${suffix}${ext}`;
      targetAbs = this.safeJoinPath(ws.rootPath, targetRel);
    }

    await mkdir(path.dirname(targetAbs), { recursive: true });
    await rename(row.absolutePath, targetAbs);

    await this.prisma.fileObject.update({
      where: { id: fileId },
      data: {
        status: 'active',
        deletedAt: null,
        absolutePath: targetAbs,
        relativePath: targetRel,
      },
    });

    await this.audit(
      user,
      'file.restore',
      { relativePath: row.relativePath, trashPath: row.absolutePath },
      { id: fileId, restoredTo: targetAbs, relativePath: targetRel },
    );

    this.fileWatcher.publishManual(user.id, ws.id, targetRel, 'create');
    this.invalidateWorkspaceCaches(ws.id);

    return { restored: true, restoredTo: targetAbs, relativePath: targetRel };
  }

  /**
   * 永久删除:物理 rm trash 文件 + DELETE FileObject row。
   * 仅 status='deleted' 允许。AuditLog 留底。
   */
  async purgeFromTrash(
    user: CurrentUser,
    fileId: string,
  ): Promise<{ purged: true; rmTrash: boolean }> {
    const row = await this.prisma.fileObject.findFirst({
      where: { id: fileId, tenantId: user.tenantId, status: 'deleted' },
    });
    if (!row) throw new NotFoundException(`deleted file ${fileId} not found`);
    await this.assertWorkspaceWriteAccess(user, row.workspaceId);

    // 物理 rm trash 文件(可能已不存在 → force 忽略)
    let rmTrash = false;
    try {
      await rm(row.absolutePath, { force: true });
      rmTrash = true;
    } catch (err) {
      this.logger.warn(
        `purge: rm trash file failed for ${fileId}: ${(err as Error).message}`,
      );
    }

    await this.prisma.fileObject.delete({ where: { id: fileId } });

    await this.audit(
      user,
      'file.purge',
      { relativePath: row.relativePath, trashPath: row.absolutePath, size: Number(row.size) },
      { id: fileId, rmTrash },
    );

    // purge 不动 workspace 内的文件,但 storage usage 不变(trash 不计入)。
    // 留这行以保持写路径风格一致 — tree cache 无影响,但 usage cache 失效是 free 操作。
    this.invalidateWorkspaceCaches(row.workspaceId);

    return { purged: true, rmTrash };
  }

  /* ---------- 流式 helpers,controller 用 ---------- */

  openReadStream(absPath: string): Readable {
    return createReadStream(absPath);
  }

  isPreviewable(mimeType: string): boolean {
    if (PREVIEW_EXACT_TYPES.has(mimeType)) return true;
    return PREVIEW_TYPE_PREFIXES.some((p) => mimeType.startsWith(p));
  }

  /* ---------- 内部 ---------- */

  private async fetchActiveById(user: CurrentUser, id: string): Promise<FileObject> {
    const row = await this.prisma.fileObject.findFirst({
      where: { id, tenantId: user.tenantId, status: 'active' }, // M6 准备 §1
    });
    if (!row) throw new NotFoundException(`file ${id} not found`);
    return row;
  }

  /** read 访问 = membership 任一角色 / admin。不存在 → 404,无权限 → 403 */
  private async assertWorkspaceReadAccess(
    user: CurrentUser,
    workspaceId: string,
  ) {
    const ws = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, tenantId: user.tenantId }, // M6 准备 §1
    });
    if (!ws) throw new NotFoundException(`workspace ${workspaceId} not found`);
    if (user.systemRole === 'admin') return ws;
    const m = user.workspaces.find((w) => w.id === workspaceId);
    if (!m) throw new ForbiddenException(`no access to workspace ${workspaceId}`);
    return ws;
  }

  /** write 访问 = owner / member / admin;viewer 403(红线 12) */
  private async assertWorkspaceWriteAccess(user: CurrentUser, workspaceId: string) {
    const ws = await this.assertWorkspaceReadAccess(user, workspaceId);
    if (user.systemRole === 'admin') return ws;
    const m = user.workspaces.find((w) => w.id === workspaceId);
    if (!m || m.role === 'viewer') {
      throw new ForbiddenException(`viewer cannot write in workspace ${workspaceId}`);
    }
    return ws;
  }

  /**
   * v0.2 M14 PR-A · 共享文件夹路径前缀检测。
   * relPath 以 `_shared/` 或 `_collab/` 开头(在 workspace 根挂的软链接)→ 返回 kind。
   * 与 file-watcher.detectTenantSharedKindFromAbs(物理路径检测)互补:
   *  - 这里是 API 入口的相对路径检测(快)
   *  - file-watcher 是绝对路径检测(防 Pi bash 旁路)
   */
  private detectSharedKindFromRel(relPath: string): TenantSharedKind | null {
    const norm = relPath.replace(/^\/+/, '');
    if (norm === '_shared' || norm.startsWith('_shared/')) return 'readonly';
    if (norm === '_collab' || norm.startsWith('_collab/')) return 'collab';
    return null;
  }

  /**
   * v0.2 M14 PR-A · 共享文件夹写入鉴权(docs/v0.2/21 §2.3 红线 38)。
   *  - readonly(_shared/)→ 仅 admin
   *  - collab  (_collab/)→ 仅非 viewer(member+)
   *  - null    (workspace 自有)→ 复用 assertWorkspaceWriteAccess 的 viewer 阻断
   */
  private assertCanWriteSharedKind(user: CurrentUser, kind: TenantSharedKind | null): void {
    if (kind === 'readonly' && user.systemRole !== 'admin') {
      throw new ForbiddenException('only admin can write to _shared/');
    }
    // collab 由现有 assertWorkspaceWriteAccess(viewer 403)处理 · 这里不重复
  }

  /** join workspaceRoot + relPath + filename,经 PathGuard(防 ../ 越界) */
  private safeJoin(workspaceRoot: string, relPath: string, filename: string): string {
    try {
      return assertInsideAnyWorkspace(
        [workspaceRoot],
        path.join(workspaceRoot, relPath, filename),
      );
    } catch (err) {
      if (err instanceof PathEscapeError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }
  }

  /** join workspaceRoot + relPath(单一路径,适用 by-path 接口) */
  private safeJoinPath(workspaceRoot: string, relPath: string): string {
    try {
      return assertInsideAnyWorkspace([workspaceRoot], path.join(workspaceRoot, relPath));
    } catch (err) {
      if (err instanceof PathEscapeError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }
  }

  private toFileObjectDto(row: FileObject): FileObjectDto {
    return {
      id: row.id,
      name: row.name,
      relativePath: row.relativePath,
      kind: row.kind as FileKind,
      mimeType: row.mimeType ?? undefined,
      extension: row.extension ?? undefined,
      size: Number(row.size),
      checksumMd5: row.checksumMd5 ?? undefined,
      checksumSha256: row.checksumSha256 ?? undefined,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      status: row.status as FileStatus,
    };
  }

  /** 红线 11/统一审计:M6 准备 §2 — tenantId 必填(从 user 取) */
  private async audit(
    user: CurrentUser,
    action: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action,
          targetType: 'FileObject',
          before: (before ?? undefined) as Prisma.InputJsonValue | undefined,
          after: (after ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
    } catch (err) {
      this.logger.warn(`audit(${action}) failed: ${(err as Error).message}`);
    }
  }
}
