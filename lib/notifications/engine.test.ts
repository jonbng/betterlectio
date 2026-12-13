import { beforeEach, describe, expect, test } from 'bun:test';
import { TIMING, recordLectioPage, runCycle, type EngineDeps, type FetchOutcome, type KeyValueStore } from './engine';
import { STORAGE_KEYS, type FeedEntry, type NotifySettings, type PollState } from './types';
import { parseHTML } from 'linkedom';
import { setHtmlParser } from './parse';

setHtmlParser((html) => parseHTML(html).document as unknown as Document);

// ── Synthetic Lectio pages ──────────────────────────────────────────────

interface FakeLesson {
  id: string;
  date: string; // YYYY-MM-DD
  start?: string;
  end?: string;
  hold?: string;
  room?: string;
  teacher?: string;
  cancelled?: boolean;
  homework?: string[];
}
interface FakeAbsence { id: string; date: string; hold: string; pct: number; credited?: boolean; missing?: boolean }
interface FakeMessage { id: string; subject: string; sender: string; date: string; unread: boolean }
interface FakeAssignment { id: string; title: string; hold: string; deadline: string; status: string; grade?: string; awaiting?: string; note?: string }
interface FakeGrade { hold: string; fag: string; grade: string }

const ORIGIN = 'https://www.lectio.dk';
const SCHOOL = '94';
const ELEV = '111';

/** Lectio's header school-year menu (structure only; selected year from the world). */
function yearMenu(): string {
  const selected = world?.schoolYear;
  if (selected === undefined) return '';
  return `<select name="s$m$ChooseTerm$term" id="s_m_ChooseTerm_term" class="yearselect">${[2026, 2025]
    .map((y) => `<option${y === selected ? ' selected="selected"' : ''} value="${y}">${y}/${(y + 1) % 100}</option>`)
    .join('')}</select>`;
}

const head = (elevId: string) =>
  `<html><head><meta name="msapplication-starturl" content="/lectio/${SCHOOL}/forside.aspx?elevid=${elevId}"></head><body>${yearMenu()}`;

function dmy(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d}/${m}-${y}`;
}

function weekDays(mondayIso: string): string[] {
  const [y, m, d] = mondayIso.split('-').map(Number);
  return Array.from({ length: 5 }, (_, i) => {
    const date = new Date(y, m - 1, d + i);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  });
}

function scheduleHtml(elevId: string, mondayIso: string, lessons: FakeLesson[]): string {
  const cells = weekDays(mondayIso).map((day) => {
    const bricks = lessons.filter((l) => l.date === day).map((l) => {
      const tooltip = [
        l.cancelled ? 'Aflyst!' : '',
        `${dmy(l.date)} ${l.start ?? '10:00'} til ${l.end ?? '11:30'}`,
        `Hold: ${l.hold ?? '1x MA'}`,
        `Lærer: ${l.teacher ?? 'ABC'}`,
        `Lokale: ${l.room ?? '21'}`,
        ...(l.homework?.length ? ['', 'Lektier:', ...l.homework.map((h) => `- ${h}`)] : []),
      ].filter((line, index, all) => line !== '' || all[index + 1] === 'Lektier:').join('\n');
      const cls = `s2skemabrik s2bgbox ${l.cancelled ? 's2cancelled' : 's2normal'} s2brik`;
      return `<a href="/lectio/${SCHOOL}/aktivitet/aktivitetforside2.aspx?absid=${l.id}" class="${cls}" data-brikid="ABS${l.id}" data-tooltip="${tooltip}"></a>`;
    }).join('');
    return `<td data-date="${day}">${bricks}</td>`;
  }).join('');
  return `${head(elevId)}<table class="s2skema"><tr>${cells}</tr></table></body></html>`;
}

function messagesHtml(elevId: string, messages: FakeMessage[]): string {
  const rows = messages.map((m) => `<tr class="${m.unread ? 'unread' : ''}">
    <td></td>
    <td><img src="/lectio/img/flagoff.auto" onclick="__doPostBack('x','FLAGMESSAGE${m.id}')"></td>
    <td><img src="/lectio/img/${m.unread ? 'munread' : 'mread'}.auto"></td>
    <td><a>${m.subject}</a></td>
    <td><span class="prepend-fonticon-teacher" title="${m.sender}">${m.sender}</span></td>
    <td><span class="prepend-fonticon-teacher" title="${m.sender}">${m.sender}</span></td>
    <td><span class="prepend-fonticon-student" title="Mig">Mig</span></td>
    <td>${m.date}</td>
    <td><img src="/lectio/img/delete.auto"></td>
  </tr>`).join('');
  return `${head(elevId)}<div id="s_m_Content_Content_ListGridSelectionTree"></div>
    <table id="s_m_Content_Content_threadGV_ctl00"><tr><th>x</th></tr>${rows}</table></body></html>`;
}

const OPGAVE_HEADERS = ['Uge', 'Hold', 'Opgavetitel', 'Frist', 'Elevtid', 'Status', 'Fravær', 'Afventer', 'Opgavenote', 'Karakter', 'Elevnote'];

function opgaverHtml(elevId: string, items: FakeAssignment[]): string {
  const header = `<tr>${OPGAVE_HEADERS.map((h) => `<th class="OnlyDesktop">${h}</th>`).join('')}</tr>`;
  const rows = items.map((a) => {
    const cells = ['51', a.hold, `<a href="/lectio/${SCHOOL}/ElevAflevering.aspx?elevid=${elevId}&exerciseid=${a.id}">${a.title}</a>`,
      a.deadline, '2,00', a.status, '', a.awaiting ?? '', '', a.grade ?? '', a.note ?? ''];
    return `<tr>${cells.map((c) => `<td class="OnlyDesktop">${c}</td>`).join('')}</tr>`;
  }).join('');
  return `${head(elevId)}<input id="s_m_Content_Content_CurrentExerciseFilterCB" type="checkbox" checked>
    <table id="s_m_Content_Content_ExerciseGV">${header}${rows}</table></body></html>`;
}

function gradesHtml(elevId: string, grades: FakeGrade[]): string {
  const rows = grades.map((g) =>
    `<tr><td class="OnlyDesktop">${g.hold}</td><td class="OnlyDesktop">${g.fag}</td><td class="OnlyDesktop"><div title="">${g.grade}</div></td></tr>`).join('');
  return `${head(elevId)}<table id="s_m_Content_Content_karakterView_KarakterGV">
    <tr><th class="OnlyDesktop">Hold</th><th class="OnlyDesktop">Fag</th><th class="OnlyDesktop">1. standpunkt</th></tr>${rows}</table></body></html>`;
}

function absenceRow(a: FakeAbsence, missingTable: boolean): string {
  const tooltip = `${dmy(a.date)} 08:10 til 09:50\nHold: ${a.hold}\nLærer: ABC`;
  const brick = `<a href="/lectio/${SCHOOL}/aktivitet/aktivitetforside2.aspx?absid=${a.id}" class="s2skemabrik s2normal s2brik" data-brikid="ABS${a.id}" data-tooltip="${tooltip}">`
    + `<div class="s2skemabrikcontent OnlyDesktop">ma 1/1 2. modul - <span data-lectiocontextcard="HE1">${a.hold}</span></div></a>`;
  const pct = `${a.credited ? 'Godskrevet' : 'Fravær'} ${a.pct}%`;
  const edit = `<a href="/lectio/${SCHOOL}/fravaer_aarsag.aspx?id=r${a.id}&amp;atype=aa">Rediger</a>`;
  return missingTable
    ? `<tr><td>51</td><td>${brick}</td><td>${pct}</td><td></td><td>${edit}</td></tr>`
    : `<tr><td>51</td><td>${brick}</td><td>${pct}</td><td>${dmy(a.date)} ABC</td><td></td><td></td><td>${edit}</td></tr>`;
}

function absenceHtml(elevId: string, absences: FakeAbsence[]): string {
  return `${head(elevId)}<div id="s_m_HeaderContent_MainTitle">Fravær</div>
    <table id="s_m_Content_Content_FatabMissingAarsagerGV"><tr><th>Uge</th></tr>${absences.filter((a) => a.missing).map((a) => absenceRow(a, true)).join('')}</table>
    <table id="s_m_Content_Content_FatabAbsenceFravaerGV"><tr><th>Uge</th></tr>${absences.map((a) => absenceRow(a, false)).join('')}</table></body></html>`;
}

const LOGIN_HTML = '<html><body><form action="login.aspx"><input name="m$Content$username"></form></body></html>';

// ── Fake world ─────────────────────────────────────────────────────────

class MemoryKV implements KeyValueStore {
  data: Record<string, unknown> = {};
  async get(keys: string[]) {
    const out: Record<string, unknown> = {};
    for (const key of keys) if (key in this.data) out[key] = structuredClone(this.data[key]);
    return out;
  }
  async set(items: Record<string, unknown>) {
    for (const [key, value] of Object.entries(items)) this.data[key] = structuredClone(value);
  }
}

// Monday 14 Dec 2026 09:00 → weeks W51 (14 Dec) and W52 (21 Dec).
const T0 = new Date(2026, 11, 14, 9, 0).getTime();
const MIN = 60_000;

interface World {
  elevId: string;
  lessons: FakeLesson[];
  messages: FakeMessage[];
  assignments: FakeAssignment[];
  grades: FakeGrade[];
  absences: FakeAbsence[];
  /** Selected school year in the (fake) Lectio session; undefined = no menu. */
  schoolYear?: number;
  override?: (url: string) => FetchOutcome | undefined;
}

let kv: MemoryKV;
let world: World;
let clock: number;
let requested: string[];
let inFlight: number;
let maxInFlight: number;

function respond(url: string): FetchOutcome {
  const forced = world.override?.(url);
  if (forced) return forced;
  const u = new URL(url);
  const page = u.pathname.split('/').pop()!.toLowerCase();
  if (page === 'skemany.aspx') {
    const week = u.searchParams.get('week');
    const monday = week === '512026' ? '2026-12-14' : week === '522026' ? '2026-12-21' : week === '532026' ? '2026-12-28' : '2026-12-07';
    return { kind: 'ok', html: scheduleHtml(world.elevId, monday, world.lessons) };
  }
  if (page === 'beskeder2.aspx') return { kind: 'ok', html: messagesHtml(world.elevId, world.messages) };
  if (page === 'opgaverelev.aspx') return { kind: 'ok', html: opgaverHtml(world.elevId, world.assignments) };
  if (page === 'grade_report.aspx') return { kind: 'ok', html: gradesHtml(world.elevId, world.grades) };
  if (page === 'fravaerelev_fravaersaarsager.aspx') return { kind: 'ok', html: absenceHtml(world.elevId, world.absences) };
  return { kind: 'error', reason: 'unknown_page', transient: false };
}

function deps(): EngineDeps {
  return {
    kv,
    now: () => clock,
    sleep: async () => {},
    random: () => 0.5, // zero jitter
    driver: 'tab',
    fetchPage: async (url) => {
      requested.push(url);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;
      return respond(url);
    },
  };
}

async function enable(settings: Partial<NotifySettings> = {}) {
  await kv.set({
    [STORAGE_KEYS.settings]: {
      enabled: true,
      desktop: false,
      types: { schedule: true, messages: true, assignments: true, grades: true },
      ...settings,
    },
  });
}

async function visitLectio(elevId = ELEV) {
  await recordLectioPage(kv, { origin: ORIGIN, schoolId: SCHOOL, elevId, locale: 'da' }, clock, () => 0);
}

/** Advance the clock to the next scheduled run (and keep the session fresh like a real poll would). */
async function advanceToNextRun() {
  const state = kv.data[STORAGE_KEYS.state] as PollState;
  clock = Math.max(clock, state.nextRunAt ?? clock);
}

beforeEach(async () => {
  kv = new MemoryKV();
  clock = T0;
  requested = [];
  inFlight = 0;
  maxInFlight = 0;
  world = {
    elevId: ELEV,
    lessons: [
      { id: '1', date: '2026-12-14', start: '10:00', end: '11:30', hold: '1x MA' },
      { id: '2', date: '2026-12-15', hold: '1x DA' },
      { id: '3', date: '2026-12-22', hold: '1x EN' },
    ],
    messages: [{ id: '900', subject: 'Gammel', sender: 'Lærer A', date: 'fr 14:00', unread: false }],
    assignments: [{ id: '50', title: 'Essay', hold: '1x DA', deadline: '18/12-2026 23:59', status: 'Venter' }],
    grades: [{ hold: '1x MA', fag: 'Matematik A', grade: '7' }],
    absences: [{ id: '5001', date: '2026-12-10', hold: '1x MA', pct: 100 }],
    schoolYear: 2026,
  };
});

describe('runCycle', () => {
  test('does nothing (no requests) while disabled — the default', async () => {
    await visitLectio();
    clock += 5 * MIN;
    const result = await runCycle(deps());
    expect(result.skipped).toBe('disabled');
    expect(requested).toEqual([]);
  });

  test('does nothing without a Lectio page visit', async () => {
    await enable();
    expect((await runCycle(deps())).skipped).toBe('no-context');
    expect(requested).toEqual([]);
  });

  test('waits for the page head start before polling', async () => {
    await enable();
    await visitLectio();
    expect((await runCycle(deps())).skipped).toBe('not-due');
    expect(requested).toEqual([]);
  });

  test('first cycle is a silent baseline; requests are GET-only, fixed, and strictly serial', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    const result = await runCycle(deps());
    expect(result.ran).toBe(true);
    expect(result.notifications).toEqual([]);
    expect(maxInFlight).toBe(1);
    expect(requested).toEqual([
      `${ORIGIN}/lectio/94/SkemaNy.aspx?type=elev&elevid=111&week=512026`,
      `${ORIGIN}/lectio/94/SkemaNy.aspx?type=elev&elevid=111&week=522026`,
      `${ORIGIN}/lectio/94/beskeder2.aspx?mappeid=-70`,
      `${ORIGIN}/lectio/94/OpgaverElev.aspx`,
      `${ORIGIN}/lectio/94/grades/grade_report.aspx`,
      `${ORIGIN}/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx`,
    ]);
    // No thread is ever opened (that would mark it read).
    expect(requested.some((url) => url.includes('visbesked'))).toBe(false);
    const state = kv.data[STORAGE_KEYS.state] as PollState;
    expect(state.status).toBe('ok');
    expect(state.nextRunAt).toBe(clock + TIMING.intervalMs);
  });

  test('second cycle notifies about real changes and records them in the feed', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());

    world.lessons[0].cancelled = true; // today
    world.lessons[2].room = '99'; // next week
    world.messages.unshift({ id: '901', subject: 'Husk tur', sender: 'Lærer B', date: '09:05', unread: true });
    world.assignments.push({ id: '51', title: 'Rapport', hold: '1x FY', deadline: '08/01-2027 12:00', status: 'Venter' });
    await advanceToNextRun(); // 12 min later: assignments/grades are not due yet
    requested = [];
    const result = await runCycle(deps());

    expect(result.changes.map((c) => c.type + ':' + c.kind)).toEqual([
      'schedule:cancelled', 'schedule:room', 'messages:new',
    ]);
    expect(result.notifications.map((n) => n.title)).toEqual([
      'Aflyst: 1x MA · mandag 14/12', 'Nyt lokale: 1x EN · tirsdag 22/12', 'Ny besked fra Lærer B',
    ]);
    // Assignments (55 min) and grades (175 min) were not due again after 12 min.
    expect(requested.some((u) => u.includes('OpgaverElev'))).toBe(false);
    expect(requested.some((u) => u.includes('grade_report'))).toBe(false);
    const feed = kv.data[STORAGE_KEYS.feed] as FeedEntry[];
    expect(feed.map((entry) => entry.read)).toEqual([false, false, false]);
  });

  test('the same change is never announced twice', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    world.lessons[0].cancelled = true;
    await advanceToNextRun();
    expect((await runCycle(deps())).notifications).toHaveLength(1);
    // Flip back and forth: reinstated is news, the repeated cancellation within the TTL is not.
    world.lessons[0].cancelled = false;
    await advanceToNextRun();
    expect((await runCycle(deps())).changes.map((c) => c.type === 'schedule' && c.kind)).toEqual(['reinstated']);
    world.lessons[0].cancelled = true;
    await advanceToNextRun();
    expect((await runCycle(deps())).notifications).toEqual([]);
  });

  test('Monday rollover produces no burst from the new next week', async () => {
    await enable();
    clock = new Date(2026, 11, 13, 20, 0).getTime(); // Sunday evening: weeks W50 + W51
    world.lessons = [{ id: '1', date: '2026-12-14', hold: '1x MA' }];
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());

    // Monday morning, user opens Lectio again (session fresh), next week is full of changes.
    clock = T0;
    await visitLectio();
    world.lessons = [
      { id: '1', date: '2026-12-14', hold: '1x MA' },
      { id: '7', date: '2026-12-21', cancelled: true },
      { id: '8', date: '2026-12-22', room: 'X' },
      { id: '9', date: '2026-12-23' },
    ];
    clock += 2 * MIN;
    const result = await runCycle(deps());
    expect(result.ran).toBe(true);
    expect(result.notifications).toEqual([]);
  });

  test('a login redirect pauses quietly until the next Lectio page load', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());

    world.override = () => ({ kind: 'logged-out' });
    await advanceToNextRun();
    requested = [];
    const result = await runCycle(deps());
    expect(result.loggedOut).toBe(true);
    expect(requested).toHaveLength(1); // stops at the first sign of logout
    expect((kv.data[STORAGE_KEYS.state] as PollState).status).toBe('waiting-for-lectio');

    // Nothing is fetched again, however long we wait…
    requested = [];
    clock += 60 * MIN;
    expect((await runCycle(deps())).skipped).toBe('stale-session');
    expect(requested).toEqual([]);

    // …until the user visits Lectio again.
    world.override = undefined;
    await visitLectio();
    clock += 2 * MIN;
    expect((await runCycle(deps())).ran).toBe(true);
  });

  test('a login page served with 200 is treated as logged out', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    world.override = () => ({ kind: 'ok', html: LOGIN_HTML });
    // fetchLectioPage normally classifies this; the engine also refuses pages without identity.
    const result = await runCycle(deps());
    expect(result.notifications).toEqual([]);
    expect((kv.data[STORAGE_KEYS.state] as PollState).lastError).toBe('identity_missing');
  });

  test('never polls on a stale session (sleep / closed laptop)', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    requested = [];
    clock += TIMING.freshnessMs + 1; // nothing kept the session alive meanwhile
    expect((await runCycle(deps())).skipped).toBe('stale-session');
    expect(requested).toEqual([]);
  });

  test('successful polls keep the session fresh for the next cycle', async () => {
    await enable();
    await visitLectio();
    for (let i = 0; i < 6; i++) {
      clock += i === 0 ? 2 * MIN : 0;
      await advanceToNextRun();
      expect((await runCycle(deps())).ran).toBe(true);
    }
  });

  test('another student logged in → pause, and the next visit is a silent baseline', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());

    world.elevId = '222';
    await advanceToNextRun();
    const result = await runCycle(deps());
    expect(result.loggedOut).toBe(true);

    world.lessons[0].cancelled = true;
    await visitLectio('222');
    clock += 2 * MIN;
    const after = await runCycle(deps());
    expect(after.ran).toBe(true);
    expect(after.notifications).toEqual([]); // new owner = new baseline
  });

  test('transient errors retry soon and keep the previous snapshot', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());

    world.lessons[0].cancelled = true;
    world.override = (url) => (url.includes('beskeder2') ? { kind: 'error', reason: 'http_503', transient: true } : undefined);
    await advanceToNextRun();
    const failed = await runCycle(deps());
    const state = kv.data[STORAGE_KEYS.state] as PollState;
    expect(state.status).toBe('error');
    expect(state.nextRunAt).toBe(clock + TIMING.retryMs);
    // The schedule part still succeeded before the failing request.
    expect(failed.notifications.map((n) => n.title)).toEqual(['Aflyst: 1x MA · mandag 14/12']);
  });

  test('a broken page structure never wipes the baseline', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());

    world.override = (url) => (url.includes('beskeder2') ? { kind: 'ok', html: `${head(ELEV)}<p>ny Lectio-markup</p>` } : undefined);
    await advanceToNextRun();
    await runCycle(deps());
    expect((kv.data[STORAGE_KEYS.state] as PollState).lastError).toBe('messages_structure_missing');

    // The broken page is not refetched every cycle, but polling continues.
    requested = [];
    await advanceToNextRun();
    expect((await runCycle(deps())).ran).toBe(true);
    expect(requested.some((u) => u.includes('beskeder2'))).toBe(false);

    // Markup recovers: the old baseline is still there, so only the genuinely new message notifies.
    world.override = undefined;
    world.messages.unshift({ id: '902', subject: 'Ny', sender: 'Lærer C', date: '10:00', unread: true });
    const titles: string[] = [];
    for (let i = 0; i < 8; i++) {
      await advanceToNextRun();
      titles.push(...(await runCycle(deps())).notifications.map((n) => n.title));
    }
    expect(titles).toEqual(['Ny besked fra Lærer C']);
  });

  test('a lease held by another tab skips the cycle without requests', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await kv.set({ [STORAGE_KEYS.lock]: { owner: 'tab:other', until: clock + MIN } });
    expect((await runCycle(deps())).skipped).toBe('locked');
    expect(requested).toEqual([]);
  });

  test('disabled types are never fetched', async () => {
    await enable({ types: { schedule: false, messages: true, assignments: false, grades: false, absence: false } });
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    expect(requested).toEqual([`${ORIGIN}/lectio/94/beskeder2.aspx?mappeid=-70`]);
  });

  test('new grades notify without revealing the grade', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    world.grades.push({ hold: '1x DA', fag: 'Dansk A', grade: '12' });
    clock += TIMING.sourceIntervalMs.grades;
    await visitLectio(); // keep the session fresh across the long gap
    clock += 2 * MIN;
    const result = await runCycle(deps());
    expect(result.notifications.map((n) => [n.title, n.message])).toEqual([
      ['Ny karakter', 'Du har fået en karakter i Dansk A (1. standpunkt)'],
    ]);
  });

  test('another school year selected → cycle discarded, paused, resumes when switched back', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps()); // baseline in 2026/27
    const snapshotBefore = structuredClone(kv.data[STORAGE_KEYS.snapshot]);

    // Student picks 2025/26: every page now shows last year's (different) data.
    world.schoolYear = 2025;
    const saved = world.lessons;
    world.lessons = [{ id: '777', date: '2026-12-15', hold: '1x GAMMEL' }];
    await advanceToNextRun();
    requested = [];
    const paused = await runCycle(deps());
    expect(paused.schoolYearPaused).toBe(true);
    expect(paused.notifications).toEqual([]);
    expect(paused.changes).toEqual([]);
    expect(requested).toHaveLength(1); // stops at the first page that shows the other year
    const state = kv.data[STORAGE_KEYS.state] as PollState;
    expect(state.status).toBe('paused-school-year');
    expect(state.schoolYearPause).toMatchObject({ selected: 2025, current: 2026 });
    expect(kv.data[STORAGE_KEYS.snapshot]).toEqual(snapshotBefore);
    expect(kv.data[STORAGE_KEYS.feed]).toBeUndefined();

    // Still paused on the next cycle.
    await advanceToNextRun();
    expect((await runCycle(deps())).schoolYearPaused).toBe(true);

    // Back to the current year with the original lessons: nothing bogus to announce.
    world.schoolYear = 2026;
    world.lessons = saved;
    await advanceToNextRun();
    const resumed = await runCycle(deps());
    expect(resumed.schoolYearPaused).toBeUndefined();
    expect(resumed.notifications).toEqual([]);
    const after = kv.data[STORAGE_KEYS.state] as PollState;
    expect(after.status).toBe('ok');
    expect(after.schoolYearPause).toBeUndefined();

    // ...and real changes notify again.
    world.lessons[0].cancelled = true;
    await advanceToNextRun();
    expect((await runCycle(deps())).notifications.map((n) => n.title)).toEqual(['Aflyst: 1x MA · mandag 14/12']);
  });

  test('a paused cycle via OpgaverElev (schedule off) also discards message diffs', async () => {
    await enable({ types: { schedule: false, messages: true, assignments: true, grades: false, absence: false } });
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    world.schoolYear = 2025;
    world.messages.unshift({ id: '901', subject: 'Ny', sender: 'Lærer B', date: '09:05', unread: true });
    clock += TIMING.sourceIntervalMs.assignments;
    await visitLectio();
    clock += 2 * MIN;
    const result = await runCycle(deps());
    expect(result.schoolYearPaused).toBe(true);
    expect(result.notifications).toEqual([]);
  });

  test('a SkemaNy answer for another week than requested is rejected, baseline kept', async () => {
    await enable({ types: { schedule: true, messages: false, assignments: false, grades: false, absence: false } });
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    const before = structuredClone(kv.data[STORAGE_KEYS.snapshot]);
    // Lectio returns an empty week 31 for weeks outside the selected year.
    world.override = (url) => url.includes('SkemaNy')
      ? { kind: 'ok', html: scheduleHtml(world.elevId, '2026-07-27', []) }
      : undefined;
    await advanceToNextRun();
    const result = await runCycle(deps());
    expect(result.notifications).toEqual([]);
    expect((kv.data[STORAGE_KEYS.state] as PollState).lastError).toBe('schedule_week_mismatch');
    expect(kv.data[STORAGE_KEYS.snapshot]).toEqual(before);
  });

  test('fine categories: room changes still notify with cancellations switched off', async () => {
    await enable({ categories: { cancelled: false } } as Partial<NotifySettings>);
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    world.lessons[0].cancelled = true;
    world.lessons[1].room = '204';
    await advanceToNextRun();
    const result = await runCycle(deps());
    expect(result.notifications.map((n) => [n.title, n.category])).toEqual([['Nyt lokale: 1x DA · tirsdag 15/12', 'room']]);
    const feed = kv.data[STORAGE_KEYS.feed] as FeedEntry[];
    expect(feed[0].rows).toEqual([{ label: 'Lokale', before: '21', after: '204' }]);
    expect(feed[0].category).toBe('room');
  });

  test('v1 settings with a source switched off keep all of its categories off (and unfetched)', async () => {
    await kv.set({ [STORAGE_KEYS.settings]: { enabled: true, desktop: false, types: { schedule: false, messages: true, assignments: false, grades: false } } });
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    // Absence is a newer source (v3) and follows its own default.
    expect(requested.filter((url) => !url.includes('fravaer'))).toEqual([`${ORIGIN}/lectio/94/beskeder2.aspx?mappeid=-70`]);
  });

  test('deadline reminders: 24 h and 2 h, each once; refetches the list before reminding', async () => {
    world.assignments = [{ id: '50', title: 'Essay', hold: '1x DA', deadline: '15/12-2026 12:00', status: 'Venter' }];
    clock = new Date(2026, 11, 14, 11, 28).getTime(); // 24.5 h before
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    expect((await runCycle(deps())).notifications).toEqual([]);

    // 40 min later (list not due by its 55 min interval) a reminder is pending:
    // the list is refetched first anyway.
    clock = new Date(2026, 11, 14, 12, 10).getTime();
    await visitLectio();
    requested = [];
    const day = await runCycle(deps(), { force: true });
    expect(requested.some((u) => u.includes('OpgaverElev'))).toBe(true);
    expect(day.notifications.map((n) => [n.title, n.category])).toEqual([['Frist om 24 timer', 'deadlines']]);

    // Next cycle: no repeat.
    await advanceToNextRun();
    expect((await runCycle(deps())).notifications).toEqual([]);

    // 1.5 h before: the 2 h reminder.
    clock = new Date(2026, 11, 15, 10, 30).getTime();
    await visitLectio();
    const two = await runCycle(deps(), { force: true });
    expect(two.notifications.map((n) => [n.title, n.priority])).toEqual([['Frist om 2 timer', 2]]);
  });

  test('handed in since the last fetch → no reminder', async () => {
    world.assignments = [{ id: '50', title: 'Essay', hold: '1x DA', deadline: '15/12-2026 12:00', status: 'Venter' }];
    clock = new Date(2026, 11, 14, 11, 28).getTime();
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    world.assignments[0].status = 'Afleveret';
    clock = new Date(2026, 11, 14, 12, 10).getTime();
    await visitLectio();
    expect((await runCycle(deps(), { force: true })).notifications).toEqual([]);
  });

  test('hand-in answered: Elevnote appears → "Svar fra læreren"', async () => {
    world.assignments = [{ id: '60', title: 'Rapport', hold: '1x FY', deadline: '01/12-2026 12:00', status: 'Afleveret', awaiting: 'Lærer' }];
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    world.assignments[0].note = 'Fin rapport, se kommentarer';
    clock += TIMING.sourceIntervalMs.assignments;
    await visitLectio();
    clock += 2 * MIN;
    const result = await runCycle(deps());
    expect(result.notifications.map((n) => [n.title, n.message, n.category])).toEqual([
      ['Svar fra læreren', '1x FY · Rapport', 'answered'],
    ]);
  });

  test('a cancelled lesson back on the schedule notifies under its own toggle', async () => {
    world.lessons[1].cancelled = true;
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    world.lessons[1].cancelled = false;
    await advanceToNextRun();
    const result = await runCycle(deps());
    expect(result.notifications.map((n) => [n.title, n.category])).toEqual([['Ikke længere aflyst: 1x DA · tirsdag 15/12', 'reinstated']]);
  });

  test('v2 settings with schedule changes off keep reinstated lessons off too', async () => {
    world.lessons[1].cancelled = true;
    await enable({ categories: { changed: false } } as Partial<NotifySettings>);
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    world.lessons[1].cancelled = false;
    await advanceToNextRun();
    expect((await runCycle(deps())).notifications).toEqual([]);
  });

  test('homework digest: off by default; when on, once per lesson from 17:00, later additions alone', async () => {
    world.lessons = [
      { id: '1', date: '2026-12-15', start: '08:10', end: '09:40', hold: '1x MA', homework: ['Opg. 3'] },
      { id: '2', date: '2026-12-15', start: '10:00', end: '11:30', hold: '1x DA' },
    ];
    clock = new Date(2026, 11, 14, 18, 0).getTime();
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    expect((await runCycle(deps())).notifications).toEqual([]); // default off

    await enable({ categories: { homework: true } } as Partial<NotifySettings>);
    await advanceToNextRun();
    const digest = await runCycle(deps());
    expect(digest.notifications.map((n) => [n.title, n.message, n.category])).toEqual([
      ['Lektie til i morgen · tirsdag 15/12', '1x MA: Opg. 3', 'homework'],
    ]);

    await advanceToNextRun();
    expect((await runCycle(deps())).notifications).toEqual([]);

    world.lessons[1].homework = ['Læs novellen'];
    await advanceToNextRun();
    expect((await runCycle(deps())).notifications.map((n) => n.message)).toEqual(['1x DA: Læs novellen']);
  });

  test('new absence: silent baseline, then one notification; re-added registrations stay quiet', async () => {
    await enable();
    await visitLectio();
    clock += 2 * MIN;
    expect((await runCycle(deps())).notifications).toEqual([]);

    world.absences.push({ id: '5002', date: '2026-12-14', hold: '1x DA', pct: 50, missing: true });
    clock += TIMING.sourceIntervalMs.absence;
    await visitLectio();
    clock += 2 * MIN;
    const result = await runCycle(deps());
    expect(result.notifications.map((n) => [n.title, n.message, n.category])).toEqual([
      ['Nyt fravær registreret', '1x DA · mandag 14/12 · 2. modul · 50% · Mangler årsag', 'absence'],
    ]);

    // Removed (entered in error) and registered again: no second notification.
    const saved = world.absences.pop()!;
    clock += TIMING.sourceIntervalMs.absence;
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    world.absences.push(saved);
    clock += TIMING.sourceIntervalMs.absence;
    await visitLectio();
    clock += 2 * MIN;
    expect((await runCycle(deps())).notifications).toEqual([]);
  });

  test('absence reuses a fresh chip cache without a request and writes fetched pages back', async () => {
    const writes: number[] = [];
    let cache: { fetchedAt: number; items: import('./types').AbsenceItem[] } | null = null;
    const withCache = (): EngineDeps => ({
      ...deps(),
      absenceCache: {
        read: () => cache,
        write: (_school, _elev, _doc, now) => { writes.push(now); },
      },
    });
    await enable({ types: { schedule: false, messages: false, assignments: false, grades: false, absence: true } });
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(withCache());
    expect(requested).toEqual([`${ORIGIN}/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx`]);
    expect(writes).toHaveLength(1);

    // The schedule page refreshed the chips' cache: no request, still diffed.
    cache = { fetchedAt: clock, items: [
      { key: '5001', date: '2026-12-10', hold: '1x MA', module: '', pct: 100, missing: false },
      { key: '5003', date: '2026-12-14', hold: '1x EN', module: '', pct: 100, missing: false },
    ] };
    requested = [];
    clock += TIMING.sourceIntervalMs.absence + MIN;
    cache.fetchedAt = clock - MIN;
    await visitLectio();
    clock += 2 * MIN;
    const result = await runCycle(withCache());
    expect(requested).toEqual([]);
    expect(result.notifications.map((n) => n.message)).toEqual(['1x EN · mandag 14/12 · 100%']);
  });

  test('no fravær module: quiet back-off, not an error', async () => {
    world.override = (url) => url.includes('fravaer')
      ? { kind: 'ok', html: `${head(world.elevId)}<div id="s_m_HeaderContent_MainTitle">Fravær</div></body></html>` }
      : undefined;
    await enable({ types: { schedule: false, messages: true, assignments: false, grades: false, absence: true } });
    await visitLectio();
    clock += 2 * MIN;
    await runCycle(deps());
    const state = kv.data[STORAGE_KEYS.state] as PollState;
    expect(state.status).toBe('ok');
    expect(state.sourceBackoffUntil?.absence).toBeGreaterThan(clock + 24 * 60 * MIN);
  });
});
