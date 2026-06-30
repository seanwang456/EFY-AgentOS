import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  extractApiMessage,
  useCreateMemory,
  useUpdateMemory,
  type CreateMemoryInput,
  type MemoryCategory,
  type MemoryListItem,
} from './use-memories';

const CATEGORY_KEYS: ReadonlyArray<{ key: MemoryCategory; labelKey: string }> = [
  { key: 'general', labelKey: 'memories.cat_general' },
  { key: 'task', labelKey: 'memories.cat_task' },
  { key: 'preference', labelKey: 'memories.cat_preference' },
  { key: 'context', labelKey: 'memories.cat_context' },
  { key: 'decision', labelKey: 'memories.cat_decision' },
];

interface Props {
  mode: 'create' | 'edit';
  workspaceId: string;
  defaultPersonal?: boolean;
  existing?: MemoryListItem;
  onClose: () => void;
  onSaved: () => void;
}

export function MemoryEditorModal({
  mode,
  workspaceId,
  defaultPersonal = false,
  existing,
  onClose,
  onSaved,
}: Props) {
  const { t } = useTranslation();
  const create = useCreateMemory();
  const update = useUpdateMemory();
  const isEdit = mode === 'edit';

  const [category, setCategory] = useState<MemoryCategory>(
    (existing?.category as MemoryCategory) ?? 'general',
  );
  const [title, setTitle] = useState(existing?.title ?? '');
  const [content, setContent] = useState(existing?.content ?? '');
  const [weight, setWeight] = useState(existing?.weight ?? 50);
  const [enabled, setEnabled] = useState(existing?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);

  const isAuto = isEdit && existing?.kind === 'auto';
  const isPersonal = isEdit ? existing?.userId != null : defaultPersonal;

  const onSave = async () => {
    setError(null);
    if (!title || title.length > 200) {
      setError(t('memories.err_title_invalid'));
      return;
    }
    if (!content || content.length > 8000) {
      setError(t('memories.err_content_invalid'));
      return;
    }

    try {
      if (isEdit && existing) {
        await update.mutateAsync({
          id: existing.id,
          patch: { category, title, content, weight, enabled },
        });
      } else {
        const input: CreateMemoryInput = {
          scope: 'workspace',
          workspaceId,
          personal: defaultPersonal,
          category,
          title,
          content,
          weight,
          enabled,
        };
        await create.mutateAsync(input);
      }
      onSaved();
    } catch (err) {
      setError(extractApiMessage(err) ?? t('memories.err_save_fail'));
    }
  };

  const isPending = create.isPending || update.isPending;
  const titleKey = isEdit
    ? isPersonal
      ? 'memories.editor_edit_personal'
      : 'memories.editor_edit_shared'
    : defaultPersonal
      ? 'memories.editor_create_personal'
      : 'memories.editor_create_shared';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full max-w-[720px] max-h-[90vh] bg-canvas rounded-lg border border-hairline shadow-xl flex flex-col">
        <div className="px-5 h-12 border-b border-hairline shrink-0 flex items-center gap-2">
          <h2 className="text-[14px] font-semibold text-ink">{t(titleKey)}</h2>
          {isAuto && (
            <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-primary/10 text-primary">
              {t('memories.editor_auto_tag')}
            </span>
          )}
        </div>

        {isAuto && (
          <div className="px-5 py-2 text-[12px] text-stone bg-surface-soft border-b border-hairline-soft">
            {t('memories.editor_auto_hint')}
          </div>
        )}
        {error && (
          <div className="px-5 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
            {error}
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('memories.field_category')}>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as MemoryCategory)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              >
                {CATEGORY_KEYS.map((c) => (
                  <option key={c.key} value={c.key}>
                    {t(c.labelKey)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('memories.field_weight')}>
              <input
                type="number"
                min={0}
                max={100}
                value={weight}
                onChange={(e) => setWeight(Number(e.target.value) || 0)}
                className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
              />
              <p className="text-[11px] text-muted mt-1">{t('memories.field_weight_hint')}</p>
            </Field>
          </div>

          <Field label={t('memories.field_title')}>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('memories.field_title_placeholder')}
              className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
            />
            <p className="text-[11px] text-muted mt-1">{t('memories.field_title_counter', { n: title.length })}</p>
          </Field>

          <Field label={t('memories.field_content')}>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              rows={12}
              placeholder={t('memories.field_content_placeholder')}
              className="w-full px-3 py-2 rounded border border-hairline bg-canvas font-mono text-[12px] text-ink focus:outline-none focus:border-primary resize-y"
            />
            <p className="text-[11px] text-muted mt-1">{t('memories.field_content_counter', { n: content.length })}</p>
          </Field>

          <Field label={t('memories.field_enabled')}>
            <label className="inline-flex items-center gap-2 text-[13px] text-charcoal cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="accent-primary"
              />
              <span>{t('memories.field_enabled_caption')}</span>
            </label>
          </Field>
        </div>

        <div className="px-5 h-14 border-t border-hairline shrink-0 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isPending}
            className="px-3 h-8 rounded text-[13px] text-charcoal hover:bg-surface disabled:text-muted"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={isPending}
            className="px-4 h-8 rounded bg-primary text-canvas text-[13px] font-medium hover:bg-primary/90 disabled:bg-muted"
          >
            {isPending ? t('memories.save_pending') : isEdit ? t('memories.save_edit') : t('memories.save_create')}
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[11px] text-stone font-medium uppercase tracking-wider mb-1.5">
        {label}
      </label>
      {children}
    </div>
  );
}
