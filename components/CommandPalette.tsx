import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  Bell, BookOpen, CalendarDays, ClipboardList, CornerDownLeft, DoorOpen, History, IdCard, LayoutGrid, LifeBuoy, Mail,
  MessageCircle, MessageSquare, Search, Settings, SquarePen, Users, UsersRound, Zap,
} from 'lucide-react';
import { browser } from 'wxt/browser';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import type { OpgaveEntry } from '@/components/OpgaverPage';
import { recallThreadList } from '@/components/beskeder/snapshot';
import { threadUrl } from '@/lib/beskeder-chat';
import { startNewMessage } from '@/lib/beskeder-compose-nav';
import { pinsKey, readPins } from '@/lib/beskeder-pins';
import {
  EXTRA_PAGES,
  MAIN_PAGES,
  bareKeyShortcutsEnabled,
  findSkemaEntries,
  isPageShortcut,
  isPaletteShortcut,
  makeEntry,
  pageForDigit,
  pageIdForLocation,
  pushRecentPage,
  rankEntries,
  sanitizeRecentPages,
  threadEntries,
  visibleMainPages,
  type PaletteEntry,
  type PaletteGroup,
  type ThreadSource,
} from '@/lib/command-palette';
import { readFindSkemaIndex } from '@/lib/findskema-index';
import { getRecentPeople, getScheduleUrl, getStarredPeople } from '@/lib/findskema-storage';
import { useTranslation } from '@/lib/i18n';
import { keyEventRoot } from '@/lib/key-events';
import { STORAGE_KEYS, type Snapshot } from '@/lib/notifications/types';
import { getCachedOpgaver } from '@/lib/opgaver-deadlines-cache';
import { getCachedProfile, getLoggedInUserId } from '@/lib/profile-cache';
import { formatShortcut } from '@/lib/platform-keys';
import { getSettings } from '@/lib/settings-storage';
import { cn } from '@/lib/utils';

const GROUP_ICONS: Record<PaletteGroup, typeof Search> = {
  actions: Zap,
  recent: History,
  pages: LayoutGrid,
  assignments: ClipboardList,
  threads: MessageSquare,
  holds: UsersRound,
  people: Users,
  rooms: DoorOpen,
  classes: BookOpen,
};

/** Per-entry icons for actions (the model stays icon-free). */
const ENTRY_ICONS: Record<string, typeof Search> = {
  'action:compose': SquarePen,
  'action:settings': Settings,
  'action:settings-notifications': Bell,
  'action:studiekort': IdCard,
  'action:hjaelp': LifeBuoy,
  'action:kontakt': Mail,
  'action:feedback': MessageCircle,
};

const RECENT_KEY_PREFIX = 'bl-cmdk-recent-v1:';
/** Recent rows shown when nothing is typed (the current page is left out). */
const RECENT_SHOWN = 4;

function readRecentPages(schoolId: string): string[] {
  try {
    return sanitizeRecentPages(JSON.parse(localStorage.getItem(RECENT_KEY_PREFIX + schoolId) ?? '[]'));
  } catch {
    return [];
  }
}

/** Remember the page this tab is on (known menu/user-menu pages only). */
function recordCurrentPage(schoolId: string) {
  const id = pageIdForLocation(window.location.pathname, window.location.search);
  if (!id || !schoolId) return;
  try {
    localStorage.setItem(RECENT_KEY_PREFIX + schoolId, JSON.stringify(pushRecentPage(readRecentPages(schoolId), id)));
  } catch {
    /* private mode / quota: recent pages are a convenience */
  }
}

/** Pages that bind ⌘K to their own search box mark it with this attribute. */
const LOCAL_SEARCH_SELECTOR = '[data-bl-cmdk-local]';

function currentSchoolId(): string {
  return window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1] ?? getCachedProfile()?.schoolId ?? '';
}

function currentStudentId(): string | null {
  return getLoggedInUserId() || getCachedProfile()?.studentId || null;
}

/** Messages the notification engine last saw in the inbox (cross-tab, may be absent). */
async function engineThreads(schoolId: string, studentId: string | null): Promise<ThreadSource[]> {
  try {
    const raw = await browser.storage.local.get(STORAGE_KEYS.snapshot);
    const snapshot = raw[STORAGE_KEYS.snapshot] as Snapshot | undefined;
    if (!snapshot || snapshot.owner !== `${schoolId}:${studentId}`) return [];
    return (snapshot.messages?.items ?? []).map((item) => ({ id: item.id, subject: item.subject, sender: item.sender, unread: item.unread }));
  } catch {
    return [];
  }
}

function formatDeadline(date: Date, locale: string): string {
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(locale === 'en' ? 'en-GB' : 'da-DK', { weekday: 'short', day: 'numeric', month: 'numeric' });
}

/**
 * ⌘K / Ctrl+K palette over what the extension already has cached, plus bare
 * 1–9 to jump between the menu's pages. Lectio's own Combokeys stay silenced
 * (content.tsx stops key events at <body>); these listeners live on <body>.
 */
export function CommandPalette() {
  const { t, locale } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<PaletteEntry[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const loadEntries = useCallback(async () => {
    const schoolId = currentSchoolId();
    if (!schoolId) return;
    const studentId = currentStudentId();
    const base = `/lectio/${schoolId}`;
    const settings = getSettings();
    const digits = bareKeyShortcutsEnabled(settings.behavior);
    const pages = visibleMainPages(settings.sidebar);
    const extraTitles: Record<string, string> = {
      studiekort: t('navShell.studiekort'),
      hjaelp: t('navShell.help'),
      kontakt: t('navShell.contactLectio'),
    };
    const extraPage = (id: string) => EXTRA_PAGES.find((page) => page.id === id)!;
    const out: PaletteEntry[] = [
      makeEntry({ key: 'action:compose', group: 'actions', title: t('commandPalette.newMessage'), keywords: 'new message ny besked skriv compose', action: 'compose', suggested: true }),
      makeEntry({ key: 'action:settings', group: 'actions', title: t('commandPalette.settings'), keywords: 'settings indstillinger tastaturgenveje keyboard shortcuts', action: 'settings', suggested: true }),
      makeEntry({ key: 'action:studiekort', group: 'actions', title: extraTitles.studiekort, keywords: extraPage('studiekort').keywords, href: `${base}/${extraPage('studiekort').path}`, suggested: true }),
      makeEntry({
        key: 'action:settings-notifications', group: 'actions', title: t('commandPalette.notificationSettings'),
        keywords: 'notifications notifikationer klokke bell', action: 'settings', payload: 'notifications',
      }),
      makeEntry({ key: 'action:feedback', group: 'actions', title: t('navShell.helpFeedback'), keywords: 'feedback hjælp help fejl bug idé idea betterlectio support', action: 'feedback' }),
      makeEntry({ key: 'action:hjaelp', group: 'actions', title: extraTitles.hjaelp, keywords: extraPage('hjaelp').keywords, href: `${base}/${extraPage('hjaelp').path}` }),
      makeEntry({ key: 'action:kontakt', group: 'actions', title: extraTitles.kontakt, keywords: extraPage('kontakt').keywords, href: `${base}/${extraPage('kontakt').path}` }),
    ];

    // Recently visited (not the page we are on), only while nothing is typed.
    const here = pageIdForLocation(window.location.pathname, window.location.search);
    const recentIds = readRecentPages(schoolId).filter((id) => id !== here).slice(0, RECENT_SHOWN);
    for (const id of recentIds) {
      const main = MAIN_PAGES.find((page) => page.id === id);
      const path = main?.path ?? EXTRA_PAGES.find((page) => page.id === id)?.path;
      if (!path) continue;
      out.push(makeEntry({
        key: `recent:${id}`,
        group: 'recent',
        title: main ? t(main.labelKey as Parameters<typeof t>[0]) : extraTitles[id] ?? id,
        href: `${base}/${path}`,
        suggested: true,
        emptyOnly: true,
      }));
    }

    out.push(...pages.map((page, index) => makeEntry({
      key: `page:${page.id}`,
      group: 'pages',
      title: t(page.labelKey as Parameters<typeof t>[0]),
      keywords: page.keywords,
      href: `${base}/${page.path}`,
      hint: digits && index < 9 ? String(index + 1) : undefined,
      suggested: true,
    })));

    // Assignments (the cached OpgaverElev list).
    const now = Date.now();
    for (const entry of getCachedOpgaver(schoolId) ?? []) {
      const due = entry.deadline.getTime();
      const pending = entry.status !== 'afleveret';
      const soon = pending && due > now && due - now < 7 * 24 * 3_600_000;
      const deadline = formatDeadline(entry.deadline, locale);
      out.push(makeEntry({
        key: `opgave:${entry.url || `${entry.hold}|${entry.title}`}`,
        group: 'assignments',
        title: entry.title,
        subtitle: [entry.hold, deadline ? t('commandPalette.deadline', { date: deadline }) : ''].filter(Boolean).join(' · '),
        action: 'opgave',
        payload: entry,
        suggested: soon,
        boost: soon ? 30 - Math.round((due - now) / 3_600_000 / 6) : pending ? 5 : 0,
      }));
    }

    // Threads: pins, this tab's list snapshot, the notification snapshot.
    const pins = readPins(pinsKey(schoolId, studentId));
    const listed = recallThreadList(schoolId)?.threads ?? [];
    const sources: ThreadSource[] = [
      ...pins.map((pin) => ({ id: pin.id, subject: pin.subject, pinned: true })),
      ...listed.filter((thread) => !thread.isDeleted).map((thread) => ({
        id: thread.threadId,
        subject: thread.subject,
        sender: thread.latestSender.fullName || thread.latestSender.name,
        unread: thread.isUnread,
      })),
    ];
    const origin = window.location.origin;
    const toThreadUrl = (id: string) => threadUrl(origin, schoolId, id);
    out.push(...threadEntries(sources, toThreadUrl, t('commandPalette.pinned')));
    setEntries(out);

    // People, holds, rooms, classes (FindSkema index + starred/recent people).
    const starred = getStarredPeople().filter((person) => !person.schoolId || person.schoolId === schoolId);
    const recent = getRecentPeople().filter((person) => !person.schoolId || person.schoolId === schoolId);
    const starredIds = new Set(starred.map((person) => person.id));
    const index = readFindSkemaIndex(schoolId);
    const known = new Set(index.map(([, id]) => id));
    const extra: Array<[string, string]> = [...starred, ...recent]
      .filter((person) => !known.has(person.id))
      .map((person) => [person.name, person.id]);
    const scheduleUrl = (id: string, name: string) => getScheduleUrl(id, schoolId, { name });
    const people = findSkemaEntries([...index, ...extra], scheduleUrl, starredIds);

    const fromEngine = await engineThreads(schoolId, studentId);
    const allThreads = threadEntries([...sources, ...fromEngine], toThreadUrl, t('commandPalette.pinned'));
    setEntries([...out.filter((entry) => entry.group !== 'threads'), ...allThreads, ...people]);
  }, [t, locale]);

  const openPalette = useCallback(() => {
    setQuery('');
    setActive(0);
    setOpen(true);
    void loadEntries();
  }, [loadEntries]);

  // ⌘K / Ctrl+K: capture phase, so the decision sees focus as it was before
  // a page's own ⌘K handler (which focuses its search box) runs.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isPaletteShortcut(event)) return;
      const local = document.querySelector<HTMLElement>(LOCAL_SEARCH_SELECTOR);
      // First press on a page with its own search box focuses that box (the
      // page's handler does it); pressing again from there opens the palette.
      if (!open && local && local.isConnected && local.getClientRects().length > 0 && document.activeElement !== local) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (open) setOpen(false);
      else openPalette();
    };
    const root = keyEventRoot();
    root.addEventListener('keydown', onKey, true);
    return () => root.removeEventListener('keydown', onKey, true);
  }, [open, openPalette]);

  // Bare 1–9 jumps to the n-th page of the menu, only with nothing focused
  // that takes text, no dialog open, and not on type-to-search pages.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (open || !isPageShortcut(event, document.activeElement as HTMLElement | null)) return;
      if (document.querySelector('[role="dialog"][data-state="open"], [aria-modal="true"]')) return;
      if (document.querySelector('[data-bl-type-to-search]')) return;
      const settings = getSettings();
      const page = pageForDigit(event.key, settings.sidebar, settings.behavior);
      const schoolId = currentSchoolId();
      if (!page || !schoolId) return;
      event.preventDefault();
      window.location.assign(`/lectio/${schoolId}/${page.path}`);
    };
    const root = keyEventRoot();
    root.addEventListener('keydown', onKey);
    return () => root.removeEventListener('keydown', onKey);
  }, [open]);

  // Remember known pages for the "Senest besøgt" group (instant navigation
  // swaps pages without a reload, so follow it too).
  useEffect(() => {
    const record = () => recordCurrentPage(currentSchoolId());
    record();
    window.addEventListener('betterlectio:navigated', record);
    return () => window.removeEventListener('betterlectio:navigated', record);
  }, []);

  // The search buttons in the sidebar and the top bar open the palette.
  useEffect(() => {
    const onOpen = () => openPalette();
    window.addEventListener('betterlectio:openCommandPalette', onOpen);
    return () => window.removeEventListener('betterlectio:openCommandPalette', onOpen);
  }, [openPalette]);

  const groups = useMemo(() => rankEntries(entries, query), [entries, query]);
  const flat = useMemo(() => groups.flatMap((group) => group.entries), [groups]);

  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const run = (entry: PaletteEntry | undefined, newTab = false) => {
    if (!entry) return;
    setOpen(false);
    if (entry.action === 'opgave') {
      window.dispatchEvent(new CustomEvent('betterlectio:openOpgaveDetail', { detail: { entry: entry.payload as OpgaveEntry } }));
      return;
    }
    if (entry.action === 'settings') {
      window.dispatchEvent(new CustomEvent('betterlectio:openSettings', { detail: { section: entry.payload as string | undefined } }));
      return;
    }
    if (entry.action === 'compose') {
      startNewMessage(currentSchoolId(), 'palette');
      return;
    }
    if (entry.action === 'feedback') {
      window.dispatchEvent(new CustomEvent('betterlectio:openFeedback'));
      return;
    }
    if (entry.href) {
      if (newTab) window.open(entry.href, '_blank', 'noopener');
      else window.location.assign(entry.href);
    }
  };

  const onInputKey = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((index) => (flat.length ? (index + 1) % flat.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((index) => (flat.length ? (index - 1 + flat.length) % flat.length : 0));
    } else if (event.key === 'Enter') {
      // Never let Enter reach Lectio's surrounding <form>.
      event.preventDefault();
      run(flat[active], event.metaKey || event.ctrlKey);
    }
  };

  const groupLabel = (group: PaletteGroup) => {
    if (group === 'actions') return t('navShell.palette.actions');
    if (group === 'recent') return t('navShell.palette.recent');
    return t(`commandPalette.groups.${group}` as Parameters<typeof t>[0]);
  };
  const digitsOn = open && bareKeyShortcutsEnabled(getSettings().behavior);

  let index = -1;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton={false}
        onOpenAutoFocus={(event: Event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
        className="top-[12vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <DialogTitle className="sr-only">{t('commandPalette.label')}</DialogTitle>
        <DialogDescription className="sr-only">{t('commandPalette.navigateHint')}</DialogDescription>
        <div className="flex items-center gap-2.5 border-b border-border px-4">
          <Search size={17} className="shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onInput={(event) => setQuery((event.target as HTMLInputElement).value)}
            onKeyDown={onInputKey}
            placeholder={t('commandPalette.placeholder')}
            aria-label={t('commandPalette.placeholder')}
            role="combobox"
            aria-expanded="true"
            aria-controls="bl-command-palette-list"
            aria-activedescendant={flat[active] ? `bl-cmdk-${active}` : undefined}
            className="h-13 min-w-0 flex-1 bg-transparent text-lg text-foreground outline-none placeholder:text-muted-foreground"
          />
          <kbd className="rounded border border-border bg-muted px-1.5 text-xs text-muted-foreground max-sm:hidden">Esc</kbd>
        </div>
        <div ref={listRef} id="bl-command-palette-list" role="listbox" className="max-h-[min(60vh,28rem)] overflow-y-auto p-1.5">
          {flat.length === 0 ? (
            <div className="px-4 py-10 text-center" role="status">
              <p className="text-base font-medium text-foreground">{t('commandPalette.empty')}</p>
              <p className="mt-1 text-sm text-muted-foreground">{t('commandPalette.hint')}</p>
            </div>
          ) : groups.map((group) => {
            const Icon = GROUP_ICONS[group.group];
            return (
              <div key={group.group} role="group" aria-label={groupLabel(group.group)} className="pb-1">
                <div className="px-2.5 pb-1 pt-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {groupLabel(group.group)}
                </div>
                {group.entries.map((entry) => {
                  index += 1;
                  const current = index;
                  const selected = current === active;
                  const EntryIcon = ENTRY_ICONS[entry.key] ?? (entry.group === 'assignments' && entry.suggested ? CalendarDays : Icon);
                  return (
                    <div
                      key={entry.key}
                      id={`bl-cmdk-${current}`}
                      data-index={current}
                      role="option"
                      aria-selected={selected}
                      onMouseMove={() => { if (!selected) setActive(current); }}
                      onClick={(event) => run(entry, event.metaKey || event.ctrlKey)}
                      className={cn(
                        'flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-left',
                        selected ? 'bg-accent text-accent-foreground' : 'text-foreground',
                      )}
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                        <EntryIcon size={14} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-base">{entry.title}</span>
                        {entry.subtitle && <span className="block truncate text-sm text-muted-foreground">{entry.subtitle}</span>}
                      </span>
                      {entry.hint && (
                        <kbd className="shrink-0 rounded border border-border bg-muted px-1.5 font-mono text-xs text-muted-foreground" title={t('commandPalette.shortcut', { key: entry.hint })}>
                          {entry.hint}
                        </kbd>
                      )}
                      {selected && <CornerDownLeft size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          <span className="truncate">{t('commandPalette.navigateHint')}</span>
          <span className="shrink-0 max-sm:hidden">
            {digitsOn ? t('commandPalette.numberHint') : t('navShell.palette.openHint', { shortcut: formatShortcut(['mod', 'K']) })}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
