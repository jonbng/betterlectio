/**
 * "Last good copy" — the view. Renders a saved copy behind a plain age
 * banner. Rendered snapshots are shown inert (buildInertSnapshot strips
 * forms, handlers and script URLs; the container also has `inert`), the
 * schedule is a simple agenda built from the parsed week.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import { CloudOff, RefreshCw, ExternalLink } from 'lucide-react';
import { render } from '@/lib/i18n/render';
import { getLocale } from '@/lib/i18n';
import { getHoldDisplayName } from '@/lib/hold-mapping';
import { buildInertSnapshot, type PageSnapshot, type OfflineScheduleWeek } from '@/lib/instant-nav/snapshot-cache';
import { offlineBannerText, type BannerLocale, type OfflineReason } from './policy';

export const OFFLINE_COPY_ID = 'bl-offline-copy';
export const OFFLINE_ACTIVE_CLASS = 'bl-offline-copy-active';

function bannerLocale(): BannerLocale {
  try {
    return getLocale() === 'en' ? 'en' : 'da';
  } catch {
    return 'da';
  }
}

const COPY = {
  da: {
    retry: 'Prøv igen',
    online: 'Forbindelsen er tilbage – prøv igen for at hente den nyeste version.',
    showNative: 'Vis Lectios side',
    none: 'Der er ingen gemt kopi af denne side endnu.',
    noneOffline: 'Du er offline, og der er ingen gemt kopi af denne side endnu.',
    noLessons: 'Ingen moduler denne dag',
    cancelled: 'Aflyst',
    allDay: 'Hele dagen',
    week: 'Uge',
  },
  en: {
    retry: 'Try again',
    online: 'You are back online – try again to load the latest version.',
    showNative: 'Show Lectio’s page',
    none: 'There is no saved copy of this page yet.',
    noneOffline: 'You are offline and there is no saved copy of this page yet.',
    noLessons: 'No lessons this day',
    cancelled: 'Cancelled',
    allDay: 'All day',
    week: 'Week',
  },
} as const;

export interface OfflineCopyProps {
  snapshot: PageSnapshot | null;
  reason: OfflineReason;
  onRetry: () => void;
  /** Standalone mode (Lectio error page): offer the native page. */
  onShowNative?: () => void;
  now?: () => number;
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

function InertSnapshot({ html }: { html: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.replaceChildren(buildInertSnapshot(html, document));
  }, [html]);
  return <div ref={ref} inert data-bl-stale="true" className="pointer-events-none select-text" />;
}

function holdLabel(hold: string): string {
  return hold
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => {
      try {
        return getHoldDisplayName(h);
      } catch {
        return h;
      }
    })
    .join(', ');
}

function ScheduleAgenda({ week, locale }: { week: OfflineScheduleWeek; locale: BannerLocale }) {
  const c = COPY[locale];
  const byDay = new Map<string, OfflineScheduleWeek['lessons']>();
  for (const day of week.days) byDay.set(day, []);
  for (const lesson of week.lessons) {
    if (!byDay.has(lesson.date)) byDay.set(lesson.date, []);
    byDay.get(lesson.date)!.push(lesson);
  }
  const fmt = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'da-DK', { weekday: 'long', day: 'numeric', month: 'long' });
  const weekNo = week.week.split('-W')[1]?.replace(/^0/, '') ?? '';
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pb-10 pt-4 sm:px-6">
      <h1 className="text-2xl font-bold tracking-[-0.025em] text-foreground">{c.week} {weekNo}</h1>
      {Array.from(byDay.entries()).map(([day, lessons]) => {
        const [y, m, d] = day.split('-').map(Number);
        const label = fmt.format(new Date(y, m - 1, d));
        const sorted = [...lessons].sort((a, b) => (a.start || '00:00').localeCompare(b.start || '00:00'));
        return (
          <section key={day} className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
            <h2 className="border-b border-border px-4 py-2.5 text-sm font-semibold text-foreground first-letter:uppercase">{label}</h2>
            {sorted.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">{c.noLessons}</p>
            ) : (
              <ul className="divide-y divide-border">
                {sorted.map((lesson) => (
                  <li key={`${lesson.key}-${day}`} className="flex gap-4 px-4 py-2.5">
                    <span className="w-24 shrink-0 text-sm tabular-nums text-muted-foreground">
                      {lesson.start ? `${lesson.start}–${lesson.end}` : c.allDay}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block text-sm font-medium text-foreground ${lesson.cancelled ? 'line-through opacity-60' : ''}`}>
                        {lesson.title || holdLabel(lesson.hold) || '—'}
                        {lesson.cancelled && (
                          <span className="ml-2 rounded-full bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive no-underline">{c.cancelled}</span>
                        )}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {[lesson.title ? holdLabel(lesson.hold) : '', lesson.room, lesson.teachers.join(', ')].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

export function OfflineCopyView({ snapshot, reason, onRetry, onShowNative, now = Date.now }: OfflineCopyProps) {
  const locale = bannerLocale();
  const c = COPY[locale];
  const online = useOnline();
  const banner = snapshot ? offlineBannerText(reason, snapshot.savedAt, now(), locale) : null;
  return (
    <div className="flex min-h-full flex-col">
      <div
        role="status"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[oklch(0.85_0.08_80)] bg-[oklch(0.97_0.03_85)] px-4 py-2.5 text-[oklch(0.35_0.06_70)] dark:border-[oklch(0.4_0.05_80)] dark:bg-[oklch(0.24_0.03_80)] dark:text-[oklch(0.9_0.05_85)]"
      >
        <CloudOff size={16} strokeWidth={2} aria-hidden="true" className="shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            {banner ? banner.title : reason === 'offline' ? c.noneOffline : c.none}
          </p>
          <p className="text-xs opacity-80">{online && reason === 'offline' ? c.online : banner?.detail}</p>
        </div>
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-current/25 bg-background/60 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <RefreshCw size={13} aria-hidden="true" />
          {c.retry}
        </button>
        {onShowNative && (
          <button
            type="button"
            onClick={onShowNative}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <ExternalLink size={13} aria-hidden="true" />
            {c.showNative}
          </button>
        )}
      </div>
      {snapshot?.kind === 'schedule' && snapshot.schedule ? (
        <ScheduleAgenda week={snapshot.schedule} locale={locale} />
      ) : snapshot ? (
        <InertSnapshot html={snapshot.html} />
      ) : null}
    </div>
  );
}

/**
 * Show a copy inside `#il-lectio-content`, hiding (not removing) whatever is
 * there. Returns an unmount function that restores the live page.
 */
export function mountOfflineCopyIn(container: HTMLElement, props: OfflineCopyProps): () => void {
  let host = document.getElementById(OFFLINE_COPY_ID);
  if (host && host.parentElement !== container) {
    render(null, host);
    host.remove();
    host = null;
  }
  if (!host) {
    host = document.createElement('div');
    host.id = OFFLINE_COPY_ID;
    container.appendChild(host);
  }
  const addedClasses = (props.snapshot?.bodyClasses ?? []).filter((cls) => !document.body.classList.contains(cls));
  for (const cls of addedClasses) document.body.classList.add(cls);
  container.classList.add(OFFLINE_ACTIVE_CLASS);
  render(<OfflineCopyView {...props} />, host);
  container.scrollTop = 0;
  const mounted = host;
  return () => {
    try { render(null, mounted); } catch { /* ignore */ }
    mounted.remove();
    container.classList.remove(OFFLINE_ACTIVE_CLASS);
    for (const cls of addedClasses) document.body.classList.remove(cls);
  };
}

export function isOfflineCopyShown(): boolean {
  return Boolean(document.getElementById(OFFLINE_COPY_ID));
}
