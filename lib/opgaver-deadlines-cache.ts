import { isSessionExpired } from '@/lib/iframe-post';
import { parseOpgaverFromDOM, type OpgaveEntry } from '@/components/OpgaverPage';
import { teacherReturnFromListFields } from '@/lib/opgave-return';
import { lectioFetch } from '@/lib/lectio-fetch';
import { isOtherSchoolYearSelected } from '@/lib/school-year';
import { getExerciseIdFromUrl } from '@/lib/opgaver-ignored';

const CACHE_KEY = 'bl-opgaver-deadlines';
const CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours
/**
 * Minimum age before a schedule view refreshes the cache in the background.
 * Each refresh is a background GET to Lectio, so it must not run on every
 * schedule navigation. OpgaverPage visits also refresh
 * the cache for free.
 */
const REFRESH_AFTER = 60 * 60 * 1000; // 1 hour

interface CachedOpgaver {
  schoolId: string;
  fetchedAt: number;
  /**
   * When the rows carried over from a full (unfiltered) list were fetched.
   * Partial saves keep it, so hidden-by-filter rows expire after CACHE_TTL
   * instead of being carried forward forever with a stale status.
   */
  fullFetchedAt?: number;
  entries: SerializedOpgave[];
}

type SerializedOpgave = Omit<OpgaveEntry, 'deadline'> & { deadline: string };

function getCacheKey(schoolId: string): string {
  return `${CACHE_KEY}:${schoolId}`;
}

function serialize(entries: OpgaveEntry[]): SerializedOpgave[] {
  return entries.map((e) => ({ ...e, deadline: e.deadline.toISOString() }));
}

function revive(entries: SerializedOpgave[]): OpgaveEntry[] {
  return entries.map((e) => ({
    ...e,
    deadline: new Date(e.deadline),
    studentNote: e.studentNote ?? '',
    teacherReturn: e.teacherReturn || teacherReturnFromListFields({
      grade: e.grade,
      gradeNote: e.gradeExtra,
      studentNote: e.studentNote,
    }),
  }));
}

/** Read cached opgaver list — returns null if missing, expired, or wrong school. */
export function getCachedOpgaver(schoolId: string): OpgaveEntry[] | null {
  try {
    const raw = localStorage.getItem(getCacheKey(schoolId));
    if (!raw) return null;
    const cached: CachedOpgaver = JSON.parse(raw);
    if (cached.schoolId !== schoolId) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL) return null;
    return revive(cached.entries);
  } catch {
    return null;
  }
}

/** Age of the cached list in ms, or null when there is no usable cache. */
export function getCachedOpgaverAge(schoolId: string, now = Date.now()): number | null {
  try {
    const raw = localStorage.getItem(getCacheKey(schoolId));
    if (!raw) return null;
    const cached: CachedOpgaver = JSON.parse(raw);
    if (cached.schoolId !== schoolId || typeof cached.fetchedAt !== 'number') return null;
    const age = now - cached.fetchedAt;
    return age >= 0 ? age : null;
  } catch {
    return null;
  }
}

/**
 * True when `doc` is really the OpgaverElev page (and not Lectio's login page,
 * an error page or a maintenance page), so an empty parse means "no
 * assignments" rather than "we got logged out".
 */
export function isOpgaverElevDocument(doc: Document): boolean {
  if (isSessionExpired(doc)) return false;
  return !!doc.querySelector(
    '#s_m_Content_Content_ExerciseGV, #s_m_Content_Content_CurrentExerciseFilterCB, #s_m_Content_Content_ShowThisTermOnlyCB',
  );
}

function readFullFetchedAt(schoolId: string): number | null {
  try {
    const raw = localStorage.getItem(getCacheKey(schoolId));
    if (!raw) return null;
    const cached: CachedOpgaver = JSON.parse(raw);
    return cached.schoolId === schoolId && typeof cached.fullFetchedAt === 'number' ? cached.fullFetchedAt : null;
  } catch {
    return null;
  }
}

/**
 * Merge a filtered (Lectio's default "Vis kun aktuelle") list over a previous,
 * possibly fuller one: fresh rows win, previous rows the filtered view simply
 * didn't show are kept. Without this a background GET would wipe the older
 * assignments the student loaded on the Opgaver page. Pure.
 */
export function mergeOpgaverLists<T extends { url: string; title: string; hold: string }>(
  fresh: readonly T[],
  previous: readonly T[] | null,
): T[] {
  if (!previous || previous.length === 0) return [...fresh];
  const key = (e: T) => getExerciseIdFromUrl(e.url) ?? `${e.hold}|${e.title}|${e.url}`;
  const freshKeys = new Set(fresh.map(key));
  return [...fresh, ...previous.filter((e) => !freshKeys.has(key(e)))];
}

/**
 * Persist opgaver list to school-scoped localStorage. `partial` = the list
 * came from Lectio's filtered default view; it's merged over the cache.
 */
export function saveCachedOpgaver(schoolId: string, entries: OpgaveEntry[], options: { partial?: boolean } = {}): void {
  const now = Date.now();
  let fullFetchedAt: number | undefined = options.partial ? undefined : now;
  if (options.partial) {
    const prevFullAt = readFullFetchedAt(schoolId);
    if (prevFullAt != null && now - prevFullAt < CACHE_TTL) {
      entries = mergeOpgaverLists(entries, getCachedOpgaver(schoolId));
      fullFetchedAt = prevFullAt;
    }
  }
  try {
    const data: CachedOpgaver = {
      schoolId,
      fetchedAt: now,
      fullFetchedAt,
      entries: serialize(entries),
    };
    localStorage.setItem(getCacheKey(schoolId), JSON.stringify(data));
  } catch {
    /* ignore quota errors */
  }
}

const _inFlightBySchool = new Map<string, Promise<OpgaveEntry[] | null>>();

/** True when Lectio's default "aktuelle"/"indeværende skoleår" filter is on in `doc`. */
export function isLectioFiltered(doc: Document): boolean {
  const checked = (id: string) => {
    const el = doc.getElementById(id);
    return !!el && el.getAttribute('checked') !== null;
  };
  return checked('s_m_Content_Content_CurrentExerciseFilterCB') || checked('s_m_Content_Content_ShowThisTermOnlyCB');
}

/**
 * Refresh the cached opgaver list from OpgaverElev.aspx with a single GET.
 *
 * Background work never posts back to untick Lectio's "Vis kun aktuelle" /
 * "indeværende skoleår" filters — that's the student's own setting. The
 * default view lists the current and upcoming assignments, which is all the
 * schedule's deadline bricks (and the calendar feed's deadlines) need.
 */
export function fetchAndCacheOpgaver(
  schoolId: string,
  options: { force?: boolean } = {},
): Promise<OpgaveEntry[] | null> {
  if (!options.force) {
    const age = getCachedOpgaverAge(schoolId);
    if (age !== null && age < REFRESH_AFTER) return Promise.resolve(null);
  }
  const existing = _inFlightBySchool.get(schoolId);
  if (existing) return existing;

  const req = (async (): Promise<OpgaveEntry[] | null> => {
    try {
      const pageUrl = `${window.location.origin}/lectio/${schoolId}/OpgaverElev.aspx`;
      const resp = await lectioFetch(pageUrl, { credentials: 'include', lane: 'background' });
      if (!resp.ok) return null;
      if (resp.redirected && /login\.aspx/i.test(resp.url)) return null;

      const html = await resp.text();
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, 'text/html');
      // Never cache Lectio's login/error page as "no assignments".
      if (!isOpgaverElevDocument(doc)) return null;
      // Another school year is selected in the Lectio session: its list must
      // not feed deadline bricks or the calendar feed.
      if (isOtherSchoolYearSelected(doc)) return null;

      const entries = parseOpgaverFromDOM(doc);
      saveCachedOpgaver(schoolId, entries, { partial: isLectioFiltered(doc) });
      return entries;
    } catch {
      return null;
    } finally {
      _inFlightBySchool.delete(schoolId);
    }
  })();

  _inFlightBySchool.set(schoolId, req);
  return req;
}
