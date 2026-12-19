/**
 * "Hvad er nyt" decision logic: which changelog entries (lib/changelog.ts) to
 * show once after an update. Pure functions plus tiny storage helpers so the
 * once-per-version rules are unit-testable (lib/whats-new.test.ts).
 */
import { CHANGELOG, type ChangelogEntry } from './changelog';

export const WHATS_NEW_STORAGE_KEY = 'bl-whats-new-v1';
export const MAX_WHATS_NEW_ENTRIES = 5;
/** Settings → Generelt → "Hvad er nyt" opens the dialog on demand (ProductPromptsHost listens). */
export const OPEN_WHATS_NEW_EVENT = 'betterlectio:open-whats-new';

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** `"0.0.50"` → `[0, 0, 50]`; anything that is not dotted digits → null. */
export function parseVersion(version: string | null | undefined): number[] | null {
  if (typeof version !== 'string') return null;
  const trimmed = version.trim();
  if (!/^\d+(\.\d+)*$/.test(trimmed)) return null;
  return trimmed.split('.').map((part) => Number(part));
}

/** Numeric dotted-version compare (`0.0.9` < `0.0.10`). Unparseable sorts first. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  const length = Math.max(pa.length, pb.length);
  for (let i = 0; i < length; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export interface WhatsNewInput {
  currentVersion: string;
  /** Version whose notes this browser already saw (or skipped as a fresh install). */
  lastSeenVersion: string | null;
  /** Version stored before the latest update (lib/version-info.ts), if known. */
  previousVersion: string | null;
  /** True when this browser used BetterLectio before (e.g. finished onboarding). */
  existingUser: boolean;
  entries?: ChangelogEntry[];
  max?: number;
}

/**
 * Entries to show now, newest first. Empty means "show nothing"; the caller
 * then simply records `currentVersion` as seen.
 *
 * - Known last-seen version: every entry newer than it, up to the current one.
 * - No record yet but we know the previous version: same, from that version.
 * - No record and no previous version: an existing user (onboarding done
 *   before this feature shipped) sees the current version's notes only; a
 *   fresh install sees nothing (onboarding covers it).
 */
export function selectWhatsNew({
  currentVersion,
  lastSeenVersion,
  previousVersion,
  existingUser,
  entries = CHANGELOG,
  max = MAX_WHATS_NEW_ENTRIES,
}: WhatsNewInput): ChangelogEntry[] {
  if (!parseVersion(currentVersion)) return [];
  const notAfterCurrent = entries
    .filter((entry) => parseVersion(entry.version) && compareVersions(entry.version, currentVersion) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version));

  const since = parseVersion(lastSeenVersion) ? lastSeenVersion : parseVersion(previousVersion) ? previousVersion : null;
  if (since) {
    return notAfterCurrent.filter((entry) => compareVersions(entry.version, since) > 0).slice(0, Math.max(0, max));
  }
  if (!existingUser) return [];
  return notAfterCurrent.filter((entry) => compareVersions(entry.version, currentVersion) === 0).slice(0, 1);
}

export function readLastSeenVersion(storage: KeyValueStorage | null): string | null {
  try {
    const raw = storage?.getItem(WHATS_NEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { lastSeenVersion?: unknown };
    return typeof parsed?.lastSeenVersion === 'string' ? parsed.lastSeenVersion : null;
  } catch {
    return null;
  }
}

export function writeLastSeenVersion(storage: KeyValueStorage | null, version: string, now: Date = new Date()): void {
  try {
    storage?.setItem(WHATS_NEW_STORAGE_KEY, JSON.stringify({ lastSeenVersion: version, at: now.toISOString() }));
  } catch {
    // Storage blocked: the dialog may show again, which is harmless.
  }
}

/** The changelog entry for one version (used by Settings → "Se hvad der er nyt"). */
export function latestEntries(currentVersion: string, count = 1, entries = CHANGELOG): ChangelogEntry[] {
  const sorted = [...entries].sort((a, b) => compareVersions(b.version, a.version));
  const released = sorted.filter((entry) => !parseVersion(currentVersion) || compareVersions(entry.version, currentVersion) <= 0);
  // A dev build older than the newest entry still gets something to show.
  return (released.length > 0 ? released : sorted).slice(0, count);
}

/**
 * The first-run welcome wizard just finished. On a fresh install the current
 * version's notes are old news (the wizard just showed the student around),
 * so record them as seen; otherwise "Hvad er nyt" would open right after
 * setup, because finishing the wizard turns the student into an existing user.
 *
 * After an update (`previousVersion` older than the current one) the notes
 * are still news and stay unseen, and an already recorded newer-or-equal
 * version is never overwritten. Returns whether it wrote.
 */
export function markSeenAfterOnboarding(
  storage: KeyValueStorage | null,
  currentVersion: string,
  previousVersion: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!parseVersion(currentVersion)) return false;
  if (parseVersion(previousVersion) && compareVersions(previousVersion as string, currentVersion) < 0) return false;
  const lastSeen = readLastSeenVersion(storage);
  if (lastSeen && parseVersion(lastSeen) && compareVersions(lastSeen, currentVersion) >= 0) return false;
  writeLastSeenVersion(storage, currentVersion, now);
  return readLastSeenVersion(storage) === currentVersion;
}
