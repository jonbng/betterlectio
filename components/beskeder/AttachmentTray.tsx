import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { AlertCircle, FileText, Loader2, Paperclip, RotateCcw, Upload, X } from 'lucide-react';
import type { AttachmentView } from '@/lib/beskeder-views';
import { LARGE_FILE_BYTES } from '@/lib/beskeder-writes';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { IconTip } from './IconTip';

export type UploadOutcome =
  | { kind: 'ok' }
  | { kind: 'too_large' }
  | { kind: 'failed' }
  | { kind: 'stopped' };

export interface QueuedFile {
  id: string;
  file: File;
  state: 'waiting' | 'uploading' | 'failed';
  error?: string;
}

let seq = 0;

/**
 * Files wait in a local queue and are attached strictly one at a time
 * (upload → chooser postback → AttachmentsGV verified). A failed file stays
 * as a red chip until it is retried or removed; sending is blocked meanwhile.
 */
export function useAttachmentQueue(attach: (file: File) => Promise<UploadOutcome>) {
  const { t } = useTranslation();
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [warning, setWarning] = useState<string | null>(null);
  const previews = useRef(new Map<string, string>());
  const attachRef = useRef(attach);
  attachRef.current = attach;
  const running = useRef(false);

  const add = useCallback((files: File[]) => {
    if (!files.length) return;
    const large = files.find((f) => f.size > LARGE_FILE_BYTES);
    setWarning(large ? t('beskeder.v3.fileLarge', { name: large.name }) : null);
    for (const file of files) {
      if (file.type.startsWith('image/') && typeof URL !== 'undefined' && URL.createObjectURL) {
        previews.current.set(file.name, URL.createObjectURL(file));
      }
    }
    setQueue((q) => [...q, ...files.map((file) => ({ id: `f${++seq}`, file, state: 'waiting' as const }))]);
  }, [t]);

  useEffect(() => {
    if (running.current) return;
    const next = queue.find((item) => item.state === 'waiting');
    if (!next || queue.some((item) => item.state === 'uploading' || item.state === 'failed')) return;
    running.current = true;
    setQueue((q) => q.map((item) => (item.id === next.id ? { ...item, state: 'uploading' } : item)));
    void attachRef.current(next.file).then((outcome) => {
      running.current = false;
      if (outcome.kind === 'ok') {
        setQueue((q) => q.filter((item) => item.id !== next.id));
        return;
      }
      const error = outcome.kind === 'too_large'
        ? t('beskeder.v3.fileTooLarge')
        : t('beskeder.v3.fileRejected', { name: next.file.name });
      // A failure stops the queue: the files after it wait for the user.
      setQueue((q) => q.map((item) => (item.id === next.id ? { ...item, state: 'failed', error } : item)));
    });
  }, [queue, t]);

  const retry = useCallback((id: string) => {
    setQueue((q) => q.map((item) => (item.id === id ? { ...item, state: 'waiting', error: undefined } : item)));
  }, []);
  const drop = useCallback((id: string) => {
    setQueue((q) => q.filter((item) => item.id !== id));
  }, []);
  const clear = useCallback(() => {
    setQueue([]);
    setWarning(null);
  }, []);

  useEffect(() => () => {
    for (const url of previews.current.values()) URL.revokeObjectURL?.(url);
  }, []);

  const busy = queue.some((item) => item.state === 'waiting' || item.state === 'uploading');
  const failed = queue.find((item) => item.state === 'failed') ?? null;
  return { queue, add, retry, drop, clear, busy, failed, warning, previewFor: (name: string) => previews.current.get(name) ?? null };
}

export type AttachmentQueue = ReturnType<typeof useAttachmentQueue>;

/** Chips for files Lectio holds (with ×) and files still waiting or failed. */
export function AttachmentTray({
  attached,
  queue,
  onRemoveAttached,
  removingNames,
  className,
}: {
  attached: AttachmentView[];
  queue: AttachmentQueue;
  onRemoveAttached: (file: AttachmentView) => void;
  /** Files with a removal queued or in flight. */
  removingNames?: ReadonlySet<string>;
  className?: string;
}) {
  const { t } = useTranslation();
  if (attached.length === 0 && queue.queue.length === 0 && !queue.warning) return null;
  return (
    <div className={cn('space-y-1.5', className)}>
      {queue.warning && <p className="text-sm text-[oklch(0.5_0.12_65)]">{queue.warning}</p>}
      <div className="flex flex-wrap gap-1.5" data-bl-attachments>
        {attached.map((file) => (
          <Chip
            key={`a-${file.name}`}
            name={file.name}
            preview={queue.previewFor(file.name)}
            busy={!!removingNames?.has(file.name)}
            onRemove={file.remove ? () => onRemoveAttached(file) : undefined}
            removeLabel={t('beskeder.v3.removeFile', { name: file.name })}
          />
        ))}
        {queue.queue.map((item) => (
          <Chip
            key={item.id}
            name={item.file.name}
            preview={queue.previewFor(item.file.name)}
            busy={item.state === 'uploading'}
            waiting={item.state === 'waiting'}
            error={item.state === 'failed' ? item.error : undefined}
            onRetry={item.state === 'failed' ? () => queue.retry(item.id) : undefined}
            onRemove={item.state !== 'uploading' ? () => queue.drop(item.id) : undefined}
            removeLabel={t('beskeder.v3.removeFile', { name: item.file.name })}
          />
        ))}
      </div>
    </div>
  );
}

function Chip({
  name, preview: previewUrl, busy, waiting, error, onRemove, onRetry, removeLabel,
}: {
  name: string;
  preview: string | null;
  busy?: boolean;
  waiting?: boolean;
  error?: string;
  onRemove?: () => void;
  onRetry?: () => void;
  removeLabel: string;
}) {
  const { t } = useTranslation();
  return (
    <span
      title={error || (busy ? t('beskeder.v3.fileUploading', { name }) : waiting ? t('beskeder.v3.fileWaiting') : name)}
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-full border py-1 pl-1 pr-1 text-base',
        error ? 'border-destructive/40 bg-destructive/10 text-destructive' : 'border-border bg-muted/60 text-foreground',
        waiting && 'opacity-70',
      )}
    >
      <span className="inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-card">
        {busy ? <Loader2 size={13} className="animate-spin" />
          : error ? <AlertCircle size={13} />
            : previewUrl ? <img src={previewUrl} alt="" className="size-full object-cover" />
              : /\.(pdf|docx?|txt|pptx?|xlsx?)$/i.test(name) ? <FileText size={13} /> : <Paperclip size={13} />}
      </span>
      <span className="max-w-48 truncate">{name}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} aria-label={t('beskeder.v3.retry')} title={t('beskeder.v3.retry')} className="inline-flex size-6 items-center justify-center rounded-full hover:bg-card">
          <RotateCcw size={12} />
        </button>
      )}
      {onRemove && (
        <button type="button" onClick={onRemove} disabled={busy} aria-label={removeLabel} title={removeLabel} className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-card hover:text-foreground disabled:opacity-50">
          <X size={12} />
        </button>
      )}
    </span>
  );
}

/** Drag files onto a pane: returns whether files are being dragged over it. */
export function useFileDrop(ref: { current: HTMLElement | null }, onFiles: (files: File[]) => void, enabled: boolean): boolean {
  const [dragging, setDragging] = useState(false);
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) { setDragging(false); return; }
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const enter = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth += 1; setDragging(true); };
    const over = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; };
    const leave = (e: DragEvent) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (depth === 0) setDragging(false); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) onFilesRef.current(files);
    };
    el.addEventListener('dragenter', enter);
    el.addEventListener('dragover', over);
    el.addEventListener('dragleave', leave);
    el.addEventListener('drop', drop);
    return () => {
      el.removeEventListener('dragenter', enter);
      el.removeEventListener('dragover', over);
      el.removeEventListener('dragleave', leave);
      el.removeEventListener('drop', drop);
    };
  }, [ref, enabled]);
  return dragging;
}

export function DropOverlay({ visible }: { visible: boolean }) {
  const { t } = useTranslation();
  if (!visible) return null;
  return (
    <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-primary/[0.07] text-lg font-semibold text-primary backdrop-blur-[1px]">
      <Upload size={26} />
      {t('beskeder.v3.dropFiles')}
    </div>
  );
}

/** Hidden multi-file input + a paperclip button. */
export function AttachButton({ onFiles, disabled, compact, labelClassName, tipClassName }: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  compact?: boolean;
  /** Can hide the text label in a narrow pane (the button then shows its tip). */
  labelClassName?: string;
  tipClassName?: string;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={ref}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        onChange={(e) => {
          const input = e.target as HTMLInputElement;
          const files = Array.from(input.files ?? []);
          input.value = '';
          onFiles(files);
        }}
      />
      <IconTip label={t('beskeder.v3.attach')} tipClassName={compact ? undefined : tipClassName ?? 'hidden'}>
        <button
          type="button"
          onClick={() => ref.current?.click()}
          disabled={disabled}
          aria-label={t('beskeder.v3.attach')}
          data-bl-attach-button
          className={cn(
            'inline-flex items-center justify-center text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50',
            compact ? 'size-9 rounded-full' : 'h-11 min-w-11 gap-2 rounded-md border border-input px-3 text-base font-medium',
          )}
        >
          <Paperclip size={17} />
          {!compact && <span className={labelClassName}>{t('beskeder.v3.attach')}</span>}
        </button>
      </IconTip>
    </>
  );
}
