import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../lib/api';
import {
  useCreateSkill,
  useUpdateSkill,
  type SkillListItem,
} from './use-skills';

const SKILL_NAME_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const DEFAULT_TOOL_OPTIONS = ['read', 'grep', 'find', 'ls', 'write', 'edit'] as const;

interface Props {
  mode: 'create' | 'edit';
  scope: 'system' | 'workspace';
  workspaceId?: string;
  existing?: SkillListItem;
  onClose: () => void;
  onSaved: () => void;
}

export function SkillEditorModal({ mode, scope, workspaceId, existing, onClose, onSaved }: Props) {
  const { t } = useTranslation();
  const create = useCreateSkill();
  const update = useUpdateSkill();
  const isEdit = mode === 'edit';

  const [name, setName] = useState(existing?.name ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [allowedTools, setAllowedTools] = useState<string[] | null>(existing?.allowedTools ?? null);
  const [disableMI, setDisableMI] = useState(existing?.disableModelInvocation ?? false);
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isEdit) setBody('');
  }, [isEdit, existing?.id]);

  const allowedToolsForUI = new Set(allowedTools ?? []);
  const toggleTool = (tool: string) => {
    const next = new Set(allowedToolsForUI);
    if (next.has(tool)) next.delete(tool);
    else next.add(tool);
    setAllowedTools(next.size > 0 ? Array.from(next) : null);
  };

  const onSave = async () => {
    setError(null);
    if (!isEdit && !SKILL_NAME_REGEX.test(name)) {
      setError(t('skills.err_name_invalid'));
      return;
    }
    if (description.length < 1 || description.length > 500) {
      setError(t('skills.err_description_invalid'));
      return;
    }
    if (!isEdit && body.length === 0) {
      setError(t('skills.err_body_required'));
      return;
    }

    try {
      if (isEdit && existing) {
        await update.mutateAsync({
          id: existing.id,
          patch: {
            description,
            allowedTools,
            disableModelInvocation: disableMI,
            ...(body.length > 0 ? { body } : {}),
          },
        });
      } else {
        await create.mutateAsync({
          scope,
          workspaceId,
          name,
          description,
          allowedTools,
          disableModelInvocation: disableMI,
          body,
        });
      }
      onSaved();
    } catch (err) {
      if (err instanceof ApiError) {
        const msg = extractMessage(err.body) ?? err.message;
        setError(msg);
      } else {
        setError((err as Error).message);
      }
    }
  };

  const isPending = create.isPending || update.isPending;
  const title = isEdit
    ? `${t('skills.editor_edit_prefix')}${existing?.name ?? ''}`
    : scope === 'system'
      ? t('skills.editor_create_system')
      : t('skills.editor_create_workspace');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full max-w-[720px] max-h-[90vh] bg-canvas rounded-lg border border-hairline shadow-xl flex flex-col">
        <div className="px-5 h-12 border-b border-hairline shrink-0 flex items-center">
          <h2 className="text-[14px] font-semibold text-ink">{title}</h2>
        </div>

        {error && (
          <div className="px-5 py-2 text-[12px] text-danger bg-danger/5 border-b border-danger/20">
            {error}
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
          <Field label={t('skills.field_name')}>
            <input
              type="text"
              value={name}
              disabled={isEdit}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('skills.field_name_placeholder')}
              className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary disabled:bg-surface disabled:text-stone"
            />
            {isEdit && <p className="text-[11px] text-muted mt-1">{t('skills.field_name_immutable_hint')}</p>}
          </Field>

          <Field label={t('skills.field_description')}>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('skills.field_description_placeholder')}
              className="w-full h-9 px-3 rounded border border-hairline bg-canvas text-[13px] text-ink focus:outline-none focus:border-primary"
            />
            <p className="text-[11px] text-muted mt-1">
              {t('skills.field_description_counter', { n: description.length })}
            </p>
          </Field>

          <Field label={t('skills.field_allowed_tools')}>
            <div className="flex flex-wrap gap-2">
              {DEFAULT_TOOL_OPTIONS.map((tool) => (
                <label
                  key={tool}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-hairline text-[12px] text-charcoal cursor-pointer hover:bg-surface-soft"
                >
                  <input
                    type="checkbox"
                    checked={allowedToolsForUI.has(tool)}
                    onChange={() => toggleTool(tool)}
                    className="accent-primary"
                  />
                  {tool}
                </label>
              ))}
            </div>
            <p className="text-[11px] text-muted mt-1">{t('skills.field_allowed_tools_hint')}</p>
          </Field>

          <Field label={t('skills.field_disable_mi')}>
            <label className="inline-flex items-center gap-2 text-[13px] text-charcoal cursor-pointer">
              <input
                type="checkbox"
                checked={disableMI}
                onChange={(e) => setDisableMI(e.target.checked)}
                className="accent-primary"
              />
              <span>
                {t('skills.field_disable_mi_caption_pre')}
                <code className="text-[11px] text-stone bg-surface px-1 rounded">/skill:{name || 'name'}</code>
                {t('skills.field_disable_mi_caption_post')}
              </span>
            </label>
          </Field>

          <Field label={`${t('skills.field_body')}${isEdit ? t('skills.field_body_edit_suffix') : ''}`}>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={14}
              placeholder={t('skills.field_body_placeholder')}
              className="w-full px-3 py-2 rounded border border-hairline bg-canvas font-mono text-[12px] text-ink focus:outline-none focus:border-primary resize-y"
            />
            <p className="text-[11px] text-muted mt-1">{t('skills.field_body_hint')}</p>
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
            {isPending ? t('tasks.save_pending') : isEdit ? t('tasks.save_edit') : t('tasks.save_create')}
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

function extractMessage(body: unknown): string | null {
  if (body && typeof body === 'object' && 'message' in body) {
    const m = (body as { message: unknown }).message;
    if (typeof m === 'string') return m;
    return JSON.stringify(m);
  }
  return null;
}
