import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HealthController } from './health.controller';
import { DbModule } from './modules/db/db.module';
import { AuthModule } from './modules/auth/auth.module';
import { RuntimeModule } from './modules/runtime/runtime.module';
import { StreamModule } from './modules/stream/stream.module';
import { ConversationsModule } from './modules/conversations/conversations.module';
import { WorkspacesModule } from './modules/workspaces/workspaces.module';
import { FilesModule } from './modules/files/files.module';
import { AdminModule } from './modules/admin/admin.module';
import { SkillsModule } from './modules/skills/skills.module';
import { MemoriesModule } from './modules/memories/memories.module';
import { SchedulerModule } from './modules/scheduler/scheduler.module';
import { TenantLlmConfigModule } from './modules/tenant-llm-config/tenant-llm-config.module';
import { AuditModule } from './modules/audit/audit.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { McpModule } from './modules/mcp/mcp.module';
import { SubagentModule } from './modules/subagent/subagent.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
    }),
    DbModule,
    AuthModule,
    RuntimeModule,
    StreamModule,
    ConversationsModule,
    WorkspacesModule,
    FilesModule,
    AdminModule,
    SkillsModule,
    MemoriesModule,
    SchedulerModule,
    TenantLlmConfigModule,
    AuditModule,
    IntegrationsModule,
    McpModule,
    SubagentModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
