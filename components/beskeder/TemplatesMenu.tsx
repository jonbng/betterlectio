import { useEffect, useRef, useState } from 'preact/hooks';
import { BookMarked, BookmarkPlus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from '@/lib/i18n';
import {
  addMessageTemplate,
  deleteMessageTemplate,
  getMessageTemplates,
  restoreMessageTemplate,
  useMessageTemplates,
  type MessageTemplate,
} from '@/lib/message-templates';
import { suggestTemplateName, TEMPLATE_LIMITS } from '@/lib/message-templates-schema';
import { cn } from '@/lib/utils';
import { IconTip } from './IconTip';

interface TemplatesMenuProps {
  /** Current composer text (BBCode), read when saving (never during render). */
  getBody: () => string;
  /** Whether the composer has text (enables "save as template"). */
  hasBody: boolean;
  /** Current subject (new messages only). */
  getSubject?: () => string;
  onInsert: (template: MessageTemplate) => void;
  /** Open upwards when the composer sits at the bottom of the screen. */
  placement?: 'up' | 'down';
  disabled?: boolean;
  className?: string;
  /**
   * `icon`: round icon button with a hover/focus label (reply composer).
   * `labeled`: outlined button with icon + "Skabeloner" (compose footer);
   * `labelClassName` can hide the text in a narrow pane.
   */
  variant?: 'icon' | 'labeled';
  labelClassName?: string;
  tipClassName?: string;
}

/** Put the caret at the end of the composer after a template was inserted. */
export function focusEditableEnd(root: ParentNode | null): void {
  const editable = root?.querySelector<HTMLElement>('[contenteditable="true"]');
  if (!editable) return;
  editable.focus();
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(editable);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** "Skabeloner" button for the Beskeder composers: insert, save current text, delete. */
export function TemplatesMenu({ getBody, hasBody, getSubject, onInsert, placement = 'down', disabled, className, variant = 'icon', labelClassName, tipClassName }: TemplatesMenuProps) {
  const { t } = useTranslation();
  const templates = useMessageTemplates();
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  useEffect(() => {
    if (naming) nameRef.current?.select();
  }, [naming]);

  const close = () => {
    setOpen(false);
    setNaming(false);
  };

  const startSaving = () => {
    const body = getBody();
    if (!body.trim()) return;
    setName(suggestTemplateName(body, getSubject?.() ?? ''));
    setNaming(true);
  };

  const save = () => {
    const body = getBody();
    if (!name.trim() || !body.trim()) return;
    if (getMessageTemplates().length >= TEMPLATE_LIMITS.count) {
      toast.error(t('beskeder.templates.full', { count: TEMPLATE_LIMITS.count }));
      return;
    }
    const saved = addMessageTemplate({ name, body, subject: getSubject?.() });
    if (saved) toast.success(t('beskeder.templates.saved'));
    setNaming(false);
  };

  const remove = (template: MessageTemplate) => {
    const index = templates.findIndex((item) => item.id === template.id);
    if (!deleteMessageTemplate(template.id)) return;
    toast(t('beskeder.templates.deleted', { name: template.name }), {
      action: { label: t('beskeder.templates.undo'), onClick: () => restoreMessageTemplate(template, index) },
    });
  };

  const canSave = hasBody;

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <IconTip label={t('beskeder.templates.button')} tipClassName={tipClassName}>
        <button
          type="button"
          onClick={() => (open ? close() : setOpen(true))}
          disabled={disabled}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={t('beskeder.templates.button')}
          data-bl-templates-button
          className={cn(
            'inline-flex items-center justify-center text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50',
            variant === 'icon' ? 'size-9 rounded-full' : 'h-11 min-w-11 gap-2 rounded-md border border-input px-3 text-base font-medium',
          )}
        >
          <BookMarked size={17} />
          {variant === 'labeled' && <span className={labelClassName}>{t('beskeder.templates.button')}</span>}
        </button>
      </IconTip>
      {open && (
        <div
          role="menu"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              close();
            }
          }}
          className={cn(
            'absolute left-0 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-[0_10px_32px_oklch(0_0_0/0.14)]',
            placement === 'up' ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]',
          )}
        >
          <div className="flex items-baseline justify-between gap-2 px-2.5 pb-1 pt-1.5">
            <span className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{t('beskeder.templates.button')}</span>
            <span className="truncate text-xs text-muted-foreground">{t('beskeder.templates.syncNote')}</span>
          </div>
          {templates.length === 0 ? (
            <p className="px-2.5 py-2 text-base text-muted-foreground">{t('beskeder.templates.empty')}</p>
          ) : (
            <ul className="max-h-64 overflow-y-auto">
              {templates.map((template) => (
                <li key={template.id} className="group/tpl flex items-center gap-1">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      close();
                      onInsert(template);
                    }}
                    className="min-w-0 flex-1 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  >
                    <span className="block truncate text-base font-medium text-foreground">{template.name}</span>
                    <span className="block truncate text-sm text-muted-foreground">{suggestTemplateName(template.body)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => remove(template)}
                    title={t('beskeder.templates.delete')}
                    aria-label={`${t('beskeder.templates.delete')}: ${template.name}`}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[opacity,color,background-color] hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 group-hover/tpl:opacity-100 [@media(hover:none)]:opacity-100"
                  >
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="my-1 h-px bg-border" />
          {naming ? (
            <div className="flex items-center gap-1.5 p-1">
              <input
                ref={nameRef}
                type="text"
                value={name}
                maxLength={TEMPLATE_LIMITS.name}
                onInput={(event) => setName((event.target as HTMLInputElement).value)}
                onKeyDown={(event) => {
                  // Never let Enter reach Lectio's surrounding <form>.
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    save();
                  }
                }}
                placeholder={t('beskeder.templates.namePlaceholder')}
                aria-label={t('beskeder.templates.namePlaceholder')}
                className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-base text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/20"
              />
              <button
                type="button"
                onClick={save}
                disabled={!name.trim()}
                className="h-9 rounded-md bg-primary-solid px-3 text-base font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {t('beskeder.templates.save')}
              </button>
            </div>
          ) : (
            <button
              type="button"
              role="menuitem"
              onClick={startSaving}
              disabled={!canSave}
              title={canSave ? undefined : t('beskeder.templates.saveDisabled')}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-base text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              <BookmarkPlus size={15} /> {t('beskeder.templates.saveCurrent')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
