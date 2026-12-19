import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { AlertCircle, CheckCircle2, ExternalLink, Info, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { keyEventRoot } from '@/lib/key-events';

export type NoticeTone = 'error' | 'warning' | 'info' | 'success';

export interface NoticeAction {
  label: string;
  onClick: () => void;
  primary?: boolean;
  busy?: boolean;
  /** "Åbn i Lectio"-style links get an external icon. */
  external?: boolean;
  disabled?: boolean;
}

/** Inline banner used by every Beskeder pane (errors, "not sure", fallbacks). */
export function PaneNotice({
  tone,
  children,
  actions,
  className,
}: {
  tone: NoticeTone;
  children: ComponentChildren;
  actions?: NoticeAction[];
  className?: string;
}) {
  const Icon = tone === 'success' ? CheckCircle2 : tone === 'info' ? Info : AlertCircle;
  return (
    <div
      role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}
      data-bl-notice={tone}
      className={cn(
        'flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl border px-3.5 py-2.5 text-base',
        tone === 'error' && 'border-destructive/30 bg-destructive/10 text-destructive',
        tone === 'warning' && 'border-[oklch(0.75_0.13_75/0.45)] bg-[oklch(0.96_0.05_85)] text-[oklch(0.42_0.09_65)] dark:bg-[oklch(0.3_0.05_75)] dark:text-[oklch(0.88_0.08_85)]',
        tone === 'info' && 'border-border bg-muted/60 text-foreground',
        tone === 'success' && 'border-[oklch(0.7_0.12_150/0.4)] bg-[oklch(0.96_0.04_150)] text-[oklch(0.4_0.1_150)] dark:bg-[oklch(0.3_0.05_150)] dark:text-[oklch(0.88_0.07_150)]',
        className,
      )}
    >
      <span className="flex min-w-0 flex-1 items-start gap-2">
        <Icon size={16} className="mt-0.5 shrink-0" />
        <span className="min-w-0">{children}</span>
      </span>
      {actions && actions.length > 0 && (
        <span className="flex flex-wrap items-center gap-1.5">
          {actions.map((action) => (
            <button
              key={action.label}
              type="button"
              data-bl-notice-action={action.primary ? 'primary' : 'secondary'}
              onClick={action.onClick}
              disabled={action.disabled || action.busy}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-base font-medium transition-[background-color,opacity] disabled:opacity-60',
                action.primary
                  ? 'bg-primary text-primary-foreground hover:opacity-90'
                  : 'border border-current/25 bg-card/60 text-foreground hover:bg-card',
              )}
            >
              {action.busy && <Loader2 size={13} className="animate-spin" />}
              {action.label}
              {action.external && <ExternalLink size={13} />}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

/** Small modal confirm (delete thread, large audience). Esc / backdrop cancels. */
export function ConfirmDialog({
  open,
  message,
  confirmLabel,
  cancelLabel,
  danger,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => confirmRef.current?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
    };
    keyEventRoot().addEventListener('keydown', onKey);
    return () => {
      keyEventRoot().removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, [open, onCancel]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[oklch(0_0_0/0.35)] px-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div role="alertdialog" aria-modal="true" aria-label={message} className="w-full max-w-sm rounded-2xl border border-border bg-card p-5 shadow-[0_20px_48px_oklch(0_0_0/0.22)]">
        <p className="text-lg font-medium text-foreground">{message}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="h-10 rounded-lg border border-border px-4 text-base font-medium text-foreground hover:bg-muted">
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            className={cn(
              'h-10 rounded-lg px-4 text-base font-semibold transition-opacity hover:opacity-90',
              danger ? 'bg-destructive text-white' : 'bg-primary text-primary-foreground',
            )}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
