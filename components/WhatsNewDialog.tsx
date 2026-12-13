import { useEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { Check, Sparkles, X } from 'lucide-react';
import { formatLocaleDate, useTranslation } from '@/lib/i18n';
import type { ChangelogEntry } from '@/lib/changelog';
import { keyEventRoot } from '@/lib/key-events';
import { cn } from '@/lib/utils';

const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return reduced;
}

function formatEntryDate(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return formatLocaleDate(new Date(y, m - 1, d), { day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * "Hvad er nyt" after an update: the student-facing notes of every version
 * since the one this browser last saw (decided in lib/whats-new.ts). A modal
 * because it is shown at most once per version and never together with a
 * server announcement (ProductPromptsHost checks that first).
 */
export function WhatsNewDialog({ entries, onClose }: { entries: ChangelogEntry[]; onClose: () => void }) {
  const { t, locale } = useTranslation();
  const reduced = useReducedMotion();
  const [entered, setEntered] = useState(false);
  const [exiting, setExiting] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef<Element | null>(null);

  useEffect(() => {
    restoreFocusRef.current = document.activeElement;
    requestAnimationFrame(() => requestAnimationFrame(() => setEntered(true)));
    const focusTimer = window.setTimeout(() => primaryRef.current?.focus(), 30);
    return () => {
      clearTimeout(focusTimer);
      const previous = restoreFocusRef.current;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  const close = () => {
    if (exiting) return;
    setExiting(true);
    window.setTimeout(onClose, reduced ? 0 : 160);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      // Keep Tab inside the dialog.
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>('button, a[href], [tabindex]:not([tabindex="-1"])'),
      ).filter((el) => !el.hasAttribute('disabled'));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    keyEventRoot().addEventListener('keydown', onKey);
    return () => keyEventRoot().removeEventListener('keydown', onKey);
  });

  if (entries.length === 0) return null;
  const notes = (entry: ChangelogEntry) => (locale === 'en' ? entry.en : entry.da);
  const single = entries.length === 1;
  const heading = single ? notes(entries[0]).title : t('whatsNew.title');
  const visible = entered && !exiting;

  const dialog = (
    <div
      className="fixed inset-0 z-[300] flex items-end justify-center p-4 sm:items-center"
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-black/45 backdrop-blur-[2px]"
        style={{ opacity: visible ? 1 : 0, transition: `opacity ${reduced ? 120 : 200}ms ease` }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bl-whats-new-title"
        className="relative flex max-h-[min(640px,calc(100vh-2rem))] w-full max-w-[480px] flex-col overflow-hidden rounded-2xl border bg-background text-foreground shadow-[0_2px_8px_oklch(0_0_0/0.08),0_24px_72px_oklch(0_0_0/0.22)]"
        style={{
          opacity: visible ? 1 : 0,
          transform: reduced || visible ? 'translateY(0) scale(1)' : 'translateY(8px) scale(0.97)',
          transition: reduced ? 'opacity 120ms ease' : `opacity 200ms ${EASE_OUT}, transform 220ms ${EASE_OUT}`,
        }}
      >
        <div className="flex items-start gap-3 border-b px-5 pb-4 pt-5">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Sparkles className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="m-0 text-xs font-semibold uppercase tracking-wide text-primary">{t('whatsNew.eyebrow')}</p>
            <h2 id="bl-whats-new-title" className="m-0 mt-0.5 text-lg font-semibold tracking-tight text-balance">{heading}</h2>
            {single && (
              <p className="m-0 mt-0.5 text-xs text-muted-foreground tabular-nums">
                {t('whatsNew.versionLabel', { version: entries[0].version })} · {formatEntryDate(entries[0].date)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={close}
            aria-label={t('whatsNew.close')}
            className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-muted hover:text-foreground active:scale-[0.96]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-5 py-4">
          {entries.map((entry) => {
            const n = notes(entry);
            return (
              <section key={entry.version} aria-label={t('whatsNew.versionLabel', { version: entry.version })}>
                {!single && (
                  <div className="mb-2">
                    <h3 className="m-0 text-base font-semibold">{n.title}</h3>
                    <p className="m-0 text-xs text-muted-foreground tabular-nums">
                      {t('whatsNew.versionLabel', { version: entry.version })} · {formatEntryDate(entry.date)}
                    </p>
                  </div>
                )}
                {n.intro && <p className="m-0 mb-3 text-sm text-muted-foreground text-pretty">{n.intro}</p>}
                <div className="space-y-4">
                  {n.groups.map((group) => (
                    <div key={group.title}>
                      <h4 className="m-0 mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group.title}</h4>
                      <ul className="m-0 list-none space-y-1.5 p-0">
                        {group.items.map((item) => (
                          <li key={item} className="flex gap-2 text-sm text-foreground">
                            <Check aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0 text-primary')} />
                            <span className="text-pretty">{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>

        <div className="border-t px-5 py-3">
          <button
            ref={primaryRef}
            type="button"
            onClick={close}
            className="inline-flex h-10 w-full cursor-pointer items-center justify-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition-[opacity,transform] duration-150 hover:opacity-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.98]"
          >
            {t('whatsNew.gotIt')}
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(dialog, document.getElementById('il-root') || document.body);
}
