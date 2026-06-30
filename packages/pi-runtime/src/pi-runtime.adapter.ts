import type { PlatformAgentEvent } from '@efy/shared';
import type {
  AgentProcess,
  AgentRuntime,
  PoolEventListener,
  PoolExitListener,
  RuntimeCapabilities,
  RuntimeSpawnOptions,
} from './agent-runtime.interface';
import { PI_RUNTIME_CAPABILITIES } from './capabilities';
import type { PiRpcFrame, PiExitInfo } from './pi-rpc-client';
import type { PiProcessStatus } from './types';
import {
  PiProcessManager,
  type ManagedPiProcess,
  type PiProcessEvent,
  type PiProcessExitInfo,
} from './pi-process-manager';

type EventListener = (event: PlatformAgentEvent) => void;
type ExitListener = (info: PiExitInfo) => void;

interface ProcessBus {
  event: Set<EventListener>;
  exit: Set<ExitListener>;
}

/**
 * 单个 Pi 进程的 AgentProcess 包装 · v0.2 M16 PR2。
 *
 * 镜像 PiRpcClient public API · 事件订阅通过 PiRuntime 注入的 ProcessBus 路由
 * (PiRuntime 在 PiProcessManager 全局 'event' 监听器里按 conversationId 派发)。
 */
class PiAgentProcess implements AgentProcess {
  readonly runtime = 'pi';

  constructor(
    private readonly inner: ManagedPiProcess,
    private readonly bus: ProcessBus,
  ) {}

  get id(): string {
    return this.inner.meta.conversationId;
  }
  get conversationId(): string {
    return this.inner.meta.conversationId;
  }
  get isAlive(): boolean {
    return this.inner.client.isAlive;
  }
  get status(): PiProcessStatus {
    return this.inner.meta.status;
  }
  get pid(): number | undefined {
    return this.inner.client.pid;
  }

  send(
    message: string,
    opts: { id?: string; streamingBehavior?: 'steer' | 'followUp' } = {},
  ): void {
    this.inner.client.prompt(message, opts);
  }
  abort(id?: string): void {
    this.inner.client.abort(id);
  }
  compact(id?: string): void {
    this.inner.client.compact(id);
  }
  getState(id?: string): void {
    this.inner.client.getState(id);
  }
  getMessages(id?: string): void {
    this.inner.client.getMessages(id);
  }
  switchSession(sessionPath: string, id?: string): void {
    this.inner.client.switchSession(sessionPath, id);
  }
  setThinkingLevel(
    level: 'off' | 'low' | 'medium' | 'high',
    id?: string,
  ): void {
    this.inner.client.setThinkingLevel(level, id);
  }
  exportHtml(outputPath: string, id?: string): void {
    this.inner.client.exportHtml(outputPath, id);
  }
  awaitResponse(id: string, timeoutMs?: number): Promise<PiRpcFrame> {
    return this.inner.client.awaitResponse(id, timeoutMs);
  }

  on(event: 'event', handler: EventListener): void;
  on(event: 'exit', handler: ExitListener): void;
  on(event: 'event' | 'exit', handler: EventListener | ExitListener): void {
    if (event === 'event') this.bus.event.add(handler as EventListener);
    else this.bus.exit.add(handler as ExitListener);
  }

  off(event: 'event' | 'exit', handler: (...args: unknown[]) => void): void {
    if (event === 'event') this.bus.event.delete(handler as EventListener);
    else this.bus.exit.delete(handler as ExitListener);
  }

  kill(signal?: NodeJS.Signals): boolean {
    return this.inner.client.kill(signal);
  }
}

/**
 * Pi runtime backend · v0.2 M16 PR2。
 *
 * 包 PiProcessManager + 按 conversationId 维护单进程级 ProcessBus,
 * 把池级 'event' / 'exit' 事件派发到对应 AgentProcess 订阅者。
 *
 * v0.2 阶段一 ConversationsService 不切 registry,仍直调 piPool;PR3-4 阶段二
 * 起切到本 adapter。
 */
export class PiRuntime implements AgentRuntime {
  readonly name = 'pi';
  readonly capabilities: RuntimeCapabilities = PI_RUNTIME_CAPABILITIES;

  private readonly buses = new Map<string, ProcessBus>();

  /** Arrow class field 自动绑定 this · 抽出为 named handler 让 dispose 能 off · code-review 5.2 */
  private readonly handlePoolEvent = ({ conversationId, event }: PiProcessEvent): void => {
    const bus = this.buses.get(conversationId);
    if (!bus) return;
    for (const handler of bus.event) handler(event);
  };

  private readonly handlePoolExit = (info: PiProcessExitInfo): void => {
    const bus = this.buses.get(info.conversationId);
    if (!bus) return;
    const { conversationId: _ignored, ...exitInfo } = info;
    for (const handler of bus.exit) handler(exitInfo);
    this.buses.delete(info.conversationId);
  };

  constructor(private readonly piPool: PiProcessManager) {
    piPool.on('event', this.handlePoolEvent);
    piPool.on('exit', this.handlePoolExit);
  }

  async spawn(opts: RuntimeSpawnOptions): Promise<AgentProcess> {
    const managed = await this.piPool.spawn(opts);
    let bus = this.buses.get(opts.conversationId);
    if (!bus) {
      bus = { event: new Set(), exit: new Set() };
      this.buses.set(opts.conversationId, bus);
    }
    return new PiAgentProcess(managed, bus);
  }

  get(conversationId: string): AgentProcess | undefined {
    const managed = this.piPool.get(conversationId);
    if (!managed) return undefined;
    let bus = this.buses.get(conversationId);
    if (!bus) {
      bus = { event: new Set(), exit: new Set() };
      this.buses.set(conversationId, bus);
    }
    return new PiAgentProcess(managed, bus);
  }

  has(conversationId: string): boolean {
    return this.piPool.has(conversationId);
  }

  list(): AgentProcess[] {
    return this.piPool.list().map((managed) => {
      const id = managed.meta.conversationId;
      let bus = this.buses.get(id);
      if (!bus) {
        bus = { event: new Set(), exit: new Set() };
        this.buses.set(id, bus);
      }
      return new PiAgentProcess(managed, bus);
    });
  }

  stop(
    conversationId: string,
    opts?: { sendAbort?: boolean },
  ): Promise<void> {
    return this.piPool.stop(conversationId, opts);
  }

  stopAll(): Promise<void> {
    return this.piPool.stopAll();
  }

  /** 池级 'event'/'exit' 订阅直接转发到 piPool · 不影响 buses 单进程派发 · M16 PR3 */
  on(event: 'event', handler: PoolEventListener): void;
  on(event: 'exit', handler: PoolExitListener): void;
  on(event: 'event' | 'exit', handler: PoolEventListener | PoolExitListener): void {
    this.piPool.on(event, handler as (...args: unknown[]) => void);
  }

  off(event: 'event', handler: PoolEventListener): void;
  off(event: 'exit', handler: PoolExitListener): void;
  off(event: 'event' | 'exit', handler: PoolEventListener | PoolExitListener): void {
    this.piPool.off(event, handler as (...args: unknown[]) => void);
  }

  async dispose(): Promise<void> {
    // 先 off 自己注册的 listener · 防止测试 / hot-reload 场景下重建 PiRuntime 时旧 listener 残留 ·
    // code-review 5.2(production NestJS singleton 不触发,但加显式 cleanup 是好习惯)
    this.piPool.off('event', this.handlePoolEvent);
    this.piPool.off('exit', this.handlePoolExit);
    this.buses.clear();
    await this.piPool.dispose();
  }
}
