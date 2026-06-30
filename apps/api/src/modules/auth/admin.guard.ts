import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { CurrentUser } from './types';

/**
 * `systemRole === 'admin'` 才能通过 · `/api/admin/*` 端点必带。
 *
 * 注意:必须在 CurrentUserGuard 之后执行(APP_GUARD 已注入 req.user)。
 * 在 controller 上用 `@UseGuards(AdminGuard)` 即可。
 */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ user?: CurrentUser }>();
    if (!req.user) throw new ForbiddenException('not signed in');
    if (req.user.systemRole !== 'admin') {
      throw new ForbiddenException('admin only');
    }
    return true;
  }
}
