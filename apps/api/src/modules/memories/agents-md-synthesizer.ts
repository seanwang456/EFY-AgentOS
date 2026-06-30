/**
 * docs/14-memory.md §4 · AGENTS.md 合成器
 *
 * 红线落地:
 *  23. workspace AGENTS.md / 备份路径必经 assertInsideWorkspace
 *  24. 首次合成前若已有用户内容(无 EFY-MANAGED marker)→ 备份到 .pi/AGENTS.md.user-backup-<ts>.md
 *      后续合成只重写 EFY-MANAGED 段,marker 之外的用户内容永远不动
 *  26. 跨租户隔离 · query 显式 tenantId
 */
import { Injectable, Logger } from '@nestjs/common';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@efy/db';
import { assertInsideWorkspace } from '@efy/storage';
import { PrismaService } from '../db/prisma.service';
import {
  agentsMdBackupPath,
  agentsMdPath,
  composeManagedSection,
  composeResourcesSection,
  EFY_MANAGED_BLOCK_RE,
  EFY_MANAGED_RESOURCES_BLOCK_RE,
  EFY_MANAGED_RESOURCES_START_TAG,
  EFY_MANAGED_START_TAG,
  type MemoryForCompose,
} from './memory-paths';

@Injectable()
export class AgentsMdSynthesizer {
  private readonly logger = new Logger(AgentsMdSynthesizer.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 把 workspace 内全部 enabled 共享 memory(userId=null)合成到 <ws>/AGENTS.md。
   * 个人偏好(userId 不为 null)不参与本文件 — 它们走 efy-memory extension(M8 PR2)。
   *
   * 三种分支:
   *  - 文件不存在 → 直接写 EFY-MANAGED 段
   *  - 文件存在但无 marker → 备份用户原文 + 在文件末尾追加 EFY-MANAGED 段
   *  - 文件存在且有 marker → 用正则替换 EFY-MANAGED 段,marker 外的用户内容不动
   */
  async sync(workspaceId: string): Promise<{ memoryCount: number; backed: boolean }> {
    const ws = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!ws) {
      this.logger.warn(`sync skipped · workspace ${workspaceId} not found`);
      return { memoryCount: 0, backed: false };
    }

    const target = agentsMdPath(ws.rootPath);
    assertInsideWorkspace(ws.rootPath, target); // 红线 23

    const sharedMemories = await this.prisma.memory.findMany({
      where: {
        tenantId: ws.tenantId, // 红线 26
        workspaceId,
        userId: null,
        enabled: true,
        archivedAt: null,
      },
      orderBy: [{ weight: 'desc' }, { createdAt: 'asc' }],
    });

    const composed: MemoryForCompose[] = sharedMemories.map((m) => ({
      category: m.category,
      title: m.title,
      content: m.content,
      weight: m.weight,
    }));
    const managedSection = composeManagedSection(composed, workspaceId);

    // v0.2.1 M17 PR4 · 条件注入 EFY-MANAGED:resources 段(仅 .efy/ 存在 · 无则 0 token)
    const efyDir = path.join(ws.rootPath, '.efy');
    const hasEfyDir = existsSync(efyDir);
    const resourcesSection = hasEfyDir ? composeResourcesSection() : null;

    let existing: string | null = null;
    try {
      existing = await readFile(target, 'utf-8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }

    let backed = false;

    const finalSections = resourcesSection
      ? `${managedSection}\n\n${resourcesSection}`
      : managedSection;

    if (existing == null) {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, finalSections + '\n', 'utf-8');
    } else if (!existing.includes(EFY_MANAGED_START_TAG)) {
      // 红线 24 · 首次备份用户原文
      const backupPath = agentsMdBackupPath(ws.rootPath, new Date().toISOString());
      assertInsideWorkspace(ws.rootPath, backupPath); // 红线 23
      await mkdir(path.dirname(backupPath), { recursive: true });
      await writeFile(backupPath, existing, 'utf-8');
      backed = true;

      const merged = existing.trimEnd() + '\n\n' + finalSections + '\n';
      await writeFile(target, merged, 'utf-8');
    } else {
      // 替换 EFY-MANAGED 段(memory),其他不动
      let replaced = existing.replace(EFY_MANAGED_BLOCK_RE, managedSection);
      // 替换 / 添加 resources 段
      if (resourcesSection) {
        if (replaced.includes(EFY_MANAGED_RESOURCES_START_TAG)) {
          replaced = replaced.replace(EFY_MANAGED_RESOURCES_BLOCK_RE, resourcesSection);
        } else {
          // memory 段后追加 resources 段
          replaced = replaced.replace(
            EFY_MANAGED_BLOCK_RE,
            (match) => `${match}\n\n${resourcesSection}`,
          );
        }
      } else if (replaced.includes(EFY_MANAGED_RESOURCES_START_TAG)) {
        // .efy/ 已删 · 清掉旧 resources 段(连同前导空行)
        replaced = replaced.replace(
          new RegExp(`\\n*${EFY_MANAGED_RESOURCES_BLOCK_RE.source}`),
          '',
        );
      }
      await writeFile(target, replaced, 'utf-8');
    }

    await this.prisma.auditLog
      .create({
        data: {
          tenantId: ws.tenantId,
          userId: ws.userId, // workspace owner · 系统级触发也归属其 owner(便于查询)
          action: 'agents_md.synced',
          targetType: 'Workspace',
          targetId: ws.id,
          after: {
            workspaceId,
            memoryCount: sharedMemories.length,
            backed,
          } as Prisma.InputJsonValue,
        },
      })
      .catch((e) => this.logger.warn(`audit log write failed: ${(e as Error).message}`));

    return { memoryCount: sharedMemories.length, backed };
  }

  /** 检查 AGENTS.md 是否已有 EFY-MANAGED marker · 调试用 */
  async hasManagedSection(workspaceRoot: string): Promise<boolean> {
    const target = agentsMdPath(workspaceRoot);
    try {
      const st = await stat(target);
      if (!st.isFile()) return false;
      const text = await readFile(target, 'utf-8');
      return text.includes(EFY_MANAGED_START_TAG);
    } catch {
      return false;
    }
  }
}
