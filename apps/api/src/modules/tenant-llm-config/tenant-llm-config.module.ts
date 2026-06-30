import { Module } from '@nestjs/common';
import { AdminTenantLlmConfigController } from './tenant-llm-config.controller';
import { TenantLlmConfigService } from './tenant-llm-config.service';
import { AdminGuard } from '../auth/admin.guard';

/**
 * M9 PR4 · tenant 级 LLM 配置(供 efy-memory.ts agent_end LLM 摸要用)
 *
 * - AdminController:/api/admin/runtime-config(admin 配置,key 永远 mask)
 * - Service 还被 ExtensionController 内部用(extension 走 ExtensionTokenGuard 拉明文 key)
 */
@Module({
  controllers: [AdminTenantLlmConfigController],
  providers: [TenantLlmConfigService, AdminGuard],
  exports: [TenantLlmConfigService],
})
export class TenantLlmConfigModule {}
