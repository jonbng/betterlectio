// Toolbar popup: next lesson, unread counts and when Lectio was last checked.
// Reads only what open Lectio tabs already stored in `browser.storage.local`
// (the notification engine's state and the popup's copies of today's
// schedule, the own week schedule and the unread count,
// lib/popup/page-bridge.ts). It never contacts Lectio and needs no permission
// beyond the existing `storage`: an open Lectio tab is found by pinging our own
// content script (lib/popup/tabs.ts), not by reading tab URLs.

import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { Bell, Calendar, ChevronRight, MessageSquare, Settings } from 'lucide-react';
import { loadState } from '@/lib/notifications/state';
import { extensionKV, markFeedRead, onNotifyStorageChange } from '@/lib/notifications/storage';
import { lectioUrls } from '@/lib/notifications/format';
import { DEFAULT_NOTIFY_SETTINGS, DEFAULT_POLL_STATE, STORAGE_KEYS, type FeedEntry, type NotifyLocale } from '@/lib/notifications/types';
import {
  POPUP_SCHEDULE_KEY,
  POPUP_UNREAD_KEY,
  isScheduleMirror,
  isUnreadMirror,
  lessonWhen,
  summarize,
  unreadAgeHint,
  type PopupInput,
  type PopupLesson,
  type PopupSummary,
} from '@/lib/popup/summary';
import { POPUP_WEEK_KEY, isWeekMirror } from '@/lib/popup/week-mirror';
import { openInLectio, openSettingsInLectio, type TabLike, type TabsApi } from '@/lib/popup/tabs';
import './style.css';

const STRINGS = {
  da: {
    checked: (rel: string) => `Tjekket ${rel}`,
    justNow: 'lige nu',
    minutesAgo: (n: number) => `for ${n} min. siden`,
    hoursAgo: (n: number) => `for ${n} t. siden`,
    daysAgo: (n: number) => `for ${n} ${n === 1 ? 'dag' : 'dage'} siden`,
    now: 'Nu',
    next: 'Næste modul',
    noLessonWeek: 'Ingen kommende moduler i den hentede uge',
    noLessonToday: 'Ikke flere moduler i dag',
    neverOpened: 'Åbn Lectio én gang, så viser vi din næste time her.',
    scheduleOld: 'Åbn Lectio, så opdaterer vi din næste time her.',
    unreadMessages: 'Ulæste beskeder',
    notifications: 'Notifikationer',
    notificationsOff: 'Fra',
    turnOn: 'Slå til',
    unknown: '–',
    markAllRead: 'Markér alle som læst',
    stale: 'Åbn Lectio for at opdatere. Vi tjekker kun, mens en Lectio-fane er åben.',
    openLectio: 'Åbn Lectio',
    settings: 'Indstillinger',
    room: 'lokale',
  },
  en: {
    checked: (rel: string) => `Checked ${rel}`,
    justNow: 'just now',
    minutesAgo: (n: number) => `${n} min ago`,
    hoursAgo: (n: number) => `${n} h ago`,
    daysAgo: (n: number) => `${n} ${n === 1 ? 'day' : 'days'} ago`,
    now: 'Now',
    next: 'Next lesson',
    noLessonWeek: 'No upcoming lessons in the fetched week',
    noLessonToday: 'No more lessons today',
    neverOpened: 'Open Lectio once and we will show your next lesson here.',
    scheduleOld: 'Open Lectio and we will update your next lesson here.',
    unreadMessages: 'Unread messages',
    notifications: 'Notifications',
    notificationsOff: 'Off',
    turnOn: 'Turn on',
    unknown: '–',
    markAllRead: 'Mark all as read',
    stale: 'Open Lectio to refresh. We only check while a Lectio tab is open.',
    openLectio: 'Open Lectio',
    settings: 'Settings',
    room: 'room',
  },
} as const;

type Strings = (typeof STRINGS)[NotifyLocale];

/** Lectio was last checked this long ago: past this, say that a Lectio tab must be opened. */
const STALE_MS = 60 * 60 * 1000;

const EMPTY_INPUT: PopupInput = {
  settings: DEFAULT_NOTIFY_SETTINGS,
  context: null,
  state: DEFAULT_POLL_STATE,
  snapshot: null,
  feed: [],
  mirror: null,
  week: null,
  unread: null,
};

async function readInput(): Promise<PopupInput> {
  const [{ settings, context, state, snapshot }, raw] = await Promise.all([
    loadState(extensionKV),
    extensionKV.get([STORAGE_KEYS.feed, POPUP_SCHEDULE_KEY, POPUP_WEEK_KEY, POPUP_UNREAD_KEY]),
  ]);
  const mirror = raw[POPUP_SCHEDULE_KEY];
  const week = raw[POPUP_WEEK_KEY];
  const unread = raw[POPUP_UNREAD_KEY];
  return {
    settings,
    context,
    state,
    snapshot,
    feed: (raw[STORAGE_KEYS.feed] as FeedEntry[] | undefined) ?? [],
    mirror: isScheduleMirror(mirror) ? mirror : null,
    week: isWeekMirror(week) ? week : null,
    unread: isUnreadMirror(unread) ? unread : null,
  };
}

/** `browser.tabs` / `browser.windows` calls that need no permission (no URLs are read). */
const tabsApi: TabsApi = {
  query: async () => (await browser.tabs.query({})) as TabLike[],
  currentWindowId: async () => (await browser.windows.getCurrent()).id,
  sendMessage: (tabId, message) => browser.tabs.sendMessage(tabId, message),
  update: (tabId, props) => browser.tabs.update(tabId, props),
  create: (props) => browser.tabs.create(props),
  focusWindow: (windowId) => browser.windows.update(windowId, { focused: true }),
};

/** Run a tab action, then close the popup (also when it failed: the browser shows its own error). */
function act(run: () => Promise<unknown>) {
  void run().catch(() => {}).finally(() => window.close());
}

function relative(s: Strings, at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return s.justNow;
  if (minutes < 60) return s.minutesAgo(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return s.hoursAgo(hours);
  return s.daysAgo(Math.floor(hours / 24));
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function LessonCard({ s, locale, next, now, onOpen }: { s: Strings; locale: NotifyLocale; next: PopupLesson; now: number; onOpen: () => void }) {
  const { lesson, ongoing } = next;
  const name = lesson.hold || lesson.title;
  const sub = lesson.hold && lesson.title && lesson.title !== lesson.hold ? lesson.title : '';
  return (
    <button
      type="button"
      onClick={onOpen}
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
          {capitalize(lessonWhen(next, now, locale))}
          {lesson.room ? ` · ${s.room} ${lesson.room}` : ''}
        </span>
      </span>
      <ChevronRight className="mt-2 size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
    </button>
  );
}

function Notice({ children }: { children: string }) {
  return <p className="rounded-xl border border-border bg-card p-3 text-sm text-muted-foreground">{children}</p>;
}

function CountTile({ icon: Icon, label, value, hint, hintMuted, onClick }: { icon: typeof Bell; label: string; value: string; hint?: string; hintMuted?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-1 flex-col gap-1 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5" aria-hidden="true" />
        {label}
      </span>
      <span className="flex items-baseline gap-2">
        <span className="text-2xl font-semibold tabular-nums text-foreground">{value}</span>
        {hint && <span className={hintMuted ? 'text-xs text-muted-foreground tabular-nums' : 'text-xs font-medium text-primary'}>{hint}</span>}
      </span>
    </button>
  );
}

function Popup() {
  const [input, setInput] = useState<PopupInput | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      readInput()
        .then((next) => alive && setInput(next))
        // Storage unreadable (context invalidated mid-update): show the empty states, never a blank popup.
        .catch(() => alive && setInput((current) => current ?? EMPTY_INPUT));
      setNow(Date.now());
    };
    refresh();
    const unsubscribe = onNotifyStorageChange(refresh);
    const onMirror = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && (POPUP_SCHEDULE_KEY in changes || POPUP_WEEK_KEY in changes || POPUP_UNREAD_KEY in changes)) refresh();
    };
    try { browser.storage.onChanged.addListener(onMirror); } catch { /* no live updates */ }
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      alive = false;
      unsubscribe();
      try { browser.storage.onChanged.removeListener(onMirror); } catch { /* already gone */ }
      clearInterval(timer);
    };
  }, []);

  if (!input) return <div className="h-40" aria-busy="true" />;

  const locale: NotifyLocale = input.context?.locale ?? (navigator.language.toLowerCase().startsWith('da') ? 'da' : 'en');
  const s = STRINGS[locale];
  document.documentElement.lang = locale;
  const summary: PopupSummary = summarize(input, now);
  const schoolId = input.context?.schoolId ?? input.mirror?.schoolId ?? input.week?.schoolId ?? input.unread?.schoolId ?? null;
  const origin = input.context?.origin ?? 'https://www.lectio.dk';
  const urls = schoolId ? lectioUrls(origin, schoolId) : null;
  const home = schoolId ? `${origin}/lectio/${schoolId}/forside.aspx` : 'https://www.lectio.dk/';
  const stale = summary.notificationsOn && input.context !== null && (summary.checkedAt === null || now - summary.checkedAt > STALE_MS);
  const hadSchedule = Boolean(input.snapshot?.schedule || input.mirror || input.week);
  const unreadHint = unreadAgeHint(summary.unreadAt, now, locale) ?? undefined;

  const lessonBlock = (() => {
    if (summary.lessonState === 'found' && summary.nextLesson) {
      const url = summary.nextLesson.lesson.url;
      return <LessonCard s={s} locale={locale} next={summary.nextLesson} now={now} onOpen={() => act(() => openInLectio(tabsApi, url || (urls ? urls.schedule() : null), home))} />;
    }
    if (summary.lessonState === 'none') return <Notice>{summary.scope === 'today' ? s.noLessonToday : s.noLessonWeek}</Notice>;
    return <Notice>{hadSchedule ? s.scheduleOld : s.neverOpened}</Notice>;
  })();

  return (
    <div className="flex flex-col gap-3 p-4">
      <header className="flex items-center gap-2.5">
        <img src="/icon/48.png" alt="" className="size-7 rounded-md" />
        <div className="min-w-0 flex-1">
          <h1 className="text-base font-semibold leading-tight">Better Lectio</h1>
          {summary.checkedAt !== null && (
            <p className="text-xs text-muted-foreground">{s.checked(relative(s, summary.checkedAt, now))}</p>
          )}
        </div>
        <button
          type="button"
          onClick={() => act(() => openSettingsInLectio(tabsApi, home))}
          className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          aria-label={s.settings}
          title={s.settings}
        >
          <Settings className="size-4" aria-hidden="true" />
        </button>
      </header>

      {lessonBlock}

      <div className="flex gap-2">
        <CountTile
          icon={MessageSquare}
          label={s.unreadMessages}
          value={summary.unreadMessages === null ? s.unknown : String(summary.unreadMessages)}
          hint={unreadHint}
          hintMuted
          onClick={() => act(() => openInLectio(tabsApi, urls ? urls.messages : null, home))}
        />
        {summary.notificationsOn ? (
          <CountTile
            icon={Bell}
            label={s.notifications}
            value={String(summary.unreadFeed)}
            // The bell lives in the Lectio tab; bring it to the front (or open Lectio).
            onClick={() => act(() => openInLectio(tabsApi, null, home))}
          />
        ) : (
          <CountTile
            icon={Bell}
            label={s.notifications}
            value={s.notificationsOff}
            hint={s.turnOn}
            onClick={() => act(() => openSettingsInLectio(tabsApi, home, 'notifications'))}
          />
        )}
      </div>

      {summary.recentUnread.length > 0 && (
        <section className="flex flex-col gap-1">
          <ul className="flex flex-col">
            {summary.recentUnread.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  onClick={() => act(() => markFeedRead([entry.id]).catch(() => {}).then(() => openInLectio(tabsApi, entry.url || null, home)))}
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

      <button
        type="button"
        onClick={() => act(() => openInLectio(tabsApi, null, home))}
        className="rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {s.openLectio}
      </button>
    </div>
  );
}

render(<Popup />, document.getElementById('app')!);
