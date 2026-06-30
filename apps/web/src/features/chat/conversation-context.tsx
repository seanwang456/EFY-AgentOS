import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useMe } from '../../lib/me';
import { subscribeConversation } from '../../lib/sse';
import i18n from '../../i18n';
import type {
  MessageDto,
  ConversationDetailDto,
  ConversationListItemDto,
  ConversationListPageDto,
} from './types';
import type { PlatformAgentEvent, RuntimeStatus } from '@efy/shared';

export interface ToolEvent {
  toolCallId: string;
  name: string;
  args?: unknown;
  result?: string;
  isError?: boolean;
  status: 'running' | 'completed';
}

export interface UsageInfo {
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high';

export interface SendOptions {
  thinkingLevel?: ThinkingLevel;
}

export interface CompactDetails {
  tokensBefore: number | null;
  summary: string | null;
  summaryLength: number;
  durationMs: number;
}

export interface CompactError {
  error: string;
  durationMs: number;
}

export type StreamMessage = MessageDto & {
  _streaming?: boolean;
  _system?: boolean;
  _tools?: ToolEvent[];
  _thinking?: string;
  _thinkingStreaming?: boolean;
  _usage?: UsageInfo;
  /** 这一轮 user → assistant.completed 耗时,单位 ms */
  _durationMs?: number;
  /** compact 进行中(client-only 临时态,持久化后被 _compactDetails/_compactError 替换) */
  _compacting?: boolean;
  /** compact 成功后:从 raw.kind=compact + success=true 解出 */
  _compactDetails?: CompactDetails;
  /** compact 失败后:从 raw.kind=compact + success=false 解出 */
  _compactError?: CompactError;
};

interface ConvState {
  detail: ConversationDetailDto | null;
  messages: StreamMessage[];
  runtimeStatus: RuntimeStatus;
  streamError: string | null;
  loaded: boolean;
  thinkingLevel: ThinkingLevel;
  /** 该 conv 当前 streaming assistant message id(用于 tool 挂载) */
  currentAssistantId: string | null;
  /** 该 conv 这一轮的开始时间(ms),用于计算 duration */
  turnStartedAt: number | null;
  /** SSE 已收到的最后一个 AgentEvent.id;subscribe 时作为 ?after= cursor 补齐订阅前的事件 */
  lastEventId: string | null;
}

interface ConversationContextValue {
  id: string | null;
  detail: ConversationDetailDto | null;
  loading: boolean;
  error: Error | null;
  messages: StreamMessage[];
  runtimeStatus: RuntimeStatus;
  streamError: string | null;
  /** watchdog 30s 无 delta 触发 — 仅 active conv */
  stuck: boolean;
  /** active streaming 持续时间(ms),非 streaming 时为 0;每秒 tick */
  streamingElapsedMs: number;
  send: (text: string, opts?: SendOptions) => Promise<void>;
  abort: () => Promise<void>;
  /** v0.2 · 卡死兜底 · 强 kill Pi + reset 状态 · 不等 abort 通路 */
  resetRuntime: () => Promise<void>;
  clearMessagesLocal: () => void;
  /** 追加 system message(client-only),返回该 message 的 id 以便后续 update */
  appendSystemMessage: (
    content: string,
    extra?: Partial<Pick<StreamMessage, '_compacting' | '_compactDetails' | '_compactError'>>,
  ) => string;
  /** patch active conv 中某条 message(用于 slash 命令完成后更新状态卡) */
  updateMessageLocal: (messageId: string, patch: Partial<StreamMessage>) => void;
  /** 切到另一条会话(不刷页) */
  switchConversation: (id: string) => void;
  /** 创建新会话并切过去 */
  createNew: () => Promise<void>;
  /** PATCH 当前会话(目前只用于 title 重命名) */
  rename: (title: string) => Promise<void>;
  /** 当前对话所属 workspace 的 user 角色:'admin' / 'owner' / 'member' / 'viewer' / null(未登录或未选会话) */
  workspaceRole: 'admin' | 'owner' | 'member' | 'viewer' | null;
  /** 当前对话用户是否 viewer(只读访问) */
  isViewer: boolean;
}

const ConversationContext = createContext<ConversationContextValue | null>(null);

export function useConversation(): ConversationContextValue {
  const v = useContext(ConversationContext);
  if (!v) throw new Error('useConversation must be used within <ConversationProvider>');
  return v;
}

const STUCK_TIMEOUT_MS = 30_000;
const STORAGE_KEY = 'efy:lastConversationId';

function readInitialId(): string | null {
  if (typeof window === 'undefined') return null;
  const sp = new URLSearchParams(window.location.search);
  return sp.get('conversationId') ?? localStorage.getItem(STORAGE_KEY);
}

function emptyConvState(): ConvState {
  return {
    detail: null,
    messages: [],
    runtimeStatus: 'idle',
    streamError: null,
    loaded: false,
    thinkingLevel: 'medium',
    currentAssistantId: null,
    turnStartedAt: null,
    lastEventId: null,
  };
}

export function ConversationProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const me = useMe();

  const [activeId, setActiveId] = useState<string | null>(() => readInitialId());
  const [convMap, setConvMap] = useState<Record<string, ConvState>>({});
  const [bootstrapLoading, setBootstrapLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  // active 衍生
  const activeState = activeId ? convMap[activeId] : undefined;
  const detail = activeState?.detail ?? null;
  const messages = activeState?.messages ?? [];
  const runtimeStatus = activeState?.runtimeStatus ?? 'idle';
  const streamError = activeState?.streamError ?? null;
  const loading = bootstrapLoading || (!!activeId && !activeState?.loaded);

  // stuck/elapsed 只对 active conv 跟踪(timer 不必要在 N 个 conv 上都开)
  const [stuck, setStuck] = useState(false);
  const [streamingElapsedMs, setStreamingElapsedMs] = useState(0);
  const stuckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const elapsedIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // 用 ref 镜像状态,避免 callback 依赖 convMap 导致 SSE 反复重订
  const convMapRef = useRef<Record<string, ConvState>>({});
  useEffect(() => {
    convMapRef.current = convMap;
  }, [convMap]);
  const activeIdRef = useRef<string | null>(activeId);
  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);
  /** send 的 ref · 让 SSE onOpen callback 能 trigger 自动发 pendingPrompt 而不破 deps */
  const sendRef = useRef<((text: string, opts?: SendOptions) => Promise<void>) | null>(null);
  /** 已 send 过 pendingPrompt 的 convId · 防 SSE reconnect 时重复发 */
  const pendingPromptSentRef = useRef<Set<string>>(new Set());

  // ─── helpers ────────────────────────────────────────────────────────

  const updateConv = useCallback((id: string, fn: (s: ConvState) => ConvState) => {
    setConvMap((prev) => {
      const cur = prev[id] ?? emptyConvState();
      const next = fn(cur);
      if (next === cur) return prev;
      return { ...prev, [id]: next };
    });
  }, []);

  const armStuckTimer = useCallback(() => {
    if (stuckTimerRef.current) clearTimeout(stuckTimerRef.current);
    // 任何新事件到来都应清掉 stuck banner · 否则 30s 误触发后即使 Pi 继续工作(multi-step
    // turn 内 thinking → tool → next LLM call)banner 永不消失
    setStuck(false);
    stuckTimerRef.current = setTimeout(() => setStuck(true), STUCK_TIMEOUT_MS);
  }, []);
  const disarmStuckTimer = useCallback(() => {
    if (stuckTimerRef.current) {
      clearTimeout(stuckTimerRef.current);
      stuckTimerRef.current = null;
    }
    setStuck(false);
  }, []);

  const startElapsedTick = useCallback((convId: string) => {
    if (elapsedIntervalRef.current) clearInterval(elapsedIntervalRef.current);
    const start = convMapRef.current[convId]?.turnStartedAt ?? Date.now();
    setStreamingElapsedMs(Date.now() - start);
    elapsedIntervalRef.current = setInterval(() => {
      const aid = activeIdRef.current;
      const s = aid ? convMapRef.current[aid] : null;
      const t = s?.turnStartedAt ?? null;
      if (t == null || s?.runtimeStatus !== 'streaming') {
        setStreamingElapsedMs(0);
        return;
      }
      setStreamingElapsedMs(Date.now() - t);
    }, 1000);
  }, []);
  const stopElapsedTick = useCallback(() => {
    if (elapsedIntervalRef.current) {
      clearInterval(elapsedIntervalRef.current);
      elapsedIntervalRef.current = null;
    }
    setStreamingElapsedMs(0);
  }, []);

  useEffect(
    () => () => {
      if (stuckTimerRef.current) clearTimeout(stuckTimerRef.current);
      if (elapsedIntervalRef.current) clearInterval(elapsedIntervalRef.current);
    },
    [],
  );

  // ─── 事件应用 ────────────────────────────────────────────────────────

  const applyEvent = useCallback(
    (convId: string, ev: PlatformAgentEvent) => {
      if (import.meta.env.DEV && ev.type !== 'message.assistant.delta' && ev.type !== 'thinking.delta' && ev.type !== 'tool.updated') {
        // 跳过高频 delta,避免日志噪音;其他事件全打
        // eslint-disable-next-line no-console
        console.debug('[chat-ctx] applyEvent', {
          convId,
          active: activeIdRef.current,
          type: ev.type,
        });
      }
      // 对所有 conv 都更新状态;timer 只对 active 跑
      updateConv(convId, (s) => applyEventToConv(s, convId, ev));

      // 联动 list 缓存(消息计数/最后更新等)
      if (
        ev.type === 'runtime.state' ||
        ev.type === 'message.user.created' ||
        ev.type === 'message.assistant.completed'
      ) {
        queryClient.invalidateQueries({ queryKey: ['conversations', 'recent'] });
      }

      // active conv 专属:stuck timer + elapsed tick
      if (convId !== activeIdRef.current) return;

      switch (ev.type) {
        case 'runtime.state':
          if (ev.state === 'streaming') {
            armStuckTimer();
            startElapsedTick(convId);
          } else {
            disarmStuckTimer();
            stopElapsedTick();
          }
          break;
        case 'runtime.error':
          disarmStuckTimer();
          break;
        case 'message.user.created':
        case 'message.assistant.delta':
        case 'thinking.delta':
        case 'thinking.completed':
        case 'tool.started':
        case 'tool.updated':
        case 'tool.completed':
          // tool.completed 之前漏了 · multi-step turn 内 tool 执行完到下次 LLM call 之间
          // (可能 10-60s 没事件)stuck timer 不该误触发
          armStuckTimer();
          break;
        case 'message.assistant.completed':
          // multi-step turn 内可能后续还有 tool / 新 assistant message · 不能直接 disarm
          // 改为重新 arm · 等真的 runtime.state=idle 才 disarm(turn 真正结束)
          armStuckTimer();
          break;
        default:
          break;
      }
    },
    [updateConv, queryClient, armStuckTimer, disarmStuckTimer, startElapsedTick, stopElapsedTick],
  );

  // ─── bootstrap:第一次加载 / activeId 改变 ────────────────────────────

  const loadDetail = useCallback(async (id: string) => {
    try {
      const d = await api<ConversationDetailDto>(`/api/conversations/${id}`);
      if (import.meta.env.DEV) {
        // eslint-disable-next-line no-console
        console.debug('[chat-ctx] loadDetail done', {
          requestedId: id,
          returnedId: d.id,
          runtimeStatus: d.runtimeStatus,
          msgCount: d.messages.length,
          matches: id === d.id,
        });
      }
      updateConv(id, (s) => {
        const fromDetail = d.messages.map(hydrateMessage);
        const merged = mergeMessagesFromDetail(fromDetail, s.messages);
        // 如果 cache 已有更新的 runtimeStatus(SSE 推过来),优先用 cache;否则用 detail
        const runtime: RuntimeStatus = s.loaded || s.messages.length > 0 ? s.runtimeStatus : d.runtimeStatus;
        // 恢复 turnStartedAt:如果正在 streaming,从最后一条 user message 的 createdAt 推算
        let turnStartedAt = s.turnStartedAt;
        if (runtime === 'streaming' && turnStartedAt == null) {
          const lastUser = [...merged].reverse().find((m) => m.role === 'user');
          if (lastUser?.createdAt) {
            turnStartedAt = new Date(lastUser.createdAt).getTime();
          }
        }
        return {
          ...s,
          detail: d,
          messages: merged,
          runtimeStatus: runtime,
          turnStartedAt,
          loaded: true,
          // detail 自带 SSE replay cursor;若 cache 已经有更新的 lastEventId(SSE 推过),保留 cache
          lastEventId: s.lastEventId ?? d.lastEventId ?? null,
        };
      });
      if (typeof window !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, id);
      }
    } catch (e) {
      if (typeof window !== 'undefined') localStorage.removeItem(STORAGE_KEY);
      throw e;
    }
  }, [updateConv]);

  // 初始 bootstrap:解析 initialId,若没有则取最新或新建
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let targetId = activeIdRef.current;
        // localStorage 里的 id 在 DB 里已被删/不属于当前 user → fallback 到默认分支
        if (targetId) {
          try {
            setActiveId(targetId);
            await loadDetail(targetId);
            return;
          } catch (e) {
            if (e instanceof ApiError && (e.status === 404 || e.status === 403)) {
              setActiveId(null);
              targetId = null;
            } else {
              throw e;
            }
          }
        }
        if (!targetId) {
          const raw = await api<ConversationListPageDto | ConversationListItemDto[]>(
            '/api/conversations?limit=1',
          );
          if (cancelled) return;
          const items = Array.isArray(raw) ? raw : raw.items;
          if (items.length > 0 && items[0]) {
            targetId = items[0].id;
          } else {
            const created = await api<ConversationDetailDto>('/api/conversations', {
              method: 'POST',
            });
            if (cancelled) return;
            setActiveId(created.id);
            updateConv(created.id, (s) => ({
              ...s,
              detail: created,
              messages: created.messages.map(hydrateMessage),
              runtimeStatus: created.runtimeStatus,
              loaded: true,
            }));
            return;
          }
        }
        setActiveId(targetId);
        await loadDetail(targetId);
      } catch (e) {
        if (!cancelled) setError(e as Error);
      } finally {
        if (!cancelled) setBootstrapLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // activeId 变化时:确保 detail 已加载(若 cache 没有则拉)
  useEffect(() => {
    if (!activeId) return;
    if (convMapRef.current[activeId]?.loaded) return;
    void loadDetail(activeId);
  }, [activeId, loadDetail]);

  // active 切换时:同步 stuck/elapsed 到当前 active 的 streaming 状态
  useEffect(() => {
    if (!activeId) return;
    const s = convMap[activeId];
    if (import.meta.env.DEV) {
      // eslint-disable-next-line no-console
      console.debug('[chat-ctx] activeId effect', {
        activeId,
        runtimeStatus: s?.runtimeStatus,
        loaded: s?.loaded,
        messagesCount: s?.messages.length ?? 0,
      });
    }
    if (s?.runtimeStatus === 'streaming') {
      armStuckTimer();
      startElapsedTick(activeId);
    } else {
      disarmStuckTimer();
      stopElapsedTick();
    }
    // 只对 activeId 变化时同步,convMap 内部更新由 applyEvent 自己处理
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // ─── SSE 多 conv 订阅 ────────────────────────────────────────────────

  // 订阅集合:active + 所有 streaming/starting 的 conv
  const subscribedIds = useMemo(() => {
    const s = new Set<string>();
    if (activeId) s.add(activeId);
    for (const [id, cs] of Object.entries(convMap)) {
      if (cs.runtimeStatus === 'streaming' || cs.runtimeStatus === 'starting') s.add(id);
    }
    return Array.from(s).sort().join(',');
  }, [activeId, convMap]);

  const subsRef = useRef<Map<string, () => void>>(new Map());

  useEffect(() => {
    const wanted = new Set(subscribedIds ? subscribedIds.split(',').filter(Boolean) : []);
    const current = subsRef.current;
    // 取消不再需要的
    for (const [id, off] of Array.from(current)) {
      if (!wanted.has(id)) {
        off();
        current.delete(id);
      }
    }
    // 新增需要的
    for (const id of wanted) {
      if (current.has(id)) continue;
      // 用 cache 中已收到的最后 eventId 作为 ?after= cursor,补齐订阅前 publish 的事件
      // (task 触发对话切进去时 Pi 已 streaming 一段时间,中间事件不会丢)
      const cursor = convMapRef.current[id]?.lastEventId ?? null;
      const off = subscribeConversation(
        id,
        {
          onEvent: (ev, eventId) => {
            applyEvent(id, ev);
            if (eventId) {
              updateConv(id, (s) =>
                s.lastEventId === eventId ? s : { ...s, lastEventId: eventId },
              );
            }
          },
          onError: () =>
            updateConv(id, (s) => ({ ...s, streamError: i18n.t('chat.sse_reconnect') })),
          onOpen: () => {
            updateConv(id, (s) => ({ ...s, streamError: null }));
            // task ▶ 立即执行的 inline 模式:SSE 订阅确认建立后,立刻把 pendingPrompt 发出去。
            // 跟手动新建对话一致 —— 用户身份的 sendMessage,Pi 启动前 SSE 已在 EventBus 注册。
            if (id !== activeIdRef.current) return;
            if (pendingPromptSentRef.current.has(id)) return;
            const key = `efy:pendingPrompt:${id}`;
            const prompt = typeof window !== 'undefined' ? sessionStorage.getItem(key) : null;
            if (!prompt) return;
            sessionStorage.removeItem(key);
            pendingPromptSentRef.current.add(id);
            void sendRef.current?.(prompt);
          },
        },
        cursor,
      );
      current.set(id, off);
    }
  }, [subscribedIds, applyEvent, updateConv]);

  useEffect(
    () => () => {
      for (const off of subsRef.current.values()) off();
      subsRef.current.clear();
    },
    [],
  );

  // ─── actions ────────────────────────────────────────────────────────

  const send = useCallback(
    async (text: string, opts?: SendOptions) => {
      if (!activeId) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      const tmpId = `tmp-${Date.now()}`;
      const level = opts?.thinkingLevel ?? 'medium';
      updateConv(activeId, (s) => ({
        ...s,
        thinkingLevel: level,
        turnStartedAt: Date.now(),
        messages: s.messages.concat({
          id: tmpId,
          conversationId: activeId,
          role: 'user',
          content: trimmed,
          status: 'completed',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
      }));
      // 立刻启动 elapsed tick(SSE runtime.state streaming 会重叠 — 无影响)
      startElapsedTick(activeId);
      try {
        await api(`/api/conversations/${activeId}/messages`, {
          method: 'POST',
          body: JSON.stringify({
            content: trimmed,
            ...(opts?.thinkingLevel ? { thinkingLevel: opts.thinkingLevel } : {}),
          }),
        });
      } catch (e) {
        const msg =
          e instanceof ApiError
            ? (e.body as { message?: string })?.message ?? e.message
            : String(e);
        updateConv(activeId, (s) => ({
          ...s,
          streamError: i18n.t('chat.send_fail', { msg }),
          messages: s.messages.filter((m) => m.id !== tmpId),
        }));
        disarmStuckTimer();
        stopElapsedTick();
      }
    },
    [activeId, updateConv, startElapsedTick, disarmStuckTimer, stopElapsedTick],
  );

  // 同步 send 到 ref · 供 SSE onOpen callback 触发 pendingPrompt 自动发送
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  const abort = useCallback(async () => {
    if (!activeId) return;
    try {
      await api(`/api/conversations/${activeId}/abort`, { method: 'POST' });
      disarmStuckTimer();
      stopElapsedTick();
      // 乐观更新:立刻把当前 streaming 的 assistant message 标 interrupted,
      // runtimeStatus 改 idle —— 不等 SSE,UI 立即响应
      updateConv(activeId, (s) => {
        const next = s.messages.slice();
        for (let i = next.length - 1; i >= 0; i--) {
          const m = next[i]!;
          if (m.role === 'assistant' && (m.status === 'streaming' || m._streaming)) {
            next[i] = { ...m, status: 'interrupted', _streaming: false, _thinkingStreaming: false };
            break;
          }
        }
        return { ...s, messages: next, runtimeStatus: 'idle', turnStartedAt: null };
      });
    } catch (e) {
      const msg = (e as Error).message;
      updateConv(activeId, (s) => ({ ...s, streamError: i18n.t('chat.abort_fail', { msg }) }));
    }
  }, [activeId, disarmStuckTimer, stopElapsedTick, updateConv]);

  /**
   * Force reset · 卡死时的最后手段。强 kill Pi + DB 状态 reset · 不等 abort 通路。
   * abort 也卡时(Pi 已死或 response 永不来)用这个。
   */
  const resetRuntime = useCallback(async () => {
    if (!activeId) return;
    try {
      await api(`/api/conversations/${activeId}/reset-runtime`, { method: 'POST' });
      disarmStuckTimer();
      stopElapsedTick();
      // 乐观更新:同 abort · 把所有 streaming 的 assistant message 标 interrupted
      updateConv(activeId, (s) => {
        const next = s.messages.map((m) =>
          m.role === 'assistant' && (m.status === 'streaming' || m._streaming)
            ? { ...m, status: 'interrupted' as const, _streaming: false, _thinkingStreaming: false }
            : m,
        );
        return {
          ...s,
          messages: next,
          runtimeStatus: 'idle' as RuntimeStatus,
          turnStartedAt: null,
          streamError: null,
        };
      });
    } catch (e) {
      const msg = (e as Error).message;
      updateConv(activeId, (s) => ({ ...s, streamError: i18n.t('chat.reset_runtime_fail', { msg }) }));
    }
  }, [activeId, disarmStuckTimer, stopElapsedTick, updateConv]);

  const clearMessagesLocal = useCallback(() => {
    if (!activeId) return;
    updateConv(activeId, (s) => ({ ...s, messages: [] }));
  }, [activeId, updateConv]);

  const appendSystemMessage = useCallback(
    (
      content: string,
      extra?: Partial<Pick<StreamMessage, '_compacting' | '_compactDetails' | '_compactError'>>,
    ): string => {
      if (!activeId) return '';
      const id = `sys-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      updateConv(activeId, (s) => ({
        ...s,
        messages: s.messages.concat({
          id,
          conversationId: activeId,
          role: 'system',
          content,
          status: 'completed',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          _system: true,
          ...(extra ?? {}),
        }),
      }));
      return id;
    },
    [activeId, updateConv],
  );

  const updateMessageLocal = useCallback(
    (messageId: string, patch: Partial<StreamMessage>) => {
      if (!activeId) return;
      updateConv(activeId, (s) => {
        const idx = s.messages.findIndex((m) => m.id === messageId);
        if (idx < 0) return s;
        const next = s.messages.slice();
        next[idx] = { ...next[idx]!, ...patch };
        return { ...s, messages: next };
      });
    },
    [activeId, updateConv],
  );

  const switchConversation = useCallback(
    (newId: string) => {
      if (!newId) return;
      // 同 conv 不动 · 避免无意义的 state churn 触发下游 effect
      if (newId === activeIdRef.current) return;
      if (import.meta.env.DEV) {
        // eslint-disable-next-line no-console
        console.debug('[chat-ctx] switchConversation', {
          from: activeIdRef.current,
          to: newId,
        });
      }
      // 切换前显式清旧 conv 的 transient state(stuck banner + elapsed counter)
      // 避免旧 conv 的 30s timer 在切换后误触发,或 elapsed 数继续展示旧值
      disarmStuckTimer();
      stopElapsedTick();
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.set('conversationId', newId);
        window.history.replaceState({}, '', url.toString());
      }
      setActiveId(newId);
    },
    [disarmStuckTimer, stopElapsedTick],
  );

  const createNew = useCallback(async () => {
    try {
      const created = await api<ConversationDetailDto>('/api/conversations', { method: 'POST' });
      updateConv(created.id, (s) => ({
        ...s,
        detail: created,
        messages: created.messages.map(hydrateMessage),
        runtimeStatus: created.runtimeStatus,
        loaded: true,
      }));
      queryClient.invalidateQueries({ queryKey: ['conversations', 'recent'] });
      switchConversation(created.id);
    } catch (e) {
      if (activeId) {
        updateConv(activeId, (s) => ({
          ...s,
          streamError: i18n.t('chat.new_conv_fail', { msg: (e as Error).message }),
        }));
      }
    }
  }, [queryClient, switchConversation, updateConv, activeId]);

  const rename = useCallback(
    async (title: string) => {
      if (!activeId) return;
      const trimmed = title.trim();
      if (!trimmed) return;
      try {
        const updated = await api<ConversationDetailDto>(`/api/conversations/${activeId}`, {
          method: 'PATCH',
          body: JSON.stringify({ title: trimmed }),
        });
        updateConv(activeId, (s) => ({
          ...s,
          detail: s.detail ? { ...s.detail, title: updated.title } : updated,
        }));
        queryClient.invalidateQueries({ queryKey: ['conversations'] });
      } catch (e) {
        updateConv(activeId, (s) => ({
          ...s,
          streamError: i18n.t('chat.rename_fail', { msg: (e as Error).message }),
        }));
      }
    },
    [activeId, queryClient, updateConv],
  );

  const workspaceRole: ConversationContextValue['workspaceRole'] = useMemo(() => {
    if (!me.data || !detail) return null;
    if (me.data.systemRole === 'admin') return 'admin';
    const m = me.data.workspaces.find((w) => w.id === detail.workspace.id);
    return m?.role ?? null;
  }, [me.data, detail]);
  const isViewer = workspaceRole === 'viewer';

  const value = useMemo<ConversationContextValue>(
    () => ({
      id: activeId,
      detail,
      loading,
      error,
      messages,
      runtimeStatus,
      streamError,
      stuck,
      streamingElapsedMs,
      send,
      abort,
      resetRuntime,
      clearMessagesLocal,
      appendSystemMessage,
      updateMessageLocal,
      switchConversation,
      createNew,
      rename,
      workspaceRole,
      isViewer,
    }),
    [
      activeId,
      detail,
      loading,
      error,
      messages,
      runtimeStatus,
      streamError,
      stuck,
      streamingElapsedMs,
      send,
      abort,
      resetRuntime,
      clearMessagesLocal,
      appendSystemMessage,
      updateMessageLocal,
      switchConversation,
      createNew,
      rename,
      workspaceRole,
      isViewer,
    ],
  );

  return <ConversationContext.Provider value={value}>{children}</ConversationContext.Provider>;
}

// ─── 纯函数 helpers ───────────────────────────────────────────────────

function applyEventToConv(
  s: ConvState,
  convId: string,
  ev: PlatformAgentEvent,
): ConvState {
  switch (ev.type) {
    case 'runtime.state':
      return {
        ...s,
        runtimeStatus: ev.state,
        ...(ev.state === 'streaming' && s.turnStartedAt == null
          ? { turnStartedAt: Date.now() }
          : {}),
        ...(ev.state !== 'streaming' && ev.state !== 'starting'
          ? { turnStartedAt: null }
          : {}),
      };
    case 'runtime.error':
      return { ...s, streamError: ev.message };
    case 'message.system.created': {
      if (s.messages.find((m) => m.id === ev.messageId)) return s;
      const raw = (ev.raw ?? {}) as Record<string, unknown>;
      const isCompact = raw.kind === 'compact';
      // 移除所有 _compacting=true 的临时占位
      const cleaned = isCompact
        ? s.messages.filter((m) => !m._compacting)
        : s.messages;
      const compactDetails =
        isCompact && raw.success === true
          ? {
              tokensBefore:
                typeof raw.tokensBefore === 'number'
                  ? (raw.tokensBefore as number)
                  : null,
              summary: typeof raw.summary === 'string' ? (raw.summary as string) : null,
              summaryLength:
                typeof raw.summaryLength === 'number' ? (raw.summaryLength as number) : 0,
              durationMs:
                typeof raw.durationMs === 'number' ? (raw.durationMs as number) : 0,
            }
          : undefined;
      const compactError =
        isCompact && raw.success === false
          ? {
              error: typeof raw.error === 'string' ? (raw.error as string) : i18n.t('chat.unknown_error'),
              durationMs:
                typeof raw.durationMs === 'number' ? (raw.durationMs as number) : 0,
            }
          : undefined;
      return {
        ...s,
        messages: cleaned.concat({
          id: ev.messageId,
          conversationId: convId,
          role: 'system',
          content: ev.content,
          status: 'completed',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          _system: true,
          ...(compactDetails ? { _compactDetails: compactDetails } : {}),
          ...(compactError ? { _compactError: compactError } : {}),
        }),
      };
    }
    case 'message.user.created': {
      const last = s.messages[s.messages.length - 1];
      if (
        last &&
        last.role === 'user' &&
        last.content === ev.content &&
        last.id.startsWith('tmp-')
      ) {
        const next = s.messages.slice(0, -1).concat({ ...last, id: ev.messageId });
        return { ...s, messages: next };
      }
      if (s.messages.find((m) => m.id === ev.messageId)) return s;
      return {
        ...s,
        messages: s.messages.concat({
          id: ev.messageId,
          conversationId: convId,
          role: 'user',
          content: ev.content,
          status: 'completed',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
      };
    }
    case 'message.assistant.started': {
      // Idempotent · SSE 重连 + replay cursor 可能让同一 messageId 推 2 次 ·
      // 之前没去重导致 messages 数组有重复 id · react-virtuoso 报
      // "two children with same key" + 视觉上像两个对话渲染到一起
      if (s.messages.some((m) => m.id === ev.messageId)) {
        return { ...s, currentAssistantId: ev.messageId };
      }
      return {
        ...s,
        currentAssistantId: ev.messageId,
        messages: s.messages.concat({
          id: ev.messageId,
          conversationId: convId,
          role: 'assistant',
          content: '',
          status: 'streaming',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          _streaming: true,
        }),
      };
    }
    case 'message.assistant.delta': {
      const idx = s.messages.findIndex((m) => m.id === ev.messageId);
      if (idx < 0) {
        return {
          ...s,
          messages: s.messages.concat({
            id: ev.messageId,
            conversationId: convId,
            role: 'assistant',
            content: ev.delta,
            status: 'streaming',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            _streaming: true,
          }),
        };
      }
      const next = s.messages.slice();
      next[idx] = {
        ...next[idx]!,
        content: (next[idx]!.content ?? '') + ev.delta,
      };
      return { ...s, messages: next };
    }
    case 'message.assistant.completed': {
      const start = s.turnStartedAt;
      const duration = start ? Math.max(0, Date.now() - start) : undefined;
      const idx = s.messages.findIndex((m) => m.id === ev.messageId);
      let messages: StreamMessage[];
      if (idx < 0) {
        messages = s.messages.concat({
          id: ev.messageId,
          conversationId: convId,
          role: 'assistant',
          content: ev.content,
          status: 'completed',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          ...(duration !== undefined ? { _durationMs: duration } : {}),
        });
      } else {
        messages = s.messages.slice();
        messages[idx] = {
          ...messages[idx]!,
          content: ev.content,
          status: 'completed',
          _streaming: false,
          _thinkingStreaming: false,
          ...(duration !== undefined ? { _durationMs: duration } : {}),
        };
      }
      return { ...s, messages, turnStartedAt: null };
    }
    case 'thinking.delta':
      if (s.thinkingLevel === 'off') return s;
      return {
        ...s,
        messages: updateAssistant(s.messages, ev.messageId, (m) => ({
          ...m,
          _thinking: (m._thinking ?? '') + ev.delta,
          _thinkingStreaming: true,
        })),
      };
    case 'thinking.completed':
      if (s.thinkingLevel === 'off') return s;
      return {
        ...s,
        messages: updateAssistant(s.messages, ev.messageId, (m) => ({
          ...m,
          _thinking: ev.content,
          _thinkingStreaming: false,
        })),
      };
    case 'turn.usage':
      return {
        ...s,
        messages: updateAssistant(s.messages, ev.messageId, (m) => ({
          ...m,
          _usage: {
            totalTokens: ev.totalTokens,
            inputTokens: ev.inputTokens,
            outputTokens: ev.outputTokens,
            costUsd: ev.costUsd,
          },
        })),
      };
    case 'tool.started':
      return {
        ...s,
        messages: attachTool(s.messages, s.currentAssistantId, convId, {
          toolCallId: ev.toolCallId,
          name: ev.name,
          args: ev.args,
          status: 'running',
        }),
      };
    case 'tool.updated':
      return {
        ...s,
        messages: mapToolOnMessages(s.messages, ev.toolCallId, (t) => ({
          ...t,
          ...(ev.args !== undefined ? { args: ev.args } : {}),
        })),
      };
    case 'tool.completed':
      return {
        ...s,
        messages: mapToolOnMessages(s.messages, ev.toolCallId, (t) => ({
          ...t,
          result: ev.result,
          isError: ev.isError,
          status: 'completed',
        })),
      };
    default:
      return s;
  }
}

/**
 * detail 加载后,把 detail.messages 合并到现有 cache:
 * - 同 id 的 streaming message,如果 cache 中 content 更长,保留 cache 版(SSE 已经累积了)
 * - completed 的 message 用 detail 版(权威)
 * - cache 中独有的(_streaming 临时 tmp- 等)保留
 */
function mergeMessagesFromDetail(
  fromDetail: StreamMessage[],
  cache: StreamMessage[],
): StreamMessage[] {
  if (cache.length === 0) return fromDetail;
  const cacheById = new Map(cache.map((m) => [m.id, m]));
  const merged: StreamMessage[] = [];
  const seenIds = new Set<string>();
  for (const dm of fromDetail) {
    const cm = cacheById.get(dm.id);
    if (cm) {
      // 同 id:streaming 的保留 cache(content 可能更长)
      if (cm._streaming || (cm.content?.length ?? 0) > (dm.content?.length ?? 0)) {
        merged.push(cm);
      } else {
        // detail 是 completed,但要保留 cache 上的临时字段(_tools/_thinking 等)
        merged.push({
          ...dm,
          ...(cm._tools ? { _tools: cm._tools } : {}),
          ...(cm._thinking ? { _thinking: cm._thinking } : {}),
          ...(cm._usage ? { _usage: cm._usage } : {}),
        });
      }
      seenIds.add(dm.id);
    } else {
      merged.push(dm);
      seenIds.add(dm.id);
    }
  }
  // cache 中独有的(tmp-/sys-/还没在 detail 里的 streaming message)追加到末尾
  for (const cm of cache) {
    if (!seenIds.has(cm.id)) merged.push(cm);
  }
  return merged;
}

/** 加载历史 message 时,把 raw 中的 thinking/tools/usage/compact 提到顶层显示字段 */
function hydrateMessage(m: MessageDto): StreamMessage {
  if (!m.raw) return m;
  const out: StreamMessage = { ...m };
  // system message 的 compact 子类型
  if (m.role === 'system' && m.raw.kind === 'compact') {
    out._system = true;
    if (m.raw.success === true) {
      out._compactDetails = {
        tokensBefore: m.raw.tokensBefore ?? null,
        summary: m.raw.summary ?? null,
        summaryLength: m.raw.summaryLength ?? 0,
        durationMs: m.raw.durationMs ?? 0,
      };
    } else if (m.raw.success === false) {
      out._compactError = {
        error: m.raw.error ?? i18n.t('chat.unknown_error'),
        durationMs: m.raw.durationMs ?? 0,
      };
    }
    return out; // compact system message 不再继续解 thinking/tools 等
  }
  const offTurn = m.raw.thinkingLevel === 'off';
  if (!offTurn && typeof m.raw.thinking === 'string') out._thinking = m.raw.thinking;
  if (Array.isArray(m.raw.tools)) {
    // 兜底:message.status='completed' 时,任何残留 'running' 的工具都是
    // 后端 fire-and-forget race 或事件丢失留下的脏状态 —— 强制视为 completed+isError,
    // 否则前端永久转圈。
    const messageDone = m.status === 'completed' || m.status === 'interrupted';
    out._tools = m.raw.tools.map((t) => {
      if (messageDone && t.status === 'running') {
        return {
          toolCallId: t.toolCallId,
          name: t.name,
          args: t.args,
          result: typeof t.result === 'string' && t.result.length > 0 ? t.result : '(tool result not received)',
          isError: true,
          status: 'completed',
        };
      }
      return {
        toolCallId: t.toolCallId,
        name: t.name,
        args: t.args,
        result: t.result,
        isError: t.isError,
        status: t.status,
      };
    });
  }
  if (m.raw.usage) out._usage = m.raw.usage;
  if (typeof m.raw.durationMs === 'number') out._durationMs = m.raw.durationMs;
  return out;
}

function updateAssistant(
  prev: StreamMessage[],
  messageId: string,
  fn: (m: StreamMessage) => StreamMessage,
): StreamMessage[] {
  let idx = prev.findIndex((m) => m.id === messageId);
  if (idx < 0) {
    for (let i = prev.length - 1; i >= 0; i--) {
      if (prev[i]!.role === 'assistant') {
        idx = i;
        break;
      }
    }
  }
  if (idx < 0) return prev;
  const next = prev.slice();
  next[idx] = fn(next[idx]!);
  return next;
}

function attachTool(
  prev: StreamMessage[],
  assistantId: string | null,
  convId: string,
  tool: ToolEvent,
): StreamMessage[] {
  let idx = assistantId ? prev.findIndex((m) => m.id === assistantId) : -1;
  if (idx < 0) {
    for (let i = prev.length - 1; i >= 0; i--) {
      if (prev[i]!.role === 'assistant') {
        idx = i;
        break;
      }
    }
  }
  if (idx < 0) {
    return prev.concat({
      id: `tool-${tool.toolCallId}`,
      conversationId: convId,
      role: 'assistant',
      content: '',
      status: 'streaming',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      _streaming: true,
      _tools: [tool],
    });
  }
  const next = prev.slice();
  const target = next[idx]!;
  const tools = target._tools ?? [];
  if (tools.find((t) => t.toolCallId === tool.toolCallId)) return prev;
  next[idx] = { ...target, _tools: tools.concat(tool) };
  return next;
}

function mapToolOnMessages(
  prev: StreamMessage[],
  toolCallId: string,
  fn: (t: ToolEvent) => ToolEvent,
): StreamMessage[] {
  let changed = false;
  const next = prev.map((m) => {
    if (!m._tools) return m;
    let mutated = false;
    const tools = m._tools.map((t) => {
      if (t.toolCallId !== toolCallId) return t;
      mutated = true;
      return fn(t);
    });
    if (!mutated) return m;
    changed = true;
    return { ...m, _tools: tools };
  });
  return changed ? next : prev;
}
