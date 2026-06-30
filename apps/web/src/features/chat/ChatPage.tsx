import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConversation } from './conversation-context';
import { MessageList } from './MessageList';
import { ChatInput } from './ChatInput';
import { runtimeStatusLabel } from './status-label';
import { useWorkspaceUi } from '../../components/workspace-ui-context';

export function ChatPage() {
  const { t } = useTranslation();
  const {
    id,
    detail,
    loading,
    error,
    messages,
    runtimeStatus,
    streamError,
    stuck,
    abort,
    resetRuntime,
    rename,
  } = useConversation();
  const { workspaceCollapsed, setWorkspaceCollapsed } = useWorkspaceUi();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      setDraft(detail?.title ?? '');
      setTimeout(() => inputRef.current?.select(), 0);
    }
  }, [editing, detail?.title]);

  const submitRename = async () => {
    const v = draft.trim();
    setEditing(false);
    if (!v || v === detail?.title) return;
    await rename(v);
  };

  if (loading) {
    return <div className="p-8 text-stone">{t('chat.page_loading')}</div>;
  }
  if (error) {
    return (
      <div className="p-8 text-danger">
        <p>{t('chat.page_error_prefix', { msg: (error as Error).message })}</p>
        <p className="text-stone text-[13px] mt-2">
          {t('chat.page_init_hint_prefix')}
          <code>pnpm dev:api</code>
          {t('chat.page_init_hint_suffix')}
        </p>
      </div>
    );
  }
  if (!detail || !id) return <div className="p-8 text-stone">{t('chat.page_no_conv')}</div>;

  return (
    <>
      <header className="px-6 h-14 border-b border-hairline bg-canvas flex items-center justify-between shrink-0 gap-3">
        {workspaceCollapsed && (
          <button
            type="button"
            onClick={() => setWorkspaceCollapsed(false)}
            className="w-8 h-8 shrink-0 rounded-full hover:bg-surface inline-flex items-center justify-center text-stone hover:text-ink transition-colors"
            title={t('chat.header_expand_workspace')}
            aria-label={t('chat.header_expand_workspace')}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path
                d="M5 3l4 4-4 4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
        <div className="min-w-0 flex-1">
          {editing ? (
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => void submitRename()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void submitRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setEditing(false);
                }
              }}
              maxLength={200}
              className="w-full max-w-md text-[15px] font-semibold border border-ink rounded-md px-2 py-0.5 outline-none"
            />
          ) : (
            <h1
              onDoubleClick={() => setEditing(true)}
              title={t('chat.header_rename_hint')}
              className="text-[15px] font-semibold text-ink truncate cursor-text select-none hover:bg-surface rounded-md px-1.5 -mx-1.5 py-0.5"
            >
              {detail.title}
            </h1>
          )}
          <p className="text-[11px] text-stone truncate mt-0.5">
            {detail.piSessionFile && (
              <code className="bg-surface px-1.5 py-0.5 rounded text-[10px]">
                {detail.piSessionFile.split('/').pop()}
              </code>
            )}
          </p>
        </div>
        <span
          title={runtimeStatus}
          className={
            'px-2.5 py-0.5 rounded-full text-[11px] font-semibold ml-3 shrink-0 ' +
            (runtimeStatus === 'streaming'
              ? 'bg-coral/10 text-coral'
              : runtimeStatus === 'error'
                ? 'bg-danger/10 text-danger'
                : runtimeStatus === 'stopped'
                  ? 'bg-surface text-stone'
                  : 'bg-success-bg text-success-text')
          }
        >
          {runtimeStatusLabel(runtimeStatus)}
        </span>
      </header>

      {streamError && (
        <div className="px-6 py-2 bg-danger/10 border-b border-danger/20 text-[13px] text-danger">
          {streamError}
        </div>
      )}

      {stuck && (
        <div className="px-6 py-2 bg-coral/10 border-b border-coral/20 text-[13px] text-coral flex items-center justify-between gap-3">
          <span>{t('chat.stuck_hint')}</span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={abort}
              className="px-3 h-7 rounded-full bg-canvas border border-coral/40 text-coral text-[11px] font-semibold hover:bg-coral/5"
              title={t('chat.stuck_abort_btn_title')}
            >
              {t('chat.stuck_abort_btn')}
            </button>
            <button
              onClick={resetRuntime}
              className="px-3 h-7 rounded-full bg-coral text-canvas text-[11px] font-semibold hover:bg-coral/85"
              title={t('chat.stuck_reset_btn_title')}
            >
              {t('chat.stuck_reset_btn')}
            </button>
          </div>
        </div>
      )}

      <MessageList messages={messages} />
      <ChatInput streaming={runtimeStatus === 'streaming'} />
    </>
  );
}
