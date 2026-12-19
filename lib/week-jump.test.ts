import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import {
  addMonthsClamped,
  bareShortcutsEnabled,
  buildMonthGrid,
  buildWeekJumpUrl,
  dateKey,
  isKeyOwnerTarget,
  isOverlayOpen,
  mondayOf,
  mondayOfIsoWeek,
  moveFocusDate,
  parseLectioDayValue,
  resolveDisplayedWeekStart,
  scheduleShortcutFor,
} from './week-jump';

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
const BASE = 'https://www.lectio.dk/lectio/94/SkemaNy.aspx';

describe('buildWeekJumpUrl', () => {
  test('own schedule without week= gets a zero-padded week', () => {
    expect(buildWeekJumpUrl(BASE, d(2026, 3, 4))).toBe(`${BASE}?week=102026`);
    expect(buildWeekJumpUrl(BASE, d(2027, 1, 6))).toBe(`${BASE}?week=012027`);
  });

  test('replaces an existing week and keeps every other parameter in order', () => {
    const href = `${BASE}?type=elev&elevid=12553963485&week=502026`;
    expect(buildWeekJumpUrl(href, d(2026, 12, 16))).toBe(
      `${BASE}?type=elev&elevid=12553963485&week=512026`,
    );
  });

  test("keeps someone else's schedule (teacher, room, hold) and extra params", () => {
    expect(buildWeekJumpUrl(`${BASE}?type=laerer&laererid=4711&week=12026`, d(2026, 5, 20))).toBe(
      `${BASE}?type=laerer&laererid=4711&week=212026`,
    );
    expect(buildWeekJumpUrl(`${BASE}?type=lokale&nosubnav=1&id=RO123&prevurl=forside.aspx`, d(2026, 8, 10))).toBe(
      `${BASE}?type=lokale&nosubnav=1&id=RO123&prevurl=forside.aspx&week=332026`,
    );
  });

  test('uses the ISO week-year around New Year', () => {
    // 29 Dec 2025 is week 1 of 2026; 1 Jan 2027 is week 53 of 2026.
    expect(buildWeekJumpUrl(BASE, d(2025, 12, 29))).toBe(`${BASE}?week=012026`);
    expect(buildWeekJumpUrl(BASE, d(2027, 1, 1))).toBe(`${BASE}?week=532026`);
    expect(buildWeekJumpUrl(BASE, d(2027, 1, 3))).toBe(`${BASE}?week=532026`);
    expect(buildWeekJumpUrl(BASE, d(2027, 1, 4))).toBe(`${BASE}?week=012027`);
  });

  test('every day of a week maps to the same week value', () => {
    const urls = new Set<string>();
    for (let i = 0; i < 7; i++) urls.add(buildWeekJumpUrl(BASE, d(2026, 3, 23 + i)));
    expect([...urls]).toEqual([`${BASE}?week=132026`]);
  });

  test('drops the hash and keeps encoded values intact', () => {
    expect(buildWeekJumpUrl(`${BASE}?name=S%C3%B8ren%20%C3%85&week=12026#top`, d(2026, 2, 2))).toBe(
      `${BASE}?name=S%C3%B8ren+%C3%85&week=062026`,
    );
  });

  test('works across a DST change (last Sunday of March / October)', () => {
    expect(buildWeekJumpUrl(BASE, d(2026, 3, 29))).toBe(`${BASE}?week=132026`);
    expect(buildWeekJumpUrl(BASE, d(2026, 3, 30))).toBe(`${BASE}?week=142026`);
    expect(buildWeekJumpUrl(BASE, d(2026, 10, 25))).toBe(`${BASE}?week=432026`);
  });
});

describe('month grid', () => {
  test('is Monday-first, always 6 rows, with ISO week numbers', () => {
    const rows = buildMonthGrid(2026, 2, d(2026, 3, 18)); // March 2026
    expect(rows).toHaveLength(6);
    expect(rows[0].days[0].key).toBe('2026-02-23'); // Monday before 1 March (a Sunday)
    expect(rows[0].days.map((c) => c.date.getDay())).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(rows.map((r) => r.week)).toEqual([9, 10, 11, 12, 13, 14]);
    expect(rows[0].days[6]).toMatchObject({ key: '2026-03-01', inMonth: true });
    expect(rows[0].days[5].inMonth).toBe(false);
    const today = rows.flatMap((r) => r.days).filter((c) => c.isToday);
    expect(today.map((c) => c.key)).toEqual(['2026-03-18']);
  });

  test('January rows carry the previous ISO week-year', () => {
    const rows = buildMonthGrid(2027, 0);
    expect(rows[0]).toMatchObject({ week: 53, weekYear: 2026 });
    expect(rows[0].days[0].key).toBe('2026-12-28');
    expect(rows[1]).toMatchObject({ week: 1, weekYear: 2027 });
  });

  test('a month starting on Monday starts on the 1st', () => {
    const rows = buildMonthGrid(2026, 5); // June 2026 starts on a Monday
    expect(rows[0].days[0].key).toBe('2026-06-01');
    expect(rows[0].week).toBe(23);
  });

  test('February in a leap year', () => {
    const rows = buildMonthGrid(2028, 1);
    const inMonth = rows.flatMap((r) => r.days).filter((c) => c.inMonth);
    expect(inMonth).toHaveLength(29);
    expect(inMonth.at(-1)!.key).toBe('2028-02-29');
  });
});

describe('dates', () => {
  test('mondayOf and mondayOfIsoWeek', () => {
    expect(dateKey(mondayOf(d(2026, 12, 20)))).toBe('2026-12-14'); // Sunday
    expect(dateKey(mondayOf(d(2026, 12, 14)))).toBe('2026-12-14');
    expect(dateKey(mondayOfIsoWeek(1, 2026))).toBe('2025-12-29');
    expect(dateKey(mondayOfIsoWeek(53, 2026))).toBe('2026-12-28');
    expect(dateKey(mondayOfIsoWeek(14, 2026))).toBe('2026-03-30');
  });

  test('addMonthsClamped clamps to the month length', () => {
    expect(dateKey(addMonthsClamped(d(2026, 1, 31), 1))).toBe('2026-02-28');
    expect(dateKey(addMonthsClamped(d(2028, 3, 31), -1))).toBe('2028-02-29');
    expect(dateKey(addMonthsClamped(d(2026, 12, 15), 1))).toBe('2027-01-15');
  });

  test("parseLectioDayValue reads the picker's d/M-yyyy value", () => {
    expect(dateKey(parseLectioDayValue('14/12-2026')!)).toBe('2026-12-14');
    expect(dateKey(parseLectioDayValue(' 5/1-2027 ')!)).toBe('2027-01-05');
    expect(parseLectioDayValue('31/2-2026')).toBeNull();
    expect(parseLectioDayValue('Uge 51')).toBeNull();
    expect(parseLectioDayValue(null)).toBeNull();
  });

  test('resolveDisplayedWeekStart prefers the picker, then week=, then today', () => {
    const today = d(2026, 12, 19);
    expect(dateKey(resolveDisplayedWeekStart({ pickerDay: '16/12-2026', href: `${BASE}?week=012027`, today }))).toBe('2026-12-14');
    expect(dateKey(resolveDisplayedWeekStart({ pickerDay: '', href: `${BASE}?week=012027`, today }))).toBe('2027-01-04');
    expect(dateKey(resolveDisplayedWeekStart({ href: `${BASE}?week=xx`, today }))).toBe('2026-12-14');
    expect(dateKey(resolveDisplayedWeekStart({ href: 'not a url', today }))).toBe('2026-12-14');
  });
});

describe('keyboard movement in the grid', () => {
  const from = d(2026, 1, 31); // Saturday
  test('arrows, Home/End, PageUp/PageDown (+Shift = year)', () => {
    expect(dateKey(moveFocusDate(from, 'ArrowLeft')!)).toBe('2026-01-30');
    expect(dateKey(moveFocusDate(from, 'ArrowRight')!)).toBe('2026-02-01');
    expect(dateKey(moveFocusDate(from, 'ArrowUp')!)).toBe('2026-01-24');
    expect(dateKey(moveFocusDate(from, 'ArrowDown')!)).toBe('2026-02-07');
    expect(dateKey(moveFocusDate(from, 'Home')!)).toBe('2026-01-26');
    expect(dateKey(moveFocusDate(from, 'End')!)).toBe('2026-02-01');
    expect(dateKey(moveFocusDate(from, 'PageDown')!)).toBe('2026-02-28');
    expect(dateKey(moveFocusDate(from, 'PageUp')!)).toBe('2025-12-31');
    expect(dateKey(moveFocusDate(from, 'PageDown', true)!)).toBe('2027-01-31');
    expect(moveFocusDate(from, 'Enter')).toBeNull();
  });
});

describe('schedule shortcuts', () => {
  const on = { enabled: true, typing: false, overlayOpen: false };
  test('← / → / T map to prev / next / today', () => {
    expect(scheduleShortcutFor({ key: 'ArrowLeft' }, on)).toBe('prev');
    expect(scheduleShortcutFor({ key: 'ArrowRight' }, on)).toBe('next');
    expect(scheduleShortcutFor({ key: 't' }, on)).toBe('today');
    expect(scheduleShortcutFor({ key: 'T' }, on)).toBe('today');
    expect(scheduleShortcutFor({ key: 'ArrowUp' }, on)).toBeNull();
    expect(scheduleShortcutFor({ key: 'b' }, on)).toBeNull();
  });

  test('ignored with modifiers, repeats, IME, handled events', () => {
    for (const mod of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey'] as const) {
      expect(scheduleShortcutFor({ key: 'ArrowLeft', [mod]: true }, on)).toBeNull();
    }
    expect(scheduleShortcutFor({ key: 'ArrowLeft', repeat: true }, on)).toBeNull();
    expect(scheduleShortcutFor({ key: 't', isComposing: true }, on)).toBeNull();
    expect(scheduleShortcutFor({ key: 'ArrowRight', defaultPrevented: true }, on)).toBeNull();
  });

  test('ignored while typing, with a dialog open, or when switched off', () => {
    expect(scheduleShortcutFor({ key: 'ArrowLeft' }, { ...on, typing: true })).toBeNull();
    expect(scheduleShortcutFor({ key: 'ArrowLeft' }, { ...on, overlayOpen: true })).toBeNull();
    expect(scheduleShortcutFor({ key: 'ArrowLeft' }, { ...on, enabled: false })).toBeNull();
  });

  test('the setting is read defensively (missing = on)', () => {
    expect(bareShortcutsEnabled(undefined)).toBe(true);
    expect(bareShortcutsEnabled({})).toBe(true);
    expect(bareShortcutsEnabled({ behavior: {} })).toBe(true);
    expect(bareShortcutsEnabled({ behavior: { keyboardShortcuts: true } })).toBe(true);
    expect(bareShortcutsEnabled({ behavior: { keyboardShortcuts: false } })).toBe(false);
  });
});

describe('typing targets and overlays', () => {
  const { document } = parseHTML(`<!doctype html><html><body>
    <input id="text"><input id="search" type="search"><input id="radio" type="radio">
    <input id="checkbox" type="checkbox"><button id="btn">x</button><textarea id="ta"></textarea>
    <select id="sel"><option>a</option></select>
    <div contenteditable="true"><p id="ce">x</p></div>
    <div role="tablist"><button id="tab">t</button></div>
    <div role="dialog" aria-modal="false"><button id="card">c</button></div>
    <a id="link" href="#">l</a>
  </body></html>`);
  const el = (id: string) => document.getElementById(id) as unknown as Element;

  test('text fields, selects, contenteditable and arrow-key widgets own the keys', () => {
    for (const id of ['text', 'search', 'radio', 'ta', 'sel', 'ce', 'tab', 'card']) {
      expect([id, isKeyOwnerTarget(el(id))]).toEqual([id, true]);
    }
  });

  test('buttons, checkboxes, links and the page body do not', () => {
    for (const id of ['checkbox', 'btn', 'link']) {
      expect([id, isKeyOwnerTarget(el(id))]).toEqual([id, false]);
    }
    expect(isKeyOwnerTarget(document.body as unknown as Element)).toBe(false);
    expect(isKeyOwnerTarget(null)).toBe(false);
  });

  test('modal dialogs and opted-in popovers block; hidden/inert ones and plain cards do not', () => {
    const page = (body: string) => parseHTML(`<!doctype html><html><body>${body}</body></html>`).document as unknown as Document;
    expect(isOverlayOpen(page('<div role="dialog" aria-modal="false">card</div>'))).toBe(false);
    expect(isOverlayOpen(page('<div role="dialog" aria-modal="true">x</div>'))).toBe(true);
    expect(isOverlayOpen(page('<div data-bl-shortcut-block role="dialog">picker</div>'))).toBe(true);
    expect(isOverlayOpen(page('<div role="menu">m</div>'))).toBe(true);
    expect(isOverlayOpen(page('<div inert><div role="dialog" aria-modal="true">x</div></div>'))).toBe(false);
    expect(isOverlayOpen(page('<div aria-hidden="true" role="dialog" aria-modal="true">x</div>'))).toBe(false);
  });
});
