/**
 * docs/15-scheduler.md §2.2/§4 · BullMQ Queue + Worker 工厂。
 * - 共享 IORedis 连接(BullMQ 要求 maxRetriesPerRequest=null + enableReadyCheck=false)。
 * - Queue 名固定 'efy-tasks';job name 与 jobId 由 worker 控制。
 */
import { Logger } from '@nestjs/common';
import { Queue, Worker, type Processor, type JobsOptions } from 'bullmq';
import IORedis from 'ioredis';
import { env } from '../config/env';

export const TASKS_QUEUE_NAME = 'efy-tasks';

let _connection: IORedis | null = null;

export function getRedisConnection(): IORedis {
  if (_connection) return _connection;
  const url = env.redisUrl;
  _connection = new IORedis(url, {
    maxRetriesPerRequest: null, // BullMQ 要求
    enableReadyCheck: false,
  });
  _connection.on('error', (err) => {
    Logger.warn(`[bull] redis error: ${err.message}`, 'BullQueue');
  });
  _connection.on('connect', () => {
    Logger.log(`[bull] redis connected · ${url}`, 'BullQueue');
  });
  return _connection;
}

export function createTasksQueue(): Queue {
  return new Queue(TASKS_QUEUE_NAME, {
    connection: getRedisConnection(),
    defaultJobOptions: {
      removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
      removeOnFail: { age: 7 * 24 * 60 * 60, count: 1000 },
    },
  });
}

export function createTasksWorker(processor: Processor): Worker {
  return new Worker(TASKS_QUEUE_NAME, processor, {
    connection: getRedisConnection(),
    concurrency: 5,
  });
}

export type { JobsOptions };
