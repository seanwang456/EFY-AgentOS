import { Module } from '@nestjs/common';
import { SchedulerController, ExecutionsController } from './scheduler.controller';
import { SchedulerService } from './scheduler.service';
import { ConversationsModule } from '../conversations/conversations.module';
import { FilesModule } from '../files/files.module';

/**
 * docs/15-scheduler.md · ScheduledTask CRUD
 *
 * - PR1:仅 DB + API,无 worker。`/api/tasks/:id/run-now` 写 placeholder TaskExecution。
 * - PR2:加 BullMQ Queue 注入,`runNow` 改 `queue.add(immediate)`;独立 worker entrypoint。
 * - PR3:worker handleJob 真实触发 Pi。
 * - Inline run-now(hotfix):前端发起的 ▶ 立即执行直接复用用户 sendMessage 通路,
 *   不走 worker —— ConversationsService 注入用来 create conv + render prompt。
 * - v0.2.1 M17 PR2:DB → 文件反写 · FilesModule 提供 EfyResourceService / EfyResourceTrashService。
 */
@Module({
  imports: [ConversationsModule, FilesModule],
  controllers: [SchedulerController, ExecutionsController],
  providers: [SchedulerService],
  exports: [SchedulerService],
})
export class SchedulerModule {}
