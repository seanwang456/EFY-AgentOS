import { Injectable, Logger } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { statfs } from 'node:fs/promises';
import type { RuntimeHealthDto } from '@efy/shared';
import { env } from '../../config/env';
import { PiProcessManager } from '@efy/pi-runtime';

const execFileAsync = promisify(execFile);

@Injectable()
export class RuntimeHealthService {
  private readonly logger = new Logger(RuntimeHealthService.name);

  constructor(private readonly piPool: PiProcessManager) {}

  async check(): Promise<RuntimeHealthDto> {
    const checkedAt = new Date().toISOString();
    let piPath: string | null = null;
    let version: string | null = null;
    let error: string | undefined;

    try {
      const whichRes = await execFileAsync('which', [env.piBin]);
      piPath = whichRes.stdout.trim() || null;
    } catch (e) {
      error = `pi binary not found: ${(e as Error).message}`;
    }

    if (piPath) {
      try {
        // pi 0.73 把版本号写到 stderr,所以两个流都看一眼
        const verRes = await execFileAsync(env.piBin, ['--version']);
        version = verRes.stdout.trim() || verRes.stderr.trim() || null;
      } catch (e) {
        error = `pi --version failed: ${(e as Error).message}`;
      }
    }

    let fileStorageAvailableBytes: number | null = null;
    try {
      const stat = await statfs(env.runtimeRoot);
      fileStorageAvailableBytes = Number(stat.bavail) * Number(stat.bsize);
    } catch (e) {
      this.logger.warn(`statfs ${env.runtimeRoot} failed: ${(e as Error).message}`);
    }

    const dto: RuntimeHealthDto = {
      connected: piPath != null && version != null,
      piPath,
      version,
      activeSessionCount: this.piPool.activeCount,
      workspaceRoot: env.workspaceRoot,
      sessionRoot: env.piSessionRoot,
      fileStorageAvailableBytes,
      checkedAt,
    };
    if (error) dto.error = error;
    return dto;
  }
}
