import { Module, type OnApplicationShutdown } from '@nestjs/common';
import { PiProcessManager, PiRuntime, RuntimeRegistry } from '@efy/pi-runtime';
import { env } from '../../config/env';
import { RuntimeHealthService } from './runtime-health.service';
import { RuntimeController } from './runtime.controller';

@Module({
  controllers: [RuntimeController],
  providers: [
    RuntimeHealthService,
    {
      provide: PiProcessManager,
      useFactory: () => new PiProcessManager({ idleTimeoutMs: env.idleTimeoutSeconds * 1000 }),
    },
    {
      provide: PiRuntime,
      useFactory: (pool: PiProcessManager) => new PiRuntime(pool),
      inject: [PiProcessManager],
    },
    {
      provide: RuntimeRegistry,
      useFactory: (pi: PiRuntime) => {
        const registry = new RuntimeRegistry();
        registry.register(pi);
        return registry;
      },
      inject: [PiRuntime],
    },
  ],
  exports: [PiProcessManager, PiRuntime, RuntimeRegistry, RuntimeHealthService],
})
export class RuntimeModule implements OnApplicationShutdown {
  constructor(private readonly piPool: PiProcessManager) {}

  async onApplicationShutdown(): Promise<void> {
    await this.piPool.dispose();
  }
}
