/**
 * docs/14-memory.md §3 · Memory CRUD service
 *
 * 红线落地:
 *  22 · viewer 不可写 workspace memory
 *  24 · 用户编辑 auto memory → kind 自动转 'manual'(M8 与用户对齐的细则)
 *  26 · 跨租户隔离 · 所有 query 显式 tenantId
 *
 * scope 裁剪:M8 只允许 scope='workspace';scope='global' → 400
 */
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Memory } from '@efy/db';
import {
  isValidMemoryCategory,
  isValidMemoryWeight,
  MEMORY_CONTENT_MAX_LENGTH,
  MEMORY_TITLE_MAX_LENGTH,
  MEMORY_WEIGHT_DEFAULT,
  type MemoryCategory,
  type MemoryEffectiveSource,
} from '@efy/shared';
import { PrismaService } from '../db/prisma.service';
import { EfyResourceService } from '../files/efy-resource/efy-resource.service';
import { EfyResourceTrashService } from '../files/efy-resource/trash.service';
import type { CurrentUser } from '../auth/types';
import { AgentsMdSynthesizer } from './agents-md-synthesizer';

export interface CreateMemoryInput {
  /** v0.2 M13 PR5 起开放 'tenant' · 仅 admin systemRole 可写(红线 36') */
  scope: 'workspace' | 'tenant';
  /** scope='workspace' 时必填;scope='tenant' 时忽略 */
  workspaceId?: string;
  /** true · 个人偏好(userId=user.id);false/缺省 · 共享(userId=null) · 仅 scope='workspace' 有效 */
  personal?: boolean;
  category?: MemoryCategory;
  title: string;
  content: string;
  weight?: number;
  enabled?: boolean;
}

export interface PatchMemoryInput {
  category?: MemoryCategory;
  title?: string;
  content?: string;
  weight?: number;
  enabled?: boolean;
}

export interface MemoryListItem {
  id: string;
  scope: string;
  workspaceId: string | null;
  workspaceName: string | null;
  userId: string | null;
  /** 创建者 userId(可能与 userId 不同 · 共享是 createdByUserId,personal 时一致) */
  createdByUserId: string | null;
  kind: string;
  category: string;
  title: string;
  content: string;
  weight: number;
  enabled: boolean;
  source: string;
  sourceConvId: string | null;
  effectiveSource: MemoryEffectiveSource;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface MemoryListFilter {
  workspaceId?: string;
  /** 'shared' · 仅共享(userId=null) · 'personal' · 仅本人 · 不传 · 都列 */
  view?: 'shared' | 'personal';
  kind?: string;
  category?: string;
  /** true · 仅 archived · false/缺省 · 仅活跃 */
  archived?: boolean;
}

@Injectable()
export class MemoriesService {
  private readonly logger = new Logger(MemoriesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly synthesizer: AgentsMdSynthesizer,
    private readonly efyResource: EfyResourceService,
    private readonly trash: EfyResourceTrashService,
  ) {}

  /**
   * v0.2.1 M17 PR2 · 写 memory 后反写 .efy/memories/<scope>/<slug>.md
   * 没 filePath 自动生成。
   */
  private async writeBackMemory(memoryId: string): Promise<void> {
    const m = await this.prisma.memory.findUnique({
      where: { id: memoryId },
      select: { id: true, filePath: true, title: true, scope: true, userId: true, workspaceId: true },
    });
    if (!m || !m.workspaceId) return;
    if (!m.filePath) {
      const slug = slugifyMemoryTitle(m.title);
      const subdir = m.scope === 'global' ? 'tenant' : m.userId ? 'user' : 'workspace';
      const filePath = `.efy/memories/${subdir}/${slug}.md`;
      await this.prisma.memory.update({ where: { id: m.id }, data: { filePath } });
    }
    await this.efyResource.writeBackMemory(memoryId);
  }

  /**
   * 列 user 在 tenant 内可见的 memory:
   *  - 共享(userId=null) · 该 user 有 membership 的 workspace 都可见
   *  - 个人偏好(userId=user.id) · 仅本人可见
   * 若给 workspaceId,只列该 workspace 范围内的(必须本人可见)。
   */
  async list(user: CurrentUser, filter: MemoryListFilter): Promise<MemoryListItem[]> {
    const visibleWorkspaceIds = user.workspaces.map((w) => w.id);
    if (filter.workspaceId && !visibleWorkspaceIds.includes(filter.workspaceId)) {
      throw new NotFoundException(); // 跨租户/无权限统一 404 · 红线 15
    }
    const workspaceIds = filter.workspaceId ? [filter.workspaceId] : visibleWorkspaceIds;
    if (workspaceIds.length === 0) return [];

    const where: Prisma.MemoryWhereInput = {
      tenantId: user.tenantId, // 红线 26
      workspaceId: { in: workspaceIds },
    };
    if (filter.archived) {
      where.archivedAt = { not: null };
    } else {
      where.archivedAt = null;
    }
    if (filter.view === 'shared') {
      where.userId = null;
    } else if (filter.view === 'personal') {
      where.userId = user.id;
    } else {
      where.OR = [{ userId: null }, { userId: user.id }];
    }
    if (filter.kind) where.kind = filter.kind;
    if (filter.category) where.category = filter.category;

    const rows = await this.prisma.memory.findMany({
      where,
      orderBy: [{ weight: 'desc' }, { createdAt: 'desc' }],
    });

    const wsIds = Array.from(new Set(rows.map((r) => r.workspaceId).filter((x): x is string => !!x)));
    const wsMap = new Map<string, string>();
    if (wsIds.length > 0) {
      const wsRows = await this.prisma.workspace.findMany({
        where: { id: { in: wsIds }, tenantId: user.tenantId },
      });
      for (const w of wsRows) wsMap.set(w.id, w.name);
    }

    return rows.map((m) => this.toListItem(m, wsMap.get(m.workspaceId ?? '') ?? null));
  }

  /** admin · 列租户全部共享 memory(不含 personal,隐私) */
  async adminList(user: CurrentUser, filter: { workspaceId?: string; archived?: boolean }): Promise<MemoryListItem[]> {
    if (user.systemRole !== 'admin') throw new ForbiddenException('admin only');

    const where: Prisma.MemoryWhereInput = {
      tenantId: user.tenantId,
      userId: null, // 仅共享(personal 不暴露给 admin)
    };
    if (filter.workspaceId) where.workspaceId = filter.workspaceId;
    if (filter.archived) {
      where.archivedAt = { not: null };
    } else {
      where.archivedAt = null;
    }

    const rows = await this.prisma.memory.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }],
    });
    const wsIds = Array.from(new Set(rows.map((r) => r.workspaceId).filter((x): x is string => !!x)));
    const wsMap = new Map<string, string>();
    if (wsIds.length > 0) {
      const wsRows = await this.prisma.workspace.findMany({
        where: { id: { in: wsIds }, tenantId: user.tenantId },
      });
      for (const w of wsRows) wsMap.set(w.id, w.name);
    }
    return rows.map((m) => this.toListItem(m, wsMap.get(m.workspaceId ?? '') ?? null));
  }

  async create(user: CurrentUser, input: CreateMemoryInput): Promise<MemoryListItem> {
    this.validateContentFields(input);

    // v0.2 M13 PR5 · scope='tenant' 仅 admin 可写(红线 36')
    if (input.scope === 'tenant') {
      if (user.systemRole !== 'admin') {
        throw new ForbiddenException('Only admin systemRole can publish tenant-scoped memory');
      }
      const memory = await this.prisma.memory.create({
        data: {
          tenantId: user.tenantId,
          scope: 'tenant',
          workspaceId: null,
          userId: null,
          kind: 'manual',
          category: input.category ?? 'general',
          title: input.title,
          content: input.content,
          weight: input.weight ?? MEMORY_WEIGHT_DEFAULT,
          enabled: input.enabled ?? true,
          source: 'user_input',
          createdByUserId: user.id,
        },
      });

      // tenant 级 memory 进所有 workspace 的 AGENTS.md · 各 workspace 独立 sync
      const allWs = await this.prisma.workspace.findMany({
        where: { tenantId: user.tenantId },
        select: { id: true },
      });
      await Promise.allSettled(allWs.map((w) => this.syncSafely(w.id)));

      await this.prisma.auditLog.create({
        data: {
          tenantId: user.tenantId,
          userId: user.id,
          action: 'memory.tenant_published',
          targetType: 'Memory',
          targetId: memory.id,
          after: {
            scope: 'tenant',
            category: memory.category,
            title: memory.title,
            weight: memory.weight,
          } as Prisma.InputJsonValue,
        },
      });

      return this.toListItem(memory, null);
    }

    // scope='workspace' · 原有逻辑
    if (!input.workspaceId) {
      throw new BadRequestException("workspaceId required for scope='workspace'");
    }
    const ws = await this.requireWritableWorkspace(user, input.workspaceId);
    const userId = input.personal ? user.id : null;

    const memory = await this.prisma.memory.create({
      data: {
        tenantId: user.tenantId,
        scope: 'workspace',
        workspaceId: ws.id,
        userId,
        kind: 'manual',
        category: input.category ?? 'general',
        title: input.title,
        content: input.content,
        weight: input.weight ?? MEMORY_WEIGHT_DEFAULT,
        enabled: input.enabled ?? true,
        source: 'user_input',
        createdByUserId: user.id,
      },
    });

    if (userId == null) {
      // 共享 memory 才进 AGENTS.md;personal 走 extension
      await this.syncSafely(ws.id);
    }

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'memory.create',
        targetType: 'Memory',
        targetId: memory.id,
        after: {
          scope: memory.scope,
          workspaceId: memory.workspaceId,
          personal: userId != null,
          category: memory.category,
          title: memory.title,
          weight: memory.weight,
        } as Prisma.InputJsonValue,
      },
    });

    // v0.2.1 M17 PR2 · DB → 文件反写
    await this.writeBackMemory(memory.id).catch((err) =>
      this.logger.warn(`writeBackMemory after create failed: ${(err as Error).message}`),
    );

    return this.toListItem(memory, ws.name);
  }

  async patch(user: CurrentUser, id: string, input: PatchMemoryInput): Promise<MemoryListItem> {
    const memory = await this.prisma.memory.findFirst({
      where: { id, tenantId: user.tenantId, archivedAt: null },
    });
    if (!memory) throw new NotFoundException();

    // 权限:共享 → 校 workspace writable role;personal → 必须本人
    if (memory.userId != null) {
      if (memory.userId !== user.id) throw new ForbiddenException('cannot edit another user personal memory');
    } else {
      if (!memory.workspaceId) throw new BadRequestException('shared memory missing workspaceId');
      await this.requireWritableWorkspace(user, memory.workspaceId);
    }

    if (input.title !== undefined) {
      if (!input.title || input.title.length > MEMORY_TITLE_MAX_LENGTH) {
        throw new BadRequestException(`title must be 1-${MEMORY_TITLE_MAX_LENGTH} chars`);
      }
    }
    if (input.content !== undefined) {
      if (input.content.length > MEMORY_CONTENT_MAX_LENGTH) {
        throw new BadRequestException(`content too long (>${MEMORY_CONTENT_MAX_LENGTH})`);
      }
    }
    if (input.weight !== undefined && !isValidMemoryWeight(input.weight)) {
      throw new BadRequestException('weight must be 0-100 integer');
    }
    if (input.category !== undefined && !isValidMemoryCategory(input.category)) {
      throw new BadRequestException('invalid category');
    }

    const before = {
      kind: memory.kind,
      title: memory.title,
      content: memory.content,
      category: memory.category,
      weight: memory.weight,
      enabled: memory.enabled,
    };

    // 用户编辑 auto memory → kind 转 manual(与用户对齐的细则)
    const newKind = memory.kind === 'auto' ? 'manual' : memory.kind;

    const updated = await this.prisma.memory.update({
      where: { id: memory.id },
      data: {
        kind: newKind,
        title: input.title ?? memory.title,
        content: input.content ?? memory.content,
        category: input.category ?? memory.category,
        weight: input.weight ?? memory.weight,
        enabled: input.enabled ?? memory.enabled,
      },
    });

    if (updated.userId == null && memory.workspaceId) {
      await this.syncSafely(memory.workspaceId);
    }

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'memory.update',
        targetType: 'Memory',
        targetId: memory.id,
        before: before as Prisma.InputJsonValue,
        after: {
          kind: updated.kind,
          title: updated.title,
          category: updated.category,
          weight: updated.weight,
          enabled: updated.enabled,
        } as Prisma.InputJsonValue,
      },
    });

    const wsName = memory.workspaceId
      ? (await this.prisma.workspace.findUnique({ where: { id: memory.workspaceId } }))?.name ?? null
      : null;

    // v0.2.1 M17 PR2 · DB → 文件反写
    await this.writeBackMemory(updated.id).catch((err) =>
      this.logger.warn(`writeBackMemory after patch failed: ${(err as Error).message}`),
    );

    return this.toListItem(updated, wsName);
  }

  async softDelete(user: CurrentUser, id: string): Promise<void> {
    const memory = await this.prisma.memory.findFirst({
      where: { id, tenantId: user.tenantId, archivedAt: null },
    });
    if (!memory) throw new NotFoundException();

    if (memory.userId != null) {
      if (memory.userId !== user.id && user.systemRole !== 'admin') {
        throw new ForbiddenException('cannot delete another user personal memory');
      }
    } else {
      if (!memory.workspaceId) throw new BadRequestException();
      await this.requireWritableWorkspace(user, memory.workspaceId);
    }

    await this.prisma.memory.update({
      where: { id: memory.id },
      data: { archivedAt: new Date() },
    });
    if (memory.userId == null && memory.workspaceId) {
      await this.syncSafely(memory.workspaceId);
    }

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'memory.delete',
        targetType: 'Memory',
        targetId: memory.id,
        before: {
          scope: memory.scope,
          workspaceId: memory.workspaceId,
          personal: memory.userId != null,
          title: memory.title,
        } as Prisma.InputJsonValue,
      },
    });

    // v0.2.1 M17 PR2 · softDelete 路径 → 文件移到 .efy/.trash/
    if (memory.filePath && memory.workspaceId) {
      const ws = await this.prisma.workspace.findUnique({
        where: { id: memory.workspaceId },
        select: { rootPath: true },
      });
      if (ws) {
        await this.trash
          .moveToTrash(ws.rootPath, memory.filePath)
          .catch((err) =>
            this.logger.warn(`moveToTrash after softDelete memory failed: ${(err as Error).message}`),
          );
      }
    }
  }

  /**
   * M10 PR4 · 真物理删除 archived memory(回收站 purge)。
   * 仅允许对 archivedAt 不为 null 的记录。同样需经写权限校验。
   */
  async purge(user: CurrentUser, id: string): Promise<void> {
    const memory = await this.prisma.memory.findFirst({
      where: { id, tenantId: user.tenantId, archivedAt: { not: null } },
    });
    if (!memory) throw new NotFoundException('memory not found or not archived');

    if (memory.userId != null) {
      if (memory.userId !== user.id && user.systemRole !== 'admin') {
        throw new ForbiddenException();
      }
    } else {
      if (!memory.workspaceId) throw new BadRequestException();
      await this.requireWritableWorkspace(user, memory.workspaceId);
    }

    await this.prisma.memory.delete({ where: { id: memory.id } });

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'memory.purge',
        targetType: 'Memory',
        targetId: memory.id,
        before: {
          scope: memory.scope,
          workspaceId: memory.workspaceId,
          kind: memory.kind,
          title: memory.title,
        } as Prisma.InputJsonValue,
      },
    });
  }

  async restore(user: CurrentUser, id: string): Promise<MemoryListItem> {
    const memory = await this.prisma.memory.findFirst({
      where: { id, tenantId: user.tenantId, archivedAt: { not: null } },
    });
    if (!memory) throw new NotFoundException();

    if (memory.userId != null) {
      if (memory.userId !== user.id && user.systemRole !== 'admin') {
        throw new ForbiddenException();
      }
    } else {
      if (!memory.workspaceId) throw new BadRequestException();
      await this.requireWritableWorkspace(user, memory.workspaceId);
    }

    const restored = await this.prisma.memory.update({
      where: { id: memory.id },
      data: { archivedAt: null },
    });
    if (restored.userId == null && memory.workspaceId) {
      await this.syncSafely(memory.workspaceId);
    }

    await this.prisma.auditLog.create({
      data: {
        tenantId: user.tenantId,
        userId: user.id,
        action: 'memory.restore',
        targetType: 'Memory',
        targetId: memory.id,
        after: { title: restored.title } as Prisma.InputJsonValue,
      },
    });

    const wsName = memory.workspaceId
      ? (await this.prisma.workspace.findUnique({ where: { id: memory.workspaceId } }))?.name ?? null
      : null;
    return this.toListItem(restored, wsName);
  }

  // ---------------- extension API ----------------

  /**
   * docs/14 §4.2 · efy-memory extension 在 before_agent_start 拉取该 user 在该 workspace
   * 内启用的个人偏好(scope=workspace + userId=user · enabled · archivedAt=null),
   * 按 weight desc 拼装为 markdown 文本,Pi 拼到 systemPrompt 末尾。
   */
  async getPersonalSystemPrompt(
    tenantId: string,
    userId: string,
    workspaceId: string,
  ): Promise<string> {
    const rows = await this.prisma.memory.findMany({
      where: {
        tenantId,
        workspaceId,
        userId,
        enabled: true,
        archivedAt: null,
      },
      orderBy: [{ weight: 'desc' }, { createdAt: 'asc' }],
    });
    if (rows.length === 0) return '';
    const lines: string[] = [];
    for (const m of rows) {
      lines.push(`## ${m.category} · ${m.title}`);
      lines.push('');
      lines.push(m.content.trimEnd());
      lines.push('');
    }
    return lines.join('\n');
  }

  /**
   * docs/14 §4.2 · efy-memory extension 在 agent_end 上送本对话归纳的关键事实。
   * M8 PR2 仅落 endpoint(extension 本期不调 LLM 摸要,body.items 通常 [],M9 启用)。
   */
  async autoArchive(
    ctx: { tenantId: string; userId: string; workspaceId: string; conversationId: string },
    items: ReadonlyArray<{
      category?: string;
      title: string;
      content: string;
      weight?: number;
    }>,
  ): Promise<{ created: number }> {
    if (!items || items.length === 0) return { created: 0 };
    let created = 0;
    for (const item of items) {
      const category = item.category && isValidMemoryCategory(item.category) ? item.category : 'general';
      if (!item.title || item.title.length > MEMORY_TITLE_MAX_LENGTH) continue;
      if (!item.content || item.content.length > MEMORY_CONTENT_MAX_LENGTH) continue;
      const weight = item.weight !== undefined && isValidMemoryWeight(item.weight)
        ? item.weight
        : MEMORY_WEIGHT_DEFAULT;
      await this.prisma.memory.create({
        data: {
          tenantId: ctx.tenantId,
          scope: 'workspace',
          workspaceId: ctx.workspaceId,
          userId: null, // auto archive 落共享(workspace 级)
          kind: 'auto',
          category,
          title: item.title,
          content: item.content,
          weight,
          enabled: true,
          source: 'extension_auto',
          sourceConvId: ctx.conversationId,
          createdByUserId: null,
        },
      });
      created++;
    }
    if (created > 0) {
      await this.syncSafely(ctx.workspaceId);
      await this.prisma.auditLog
        .create({
          data: {
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            action: 'memory.auto_archive',
            targetType: 'Conversation',
            targetId: ctx.conversationId,
            after: { created, workspaceId: ctx.workspaceId } as Prisma.InputJsonValue,
          },
        })
        .catch((e) => this.logger.warn(`audit log failed: ${(e as Error).message}`));
    }
    return { created };
  }

  // ---------------- helpers ----------------

  private validateContentFields(input: CreateMemoryInput): void {
    if (!input.title || input.title.length > MEMORY_TITLE_MAX_LENGTH) {
      throw new BadRequestException(`title must be 1-${MEMORY_TITLE_MAX_LENGTH} chars`);
    }
    if (!input.content || input.content.length > MEMORY_CONTENT_MAX_LENGTH) {
      throw new BadRequestException(`content must be 1-${MEMORY_CONTENT_MAX_LENGTH} chars`);
    }
    if (input.weight !== undefined && !isValidMemoryWeight(input.weight)) {
      throw new BadRequestException('weight must be 0-100 integer');
    }
    if (input.category !== undefined && !isValidMemoryCategory(input.category)) {
      throw new BadRequestException('invalid category');
    }
  }

  /** 红线 22 · scope=workspace 时校 membership.role,viewer 拒 */
  private async requireWritableWorkspace(user: CurrentUser, workspaceId: string) {
    const ws = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, tenantId: user.tenantId }, // 红线 26
    });
    if (!ws) throw new NotFoundException(); // 跨租户 → 404
    const role = user.workspaces.find((w) => w.id === workspaceId)?.role;
    if (!role || role === 'viewer') {
      throw new ForbiddenException('viewer cannot modify memories');
    }
    return ws;
  }

  /** 触发 AGENTS.md 同步 · 失败不阻塞主流程(已落 DB 的 memory 不该被同步报错回滚) */
  private async syncSafely(workspaceId: string): Promise<void> {
    try {
      await this.synthesizer.sync(workspaceId);
    } catch (e) {
      this.logger.error(`AGENTS.md sync failed for workspace ${workspaceId}: ${(e as Error).message}`);
    }
  }

  private toListItem(m: Memory, workspaceName: string | null): MemoryListItem {
    let effectiveSource: MemoryEffectiveSource;
    if (m.kind === 'auto') effectiveSource = 'auto';
    else if (m.userId != null) effectiveSource = 'personal';
    else effectiveSource = 'shared';
    return {
      id: m.id,
      scope: m.scope,
      workspaceId: m.workspaceId,
      workspaceName,
      userId: m.userId,
      createdByUserId: m.createdByUserId,
      kind: m.kind,
      category: m.category,
      title: m.title,
      content: m.content,
      weight: m.weight,
      enabled: m.enabled,
      source: m.source,
      sourceConvId: m.sourceConvId,
      effectiveSource,
      archivedAt: m.archivedAt?.toISOString() ?? null,
      createdAt: m.createdAt.toISOString(),
      updatedAt: m.updatedAt.toISOString(),
    };
  }
}

/** v0.2.1 M17 PR2 · memory title → 文件 slug */
function slugifyMemoryTitle(title: string): string {
  return (
    title
      .trim()
      .replace(/[^一-龥a-zA-Z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/-{2,}/g, '-')
      .slice(0, 80) || 'untitled'
  );
}
