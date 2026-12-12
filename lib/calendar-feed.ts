/**
 * Personal iCal subscription ("Kalender-abonnement").
 *
 * - The raw feed token is returned once by `create_calendar_feed_token` and
 *   kept only in `browser.storage.local` (extension-private; lectio.dk page
 *   scripts cannot read it, unlike localStorage). The server stores its hash.
 * - While the feed is enabled, `maybeSyncCalendarFeed` runs from the existing
 *   content script on any lectio.dk page: at most every 3 hours it GETs the
 *   student's own SkemaNy for the current + next 3 weeks, writes them through
 *   the existing `sync_student_week` RPC, and uploads the subject display-name
 *   map + cached assignment deadlines the server cannot derive itself.
 *   GET requests only; no Lectio writes, no new permissions.
 * - School-year guard: Lectio keeps the selected school year in the server
 *   session. All weeks are fetched before anything is written; if any page
 *   shows a non-current year the sync is skipped entirely (nothing is
 *   written, the feed keeps its last good data) and retried later. A week
 *   page for a different week than requested is skipped, never written as
 *   an empty week.
 */
import { browser } from 'wxt/browser';
import { getCachedOpgaver } from '@/lib/opgaver-deadlines-cache';
import { getHoldDisplayName, hasHoldMapping } from '@/lib/hold-mapping';
import { formatLectioWeekParam, getIsoWeekKey } from '@/lib/iso-week';
import { parseFetchedWeek, type SyncLesson, type WeekFetchResult } from '@/lib/schedule-week-parse';
import { sendRpc } from '@/lib/supabase/client';
import { lectioFetch } from '@/lib/lectio-fetch';

const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, '') ?? '';

const WEEKS_AHEAD = 3; // current week + 3
const SYNC_INTERVAL_MS = 3 * 60 * 60 * 1000;
const STATUS_RECHECK_MS = 24 * 60 * 60 * 1000;
const UNAVAILABLE_BACKOFF_MS = 7 * 24 * 60 * 60 * 1000;
const START_DELAY_MS = 15_000;
const BETWEEN_WEEKS_MS = 1_500;
/** Retry delay while another school year is selected in Lectio. */
const SCHOOL_YEAR_RETRY_MS = 30 * 60 * 1000;

export interface CalendarFeedStatus {
  enabled: boolean;
  include_homework?: boolean;
  created_at?: string;
  rotated_at?: string;
  last_fetched_at?: string | null;
  last_synced_at?: string | null;
}

interface LocalFeedState {
  /** Raw token; present only on the device that created/rotated it. */
  token?: string;
  enabled: boolean;
  statusCheckedAt?: number;
  lastSyncAt?: number;
  unavailableUntil?: number;
}

function stateKey(schoolId: string, studentId: string): string {
  return `bl-calendar-feed:${schoolId}:${studentId}`;
}

async function readState(schoolId: string, studentId: string): Promise<LocalFeedState> {
  try {
    const key = stateKey(schoolId, studentId);
    const stored = await browser.storage.local.get(key);
    const value = stored[key] as LocalFeedState | undefined;
    return value && typeof value === 'object' ? value : { enabled: false };
  } catch {
    return { enabled: false };
  }
}

async function writeState(schoolId: string, studentId: string, patch: Partial<LocalFeedState>): Promise<LocalFeedState> {
  const next = { ...(await readState(schoolId, studentId)), ...patch };
  try {
    await browser.storage.local.set({ [stateKey(schoolId, studentId)]: next });
  } catch {
    // Storage failures only cost a re-sync later.
  }
  return next;
}

// ── URLs ─────────────────────────────────────────────────────────────────

export function calendarFeedUrls(token: string) {
  const https = `${SUPABASE_URL}/functions/v1/calendar-feed/${token}.ics`;
  const webcal = https.replace(/^https?:\/\//, 'webcal://');
  return {
    https,
    webcal,
    google: `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`,
    outlook: `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(https)}&name=${encodeURIComponent('Lectio skema')}`,
  };
}

// ── RPCs ─────────────────────────────────────────────────────────────────

function isMissingFunction(error: string | undefined): boolean {
  return !!error && /could not find the function|PGRST202|does not exist/i.test(error);
}

export class CalendarFeedUnavailableError extends Error {
  constructor() {
    super('calendar_feed_unavailable');
    this.name = 'CalendarFeedUnavailableError';
  }
}

async function ensureSession(schoolId: string, studentId: string): Promise<boolean> {
  const { ensureSupabaseSession } = await import('@/lib/supabase/session');
  return ensureSupabaseSession(schoolId, 'calendar-feed', studentId);
}

export async function getCalendarFeedStatus(schoolId: string, studentId: string): Promise<CalendarFeedStatus> {
  if (!(await ensureSession(schoolId, studentId))) throw new Error('not_authenticated');
  const resp = await sendRpc('get_calendar_feed_status', { p_student_id: studentId, p_school_id: Number(schoolId) });
  if (!resp.ok) {
    if (isMissingFunction(resp.error)) throw new CalendarFeedUnavailableError();
    throw new Error(resp.error ?? 'rpc_failed');
  }
  const status = (resp.data ?? { enabled: false }) as CalendarFeedStatus;
  await writeState(schoolId, studentId, {
    enabled: !!status.enabled,
    statusCheckedAt: Date.now(),
    ...(status.enabled ? {} : { token: undefined }),
  });
  return status;
}

/** Create the feed, or rotate its token (the old URL stops working at once). */
export async function createOrRotateCalendarFeed(schoolId: string, studentId: string): Promise<string> {
  if (!(await ensureSession(schoolId, studentId))) throw new Error('not_authenticated');
  const resp = await sendRpc('create_calendar_feed_token', { p_student_id: studentId, p_school_id: Number(schoolId) });
  if (!resp.ok) {
    if (isMissingFunction(resp.error)) throw new CalendarFeedUnavailableError();
    throw new Error(resp.error ?? 'rpc_failed');
  }
  if (typeof resp.data !== 'string' || !/^[0-9a-f]{64}$/.test(resp.data)) {
    throw new Error('invalid_token_response');
  }
  await writeState(schoolId, studentId, {
    token: resp.data,
    enabled: true,
    statusCheckedAt: Date.now(),
    lastSyncAt: undefined, // sync promptly so the new calendar isn't empty
  });
  return resp.data;
}

export async function disableCalendarFeed(schoolId: string, studentId: string): Promise<void> {
  if (!(await ensureSession(schoolId, studentId))) throw new Error('not_authenticated');
  const resp = await sendRpc('revoke_calendar_feed', { p_student_id: studentId, p_school_id: Number(schoolId) });
  if (!resp.ok) throw new Error(resp.error ?? 'rpc_failed');
  await writeState(schoolId, studentId, { token: undefined, enabled: false, statusCheckedAt: Date.now() });
}

export async function setCalendarFeedIncludeHomework(schoolId: string, studentId: string, include: boolean): Promise<void> {
  if (!(await ensureSession(schoolId, studentId))) throw new Error('not_authenticated');
  const resp = await sendRpc('update_calendar_feed_extras', {
    p_student_id: studentId,
    p_school_id: Number(schoolId),
    p_include_homework: include,
  });
  if (!resp.ok) throw new Error(resp.error ?? 'rpc_failed');
}

export async function getStoredCalendarFeedToken(schoolId: string, studentId: string): Promise<string | null> {
  return (await readState(schoolId, studentId)).token ?? null;
}

// ── Background sync (content script) ────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dateInWeek(offsetWeeks: number, now = new Date()): Date {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetWeeks * 7);
  return date;
}

async function fetchWeek(schoolId: string, studentId: string, date: Date): Promise<WeekFetchResult> {
  const url = new URL(`/lectio/${schoolId}/SkemaNy.aspx`, window.location.origin);
  url.searchParams.set('type', 'elev');
  url.searchParams.set('elevid', studentId);
  url.searchParams.set('week', formatLectioWeekParam(date));
  const response = await lectioFetch(url.href, { credentials: 'include', lane: 'background' });
  if (!response.ok || /login\.aspx/i.test(response.url)) return { kind: 'logged-out' };
  const html = await response.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return parseFetchedWeek(doc, studentId, date);
}

function buildSubjectNames(titles: Iterable<string>): Record<string, string> {
  const names: Record<string, string> = {};
  for (const raw of titles) {
    const title = raw.trim();
    if (!title || title.length > 200 || names[title] !== undefined) continue;
    if (!hasHoldMapping(title)) continue;
    const display = getHoldDisplayName(title).trim();
    if (display && display !== title) names[title] = display.slice(0, 200);
    if (Object.keys(names).length >= 300) break;
  }
  return names;
}

function buildAssignments(schoolId: string) {
  const cached = getCachedOpgaver(schoolId);
  if (!cached) return null; // keep whatever the server has
  const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
  const out: { id: string; title: string; hold: string; deadline: string; status: string }[] = [];
  for (const entry of cached) {
    const id = /exerciseid=(\d+)/i.exec(entry.url)?.[1];
    const time = entry.deadline.getTime();
    if (!id || Number.isNaN(time) || time < cutoff) continue;
    out.push({
      id,
      title: entry.title.slice(0, 500),
      hold: entry.hold.slice(0, 200),
      deadline: entry.deadline.toISOString(),
      status: entry.status,
    });
    if (out.length >= 500) break;
  }
  return out;
}

let syncInFlight = false;

/**
 * Fire-and-forget hook for `content.tsx`. Cheap no-op unless this student has
 * the feed enabled. Never throws.
 */
export function maybeSyncCalendarFeed(schoolId: string | null | undefined, studentId: string | null | undefined): void {
  if (!schoolId || !studentId || syncInFlight || !SUPABASE_URL) return;
  syncInFlight = true;
  setTimeout(() => {
    void runSync(schoolId, studentId).catch(() => {}).finally(() => {
      syncInFlight = false;
    });
  }, START_DELAY_MS);
}

async function runSync(schoolId: string, studentId: string): Promise<void> {
  let state = await readState(schoolId, studentId);
  const now = Date.now();
  if (state.unavailableUntil && state.unavailableUntil > now) return;

  // Discover feeds enabled on another device (or revoked elsewhere) once a day.
  if (!state.statusCheckedAt || now - state.statusCheckedAt > STATUS_RECHECK_MS) {
    try {
      const status = await getCalendarFeedStatus(schoolId, studentId);
      state = { ...state, enabled: status.enabled };
    } catch (error) {
      if (error instanceof CalendarFeedUnavailableError) {
        await writeState(schoolId, studentId, { unavailableUntil: now + UNAVAILABLE_BACKOFF_MS, statusCheckedAt: now });
      }
      return;
    }
  }
  if (!state.enabled) return;
  if (state.lastSyncAt && now - state.lastSyncAt < SYNC_INTERVAL_MS) return;
  if (document.visibilityState === 'hidden') return;

  // Claim the slot before fetching so other open Lectio tabs back off.
  await writeState(schoolId, studentId, { lastSyncAt: now });
  if (!(await ensureSession(schoolId, studentId))) return;

  // Fetch every week first: the school-year guard must be able to veto the
  // whole sync before a single week is written.
  const weeks: { date: Date; lessons: SyncLesson[] }[] = [];
  for (let offset = 0; offset <= WEEKS_AHEAD; offset++) {
    const date = dateInWeek(offset);
    let result: WeekFetchResult;
    try {
      result = await fetchWeek(schoolId, studentId, date);
    } catch {
      // Parse/identity guard tripped or network error: never send a partial week.
      return;
    }
    if (result.kind === 'logged-out') return;
    if (result.kind === 'other-year') {
      // Paused while another school year is selected; retry sooner than the
      // normal interval so the feed resumes soon after the student switches back.
      await writeState(schoolId, studentId, { lastSyncAt: now - SYNC_INTERVAL_MS + SCHOOL_YEAR_RETRY_MS });
      return;
    }
    if (result.kind === 'ok') weeks.push({ date, lessons: result.lessons });
    if (offset < WEEKS_AHEAD) await sleep(BETWEEN_WEEKS_MS);
  }

  const titles = new Set<string>();
  for (const { date, lessons } of weeks) {
    const resp = await sendRpc('sync_student_week', {
      p_student_id: studentId,
      p_week_key: getIsoWeekKey(date),
      p_lessons: lessons.map((lesson) => ({ ...lesson, source_updated_at: new Date().toISOString() })),
    });
    if (!resp.ok) return;
    for (const lesson of lessons) titles.add(lesson.title);
  }

  const assignments = buildAssignments(schoolId);
  for (const assignment of assignments ?? []) titles.add(assignment.hold);
  const resp = await sendRpc('update_calendar_feed_extras', {
    p_student_id: studentId,
    p_school_id: Number(schoolId),
    p_subject_names: buildSubjectNames(titles),
    p_assignments: assignments,
  });
  if (resp.ok && resp.data === false) {
    // Revoked on another device.
    await writeState(schoolId, studentId, { enabled: false, token: undefined });
  }
}
