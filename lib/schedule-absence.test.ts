import { beforeEach, describe, expect, test } from 'bun:test';
import { DOMParser, parseHTML } from 'linkedom';
import { parseFravaersaarsager } from './fravaer-parse';
import {
  MAX_AGE_MS,
  REFRESH_AFTER_MS,
  brickActivityId,
  buildAbsenceIndex,
  decorateAbsenceBricks,
  entriesFromParsed,
  formatPct,
  getCachedScheduleAbsence,
  isFravaersaarsagerDocument,
  isScheduleAbsenceRefreshDue,
  matchBrick,
  saveScheduleAbsence,
  toFravaerRecord,
  tooltipWhen,
  type AbsenceChipLabels,
  type ScheduleAbsenceEntry,
} from './schedule-absence';

// Synthetic markup in the live 2026-12 shape (fraværsårsager GV + SkemaNy
// bricks). Names, rooms and ids are invented.

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  writable: true,
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  },
});
Object.defineProperty(globalThis, 'DOMParser', { configurable: true, writable: true, value: DOMParser });

const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/\n/g, '&#10;');

function absenceBrick(absid: string, tooltip: string, hold = '1x AB', holdId = 'HE111') {
  return `<a href='/lectio/1/aktivitet/aktivitetforside2.aspx?absid=${absid}&amp;prevurl=subnav%2ffravaerelev_fravaersaarsager.aspx' class='s2skemabrik s2normal s2brik' data-brikid='ABS${absid}' data-tooltip='${attr(tooltip)}'>
<div class='s2skemabrikcontent OnlyDesktop'>ma 8/12 3. modul - <span data-lectiocontextcard='${holdId}'>${hold}</span> • <span data-lectiocontextcard='T222'>XY</span> • 12</div></a>`;
}

function editLink(id: string) {
  return `<a href='/lectio/1/fravaer_aarsag.aspx?id=${id}&amp;atype=aa'>Rediger</a>`;
}

function aarsagerPage(rows: { missing: string[]; all: string[] }) {
  return `<html><body><div id="s_m_HeaderContent_MainTitle">Eleven Test - Fravær</div>
  <table id="s_m_Content_Content_FatabMissingAarsagerGV">
    <tr><th>Uge</th><th>Aktivitet</th><th>Fravær</th><th>Bemærkning</th><th></th></tr>
    ${rows.missing.join('\n')}
  </table>
  <table id="s_m_Content_Content_FatabAbsenceFravaerGV">
    <tr><th>Uge</th><th>Aktivitet</th><th>Fravær</th><th>Registreret</th><th>Bemærkning</th><th>Fraværsårsag</th><th></th></tr>
    ${rows.all.join('\n')}
  </table></body></html>`;
}

const T1 = 'Ændret!\n8/12-2026 12:25 til 14:05\nHold: 1x AB\nLærer: Lærer Lærersen (XY)\nLokale: 12';
const T2 = '9/12-2026 08:10 til 09:50\nHold: 1x CD\nLærer: Lærer Lærersen (XY)';
const T3 = '10/12-2026 10:05 til 10:50\nHold: 1x EF\nLærer: Lærer Lærersen (XY)';

function parsedFixture() {
  const b1 = absenceBrick('1001', T1, '1x AB', 'HE111');
  const b2 = absenceBrick('1002', T2, '1x CD', 'HE222');
  const b3 = absenceBrick('1003', T3, '1x EF', 'HE333');
  const html = aarsagerPage({
    missing: [`<tr><td>50</td><td>${b2}</td><td>Fravær 50%</td><td></td><td>${editLink('9002')}</td></tr>`],
    all: [
      `<tr><td>50</td><td>${b1}</td><td>Fravær 100%</td><td>8/12-2026 XY</td><td></td><td>Syg<br/>Feber</td><td>${editLink('9001')}</td></tr>`,
      `<tr><td>50</td><td>${b2}</td><td>Fravær 50%</td><td>9/12-2026 XY</td><td></td><td></td><td>${editLink('9002')}</td></tr>`,
      `<tr><td>50</td><td>${b3}</td><td>Godskrevet 100%</td><td>10/12-2026 XY</td><td></td><td>Ekskursion</td><td>${editLink('9003')}</td></tr>`,
    ],
  });
  const doc = parseHTML(html).document as unknown as Document;
  return { doc, parsed: parseFravaersaarsager(doc) };
}

/** A SkemaNy-style brick (after or without enhancement). */
function scheduleBrick(opts: { absid?: string; tooltip: string; hold?: string; holdId?: string; enhanced?: boolean; narrow?: boolean }) {
  const href = opts.absid ? ` href="/lectio/1/aktivitet/aktivitetforside2.aspx?absid=${opts.absid}"` : '';
  const brikId = opts.absid ? ` data-brikid="ABS${opts.absid}"` : '';
  const hold = `<span data-lectiocontextcard="${opts.holdId ?? 'HE111'}" title="${opts.hold ?? '1x AB'}">Matematik</span>`;
  const inner = opts.enhanced
    ? `<div class="s2skemabrikInnerContainer il-enhanced"><div class="il-brick-header"><span class="il-brick-subject">${hold}</span></div></div>`
    : `<div class="s2skemabrikInnerContainer"><div class="s2skemabrikcontent">${hold}</div></div>`;
  return `<a class="s2skemabrik s2bgbox s2normal s2brik${opts.narrow ? ' il-narrow' : ''}"${href}${brikId} data-tooltip="${attr(opts.tooltip)}">${inner}</a>`;
}

function scheduleDoc(bricks: string[]) {
  return parseHTML(`<html><body><div id="il-original-content"><table class="s2skema"><tr><td data-date="2026-12-08"><div class="s2skemabrikcontainer">${bricks.join('')}</div></td></tr></table></div></body></html>`).document as unknown as Document;
}

const labels: AbsenceChipLabels = {
  absent: (pct) => `Fravær ${pct}`,
  missing: 'Mangler årsag',
  credited: 'Godskrevet',
  title: (e) => `title:${e.absid}`,
};

beforeEach(() => store.clear());

describe('pure helpers', () => {
  test('reads the activity id from data-brikid or the href', () => {
    const doc = scheduleDoc([
      scheduleBrick({ absid: '42', tooltip: T1 }),
      '<a class="s2skemabrik s2bgbox" href="/lectio/1/aktivitet/aktivitetforside2.aspx?absid=77&amp;prevurl=x"></a>',
    ]);
    const bricks = doc.querySelectorAll('a.s2skemabrik');
    expect(brickActivityId(bricks[0])).toBe('42');
    expect(brickActivityId(bricks[1])).toBe('77');
  });

  test('reads date and start from tooltips with a title/Ændret line first', () => {
    expect(tooltipWhen(T1)).toEqual({ dateISO: '2026-12-08', start: '12:25' });
    expect(tooltipWhen('Prøve\n3/2-2027 8:10 til 9:50')).toEqual({ dateISO: '2027-02-03', start: '08:10' });
    expect(tooltipWhen('3/2-2027 Hele dagen')).toEqual({ dateISO: '', start: '' });
  });

  test('formats percentages the Danish way', () => {
    expect(formatPct(100)).toBe('100%');
    expect(formatPct(50)).toBe('50%');
    expect(formatPct(33.333)).toBe('33,3%');
  });
});

describe('entriesFromParsed', () => {
  test('keeps missing-reason rows flagged, slims the brick html and keeps the edit url', () => {
    const { parsed } = parsedFixture();
    const entries = entriesFromParsed(parsed);
    expect(entries).toHaveLength(3);
    const byId = Object.fromEntries(entries.map((e) => [e.absid, e]));
    expect(byId['1002'].missing).toBe(true);
    expect(byId['1002'].fravaerPct).toBe(50);
    expect(byId['1001']).toMatchObject({ missing: false, aarsag: 'Syg', note: 'Feber', start: '12:25', holdId: 'HE111', dateISO: '2026-12-08' });
    expect(byId['1003'].fravaerType).toBe('godskrevet');
    expect('activityBrikHtml' in byId['1001']).toBe(false);
    expect(byId['1001'].editUrl).toContain('fravaer_aarsag.aspx?id=9001');
    expect(toFravaerRecord(byId['1001']).activityBrikHtml).toBe('');
  });

  test('isFravaersaarsagerDocument requires the records table', () => {
    const { doc } = parsedFixture();
    expect(isFravaersaarsagerDocument(doc)).toBe(true);
    const other = parseHTML('<html><body><div id="s_m_HeaderContent_MainTitle">Forside</div></body></html>').document as unknown as Document;
    expect(isFravaersaarsagerDocument(other)).toBe(false);
  });
});

describe('matchBrick', () => {
  const entries = () => entriesFromParsed(parsedFixture().parsed);

  test('matches by activity id first', () => {
    const index = buildAbsenceIndex(entries());
    const doc = scheduleDoc([scheduleBrick({ absid: '1001', tooltip: T1, hold: 'zz', holdId: 'HE999' })]);
    expect(matchBrick(doc.querySelector('a')!, index)?.absid).toBe('1001');
  });

  test('falls back to date + hold + start for bricks without an id', () => {
    const index = buildAbsenceIndex(entries());
    const byCode = scheduleDoc([scheduleBrick({ tooltip: T2, hold: '1x CD', holdId: 'HE000' })]);
    expect(matchBrick(byCode.querySelector('a')!, index)?.absid).toBe('1002');
    const byContextId = scheduleDoc([scheduleBrick({ tooltip: T2, hold: 'renamed', holdId: 'HE222' })]);
    expect(matchBrick(byContextId.querySelector('a')!, index)?.absid).toBe('1002');
  });

  test('does not match another lesson of the same hold that day', () => {
    const index = buildAbsenceIndex(entries());
    const laterLesson = scheduleDoc([scheduleBrick({ tooltip: '9/12-2026 12:25 til 14:05', hold: '1x CD', holdId: 'HE222' })]);
    expect(matchBrick(laterLesson.querySelector('a')!, index)).toBeNull();
    const otherActivity = scheduleDoc([scheduleBrick({ absid: '5555', tooltip: T2, hold: '1x CD', holdId: 'HE222' })]);
    expect(matchBrick(otherActivity.querySelector('a')!, index)).toBeNull();
  });

  test('a lesson with two registrations shows the missing one', () => {
    const base = entries().find((e) => e.absid === '1001')!;
    const index = buildAbsenceIndex([
      { ...base, missing: false, fravaerPct: 50, editUrl: 'a' },
      { ...base, missing: true, fravaerPct: 50, editUrl: 'b' },
    ]);
    const doc = scheduleDoc([scheduleBrick({ absid: '1001', tooltip: T1 })]);
    expect(matchBrick(doc.querySelector('a')!, index)?.editUrl).toBe('b');
  });
});

describe('decorateAbsenceBricks', () => {
  test('adds one chip per matching brick, in the enhanced header, and is idempotent', () => {
    const entries = entriesFromParsed(parsedFixture().parsed);
    const doc = scheduleDoc([
      scheduleBrick({ absid: '1001', tooltip: T1, enhanced: true }),
      scheduleBrick({ absid: '1002', tooltip: T2, hold: '1x CD', holdId: 'HE222' }),
      scheduleBrick({ absid: '1003', tooltip: T3, hold: '1x EF', holdId: 'HE333', narrow: true }),
      scheduleBrick({ absid: '2000', tooltip: T1 }),
    ]);
    const root = doc.getElementById('il-original-content')!;
    expect(decorateAbsenceBricks(root, entries, labels)).toBe(3);
    expect(decorateAbsenceBricks(root, entries, labels)).toBe(3);
    const chips = Array.from(root.querySelectorAll('[data-bl-absence-chip]'));
    expect(chips).toHaveLength(3);

    const [absent, missing, credited] = chips;
    expect(absent.parentElement?.className).toBe('il-brick-header');
    expect(absent.className).toContain('il-absence-chip--absent');
    expect(absent.querySelector('.il-absence-chip-text')?.textContent).toBe('Fravær 100%');
    expect(absent.getAttribute('role')).toBe('button');
    expect(absent.hasAttribute('data-no-activity-modal')).toBe(true);
    expect(missing.className).toContain('il-absence-chip--missing');
    expect(missing.querySelector('.il-absence-chip-text')?.textContent).toBe('Mangler årsag');
    expect(missing.querySelector('.il-absence-chip-short')?.textContent).toBe('50%');
    expect(credited.className).toContain('il-absence-chip--credited');
    expect(root.querySelectorAll('.il-absent')).toHaveLength(3);
    expect(root.querySelectorAll('.il-absent-missing')).toHaveLength(1);
  });

  test('clicking a chip opens the editor and never the activity', () => {
    const entries = entriesFromParsed(parsedFixture().parsed);
    const doc = scheduleDoc([scheduleBrick({ absid: '1002', tooltip: T2, hold: '1x CD', holdId: 'HE222' })]);
    const root = doc.getElementById('il-original-content')!;
    const opened: ScheduleAbsenceEntry[] = [];
    let brickClicks = 0;
    root.querySelector('a')!.addEventListener('click', () => { brickClicks++; });
    decorateAbsenceBricks(root, entries, labels, (entry) => opened.push(entry));
    const chip = root.querySelector('[data-bl-absence-chip]')!;
    const event = new (doc.defaultView as unknown as typeof globalThis).Event('click', { bubbles: true, cancelable: true });
    chip.dispatchEvent(event);
    expect(opened.map((e) => e.absid)).toEqual(['1002']);
    expect(event.defaultPrevented).toBe(true);
    expect(brickClicks).toBe(0);
  });

  test('no entries clears earlier chips', () => {
    const entries = entriesFromParsed(parsedFixture().parsed);
    const doc = scheduleDoc([scheduleBrick({ absid: '1001', tooltip: T1 })]);
    const root = doc.getElementById('il-original-content')!;
    decorateAbsenceBricks(root, entries, labels);
    expect(decorateAbsenceBricks(root, [], labels)).toBe(0);
    expect(root.querySelector('[data-bl-absence-chip]')).toBeNull();
    expect(root.querySelector('.il-absent')).toBeNull();
  });
});

describe('cache', () => {
  test('is scoped by school and student, expires, and schedules refreshes', () => {
    const { parsed } = parsedFixture();
    const t0 = 1_800_000_000_000;
    expect(isScheduleAbsenceRefreshDue('1', '7', t0)).toBe(true);
    saveScheduleAbsence('1', '7', parsed, t0);
    expect(getCachedScheduleAbsence('1', '7', t0)?.length).toBe(3);
    expect(getCachedScheduleAbsence('1', '8', t0)).toBeNull();
    expect(getCachedScheduleAbsence('2', '7', t0)).toBeNull();
    expect(isScheduleAbsenceRefreshDue('1', '7', t0 + REFRESH_AFTER_MS - 1)).toBe(false);
    expect(isScheduleAbsenceRefreshDue('1', '7', t0 + REFRESH_AFTER_MS)).toBe(true);
    expect(getCachedScheduleAbsence('1', '7', t0 + MAX_AGE_MS + 1)).toBeNull();
  });

  test('ignores corrupt cache rows', () => {
    store.set('bl-schedule-absence-v1:1:7', '{"v":2}');
    expect(getCachedScheduleAbsence('1', '7')).toBeNull();
    store.set('bl-schedule-absence-v1:1:7', 'not json');
    expect(getCachedScheduleAbsence('1', '7')).toBeNull();
  });
});
