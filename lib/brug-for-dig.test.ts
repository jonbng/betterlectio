import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOMParser } from 'linkedom';
import { findNextSchoolDay } from '@/lib/tonight/dates';
import {
  ABSENCE_SUMMARY_THRESHOLD,
  absenceLessonsFromCache,
  BRUG_FOR_DIG_GROUPS,
  buildAbsenceItems,
  buildBrugForDig,
  buildDeadlineItems,
  buildHomeworkItems,
  deadlineGroup,
  homeworkGroup,
  rankBrugForDig,
  readAbsenceIsland,
  resolveMissingAbsence,
  showsDate,
  upcomingGroup,
  type AbsenceLesson,
  type AbsenceSource,
  type BrugForDigItem,
  type DeadlineCandidate,
  type HomeworkCandidate,
} from './brug-for-dig';

// Tuesday 15 December 2026, 10:00 local time.
const TUESDAY = new Date(2026, 11, 15, 10, 0);
// Friday 11 December 2026, 18:00.
const FRIDAY_EVENING = new Date(2026, 11, 11, 18, 0);

const FALLBACK = '/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx';

function at(y: number, m: number, d: number, h = 0, min = 0) {
  return new Date(y, m - 1, d, h, min);
}

function deadline(title: string, id: number, when: Date, extra: Partial<DeadlineCandidate> = {}): DeadlineCandidate {
  return {
    title,
    url: `/lectio/94/ElevAflevering.aspx?elevid=1&exerciseid=${id}`,
    hold: '1x MA',
    deadline: when,
    deadlineText: '',
    ...extra,
  };
}

function homework(key: string, when: Date, extra: Partial<HomeworkCandidate> = {}): HomeworkCandidate {
  return {
    key,
    hold: '1x DA',
    text: `Læs ${key}`,
    activityUrl: `/lectio/94/aktivitet/aktivitetforside2.aspx?absid=${key}`,
    lessonAt: when,
    done: false,
    ...extra,
  };
}

function lesson(key: string, dateISO: string, start = '08:15', hold = '1x FY'): AbsenceLesson {
  return { key, dateISO, start, hold, module: '1. modul', editUrl: `/lectio/94/fravaer_aarsag.aspx?id=${key}` };
}

function absence(partial: Partial<AbsenceSource>): AbsenceSource {
  return { island: { kind: 'absent' }, cached: null, pageLoadedAt: 1_000, fallbackHref: FALLBACK, ...partial };
}

const keys = (items: BrugForDigItem[]) => items.map((i) => i.key);
const groups = (items: BrugForDigItem[]) => items.map((i) => i.group);

describe('group order', () => {
  test('Mangler årsag → Overskredet → I dag → I morgen → Denne uge → Næste uge → Senere', () => {
    expect([...BRUG_FOR_DIG_GROUPS]).toEqual(['missingReason', 'overdue', 'today', 'tomorrow', 'thisWeek', 'nextWeek', 'later']);

    const items = buildBrugForDig({
      now: TUESDAY,
      nextSchoolDay: findNextSchoolDay(TUESDAY),
      absence: absence({ cached: { fetchedAt: 500, missing: [lesson('a1', '2026-12-10')] } }),
      deadlines: [[
        deadline('Later this week', 5, at(2026, 12, 18, 23, 59)),
        deadline('Tomorrow', 4, at(2026, 12, 16, 12, 0)),
        deadline('Due today', 3, at(2026, 12, 15, 23, 59)),
        deadline('Overdue', 2, at(2026, 12, 14, 23, 59)),
      ]],
      homework: [homework('101', at(2026, 12, 16, 8, 15))],
    });
    expect(groups(items)).toEqual(['missingReason', 'overdue', 'today', 'tomorrow', 'tomorrow', 'thisWeek']);
    // Homework at 08:15 comes before the 12:00 deadline in the same group.
    expect(items[3].kind).toBe('homework');
    expect(items[4].kind).toBe('assignment');
  });

  test('ties inside a group go by due time, then absence → assignment → homework, then title', () => {
    const same = at(2026, 12, 16, 8, 15);
    const items: BrugForDigItem[] = [
      { kind: 'homework', key: 'h', group: 'tomorrow', at: same, hold: '', title: 'A', activityUrl: '' },
      { kind: 'assignment', key: 'b', group: 'tomorrow', at: same, hold: '', title: 'B', url: '', deadlineText: '', missing: false },
      { kind: 'assignment', key: 'a', group: 'tomorrow', at: same, hold: '', title: 'Å', url: '', deadlineText: '', missing: false },
      { kind: 'assignment', key: 'early', group: 'tomorrow', at: at(2026, 12, 16, 8, 0), hold: '', title: 'Z', url: '', deadlineText: '', missing: false },
      { kind: 'assignment', key: 'nodate', group: 'tomorrow', at: null, hold: '', title: 'A', url: '', deadlineText: '', missing: false },
    ];
    // Danish collation: Å after B.
    expect(keys(rankBrugForDig(items))).toEqual(['early', 'b', 'a', 'h', 'nodate']);
  });

  test('overdue work ranks oldest first', () => {
    const items = buildDeadlineItems([[
      deadline('Yesterday', 1, at(2026, 12, 14, 12, 0)),
      deadline('Last week', 2, at(2026, 12, 8, 12, 0)),
    ]], { now: TUESDAY });
    expect(rankBrugForDig(items).map((i) => (i as { title: string }).title)).toEqual(['Last week', 'Yesterday']);
  });
});

describe('deadlines', () => {
  test('grouping by calendar day', () => {
    expect(deadlineGroup(at(2026, 12, 15, 9, 59), TUESDAY)).toBe('overdue');
    expect(deadlineGroup(at(2026, 12, 15, 23, 59), TUESDAY)).toBe('today');
    expect(deadlineGroup(at(2026, 12, 16, 0, 1), TUESDAY)).toBe('tomorrow');
    expect(deadlineGroup(at(2026, 12, 18, 16, 0), TUESDAY)).toBe('thisWeek');
    expect(deadlineGroup(at(2026, 12, 20, 23, 59), TUESDAY)).toBe('thisWeek');
    // Next Monday/Tuesday belong to next week, never "Denne uge".
    expect(deadlineGroup(at(2026, 12, 21, 8, 0), TUESDAY)).toBe('nextWeek');
    expect(deadlineGroup(at(2026, 12, 22, 23, 59), TUESDAY)).toBe('nextWeek');
    expect(deadlineGroup(at(2026, 12, 23, 8, 0), TUESDAY)).toBeNull();
  });

  test('Friday 18/12: next Friday is next week, not "Denne uge"', () => {
    const friday = at(2026, 12, 18, 18, 0);
    expect(deadlineGroup(at(2026, 12, 19, 12, 0), friday)).toBe('tomorrow');
    expect(deadlineGroup(at(2026, 12, 20, 23, 59), friday)).toBe('thisWeek');
    expect(deadlineGroup(at(2026, 12, 21, 10, 5), friday)).toBe('nextWeek');
    expect(deadlineGroup(at(2026, 12, 25, 16, 0), friday)).toBe('nextWeek');
    expect(deadlineGroup(at(2026, 12, 26, 9, 0), friday)).toBeNull();
  });

  test('weekend: nothing after Sunday is "Denne uge"', () => {
    const saturday = at(2026, 12, 19, 11, 0);
    expect(deadlineGroup(at(2026, 12, 20, 12, 0), saturday)).toBe('tomorrow');
    expect(deadlineGroup(at(2026, 12, 21, 12, 0), saturday)).toBe('nextWeek');
    const sunday = at(2026, 12, 20, 11, 0);
    expect(deadlineGroup(at(2026, 12, 20, 23, 59), sunday)).toBe('today');
    expect(deadlineGroup(at(2026, 12, 21, 12, 0), sunday)).toBe('tomorrow');
    expect(deadlineGroup(at(2026, 12, 22, 12, 0), sunday)).toBe('nextWeek');
    expect(deadlineGroup(at(2026, 12, 27, 12, 0), sunday)).toBe('nextWeek');
  });

  test('handed-in work is dropped from every source; mangler anywhere marks it missing', () => {
    const island = [deadline('Rapport', 1, at(2026, 12, 16, 12)), deadline('Essay', 2, at(2026, 12, 17, 12))];
    const cache = [
      deadline('Rapport', 1, at(2026, 12, 16, 12), { status: 'afleveret' }),
      deadline('Gammel', 3, at(2026, 12, 10, 12), { status: 'mangler', studentTime: '2' }),
    ];
    const items = buildDeadlineItems([island, cache], { now: TUESDAY, submittedIds: new Set(['2']) });
    expect(keys(items)).toEqual(['opgave:3']);
    expect(items[0]).toMatchObject({ group: 'overdue', missing: true });
  });

  test('ignored and too-old overdue work is dropped', () => {
    const items = buildDeadlineItems([[
      deadline('Ignored', 1, at(2026, 12, 14, 12)),
      deadline('Ancient', 2, at(2026, 9, 1, 12), { status: 'mangler', studentTime: '3' }),
      deadline('Zero-time, 8 days', 3, at(2026, 12, 7, 9), { status: 'mangler', studentTime: '0' }),
      deadline('Zero-time, 2 days', 4, at(2026, 12, 13, 12), { status: 'mangler', studentTime: '0,0' }),
    ]], { now: TUESDAY, ignoredIds: new Set(['1']) });
    expect(keys(items)).toEqual(['opgave:4']);
  });

  test('the first source wins for the data, duplicates merge', () => {
    const items = buildDeadlineItems([
      [deadline('Fra forsiden', 7, at(2026, 12, 16, 12))],
      [deadline('Fra cachen', 7, at(2026, 12, 16, 12), { status: 'venter' })],
    ], { now: TUESDAY });
    expect(items).toHaveLength(1);
    expect((items[0] as { title: string }).title).toBe('Fra forsiden');
  });

  test('invalid dates are skipped', () => {
    expect(buildDeadlineItems([[deadline('Broken', 1, new Date('nope'))]], { now: TUESDAY })).toEqual([]);
  });
});

describe('homework for the next school day', () => {
  test('Friday evening targets Monday, not the weekend', () => {
    const next = findNextSchoolDay(FRIDAY_EVENING);
    expect(next).toEqual(at(2026, 12, 14));
    const items = buildHomeworkItems([
      homework('mon', at(2026, 12, 14, 8, 15)),
      homework('tue', at(2026, 12, 15, 8, 15)),
      homework('fri', at(2026, 12, 11, 8, 15)),
    ], { now: FRIDAY_EVENING, nextSchoolDay: next });
    expect(keys(items)).toEqual(['homework:mon']);
    // Monday is next week: the chip must not say "Denne uge".
    expect(items[0].group).toBe('nextWeek');
  });

  test('a weekday evening targets tomorrow; ticked homework is left out', () => {
    const next = findNextSchoolDay(TUESDAY);
    const items = buildHomeworkItems([
      homework('a', at(2026, 12, 16, 8, 15)),
      homework('b', at(2026, 12, 16, 10, 0), { done: true }),
      homework('a', at(2026, 12, 16, 8, 15)),
    ], { now: TUESDAY, nextSchoolDay: next });
    expect(keys(items)).toEqual(['homework:a']);
    expect(items[0].group).toBe('tomorrow');
  });

  test('after midnight the same day is still the target and shows as today', () => {
    const night = at(2026, 12, 16, 1, 30);
    const next = findNextSchoolDay(night);
    const items = buildHomeworkItems([homework('a', at(2026, 12, 16, 8, 15))], { now: night, nextSchoolDay: next });
    expect(items[0].group).toBe('today');
  });

  test('a public holiday is skipped (Kristi himmelfart, Thursday 14 May 2026)', () => {
    const wednesday = at(2026, 5, 13, 18);
    const next = findNextSchoolDay(wednesday);
    expect(next).toEqual(at(2026, 5, 15));
    const items = buildHomeworkItems([
      homework('thu', at(2026, 5, 14, 8, 15)),
      homework('fri', at(2026, 5, 15, 8, 15)),
    ], { now: wednesday, nextSchoolDay: next });
    expect(keys(items)).toEqual(['homework:fri']);
    expect(items[0].group).toBe('thisWeek');
  });

  test('after a holiday the next school day can be weeks away: "Senere"', () => {
    const lastDay = at(2026, 12, 18, 18, 0);
    expect(homeworkGroup(at(2027, 1, 4, 8, 15), lastDay)).toBe('later');
  });
});

describe('week buckets', () => {
  test('Denne uge ends on the coming Sunday, whatever weekday it is', () => {
    // Monday 14/12 … Sunday 20/12 2026.
    for (let d = 14; d <= 20; d += 1) {
      const now = at(2026, 12, d, 12, 0);
      expect(upcomingGroup(at(2026, 12, 20, 23, 0), now)).not.toBe('nextWeek');
      expect(upcomingGroup(at(2026, 12, 21, 8, 0), now)).not.toBe('thisWeek');
      expect(upcomingGroup(at(2026, 12, 27, 23, 0), now)).not.toBe('later');
      expect(upcomingGroup(at(2026, 12, 28, 8, 0), now)).not.toBe('nextWeek');
    }
  });

  test('only next-week and later rows spell out the date', () => {
    expect(showsDate('thisWeek')).toBe(false);
    expect(showsDate('tomorrow')).toBe(false);
    expect(showsDate('nextWeek')).toBe(true);
    expect(showsDate('later')).toBe(true);
  });
});

describe('missing absence causes', () => {
  test('island says missing and the cache knows which lessons', () => {
    const src = absence({
      island: { kind: 'missing', text: 'Lektioner mangler fraværsårsag', href: '/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx' },
      cached: { fetchedAt: 500, missing: [lesson('1', '2026-12-09'), lesson('2', '2026-12-08', '10:00', '1x KE')] },
    });
    const items = buildAbsenceItems(src);
    expect(items.map((i) => i.kind === 'absence' && i.variant)).toEqual(['lesson', 'lesson']);
    expect(keys(rankBrugForDig(items))).toEqual(['absence:2', 'absence:1']);
  });

  test('island says missing but no cache: one generic row with Lectio\'s wording and link', () => {
    const items = buildAbsenceItems(absence({
      island: { kind: 'missing', text: 'Lektioner mangler fraværsårsag', href: '/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx?x=1' },
    }));
    expect(items).toEqual([{
      kind: 'absence', variant: 'generic', key: 'absence:generic', group: 'missingReason', at: null, hold: '',
      count: 0, text: 'Lektioner mangler fraværsårsag', href: '/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx?x=1',
    }]);
  });

  test('island is clear: an older cache is not trusted', () => {
    expect(resolveMissingAbsence(absence({ island: { kind: 'clear' }, cached: { fetchedAt: 500, missing: [lesson('1', '2026-12-09')] } }))).toEqual([]);
  });

  test('no island on this school: the cached parse is used', () => {
    expect(resolveMissingAbsence(absence({ cached: { fetchedAt: 500, missing: [lesson('1', '2026-12-09')] } }))).toHaveLength(1);
    expect(resolveMissingAbsence(absence({}))).toEqual([]);
  });

  test('a cache written after the page loaded (reason just saved) beats the island', () => {
    expect(resolveMissingAbsence(absence({
      island: { kind: 'missing', text: 'x', href: '' },
      cached: { fetchedAt: 2_000, missing: [] },
    }))).toEqual([]);
  });

  test(`${ABSENCE_SUMMARY_THRESHOLD}+ lessons collapse into one row`, () => {
    const items = buildAbsenceItems(absence({
      cached: {
        fetchedAt: 500,
        missing: [lesson('1', '2026-12-09', '08:15', '1x FY'), lesson('2', '2026-12-03', '10:00', '1x KE'), lesson('3', '2026-12-10', '08:15', '1x FY'), lesson('3', '2026-12-10', '08:15', '1x FY')],
      },
    }));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ variant: 'summary', count: 3, hold: '1x FY, 1x KE', href: FALLBACK });
    expect(items[0].at).toEqual(at(2026, 12, 3, 10, 0));
  });
});

describe('cached Fraværsårsager rows', () => {
  test('only missing-reason rows become lessons, keyed by the edit link', () => {
    const lessons = absenceLessonsFromCache([
      { absid: '11', editUrl: '/lectio/94/fravaer_aarsag.aspx?id=1', dateISO: '2026-12-09', start: '08:15', hold: '1x FY', module: '1. modul', missing: true },
      { absid: '12', editUrl: '/lectio/94/fravaer_aarsag.aspx?id=2', dateISO: '2026-12-10', start: '10:00', hold: '1x KE', module: '2. modul', missing: false },
      { absid: '13', editUrl: '', dateISO: '2026-12-11', start: '', hold: '1x DA', module: '', missing: true },
    ]);
    expect(lessons.map((l) => l.key)).toEqual(['/lectio/94/fravaer_aarsag.aspx?id=1', '13']);
    expect(lessons[0]).toMatchObject({ dateISO: '2026-12-09', start: '08:15', hold: '1x FY', module: '1. modul' });
  });

  test('a cached row without a time still ranks by its date', () => {
    const items = buildAbsenceItems(absence({
      cached: { fetchedAt: 500, missing: absenceLessonsFromCache([{ absid: '9', editUrl: 'e9', dateISO: '2026-12-02', start: '', hold: '1x MA', module: '', missing: true }]) },
    }));
    expect(items[0].at).toEqual(at(2026, 12, 2));
  });
});

describe('reading the forside island', () => {
  const corpus = join(import.meta.dir, '..', 'test-corpus', 'fixtures', 'forside');
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html') as unknown as Document;

  test('corpus page with the Registreringer island', () => {
    const doc = parse(readFileSync(join(corpus, '24.092-real.html'), 'utf8'));
    const state = readAbsenceIsland(doc);
    expect(state.kind).toBe('missing');
    if (state.kind === 'missing') {
      expect(state.text).toBe('Lektioner mangler fraværsårsag');
      expect(state.href).toContain('fravaerelev_fravaersaarsager.aspx');
    }
  });

  test('corpus page without the island', () => {
    const doc = parse(readFileSync(join(corpus, '24.031-real.html'), 'utf8'));
    expect(readAbsenceIsland(doc)).toEqual({ kind: 'absent' });
  });

  test('island without the row is clear; menu links never count', () => {
    const doc = parse(`<html><body>
      <a href="/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx">Lektioner mangler fraværsårsag</a>
      <div id="s_m_Content_Content_RegistreringerIsland_pa" class="islandContent">
        <table class="dashboard"><tr><td class="infoCol"><a href="/lectio/94/spoergeskema/spoergeskemaliste.aspx">Spørgeskema</a></td></tr></table>
      </div></body></html>`);
    expect(readAbsenceIsland(doc)).toEqual({ kind: 'clear' });
  });
});

describe('everything together', () => {
  test('empty input → empty list', () => {
    expect(buildBrugForDig({ now: TUESDAY, nextSchoolDay: findNextSchoolDay(TUESDAY), absence: null, deadlines: [], homework: [] })).toEqual([]);
  });
});
