import { Module } from '@nestjs/common';
import { IntegrationsController } from './integrations.controller';
import { TenantLlmConfigModule } from '../tenant-llm-config/tenant-llm-config.module';
import { AdminGuard } from '../auth/admin.guard';

@Module({
  imports: [TenantLlmConfigModule],
  controllers: [IntegrationsController],
  providers: [AdminGuard],
})
export class IntegrationsModule {}
