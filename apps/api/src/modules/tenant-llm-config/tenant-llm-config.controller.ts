import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '../auth/current-user.decorator';
import { AdminGuard } from '../auth/admin.guard';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { TenantLlmConfigService } from './tenant-llm-config.service';

const PatchSchema = z
  .object({
    llmBaseUrl: z.string().min(1).max(500).nullable().optional(),
    llmModel: z.string().min(1).max(200).nullable().optional(),
    llmApiKey: z.string().min(1).max(500).nullable().optional(),
    /** M10.5 · Tavily Search API key · 同 llmApiKey 语义 */
    tavilyApiKey: z.string().min(1).max(500).nullable().optional(),
  })
  .strict();

@Controller('api/admin/runtime-config')
@UseGuards(AdminGuard)
export class AdminTenantLlmConfigController {
  constructor(private readonly svc: TenantLlmConfigService) {}

  @Get()
  get(@CurrentUser() user: CurrentUserType) {
    return this.svc.getForAdmin(user);
  }

  @Patch()
  patch(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const parsed = PatchSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.update(user, parsed.data);
  }
}
