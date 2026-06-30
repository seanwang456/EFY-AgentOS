import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { ConversationsService } from './conversations.service';
import { SessionSearchService } from './session-search.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';

const SendMessageSchema = z.object({
  content: z.string().min(1).max(50_000),
  thinkingLevel: z.enum(['off', 'low', 'medium', 'high']).optional(),
});
const CreateConversationSchema = z
  .object({
    workspaceId: z.string().min(1).max(64).optional(),
    cwdSubpath: z.string().max(512).optional(),
    customCwd: z.string().min(1).max(1024).optional(),
    title: z.string().min(1).max(200).optional(),
    thinkingLevel: z.enum(['off', 'low', 'medium', 'high']).optional(),
    /** 本会话工具白名单覆盖;空数组或不传 = 用 RuntimeConfig 默认 */
    allowedTools: z.array(z.string().min(1).max(40)).max(20).optional(),
  })
  .strict();
const ListQuerySchema = z.object({
  status: z.enum(['active', 'archived', 'deleted', 'all']).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.string().min(1).max(500).optional(),
});
const PatchConversationSchema = z.object({
  title: z.string().min(1).max(200).optional(),
});
const SearchQuerySchema = z
  .object({
    query: z.string().trim().min(1).max(200),
    daysBack: z.coerce.number().int().min(1).max(365).default(90),
    maxSessions: z.coerce.number().int().min(1).max(5).default(3),
    workspaceId: z.string().min(1).max(64).optional(),
  })
  .strict();
const BranchSchema = z
  .object({
    fromMessageId: z.string().min(1).max(64),
    title: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
const ResumeSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
const CompressSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

@Controller('api/conversations')
export class ConversationsController {
  constructor(
    private readonly svc: ConversationsService,
    private readonly searchSvc: SessionSearchService,
  ) {}

  @Get()
  list(@CurrentUser() user: CurrentUserType, @Query() query: unknown) {
    const parsed = ListQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.list(user, parsed.data);
  }

  @Post()
  create(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const raw = body ?? {};
    const parsed = CreateConversationSchema.safeParse(raw);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.create(user, parsed.data);
  }

  @Post('search')
  search(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const parsed = SearchQuerySchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.searchSvc.search(user, parsed.data);
  }

  @Get(':id')
  get(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.get(user, id);
  }

  @Patch(':id')
  patch(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = PatchConversationSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.update(user, id, parsed.data);
  }

  @Post(':id/messages')
  sendMessage(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = SendMessageSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.sendMessage(user, id, parsed.data.content, {
      thinkingLevel: parsed.data.thinkingLevel,
    });
  }

  @Post(':id/abort')
  abort(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.abort(user, id);
  }

  /**
   * Force reset · 卡死场景兜底。强 kill Pi + DB 状态 reset · 不等 abort 通路。
   * abort() 也卡时(Pi 已死或 response 永不来)用这个。
   */
  @Post(':id/reset-runtime')
  resetRuntime(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.resetRuntime(user, id);
  }

  @Post(':id/compact')
  compact(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.compact(user, id);
  }

  @Post(':id/archive')
  archive(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.archive(user, id);
  }

  @Post(':id/restore')
  restore(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.restore(user, id);
  }

  @Delete(':id')
  delete(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.delete(user, id);
  }

  /** 回收站永久删除 · 仅 status='deleted' 允许 */
  @Post(':id/purge')
  purge(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.purge(user, id);
  }

  /** v0.2 M13 PR5 · 从某 message 处分叉 · 复制截断 messages 到新 conv */
  @Post(':id/branch')
  branch(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = BranchSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.branch(user, id, parsed.data);
  }

  /** v0.2 M13 PR5 · 续接旧会话 · 复制全部 messages 到新 conv */
  @Post(':id/resume')
  resume(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = ResumeSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.resume(user, id, parsed.data);
  }

  /** v0.2 M13 PR5 · 跨 conv 压缩 · LLM 摘要父 messages 写入新 conv system message · 区别 :id/compact(Pi 内 context 压缩) */
  @Post(':id/compress')
  compress(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = CompressSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.compress(user, id, parsed.data);
  }
}
