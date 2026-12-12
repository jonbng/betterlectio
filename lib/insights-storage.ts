// Tiny, failure-tolerant localStorage JSON helpers for the grade/absence
// insights (what-if grades, thresholds). Local only — never synced.

export function readLocalJSON<T = unknown>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function writeLocalJSON(key: string, value: unknown): void {
  try {
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota / private mode: insights still work for this page view.
  }
}

/** Scope a key to school + student so shared computers don't mix people up. */
export function scopedKey(prefix: string, schoolId: string, studentId: string | null | undefined): string {
  return `${prefix}:${schoolId || 'unknown'}:${studentId || 'me'}`;
}
