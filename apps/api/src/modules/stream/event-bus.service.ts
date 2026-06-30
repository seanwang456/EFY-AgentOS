import { Injectable, Logger } from '@nestjs/common';
import type { PlatformAgentEvent } from '@efy/shared';
import type { ServerResponse } from 'node:http';

interface Subscriber {
  reply: ServerResponse;
  send: (event: PlatformAgentEvent, eventId?: string) => void;
}

/**
 * 按 conversationId 广播 PlatformAgentEvent。
 * 前端通过 SSE 订阅;后端任意位置 publish() 都会推送给该会话所有连接。
 */
@Injectable()
export class EventBusService {
  private readonly logger = new Logger(EventBusService.name);
  private readonly subscribers = new Map<string, Set<Subscriber>>();

  publish(conversationId: string, event: PlatformAgentEvent, eventId?: string): void {
    const set = this.subscribers.get(conversationId);
    if (!set) return;
    for (const sub of set) {
      try {
        sub.send(event, eventId);
      } catch (err) {
        this.logger.warn(`SSE send failed for ${conversationId}: ${(err as Error).message}`);
      }
    }
  }

  subscribe(conversationId: string, reply: ServerResponse): () => void {
    const send = (event: PlatformAgentEvent, eventId?: string) => {
      if (!reply.writable) return;
      const lines: string[] = [];
      if (eventId) lines.push(`id: ${eventId}`);
      lines.push(`event: ${event.type}`);
      lines.push(`data: ${JSON.stringify(event)}`);
      reply.write(lines.join('\n') + '\n\n');
    };
    const sub: Subscriber = { reply, send };
    let set = this.subscribers.get(conversationId);
    if (!set) {
      set = new Set();
      this.subscribers.set(conversationId, set);
    }
    set.add(sub);

    return () => {
      const s = this.subscribers.get(conversationId);
      if (!s) return;
      s.delete(sub);
      if (s.size === 0) this.subscribers.delete(conversationId);
    };
  }

  subscriberCount(conversationId: string): number {
    return this.subscribers.get(conversationId)?.size ?? 0;
  }
}
