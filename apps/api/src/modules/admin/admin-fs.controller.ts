import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../auth/admin.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { AdminFsService } from './admin-fs.service';

@Controller('api/admin/fs')
@UseGuards(AdminGuard)
export class AdminFsController {
  constructor(private readonly svc: AdminFsService) {}

  /**
   * 浏览任意目录(admin only · 供 NewConversationModal 自定义路径 picker 用)。
   *  - path: 绝对路径,支持 `~` / `~/foo` 展开 home;省略 = home
   *  - showHidden=1 时显示 .开头条目
   */
  @Get('browse')
  browse(
    @CurrentUser() user: CurrentUserType,
    @Query('path') path?: string,
    @Query('showHidden') showHidden?: string,
  ) {
    return this.svc.browse(user, path ?? '~', showHidden === '1');
  }
}
