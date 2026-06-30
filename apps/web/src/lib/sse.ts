import type { PlatformAgentEvent, UserStreamEvent } from '@efy/shared';

export interface ConversationStreamOptions {
  onEvent: (event: PlatformAgentEvent, lastEventId: string | null) => void;
  onError?: (err: Event) => void;
  onOpen?: () => void;
}

export interface UserStreamOptions {
  onEvent: (event: UserStreamEvent) => void;
  onError?: (err: Event) => void;
  onOpen?: () => void;
}

export function subscribeConversation(
  conversationId: string,
  opts: ConversationStreamOptions,
  after?: string | null,
): () => void {
  const url = new URL(`/api/conversations/${conversationId}/events`, window.location.origin);
  if (after) url.searchParams.set('after', after);
  const es = new EventSource(url.toString(), {
    withCredentials: true,
  });

  const handlers: Array<{ type: string; fn: (ev: MessageEvent) => void }> = [];
  const types: PlatformAgentEvent['type'][] = [
    'runtime.ready',
    'runtime.state',
    'runtime.error',
    'message.user.created',
    'message.system.created',
    'message.assistant.started',
    'message.assistant.delta',
    'message.assistant.completed',
    'tool.started',
    'tool.updated',
    'tool.completed',
    'thinking.delta',
    'thinking.completed',
    'turn.usage',
  ];
  for (const type of types) {
    const fn = (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data) as PlatformAgentEvent;
        opts.onEvent(data, ev.lastEventId || null);
      } catch (err) {
        console.warn('[sse] failed to parse event', type, err);
      }
    };
    es.addEventListener(type, fn);
    handlers.push({ type, fn });
  }

  es.onopen = () => opts.onOpen?.();
  es.onerror = (e) => opts.onError?.(e);

  return () => {
    for (const { type, fn } of handlers) es.removeEventListener(type, fn);
    es.close();
  };
}

/**
 * 用户级 SSE 订阅 /api/stream/user · 推 fs.changed 与(M9)session.changed。
 * 浏览器原生 EventSource;断线自动重连。
 */
export function subscribeUserStream(opts: UserStreamOptions): () => void {
  const es = new EventSource('/api/stream/user', { withCredentials: true });

  const handlers: Array<{ type: string; fn: (ev: MessageEvent) => void }> = [];
  const types: UserStreamEvent['type'][] = [
    'fs.changed',
    'session.changed',
    // v0.2 M14 PR-A · 共享文件夹事件
    'tenant.shared_file.added',
    'tenant.shared_file.removed',
    'tenant.unauthorized_write',
    // v0.2 M14 PR-B · Skill 市场事件
    'tenant.skill_published',
    'tenant.skill_installed_count',
  ];
  for (const type of types) {
    const fn = (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data) as UserStreamEvent;
        opts.onEvent(data);
      } catch (err) {
        console.warn('[user-stream] failed to parse event', type, err);
      }
    };
    es.addEventListener(type, fn);
    handlers.push({ type, fn });
  }

  es.onopen = () => opts.onOpen?.();
  es.onerror = (e) => opts.onError?.(e);

  return () => {
    for (const { type, fn } of handlers) es.removeEventListener(type, fn);
    es.close();
  };
}
