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
  CONVERSATION_MODES,
  PROMPT_TEMPLATE_MAX_LENGTH,
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_MAX_CONCURRENCY,
  TASK_MAX_RETRY,
  TASK_NAME_MAX_LENGTH,
  THINKING_LEVELS,
  TASK_EXECUTION_STATUSES,
} from '@efy/shared';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { SchedulerService } from './scheduler.service';

const NameField = z.string().min(1).max(TASK_NAME_MAX_LENGTH);
const DescField = z.string().max(TASK_DESCRIPTION_MAX_LENGTH);
const PromptField = z.string().min(1).max(PROMPT_TEMPLATE_MAX_LENGTH);
const ModeField = z.enum(CONVERSATION_MODES);
const ThinkingField = z.enum(THINKING_LEVELS);
const ConcurrencyField = z.number().int().min(1).max(TASK_MAX_CONCURRENCY);
const RetryField = z.number().int().min(0).max(TASK_MAX_RETRY);
const CronField = z.string().min(1).max(120);
const TimezoneField = z.string().min(1).max(80);
/** ISO 字符串(`new Date(s)` 解析);service 内再做范围校验 */
const ScheduledAtField = z.string().min(10);

const CreateSchema = z
  .object({
    workspaceId: z.string().min(1),
    name: NameField,
    description: DescField.optional(),
    cronExpression: CronField,
    scheduledAt: ScheduledAtField.optional().nullable(),
    promptTemplate: PromptField,
    conversationMode: ModeField,
    continueConvId: z.string().min(1).optional().nullable(),
    thinkingLevel: ThinkingField.optional(),
    timezone: TimezoneField.optional(),
    enabled: z.boolean().optional(),
    maxConcurrency: ConcurrencyField.optional(),
    retryAttempts: RetryField.optional(),
    autoArchiveAfterRun: z.boolean().optional(),
  })
  .strict();

const PatchSchema = z
  .object({
    name: NameField.optional(),
    description: DescField.nullable().optional(),
    cronExpression: CronField.optional(),
    scheduledAt: ScheduledAtField.nullable().optional(),
    promptTemplate: PromptField.optional(),
    conversationMode: ModeField.optional(),
    continueConvId: z.string().min(1).nullable().optional(),
    thinkingLevel: ThinkingField.optional(),
    timezone: TimezoneField.optional(),
    enabled: z.boolean().optional(),
    maxConcurrency: ConcurrencyField.optional(),
    retryAttempts: RetryField.optional(),
    autoArchiveAfterRun: z.boolean().optional(),
  })
  .strict();

const ToggleSchema = z.object({ enabled: z.boolean() }).strict();

const ListQuerySchema = z
  .object({
    workspaceId: z.string().min(1).optional(),
    enabled: z.enum(['1', '0', 'true', 'false']).optional(),
  })
  .strict();

const ExecutionsQuerySchema = z
  .object({
    status: z.enum(TASK_EXECUTION_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

@Controller('api/tasks')
export class SchedulerController {
  constructor(private readonly svc: SchedulerService) {}

  @Get()
  list(@CurrentUser() user: CurrentUserType, @Query() query: unknown) {
    const parsed = ListQuerySchema.safeParse(query ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { workspaceId, enabled } = parsed.data;
    return this.svc.list(user, {
      workspaceId,
      enabled: enabled === undefined ? undefined : enabled === '1' || enabled === 'true',
    });
  }

  @Get(':id')
  getById(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.getById(user, id);
  }

  @Post()
  async create(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const parsed = CreateSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const data = parsed.data;
    return this.svc.create(user, {
      ...data,
      description: data.description ?? undefined,
      scheduledAt: data.scheduledAt ?? undefined,
      continueConvId: data.continueConvId ?? undefined,
    });
  }

  @Patch(':id')
  async patch(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = PatchSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const data = parsed.data;
    return this.svc.patch(user, id, {
      ...data,
      description: data.description === null ? '' : data.description,
      scheduledAt: data.scheduledAt === null ? undefined : data.scheduledAt,
      continueConvId: data.continueConvId === null ? undefined : data.continueConvId,
    });
  }

  @Delete(':id')
  @HttpCode(204)
  async delete(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    await this.svc.softDelete(user, id);
  }

  @Post(':id/toggle')
  toggle(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = ToggleSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.toggle(user, id, parsed.data.enabled);
  }

  @Post(':id/run-now')
  runNow(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const raw = (body ?? {}) as { inline?: unknown };
    const inline = raw.inline === true;
    return this.svc.runNow(user, id, { inline });
  }

  @Get(':id/executions')
  listExecutions(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Query() query: unknown,
  ) {
    const parsed = ExecutionsQuerySchema.safeParse(query ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.listExecutions(user, id, parsed.data);
  }
}

@Controller('api/executions')
export class ExecutionsController {
  constructor(private readonly svc: SchedulerService) {}

  @Get(':id')
  getById(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.getExecution(user, id);
  }
}
