import { Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { AdminGuard } from '../auth/admin.guard';

@Module({
  controllers: [AuditController],
  providers: [AuditService, AdminGuard],
})
export class AuditModule {}
