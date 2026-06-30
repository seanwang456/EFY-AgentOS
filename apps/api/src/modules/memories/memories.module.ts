import { forwardRef, Module } from '@nestjs/common';
import { MemoriesController, AdminMemoriesController } from './memories.controller';
import { ExtensionController } from './extension.controller';
import { MemoriesService } from './memories.service';
import { AgentsMdSynthesizer } from './agents-md-synthesizer';
import { ExtensionTokenGuard } from './extension-token.guard';
import { MemoryProviderRegistryService } from './memory-provider-registry.service';
import { MemoryProvidersController } from './memory-providers.controller';
import { BashAuditService } from './bash-audit.service';
import { TenantLlmConfigModule } from '../tenant-llm-config/tenant-llm-config.module';
import { ConversationsModule } from '../conversations/conversations.module';
import { FilesModule } from '../files/files.module';

/**
 * docs/14-memory.md · Memory CRUD + AGENTS.md 合成 + Pi extension API
 * docs/v0.2/20-memory.md §5 · v0.2 M13 PR6 加 MemoryProviderRegistryService
 *
 * - /api/memories · 普通登录用户(workspace 共享 + 自己 personal)
 * - /api/admin/memories · admin 看全租户共享 memory(不含 personal)
 * - /api/admin/memory-providers · admin 查/改 MemoryProvider 配置(v0.2 M13 PR6 起)
 * - /api/memories/{auto,personal-systemprompt} + /api/extensions/{refresh-token,llm-config,
 *   session-search,bash-audit} · ExtensionController · 仅接 x-efy-extension-token
 *   (红线 25 · v0.2.1 M17 PR3 起 6 端点 · 删 event-context / calendar-event)
 * - imports TenantLlmConfigModule:M9 PR4 提供 ExtensionController 拉明文 LLM 配置
 * - imports ConversationsModule(forwardRef):v0.2 M13 PR3 提供 SessionSearchService
 *   给 ExtensionController · ConversationsService 复用 generateExtensionToken util
 *   不走 module 注入,因此即使 forward 也无循环。
 * - imports FilesModule:v0.2.1 M17 PR2 起提供 EfyResourceService(memory create/patch 反写 .efy/)
 */
@Module({
  imports: [TenantLlmConfigModule, forwardRef(() => ConversationsModule), FilesModule],
  controllers: [
    MemoriesController,
    AdminMemoriesController,
    ExtensionController,
    MemoryProvidersController,
  ],
  providers: [
    MemoriesService,
    AgentsMdSynthesizer,
    ExtensionTokenGuard,
    MemoryProviderRegistryService,
    BashAuditService,
  ],
  exports: [AgentsMdSynthesizer, MemoriesService, MemoryProviderRegistryService],
})
export class MemoriesModule {}
