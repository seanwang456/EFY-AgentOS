import type { PlatformAgentEvent } from '@efy/shared';
import type { PiRpcFrame, PiExitInfo } from './pi-rpc-client';
import type { PiProcessStatus } from './types';
import type {
  ManagedSpawnOptions,
  PiProcessEvent,
  PiProcessExitInfo,
} from './pi-process-manager';

/**
 * Agent runtime 抽象层接口 · v0.2 M16 PR1 引入。
 *
 * 目的:把 Pi 包装为可插拔 runtime,为未来 Claude Code / Direct LLM 等 backend 铺路。
 * v0.2 仅 PiRuntime 一个实现(M16 PR2 adapter)。
 * v0.2 阶段二(M16 PR3-4)起 ConversationsService 通过 RuntimeRegistry 拿 runtime,
 * 不再直接引用 PiProcessManager。
 *
 * 规范:`docs/v0.2/24-multi-runtime.md` §2-§5。
 */

export interface RuntimeCapabilities {
  supportsRpc: boolean;
  supportsSessionFile: boolean;
  supportsTools: boolean;
  supportsSkills: boolean;
  supportsExtensions: boolean;
  supportsMcp: boolean;
  supportsStreaming: boolean;
  maxContextTokens: number;
}

/**
 * spawn 参数 · 直接复用 Pi 的 ManagedSpawnOptions,额外加 `runtime` 字段允许调用方
 * 显式指定运行时(默认 'pi')。
 *
 * v0.2 阶段一 PiRuntime adapter 内部把这个 type 当 ManagedSpawnOptions 转发,
 * 多余 `runtime` 字段对 PiProcessManager 是 no-op(structural typing 忽略)。
 */
export interface RuntimeSpawnOptions extends ManagedSpawnOptions {
  /** 'pi'(默认)| 'claude-code'(预留)| 'direct-llm'(预留) */
  runtime?: string;
}

/**
 * 单个 agent 进程的抽象。镜像 Pi 现有 `PiRpcClient` public API,
 * 使得任何 runtime backend(Pi / Claude Code / Direct LLM)都能用同一套 caller 代码。
 *
 * 事件订阅 `on('event', ...)` 只 emit 该进程自己的事件(实现方需过滤),
 * `on('exit', ...)` 在进程退出时调用一次。
 */
export interface AgentProcess {
  readonly id: string;
  readonly runtime: string;
  readonly conversationId: string;
  readonly isAlive: boolean;
  readonly status: PiProcessStatus;
  readonly pid: number | undefined;

  send(
    message: string,
    opts?: { id?: string; streamingBehavior?: 'steer' | 'followUp' },
  ): void;
  abort(id?: string): void;
  compact(id?: string): void;
  getState(id?: string): void;
  getMessages(id?: string): void;
  switchSession(sessionPath: string, id?: string): void;
  setThinkingLevel(
    level: 'off' | 'low' | 'medium' | 'high',
    id?: string,
  ): void;
  exportHtml(outputPath: string, id?: string): void;

  /** 串行等待指定 reqId 的 response frame(同 PiRpcClient.awaitResponse 语义)。 */
  awaitResponse(id: string, timeoutMs?: number): Promise<PiRpcFrame>;

  on(event: 'event', handler: (event: PlatformAgentEvent) => void): void;
  on(event: 'exit', handler: (info: PiExitInfo) => void): void;
  off(event: 'event' | 'exit', handler: (...args: unknown[]) => void): void;

  kill(signal?: NodeJS.Signals): boolean;
}

/**
 * 池级事件 listener · v0.2 M16 PR3 引入。
 *
 * ConversationsService onModuleInit 用单 handler 处理所有 conversationId 的 event/exit
 * (而非每个 AgentProcess 单独订阅)· 接口设计与 PiProcessManager.emit 签名对齐:
 * - 'event' handler 收 PiProcessEvent({ conversationId, event })
 * - 'exit' handler 收 PiProcessExitInfo({ conversationId, code, signal, ... })
 */
export type PoolEventListener = (event: PiProcessEvent) => void;
export type PoolExitListener = (info: PiProcessExitInfo) => void;

/**
 * Runtime backend 接口。每个 runtime 名字唯一(`pi` / `claude-code` / `direct-llm`)。
 * 一个 RuntimeRegistry 注册多个 runtime · ConversationsService 按 `Conversation.runtime`(M16 PR3 加字段)拿对应实现。
 */
export interface AgentRuntime {
  readonly name: string;
  readonly capabilities: RuntimeCapabilities;

  spawn(opts: RuntimeSpawnOptions): Promise<AgentProcess>;
  get(conversationId: string): AgentProcess | undefined;
  has(conversationId: string): boolean;
  list(): AgentProcess[];
  stop(
    conversationId: string,
    opts?: { sendAbort?: boolean },
  ): Promise<void>;
  stopAll(): Promise<void>;
  dispose(): Promise<void>;

  /** 池级订阅 · 一个 handler 处理所有 conversationId 的 event/exit · M16 PR3 引入 */
  on(event: 'event', handler: PoolEventListener): void;
  on(event: 'exit', handler: PoolExitListener): void;
  off(event: 'event', handler: PoolEventListener): void;
  off(event: 'exit', handler: PoolExitListener): void;
}
