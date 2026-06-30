import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_ALLOWED_TOOLS_NEW_TENANT } from '@efy/shared';
import { PrismaService } from '../db/prisma.service';
import { env } from '../../config/env';
import { LoginRateLimitService } from './login-rate-limit.service';

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

export interface LoginInput {
  email: string;
  password: string;
}
export interface RegisterInput {
  invitationToken: string;
  email: string;
  password: string;
  name: string;
}
export interface RequestContext {
  ip: string | null;
  userAgent: string | null;
}
export interface LoginResult {
  userId: string;
  sessionToken: string;
  sessionId: string;
  expiresAt: Date;
}
export interface InvitationPreview {
  email: string;
  tenantName: string;
  inviterName: string;
  expiresAt: string;
  workspaceName: string | null;
  workspaceRole: string | null;
  systemRole: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: LoginRateLimitService,
  ) {}

  async login(input: LoginInput, ctx: RequestContext): Promise<LoginResult> {
    const locked = this.rateLimit.isLocked(ctx.ip ?? '', input.email);
    if (locked > 0) {
      throw new HttpException(
        {
          message: `too many failed attempts; try again in ${Math.ceil(locked / 60_000)} min`,
          retryAfterSeconds: Math.ceil(locked / 1000),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (!user?.passwordHash) {
      this.rateLimit.recordFailure(ctx.ip ?? '', input.email);
      throw new UnauthorizedException('invalid credentials');
    }
    const ok = await bcrypt.compare(input.password, user.passwordHash);
    if (!ok) {
      const r = this.rateLimit.recordFailure(ctx.ip ?? '', input.email);
      if (r.locked) {
        throw new HttpException(
          { message: 'account temporarily locked due to too many failed attempts' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw new UnauthorizedException('invalid credentials');
    }
    if (user.status !== 'active') {
      throw new ForbiddenException('account suspended');
    }
    this.rateLimit.clear(ctx.ip ?? '', input.email);

    const session = await this.createSession(user.id, ctx);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });
    return session;
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    const tokenHash = sha256Hex(token);
    await this.prisma.authSession.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async register(input: RegisterInput, ctx: RequestContext): Promise<LoginResult> {
    if (input.password.length < 8 || input.password.length > 128) {
      throw new BadRequestException('password length must be 8-128');
    }
    const tokenHash = sha256Hex(input.invitationToken);
    const inv = await this.prisma.invitation.findFirst({
      where: {
        tokenHash,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      include: { tenant: { select: { id: true, name: true, slug: true } } },
    });
    if (!inv) throw new BadRequestException('invitation invalid, expired, revoked, or already used');
    if (inv.email.toLowerCase() !== input.email.toLowerCase()) {
      throw new BadRequestException('email does not match invitation');
    }

    const existing = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (existing) throw new ConflictException('email already registered');

    const passwordHash = await bcrypt.hash(input.password, env.bcryptCost);

    // 没邀请 workspace → 注册时自动给新用户创建 private workspace + RuntimeConfig + 目录,
    // 与 init-tenant 给 admin 创建的逻辑一致。这保证每个用户登录后都能立刻发对话。
    const needBaseline = !inv.workspaceId;
    const tenantSlug = inv.tenant.slug;
    const userSlug = input.email.replace(/[^a-zA-Z0-9_-]/g, '_');
    const baselineWorkspaceRoot = path.join(
      env.workspaceRoot,
      tenantSlug,
      'users',
      userSlug,
      'private',
    );
    const baselineSessionDir = path.join(env.piSessionRoot, userSlug);

    // 事务:创建 user + membership(若邀请带 workspaceId 用邀请的;否则用 baseline)+ 标记邀请 accepted
    const user = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: {
          tenantId: inv.tenantId,
          email: input.email,
          name: input.name,
          passwordHash,
          systemRole: inv.systemRole,
          status: 'active',
        },
      });
      if (inv.workspaceId && inv.workspaceRole) {
        await tx.workspaceMembership.create({
          data: {
            userId: u.id,
            workspaceId: inv.workspaceId,
            role: inv.workspaceRole,
          },
        });
      } else {
        // 创建用户私有 workspace + owner membership + RuntimeConfig
        const ws = await tx.workspace.create({
          data: {
            tenantId: u.tenantId,
            userId: u.id,
            name: 'private',
            type: 'private',
            scope: 'user',
            rootPath: baselineWorkspaceRoot,
          },
        });
        await tx.workspaceMembership.create({
          data: { userId: u.id, workspaceId: ws.id, role: 'owner' },
        });
        // v0.2 M12 PR4 起 · 新用户默认含 bash(沙箱 efy-bash-guard 保护 · 与 init-tenant 一致)
        await tx.runtimeConfig.create({
          data: {
            tenantId: u.tenantId,
            userId: u.id,
            workspaceRoot: baselineWorkspaceRoot,
            sessionRoot: baselineSessionDir,
            allowedTools: [...DEFAULT_ALLOWED_TOOLS_NEW_TENANT],
            disabledTools: [],
          },
        });
      }
      await tx.invitation.update({
        where: { id: inv.id },
        data: { acceptedAt: new Date(), acceptedByUserId: u.id },
      });
      await tx.auditLog.create({
        data: {
          tenantId: inv.tenantId,
          userId: u.id,
          action: 'user.register',
          targetType: 'User',
          targetId: u.id,
          after: {
            invitationId: inv.id,
            email: input.email,
            name: input.name,
            workspaceFromInvitation: !!inv.workspaceId,
          },
        },
      });
      return u;
    });

    // 真实创建本地目录(transaction 外,fs 操作不可回滚但幂等)
    if (needBaseline) {
      try {
        await mkdir(baselineWorkspaceRoot, { recursive: true });
        await mkdir(path.join(baselineWorkspaceRoot, 'files'), { recursive: true });
        await mkdir(path.join(baselineWorkspaceRoot, 'scratch'), { recursive: true });
        await mkdir(baselineSessionDir, { recursive: true });
        // v0.2 M14 PR-A · 给新 workspace 挂 _shared / _collab 软链接(对齐 init-tenant)
        const tenantSharedRoot = path.join(env.runtimeRoot, 'tenant-shared', tenantSlug);
        const sharedTargets: Record<string, string> = {
          _shared: path.join(tenantSharedRoot, 'readonly'),
          _collab: path.join(tenantSharedRoot, 'collab'),
        };
        for (const [name, target] of Object.entries(sharedTargets)) {
          const link = path.join(baselineWorkspaceRoot, name);
          if (existsSync(link)) continue; // 幂等
          await symlink(target, link, 'dir').catch((err) => {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === 'EEXIST') return;
            this.logger.warn(
              `register: symlink ${link} → ${target} failed: ${(err as Error).message}`,
            );
          });
        }
      } catch (err) {
        this.logger.error(
          `register: mkdir baseline failed for ${user.email}: ${(err as Error).message}`,
        );
        // 不抛 — DB 已经创建,目录可在首次使用时再 ensure
      }
    }

    const session = await this.createSession(user.id, ctx);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });
    return session;
  }

  async getInvitationPreview(token: string): Promise<InvitationPreview> {
    const tokenHash = sha256Hex(token);
    const inv = await this.prisma.invitation.findFirst({
      where: { tokenHash },
      include: {
        tenant: { select: { name: true } },
        inviter: { select: { name: true } },
      },
    });
    if (!inv) throw new BadRequestException('invitation not found');
    if (inv.revokedAt) throw new BadRequestException('invitation revoked');
    if (inv.acceptedAt) throw new BadRequestException('invitation already used');
    if (inv.expiresAt < new Date()) throw new BadRequestException('invitation expired');

    let workspaceName: string | null = null;
    if (inv.workspaceId) {
      // M6 准备 §1:邀请所在 tenant 内查 workspace
      const ws = await this.prisma.workspace.findFirst({
        where: { id: inv.workspaceId, tenantId: inv.tenantId },
        select: { name: true },
      });
      workspaceName = ws?.name ?? null;
    }

    return {
      email: inv.email,
      tenantName: inv.tenant.name,
      inviterName: inv.inviter.name,
      expiresAt: inv.expiresAt.toISOString(),
      workspaceName,
      workspaceRole: inv.workspaceRole,
      systemRole: inv.systemRole,
    };
  }

  /* ---------- 内部 ---------- */

  private async createSession(userId: string, ctx: RequestContext): Promise<LoginResult> {
    const token = generateToken();
    const tokenHash = sha256Hex(token);
    const expiresAt = new Date(Date.now() + env.sessionTtlDays * 86400_000);
    const session = await this.prisma.authSession.create({
      data: {
        userId,
        tokenHash,
        userAgent: ctx.userAgent,
        ipAddress: ctx.ip,
        expiresAt,
      },
    });
    return { userId, sessionToken: token, sessionId: session.id, expiresAt };
  }
}
