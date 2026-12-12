/**
 * Pure merge rules for the Lektier "done" checkbox.
 *
 * A toggle can live in three places: the in-flight optimistic update
 * (`pending`), a locally persisted update whose Supabase sync failed
 * (`unsynced`), and the row Supabase returned (`remote`). The newest
 * `clientUpdatedAt` wins; a remote row only beats a local one when it is at
 * least as new. Before this, a failed sync dropped the optimistic state and
 * the checkbox jumped back to unchecked (feedback 701be01a).
 */

export interface HomeworkDoneStamp {
  isDone: boolean;
  clientUpdatedAt: string | null;
}

export function isSupersededByRemote(
  local: HomeworkDoneStamp | null | undefined,
  remote: HomeworkDoneStamp | null | undefined,
): boolean {
  if (!local) return true;
  if (!remote?.clientUpdatedAt) return false;
  if (!local.clientUpdatedAt) return true;
  return remote.clientUpdatedAt >= local.clientUpdatedAt;
}

export function resolveHomeworkDone(
  remote: HomeworkDoneStamp | null | undefined,
  ...locals: (HomeworkDoneStamp | null | undefined)[]
): boolean {
  let newestLocal: HomeworkDoneStamp | null = null;
  for (const local of locals) {
    if (!local || isSupersededByRemote(local, remote)) continue;
    if (
      !newestLocal ||
      (local.clientUpdatedAt ?? '') > (newestLocal.clientUpdatedAt ?? '')
    ) {
      newestLocal = local;
    }
  }
  if (newestLocal) return newestLocal.isDone;
  return remote?.isDone ?? false;
}

export type UnsyncedHomeworkMap = Record<string, { isDone: boolean; clientUpdatedAt: string }>;

export function parseUnsyncedHomework(raw: string | null): UnsyncedHomeworkMap {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: UnsyncedHomeworkMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const { isDone, clientUpdatedAt } = value as Record<string, unknown>;
      if (typeof isDone === 'boolean' && typeof clientUpdatedAt === 'string') {
        out[key] = { isDone, clientUpdatedAt };
      }
    }
    return out;
  } catch {
    return {};
  }
}
