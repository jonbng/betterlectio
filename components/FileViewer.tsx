import { useEffect, useRef, useState } from 'preact/hooks';
import { AlertCircle, Download, FileImage, FileText, Loader2, RefreshCw, X } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { keyEventRoot } from '@/lib/key-events';
import { isLectioHostedUrl, lectioFetch } from '@/lib/lectio-fetch';
import { LectioImg } from '@/components/LectioImg';
import {
  declaredLength,
  isTooLargeForViewer,
  retypeBlob,
  type ViewerKind,
} from '@/lib/inline-embeds';

export interface FileViewerItem {
  url: string;
  /** File name shown in the footer and used for downloads. */
  name: string;
  ext: string;
  kind: ViewerKind;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; previewUrl: string; bytes: number }
  | { status: 'too-large'; bytes: number | null }
  | { status: 'error'; reason: 'fetch' | 'not-a-file' };

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${bytes} B`;
}

/**
 * In-page viewer for lesson attachments (PDF and images).
 *
 * Lectio-hosted files are fetched once through the session queue (`user`
 * lane), retyped from the file extension (Lectio sends octet-stream, which an
 * iframe would download instead of showing) and shown from a blob URL. Files
 * over `MAX_VIEWER_BYTES` are never turned into a preview: the student gets a
 * Download button instead. Images on other hosts load directly.
 */
export function FileViewer({ item, onClose }: { item: FileViewerItem | null; onClose: () => void }) {
  if (!item) return null;
  return <FileViewerDialog key={item.url} item={item} onClose={onClose} />;
}

function FileViewerDialog({ item, onClose }: { item: FileViewerItem; onClose: () => void }) {
  const { t } = useTranslation();
  const lectioHosted = isLectioHostedUrl(item.url, window.location.origin);
  const [state, setState] = useState<LoadState>(() =>
    lectioHosted ? { status: 'loading' } : { status: 'ready', previewUrl: item.url, bytes: 0 },
  );
  const [attempt, setAttempt] = useState(0);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    requestAnimationFrame(() => closeRef.current?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    keyEventRoot().addEventListener('keydown', onKey);
    return () => {
      keyEventRoot().removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [onClose]);

  useEffect(() => {
    if (!lectioHosted) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setState({ status: 'loading' });

    (async () => {
      try {
        const response = await lectioFetch(item.url, {
          credentials: 'include',
          lane: 'user',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const declared = declaredLength(response.headers);
        if (isTooLargeForViewer(declared)) {
          setState({ status: 'too-large', bytes: declared });
          return;
        }
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        // A login or error page instead of the file.
        if (contentType.includes('text/html') || (response.redirected && /login\.aspx/i.test(response.url))) {
          setState({ status: 'error', reason: 'not-a-file' });
          return;
        }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        if (isTooLargeForViewer(blob.size)) {
          setState({ status: 'too-large', bytes: blob.size });
          return;
        }
        objectUrl = URL.createObjectURL(retypeBlob(blob, item.ext));
        setState({ status: 'ready', previewUrl: objectUrl, bytes: blob.size });
      } catch {
        if (!controller.signal.aborted) setState({ status: 'error', reason: 'fetch' });
      }
    })();

    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [item.url, item.ext, lectioHosted, attempt]);

  const ready = state.status === 'ready' ? state : null;
  // Only ever a blob URL we created from the fetched file (or undefined).
  const previewUrl = ready && lectioHosted ? ready.previewUrl : undefined;
  const downloadHref = ready && lectioHosted ? ready.previewUrl : item.url;
  const sizeLabel = ready && ready.bytes > 0 ? formatBytes(ready.bytes) : '';
  const isPdf = item.kind === 'pdf';

  return (
    <div
      className="animate-[lightbox-fade-in_0.15s_ease-out] fixed inset-0 z-210 flex items-center justify-center bg-[oklch(0_0_0/0.6)] p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={item.name}
      data-bl-file-viewer=""
    >
      <div
        className={cn(
          'animate-[lightbox-scale-in_0.2s_ease-out] flex cursor-default flex-col overflow-hidden rounded-xl bg-card shadow-[0_24px_80px_-12px_oklch(0_0_0/0.5),0_0_0_1px_oklch(1_0_0/0.08)]',
          isPdf && state.status === 'ready'
            ? 'h-[92vh] w-[95vw] max-w-[1200px]'
            : 'max-h-[88vh] min-w-[min(92vw,360px)] max-w-[min(92vw,960px)]',
        )}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[color-mix(in_oklch,var(--muted)_40%,transparent)]">
          {state.status === 'loading' ? (
            <div className="flex flex-col items-center gap-3 px-10 py-16 text-muted-foreground" role="status" aria-live="polite">
              <Loader2 size={26} className="animate-spin" />
              <span className="text-sm">{t('lessonOverlay.viewer.loading')}</span>
            </div>
          ) : state.status === 'error' ? (
            <div className="flex max-w-sm flex-col items-center gap-3 px-8 py-12 text-center" role="alert">
              <AlertCircle size={36} className="text-muted-foreground/60" />
              <p className="m-0 text-sm text-foreground">
                {state.reason === 'not-a-file' ? t('lessonOverlay.viewer.notAFile') : t('lessonOverlay.viewer.error')}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setAttempt((n) => n + 1)}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-sm font-medium text-foreground transition-colors duration-150 hover:bg-muted"
                >
                  <RefreshCw size={14} />
                  {t('lessonOverlay.viewer.retry')}
                </button>
                <DownloadLink href={item.url} name={item.name} primary label={t('lessonOverlay.viewer.download')} />
              </div>
            </div>
          ) : state.status === 'too-large' ? (
            <div className="flex max-w-sm flex-col items-center gap-3 px-8 py-12 text-center">
              {isPdf ? <FileText size={40} className="text-muted-foreground/50" /> : <FileImage size={40} className="text-muted-foreground/50" />}
              <p className="m-0 text-sm text-foreground">
                {t('lessonOverlay.viewer.tooLarge', { size: state.bytes ? formatBytes(state.bytes) : '> 20 MB' })}
              </p>
              <p className="m-0 text-sm text-muted-foreground">{t('lessonOverlay.viewer.tooLargeHint')}</p>
              <DownloadLink href={item.url} name={item.name} primary label={t('lessonOverlay.viewer.download')} />
            </div>
          ) : isPdf ? (
            <iframe src={state.previewUrl} className="h-full w-full border-0 bg-background" title={item.name} />
          ) : lectioHosted ? (
            <img
              src={previewUrl}
              alt={item.name}
              className="block max-h-[calc(88vh-3.25rem)] max-w-full object-contain"
            />
          ) : (
            <LectioImg
              src={item.url}
              alt={item.name}
              referrerpolicy="no-referrer"
              className="block max-h-[calc(88vh-3.25rem)] max-w-full object-contain"
            />
          )}
        </div>

        <div className="flex min-h-12 shrink-0 items-center gap-2 border-t border-border/60 px-3 py-2">
          {isPdf ? (
            <FileText size={15} className="shrink-0 text-[oklch(0.54_0.13_265)]" />
          ) : (
            <FileImage size={15} className="shrink-0 text-[oklch(0.59_0.11_215)]" />
          )}
          <div className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-foreground">{item.name}</span>
            <span className="block text-xs font-medium uppercase tracking-[0.01em] text-muted-foreground">
              {[item.ext ? item.ext.toUpperCase() : isPdf ? t('lessonOverlay.viewer.pdf') : t('lessonOverlay.viewer.image'), sizeLabel]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          <DownloadLink href={downloadHref} name={item.name} label={t('lessonOverlay.viewer.download')} iconOnly />
          <button
            ref={closeRef}
            type="button"
            className="inline-flex size-9 items-center justify-center rounded-lg bg-transparent text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={onClose}
            aria-label={t('lessonOverlay.viewer.close')}
            title={t('lessonOverlay.viewer.close')}
          >
            <X size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}

function DownloadLink({
  href,
  name,
  label,
  primary,
  iconOnly,
}: {
  href: string;
  name: string;
  label: string;
  primary?: boolean;
  iconOnly?: boolean;
}) {
  return (
    <a
      href={href}
      download={name}
      target="_blank"
      rel="noopener noreferrer"
      data-no-activity-modal="true"
      title={label}
      aria-label={iconOnly ? label : undefined}
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-lg text-sm font-medium no-underline transition-[background-color,color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        iconOnly
          ? 'size-9 text-muted-foreground hover:bg-accent/60 hover:text-foreground'
          : primary
            ? 'min-h-9 bg-primary px-3 text-primary-foreground hover:bg-primary/90'
            : 'min-h-9 border border-border bg-background px-3 text-foreground hover:bg-muted',
      )}
    >
      <Download size={15} />
      {iconOnly ? null : label}
    </a>
  );
}
