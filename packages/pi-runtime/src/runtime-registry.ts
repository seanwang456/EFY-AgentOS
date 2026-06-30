import type { AgentRuntime } from './agent-runtime.interface';

/**
 * Runtime backend 注册中心 · v0.2 M16 PR1 引入。
 *
 * 在 NestJS RuntimeModule 启动时实例化 + 注册当前可用的 runtime
 * (v0.2 仅 PiRuntime),后续 M16 PR3 起 ConversationsService 通过本注册中心
 * 按名字拿 runtime,不再直接引用 PiProcessManager。
 */
export class RuntimeRegistry {
  private readonly runtimes = new Map<string, AgentRuntime>();

  register(runtime: AgentRuntime): void {
    if (this.runtimes.has(runtime.name)) {
      throw new Error(`Runtime "${runtime.name}" already registered`);
    }
    this.runtimes.set(runtime.name, runtime);
  }

  unregister(name: string): boolean {
    return this.runtimes.delete(name);
  }

  get(name: string): AgentRuntime | undefined {
    return this.runtimes.get(name);
  }

  has(name: string): boolean {
    return this.runtimes.has(name);
  }

  list(): AgentRuntime[] {
    return Array.from(this.runtimes.values());
  }

  names(): string[] {
    return Array.from(this.runtimes.keys());
  }

  /**
   * 拿默认 runtime(Pi)· v0.2 ConversationsService 切 registry 之前的过渡 API。
   * 若 'pi' 未注册即 throw — 不该发生(RuntimeModule 启动必注册)。
   */
  getDefault(): AgentRuntime {
    const pi = this.runtimes.get('pi');
    if (!pi) {
      throw new Error('No default runtime registered (expected "pi")');
    }
    return pi;
  }
}
