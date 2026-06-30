import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { CurrentUser, WorkspaceRole } from './types';

export type AccessRole = WorkspaceRole | 'admin';

export interface WorkspaceAccessRequest extends FastifyRequest {
  user?: CurrentUser;
  workspaceAccess?: { workspaceId: string; role: AccessRole };
}

/**
 * NestJS Guard:校验当前 user 对请求中携带的 workspaceId 有 membership(或 systemRole=admin)。
 *
 * PR1 阶段:仅供 GET /api/workspaces/:id/(tree|storage-usage) 显式接入,负责把命中角色挂到
 *           req.workspaceAccess,后续 controller / service 直接读;不在此阶段拦截 viewer 写
 *           — 那个由 PR2 加 read-only 白名单后接到全部 write API。
 *
 * 解析顺序:URL `:id` > query.workspaceId > body.workspaceId。三处都没有 → 直接放行(让
 *           controller 自己处理无 workspaceId 的情况,例如 list 接口)。
 */
@Injectable()
export class WorkspaceAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<WorkspaceAccessRequest>();
    const user = req.user;
    if (!user) throw new ForbiddenException('no current user');

    const workspaceId = this.extractWorkspaceId(req);
    if (!workspaceId) return true;

    const role = this.resolveRole(user, workspaceId);
    if (!role) throw new ForbiddenException(`no access to workspace ${workspaceId}`);

    req.workspaceAccess = { workspaceId, role };
    return true;
  }

  private extractWorkspaceId(req: WorkspaceAccessRequest): string | undefined {
    const params = (req.params ?? {}) as Record<string, string | undefined>;
    if (params.id && typeof params.id === 'string') return params.id;
    if (params.workspaceId && typeof params.workspaceId === 'string') return params.workspaceId;

    const query = (req.query ?? {}) as Record<string, unknown>;
    if (typeof query.workspaceId === 'string') return query.workspaceId;

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.workspaceId === 'string') return body.workspaceId;

    return undefined;
  }

  private resolveRole(user: CurrentUser, workspaceId: string): AccessRole | null {
    if (user.systemRole === 'admin') return 'admin';
    const m = user.workspaces.find((w) => w.id === workspaceId);
    return m ? m.role : null;
  }
}
