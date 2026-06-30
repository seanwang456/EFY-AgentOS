import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CurrentUser } from '../auth/current-user.decorator';
import { AdminGuard } from '../auth/admin.guard';
import { InvitationsService } from './invitations.service';
import type { CurrentUser as CurrentUserType } from '../auth/types';

const EmailString = z.string().min(3).max(254).regex(/^[^\s@]+@[^\s@]+$/, 'invalid email');

const CreateInvitationSchema = z
  .object({
    email: EmailString,
    systemRole: z.enum(['admin', 'member']).optional(),
    workspaceId: z.string().min(1).optional(),
    workspaceRole: z.enum(['owner', 'member', 'viewer']).optional(),
  })
  .strict();

@Controller('api/admin/invitations')
@UseGuards(AdminGuard)
export class InvitationsController {
  constructor(private readonly svc: InvitationsService) {}

  @Post()
  async create(
    @CurrentUser() user: CurrentUserType,
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ) {
    const parsed = CreateInvitationSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    // fastify trustProxy 已开(M11 PR1)· 这里 protocol/hostname 自动跟随 X-Forwarded-Proto/Host
    // 公网访问(cloudflare tunnel)→ https://<域名>· 本机直连 → http://localhost:3001
    // 注意:本机经 vite proxy(:3000 → :3001)changeOrigin:true 会重写 Host 为 localhost:3001 ·
    // 所以 web 端在 :3000 发邀请,后端看到的还是 localhost:3001 · 实际公网走 cloudflare 才是真域名
    const origin = `${req.protocol}://${req.hostname}`;
    return this.svc.create(user, parsed.data, origin);
  }

  @Get()
  list(@CurrentUser() user: CurrentUserType) {
    return this.svc.list(user);
  }

  @Post(':id/revoke')
  revoke(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.revoke(user, id);
  }
}
