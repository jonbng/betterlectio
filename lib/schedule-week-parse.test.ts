import { describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import {
  assignWeekKeys,
  baseLessonKey,
  parseFetchedWeek,
  parseLessonTooltip,
  parseScheduleWeek,
  resolveLessonKey,
  ScheduleParseError,
} from './schedule-week-parse';

const attr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\n/g, '&#10;');

function brick(opts: { cls?: string; brikid?: string; href?: string; tooltip: string }) {
  return `<a class="s2skemabrik s2bgbox s2brik ${opts.cls ?? ''}" ${opts.brikid !== undefined ? `data-brikid="${opts.brikid}"` : ''}
    href="${opts.href ?? '/lectio/94/aktivitet/aktivitetforside2.aspx?absid=1&amp;elevid=123'}"
    data-tooltip="${attr(opts.tooltip)}"></a>`;
}

function week(dayCells: string[], infoCells: string[] = []) {
  const dates = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'];
  return `<html><head><meta name="msapplication-starturl" content="/lectio/94/forside.aspx?elevid=123"></head><body>
  <table class="s2skema"><tbody>
    <tr><td></td>${dates.map((_, i) => `<td class="s2infoHeader">${infoCells[i] ?? ''}</td>`).join('')}</tr>
    <tr><td></td>${dates.map((d, i) => `<td data-date="${d}">${dayCells[i] ?? ''}</td>`).join('')}</tr>
  </tbody></table></body></html>`;
}

const doc = (html: string) => parseHTML(html).document as unknown as Document;

describe('parseLessonTooltip (iOS parity)', () => {
  test('prefers a numeric hold as title and extracts fields', () => {
    const parsed = parseLessonTooltip([
      'Ændret!',
      'Matematik',
      '14/12-2026 08:10 til 09:40',
      'Hold: 1x MA',
      'Lærer: Anne Bo (AB)',
      'Lokale: 12',
      'Note:',
      'Husk lommeregner',
      'Lektier:',
      '- Læs s. 10',
      '- Opgave 3',
      'Øvrigt indhold:',
      'Slides',
    ].join('\n'));
    expect(parsed).toEqual({
      title: '1x MA',
      startTime: '08:10',
      endTime: '09:40',
      teacher: 'Anne Bo (AB)',
      room: '12',
      notes: 'Husk lommeregner',
      homework: '- Læs s. 10\n- Opgave 3',
      isAllDay: false,
      spanStartDate: null,
    });
  });

  test('falls back to activity title for non-numeric holds', () => {
    const parsed = parseLessonTooltip('Fællestime\n15/12-2026 10:00 til 11:00\nHold: Alle 1.g\nLokaler: Aula, 12');
    expect(parsed.title).toBe('Fællestime');
    expect(parsed.room).toBe('Aula, 12');
  });

  test('all-day entries have no times', () => {
    const parsed = parseLessonTooltip('Studietur\n16/12-2026 Hele dagen\nHold: 2x');
    expect(parsed.isAllDay).toBe(true);
    expect(parsed.startTime).toBe('');
    expect(parsed.endTime).toBe('');
  });

  test('multi-day times are clamped to the column day (iOS brickTimes parity)', () => {
    const tip = 'Studietur\n14/12-2026 08:00 til 16/12-2026 16:00\nHold: 2x';
    expect(parseLessonTooltip(tip, '2026-12-14')).toMatchObject({ startTime: '08:00', endTime: '23:59', isAllDay: false });
    expect(parseLessonTooltip(tip, '2026-12-15')).toMatchObject({ startTime: '', endTime: '', isAllDay: true });
    expect(parseLessonTooltip(tip, '2026-12-16')).toMatchObject({ startTime: '00:00', endTime: '16:00', isAllDay: false });
  });

  test('same-day times are unchanged with a column date', () => {
    const parsed = parseLessonTooltip('Matematik\n14/12-2026 8:10 til 9:50\nHold: 1x MA', '2026-12-14');
    expect(parsed.startTime).toBe('08:10');
    expect(parsed.endTime).toBe('09:50');
  });
});

describe('resolveLessonKey', () => {
  test('brikid, then absid, then aftaleid', () => {
    expect(resolveLessonKey('ABS9', '/x?absid=1')).toBe('ABS9');
    expect(resolveLessonKey('', '/x?absid=42&elevid=1')).toBe('ABS42');
    expect(resolveLessonKey(null, '/privat_aftale.aspx?aftaleid=7')).toBe('AFT7');
    expect(resolveLessonKey(null, '/x')).toBeNull();
  });
});

describe('parseScheduleWeek', () => {
  test('parses timed, cancelled, changed and all-day entries', async () => {
    const lessons = await parseScheduleWeek(doc(week(
      [
        brick({ brikid: 'ABS1', tooltip: '14/12-2026 08:10 til 09:40\nHold: 1x MA\nLærer: AB\nLokale: 12' }),
        brick({ brikid: 'ABS2', cls: 's2cancelled', tooltip: 'Aflyst!\n15/12-2026 10:00 til 11:30\nHold: 1x DA' }),
        brick({ brikid: 'ABS3', cls: 's2changed', tooltip: 'Ændret!\n16/12-2026 12:00 til 13:30\nHold: 1x EN\nLokale: 7' }),
      ],
      ['', '', '', '<a class="s2skemabrik" href="#" data-tooltip="Juleafslutning&#10;17/12-2026 Hele dagen"></a>'],
    )), '123');

    // Page order: the all-day info row sits above the grid.
    expect(lessons.map((l) => [l.lesson_key.slice(0, 4), l.lesson_date, l.start_time, l.status, l.title])).toEqual([
      ['ADb', '2026-12-17', '', 'normal', 'Juleafslutning'].map((v, i) => (i === 0 ? expect.stringMatching(/^AD/) : v)),
      ['ABS1', '2026-12-14', '08:10', 'normal', '1x MA'],
      ['ABS2', '2026-12-15', '10:00', 'cancelled', '1x DA'],
      ['ABS3', '2026-12-16', '12:00', 'changed', '1x EN'],
    ].map((row) => row as unknown[]));
    const allDay = lessons[0];
    expect(allDay.lesson_key).toMatch(/^AD[0-9a-f]{32}$/);
    expect(allDay.end_time).toBe('');
  });

  test('content-based keys are deterministic', async () => {
    const html = week([], ['<a class="s2skemabrik" data-tooltip="Tur&#10;14/12-2026 Hele dagen"></a>']);
    const a = await parseScheduleWeek(doc(html), '123');
    const b = await parseScheduleWeek(doc(html), '123');
    expect(a[0].lesson_key).toBe(b[0].lesson_key);
  });

  test('an empty (holiday) week is valid and returns no lessons', async () => {
    expect(await parseScheduleWeek(doc(week([])), '123')).toEqual([]);
  });

  test('refuses another student, login pages and malformed tables', async () => {
    await expect(parseScheduleWeek(doc(week([])), '999')).rejects.toBeInstanceOf(ScheduleParseError);
    await expect(parseScheduleWeek(doc('<html><body><a href="?elevid=123">login</a></body></html>'), '123'))
      .rejects.toThrow('schedule_table_missing');
    await expect(parseScheduleWeek(doc('<html><body><a href="?elevid=123"></a><table class="s2skema"><tr><td data-date="2026-12-14"></td></tr></table></body></html>'), '123'))
      .rejects.toThrow('schedule_day_shape_invalid');
  });

  test('skips bricks without times and dedupes keys', async () => {
    const lessons = await parseScheduleWeek(doc(week([
      brick({ brikid: 'ABS1', tooltip: '14/12-2026 08:10 til 09:40\nHold: 1x MA' })
        + brick({ brikid: 'ABS1', tooltip: '14/12-2026 08:10 til 09:40\nHold: 1x MA' })
        + brick({ brikid: 'ABS5', tooltip: 'Hold: 1x MA' }),
    ])), '123');
    expect(lessons.map((l) => l.lesson_key)).toEqual(['ABS1']);
  });

  test('a multi-day brick gets one row per day, clipped, with unique keys', async () => {
    const tip = 'Studietur\n14/12-2026 08:00 til 16/12-2026 16:00\nHold: 2x';
    const lessons = await parseScheduleWeek(doc(week([
      brick({ brikid: 'ABS7', tooltip: tip }),
      brick({ brikid: 'ABS7', tooltip: tip }),
      brick({ brikid: 'ABS7', tooltip: tip }),
    ])), '123');
    expect(lessons.map((l) => [l.lesson_key, l.lesson_date, l.start_time, l.end_time])).toEqual([
      ['ABS7', '2026-12-14', '08:00', '23:59'],
      ['ABS7@2026-12-15', '2026-12-15', '', ''],
      ['ABS7@2026-12-16', '2026-12-16', '00:00', '16:00'],
    ]);
    // sync_student_week rejects a payload with a repeated key.
    expect(new Set(lessons.map((l) => l.lesson_key)).size).toBe(lessons.length);
    expect(lessons.map((l) => baseLessonKey(l.lesson_key))).toEqual(['ABS7', 'ABS7', 'ABS7']);
  });

  test('a brick that started last week keeps its plain key out of this week', async () => {
    const tip = 'Lejrskole\n11/12-2026 08:00 til 15/12-2026 12:00\nHold: 2x';
    const lessons = await parseScheduleWeek(doc(week([
      brick({ brikid: 'ABS8', tooltip: tip }),
      brick({ brikid: 'ABS8', tooltip: tip }),
    ])), '123');
    expect(lessons.map((l) => [l.lesson_key, l.lesson_date, l.start_time, l.end_time])).toEqual([
      ['ABS8@2026-12-14', '2026-12-14', '', ''],
      ['ABS8@2026-12-15', '2026-12-15', '00:00', '12:00'],
    ]);
  });
});

describe('assignWeekKeys', () => {
  const row = (key: string, date: string, spanStartDate: string | null = null) => ({
    lesson: {
      lesson_key: key, lesson_date: date, start_time: '', end_time: '', title: 't',
      teacher: null, room: null, status: 'normal' as const, notes: null, homework: null,
    },
    spanStartDate,
  });

  test('single-day lessons keep their keys', () => {
    expect(assignWeekKeys([row('A', '2026-12-14', '2026-12-14'), row('B', '2026-12-15')]).map((l) => l.lesson_key))
      .toEqual(['A', 'B']);
  });

  test('repeated all-day chips without a range: earliest day keeps the key, regardless of order', () => {
    expect(assignWeekKeys([row('C', '2026-12-16'), row('C', '2026-12-15')]).map((l) => l.lesson_key))
      .toEqual(['C@2026-12-16', 'C']);
  });

  test('baseLessonKey only strips a trailing @date', () => {
    expect(baseLessonKey('ABS1@2026-12-15')).toBe('ABS1');
    expect(baseLessonKey('ABS1')).toBe('ABS1');
    expect(baseLessonKey('AD@x')).toBe('AD@x');
  });
});

describe('parseFetchedWeek (calendar sync school-year guard)', () => {
  const withYear = (html: string, selected: number) => html.replace(
    '<body>',
    `<body><select name="s$m$ChooseTerm$term" id="s_m_ChooseTerm_term" class="yearselect"><option${selected === 2026 ? ' selected="selected"' : ''} value="2026">2026/27</option><option${selected === 2025 ? ' selected="selected"' : ''} value="2025">2025/26</option></select>`,
  );
  const lesson = brick({ brikid: 'ABS1', tooltip: '14/12-2026 08:10 til 09:40\nHold: 1x MA' });
  const now = new Date(2026, 11, 12);
  const requested = new Date(2026, 11, 16); // inside W51 (14–18 Dec)

  test('current year + requested week → ok', async () => {
    const result = await parseFetchedWeek(doc(withYear(week([lesson]), 2026)), '123', requested, now);
    expect(result.kind).toBe('ok');
    expect(result.kind === 'ok' && result.lessons).toHaveLength(1);
  });

  test('another school year selected → other-year, never lessons (even an empty week)', async () => {
    expect(await parseFetchedWeek(doc(withYear(week([]), 2025)), '123', requested, now))
      .toEqual({ kind: 'other-year', selected: 2025, current: 2026 });
  });

  test('Lectio answered with a different week → wrong-week', async () => {
    expect(await parseFetchedWeek(doc(withYear(week([lesson]), 2026)), '123', new Date(2027, 0, 5), now))
      .toEqual({ kind: 'wrong-week' });
  });

  test('identity guard still throws', async () => {
    await expect(parseFetchedWeek(doc(withYear(week([]), 2026)), '999', requested, now)).rejects.toBeInstanceOf(ScheduleParseError);
  });
});
