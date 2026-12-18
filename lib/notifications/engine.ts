// Environment-agnostic poll cycle. Triggers:
//   * tab driver (the only one today; zero manifest changes): runs inside the Lectio
//     content script while a Lectio tab is open; same-origin fetches and Web
//     Notifications on lectio.dk.
//   * (future) a background trigger, e.g. chrome.alarms behind a flag. It is
//     deliberately NOT implemented: it would need new manifest permissions,
//     and any required-permission change disables the extension for existing
//     users until they re-approve. Such a trigger only has to supply an
//     EngineDeps (storage, fetch, clock) and call runCycle().
//
// Safety rules enforced here, for every trigger:
//   * GET only, a small fixed page set, strictly one request at a time.
//   * Never follow redirects (`redirect: 'manual'`): a redirect or login page
//     means "session not usable" → pause until the user visits Lectio again.
//     We never submit credentials, never mint QR codes, never POST.
//   * Session freshness gate: only poll if Lectio answered with an
//     authenticated page within FRESHNESS_MS. Requests replaying an old
//     autologinkeyV2 against an expired session (possibly racing a tab that
//     is doing the same) can make Lectio log the user out everywhere, so a
//     stale session is never touched in the background — the user's next
//     Lectio page load re-arms polling.
//   * A storage lease makes concurrent cycles (two tabs, tab + background)
//     run one at a time.
//   * School-year guard: Lectio keeps the selected school year in the server
//     session. If any fetched page shows a non-current year, the whole cycle
//     is discarded (no diff, no snapshot/feed/dedupe writes) and the state
//     becomes `paused-school-year`; the next cycle that sees the current year
//     resumes normally. A SkemaNy page for a different week than requested
//     (what Lectio answers for weeks outside the selected year) is rejected.

import { formatLectioWeekParam } from '@/lib/iso-week';
import { isLectioBackgroundPaused, lectioFetch } from '@/lib/lectio-fetch';
import { readSchoolYear, schoolYearStatus } from '@/lib/school-year';
import {
  addDaysISO,
  changeCategory,
  changeSignature,
  deadlineReminders,
  diffAbsence,
  diffAssignments,
  diffGrades,
  diffMessages,
  diffSchedule,
  homeworkForTomorrow,
  isoWeekKeyOf,
  localISODate,
  type Change,
} from './diff';
import { buildNotifications, lectioUrls, type NotificationSpec } from './format';
import { loadState, type KeyValueStore } from './state';
import {
  extractAbsence,
  extractAssignments,
  extractGrades,
  extractMessages,
  extractScheduleWeek,
  isLoginHtml,
  pageElevId,
  parseHtml,
  type ExtractResult,
} from './parse';
import {
  sourceEnabled,
  FEED_LIMIT,
  type FeedEntry,
  type PollDriver,
  STORAGE_KEYS,
  type AbsenceItem,
  type LectioContext,
  type LessonItem,
  type NotifySettings,
  type NotifyType,
  type PollState,
  type Snapshot,
} from './types';

const MINUTE = 60_000;

export const TIMING = {
  /** Base time between cycles; each cycle adds ±jitter. */
  intervalMs: 12 * MINUTE,
  jitterMs: 2 * MINUTE,
  /** Must stay below Lectio's idle session timeout (see report: unverified). */
  freshnessMs: 18 * MINUTE,
  /** Retry delay after a transient (5xx/network) failure, while still fresh. */
  retryMs: 3 * MINUTE,
  /** Minimum age before a source is refetched. */
  sourceIntervalMs: {
    schedule: 0,
    messages: 0,
    assignments: 55 * MINUTE,
    grades: 175 * MINUTE,
    // Same cadence as the schedule absence chips (lib/schedule-absence.ts),
    // which share their cache with us: usually no extra request at all.
    absence: 4 * 60 * MINUTE,
  } satisfies Record<NotifyType, number>,
  /** Pause between consecutive requests in one cycle. */
  requestGapMs: [700, 1800] as const,
  /** Retry delay for a source whose page stopped parsing. */
  brokenSourceRetryMs: 60 * MINUTE,
  leaseMs: 2 * MINUTE,
  recentTtlMs: 3 * 24 * 60 * MINUTE,
  fetchTimeoutMs: 20_000,
  /** Reminders are only computed from an assignment list at most this old. */
  reminderMaxListAgeMs: 70 * MINUTE,
  /** Back-off when Fraværsårsager has no registrations table (no fravær module). */
  absenceUnsupportedRetryMs: 3 * 24 * 60 * MINUTE,
};

// ── Storage + fetch abstractions ───────────────────────────────────────

// KeyValueStore and loadState live in ./state so the toolbar popup and the
// background badge can read notification state without bundling the engine.
export type { KeyValueStore, StoredState } from './state';
export { loadState } from './state';

export type FetchOutcome =
  | { kind: 'ok'; html: string }
  | { kind: 'logged-out' }
  | { kind: 'error'; reason: string; transient: boolean };

export type FetchPage = (url: string) => Promise<FetchOutcome>;

/** GET a Lectio page with the browser's cookies, never following redirects. */
export async function fetchLectioPage(url: string, timeoutMs = TIMING.fetchTimeoutMs): Promise<FetchOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Serialized background lane: shares SkemaNy week fetches with the
    // calendar sync through the queue's short-TTL cache.
    const response = await lectioFetch(url, {
      method: 'GET',
      credentials: 'include',
      redirect: 'manual',
      cache: 'no-store',
      signal: controller.signal,
      lane: 'background',
    });
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      return { kind: 'logged-out' };
    }
    if (response.status === 429 || response.status >= 500) {
      return { kind: 'error', reason: `http_${response.status}`, transient: true };
    }
    if (!response.ok) return { kind: 'error', reason: `http_${response.status}`, transient: false };
    const html = await response.text();
    if (isLoginHtml(html)) return { kind: 'logged-out' };
    return { kind: 'ok', html };
  } catch (error) {
    if (isLectioBackgroundPaused(error)) {
      return error.reason === 'stale-session'
        ? { kind: 'error', reason: 'stale_session', transient: true }
        : { kind: 'logged-out' };
    }
    const aborted = error instanceof Error && error.name === 'AbortError';
    return { kind: 'error', reason: aborted ? 'timeout' : 'network', transient: true };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The Fraværsårsager cache kept by the schedule absence chips. Reading it
 * costs nothing; a cycle only fetches the page when the cache is older than
 * the absence interval, and then writes the result back for the chips.
 */
export interface AbsenceCache {
  read(schoolId: string, elevId: string): { fetchedAt: number; items: AbsenceItem[] } | null;
  write(schoolId: string, elevId: string, doc: Document, now: number): void;
}

export interface EngineDeps {
  kv: KeyValueStore;
  absenceCache?: AbsenceCache;
  /** Threads the student muted in Beskeder: never notified [4d0a7c4c]. */
  mutedThreads?: (schoolId: string, elevId: string) => ReadonlySet<string>;
  fetchPage: FetchPage;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  driver: PollDriver;
}

export function defaultEngineDeps(kv: KeyValueStore, driver: EngineDeps['driver']): EngineDeps {
  return {
    kv,
    fetchPage: (url) => fetchLectioPage(url),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    driver,
  };
}

// ── State helpers ──────────────────────────────────────────────────────

export function isSessionFresh(context: LectioContext | null, now: number): boolean {
  return !!context && context.lastAuthAt > 0 && now - context.lastAuthAt <= TIMING.freshnessMs;
}

/**
 * Called by the content script on every authenticated Lectio page load. This
 * is the only thing that re-arms polling after a pause, and an owner change
 * (other student / school) makes the next cycle a silent baseline.
 */
export async function recordLectioPage(
  kv: KeyValueStore,
  page: Omit<LectioContext, 'lastAuthAt'>,
  now: number,
  random: () => number = Math.random,
): Promise<void> {
  const { state } = await loadState(kv);
  const context: LectioContext = { ...page, lastAuthAt: now };
  const updates: Record<string, unknown> = { [STORAGE_KEYS.context]: context };
  if (state.status === 'waiting-for-lectio' || state.nextRunAt === undefined) {
    // Give the page's own bootstrap requests a head start before we poll.
    updates[STORAGE_KEYS.state] = {
      ...state,
      status: 'idle',
      nextRunAt: now + MINUTE + Math.round(random() * MINUTE),
    } satisfies PollState;
  }
  await kv.set(updates);
}

async function acquireLease(deps: EngineDeps, owner: string): Promise<boolean> {
  const now = deps.now();
  const raw = await deps.kv.get([STORAGE_KEYS.lock]);
  const lease = raw[STORAGE_KEYS.lock] as { owner: string; until: number } | undefined;
  if (lease && lease.until > now && lease.owner !== owner) return false;
  await deps.kv.set({ [STORAGE_KEYS.lock]: { owner, until: now + TIMING.leaseMs } });
  // Read back after a beat: if another context wrote in between, it wins.
  await deps.sleep(60);
  const check = (await deps.kv.get([STORAGE_KEYS.lock]))[STORAGE_KEYS.lock] as { owner: string } | undefined;
  return check?.owner === owner;
}

async function releaseLease(deps: EngineDeps, owner: string): Promise<void> {
  const raw = await deps.kv.get([STORAGE_KEYS.lock]);
  const lease = raw[STORAGE_KEYS.lock] as { owner: string } | undefined;
  if (lease?.owner === owner) await deps.kv.set({ [STORAGE_KEYS.lock]: { owner: '', until: 0 } });
}

// ── The cycle ──────────────────────────────────────────────────────────

export type CycleSkip = 'disabled' | 'no-context' | 'stale-session' | 'not-due' | 'locked';

export interface CycleResult {
  ran: boolean;
  skipped?: CycleSkip;
  notifications: NotificationSpec[];
  changes: Change[];
  /** Set when the cycle stopped because Lectio wanted a login. */
  loggedOut?: boolean;
  /** Set when the cycle was discarded because another school year is selected. */
  schoolYearPaused?: boolean;
}

export function scheduleUrl(context: LectioContext, isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const week = formatLectioWeekParam(new Date(y, m - 1, d));
  return `${context.origin}/lectio/${context.schoolId}/SkemaNy.aspx?type=elev&elevid=${encodeURIComponent(context.elevId)}&week=${week}`;
}

function weekParamFor(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return formatLectioWeekParam(new Date(y, m - 1, d));
}

export async function runCycle(deps: EngineDeps, opts: { force?: boolean } = {}): Promise<CycleResult> {
  const skipped = (reason: CycleSkip): CycleResult => ({ ran: false, skipped: reason, notifications: [], changes: [] });
  const startedAt = deps.now();
  const initial = await loadState(deps.kv);
  if (!initial.settings.enabled) return skipped('disabled');
  if (!initial.context) return skipped('no-context');
  if (!isSessionFresh(initial.context, startedAt)) {
    if (initial.state.status !== 'waiting-for-lectio') {
      await deps.kv.set({ [STORAGE_KEYS.state]: { ...initial.state, status: 'waiting-for-lectio' } satisfies PollState });
    }
    return skipped('stale-session');
  }
  if (!opts.force && initial.state.nextRunAt !== undefined && initial.state.nextRunAt > startedAt) return skipped('not-due');

  const leaseOwner = `${deps.driver}:${Math.round(deps.random() * 1e9)}`;
  if (!(await acquireLease(deps, leaseOwner))) return skipped('locked');

  try {
    // Re-read under the lease: another context may have just finished a cycle.
    const current = await loadState(deps.kv);
    const { settings, state, snapshot: storedSnapshot } = current;
    if (!current.context || !isSessionFresh(current.context, deps.now())) return skipped('stale-session');
    let context: LectioContext = current.context;
    if (!opts.force && state.nextRunAt !== undefined && state.nextRunAt > deps.now()) return skipped('not-due');

    const now = deps.now();
    const nowDate = new Date(now);
    const owner = `${context.schoolId}:${context.elevId}`;
    const previous: Snapshot = storedSnapshot?.owner === owner ? storedSnapshot : { version: 1, owner };
    const next: Snapshot = { ...previous };
    const changes: Change[] = [];
    const lastFetched = { ...state.lastFetched };
    let loggedOut = false;
    let otherYear: { selected: number; current: number } | undefined;
    let transientError: string | undefined;
    let permanentError: string | undefined;
    let requests = 0;

    // Recently announced change signatures (de-duplication across polls).
    const recentRaw = (await deps.kv.get([STORAGE_KEYS.recent]))[STORAGE_KEYS.recent] as Record<string, number> | undefined;
    const recent: Record<string, number> = {};
    for (const [sig, at] of Object.entries(recentRaw ?? {})) if (now - at < TIMING.recentTtlMs) recent[sig] = at;

    const sourceBackoff = { ...state.sourceBackoffUntil };
    const due = (type: NotifyType) =>
      sourceEnabled(settings, type)
      && now >= (sourceBackoff[type] ?? 0)
      && now - (lastFetched[type] ?? 0) >= TIMING.sourceIntervalMs[type] - MINUTE;
    /**
     * A page that loads but no longer parses (Lectio markup change) is retried
     * hourly instead of every cycle; other sources keep polling normally so
     * the session stays fresh. Its old baseline is kept untouched.
     */
    const failSource = (type: NotifyType) => {
      if (permanentError && !loggedOut && !transientError) sourceBackoff[type] = now + TIMING.brokenSourceRetryMs;
    };
    const succeedSource = (type: NotifyType) => {
      lastFetched[type] = now;
      delete sourceBackoff[type];
    };

    /** Fetch + identity check. Returns a Document, or null after recording why. */
    const getDoc = async (url: string): Promise<Document | null> => {
      if (loggedOut || transientError || otherYear) return null;
      if (requests > 0) {
        const [min, max] = TIMING.requestGapMs;
        await deps.sleep(min + Math.round(deps.random() * (max - min)));
      }
      requests++;
      const outcome = await deps.fetchPage(url);
      if (outcome.kind === 'logged-out') {
        loggedOut = true;
        return null;
      }
      if (outcome.kind === 'error') {
        if (outcome.transient) transientError = outcome.reason;
        else permanentError = outcome.reason;
        return null;
      }
      const doc = parseHtml(outcome.html);
      const elevId = pageElevId(doc);
      if (elevId && elevId !== context.elevId) {
        // Someone else is logged in to Lectio in this browser now. Treat like a
        // logout: stop, and let the next page load set the new owner.
        loggedOut = true;
        return null;
      }
      if (!elevId) {
        permanentError = 'identity_missing';
        return null;
      }
      context = { ...context, lastAuthAt: deps.now() };
      const year = schoolYearStatus(readSchoolYear(doc), nowDate);
      if (year.kind === 'other') {
        otherYear = { selected: year.selected, current: year.current };
        return null;
      }
      return doc;
    };

    const record = <T,>(result: ExtractResult<T>): T | null => {
      if (result.ok) return result.items;
      permanentError = result.reason;
      return null;
    };

    // Schedule: current + next ISO week, both required for a valid section.
    if (due('schedule')) {
      const today = localISODate(nowDate);
      const dates = [today, addDaysISO(today, 7)];
      const lessons: LessonItem[] = [];
      let complete = true;
      for (const date of dates) {
        const doc = await getDoc(scheduleUrl(context, date));
        let week = doc ? record(extractScheduleWeek(doc, context.origin)) : null;
        // Lectio answers a week outside the selected school year with some
        // other (empty) week: never let that stand in for the requested one.
        if (week && !week.days.some((day) => isoWeekKeyOf(day) === isoWeekKeyOf(date))) {
          permanentError = 'schedule_week_mismatch';
          week = null;
        }
        if (!week) {
          complete = false;
          break;
        }
        lessons.push(...week.lessons);
      }
      if (complete) {
        const section = { takenAt: now, weeks: dates.map(isoWeekKeyOf), lessons };
        changes.push(...diffSchedule(previous.schedule, section, nowDate));
        next.schedule = section;
        succeedSource('schedule');
      } else {
        failSource('schedule');
      }
    }

    const base = `${context.origin}/lectio/${context.schoolId}`;
    if (due('messages')) {
      const doc = await getDoc(`${base}/beskeder2.aspx?mappeid=-70`);
      const items = doc ? record(extractMessages(doc)) : null;
      if (items) {
        const section = { takenAt: now, items };
        let muted: ReadonlySet<string> = new Set();
        try {
          muted = deps.mutedThreads?.(context.schoolId, context.elevId) ?? muted;
        } catch {
          // A broken mute list never stops notifications.
        }
        changes.push(...diffMessages(previous.messages, section, now).filter((change) => !muted.has(change.message.id)));
        next.messages = section;
        succeedSource('messages');
      } else {
        failSource('messages');
      }
    }
    // A deadline reminder is about to fire: refetch the list first, so work
    // handed in since the last fetch is never reminded about.
    const reminderPending = settings.categories.deadlines && !!previous.assignments
      && now >= (sourceBackoff.assignments ?? 0)
      && deadlineReminders(previous.assignments.items, now).some((change) => !recent[changeSignature(change)]);
    if (due('assignments') || reminderPending) {
      const doc = await getDoc(`${base}/OpgaverElev.aspx`);
      const items = doc ? record(extractAssignments(doc, context.origin)) : null;
      if (items) {
        const section = { takenAt: now, items };
        changes.push(...diffAssignments(previous.assignments, section, now));
        next.assignments = section;
        succeedSource('assignments');
      } else {
        failSource('assignments');
      }
    }
    if (due('grades')) {
      const doc = await getDoc(`${base}/grades/grade_report.aspx`);
      const items = doc ? record(extractGrades(doc)) : null;
      if (items) {
        const section = { takenAt: now, items };
        changes.push(...diffGrades(previous.grades, section, now));
        next.grades = section;
        succeedSource('grades');
      } else {
        failSource('grades');
      }
    }

    // Absence: the chips' cache first (free), the page only when that is old.
    if (sourceEnabled(settings, 'absence') && now >= (sourceBackoff.absence ?? 0)) {
      const cached = deps.absenceCache?.read(context.schoolId, context.elevId) ?? null;
      const cacheFresh = !!cached && now - cached.fetchedAt < TIMING.sourceIntervalMs.absence
        && cached.fetchedAt <= now + MINUTE;
      let items: AbsenceItem[] | null = null;
      if (cacheFresh) {
        items = cached!.items;
      } else if (due('absence')) {
        const doc = await getDoc(`${base}/subnav/fravaerelev_fravaersaarsager.aspx`);
        const result = doc ? extractAbsence(doc) : null;
        if (result?.ok) {
          items = result.items;
          deps.absenceCache?.write(context.schoolId, context.elevId, doc!, now);
        } else if (result && result.reason === 'absence_unsupported') {
          // No fravær module here: not an error, just stop asking for a while.
          sourceBackoff.absence = now + TIMING.absenceUnsupportedRetryMs;
          lastFetched.absence = now;
        } else {
          if (result && !result.ok) permanentError = result.reason;
          failSource('absence');
        }
      }
      if (items) {
        const { changes: absenceChanges, seen } = diffAbsence(previous.absence, items, nowDate);
        changes.push(...absenceChanges);
        next.absence = { takenAt: now, items, seen };
        if (!cacheFresh) succeedSource('absence');
      }
    }

    if (otherYear) {
      // Another school year is selected in the Lectio session: throw the
      // whole cycle away. Only the poll state (and the session freshness the
      // successful fetches proved) is written; snapshot, dedupe set and feed
      // stay untouched so nothing diffs against wrong-year data.
      const finishedAt = deps.now();
      const jitter = Math.round((deps.random() * 2 - 1) * TIMING.jitterMs);
      const pausedState: PollState = {
        ...state,
        status: 'paused-school-year',
        consecutiveFailures: 0,
        lastRunAt: finishedAt,
        lastError: 'school_year_selected',
        lastDriver: deps.driver,
        schoolYearPause: {
          ...otherYear,
          since: state.schoolYearPause?.since ?? finishedAt,
        },
        nextRunAt: finishedAt + TIMING.intervalMs + jitter,
      };
      await deps.kv.set({ [STORAGE_KEYS.state]: pausedState, [STORAGE_KEYS.context]: context });
      return { ran: true, notifications: [], changes: [], schoolYearPaused: true };
    }

    // Tomorrow's homework (evening digest) comes from the schedule we have.
    if (settings.categories.homework && next.schedule && now - next.schedule.takenAt <= TIMING.reminderMaxListAgeMs) {
      changes.push(...homeworkForTomorrow(next.schedule.lessons, nowDate));
    }

    // Deadline reminders come from the (recent) assignment list, not a diff.
    if (settings.categories.deadlines && next.assignments && now - next.assignments.takenAt <= TIMING.reminderMaxListAgeMs) {
      changes.push(...deadlineReminders(next.assignments.items, now));
    }

    // Only the categories the student wants, minus what we already announced.
    const fresh = changes
      .filter((change) => settings.categories[changeCategory(change)] !== false)
      .filter((change) => !recent[changeSignature(change)]);
    for (const change of fresh) recent[changeSignature(change)] = now;

    const notifications = buildNotifications(fresh, {
      now: nowDate,
      locale: context.locale,
      urls: lectioUrls(context.origin, context.schoolId),
      weekParamFor,
      idPrefix: `bl-n-${now.toString(36)}`,
    });

    const finishedAt = deps.now();
    const jitter = Math.round((deps.random() * 2 - 1) * TIMING.jitterMs);
    const failed = loggedOut || !!transientError || !!permanentError;
    const nextState: PollState = {
      ...state,
      status: loggedOut ? 'waiting-for-lectio' : failed ? 'error' : 'ok',
      consecutiveFailures: failed ? state.consecutiveFailures + 1 : 0,
      lastRunAt: finishedAt,
      lastOkAt: failed ? state.lastOkAt : finishedAt,
      lastFetched,
      sourceBackoffUntil: sourceBackoff,
      lastError: loggedOut ? 'logged_out' : transientError ?? permanentError,
      lastDriver: deps.driver,
      schoolYearPause: undefined,
      // Transient (5xx/network): quick retry while the session is still fresh.
      // The cycle interval itself never grows beyond the freshness window,
      // otherwise polling would silently stop.
      nextRunAt: transientError ? finishedAt + TIMING.retryMs : finishedAt + TIMING.intervalMs + jitter,
    };
    if (loggedOut) context = { ...context, lastAuthAt: 0 };

    const feedRaw = (await deps.kv.get([STORAGE_KEYS.feed]))[STORAGE_KEYS.feed] as FeedEntry[] | undefined;
    const feed: FeedEntry[] = [
      ...notifications.map((spec) => ({
        id: spec.id,
        type: spec.type,
        category: spec.category,
        at: finishedAt,
        title: spec.title,
        message: spec.message,
        ...(spec.rows?.length ? { rows: spec.rows } : {}),
        url: spec.url,
        read: false,
      })),
      ...(feedRaw ?? []),
    ].slice(0, FEED_LIMIT);

    await deps.kv.set({
      ...(notifications.length > 0 ? { [STORAGE_KEYS.feed]: feed } : {}),
      [STORAGE_KEYS.snapshot]: next,
      [STORAGE_KEYS.state]: nextState,
      [STORAGE_KEYS.context]: context,
      [STORAGE_KEYS.recent]: recent,
    });
    return { ran: true, notifications, changes: fresh, loggedOut };
  } finally {
    await releaseLease(deps, leaseOwner);
  }
}
