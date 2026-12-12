// Local copy of the last Lektier page the student opened, so the forside
// "I aften" card can list every homework item for the next school day even
// when Lectio's forside island only shows the next five. Written from data
// the Lektier page already parsed; never fetched.

import type { LektierEntry } from '@/components/LektierPage';
import { toLocalISODate } from '@/lib/local-date';

const STORAGE_PREFIX = 'bl-lektier-snapshot:';
/** Homework can change, so an old snapshot is ignored. */
export const LEKTIER_SNAPSHOT_TTL_MS = 36 * 60 * 60 * 1000;
const MAX_ENTRIES = 200;

export interface SnapshotHomework {
  entryId: string | null;
  /** Lesson start, ISO string. */
  date: string;
  dateText: string;
  activityUrl: string;
  hold: string;
  title: string | null;
  items: string[];
  note: string | null;
  teacherName: string;
  room: string;
}

interface StoredSnapshot {
  v: 1;
  savedAt: number;
  entries: SnapshotHomework[];
}

function storageKey(schoolId: string, studentId: string | null): string {
  return `${STORAGE_PREFIX}${schoolId}:${studentId || 'anon'}`;
}

export function saveLektierSnapshot(schoolId: string, studentId: string | null, entries: LektierEntry[]): void {
  try {
    const today = toLocalISODate(new Date());
    const upcoming: SnapshotHomework[] = entries
      .filter((entry) => toLocalISODate(entry.date) >= today)
      .slice(0, MAX_ENTRIES)
      .map((entry) => ({
        entryId: entry.entryId,
        date: entry.date.toISOString(),
        dateText: entry.dateText,
        activityUrl: entry.activityUrl,
        hold: entry.hold,
        title: entry.activityTitle,
        items: entry.homeworkItems.map((item) => item.text.trim()).filter(Boolean),
        note: entry.note,
        teacherName: entry.teacherName,
        room: entry.room,
      }));
    const snapshot: StoredSnapshot = { v: 1, savedAt: Date.now(), entries: upcoming };
    localStorage.setItem(storageKey(schoolId, studentId), JSON.stringify(snapshot));
  } catch {
    // Quota/privacy mode: the forside island alone still works.
  }
}

export function readLektierSnapshot(
  schoolId: string,
  studentId: string | null,
  now: number = Date.now(),
): SnapshotHomework[] {
  try {
    const raw = localStorage.getItem(storageKey(schoolId, studentId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredSnapshot;
    if (parsed?.v !== 1 || !Array.isArray(parsed.entries)) return [];
    if (now - parsed.savedAt > LEKTIER_SNAPSHOT_TTL_MS) return [];
    return parsed.entries.filter((entry) => entry && typeof entry.date === 'string' && !Number.isNaN(Date.parse(entry.date)));
  } catch {
    return [];
  }
}
