import { Module } from '@nestjs/common';
import { RuntimeModule } from '../runtime/runtime.module';
import { SkillsModule } from '../skills/skills.module';
import { TenantLlmConfigModule } from '../tenant-llm-config/tenant-llm-config.module';
import { AuxLlmModule } from '../aux-llm/aux-llm.module';
import { ConversationsService } from './conversations.service';
import { ConversationsController } from './conversations.controller';
import { SessionSearchService } from './session-search.service';

@Module({
  imports: [RuntimeModule, SkillsModule, TenantLlmConfigModule, AuxLlmModule],
  providers: [ConversationsService, SessionSearchService],
  controllers: [ConversationsController],
  exports: [ConversationsService, SessionSearchService],
})
export class ConversationsModule {}
