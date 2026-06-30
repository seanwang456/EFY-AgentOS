/**
 * docs/v0.2/21-collaboration.md §4.4 · v0.2.2 M14 PR5
 *
 * GET /api/admin/runtime/processes
 * Admin 看本租户当前活跃 Pi 进程(含 sub-agent 父子树)· PR6 进程监控面板用。
 */
import { Controller, Get, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../auth/admin.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import {
  RuntimeProcessesService,
  type RuntimeProcessNode,
} from './runtime-processes.service';

@Controller('api/admin/runtime')
@UseGuards(AdminGuard)
export class RuntimeProcessesController {
  constructor(private readonly svc: RuntimeProcessesService) {}

  @Get('processes')
  list(@CurrentUser() user: CurrentUserType): Promise<RuntimeProcessNode[]> {
    return this.svc.listForAdmin(user);
  }
}
