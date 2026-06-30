/**
 * docs/15-scheduler.md §2.4 · scheduler worker entrypoint
 *
 * - 独立进程,NestJS createApplicationContext(无 HTTP server)
 * - dev:`pnpm --filter @efy/api run scheduler` (node --watch)
 * - prod:与 API 进程平行的 systemd / pm2 单元
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { SchedulerWorkerModule } from './scheduler-worker.module';
import { SchedulerWorker } from './scheduler-worker';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(SchedulerWorkerModule, {
    logger: ['log', 'warn', 'error', 'debug'],
  });
  const worker = app.get(SchedulerWorker);
  await worker.start();

  const shutdown = async (signal: string) => {
    Logger.log(`[scheduler] ${signal} received, shutting down`, 'Bootstrap');
    try {
      await worker.close();
      await app.close();
    } catch (err) {
      Logger.error(`shutdown error: ${(err as Error).message}`, 'Bootstrap');
    }
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  Logger.log('[scheduler] ready', 'Bootstrap');
}

bootstrap().catch((err) => {
  console.error('[scheduler] bootstrap failed', err);
  process.exit(1);
});
