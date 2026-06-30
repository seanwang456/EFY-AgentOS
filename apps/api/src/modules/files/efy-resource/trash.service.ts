import { Injectable, Logger } from '@nestjs/common';
import { rename, mkdir, access } from 'node:fs/promises';
import path from 'node:path';
import { PrismaService } from '../../db/prisma.service';

const TRASH_DIR = '.efy/.trash';

/**
 * v0.2.1 M17 PR2 · `.efy/` 内文件软删除。
 *
 * - 文件 `mv` 到 `.efy/.trash/<YYYY-MM-DDTHH-mm-ss-mmm>_<原名>.md`
 * - DB row 软删(ScheduledTask.deletedAt / Memory.archivedAt)
 * - BullMQ repeatable job 由调用方负责清(SchedulerService)
 *
 * v0.3 加 cron 清理 trash > 7 天。
 */
@Injectable()
export class EfyResourceTrashService {
  private readonly logger = new Logger(EfyResourceTrashService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 把 .efy/ 内文件移到 .efy/.trash/<ts>_<basename>。
   * 调用方:file-watcher 检测到真删(unlink 500ms 未配对 rename)时。
   *
   * 注:此时文件已被 user `rm` · 已经不存在 · 我们不能再 mv。
   *     v0.2.1 仅做 DB softDelete · trash 物理保留留 v0.3(需在 unlink 前 hook fs 拦截 · 当前 chokidar 不支持)。
   *
   * 当前实现:DB softDelete + log + 返回(将来在 unlink 前预先 mv 时再启用 mv 逻辑)。
   */
  async handleUnlink(workspaceRoot: string, posixRel: string): Promise<{
    kind: 'task' | 'memory' | 'unknown';
    softDeleted: boolean;
    rowId?: string;
  }> {
    // 先查 ScheduledTask
    const task = await this.prisma.scheduledTask.findFirst({
      where: { filePath: posixRel, deletedAt: null },
      select: { id: true, workspaceId: true },
    });
    if (task) {
      await this.prisma.scheduledTask.update({
        where: { id: task.id },
        data: { deletedAt: new Date(), syncStatus: 'ok', syncError: null },
      });
      this.logger.log(`unlink → softDelete task ${task.id} (${posixRel})`);
      return { kind: 'task', softDeleted: true, rowId: task.id };
    }

    const memory = await this.prisma.memory.findFirst({
      where: { filePath: posixRel, archivedAt: null },
      select: { id: true, workspaceId: true },
    });
    if (memory) {
      await this.prisma.memory.update({
        where: { id: memory.id },
        data: { archivedAt: new Date(), syncStatus: 'ok', syncError: null },
      });
      this.logger.log(`unlink → archive memory ${memory.id} (${posixRel})`);
      return { kind: 'memory', softDeleted: true, rowId: memory.id };
    }

    return { kind: 'unknown', softDeleted: false };
  }

  /**
   * 主动把文件移到 trash · 供 API 删除路径用(DB → 文件方向)。
   * 调用方:SchedulerService.delete / MemoriesService.delete。
   * 注:trackSelfWrite 不需要(unlink 不进入 sync 路径)· 但 rename 本身会触发 unlink+add 配对。
   * 这里我们用 rename(避免触发 add)· 目标路径在 .efy/.trash/ 内 · chokidar 仍 watch
   * 但 .trash/ 目录里的文件不在 detectResourceType 范围(返回 null)· syncFile skip。
   */
  async moveToTrash(workspaceRoot: string, posixRel: string): Promise<string | null> {
    const src = path.join(workspaceRoot, posixRel);
    try {
      await access(src);
    } catch {
      return null;
    }
    const ts = new Date()
      .toISOString()
      .replace(/[:.]/g, '-')
      .replace('Z', 'Z');
    const trashDir = path.join(workspaceRoot, TRASH_DIR);
    await mkdir(trashDir, { recursive: true });
    const dest = path.join(trashDir, `${ts}_${path.basename(posixRel)}`);
    try {
      await rename(src, dest);
      this.logger.log(`moveToTrash: ${posixRel} → ${path.relative(workspaceRoot, dest)}`);
      return path.relative(workspaceRoot, dest);
    } catch (err) {
      this.logger.warn(`moveToTrash failed (${posixRel}): ${(err as Error).message}`);
      return null;
    }
  }
}
