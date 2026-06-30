import { randomUUID } from 'node:crypto';
import type { PlatformAgentEvent } from '@efy/shared';
import type { PiRpcFrame } from './pi-rpc-client';

/**
 * Pi 原始 RPC frame → 平台 PlatformAgentEvent。
 *
 * 基于 Pi 0.73.1 实测帧形态(2026-05-14):
 *   agent_start
 *     turn_start
 *       message_start(role=user)            → 由 ConversationsService.sendMessage 主发,这里不重发
 *       message_end(role=user)
 *       message_start(role=assistant)       → emit message.assistant.started
 *         message_update {assistantMessageEvent.type:
 *           thinking_start | thinking_delta | thinking_end
 *           text_start     | text_delta     | text_end
 *           toolcall_start | toolcall_delta | toolcall_end
 *         }
 *       message_end(role=assistant)         → emit message.assistant.completed
 *       tool_execution_start                → 内部
 *       tool_execution_end                  → 内部
 *       message_start(role=toolResult)      → emit tool.completed
 *       message_end(role=toolResult)
 *     turn_end
 *     turn_start (后续轮次)
 *       message_start(role=assistant) → ... → message_end(role=assistant)
 *     turn_end
 *   agent_end
 *
 * toolCall partial 结构:
 *   partial.content[lastToolCallIndex] = { type:'toolCall', id, name, arguments, partialJson, index }
 */
export class PiEventNormalizer {
  private assistantMessageId: string | null = null;
  private assistantTextBuffer = '';
  private thinkingBuffer = '';
  /** 当前轮内 toolCall.id → 已发出的 platform toolCallId(随机生成) */
  private toolCallIdMap = new Map<string, string>();
  private sessionFileEmitted = false;

  constructor(private readonly conversationId: string) {}

  consume(frame: PiRpcFrame): PlatformAgentEvent[] {
    switch (frame.type) {
      case 'response':
        return this.onResponse(frame);
      case 'agent_start':
        return [{ type: 'runtime.state', state: 'streaming' }];
      case 'agent_end':
        this.resetTurn();
        return [{ type: 'runtime.state', state: 'idle' }];
      case 'turn_start':
      case 'turn_end':
      case 'tool_execution_start':
      case 'tool_execution_end':
        return [];
      case 'message_start':
        return this.onMessageStart(frame);
      case 'message_end':
        return this.onMessageEnd(frame);
      case 'message_update':
        return this.onMessageUpdate(frame);
      default:
        return [];
    }
  }

  emitError(message: string, raw?: unknown): PlatformAgentEvent {
    return { type: 'runtime.error', message, raw };
  }

  private onResponse(frame: PiRpcFrame): PlatformAgentEvent[] {
    const command = frame.command as string | undefined;
    const success = frame.success as boolean | undefined;
    const data = frame.data as Record<string, unknown> | undefined;

    if (success === false) {
      // 带 reqId 的 RPC(compact / abort / switch_session 等)由发起方 awaitResponse 接管失败,
      // 已自己持久化失败 message + 推 SSE,这里不再额外推 runtime.error 避免顶部 banner 与
      // 气泡内失败卡重复展示。仅对没有 id 的"不期待响应"型错误推 runtime.error 兜底。
      if (typeof frame.id === 'string' && frame.id.length > 0) return [];
      const message = (frame.error as string) ?? `Pi command "${command ?? '?'}" failed`;
      return [{ type: 'runtime.error', message, raw: frame }];
    }

    if (command === 'get_state' && data && !this.sessionFileEmitted) {
      this.sessionFileEmitted = true;
      const sessionFile = data.sessionFile as string | undefined;
      return [
        {
          type: 'runtime.ready',
          conversationId: this.conversationId,
          ...(sessionFile ? { sessionFile } : {}),
        },
      ];
    }
    return [];
  }

  private onMessageStart(frame: PiRpcFrame): PlatformAgentEvent[] {
    const message = frame.message as Record<string, unknown> | undefined;
    if (!message) return [];
    const role = message.role as string | undefined;

    if (role === 'user') {
      // ConversationsService.sendMessage 已 publish — 不重复
      return [];
    }
    if (role === 'assistant') {
      this.assistantMessageId = randomUUID();
      this.assistantTextBuffer = '';
      this.thinkingBuffer = '';
      return [{ type: 'message.assistant.started', messageId: this.assistantMessageId }];
    }
    if (role === 'toolResult') {
      return this.onToolResultStart(message);
    }
    return [];
  }

  private onToolResultStart(message: Record<string, unknown>): PlatformAgentEvent[] {
    const piToolCallId = message.toolCallId as string | undefined;
    if (!piToolCallId) return [];
    const platformId = this.toolCallIdMap.get(piToolCallId);
    if (!platformId) return [];
    const isError = (message.isError as boolean | undefined) ?? false;
    const toolName = message.toolName as string | undefined;
    const content = this.extractText(message);
    return [
      {
        type: 'tool.completed',
        toolCallId: platformId,
        ...(toolName ? { name: toolName } : {}),
        isError,
        result: content,
      },
    ];
  }

  private onMessageEnd(frame: PiRpcFrame): PlatformAgentEvent[] {
    const message = frame.message as Record<string, unknown> | undefined;
    const role = message?.role as string | undefined;
    if (role !== 'assistant') return [];
    if (!this.assistantMessageId) return [];

    const messageId = this.assistantMessageId;
    const content = this.assistantTextBuffer || this.extractText(message ?? {});
    const events: PlatformAgentEvent[] = [
      { type: 'message.assistant.completed', messageId, content },
    ];

    // 如果有 thinking 但没单独 emit completed(end frame 缺失时兜底),补一条
    if (this.thinkingBuffer.trim()) {
      events.unshift({
        type: 'thinking.completed',
        messageId,
        content: this.thinkingBuffer,
      });
    }
    this.thinkingBuffer = '';

    // 抽取 usage(tokens / cost)
    const usage = (message as Record<string, unknown> | undefined)?.usage as
      | Record<string, unknown>
      | undefined;
    if (usage) {
      const total = num(usage.totalTokens);
      const input = num(usage.input);
      const output = num(usage.output);
      const cost = usage.cost as Record<string, unknown> | undefined;
      const costUsd = cost ? num(cost.total) : undefined;
      events.push({
        type: 'turn.usage',
        messageId,
        ...(total !== undefined ? { totalTokens: total } : {}),
        ...(input !== undefined ? { inputTokens: input } : {}),
        ...(output !== undefined ? { outputTokens: output } : {}),
        ...(costUsd !== undefined ? { costUsd } : {}),
      });
    }

    return events;
  }

  private onMessageUpdate(frame: PiRpcFrame): PlatformAgentEvent[] {
    const evt = frame.assistantMessageEvent as Record<string, unknown> | undefined;
    if (!evt) return [];
    const evtType = evt.type as string | undefined;

    switch (evtType) {
      case 'thinking_start':
        return [];
      case 'thinking_delta':
        return this.onThinkingDelta(evt);
      case 'thinking_end':
        return this.onThinkingEnd(evt);
      case 'text_start':
        return this.onTextStart();
      case 'text_delta':
        return this.onTextDelta(evt);
      case 'text_end':
        return [];
      case 'toolcall_start':
        return this.onToolcallStart(evt);
      case 'toolcall_delta':
        return this.onToolcallDelta(evt);
      case 'toolcall_end':
        return this.onToolcallEnd(evt);
      default:
        return [];
    }
  }

  private onThinkingDelta(evt: Record<string, unknown>): PlatformAgentEvent[] {
    if (!this.assistantMessageId) return [];
    const delta = (evt.delta as string) ?? '';
    if (!delta) return [];
    this.thinkingBuffer += delta;
    return [{ type: 'thinking.delta', messageId: this.assistantMessageId, delta }];
  }

  private onThinkingEnd(evt: Record<string, unknown>): PlatformAgentEvent[] {
    if (!this.assistantMessageId) return [];
    const content = ((evt.content as string) ?? '') || this.thinkingBuffer;
    this.thinkingBuffer = '';
    if (!content.trim()) return [];
    return [
      { type: 'thinking.completed', messageId: this.assistantMessageId, content },
    ];
  }

  private onTextStart(): PlatformAgentEvent[] {
    if (this.assistantMessageId) return [];
    this.assistantMessageId = randomUUID();
    return [{ type: 'message.assistant.started', messageId: this.assistantMessageId }];
  }

  private onTextDelta(evt: Record<string, unknown>): PlatformAgentEvent[] {
    const messageId = this.assistantMessageId;
    if (!messageId) return [];
    const delta = (evt.delta as string) ?? '';
    if (!delta) return [];
    this.assistantTextBuffer += delta;
    return [{ type: 'message.assistant.delta', messageId, delta }];
  }

  private onToolcallStart(evt: Record<string, unknown>): PlatformAgentEvent[] {
    const block = this.findToolCallBlock(evt);
    if (!block) return [];
    const piId = (block.id as string) ?? randomUUID();
    if (this.toolCallIdMap.has(piId)) return []; // idempotent
    const platformId = randomUUID();
    this.toolCallIdMap.set(piId, platformId);
    const name = (block.name as string) ?? 'unknown';
    return [{ type: 'tool.started', toolCallId: platformId, name, args: block.arguments ?? {} }];
  }

  private onToolcallDelta(evt: Record<string, unknown>): PlatformAgentEvent[] {
    const block = this.findToolCallBlock(evt);
    if (!block) return [];
    const piId = block.id as string | undefined;
    if (!piId) return [];
    const platformId = this.toolCallIdMap.get(piId);
    if (!platformId) return [];
    const partialJson = (evt.delta as string) ?? (block.partialJson as string) ?? '';
    return [
      {
        type: 'tool.updated',
        toolCallId: platformId,
        ...(block.arguments !== undefined ? { args: block.arguments } : {}),
        ...(partialJson ? { partialJson } : {}),
      },
    ];
  }

  private onToolcallEnd(evt: Record<string, unknown>): PlatformAgentEvent[] {
    const block = this.findToolCallBlock(evt);
    if (!block) return [];
    const piId = block.id as string | undefined;
    if (!piId) return [];
    const platformId = this.toolCallIdMap.get(piId);
    if (!platformId) return [];
    // toolcall_end 时 arguments 已完整,但工具结果还要等 toolResult message_start
    return [
      {
        type: 'tool.updated',
        toolCallId: platformId,
        args: block.arguments ?? {},
      },
    ];
  }

  /** 从 partial.content[] 找当前 contentIndex 的 toolCall block。 */
  private findToolCallBlock(evt: Record<string, unknown>): Record<string, unknown> | null {
    const partial = evt.partial as Record<string, unknown> | undefined;
    const content = partial?.content as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(content)) return null;
    const idx = typeof evt.contentIndex === 'number' ? (evt.contentIndex as number) : -1;
    if (idx >= 0 && content[idx]?.type === 'toolCall') return content[idx]!;
    // 退化:取最后一个 toolCall
    for (let i = content.length - 1; i >= 0; i--) {
      if (content[i]?.type === 'toolCall') return content[i]!;
    }
    return null;
  }

  private resetTurn(): void {
    this.assistantMessageId = null;
    this.assistantTextBuffer = '';
    this.thinkingBuffer = '';
    this.toolCallIdMap.clear();
  }

  private extractText(message: Record<string, unknown>): string {
    const content = message.content as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(content)) return '';
    return content
      .filter((c) => c.type === 'text')
      .map((c) => (c.text as string) ?? '')
      .join('');
  }
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}
