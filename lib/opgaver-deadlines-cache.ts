import { isSessionExpired, parseFormTokensFromDoc } from '@/lib/iframe-post';
import { parseOpgaverFromDOM, type OpgaveEntry } from '@/components/OpgaverPage';
import { teacherReturnFromListFields } from '@/lib/opgave-return';
import { lectioFetch } from '@/lib/lectio-fetch';

const CACHE_KEY = 'bl-opgaver-deadlines';
const CACHE_TTL = 6 * 60 * 60 * 1000; // 6 hours
/**
 * Minimum age before a schedule view refreshes the cache in the background.
 * Each refresh is a GET plus (often) a filter-toggle POST to Lectio, so it
 * must not run on every schedule navigation. OpgaverPage visits also refresh
 * the cache for free.
 */
const REFRESH_AFTER = 60 * 60 * 1000; // 1 hour

interface CachedOpgaver {
  schoolId: string;
  fetchedAt: number;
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

/** Persist opgaver list to school-scoped localStorage. */
export function saveCachedOpgaver(schoolId: string, entries: OpgaveEntry[]): void {
  try {
    const data: CachedOpgaver = {
      schoolId,
      fetchedAt: Date.now(),
      entries: serialize(entries),
    };
    localStorage.setItem(getCacheKey(schoolId), JSON.stringify(data));
  } catch {
    /* ignore quota errors */
  }
}

const _inFlightBySchool = new Map<string, Promise<OpgaveEntry[] | null>>();

/**
 * Fetch the full opgaver list from OpgaverElev.aspx and cache it.
 *
 * The default "Vis kun aktuelle" filter hides older missing assignments and
 * "Vis kun dette semester" hides off-term ones, so if either is checked we
 * postback to uncheck them and re-parse, mirroring the flow used by
 * `lib/missing-opgaver.ts`.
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
      let doc = parser.parseFromString(html, 'text/html');
      // Never cache Lectio's login/error page as "no assignments".
      if (!isOpgaverElevDocument(doc)) return null;

      const currentCB = doc.querySelector<HTMLInputElement>(
        '#s_m_Content_Content_CurrentExerciseFilterCB',
      );
      const thisTermCB = doc.querySelector<HTMLInputElement>(
        '#s_m_Content_Content_ShowThisTermOnlyCB',
      );

      const currentChecked = currentCB?.getAttribute('checked') !== null;
      const termChecked = thisTermCB?.getAttribute('checked') !== null;

      // If a filter is on, postback to toggle it and use the response
      if (currentChecked || termChecked) {
        try {
          const { tokens } = parseFormTokensFromDoc(doc);
          const body = new URLSearchParams();
          for (const [key, value] of Object.entries(tokens)) body.set(key, value);

          const eventTarget = currentChecked
            ? 's$m$Content$Content$CurrentExerciseFilterCB'
            : 's$m$Content$Content$ShowThisTermOnlyCB';
          body.set('__EVENTTARGET', eventTarget);
          body.set('__EVENTARGUMENT', '');

          const postResp = await lectioFetch(pageUrl, {
            method: 'POST',
            credentials: 'include', lane: 'background',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
          });

          if (postResp.ok) {
            const postHtml = await postResp.text();
            const postDoc = parser.parseFromString(postHtml, 'text/html');
            if (isOpgaverElevDocument(postDoc)) doc = postDoc;
          }
        } catch {
          // Use the GET doc if postback fails
        }
      }

      const entries = parseOpgaverFromDOM(doc);
      saveCachedOpgaver(schoolId, entries);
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
