import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import {
  MEMORY_CATEGORIES,
  MEMORY_CONTENT_MAX_LENGTH,
  MEMORY_TITLE_MAX_LENGTH,
  MEMORY_WEIGHT_MAX,
  MEMORY_WEIGHT_MIN,
} from '@efy/shared';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { MemoriesService } from './memories.service';

const TitleField = z.string().min(1).max(MEMORY_TITLE_MAX_LENGTH);
const ContentField = z.string().min(1).max(MEMORY_CONTENT_MAX_LENGTH);
const CategoryField = z.enum(MEMORY_CATEGORIES);
const WeightField = z.number().int().min(MEMORY_WEIGHT_MIN).max(MEMORY_WEIGHT_MAX);

/**
 * v0.2 M13 PR5 · scope 开放 'workspace' | 'tenant':
 *  - workspace · workspaceId 必填 · 共享/个人由 personal 标控制
 *  - tenant · 跨 workspace 共享 · 仅 admin systemRole 可发布(红线 36' · service 内校验)
 */
const CreateSchema = z.discriminatedUnion('scope', [
  z
    .object({
      scope: z.literal('workspace'),
      workspaceId: z.string().min(1),
      personal: z.boolean().optional(),
      category: CategoryField.optional(),
      title: TitleField,
      content: ContentField,
      weight: WeightField.optional(),
      enabled: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      scope: z.literal('tenant'),
      category: CategoryField.optional(),
      title: TitleField,
      content: ContentField,
      weight: WeightField.optional(),
      enabled: z.boolean().optional(),
    })
    .strict(),
]);

const PatchSchema = z
  .object({
    category: CategoryField.optional(),
    title: TitleField.optional(),
    content: ContentField.optional(),
    weight: WeightField.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

const ListQuerySchema = z
  .object({
    workspaceId: z.string().min(1).optional(),
    view: z.enum(['shared', 'personal']).optional(),
    kind: z.enum(['manual', 'auto']).optional(),
    category: CategoryField.optional(),
    archived: z.enum(['1', 'true']).optional(),
  })
  .strict();

@Controller('api/memories')
export class MemoriesController {
  constructor(private readonly svc: MemoriesService) {}

  @Get()
  list(@CurrentUser() user: CurrentUserType, @Query() query: unknown) {
    const parsed = ListQuerySchema.safeParse(query ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { workspaceId, view, kind, category, archived } = parsed.data;
    return this.svc.list(user, {
      workspaceId,
      view,
      kind,
      category,
      archived: !!archived,
    });
  }

  @Post()
  async create(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const parsed = CreateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.create(user, parsed.data);
  }

  @Patch(':id')
  async patch(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = PatchSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.patch(user, id, parsed.data);
  }

  @Delete(':id')
  @HttpCode(204)
  async delete(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    await this.svc.softDelete(user, id);
  }

  @Post(':id/restore')
  restore(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.restore(user, id);
  }

  @Delete(':id/purge')
  @HttpCode(204)
  async purge(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    await this.svc.purge(user, id);
  }
}

const AdminListQuerySchema = z
  .object({
    workspaceId: z.string().min(1).optional(),
    archived: z.enum(['1', 'true']).optional(),
  })
  .strict();

@Controller('api/admin/memories')
export class AdminMemoriesController {
  constructor(private readonly svc: MemoriesService) {}

  @Get()
  list(@CurrentUser() user: CurrentUserType, @Query() query: unknown) {
    const parsed = AdminListQuerySchema.safeParse(query ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { workspaceId, archived } = parsed.data;
    return this.svc.adminList(user, { workspaceId, archived: !!archived });
  }
}
