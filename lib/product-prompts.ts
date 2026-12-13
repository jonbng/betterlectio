/**
 * Coordination for BetterLectio's own local prompts (the "Hvad er nyt"
 * dialog and the store rating card) so they never stack with each other, the
 * server announcements (AnnouncementHost), the mobile-app invite, or the
 * first-run tour. Also the rating prompt's eligibility rules.
 *
 * Everything is local to this browser (lectio.dk localStorage). No Supabase,
 * no new permissions.
 */
import { toLocalISODate } from './local-date';

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const ACTIVE_DAYS_STORAGE_KEY = 'bl-active-days-v1';
export const RATING_STORAGE_KEY = 'bl-rating-prompt-v1';
export const PROMPT_DAY_STORAGE_KEY = 'bl-local-prompt-day-v1';

/** "About two weeks of active use". */
export const RATING_MIN_DAYS_SINCE_FIRST_USE = 14;
export const RATING_MIN_ACTIVE_DAYS = 8;
const MAX_TRACKED_DAYS = 60;

export interface ActivityRecord {
  /** First local day (yyyy-mm-dd) this browser was seen using BetterLectio. */
  firstDay: string;
  /** Distinct local days with use, sorted, newest kept. */
  days: string[];
}

export type RatingStatus = 'shown' | 'rated' | 'dismissed';

export interface RatingRecord {
  status: RatingStatus;
  at: string;
}

function readJson<T>(storage: KeyValueStorage | null, key: string): T | null {
  try {
    const raw = storage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(storage: KeyValueStorage | null, key: string, value: unknown): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked: prompts then simply stay quiet.
  }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function readActivity(storage: KeyValueStorage | null): ActivityRecord | null {
  const value = readJson<Partial<ActivityRecord>>(storage, ACTIVE_DAYS_STORAGE_KEY);
  if (!value || typeof value.firstDay !== 'string' || !DAY_RE.test(value.firstDay)) return null;
  const days = Array.isArray(value.days) ? value.days.filter((d): d is string => typeof d === 'string' && DAY_RE.test(d)) : [];
  return { firstDay: value.firstDay, days };
}

/** Record today as an active day; returns the updated record. */
export function recordActiveDay(storage: KeyValueStorage | null, now: Date = new Date()): ActivityRecord {
  const today = toLocalISODate(now);
  const previous = readActivity(storage);
  const days = new Set(previous?.days ?? []);
  days.add(today);
  const next: ActivityRecord = {
    firstDay: previous?.firstDay && previous.firstDay <= today ? previous.firstDay : today,
    days: Array.from(days).sort().slice(-MAX_TRACKED_DAYS),
  };
  if (!previous || previous.days.length !== next.days.length || previous.firstDay !== next.firstDay) {
    writeJson(storage, ACTIVE_DAYS_STORAGE_KEY, next);
  }
  return next;
}

function daysBetween(fromDay: string, to: Date): number {
  const [y, m, d] = fromDay.split('-').map(Number);
  const from = new Date(y, m - 1, d);
  const toMidnight = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((toMidnight.getTime() - from.getTime()) / 86_400_000);
}

export function readRating(storage: KeyValueStorage | null): RatingRecord | null {
  const value = readJson<Partial<RatingRecord>>(storage, RATING_STORAGE_KEY);
  if (!value || (value.status !== 'shown' && value.status !== 'rated' && value.status !== 'dismissed')) return null;
  return { status: value.status, at: typeof value.at === 'string' ? value.at : '' };
}

export function writeRating(storage: KeyValueStorage | null, status: RatingStatus, now: Date = new Date()): void {
  writeJson(storage, RATING_STORAGE_KEY, { status, at: now.toISOString() } satisfies RatingRecord);
}

/** Asked at most once, ever, and only after about two weeks of real use. */
export function isRatingEligible(activity: ActivityRecord | null, rating: RatingRecord | null, now: Date = new Date()): boolean {
  if (rating) return false;
  if (!activity) return false;
  if (daysBetween(activity.firstDay, now) < RATING_MIN_DAYS_SINCE_FIRST_USE) return false;
  return activity.days.length >= RATING_MIN_ACTIVE_DAYS;
}

// ── Store listing per install ───────────────────────────────────────────

export type StoreId = 'chrome' | 'edge' | 'firefox';

export interface StoreListing {
  store: StoreId;
  /** Store name shown in the prompt ("Chrome Web Store"). */
  name: string;
  url: string;
}

/** Published extension ids. A build installed from anywhere else (dev, Safari) gets no prompt. */
export const STORE_EXTENSION_IDS = {
  chrome: 'cbopfnaegoknpplkngoppmmomppimhkh',
  edge: 'kkchnogenoakbemocdflbkmbibhllggp',
  firefox: '{c3b94c3b-a7d2-4130-9adc-75cc174b0aaa}',
} as const;

const STORE_LISTINGS: Record<StoreId, StoreListing> = {
  chrome: {
    store: 'chrome',
    name: 'Chrome Web Store',
    url: `https://chromewebstore.google.com/detail/betterlectio/${STORE_EXTENSION_IDS.chrome}/reviews`,
  },
  edge: {
    store: 'edge',
    name: 'Microsoft Edge Add-ons',
    url: `https://microsoftedge.microsoft.com/addons/detail/better-lectio/${STORE_EXTENSION_IDS.edge}`,
  },
  firefox: {
    store: 'firefox',
    name: 'Firefox Add-ons',
    url: 'https://addons.mozilla.org/firefox/addon/betterlectio/reviews/',
  },
};

/**
 * The store this copy was installed from, decided by the extension id (the
 * same build can run in Edge from the Chrome Web Store, so the user agent is
 * not enough). Safari has no listing we can link to, and unpacked/dev builds
 * have random ids: both return null and the rating prompt never shows.
 */
export function getStoreListing(runtimeId: string | null | undefined): StoreListing | null {
  if (!runtimeId) return null;
  if (runtimeId === STORE_EXTENSION_IDS.chrome) return STORE_LISTINGS.chrome;
  if (runtimeId === STORE_EXTENSION_IDS.edge) return STORE_LISTINGS.edge;
  if (runtimeId === STORE_EXTENSION_IDS.firefox) return STORE_LISTINGS.firefox;
  return null;
}

// ── One local prompt per day ────────────────────────────────────────────

export function localPromptShownToday(storage: KeyValueStorage | null, now: Date = new Date()): boolean {
  try {
    return storage?.getItem(PROMPT_DAY_STORAGE_KEY) === toLocalISODate(now);
  } catch {
    return false;
  }
}

export function markLocalPromptShown(storage: KeyValueStorage | null, now: Date = new Date()): void {
  try {
    storage?.setItem(PROMPT_DAY_STORAGE_KEY, toLocalISODate(now));
  } catch {
    // ignore
  }
}

/** True when `timestamp` (ms) falls on the same local day as `now`. */
export function isSameLocalDay(timestamp: number | null | undefined, now: Date = new Date()): boolean {
  if (!timestamp || !Number.isFinite(timestamp)) return false;
  return toLocalISODate(new Date(timestamp)) === toLocalISODate(now);
}

// ── Live coordination with the announcement host (same page) ───────────

export const ANNOUNCEMENT_VISIBILITY_EVENT = 'betterlectio:announcement-visibility';
let announcementVisible = false;
let localPromptOnThisPage = false;

export function setAnnouncementVisible(visible: boolean): void {
  announcementVisible = visible;
  try {
    window.dispatchEvent(new CustomEvent(ANNOUNCEMENT_VISIBILITY_EVENT, { detail: { visible } }));
  } catch {
    // no window
  }
}

export function isAnnouncementVisible(): boolean {
  if (announcementVisible) return true;
  try {
    return !!document.getElementById('bl-announcement-title');
  } catch {
    return false;
  }
}

/** Set once a local prompt was shown on this page; announcements then wait for the next page. */
export function setLocalPromptShownOnThisPage(): void {
  localPromptOnThisPage = true;
}

export function wasLocalPromptShownOnThisPage(): boolean {
  return localPromptOnThisPage;
}
