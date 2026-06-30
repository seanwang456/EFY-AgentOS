import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '../modules/db/db.module';
import { StreamModule } from '../modules/stream/stream.module';
import { ConversationsModule } from '../modules/conversations/conversations.module';
import { SchedulerWorker } from './scheduler-worker';
import { SchedulerPiBridge } from './scheduler-pi-bridge';

/**
 * 独立 worker 进程的 NestJS 容器(无 HTTP)。
 * `apps/api/src/scheduler/main.ts` 用 `NestFactory.createApplicationContext` 启动。
 *
 * - ConversationsService 依赖 EventBusService(StreamModule);worker 不订阅 SSE,
 *   但 Conversation 内部 publish 事件需要 EventBus 存在。
 * - SchedulerPiBridge 是 worker 的 Pi 触发桥
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DbModule,
    StreamModule,
    ConversationsModule,
  ],
  providers: [SchedulerWorker, SchedulerPiBridge],
})
export class SchedulerWorkerModule {}
