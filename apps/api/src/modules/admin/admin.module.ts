import { Module } from '@nestjs/common';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { AdminFsController } from './admin-fs.controller';
import { AdminFsService } from './admin-fs.service';
import { RuntimeProcessesController } from './runtime-processes.controller';
import { RuntimeProcessesService } from './runtime-processes.service';
import { AdminGuard } from '../auth/admin.guard';

@Module({
  controllers: [
    InvitationsController,
    UsersController,
    AdminFsController,
    RuntimeProcessesController,
  ],
  providers: [
    InvitationsService,
    UsersService,
    AdminFsService,
    RuntimeProcessesService,
    AdminGuard,
  ],
})
export class AdminModule {}
