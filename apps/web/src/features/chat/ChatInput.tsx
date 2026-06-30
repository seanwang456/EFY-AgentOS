import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useConversation, type ThinkingLevel } from './conversation-context';
import { SlashCommandMenu } from './SlashCommandMenu';
import { useSlashRegistry } from './use-slash-registry';
import {
  filterCommands,
  tryParseCommand,
  type SlashCommand,
  type SlashContext,
} from './slash-commands';

interface Props {
  /** 流式状态:Pi 正在回复 — 输入框允许排队,发送按钮变成中止 */
  streaming?: boolean;
}

const LINE_HEIGHT_PX = 22;
const MIN_ROWS = 1;
const MAX_ROWS = 6;

const THINKING_LEVEL_KEY = 'efy:thinkingLevel';
const THINKING_VALUES: ReadonlyArray<ThinkingLevel> = ['off', 'low', 'medium', 'high'];

export function ChatInput({ streaming }: Props) {
  const { t } = useTranslation();
  const {
    id,
    abort,
    createNew,
    appendSystemMessage,
    updateMessageLocal,
    send,
    streamingElapsedMs,
    isViewer,
  } = useConversation();
  const registry = useSlashRegistry();
  const [value, setValue] = useState('');
  const [menuIndex, setMenuIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [thinkingLevel, setThinkingLevelState] = useState<ThinkingLevel>(() => {
    if (typeof localStorage === 'undefined') return 'medium';
    const v = localStorage.getItem(THINKING_LEVEL_KEY);
    return v === 'off' || v === 'low' || v === 'medium' || v === 'high' ? v : 'medium';
  });
  const setThinkingLevel = (l: ThinkingLevel) => {
    setThinkingLevelState(l);
    try {
      localStorage.setItem(THINKING_LEVEL_KEY, l);
    } catch {
      /* ignore */
    }
  };
  const taRef = useRef<HTMLTextAreaElement>(null);
  const modalTaRef = useRef<HTMLTextAreaElement>(null);

  const slashOpen = value.startsWith('/');
  const candidates = useMemo(() => {
    if (!slashOpen) return [];
    const query = value.slice(1).split(/\s+/, 1)[0] ?? '';
    return filterCommands(query, registry);
  }, [slashOpen, value, registry]);
  const selectedIndex = candidates.length > 0 ? Math.min(menuIndex, candidates.length - 1) : 0;

  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    const lines = Math.min(MAX_ROWS, Math.max(MIN_ROWS, Math.ceil(ta.scrollHeight / LINE_HEIGHT_PX)));
    ta.style.height = `${lines * LINE_HEIGHT_PX + 16}px`;
  }, [value, expanded]);

  useEffect(() => {
    if (expanded) modalTaRef.current?.focus();
  }, [expanded]);

  const buildCtx = (): SlashContext | null => {
    if (!id) return null;
    return {
      conversationId: id,
      abort,
      createNew,
      appendSystemMessage,
      updateMessage: updateMessageLocal,
      registry,
    };
  };

  const runCommand = async (cmd: SlashCommand) => {
    const ctx = buildCtx();
    if (!ctx) return;
    setValue('');
    setMenuIndex(0);
    setExpanded(false);
    try {
      await cmd.exec(ctx);
    } catch (e) {
      appendSystemMessage(
        t('chat.cmd_exec_failed', { name: cmd.name, msg: (e as Error).message }),
      );
    }
  };

  const submit = async () => {
    const trimmed = value.trim();
    if (!trimmed) return;

    const parsed = tryParseCommand(trimmed, registry);
    if (parsed) {
      await runCommand(parsed);
      return;
    }

    const text = value;
    setValue('');
    setExpanded(false);
    await send(text, { thinkingLevel });
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashOpen && candidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMenuIndex((i) => (i + 1) % candidates.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMenuIndex((i) => (i - 1 + candidates.length) % candidates.length);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setValue('');
        setMenuIndex(0);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const picked = candidates[selectedIndex];
        if (picked) void runCommand(picked);
        return;
      }
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    }
    if (e.key === 'Escape' && expanded) {
      e.preventDefault();
      setExpanded(false);
    }
  };

  const placeholder = streaming
    ? t('chat.input_placeholder_streaming')
    : t('chat.input_placeholder_default');

  const hasText = value.trim().length > 0;

  return (
    <>
      <div className="border-t border-hairline bg-canvas py-3 relative">
        <div className="max-w-4xl mx-auto px-6 relative">
          {slashOpen && (
            <SlashCommandMenu
              items={candidates}
              selectedIndex={selectedIndex}
              onSelect={(cmd) => void runCommand(cmd)}
              onHover={(i) => setMenuIndex(i)}
            />
          )}

          {isViewer && (
            <div className="mb-2 px-3 py-1.5 rounded-md bg-surface border border-hairline text-[12px] text-stone flex items-center gap-2">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="10" />
                <path d="M12 8v4M12 16h.01" />
              </svg>
              {t('chat.viewer_readonly')}
            </div>
          )}
          <div
            className={
              'rounded-xl border border-hairline bg-surface focus-within:bg-canvas focus-within:border-ink focus-within:shadow-soft transition-all ' +
              (isViewer ? 'opacity-60 pointer-events-none' : '')
            }
          >
            <textarea
              ref={taRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={onKey}
              placeholder={isViewer ? t('chat.viewer_placeholder') : placeholder}
              rows={1}
              disabled={isViewer}
              className="w-full bg-transparent resize-none px-3 pt-2 pb-0.5 text-[13px] leading-[20px] outline-none placeholder:text-stone overflow-y-auto"
              style={{ maxHeight: `${MAX_ROWS * LINE_HEIGHT_PX + 16}px` }}
            />
            <div className="flex items-center justify-between gap-2 px-1.5 pb-1.5">
              <div className="flex items-center gap-0.5 text-stone min-w-0">
                <button
                  type="button"
                  onClick={() => setExpanded(true)}
                  title={t('chat.expand_aria')}
                  aria-label={t('chat.expand_aria')}
                  className="w-7 h-7 rounded-full hover:bg-hairline-soft inline-flex items-center justify-center text-[12px] transition-colors shrink-0"
                >
                  ⤢
                </button>
                {streaming && (
                  <span className="ml-1 inline-flex items-center gap-1.5 text-[11px] text-slate truncate">
                    <span className="w-1.5 h-1.5 rounded-full bg-coral animate-pulse" />
                    {t('chat.pi_replying', { elapsed: formatElapsed(streamingElapsedMs) })}
                  </span>
                )}
                {!streaming && slashOpen && (
                  <span className="ml-1 text-[11px] text-slate">{t('chat.slash_mode_hint')}</span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <ThinkingLevelPicker value={thinkingLevel} onChange={setThinkingLevel} />
                <SendOrStopButton
                  streaming={streaming}
                  hasText={hasText}
                  onSend={() => void submit()}
                  onAbort={() => void abort()}
                />
              </div>
            </div>
          </div>
          <p className="text-[10px] text-stone mt-1.5 px-1">
            {streaming ? t('chat.send_help_streaming') : <span>{t('chat.send_help_default')}</span>}
          </p>
        </div>
      </div>

      {expanded && (
        <div
          className="fixed inset-0 z-50 bg-ink/40 backdrop-blur-sm flex items-center justify-center p-8"
          onClick={() => setExpanded(false)}
        >
          <div
            className="bg-canvas rounded-xl w-full max-w-3xl max-h-[80vh] flex flex-col shadow-2xl border border-hairline"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="px-5 py-4 border-b border-hairline flex items-center justify-between">
              <h3 className="text-[16px] font-semibold text-ink">{t('chat.edit_msg_title')}</h3>
              <button
                onClick={() => setExpanded(false)}
                className="w-8 h-8 rounded-full hover:bg-surface text-stone hover:text-ink inline-flex items-center justify-center text-lg"
                title={t('chat.modal_close_title')}
                aria-label={t('chat.modal_close_aria')}
              >
                ×
              </button>
            </header>
            <textarea
              ref={modalTaRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={onKey}
              placeholder={placeholder}
              className="flex-1 p-6 text-[15px] leading-[1.6] resize-none outline-none bg-canvas"
            />
            <footer className="px-5 py-3 border-t border-hairline flex items-center justify-between gap-3 text-[12px] text-stone">
              <span>{t('chat.modal_help')}</span>
              <div className="flex items-center gap-2">
                <ThinkingLevelPicker value={thinkingLevel} onChange={setThinkingLevel} />
                <SendOrStopButton
                  streaming={streaming}
                  hasText={hasText}
                  onSend={() => void submit()}
                  onAbort={() => void abort()}
                />
              </div>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}

function ThinkingLevelPicker({
  value,
  onChange,
}: {
  value: ThinkingLevel;
  onChange: (v: ThinkingLevel) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="inline-flex items-center bg-hairline-soft rounded-full p-0.5 text-[10px]"
      role="radiogroup"
      aria-label={t('chat.thinking_level_aria')}
      title={t('chat.thinking_level_aria')}
    >
      {THINKING_VALUES.map((l) => (
        <button
          key={l}
          type="button"
          role="radio"
          aria-checked={value === l}
          onClick={() => onChange(l)}
          title={t(`chat.thinking_${l}_title`)}
          className={
            'px-1.5 h-5 rounded-full transition-colors font-medium ' +
            (value === l
              ? 'bg-canvas text-ink shadow-soft'
              : 'text-stone hover:text-ink')
          }
        >
          {t(`chat.thinking_${l}_label`)}
        </button>
      ))}
    </div>
  );
}

function SendOrStopButton({
  streaming,
  hasText,
  onSend,
  onAbort,
}: {
  streaming: boolean | undefined;
  hasText: boolean;
  onSend: () => void;
  onAbort: () => void;
}) {
  const { t } = useTranslation();
  if (streaming) {
    return (
      <button
        type="button"
        onClick={onAbort}
        title={t('chat.abort_aria')}
        aria-label={t('chat.abort_aria')}
        className="w-7 h-7 rounded-full bg-primary text-canvas hover:bg-charcoal inline-flex items-center justify-center transition-colors shrink-0"
      >
        <svg width="11" height="11" viewBox="0 0 14 14" aria-hidden="true">
          <rect x="3" y="3" width="8" height="8" rx="1.5" fill="currentColor" />
        </svg>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onSend}
      disabled={!hasText}
      title={hasText ? t('chat.send_title') : t('chat.send_empty_title')}
      aria-label={t('chat.send_aria')}
      className={
        'w-7 h-7 rounded-full inline-flex items-center justify-center transition-colors shrink-0 ' +
        (hasText
          ? 'bg-primary text-canvas hover:bg-charcoal'
          : 'bg-hairline text-muted cursor-not-allowed')
      }
    >
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M8 13V3M3.5 7.5L8 3l4.5 4.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

function formatElapsed(ms: number): string {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m${s.toString().padStart(2, '0')}s`;
}
