import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../db/prisma.service';
import { sha256Hex } from '../auth/auth.service';
import { env } from '../../config/env';
import type { CurrentUser } from '../auth/types';

export interface CreateInvitationDto {
  email: string;
  systemRole?: 'admin' | 'member';
  workspaceId?: string;
  workspaceRole?: 'owner' | 'member' | 'viewer';
}

export interface InvitationListItem {
  id: string;
  email: string;
  systemRole: string;
  workspaceId: string | null;
  workspaceRole: string | null;
  workspaceName: string | null;
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  inviterName: string;
}

@Injectable()
export class InvitationsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 创建邀请。
   * @param origin 邀请链接 base url(`https://<host>`)· 通常 controller 从 X-Forwarded-Proto + Host 拿(trustProxy)·
   *               缺失时 fallback env.webUrl(dev 本地或 prod 环境变量配置)
   */
  async create(admin: CurrentUser, input: CreateInvitationDto, origin?: string) {
    if (admin.systemRole !== 'admin') {
      throw new ForbiddenException('admin only');
    }
    const systemRole = input.systemRole ?? 'member';
    if (systemRole !== 'admin' && systemRole !== 'member') {
      throw new BadRequestException('systemRole must be admin or member');
    }
    if (input.workspaceId && !input.workspaceRole) {
      throw new BadRequestException('workspaceRole is required when workspaceId is given');
    }
    if (input.workspaceRole && !input.workspaceId) {
      throw new BadRequestException('workspaceId is required when workspaceRole is given');
    }
    if (
      input.workspaceRole &&
      !['owner', 'member', 'viewer'].includes(input.workspaceRole)
    ) {
      throw new BadRequestException('workspaceRole must be owner/member/viewer');
    }

    // 同 tenant 内不可重复邀请已注册用户
    const existing = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (existing && existing.tenantId === admin.tenantId) {
      throw new ConflictException('email already registered in this tenant');
    }
    if (existing && existing.tenantId !== admin.tenantId) {
      throw new ConflictException('email already registered in another tenant');
    }

    // workspace 必须在同 tenant
    if (input.workspaceId) {
      const ws = await this.prisma.workspace.findFirst({
        where: { id: input.workspaceId, tenantId: admin.tenantId },
        select: { id: true },
      });
      if (!ws) throw new NotFoundException(`workspace ${input.workspaceId} not found`);
    }

    const token = randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(token);
    const expiresAt = new Date(Date.now() + env.invitationTtlDays * 86400_000);

    const inv = await this.prisma.invitation.create({
      data: {
        tenantId: admin.tenantId,
        email: input.email,
        inviterUserId: admin.id,
        tokenHash,
        systemRole,
        workspaceId: input.workspaceId ?? null,
        workspaceRole: input.workspaceRole ?? null,
        expiresAt,
      },
    });

    await this.prisma.auditLog.create({
      data: {
        tenantId: admin.tenantId,
        userId: admin.id,
        action: 'invitation.create',
        targetType: 'Invitation',
        targetId: inv.id,
        after: {
          email: input.email,
          systemRole,
          workspaceId: input.workspaceId ?? null,
          workspaceRole: input.workspaceRole ?? null,
        },
      },
    });

    const baseUrl = (origin && /^https?:\/\//.test(origin)) ? origin : env.webUrl;
    return {
      invitationId: inv.id,
      inviteUrl: `${baseUrl}/register?token=${token}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async list(admin: CurrentUser): Promise<InvitationListItem[]> {
    if (admin.systemRole !== 'admin') {
      throw new ForbiddenException('admin only');
    }
    const rows = await this.prisma.invitation.findMany({
      where: { tenantId: admin.tenantId },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        inviter: { select: { name: true } },
      },
    });

    // 一次性 load 涉及到的 workspace name
    const wsIds = Array.from(
      new Set(rows.map((r) => r.workspaceId).filter((x): x is string => !!x)),
    );
    const wsMap = new Map<string, string>();
    if (wsIds.length > 0) {
      const wsRows = await this.prisma.workspace.findMany({
        where: { id: { in: wsIds }, tenantId: admin.tenantId },
        select: { id: true, name: true },
      });
      for (const w of wsRows) wsMap.set(w.id, w.name);
    }

    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      systemRole: r.systemRole,
      workspaceId: r.workspaceId,
      workspaceRole: r.workspaceRole,
      workspaceName: r.workspaceId ? (wsMap.get(r.workspaceId) ?? null) : null,
      expiresAt: r.expiresAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
      acceptedAt: r.acceptedAt ? r.acceptedAt.toISOString() : null,
      revokedAt: r.revokedAt ? r.revokedAt.toISOString() : null,
      inviterName: r.inviter.name,
    }));
  }

  async revoke(admin: CurrentUser, invitationId: string) {
    if (admin.systemRole !== 'admin') {
      throw new ForbiddenException('admin only');
    }
    const inv = await this.prisma.invitation.findFirst({
      where: { id: invitationId, tenantId: admin.tenantId },
    });
    if (!inv) throw new NotFoundException(`invitation ${invitationId} not found`);
    if (inv.acceptedAt) throw new BadRequestException('invitation already accepted');
    if (inv.revokedAt) return { revoked: true };

    await this.prisma.invitation.update({
      where: { id: invitationId },
      data: { revokedAt: new Date() },
    });

    await this.prisma.auditLog.create({
      data: {
        tenantId: admin.tenantId,
        userId: admin.id,
        action: 'invitation.revoke',
        targetType: 'Invitation',
        targetId: invitationId,
        before: { email: inv.email },
      },
    });

    return { revoked: true };
  }
}
