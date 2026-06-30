import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from './current-user.decorator';
import { PrismaService } from '../db/prisma.service';
import type { CurrentUser as CurrentUserType } from './types';

@Controller('api')
export class MeController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('me')
  async me(@CurrentUser() user: CurrentUserType) {
    // tenantSlug 在 CurrentUserGuard 已注入;tenantName 还需要查一次
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
      select: { name: true },
    });
    return {
      id: user.id,
      tenantId: user.tenantId,
      tenantName: tenant?.name ?? null,
      tenantSlug: user.tenantSlug,
      email: user.email,
      name: user.name,
      role: user.role,
      systemRole: user.systemRole,
      workspaces: user.workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        rootPath: w.rootPath,
        scope: w.scope,
        role: w.role,
      })),
      session: user.session, // { id, expiresAt } 或 null(dev-bypass)
    };
  }
}
