import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import type {
  CompactDetails,
  CompactError,
  StreamMessage,
  ToolEvent,
  UsageInfo,
} from './conversation-context';

const SCROLL_BOTTOM_THRESHOLD = 48;

export function MessageList({ messages }: { messages: StreamMessage[] }) {
  const { t } = useTranslation();
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const [atBottom, setAtBottom] = useState(true);

  const lastAssistantIdx = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]!.role === 'assistant') return i;
    }
    return -1;
  }, [messages]);

  const jumpToLatest = () => {
    virtuosoRef.current?.scrollToIndex({
      index: messages.length - 1,
      behavior: 'smooth',
      align: 'end',
    });
  };

  if (messages.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-stone text-[14px]">
        {t('chat.empty_messages')}
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 relative">
      <Virtuoso
        ref={virtuosoRef}
        data={messages}
        className="absolute inset-0"
        followOutput="smooth"
        atBottomStateChange={setAtBottom}
        atBottomThreshold={SCROLL_BOTTOM_THRESHOLD}
        increaseViewportBy={{ top: 400, bottom: 800 }}
        itemContent={(i, m) => (
          <div className="max-w-4xl mx-auto px-6 py-2.5">
            <MessageBubble message={m} isLastAssistant={i === lastAssistantIdx} />
          </div>
        )}
        computeItemKey={(_i, m) => m.id}
      />
      {!atBottom && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute left-1/2 -translate-x-1/2 bottom-4 h-9 w-9 rounded-full bg-canvas border border-hairline shadow-soft text-stone hover:text-ink hover:bg-surface flex items-center justify-center transition-colors"
          title={t('chat.jump_latest_aria')}
          aria-label={t('chat.jump_latest_aria')}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <path
              d="M3 5l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
    </div>
  );
}

function MessageBubble({
  message,
  isLastAssistant: _isLastAssistant,
}: {
  message: StreamMessage;
  isLastAssistant: boolean;
}) {
  const { t } = useTranslation();
  const isUser = message.role === 'user';
  const isSystem = message.role === 'system';
  const isInterrupted = message.status === 'interrupted';
  const isStreaming = message.status === 'streaming' || message._streaming;
  const tools = message._tools ?? [];
  const thinking = message._thinking ?? '';
  const thinkingStreaming = !!message._thinkingStreaming;

  if (isSystem) {
    if (message._compacting) {
      return <CompactingLine label={message.content || t('chat.compact_placeholder')} />;
    }
    if (message._compactDetails) {
      return <CompactDoneLine details={message._compactDetails} />;
    }
    if (message._compactError) {
      return <CompactErrorLine err={message._compactError} />;
    }
    return (
      <div className="flex justify-center">
        <div className="max-w-3xl w-full px-4 py-2.5 rounded-xl bg-surface border border-hairline text-[13px] text-charcoal">
          <div className="prose prose-sm max-w-none prose-p:my-1 prose-ul:my-1 prose-pre:my-1.5 prose-code:bg-canvas prose-code:before:content-none prose-code:after:content-none prose-code:px-1 prose-code:rounded prose-code:text-[0.85em] prose-headings:my-1.5 prose-table:my-2">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
          </div>
        </div>
      </div>
    );
  }

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] px-4 py-2.5 bg-primary text-canvas rounded-2xl rounded-br-md text-[14px] leading-relaxed whitespace-pre-wrap break-words">
          {message.content || <span className="text-canvas/60 italic">…</span>}
        </div>
      </div>
    );
  }

  const hasContent = !!message.content;
  const hasThinking = !!thinking;
  // 派生兜底:message 已结束(completed/interrupted 且非 streaming)时,
  // 若 tool 仍 'running' 视为 tool result 丢失 —— errored completed。
  // 防御 SSE 漏掉 tool.completed / DB raw.tools 卡 running 两种情况。
  const messageDone =
    !isStreaming &&
    (message.status === 'completed' || message.status === 'interrupted');
  const effectiveTools = useMemo(
    () =>
      messageDone
        ? tools.map((tl) =>
            tl.status === 'running'
              ? ({
                  ...tl,
                  status: 'completed' as const,
                  isError: true,
                  result:
                    typeof tl.result === 'string' && tl.result.length > 0
                      ? tl.result
                      : '(tool result not received)',
                } as ToolEvent)
              : tl,
          )
        : tools,
    [tools, messageDone],
  );
  const hasTools = effectiveTools.length > 0;
  const showThinkingStatus = isStreaming && !hasContent && !hasTools && !hasThinking;
  const showReplying = isStreaming && hasContent;

  return (
    <div className="flex justify-start">
      <div className="flex flex-col gap-2 min-w-0 w-full">
        {showThinkingStatus && (
          <span className="text-[12px] text-stone inline-flex items-center self-start">
            {t('chat.pi_thinking')}
            <span className="inline-flex ml-1">
              <span className="animate-bounce" style={{ animationDelay: '0ms' }}>.</span>
              <span className="animate-bounce" style={{ animationDelay: '120ms' }}>.</span>
              <span className="animate-bounce" style={{ animationDelay: '240ms' }}>.</span>
            </span>
          </span>
        )}
        {hasThinking && (
          <ThinkingCard content={thinking} streaming={thinkingStreaming} />
        )}
        {hasTools && (
          <div className="flex flex-col gap-1.5">
            {effectiveTools.map((tl) => (
              <ToolCard key={tl.toolCallId} tool={tl} />
            ))}
          </div>
        )}
        {showReplying && (
          <span className="text-[12px] text-stone inline-flex items-center self-start">
            <span className="w-1.5 h-1.5 rounded-full bg-coral animate-pulse mr-1.5" />
            {t('chat.pi_replying_short')}
          </span>
        )}
        {hasContent && (
          <div className="text-ink text-[14px] leading-relaxed">
            <div className="prose prose-sm max-w-none prose-p:my-1.5 prose-ul:my-1.5 prose-ol:my-1.5 prose-pre:my-2 prose-pre:bg-surface prose-pre:text-ink prose-pre:border prose-pre:border-hairline prose-code:before:content-none prose-code:after:content-none prose-code:bg-surface prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-code:text-[0.85em] prose-a:text-brand prose-headings:my-2 prose-headings:font-semibold">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
            </div>
          </div>
        )}
        {isInterrupted && (
          <p className="text-[11px] text-coral font-medium">{t('chat.interrupted')}</p>
        )}
        {!isStreaming && hasContent && (
          <MessageFooter
            content={message.content}
            durationMs={message._durationMs}
            usage={message._usage}
          />
        )}
      </div>
    </div>
  );
}

function MessageFooter({
  content,
  durationMs,
  usage,
}: {
  content: string;
  durationMs?: number;
  usage?: UsageInfo;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  };
  const parts: string[] = [];
  if (durationMs !== undefined) parts.push(formatDuration(durationMs));
  if (usage?.totalTokens !== undefined) parts.push(`${usage.totalTokens} tokens`);
  if (usage?.costUsd !== undefined && usage.costUsd > 0) {
    parts.push(`$${usage.costUsd.toFixed(4)}`);
  }
  return (
    <div className="flex items-center gap-2 text-[11px] text-stone -mt-0.5">
      <button
        type="button"
        onClick={onCopy}
        className="inline-flex items-center justify-center w-6 h-6 rounded-md hover:bg-surface text-stone hover:text-ink transition-colors"
        title={copied ? t('chat.copy_btn_done_title') : t('chat.copy_btn_title')}
        aria-label={t('chat.copy_btn_aria')}
      >
        {copied ? (
          <svg width="13" height="13" viewBox="0 0 12 12" aria-hidden="true" className="text-success-text">
            <path
              d="M2.5 6.5l2.5 2.5 4.5-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : (
          <svg width="13" height="13" viewBox="0 0 12 12" aria-hidden="true">
            <rect x="3" y="3" width="6.5" height="6.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.1" />
            <path d="M1.5 8.5V2A.5.5 0 012 1.5h6" fill="none" stroke="currentColor" strokeWidth="1.1" />
          </svg>
        )}
      </button>
      {parts.length > 0 && (
        <span className="text-stone">{parts.join(' · ')}</span>
      )}
    </div>
  );
}

function ThinkingCard({ content, streaming }: { content: string; streaming: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(streaming);
  return (
    <div className="self-start max-w-full">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 text-[12px] text-stone hover:text-ink transition-colors"
      >
        {streaming ? (
          <span className="inline-flex items-center">
            <span className="text-stone">{t('chat.thinking_card_streaming')}</span>
            <span className="inline-flex ml-1">
              <span className="animate-bounce" style={{ animationDelay: '0ms' }}>.</span>
              <span className="animate-bounce" style={{ animationDelay: '120ms' }}>.</span>
              <span className="animate-bounce" style={{ animationDelay: '240ms' }}>.</span>
            </span>
          </span>
        ) : (
          <span>{t('chat.thinking_card_label')}</span>
        )}
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          aria-hidden="true"
          className={'transition-transform ' + (open ? 'rotate-90' : '')}
        >
          <path
            d="M3.5 2.5L6.5 5l-3 2.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open && (
        <div className="mt-1.5 pl-3 border-l-2 border-hairline text-[12px] text-slate whitespace-pre-wrap leading-relaxed">
          {content}
        </div>
      )}
    </div>
  );
}

const RESULT_TRUNCATE_THRESHOLD = 8 * 1024;
const RESULT_TRUNCATE_PREVIEW = 4 * 1024;

function ToolCard({ tool }: { tool: ToolEvent }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const [copied, setCopied] = useState(false);
  const running = tool.status === 'running';
  const errored = tool.isError === true;
  const summary = summarizeArgs(tool.args);

  const rawResult =
    tool.result !== undefined && tool.result !== '' ? tool.result : null;
  const prettyResult = rawResult != null ? prettifyResultText(rawResult) : null;
  const needsTruncate =
    prettyResult != null && prettyResult.length > RESULT_TRUNCATE_THRESHOLD;
  const displayedResult =
    needsTruncate && !showFull
      ? prettyResult.slice(0, RESULT_TRUNCATE_PREVIEW)
      : prettyResult;
  const remainingLines =
    needsTruncate && !showFull
      ? (prettyResult ?? '').slice(RESULT_TRUNCATE_PREVIEW).split('\n').length
      : 0;

  const copy = async () => {
    if (!rawResult) return;
    try {
      await navigator.clipboard.writeText(rawResult);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard 失败静默 — 浏览器会自己 prompt 权限 */
    }
  };

  return (
    <div
      className={
        'rounded-xl border border-hairline bg-canvas overflow-hidden text-[12px] self-start max-w-full ' +
        (errored ? 'border-l-2 border-l-danger' : '')
      }
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-surface transition-colors"
      >
        <span className="shrink-0 inline-flex items-center justify-center w-4 h-4">
          {running ? (
            <span className="w-3 h-3 rounded-full border-2 border-stone/30 border-t-coral animate-spin" />
          ) : errored ? (
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="text-danger">
              <path d="M4 4l6 6M10 4l-6 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="text-success-text">
              <path d="M3 7l3 3 5-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </span>
        <code className="font-medium text-ink shrink-0">{tool.name}</code>
        {tool.name === 'spawn_subagent' && (
          <span className="ml-1 text-[10px] text-coral font-medium shrink-0">
            {t('chat.subagent_badge')}
          </span>
        )}
        <span className="text-stone truncate font-mono text-[11px]">
          {summary ? `(${summary})` : ''}
        </span>
        {errored && (
          <span className="ml-1 text-[10px] text-danger font-medium shrink-0">{t('chat.tool_failed')}</span>
        )}
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          aria-hidden="true"
          className={'ml-auto text-stone shrink-0 transition-transform ' + (open ? 'rotate-90' : '')}
        >
          <path d="M3.5 2.5L6.5 5l-3 2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="px-3 pb-3 pt-1 border-t border-hairline-soft bg-surface/50 space-y-2">
          {tool.args !== undefined && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-stone mb-1">args</div>
              <pre className="text-[11px] text-charcoal whitespace-pre-wrap break-all font-mono leading-snug">
                {formatValue(tool.args)}
              </pre>
            </div>
          )}
          {rawResult != null && (
            <div>
              <div className="flex items-center mb-1">
                <span className="text-[10px] uppercase tracking-wider text-stone">
                  {errored ? 'error' : 'result'}
                </span>
                <button
                  type="button"
                  onClick={copy}
                  className="ml-auto text-[10px] text-stone hover:text-ink px-1.5 py-0.5 rounded hover:bg-canvas"
                  title={t('chat.tool_copy_full_title')}
                >
                  {copied ? t('chat.copied') : t('chat.copy')}
                </button>
              </div>
              <pre
                className={
                  'text-[11px] whitespace-pre-wrap break-all font-mono leading-snug ' +
                  (errored ? 'text-danger' : 'text-charcoal')
                }
              >
                {displayedResult}
              </pre>
              {needsTruncate && !showFull && (
                <button
                  type="button"
                  onClick={() => setShowFull(true)}
                  className="mt-1 text-[11px] text-stone hover:text-ink"
                >
                  {t('chat.tool_show_more', { lines: remainingLines })}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CompactingLine({ label }: { label: string }) {
  return (
    <div className="flex justify-start">
      <span className="text-[12px] text-stone inline-flex items-baseline self-start">
        {label}
        <span className="inline-flex ml-0.5">
          <span className="animate-bounce" style={{ animationDelay: '0ms' }}>.</span>
          <span className="animate-bounce" style={{ animationDelay: '120ms' }}>.</span>
          <span className="animate-bounce" style={{ animationDelay: '240ms' }}>.</span>
        </span>
      </span>
    </div>
  );
}

function CompactDoneLine({ details }: { details: CompactDetails }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const hasSummary = !!details.summary && details.summary.trim().length > 0;
  const looksEmpty =
    hasSummary &&
    /\(none\)|No conversation content provided/i.test(details.summary ?? '');
  const stats: string[] = [];
  if (details.tokensBefore != null)
    stats.push(t('chat.compact_tokens_before', { n: details.tokensBefore.toLocaleString() }));
  if (details.summaryLength > 0)
    stats.push(t('chat.compact_summary_len', { n: details.summaryLength.toLocaleString() }));
  stats.push(t('chat.compact_duration', { s: (details.durationMs / 1000).toFixed(1) }));

  return (
    <div className="flex flex-col gap-1.5 self-start max-w-3xl">
      <button
        type="button"
        onClick={() => hasSummary && setOpen((v) => !v)}
        disabled={!hasSummary}
        className={
          'text-[12px] text-left leading-relaxed ' +
          (hasSummary ? 'hover:opacity-80 cursor-pointer' : 'cursor-default')
        }
      >
        <span className="text-success-text">{t('chat.compact_done')}</span>
        <span className="text-stone"> · {stats.join(' · ')}</span>
        {hasSummary && (
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            aria-hidden="true"
            className={
              'inline-block ml-1 align-middle text-stone transition-transform ' +
              (open ? 'rotate-90' : '')
            }
          >
            <path d="M3.5 2.5L6.5 5l-3 2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>
      {open && hasSummary && (
        <div className="ml-3 pl-3 border-l-2 border-hairline">
          <div className="text-[10px] uppercase tracking-wider text-stone mb-1">
            {t('chat.compact_summary_title')}
          </div>
          {looksEmpty && (
            <div className="text-[11px] text-stone italic mb-1.5">
              {t('chat.compact_summary_empty')}
            </div>
          )}
          <pre className="text-[12px] text-slate whitespace-pre-wrap leading-relaxed font-sans break-words">
            {details.summary}
          </pre>
        </div>
      )}
    </div>
  );
}

function CompactErrorLine({ err }: { err: CompactError }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const short = err.error.split('\n')[0]?.slice(0, 100) ?? err.error.slice(0, 100);
  const hasMore = err.error.length > short.length;
  return (
    <div className="flex flex-col gap-1.5 self-start max-w-3xl">
      <button
        type="button"
        onClick={() => hasMore && setOpen((v) => !v)}
        disabled={!hasMore}
        className={
          'text-[12px] text-left leading-relaxed ' +
          (hasMore ? 'hover:opacity-80 cursor-pointer' : 'cursor-default')
        }
      >
        <span className="text-danger">{t('chat.compact_fail_short')}</span>
        <span className="text-stone">
          {' · '}
          {short}
          {' · '}
          {(err.durationMs / 1000).toFixed(1)}s
        </span>
        {hasMore && (
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            aria-hidden="true"
            className={
              'inline-block ml-1 align-middle text-stone transition-transform ' +
              (open ? 'rotate-90' : '')
            }
          >
            <path d="M3.5 2.5L6.5 5l-3 2.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>
      {open && hasMore && (
        <pre className="ml-3 pl-3 border-l-2 border-danger/40 text-[11px] text-danger whitespace-pre-wrap break-words font-mono leading-relaxed">
          {err.error}
        </pre>
      )}
    </div>
  );
}

function prettifyResultText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return text;
  if (trimmed[0] !== '{' && trimmed[0] !== '[') return text;
  try {
    const parsed = JSON.parse(trimmed);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return text;
  }
}

function summarizeArgs(args: unknown): string {
  if (args == null) return '';
  if (typeof args === 'string') return clip(args, 80);
  if (typeof args !== 'object') return String(args);
  const obj = args as Record<string, unknown>;
  const PICK = ['command', 'cmd', 'path', 'file_path', 'filePath', 'pattern', 'query'];
  for (const k of PICK) {
    const v = obj[k];
    if (typeof v === 'string' && v.length > 0) return clip(v, 80);
  }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (typeof v === 'string' && v.length > 0) return clip(v, 80);
  }
  return '';
}

function formatValue(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

function clip(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n - 1) + '…';
}

function formatDuration(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m${s.toString().padStart(2, '0')}s`;
}
