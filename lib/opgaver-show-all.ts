/**
 * The Opgaver page's "Vis alle opgaver" preference, per school.
 *
 * ON by default: the Opgaver page posts back to untick Lectio's
 * "Vis kun aktuelle" / "indeværende skoleår" filters so the student sees the
 * full list, like BetterLectio always did. A student who switches it off keeps
 * that choice ("0"). Only the Opgaver page itself, while the student is on
 * it, may act on this; background features never post back.
 */

type PrefStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function opgaverShowAllKey(schoolId: string): string {
  return `bl-opgaver-show-all:${schoolId}`;
}

/** Absent (never chosen) or "1" = on; only an explicit "0" turns it off. */
export function parseOpgaverShowAll(raw: string | null): boolean {
  return raw !== '0';
}

export function readOpgaverShowAll(schoolId: string, storage: PrefStorage | null = safeLocalStorage()): boolean {
  try {
    return parseOpgaverShowAll(storage ? storage.getItem(opgaverShowAllKey(schoolId)) : null);
  } catch {
    return true;
  }
}

export function writeOpgaverShowAll(schoolId: string, on: boolean, storage: PrefStorage | null = safeLocalStorage()): void {
  try {
    storage?.setItem(opgaverShowAllKey(schoolId), on ? '1' : '0');
  } catch {
    /* private mode / blocked storage: the default (on) applies next time */
  }
}

function safeLocalStorage(): PrefStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
