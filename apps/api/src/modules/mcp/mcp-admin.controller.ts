/**
 * docs/v0.2/23-mcp-bridge.md §5.1 + §6.1 · v0.2.2 M15 PR1
 *
 * /api/admin/mcp-servers · admin only · 4 端点:
 *   GET    · list
 *   POST   · create
 *   PATCH  · /:id update
 *   DELETE · /:id remove
 */
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { AdminGuard } from '../auth/admin.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { McpConfigService } from './mcp-config.service';
import type { CreateMcpServerDto, PatchMcpServerDto } from './types';

const TransportEnum = z.enum(['stdio', 'sse']);
const StatusEnum = z.enum(['active', 'disabled']);

const TransportRefine = (
  v: { transport?: 'stdio' | 'sse'; command?: string; url?: string },
): boolean => {
  if (v.transport === 'stdio') return !!v.command;
  if (v.transport === 'sse') return !!v.url;
  return v.transport === undefined; // patch 时 transport 未变 · 不校验 command/url
};

const CreateMcpServerSchema = z
  .object({
    name: z.string().min(1).max(50),
    slug: z.string().regex(/^[a-z0-9-]+$/).min(1).max(30),
    transport: TransportEnum,
    command: z.string().min(1).max(200).optional(),
    args: z.array(z.string().max(200)).max(20).optional(),
    url: z.string().url().max(500).optional(),
    envVars: z.record(z.string().max(100), z.string().max(2000)).optional(),
    enabledTools: z.array(z.string().min(1).max(100)).max(50).optional(),
  })
  .strict()
  .refine(TransportRefine, {
    message: 'transport=stdio requires command, transport=sse requires url',
  });

const PatchMcpServerSchema = z
  .object({
    name: z.string().min(1).max(50).optional(),
    slug: z.string().regex(/^[a-z0-9-]+$/).min(1).max(30).optional(),
    transport: TransportEnum.optional(),
    command: z.string().min(1).max(200).optional(),
    args: z.array(z.string().max(200)).max(20).optional(),
    url: z.string().url().max(500).optional(),
    envVars: z.record(z.string().max(100), z.string().max(2000)).optional(),
    enabledTools: z.array(z.string().min(1).max(100)).max(50).optional(),
    status: StatusEnum.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, {
    message: 'at least one field is required',
  })
  .refine(TransportRefine, {
    message: 'when transport changes, command/url must match new transport',
  });

@Controller('api/admin/mcp-servers')
@UseGuards(AdminGuard)
export class McpAdminController {
  constructor(private readonly svc: McpConfigService) {}

  @Get()
  list(@CurrentUser() user: CurrentUserType) {
    return this.svc.list(user);
  }

  @Post()
  async create(
    @CurrentUser() user: CurrentUserType,
    @Body() body: unknown,
  ) {
    const parsed = CreateMcpServerSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.svc.create(user, parsed.data as CreateMcpServerDto);
  }

  @Patch(':id')
  async patch(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = PatchMcpServerSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.svc.patch(user, id, parsed.data as PatchMcpServerDto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
  ) {
    await this.svc.delete(user, id);
  }

  /**
   * PR2 · 拉 server 暴露的 tool list(命中 5min 缓存 · 未连接则懒启动 + 3 次重试)
   * admin UI 用于:
   *  - 创建 server 后查"它有哪些 tool"
   *  - PR4 白名单 UI 渲染 checkbox 列表
   */
  @Get(':id/tools')
  async tools(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
  ) {
    return this.svc.listToolsForServer(user, id);
  }

  /**
   * PR2 · 强制重连 · admin 改了 envVars / command 后用此触发连接刷新。
   * AuditLog 落 mcp.server.refreshed。
   */
  @Post(':id/refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
  ) {
    return this.svc.refreshServerConnection(user, id);
  }
}
