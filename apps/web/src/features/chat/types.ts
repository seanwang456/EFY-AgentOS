import type { ConversationStatus, MessageStatus, RuntimeStatus } from '@efy/shared';

export interface MessageRawMeta {
  thinking?: string;
  tools?: Array<{
    toolCallId: string;
    name: string;
    args?: unknown;
    status: 'running' | 'completed';
    isError?: boolean;
    result?: string;
  }>;
  usage?: {
    totalTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
  };
  durationMs?: number;
  thinkingLevel?: 'off' | 'low' | 'medium' | 'high';
  /** EFY 自有 system message 的子类型(目前:'compact') */
  kind?: 'compact';
  /** kind=compact 字段 */
  success?: boolean;
  tokensBefore?: number | null;
  summary?: string | null;
  summaryLength?: number;
  error?: string;
}

export interface MessageDto {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  status: MessageStatus;
  createdAt: string;
  updatedAt: string;
  raw?: MessageRawMeta | null;
}

export interface ConversationDetailDto {
  id: string;
  title: string;
  status: ConversationStatus;
  cwd: string;
  sessionDir: string;
  piSessionFile: string | null;
  messageCount: number;
  runtimeStatus: RuntimeStatus;
  createdAt: string;
  updatedAt: string;
  workspace: { id: string; name: string };
  messages: MessageDto[];
  /** SSE replay cursor:订阅时带 ?after=lastEventId 可重放之后的 AgentEvent。null = 暂无事件。 */
  lastEventId?: string | null;
}

export interface ConversationListItemDto {
  id: string;
  title: string;
  status: ConversationStatus;
  cwd: string;
  messageCount: number;
  runtimeStatus: RuntimeStatus;
  piSessionFile: string | null;
  lastOpenedAt: string | null;
  archivedAt: string | null;
  deletedAt: string | null;
  updatedAt: string;
  createdAt: string;
  workspace: { id: string; name: string };
  /** v0.2 M13 PR5 · 父 conv id(branch/resume/compress 时非 null) */
  parentConversationId?: string | null;
  /** v0.2 M13 PR5 · 'branch' | 'resume' | 'compress' | null */
  lineageReason?: string | null;
}

/** 分页响应:M4 起所有 /api/conversations list 调用返回此结构 */
export interface ConversationListPageDto {
  items: ConversationListItemDto[];
  nextCursor: string | null;
}
