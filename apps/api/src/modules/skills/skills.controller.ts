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
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  SKILL_BODY_MAX_LENGTH,
  SKILL_DESCRIPTION_MAX_LENGTH,
  SKILL_NAME_MAX_LENGTH,
  SKILL_NAME_REGEX,
} from '@efy/shared';
import { CurrentUser } from '../auth/current-user.decorator';
import { AdminGuard } from '../auth/admin.guard';
import { SkillsService } from './skills.service';
import type { CurrentUser as CurrentUserType } from '../auth/types';

const NameField = z
  .string()
  .min(1)
  .max(SKILL_NAME_MAX_LENGTH)
  .regex(SKILL_NAME_REGEX, 'invalid skill name (lowercase letters/numbers/hyphen)');
const DescriptionField = z.string().min(1).max(SKILL_DESCRIPTION_MAX_LENGTH);
const BodyField = z.string().max(SKILL_BODY_MAX_LENGTH);
const AllowedToolsField = z.array(z.string().min(1).max(40)).max(20).nullable();

const CreateSchema = z
  .object({
    scope: z.enum(['system', 'workspace']),
    workspaceId: z.string().min(1).optional(),
    name: NameField,
    description: DescriptionField,
    allowedTools: AllowedToolsField.optional(),
    disableModelInvocation: z.boolean().optional(),
    body: BodyField,
  })
  .strict();

const PatchSchema = z
  .object({
    description: DescriptionField.optional(),
    allowedTools: AllowedToolsField.optional(),
    disableModelInvocation: z.boolean().optional(),
    body: BodyField.optional(),
  })
  .strict();

const ToggleSchema = z
  .object({
    scope: z.enum(['workspace', 'user']),
    workspaceId: z.string().min(1),
    enabled: z.boolean(),
  })
  .strict();

const ImportQuerySchema = z
  .object({
    scope: z.enum(['system', 'workspace']),
    workspaceId: z.string().min(1).optional(),
    name: NameField.optional(),
  })
  .strict();

/** v0.2 M14 PR-B · Skill catalog install body schema */
const CatalogInstallSchema = z
  .object({
    targetWorkspaceId: z.string().min(1),
  })
  .strict();

type MultipartCapable = {
  isMultipart?: () => boolean;
  file?: () => Promise<unknown>;
};

type IncomingMultipartFile = {
  filename: string;
  toBuffer: () => Promise<Buffer>;
};

@Controller('api/skills')
export class SkillsController {
  constructor(private readonly svc: SkillsService) {}

  @Get()
  list(@CurrentUser() user: CurrentUserType, @Query('workspaceId') workspaceId?: string) {
    return this.svc.list(user, workspaceId);
  }

  // 静态路径必须放在 /:id 类路由之前(Nest 路由匹配按声明顺序,M5 教训)

  @Get('trash')
  listTrash(@CurrentUser() user: CurrentUserType) {
    return this.svc.listTrash(user);
  }

  @Post('scan')
  @UseGuards(AdminGuard)
  scan(@CurrentUser() user: CurrentUserType) {
    return this.svc.scan(user);
  }

  // v0.2 M14 PR-B · Skill 市场端点(catalog 静态前缀 · 必须在 :id 前面)

  /** GET /api/skills/catalog · 全 user 可见(viewer 也能看 · install 时再 403)*/
  @Get('catalog')
  catalog(@CurrentUser() user: CurrentUserType) {
    return this.svc.listCatalog(user);
  }

  /** POST /api/skills/catalog/:id/install · 安装到目标 workspace */
  @Post('catalog/:id/install')
  async install(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = CatalogInstallSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.installFromCatalog(user, id, parsed.data.targetWorkspaceId);
  }

  @Post('import')
  async import(
    @CurrentUser() user: CurrentUserType,
    @Req() req: FastifyRequest,
    @Query() query: unknown,
  ) {
    const parsedQ = ImportQuerySchema.safeParse(query);
    if (!parsedQ.success) throw new BadRequestException(parsedQ.error.flatten());
    const { scope, workspaceId, name } = parsedQ.data;
    if (scope === 'workspace' && !workspaceId) {
      throw new BadRequestException('workspaceId is required when scope=workspace');
    }

    const mr = req as unknown as MultipartCapable;
    if (typeof mr.isMultipart !== 'function' || !mr.isMultipart()) {
      throw new BadRequestException('expected multipart/form-data');
    }
    if (typeof mr.file !== 'function') {
      throw new BadRequestException('multipart not initialized');
    }
    const part = (await mr.file()) as IncomingMultipartFile | undefined;
    if (!part) throw new BadRequestException('no file in multipart body');
    const buffer = await part.toBuffer();
    return this.svc.importFromUpload(user, {
      filename: part.filename,
      buffer,
      scope,
      workspaceId,
      name,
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
    await this.svc.delete(user, id);
  }

  @Post(':id/toggle')
  async toggle(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = ToggleSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.toggle(user, id, parsed.data);
  }

  @Get(':id/download')
  async download(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Query('format') format: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    if (format === 'zip') {
      const { stream, filename } = await this.svc.downloadZip(user, id);
      reply
        .header('content-type', 'application/zip')
        .header('content-disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
      return reply.send(stream);
    }
    const { content, filename } = await this.svc.downloadMd(user, id);
    reply
      .header('content-type', 'text/markdown; charset=utf-8')
      .header('content-disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
    return reply.send(content);
  }

  /** v0.2 M14 PR-B · 发布 skill 到租户库(creator / admin 可调)*/
  @Post(':id/publish')
  publish(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.publishToCatalog(user, id);
  }

  @Post(':id/restore')
  restore(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.restoreFromTrash(user, id);
  }

  @Post(':id/purge')
  @HttpCode(204)
  async purge(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    await this.svc.purgeFromTrash(user, id);
  }
}
