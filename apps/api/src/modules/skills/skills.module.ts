import { Module } from '@nestjs/common';
import { SkillsController } from './skills.controller';
import { SkillsService } from './skills.service';
import { SkillsResolverService } from './skills-resolver.service';
import { AdminGuard } from '../auth/admin.guard';

/**
 * docs/13-skills.md · 系统级 + workspace 级 skill 管理。
 *
 * 端点不挂 /api/admin/* 前缀,因为 list/toggle 普通登录用户都可用;只有 /scan 单端点
 * 用 @UseGuards(AdminGuard)。
 *
 * 导出 SkillsResolverService 供 ConversationsService(M7 PR2)注入使用。
 */
@Module({
  controllers: [SkillsController],
  providers: [SkillsService, SkillsResolverService, AdminGuard],
  exports: [SkillsResolverService],
})
export class SkillsModule {}
