import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { PrismaService } from '../db/prisma.service';
import { env } from '../../config/env';
import { sha256Hex } from './auth.service';
import { IS_PUBLIC_KEY } from './public.decorator';
import type { CurrentUser, SystemRole, WorkspaceRole, SessionInfo } from './types';

/**
 * 白名单 url 前缀,与 `@Public()` 装饰器互补:即使 controller 通过路径直接命中
 * 也跳过鉴权(例如 /api/health)。
 */
const PUBLIC_URL_PREFIXES: ReadonlyArray<string> = [
  '/api/health',
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/logout',
  '/api/auth/invitations/', // /api/auth/invitations/:token/preview
];

interface UserSelectShape {
  id: string;
  tenantId: string;
  email: string;
  name: string;
  role: string;
  systemRole: string;
  status: string;
  tenant: { slug: string };
  memberships: Array<{
    role: string;
    workspace: { id: string; name: string; rootPath: string; scope: string };
  }>;
}

/**
 * 全局 APP_GUARD · 鉴权入口。
 *
 * 流程:
 * 1. 白名单 url 前缀 / `@Public()` 装饰器 → 跳过
 * 2. dev-bypass(`NODE_ENV=development && EFY_DEV_AUTO_LOGIN_EMAIL`)→ 旧硬编码
 *    路径(查指定 email 的用户)。生产环境 main.ts 启动时已 assert 拒绝。
 * 3. 真实 session 流:读 `req.cookies[efy_session]` → sha256 → DB AuthSession
 *    lookup → 注入 `req.user`(失败 401 / 账号停用 403)
 */
@Injectable()
export class CurrentUserGuard implements CanActivate {
  private readonly logger = new Logger(CurrentUserGuard.name);
  /** dev-bypass 时缓存(避免每请求 DB 查默认 admin)。真实 session 流不缓存(每次 DB 查) */
  private devCached: CurrentUser | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<FastifyRequest & { user?: CurrentUser }>();

    // 1. 白名单:URL 前缀
    const url = req.url ?? '';
    if (PUBLIC_URL_PREFIXES.some((p) => url.startsWith(p))) return true;

    // 1.5 白名单:@Public 装饰器(controller / handler 级)
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    // 2. dev-bypass
    if (env.nodeEnv === 'development' && env.devAutoLoginEmail) {
      req.user = await this.loadDevBypass(env.devAutoLoginEmail);
      return true;
    }

    // 3. 真实 session 流
    const token = req.cookies?.[env.sessionCookieName];
    if (!token) throw new UnauthorizedException('not signed in');

    const tokenHash = sha256Hex(token);
    const session = await this.prisma.authSession.findFirst({
      where: {
        tokenHash,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      include: {
        user: {
          select: {
            id: true,
            tenantId: true,
            email: true,
            name: true,
            role: true,
            systemRole: true,
            status: true,
            tenant: { select: { slug: true } },
            memberships: {
              select: {
                role: true,
                workspace: { select: { id: true, name: true, rootPath: true, scope: true } },
              },
            },
          },
        },
      },
    });
    if (!session) throw new UnauthorizedException('invalid or expired session');
    if (session.user.status !== 'active') {
      throw new ForbiddenException('account suspended');
    }

    req.user = this.toCurrentUser(session.user, {
      id: session.id,
      expiresAt: session.expiresAt.toISOString(),
    });
    return true;
  }

  /** dev-bypass · 仅 development + EFY_DEV_AUTO_LOGIN_EMAIL 时调用 */
  private async loadDevBypass(email: string): Promise<CurrentUser> {
    if (this.devCached?.email === email) return this.devCached;
    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        tenantId: true,
        email: true,
        name: true,
        role: true,
        systemRole: true,
        status: true,
        tenant: { select: { slug: true } },
        memberships: {
          select: {
            role: true,
            workspace: { select: { id: true, name: true, rootPath: true, scope: true } },
          },
        },
      },
    });
    if (!user) {
      throw new UnauthorizedException(
        `dev-bypass user "${email}" not found. Run: pnpm --filter @efy/api run init-tenant`,
      );
    }
    if (user.status !== 'active') {
      throw new ForbiddenException(`dev-bypass user "${email}" suspended`);
    }
    this.devCached = this.toCurrentUser(user, null);
    return this.devCached;
  }

  private toCurrentUser(u: UserSelectShape, session: SessionInfo | null): CurrentUser {
    return {
      id: u.id,
      tenantId: u.tenantId,
      tenantSlug: u.tenant.slug,
      email: u.email,
      name: u.name,
      role: u.role,
      systemRole: u.systemRole as SystemRole,
      workspaces: u.memberships.map((m) => ({
        id: m.workspace.id,
        name: m.workspace.name,
        rootPath: m.workspace.rootPath,
        scope: m.workspace.scope,
        role: m.role as WorkspaceRole,
      })),
      session,
    };
  }

  invalidate(): void {
    this.devCached = null;
  }
}
