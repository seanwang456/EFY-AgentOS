import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../auth/current-user.decorator';
import { AdminGuard } from '../auth/admin.guard';
import { UsersService } from './users.service';
import type { CurrentUser as CurrentUserType } from '../auth/types';

const PatchUserSchema = z
  .object({
    systemRole: z.enum(['admin', 'member']).optional(),
    status: z.enum(['active', 'suspended']).optional(),
  })
  .strict()
  .refine((v) => v.systemRole !== undefined || v.status !== undefined, {
    message: 'at least one of systemRole/status is required',
  });

/** v0.2 M14 PR-B · admin 改 target user 的工具白名单 */
const ALLOWED_TOOL_VOCAB = ['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash'] as const;
const PatchUserToolsSchema = z
  .object({
    allowedTools: z.array(z.enum(ALLOWED_TOOL_VOCAB)).max(20),
  })
  .strict();

@Controller('api/admin/users')
@UseGuards(AdminGuard)
export class UsersController {
  constructor(private readonly svc: UsersService) {}

  @Get()
  list(@CurrentUser() user: CurrentUserType) {
    return this.svc.list(user);
  }

  @Patch(':id')
  async patch(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = PatchUserSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.patch(user, id, parsed.data);
  }

  /** PATCH /api/admin/users/:id/runtime-tools · admin 改 target 用户的工具白名单 */
  @Patch(':id/runtime-tools')
  async patchTools(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = PatchUserToolsSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.patchRuntimeTools(user, id, parsed.data.allowedTools);
  }
}
