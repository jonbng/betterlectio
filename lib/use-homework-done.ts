// Cross-device homework done-state (Supabase `student_homework`), shared by the
// Lektier page and the forside "I aften" card so a tick in one place shows up
// in the other and in the iOS/Android apps.
//
// Contract:
// - entries with a Lectio `absid` (entryId) sync through
//   `upsert_student_homework_status`; the rest fall back to a local set;
// - toggles are optimistic; a failed sync is kept per device (`-unsynced`) so
//   the checkbox never jumps back, merged with remote rows by newest
//   clientUpdatedAt (`lib/homework-done.ts`), retried once per visit and
//   dropped when another device writes a newer value (feedback 701be01a);
// - remote state fresh-loads on mount/foreground and polls every 60 s while
//   visible (no Realtime).

import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import type { Tables } from '@/database.types';
import { useQuery } from '@/lib/supabase/hooks';
import { upsertStudentHomeworkStatus } from '@/lib/supabase/resources';
import { installVisiblePoller } from '@/lib/visible-poller';
import { captureFeatureUsedOncePerSession, getDistinctId } from '@/lib/posthog';
import {
  isSupersededByRemote,
  parseUnsyncedHomework,
  resolveHomeworkDone,
  type UnsyncedHomeworkMap,
} from '@/lib/homework-done';
import { HOMEWORK_TOGGLED_EVENT } from '@/lib/onboarding-tour';

type HomeworkEntryRow = Tables<'homework_entries'>;
type StudentHomeworkRow = Tables<'student_homework'>;

/** Metadata the RPC needs to create the shared `homework_entries` row on first tick. */
export interface HomeworkRpcEntry {
  displayDate: string;
  hold: string;
  itemsJson: unknown[];
  lessonDate: string;
  note: string | null;
  room: string | null;
  teacher: string | null;
  title: string | null;
}

export interface HomeworkDoneItem {
  /** Local key: entryId when present, else a legacy fallback. */
  key: string;
  entryId: string | null;
  rpcEntry: () => HomeworkRpcEntry;
}

interface PendingHomeworkUpdate {
  clientUpdatedAt: string;
  isDone: boolean;
}

interface RemoteHomeworkStatus {
  clientUpdatedAt: string | null;
  isDone: boolean;
}

export function getLocalHomeworkDoneKey(schoolId: string | null, studentId: string | null): string {
  return `il-lektier-done-${schoolId || '0'}-${studentId || 'anon'}`;
}

function loadLocalDoneSet(storageKey: string): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return new Set();
    return new Set(JSON.parse(raw));
  } catch {
    return new Set();
  }
}

function saveLocalDoneSet(storageKey: string, done: Set<string>): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify([...done]));
  } catch {
    // Quota/privacy mode: the in-memory state still reflects the tick.
  }
}

function loadUnsynced(storageKey: string): UnsyncedHomeworkMap {
  try {
    return parseUnsyncedHomework(localStorage.getItem(`${storageKey}-unsynced`));
  } catch {
    return {};
  }
}

function saveUnsynced(storageKey: string, map: UnsyncedHomeworkMap): void {
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(`${storageKey}-unsynced`);
    else localStorage.setItem(`${storageKey}-unsynced`, JSON.stringify(map));
  } catch {
    // Storage full or blocked: in-memory state still applies.
  }
}

export function useSyncedHomeworkDone(
  items: HomeworkDoneItem[],
  schoolId: string | null,
  studentId: string | null,
  featureName = 'homework_toggle',
): { doneKeys: Set<string>; toggle: (item: HomeworkDoneItem) => void } {
  const storageKey = getLocalHomeworkDoneKey(schoolId, studentId);
  const entryIds = useMemo(
    () => Array.from(new Set(items.map((item) => item.entryId).filter((id): id is string => !!id))),
    [items],
  );

  const [localDoneSet, setLocalDoneSet] = useState<Set<string>>(() => loadLocalDoneSet(storageKey));
  const [pendingSync, setPendingSync] = useState<Record<string, PendingHomeworkUpdate>>({});
  const [unsynced, setUnsynced] = useState<UnsyncedHomeworkMap>(() => loadUnsynced(storageKey));

  const updateUnsynced = useCallback((fn: (prev: UnsyncedHomeworkMap) => UnsyncedHomeworkMap) => {
    setUnsynced((prev) => {
      const next = fn(prev);
      if (next !== prev) saveUnsynced(storageKey, next);
      return next;
    });
  }, [storageKey]);

  const { data: homeworkRows } = useQuery<HomeworkEntryRow[]>({
    schoolId: schoolId ?? '0',
    table: 'homework_entries',
    filters: [
      { column: 'school_id', op: 'eq', value: Number(schoolId) },
      { column: 'entry_id', op: 'in', value: entryIds },
    ],
    enabled: Boolean(schoolId && entryIds.length > 0),
  });

  const { data: studentHomeworkRows, refetch: refetchStudentHomework } = useQuery<StudentHomeworkRow[]>({
    schoolId: schoolId ?? '0',
    table: 'student_homework',
    filters: [{ column: 'student_id', op: 'eq', value: studentId }],
    enabled: Boolean(schoolId && studentId),
    skipInitialFetch: true,
    refetchOnCacheChange: false,
  });

  useEffect(() => {
    if (!schoolId || !studentId) return;
    return installVisiblePoller(() => refetchStudentHomework({ bypassCache: true }));
  }, [schoolId, studentId, refetchStudentHomework]);

  const remoteStatusByEntryId = useMemo(() => {
    if (!homeworkRows || !studentHomeworkRows) return null;
    const entryIdByHomeworkId = new Map(homeworkRows.map((row) => [row.id, row.entry_id]));
    const next = new Map<string, RemoteHomeworkStatus>();
    for (const row of studentHomeworkRows) {
      const entryId = entryIdByHomeworkId.get(row.homework_id);
      if (!entryId) continue;
      next.set(entryId, { clientUpdatedAt: row.client_updated_at, isDone: row.is_done });
    }
    return next;
  }, [homeworkRows, studentHomeworkRows]);

  useEffect(() => {
    if (!remoteStatusByEntryId || Object.keys(pendingSync).length === 0) return;
    setPendingSync((current) => {
      let changed = false;
      const next = { ...current };
      for (const [entryId, pending] of Object.entries(current)) {
        const remote = remoteStatusByEntryId.get(entryId);
        if (!remote?.clientUpdatedAt) continue;
        if (remote.clientUpdatedAt < pending.clientUpdatedAt) continue;
        delete next[entryId];
        changed = true;
      }
      return changed ? next : current;
    });
  }, [pendingSync, remoteStatusByEntryId]);

  useEffect(() => {
    if (!remoteStatusByEntryId || Object.keys(unsynced).length === 0) return;
    updateUnsynced((current) => {
      let changed = false;
      const next = { ...current };
      for (const [entryId, local] of Object.entries(current)) {
        if (isSupersededByRemote(local, remoteStatusByEntryId.get(entryId))) {
          delete next[entryId];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [remoteStatusByEntryId, unsynced, updateUnsynced]);

  const doneKeys = useMemo(() => {
    const next = new Set<string>();
    for (const item of items) {
      const key = item.key;
      if (!item.entryId) {
        if (localDoneSet.has(key)) next.add(key);
        continue;
      }
      const remote = remoteStatusByEntryId?.get(item.entryId) ?? null;
      if (resolveHomeworkDone(remote, pendingSync[key], unsynced[key])) next.add(key);
    }
    return next;
  }, [items, localDoneSet, pendingSync, remoteStatusByEntryId, unsynced]);

  const syncItem = useCallback((item: HomeworkDoneItem, isDone: boolean, clientUpdatedAt: string) => {
    if (!schoolId || !studentId || !item.entryId) return;
    const key = item.key;

    const dropPending = () => setPendingSync((prev) => {
      const pending = prev[key];
      if (!pending || pending.clientUpdatedAt !== clientUpdatedAt) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

    void upsertStudentHomeworkStatus(
      schoolId,
      studentId,
      item.entryId,
      isDone,
      'extension',
      clientUpdatedAt,
      item.rpcEntry(),
    ).then(() => {
      updateUnsynced((prev) => {
        const local = prev[key];
        if (!local || local.clientUpdatedAt > clientUpdatedAt) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }).catch((error: unknown) => {
      console.warn('[BetterLectio] Failed to sync lektier completion; keeping it on this device:', error);
      // Keep the user's choice instead of reverting the checkbox (feedback 701be01a).
      updateUnsynced((prev) => {
        const local = prev[key];
        if (local && local.clientUpdatedAt > clientUpdatedAt) return prev;
        return { ...prev, [key]: { isDone, clientUpdatedAt } };
      });
      dropPending();
    });
  }, [schoolId, studentId, updateUnsynced]);

  // Retry toggles that could not be synced earlier, once per mount and only
  // for items on screen (the RPC needs the entry payload).
  const [retriedUnsynced, setRetriedUnsynced] = useState(false);
  useEffect(() => {
    if (retriedUnsynced || !schoolId || !studentId || !remoteStatusByEntryId) return;
    setRetriedUnsynced(true);
    for (const item of items) {
      if (!item.entryId) continue;
      const local = unsynced[item.key];
      if (local) syncItem(item, local.isDone, local.clientUpdatedAt);
    }
  }, [items, remoteStatusByEntryId, retriedUnsynced, schoolId, studentId, syncItem, unsynced]);

  const toggle = useCallback((item: HomeworkDoneItem) => {
    const key = item.key;
    const nextIsDone = !doneKeys.has(key);

    // The first-run tour waits for this ("Kryds en lektie af").
    try {
      window.dispatchEvent(new CustomEvent(HOMEWORK_TOGGLED_EVENT, { detail: { isDone: nextIsDone } }));
    } catch {
      // non-critical
    }

    if (studentId) {
      captureFeatureUsedOncePerSession(featureName, getDistinctId(studentId), {
        school_id: schoolId,
        has_entry_id: Boolean(item.entryId),
        is_done: nextIsDone,
      });
    }

    if (!schoolId || !studentId || !item.entryId) {
      setLocalDoneSet((prev) => {
        const next = new Set(prev);
        if (nextIsDone) next.add(key);
        else next.delete(key);
        saveLocalDoneSet(storageKey, next);
        return next;
      });
      return;
    }

    const clientUpdatedAt = new Date().toISOString();
    setPendingSync((prev) => ({ ...prev, [key]: { clientUpdatedAt, isDone: nextIsDone } }));
    syncItem(item, nextIsDone, clientUpdatedAt);
  }, [doneKeys, schoolId, studentId, storageKey, featureName, syncItem]);

  return { doneKeys, toggle };
}
