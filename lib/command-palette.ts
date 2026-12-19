// Pure model for the ⌘K command palette and the 1–9 page shortcuts. Every
// entry comes from data the extension already has (settings, local caches,
// the notification snapshot); nothing here fetches from Lectio.

import { fuzzyMatch, normalizeString } from '@/lib/fuzzy-search';
import { getFindSkemaTypeKeyFromId } from '@/lib/findskema-types';

export type PaletteGroup = 'actions' | 'recent' | 'pages' | 'assignments' | 'threads' | 'holds' | 'people' | 'rooms' | 'classes';

export const GROUP_ORDER: readonly PaletteGroup[] = ['actions', 'recent', 'pages', 'assignments', 'threads', 'holds', 'people', 'rooms', 'classes'];

/** Groups that keep their given order while nothing is typed. */
const ORDERED_WHEN_EMPTY: ReadonlySet<PaletteGroup> = new Set(['actions', 'recent', 'pages']);

export interface PaletteEntry {
  /** Unique across the palette, e.g. `page:skema`, `person:S123`. */
  key: string;
  group: PaletteGroup;
  title: string;
  subtitle?: string;
  /** Extra words that match but are not shown (aliases, codes). */
  keywords?: string;
  href?: string;
  /** Opaque action id the component knows how to run (opens a dialog etc.). */
  action?: string;
  /** Data for the action (e.g. the assignment). */
  payload?: unknown;
  /** Small right-aligned hint, e.g. the number shortcut "3". */
  hint?: string;
  /** Shown when the query is empty. */
  suggested?: boolean;
  /** Only shown while nothing is typed (e.g. "recent" rows duplicating a page). */
  emptyOnly?: boolean;
  /** Higher sorts first among equal matches (pinned, soon due…). */
  boost?: number;
  /** Normalized title + subtitle + keywords. */
  searchText: string;
}

export function makeEntry(entry: Omit<PaletteEntry, 'searchText'>): PaletteEntry {
  return { ...entry, searchText: normalizeString([entry.title, entry.subtitle, entry.keywords].filter(Boolean).join(' ')) };
}

// ── Main pages (same order as the sidebar) ─────────────────────────────

export type SidebarSettingKey =
  | 'showForside' | 'showSkema' | 'showElever' | 'showOpgaver' | 'showLektier' | 'showFravaer' | 'showBeskeder'
  | 'showKarakterer' | 'showDokumenter' | 'showModulregnskaber' | 'showLokaler' | 'showStudieplan' | 'showSpoergeskema';

export interface MainPage {
  id: string;
  /** i18n key under sidebar.nav.* */
  labelKey: string;
  /** Path after /lectio/<school>/ */
  path: string;
  settingKey: SidebarSettingKey;
  /** Search aliases (both languages). */
  keywords: string;
}

/** Mirrors navMain + navSecondary in components/AppSidebar.tsx. */
export const MAIN_PAGES: readonly MainPage[] = [
  { id: 'forside', labelKey: 'sidebar.nav.forside', path: 'forside.aspx', settingKey: 'showForside', keywords: 'home forside overblik' },
  { id: 'skema', labelKey: 'sidebar.nav.skema', path: 'SkemaNy.aspx', settingKey: 'showSkema', keywords: 'schedule skema uge week' },
  { id: 'elever', labelKey: 'sidebar.nav.elever', path: 'FindSkema.aspx', settingKey: 'showElever', keywords: 'people elever students find skema' },
  { id: 'opgaver', labelKey: 'sidebar.nav.opgaver', path: 'OpgaverElev.aspx', settingKey: 'showOpgaver', keywords: 'assignments opgaver aflevering' },
  { id: 'lektier', labelKey: 'sidebar.nav.lektier', path: 'material_lektieoversigt.aspx', settingKey: 'showLektier', keywords: 'homework lektier' },
  { id: 'fravaer', labelKey: 'sidebar.nav.fravaer', path: 'subnav/fravaerelev_fravaersaarsager.aspx', settingKey: 'showFravaer', keywords: 'absence fravaer fraværsårsager' },
  { id: 'beskeder', labelKey: 'sidebar.nav.beskeder', path: 'beskeder2.aspx', settingKey: 'showBeskeder', keywords: 'messages beskeder inbox' },
  { id: 'karakterer', labelKey: 'sidebar.nav.karakterer', path: 'grades/grade_report.aspx', settingKey: 'showKarakterer', keywords: 'grades karakterer' },
  { id: 'dokumenter', labelKey: 'sidebar.nav.dokumenter', path: 'dokumentoversigt.aspx', settingKey: 'showDokumenter', keywords: 'documents dokumenter filer files' },
  { id: 'modulregnskaber', labelKey: 'sidebar.nav.modulregnskaber', path: 'forside.aspx?bl=modulregnskaber', settingKey: 'showModulregnskaber', keywords: 'modules modulregnskab' },
  { id: 'lokaler', labelKey: 'sidebar.nav.lokaler', path: 'forside.aspx?bl=lokaler', settingKey: 'showLokaler', keywords: 'rooms lokaler ledige' },
  { id: 'studieplan', labelKey: 'sidebar.nav.studieplan', path: 'studieplan.aspx', settingKey: 'showStudieplan', keywords: 'study plan studieplan' },
  { id: 'spoergeskema', labelKey: 'sidebar.nav.spoergeskema', path: 'spoergeskema/spoergeskema_rapport.aspx', settingKey: 'showSpoergeskema', keywords: 'survey spørgeskema' },
];

/** Pages the student shows in the menu, in menu order; the first nine get 1–9. */
export function visibleMainPages(sidebar: Partial<Record<SidebarSettingKey, boolean>> | undefined): MainPage[] {
  return MAIN_PAGES.filter((page) => sidebar?.[page.settingKey] !== false);
}

/**
 * Bare-key shortcuts (1–9 here, ←/→/T in the schedule) follow
 * `behavior.keyboardShortcuts` (WCAG 2.1.4). Missing = on. ⌘K / Ctrl+K is a
 * modified key and is never affected.
 */
export function bareKeyShortcutsEnabled(behavior: { keyboardShortcuts?: boolean } | undefined): boolean {
  return behavior?.keyboardShortcuts !== false;
}

export function pageForDigit(
  digit: string,
  sidebar: Partial<Record<SidebarSettingKey, boolean>> | undefined,
  behavior?: { keyboardShortcuts?: boolean },
): MainPage | null {
  if (!bareKeyShortcutsEnabled(behavior)) return null;
  if (!/^[1-9]$/.test(digit)) return null;
  return visibleMainPages(sidebar)[Number(digit) - 1] ?? null;
}

// ── Extra pages (user menu, not numbered) ──────────────────────────────

export interface ExtraPage {
  id: 'studiekort' | 'hjaelp' | 'kontakt';
  /** Path after /lectio/<school>/ */
  path: string;
  keywords: string;
}

/** Lectio pages from the user menu: in the palette and in "recent", never in 1–9. */
export const EXTRA_PAGES: readonly ExtraPage[] = [
  { id: 'studiekort', path: 'digitaltStudiekort.aspx', keywords: 'student card studiekort id kort qr rabat legitimation' },
  { id: 'hjaelp', path: 'help/mainhelp.aspx', keywords: 'help hjælp vejledning manual lectio' },
  { id: 'kontakt', path: 'default.aspx?menu=kontakt', keywords: 'contact kontakt lectio fejlmelding support hovedmenu' },
];

// ── Recent pages ───────────────────────────────────────────────────────

export const RECENT_PAGES_LIMIT = 5;

type KnownPage = { id: string; path: string };

function knownPages(): KnownPage[] {
  return [...MAIN_PAGES, ...EXTRA_PAGES];
}

/**
 * Which known page a URL is, by path after /lectio/<school>/ (case-insensitive)
 * and, for pages whose path carries a query (`forside.aspx?bl=lokaler`,
 * `default.aspx?menu=kontakt`), the same query values. `forside.aspx` with a
 * `bl` overlay is that overlay, never Forside.
 */
export function pageIdForLocation(pathname: string, search = ''): string | null {
  const rest = pathname.match(/^\/lectio\/\d+\/(.+)$/i)?.[1]?.toLowerCase();
  if (!rest) return null;
  const params = new URLSearchParams(search);
  for (const page of knownPages()) {
    const [pagePath, pageQuery = ''] = page.path.toLowerCase().split('?');
    if (pagePath !== rest) continue;
    const wanted = new URLSearchParams(pageQuery);
    if (!pageQuery) {
      if (pagePath === 'forside.aspx' && params.get('bl')) continue;
      if (pagePath === 'default.aspx' && params.get('menu')) continue;
      return page.id;
    }
    if ([...wanted].every(([key, value]) => (params.get(key) ?? '').toLowerCase() === value)) return page.id;
  }
  return null;
}

/** Most recent first, no duplicates, unknown ids dropped. */
export function pushRecentPage(list: readonly unknown[], id: string, limit = RECENT_PAGES_LIMIT): string[] {
  const valid = new Set(knownPages().map((page) => page.id));
  if (!valid.has(id)) return sanitizeRecentPages(list, limit);
  return [id, ...sanitizeRecentPages(list, limit).filter((entry) => entry !== id)].slice(0, limit);
}

export function sanitizeRecentPages(list: unknown, limit = RECENT_PAGES_LIMIT): string[] {
  if (!Array.isArray(list)) return [];
  const valid = new Set(knownPages().map((page) => page.id));
  const out: string[] = [];
  for (const entry of list) {
    if (typeof entry === 'string' && valid.has(entry) && !out.includes(entry)) out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
}

export function knownPagePath(id: string): string | null {
  return knownPages().find((page) => page.id === id)?.path ?? null;
}

// ── Keyboard guard for bare-key shortcuts ──────────────────────────────

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
}

/** Element-ish shape so the rule is testable without a DOM. */
export interface FocusLike {
  tagName: string;
  isContentEditable?: boolean;
  type?: string;
}

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week']);

/** True when keys typed now would go into a field (never steal those). */
export function isTypingTarget(el: FocusLike | null | undefined): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.has((el.type || '').toLowerCase());
  return false;
}

/** A bare digit 1–9 with nothing focused that takes text. */
export function isPageShortcut(event: KeyLike, focused: FocusLike | null | undefined): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat || event.defaultPrevented) return false;
  if (!/^[1-9]$/.test(event.key)) return false;
  return !isTypingTarget(focused);
}

export function isPaletteShortcut(event: KeyLike): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k';
}

// ── Ranking ────────────────────────────────────────────────────────────

const GROUP_LIMIT = 6;
const TOTAL_LIMIT = 40;

/** Score one entry, or null when it does not match. */
export function scoreEntry(entry: PaletteEntry, query: string): number | null {
  const normalized = normalizeString(query);
  if (!normalized) return entry.suggested ? 100 + (entry.boost ?? 0) : null;
  if (entry.emptyOnly) return null;
  const terms = normalized.split(' ');
  const text = entry.searchText;
  const boost = entry.boost ?? 0;
  if (terms.every((term) => text.includes(term))) {
    const title = normalizeString(entry.title);
    let score = 1000 + boost;
    if (title === normalized) score += 600;
    else if (title.startsWith(normalized)) score += 400;
    else if (title.split(' ').some((word) => word.startsWith(terms[0]))) score += 250;
    else if (text.startsWith(terms[0])) score += 150;
    return score - Math.min(title.length, 80) * 0.5;
  }
  // Typo-tolerant fallback for longer queries: letters in order.
  if (normalized.length < 3) return null;
  const [matched, fuzzy] = fuzzyMatch(normalized.replace(/ /g, ''), text);
  return matched ? fuzzy + boost : null;
}

export interface RankedGroup {
  group: PaletteGroup;
  entries: PaletteEntry[];
}

/** Matching entries grouped in GROUP_ORDER, best first, capped per group and overall. */
export function rankEntries(entries: readonly PaletteEntry[], query: string): RankedGroup[] {
  const scored = new Map<PaletteGroup, Array<{ entry: PaletteEntry; score: number }>>();
  for (const entry of entries) {
    const score = scoreEntry(entry, query);
    if (score === null) continue;
    const list = scored.get(entry.group) ?? [];
    list.push({ entry, score });
    scored.set(entry.group, list);
  }
  const out: RankedGroup[] = [];
  let total = 0;
  for (const group of GROUP_ORDER) {
    const list = scored.get(group);
    if (!list?.length || total >= TOTAL_LIMIT) continue;
    // Actions, recent and pages keep their order when nothing is typed (the
    // digits follow the menu order).
    const sorted = !query.trim() && ORDERED_WHEN_EMPTY.has(group) ? list : [...list].sort((a, b) => b.score - a.score);
    const take = sorted.slice(0, Math.min(group === 'pages' && !query.trim() ? 9 : GROUP_LIMIT, TOTAL_LIMIT - total));
    total += take.length;
    out.push({ group, entries: take.map((item) => item.entry) });
  }
  return out;
}

// ── Sources → entries ──────────────────────────────────────────────────

/** FindSkema index items → people / holds / rooms / classes entries. */
export function findSkemaEntries(
  items: ReadonlyArray<readonly [string, string]>,
  scheduleUrl: (id: string, name: string) => string,
  starredIds: ReadonlySet<string> = new Set(),
): PaletteEntry[] {
  const out: PaletteEntry[] = [];
  for (const [name, id] of items) {
    const type = getFindSkemaTypeKeyFromId(id);
    const group: PaletteGroup | null = type === 'S' || type === 'T'
      ? 'people'
      : type === 'H' || type === 'G'
        ? 'holds'
        : type === 'L'
          ? 'rooms'
          : type === 'K'
            ? 'classes'
            : null;
    if (!group) continue;
    out.push(makeEntry({
      key: `fs:${id}`,
      group,
      title: name,
      href: scheduleUrl(id, name),
      boost: starredIds.has(id) ? 50 : 0,
      suggested: starredIds.has(id),
    }));
  }
  return out;
}

export interface ThreadSource {
  id: string;
  subject: string;
  sender?: string;
  pinned?: boolean;
  unread?: boolean;
}

/** Threads from several caches, de-duplicated by id (first non-empty subject wins). */
export function threadEntries(sources: readonly ThreadSource[], threadUrl: (id: string) => string, pinnedLabel: string): PaletteEntry[] {
  const byId = new Map<string, ThreadSource>();
  for (const source of sources) {
    if (!source.id) continue;
    const existing = byId.get(source.id);
    byId.set(source.id, {
      id: source.id,
      subject: existing?.subject || source.subject,
      sender: existing?.sender || source.sender,
      pinned: !!(existing?.pinned || source.pinned),
      unread: !!(existing?.unread || source.unread),
    });
  }
  return Array.from(byId.values())
    .filter((thread) => thread.subject)
    .map((thread) => makeEntry({
      key: `thread:${thread.id}`,
      group: 'threads',
      title: thread.subject,
      subtitle: [thread.pinned ? pinnedLabel : '', thread.sender].filter(Boolean).join(' · ') || undefined,
      href: threadUrl(thread.id),
      boost: (thread.pinned ? 40 : 0) + (thread.unread ? 10 : 0),
      suggested: thread.pinned,
    }));
}
