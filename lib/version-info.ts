/**
 * Install/update bookkeeping for this browser (localStorage on lectio.dk).
 * Read by Settings → Om and by the "Hvad er nyt" dialog, which needs the
 * version the student had before this update (`previousVersion`).
 */

export const VERSION_STORAGE_KEY = 'betterlectio_version_info';

export interface VersionInfo {
  version: string;
  firstInstalledAt: string;
  lastUpdatedAt: string;
  /** The version stored before the most recent update; absent on a fresh install. */
  previousVersion?: string;
}

type VersionStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): VersionStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Peek at the stored record without updating it. */
export function readVersionInfo(storage: VersionStorage | null = defaultStorage()): VersionInfo | null {
  try {
    const raw = storage?.getItem(VERSION_STORAGE_KEY);
    if (!raw) return null;
    const info = JSON.parse(raw) as Partial<VersionInfo> & { installedAt?: string };
    if (!info || typeof info !== 'object' || typeof info.version !== 'string') return null;
    const firstInstalledAt = info.firstInstalledAt || info.installedAt || new Date().toISOString();
    return {
      version: info.version,
      firstInstalledAt,
      lastUpdatedAt: info.lastUpdatedAt || firstInstalledAt,
      ...(typeof info.previousVersion === 'string' ? { previousVersion: info.previousVersion } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Return the record for `currentVersion`, writing it when the version changed
 * (or on first run). Safe to call from several places on the same page load:
 * once written for this version it is returned unchanged, `previousVersion`
 * included.
 */
export function syncVersionInfo(
  currentVersion: string,
  storage: VersionStorage | null = defaultStorage(),
  now: Date = new Date(),
): VersionInfo {
  const stored = readVersionInfo(storage);
  if (stored && stored.version === currentVersion) return stored;

  const nowIso = now.toISOString();
  const next: VersionInfo = stored
    ? { version: currentVersion, firstInstalledAt: stored.firstInstalledAt, lastUpdatedAt: nowIso, previousVersion: stored.version }
    : { version: currentVersion, firstInstalledAt: nowIso, lastUpdatedAt: nowIso };
  try {
    storage?.setItem(VERSION_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: still return the in-memory record.
  }
  return next;
}
