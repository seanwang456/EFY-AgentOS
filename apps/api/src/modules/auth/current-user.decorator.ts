import { createParamDecorator, type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { CurrentUser as CurrentUserType } from './types';

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): CurrentUserType => {
    const req = ctx.switchToHttp().getRequest<{ user?: CurrentUserType }>();
    if (!req.user) {
      throw new UnauthorizedException('No current user attached to request');
    }
    return req.user;
  },
);
