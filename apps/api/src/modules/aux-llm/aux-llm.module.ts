import { Module } from '@nestjs/common';
import { TenantLlmConfigModule } from '../tenant-llm-config/tenant-llm-config.module';
import { AuxLlmService } from './aux-llm.service';

@Module({
  imports: [TenantLlmConfigModule],
  providers: [AuxLlmService],
  exports: [AuxLlmService],
})
export class AuxLlmModule {}
