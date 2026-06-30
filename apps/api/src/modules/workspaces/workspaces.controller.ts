import { BadRequestException, Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { WorkspacesService } from './workspaces.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { CurrentUser as CurrentUserType } from '../auth/types';
import { WorkspaceAccessGuard } from '../auth/workspace-access.guard';

const TreeQuery = z.object({
  depth: z.coerce.number().int().min(1).max(20).optional(),
});

@Controller('api/workspaces')
export class WorkspacesController {
  constructor(private readonly svc: WorkspacesService) {}

  @Get()
  list(@CurrentUser() user: CurrentUserType) {
    return this.svc.listForUser(user);
  }

  @Get('current')
  current(@CurrentUser() user: CurrentUserType) {
    return this.svc.getCurrent(user);
  }

  @Get(':id/tree')
  @UseGuards(WorkspaceAccessGuard)
  tree(@CurrentUser() user: CurrentUserType, @Param('id') id: string, @Query() query: unknown) {
    const parsed = TreeQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.svc.getTree(user, id, parsed.data.depth ?? 3);
  }

  @Get(':id/storage-usage')
  @UseGuards(WorkspaceAccessGuard)
  storageUsage(@CurrentUser() user: CurrentUserType, @Param('id') id: string) {
    return this.svc.getStorageUsage(user, id);
  }
}
