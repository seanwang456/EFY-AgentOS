/**
 * MemoryProvider 抽象层 · v0.2 M13 PR6。
 *
 * 规范:`docs/v0.2/20-memory.md §5`。
 *
 * v0.2 只实现 builtin(包 v0.1 M8 现有 MemoriesService + L2 session_search 行为)。
 * v0.3+ 起加 mem0 / honcho / supermemory 三个外部 provider · ABC 接口先就位。
 *
 * 设计要点:
 * - 每个 tenant 只能启用一个外部 provider(避免 tool schema 冲突 · 同 Hermes Agent)
 * - builtin 永远启用(provider switch 不影响 MemoriesService 现有逻辑 · v0.2 阶段一仅占位)
 * - API key 必经 AES-256-GCM 加密落库(红线 34 · 复用 M9 PR4 加解密通道)
 */

export interface MemoryProviderContext {
  tenantId: string;
  userId: string;
  workspaceId: string;
  conversationId: string;
  /** primary = 主 agent · subagent = 子 agent · cron = scheduler 触发 */
  agentContext: 'primary' | 'subagent' | 'cron';
}

/** TenantMemoryConfig DB 字段子集 · 不强依赖 prisma client 类型(packages/pi-runtime 不引入 @efy/db) */
export interface TenantMemoryConfigInput {
  tenantId: string;
  providerKind: string;
  apiKeyCipher?: string | null;
  namespaceId?: string | null;
  enabled: boolean;
  extraConfig?: Record<string, unknown> | null;
}

export interface MemoryProviderToolSchema {
  name: string;
  description: string;
  /** JSON Schema · 与 Pi registerTool 兼容形态 */
  parameters: unknown;
}

/**
 * MemoryProvider 抽象基类。子类必须实现 name / isAvailable;其余 hook 默认 no-op 不报错。
 *
 * 调用约定:
 * - prefetch / syncTurn / onSessionEnd 不抛异常 · 内部 try/catch(红线 27)
 * - getToolSchemas() 返回的工具名加 `mem_` 前缀避免与 session_search 等冲突
 */
export abstract class MemoryProvider {
  abstract get name(): string;
  abstract isAvailable(tenantConfig: TenantMemoryConfigInput | null): boolean;

  /** 注入到 system prompt 的静态段(provider 描述、用法说明) */
  systemPromptBlock(_ctx: MemoryProviderContext): Promise<string> {
    return Promise.resolve('');
  }

  /** 每轮对话开始前 · 拉相关上下文(走 background queue · 这里返回缓存) */
  prefetch(_query: string, _ctx: MemoryProviderContext): Promise<string> {
    return Promise.resolve('');
  }

  /** 每轮对话结束后 · 异步写后端 */
  syncTurn(
    _userMsg: string,
    _assistantMsg: string,
    _ctx: MemoryProviderContext,
  ): Promise<void> {
    return Promise.resolve();
  }

  /** 提供的工具 schema(暴露给 LLM · 工具名建议 mem_ 前缀) */
  getToolSchemas(): MemoryProviderToolSchema[] {
    return [];
  }

  handleToolCall(
    toolName: string,
    _args: unknown,
    _ctx: MemoryProviderContext,
  ): Promise<string> {
    throw new Error(`${this.name} does not handle tool: ${toolName}`);
  }

  /** session 结束 hook(对应 Pi extension agent_end) */
  onSessionEnd(_messages: unknown[], _ctx: MemoryProviderContext): Promise<void> {
    return Promise.resolve();
  }

  /** context 压缩前 hook(M13 PR5 /compress 触发) */
  onPreCompress(_messages: unknown[], _ctx: MemoryProviderContext): Promise<string> {
    return Promise.resolve('');
  }

  /** memory 写入 hook(用户在 UI 手动加 / 改 / 删 memory · provider 同步) */
  onMemoryWrite(
    _action: 'add' | 'replace' | 'remove',
    _target: string,
    _content: string,
    _ctx: MemoryProviderContext,
  ): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
