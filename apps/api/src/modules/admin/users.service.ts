import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../db/prisma.service';
import type { CurrentUser } from '../auth/types';

export interface UserListItem {
  id: string;
  email: string;
  name: string;
  systemRole: string;
  status: string;
  lastLoginAt: string | null;
  createdAt: string;
  /** v0.2 M14 PR-B · 当前用户的工具白名单 · admin 改 skill 安装 / 对话工具时参考 */
  allowedTools: string[];
}

export interface UserPatchDto {
  systemRole?: 'admin' | 'member';
  status?: 'active' | 'suspended';
}

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(admin: CurrentUser): Promise<UserListItem[]> {
    if (admin.systemRole !== 'admin') {
      throw new ForbiddenException('admin only');
    }
    const rows = await this.prisma.user.findMany({
      where: { tenantId: admin.tenantId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        email: true,
        name: true,
        systemRole: true,
        status: true,
        lastLoginAt: true,
        createdAt: true,
      },
    });
    // 并行查每个 user 的 RuntimeConfig.allowedTools(单 query · IN)
    const ids = rows.map((u) => u.id);
    const cfgs = ids.length
      ? await this.prisma.runtimeConfig.findMany({
          where: { tenantId: admin.tenantId, userId: { in: ids } },
          select: { userId: true, allowedTools: true },
        })
      : [];
    const cfgMap = new Map(cfgs.map((c) => [c.userId, c.allowedTools]));
    return rows.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      systemRole: u.systemRole,
      status: u.status,
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      createdAt: u.createdAt.toISOString(),
      allowedTools: cfgMap.get(u.id) ?? [],
    }));
  }

  /**
   * 改 systemRole / status。红线 16:不能让 tenant 失去最后一个 active admin。
   * - admin → member 时,若全 tenant 内仅 1 个 active admin,409
   * - active → suspended 同上
   */
  async patch(admin: CurrentUser, targetId: string, patch: UserPatchDto) {
    if (admin.systemRole !== 'admin') {
      throw new ForbiddenException('admin only');
    }
    const target = await this.prisma.user.findFirst({
      where: { id: targetId, tenantId: admin.tenantId },
    });
    if (!target) throw new NotFoundException(`user ${targetId} not found`);

    // 关键变更检测:目标本人是否为 admin + active,且变更会使其失去 admin/active
    const willLoseAdmin =
      patch.systemRole && patch.systemRole !== 'admin' && target.systemRole === 'admin';
    const willLoseActive =
      patch.status && patch.status !== 'active' && target.status === 'active';

    if ((willLoseAdmin || willLoseActive) && target.systemRole === 'admin') {
      const otherActiveAdmins = await this.prisma.user.count({
        where: {
          tenantId: admin.tenantId,
          systemRole: 'admin',
          status: 'active',
          id: { not: targetId },
        },
      });
      if (otherActiveAdmins < 1) {
        throw new ConflictException(
          'cannot suspend or demote the last active admin in tenant',
        );
      }
    }

    const before = {
      systemRole: target.systemRole,
      status: target.status,
    };
    const updated = await this.prisma.user.update({
      where: { id: targetId },
      data: {
        ...(patch.systemRole ? { systemRole: patch.systemRole } : {}),
        ...(patch.status ? { status: patch.status } : {}),
      },
    });

    // suspended 用户的全部 active session 一并 revoke
    if (patch.status === 'suspended' && before.status !== 'suspended') {
      await this.prisma.authSession.updateMany({
        where: { userId: targetId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    await this.prisma.auditLog.create({
      data: {
        tenantId: admin.tenantId,
        userId: admin.id,
        action: 'user.update',
        targetType: 'User',
        targetId,
        before,
        after: {
          systemRole: updated.systemRole,
          status: updated.status,
        },
      },
    });

    return {
      id: updated.id,
      email: updated.email,
      name: updated.name,
      systemRole: updated.systemRole,
      status: updated.status,
    };
  }

  /**
   * v0.2 M14 PR-B · admin 改 target 用户的工具白名单(RuntimeConfig.allowedTools)。
   *  · 同 tenant 校验 · target 必须存在
   *  · upsert(target 可能没有 RuntimeConfig · 罕见但兼容)
   *  · 落 AuditLog `runtime_config.tools_changed` · metadata.targetUserId=...
   */
  async patchRuntimeTools(admin: CurrentUser, targetId: string, allowedTools: string[]) {
    if (admin.systemRole !== 'admin') throw new ForbiddenException('admin only');
    const target = await this.prisma.user.findFirst({
      where: { id: targetId, tenantId: admin.tenantId },
    });
    if (!target) throw new NotFoundException(`user ${targetId} not found`);

    const before = await this.prisma.runtimeConfig.findUnique({
      where: { tenantId_userId: { tenantId: admin.tenantId, userId: targetId } },
    });

    const updated = await this.prisma.runtimeConfig.upsert({
      where: { tenantId_userId: { tenantId: admin.tenantId, userId: targetId } },
      update: { allowedTools, updatedAt: new Date() },
      create: {
        tenantId: admin.tenantId,
        userId: targetId,
        allowedTools,
        disabledTools: [],
        workspaceRoot: '',
        sessionRoot: '',
      },
    });

    const dangerous = allowedTools.includes('bash') || allowedTools.includes('write') || allowedTools.includes('edit');
    await this.prisma.auditLog.create({
      data: {
        tenantId: admin.tenantId,
        userId: admin.id,
        action: 'runtime_config.tools_changed',
        targetType: 'User',
        targetId,
        before: { allowedTools: before?.allowedTools ?? [] },
        after: { allowedTools: updated.allowedTools },
        metadata: { targetUserId: targetId, dangerous },
      },
    });

    return {
      userId: targetId,
      allowedTools: updated.allowedTools,
    };
  }
}
