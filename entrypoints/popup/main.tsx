// Toolbar popup: next lesson, unread counts and when Lectio was last checked.
// Reads only the notification engine's state in `browser.storage.local`. It
// never contacts Lectio and needs no permission beyond the existing `storage`.

import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { Bell, Calendar, ChevronRight, MessageSquare, Settings } from 'lucide-react';
import { loadState } from '@/lib/notifications/state';
import { extensionKV, markFeedRead, onNotifyStorageChange } from '@/lib/notifications/storage';
import { lectioUrls } from '@/lib/notifications/format';
import { STORAGE_KEYS, type FeedEntry, type NotifyLocale } from '@/lib/notifications/types';
import { summarize, type PopupInput, type PopupLesson, type PopupSummary } from '@/lib/popup/summary';
import './style.css';

const STRINGS = {
  da: {
    checked: (rel: string) => `Tjekket ${rel}`,
    neverChecked: 'Ikke tjekket endnu',
    justNow: 'lige nu',
    minutesAgo: (n: number) => `for ${n} min. siden`,
    hoursAgo: (n: number) => `for ${n} t. siden`,
    daysAgo: (n: number) => `for ${n} ${n === 1 ? 'dag' : 'dage'} siden`,
    now: 'Nu',
    next: 'Næste modul',
    until: (t: string) => `til ${t}`,
    today: 'I dag',
    tomorrow: 'I morgen',
    noLesson: 'Ingen kommende moduler i den hentede uge',
    unreadMessages: 'Ulæste beskeder',
    notifications: 'Notifikationer',
    unknown: '–',
    markAllRead: 'Markér alle som læst',
    stale: 'Åbn Lectio for at opdatere. Vi tjekker kun, mens en Lectio-fane er åben.',
    off: 'Slå notifikationer til under Indstillinger → Notifikationer, så viser vi dit næste modul og nye beskeder her.',
    noLogin: 'Log ind på Lectio, så viser vi dit næste modul og nye beskeder her.',
    openLectio: 'Åbn Lectio',
    settings: 'Indstillinger',
    room: 'lokale',
  },
  en: {
    checked: (rel: string) => `Checked ${rel}`,
    neverChecked: 'Not checked yet',
    justNow: 'just now',
    minutesAgo: (n: number) => `${n} min ago`,
    hoursAgo: (n: number) => `${n} h ago`,
    daysAgo: (n: number) => `${n} ${n === 1 ? 'day' : 'days'} ago`,
    now: 'Now',
    next: 'Next lesson',
    until: (t: string) => `until ${t}`,
    today: 'Today',
    tomorrow: 'Tomorrow',
    noLesson: 'No upcoming lessons in the fetched week',
    unreadMessages: 'Unread messages',
    notifications: 'Notifications',
    unknown: '–',
    markAllRead: 'Mark all as read',
    stale: 'Open Lectio to refresh. We only check while a Lectio tab is open.',
    off: 'Turn on notifications under Settings → Notifications to see your next lesson and new messages here.',
    noLogin: 'Log in to Lectio to see your next lesson and new messages here.',
    openLectio: 'Open Lectio',
    settings: 'Settings',
    room: 'room',
  },
} as const;

type Strings = (typeof STRINGS)[NotifyLocale];

/** Lectio was last checked this long ago: past this, say that a Lectio tab must be opened. */
const STALE_MS = 60 * 60 * 1000;

async function readInput(): Promise<PopupInput> {
  const [{ settings, context, state, snapshot }, raw] = await Promise.all([
    loadState(extensionKV),
    extensionKV.get([STORAGE_KEYS.feed]),
  ]);
  return { settings, context, state, snapshot, feed: (raw[STORAGE_KEYS.feed] as FeedEntry[] | undefined) ?? [] };
}

function relative(s: Strings, at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return s.justNow;
  if (minutes < 60) return s.minutesAgo(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return s.hoursAgo(hours);
  return s.daysAgo(Math.floor(hours / 24));
}

function dayLabel(s: Strings, locale: NotifyLocale, startsAt: number, now: number): string {
  const day = new Date(startsAt);
  const today = new Date(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(today.getDate() + 1);
  if (day.toDateString() === today.toDateString()) return s.today;
  if (day.toDateString() === tomorrow.toDateString()) return s.tomorrow;
  const label = day.toLocaleDateString(locale === 'da' ? 'da-DK' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'short' });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function openUrl(url: string) {
  void browser.tabs.create({ url }).finally(() => window.close());
}

/** Same as the old toolbar click: open BetterLectio settings in the active Lectio tab, else open Lectio. */
async function openSettings(fallbackUrl: string) {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error('no tab');
    await browser.tabs.sendMessage(tab.id, { action: 'openSettings' });
  } catch {
    await browser.tabs.create({ url: fallbackUrl });
  }
  window.close();
}

function LessonCard({ s, locale, next, now }: { s: Strings; locale: NotifyLocale; next: PopupLesson; now: number }) {
  const { lesson, ongoing } = next;
  const name = lesson.hold || lesson.title;
  const sub = lesson.hold && lesson.title && lesson.title !== lesson.hold ? lesson.title : '';
  return (
    <button
      type="button"
      onClick={() => lesson.url && openUrl(lesson.url)}
      className="group flex w-full items-start gap-3 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <Calendar className="size-4" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {ongoing ? s.now : s.next}
        </span>
        <span className="block truncate text-sm font-medium text-foreground">{name}</span>
        {sub && <span className="block truncate text-sm text-muted-foreground">{sub}</span>}
        <span className="block text-xs text-muted-foreground tabular-nums">
          {ongoing ? s.until(lesson.end) : `${dayLabel(s, locale, next.startsAt, now)} · ${lesson.start}–${lesson.end}`}
          {lesson.room ? ` · ${s.room} ${lesson.room}` : ''}
        </span>
      </span>
      <ChevronRight className="mt-2 size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
    </button>
  );
}

function CountTile({ icon: Icon, label, value, onClick }: { icon: typeof Bell; label: string; value: string; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className="flex flex-1 flex-col gap-1 rounded-xl border border-border bg-card p-3 text-left transition-colors enabled:hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5" aria-hidden="true" />
        {label}
      </span>
      <span className="text-2xl font-semibold tabular-nums text-foreground">{value}</span>
    </button>
  );
}

function Popup() {
  const [input, setInput] = useState<PopupInput | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      readInput().then((next) => alive && setInput(next)).catch(() => {});
      setNow(Date.now());
    };
    refresh();
    const unsubscribe = onNotifyStorageChange(refresh);
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      alive = false;
      unsubscribe();
      clearInterval(timer);
    };
  }, []);

  if (!input) return <div className="h-40" />;

  const locale: NotifyLocale = input.context?.locale ?? (navigator.language.toLowerCase().startsWith('da') ? 'da' : 'en');
  const s = STRINGS[locale];
  document.documentElement.lang = locale;
  const summary: PopupSummary = summarize(input, now);
  const urls = input.context ? lectioUrls(input.context.origin, input.context.schoolId) : null;
  const home = input.context ? `${input.context.origin}/lectio/${input.context.schoolId}/forside.aspx` : 'https://www.lectio.dk/';
  const stale = summary.ready && (summary.checkedAt === null || now - summary.checkedAt > STALE_MS);

  return (
    <div className="flex flex-col gap-3 p-4">
      <header className="flex items-center gap-2.5">
        <img src="/icon/48.png" alt="" className="size-7 rounded-md" />
        <div className="min-w-0 flex-1">
          <h1 className="text-base font-semibold leading-tight">Better Lectio</h1>
          {summary.ready && (
            <p className="text-xs text-muted-foreground">
              {summary.checkedAt ? s.checked(relative(s, summary.checkedAt, now)) : s.neverChecked}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void openSettings(home)}
          className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          aria-label={s.settings}
          title={s.settings}
        >
          <Settings className="size-4" aria-hidden="true" />
        </button>
      </header>

      {!summary.ready ? (
        <p className="rounded-xl border border-border bg-card p-3 text-sm text-muted-foreground">
          {input.context ? s.off : s.noLogin}
        </p>
      ) : (
        <>
          {summary.nextLesson ? (
            <LessonCard s={s} locale={locale} next={summary.nextLesson} now={now} />
          ) : (
            <p className="rounded-xl border border-border bg-card p-3 text-sm text-muted-foreground">{s.noLesson}</p>
          )}

          <div className="flex gap-2">
            <CountTile
              icon={MessageSquare}
              label={s.unreadMessages}
              value={summary.unreadMessages === null ? s.unknown : String(summary.unreadMessages)}
              onClick={urls ? () => openUrl(urls.messages) : undefined}
            />
            <CountTile icon={Bell} label={s.notifications} value={String(summary.unreadFeed)} />
          </div>

          {summary.recentUnread.length > 0 && (
            <section className="flex flex-col gap-1">
              <ul className="flex flex-col">
                {summary.recentUnread.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      onClick={() => {
                        void markFeedRead([entry.id]).finally(() => openUrl(entry.url));
                      }}
                      className="flex w-full flex-col rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <span className="truncate text-sm font-medium text-foreground">{entry.title}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {entry.message} · {relative(s, entry.at, now)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => void markFeedRead()}
                className="self-end rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {s.markAllRead}
              </button>
            </section>
          )}

          {stale && <p className="text-xs text-muted-foreground">{s.stale}</p>}
        </>
      )}

      <button
        type="button"
        onClick={() => openUrl(home)}
        className="rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {s.openLectio}
      </button>
    </div>
  );
}

render(<Popup />, document.getElementById('app')!);
