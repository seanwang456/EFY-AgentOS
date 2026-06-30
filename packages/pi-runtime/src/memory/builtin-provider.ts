import {
  MemoryProvider,
  type MemoryProviderContext,
  type MemoryProviderToolSchema,
  type TenantMemoryConfigInput,
} from './provider';

/**
 * BuiltinMemoryProvider · v0.2 M13 PR6。
 *
 * 包 v0.1 M8 落地的 MemoriesService + AgentsMdSynthesizer + L2 session_search 行为
 * (M13 PR2-3 在外部 NestJS 层完成 · 本 provider 仅占位)。
 *
 * v0.2 阶段一所有实际记忆操作仍走 MemoriesService / efy-memory.ts / efy-session-search.ts ·
 * 本 provider 的方法默认 no-op,等 v0.3 外部 provider 接入时再把对应 hook wire 到 provider 调用。
 */
export class BuiltinMemoryProvider extends MemoryProvider {
  readonly name = 'builtin';

  isAvailable(_cfg: TenantMemoryConfigInput | null): boolean {
    return true;
  }

  /**
   * v0.2 阶段一:返回空(实际 system prompt 注入仍由 AgentsMdSynthesizer + efy-memory.ts
   * 完成 · MemoryProvider 是为未来 mem0/honcho 等外部 provider 的占位)。
   */
  override async systemPromptBlock(_ctx: MemoryProviderContext): Promise<string> {
    return '';
  }

  /**
   * v0.2 阶段一:session_search 工具由 efy-session-search.ts Pi extension 注册 ·
   * 不通过 MemoryProvider 暴露 · 本数组为空。
   * v0.3 起外部 provider(mem0 / honcho)可在此返回自己的 mem_search / mem_add 等工具。
   */
  override getToolSchemas(): MemoryProviderToolSchema[] {
    return [];
  }
}
