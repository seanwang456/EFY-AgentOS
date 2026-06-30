import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { FilesService, type MultipartFile } from './files.service';
import { ListQuerySchema, MkdirBodySchema, RenameBodySchema, UploadQuerySchema } from './dto';
import { CurrentUser } from '../auth/current-user.decorator';
import { WorkspaceAccessGuard } from '../auth/workspace-access.guard';
import type { CurrentUser as CurrentUserType } from '../auth/types';

/**
 * @fastify/multipart 通过 declaration merging 给 FastifyRequest 加上 isMultipart()/file() 方法,
 * 但它的 MultipartFile 类型比我们用的子集更宽,这里通过 callable 子签名解构,只取我们关心的字段。
 */
type MultipartCapable = {
  isMultipart?: () => boolean;
  file?: () => Promise<unknown>;
};

@Controller('api/files')
export class FilesController {
  constructor(private readonly svc: FilesService) {}

  /**
   * POST /api/files/upload?workspaceId=&relativePath=
   * multipart 字段 `file`,单文件。
   */
  @Post('upload')
  @UseGuards(WorkspaceAccessGuard)
  async upload(
    @CurrentUser() user: CurrentUserType,
    @Req() req: FastifyRequest,
    @Query() query: unknown,
  ) {
    const parsed = UploadQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    const mr = req as unknown as MultipartCapable;
    if (typeof mr.isMultipart !== 'function' || !mr.isMultipart()) {
      throw new BadRequestException('expected multipart/form-data');
    }
    if (typeof mr.file !== 'function') {
      throw new BadRequestException('multipart not initialized');
    }
    const part = (await mr.file()) as MultipartFile | undefined;
    if (!part) throw new BadRequestException('no file in multipart body');

    return this.svc.upload(user, parsed.data, part);
  }

  /** GET /api/files?workspaceId=&path= */
  @Get()
  @UseGuards(WorkspaceAccessGuard)
  async list(@CurrentUser() user: CurrentUserType, @Query() query: unknown) {
    const parsed = ListQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.list(user, parsed.data);
  }

  /** POST /api/files/mkdir · body { workspaceId, parentPath, name } */
  @Post('mkdir')
  async mkdir(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const parsed = MkdirBodySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.mkdir(user, parsed.data);
  }

  /** POST /api/files/rename · body { workspaceId, fromPath, toPath } */
  @Post('rename')
  async rename(@CurrentUser() user: CurrentUserType, @Body() body: unknown) {
    const parsed = RenameBodySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.rename(user, parsed.data);
  }

  /**
   * GET /api/files/trash?workspaceId= · 文件回收站列表(status='deleted')
   * 注意:在 /:id 类路由前声明,字面路径优先匹配。
   */
  @Get('trash')
  @UseGuards(WorkspaceAccessGuard)
  async listTrash(
    @CurrentUser() user: CurrentUserType,
    @Query('workspaceId') workspaceId: string,
  ) {
    if (!workspaceId) throw new BadRequestException('workspaceId is required');
    return this.svc.listTrash(user, workspaceId);
  }

  /** POST /api/files/:id/restore · 从 trash 移回 workspace,status → active */
  @Post(':id/restore')
  async restore(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.restoreFromTrash(user, id);
  }

  /** POST /api/files/:id/purge · 永久删除(rm trash 文件 + DELETE row) */
  @Post(':id/purge')
  async purge(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.purgeFromTrash(user, id);
  }

  /**
   * GET /api/files/preview-by-path?workspaceId=&path=
   * 用 (workspaceId, relativePath) 预览,适用于无 FileObject 行的文件(Pi / 终端创建)。
   * 注意:必须在 :id/preview 之前声明,否则 Nest 会把 "preview-by-path" 当作 id 匹配 :id 路由。
   */
  @Get('preview-by-path')
  @UseGuards(WorkspaceAccessGuard)
  async previewByPath(
    @CurrentUser() user: CurrentUserType,
    @Query('workspaceId') workspaceId: string,
    @Query('path') filePath: string,
    @Res() reply: FastifyReply,
  ) {
    if (!workspaceId) throw new BadRequestException('workspaceId is required');
    if (!filePath) throw new BadRequestException('path is required');
    const info = await this.svc.getForPreviewByPath(user, workspaceId, filePath);
    reply
      .header('Content-Type', info.mimeType)
      .header('Content-Disposition', 'inline')
      .header('X-Content-Type-Options', 'nosniff')
      .send(this.svc.openReadStream(info.absolutePath));
  }

  /**
   * GET /api/files/download-by-path?workspaceId=&path=
   * 单文件按相对路径下载(无需 FileObject 行)。必须在 :id/download 前声明。
   */
  @Get('download-by-path')
  @UseGuards(WorkspaceAccessGuard)
  async downloadByPath(
    @CurrentUser() user: CurrentUserType,
    @Query('workspaceId') workspaceId: string,
    @Query('path') filePath: string,
    @Res() reply: FastifyReply,
  ) {
    if (!workspaceId) throw new BadRequestException('workspaceId is required');
    if (!filePath) throw new BadRequestException('path is required');
    const info = await this.svc.getForDownloadByPath(user, workspaceId, filePath);
    const safeName = encodeURIComponent(info.name);
    reply
      .header('Content-Type', 'application/octet-stream')
      .header(
        'Content-Disposition',
        `attachment; filename="${safeName}"; filename*=UTF-8''${safeName}`,
      )
      .header('Content-Length', String(info.size))
      .send(this.svc.openReadStream(info.absolutePath));
  }

  /**
   * GET /api/files/export-zip?workspaceId=&path=
   * 把目录打包成 zip 下载。path 空 = workspace 根(整个工作空间)。
   * 跳隐藏文件(.pi 等),避免泄漏 skill 元数据。
   */
  @Get('export-zip')
  @UseGuards(WorkspaceAccessGuard)
  async exportZip(
    @CurrentUser() user: CurrentUserType,
    @Query('workspaceId') workspaceId: string,
    @Query('path') filePath: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    if (!workspaceId) throw new BadRequestException('workspaceId is required');
    const { buffer, name } = await this.svc.getForExportZip(user, workspaceId, filePath ?? '');
    const safeName = encodeURIComponent(name);
    reply
      .header('Content-Type', 'application/zip')
      .header(
        'Content-Disposition',
        `attachment; filename="${safeName}"; filename*=UTF-8''${safeName}`,
      )
      .header('Content-Length', String(buffer.length))
      .send(buffer);
  }

  /**
   * DELETE /api/files/by-path?workspaceId=&path=
   * 必须在 :id 之前声明,否则 Nest 会把 "by-path" 当作 id 匹配 :id 路由。
   */
  @Delete('by-path')
  @UseGuards(WorkspaceAccessGuard)
  async deleteByPath(
    @CurrentUser() user: CurrentUserType,
    @Query('workspaceId') workspaceId: string,
    @Query('path') filePath: string,
  ) {
    if (!workspaceId) throw new BadRequestException('workspaceId is required');
    if (!filePath) throw new BadRequestException('path is required');
    return this.svc.deleteByPath(user, workspaceId, filePath);
  }

  /** GET /api/files/:id/download */
  @Get(':id/download')
  async download(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Res() reply: FastifyReply,
  ) {
    const info = await this.svc.getForDownload(user, id);
    const safeName = encodeURIComponent(info.name);
    reply
      .header('Content-Type', 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="${safeName}"; filename*=UTF-8''${safeName}`)
      .header('Content-Length', String(Number(info.row.size)))
      .send(this.svc.openReadStream(info.absolutePath));
  }

  /** GET /api/files/:id/preview · 仅 image / text / pdf / json */
  @Get(':id/preview')
  async preview(
    @CurrentUser() user: CurrentUserType,
    @Param('id') id: string,
    @Res() reply: FastifyReply,
  ) {
    const info = await this.svc.getForPreview(user, id);
    reply
      .header('Content-Type', info.mimeType)
      .header('Content-Disposition', 'inline')
      .header('X-Content-Type-Options', 'nosniff')
      .send(this.svc.openReadStream(info.absolutePath));
  }

  /** DELETE /api/files/:id · 移到 trash/files/<YYYYMMDD>/ */
  @Delete(':id')
  async delete(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.delete(user, id);
  }
}
