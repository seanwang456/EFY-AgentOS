import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../auth/current-user.decorator';
import { AdminGuard } from '../auth/admin.guard';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { AuditService } from './audit.service';

const QuerySchema = z.object({
  action: z.string().max(120).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  userId: z.string().cuid().optional(),
  targetType: z.string().max(60).optional(),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(500).optional(),
});

const PatchRetentionSchema = z.object({
  auditRetentionDays: z.number().int().min(7).max(365),
});

@Controller('api/admin/audit-logs')
@UseGuards(AdminGuard)
export class AuditController {
  constructor(private readonly svc: AuditService) {}

  @Get()
  async list(@CurrentUser() user: CurrentUserType, @Query() query: unknown) {
    const parsed = QuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.query(user, parsed.data);
  }

  @Patch('retention')
  async patchRetention(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const parsed = PatchRetentionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.updateRetention(user, parsed.data.auditRetentionDays);
  }
}
