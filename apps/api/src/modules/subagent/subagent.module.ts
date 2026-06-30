/**
 * docs/v0.2/21-collaboration.md §4 · v0.2.2 M14 PR5
 *
 * Sub-agent extension 模块。
 * - 3 端点 spawn/status/kill 全部走 ExtensionTokenGuard(红线 25)
 * - 业务逻辑落在 ConversationsService.spawnSubagent/pollSubagentStatus/killSubagent
 *   (复用 ensurePiProcess / computeTools / archive 钩子 · 不另起 service 避免循环依赖)
 *
 * DbModule 是 @Global · ExtensionTokenGuard self-provide。
 */
import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module';
import { ExtensionTokenGuard } from '../memories/extension-token.guard';
import { SubagentExtensionController } from './subagent-extension.controller';

@Module({
  imports: [ConversationsModule],
  controllers: [SubagentExtensionController],
  providers: [ExtensionTokenGuard],
})
export class SubagentModule {}
