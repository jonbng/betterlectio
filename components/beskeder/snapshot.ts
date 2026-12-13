import type { BeskedFolder, BeskedThread } from '@/lib/beskeder-parser';
import {
  loadListSnapshot,
  markSnapshotThreadRead,
  saveListSnapshot,
  snapshotKey,
  type ListSnapshot,
} from '@/lib/beskeder-chat';
import { getCachedProfile, getLoggedInUserId } from '@/lib/profile-cache';

function currentKey(schoolId: string): string {
  const studentId = getLoggedInUserId() || getCachedProfile()?.studentId || null;
  return snapshotKey(schoolId, studentId);
}

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Remember the list this tab last showed, for the thread and compose pages. */
export function rememberThreadList(
  schoolId: string,
  data: { threads: BeskedThread[]; folders: BeskedFolder[]; currentFolderName: string },
): void {
  const store = session();
  if (!store) return;
  saveListSnapshot(store, currentKey(schoolId), data);
}

/** The remembered list, with `openedThreadId` marked read (opening it did that in Lectio). */
export function recallThreadList(schoolId: string, openedThreadId?: string | null): ListSnapshot | null {
  const store = session();
  if (!store) return null;
  const key = currentKey(schoolId);
  const snapshot = loadListSnapshot(store, key);
  if (!snapshot || !openedThreadId) return snapshot;
  const next = markSnapshotThreadRead(snapshot, openedThreadId);
  if (next !== snapshot) saveListSnapshot(store, key, next, snapshot.savedAt);
  return next;
}
