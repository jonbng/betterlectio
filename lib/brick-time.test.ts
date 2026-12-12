import { describe, expect, test } from 'bun:test';
import { brickTimesOnDay, parseBrickTimeRange, parseBrickTimesOnDay } from './brick-time';

describe('parseBrickTimeRange', () => {
  test('same-day forms', () => {
    expect(parseBrickTimeRange('23/2-2026 08:10 til 09:50', '2026-02-23')).toEqual({
      start: { date: '2026-02-23', minutes: 490 },
      end: { date: '2026-02-23', minutes: 590 },
    });
    expect(parseBrickTimeRange('8:10 til 9:50', '2026-02-23')?.end.minutes).toBe(590);
    expect(parseBrickTimeRange('08:10 - 09:50', '2026-02-23')?.start.minutes).toBe(490);
  });

  test('multi-day form', () => {
    expect(parseBrickTimeRange('12/12-2026 08:00 til 14/12-2026 16:00', '2026-12-13')).toEqual({
      start: { date: '2026-12-12', minutes: 480 },
      end: { date: '2026-12-14', minutes: 960 },
    });
    // Across New Year.
    expect(parseBrickTimeRange('31/12-2026 20:00 til 1/1-2027 02:00', '2026-12-31')?.end).toEqual({
      date: '2027-01-01',
      minutes: 120,
    });
  });

  test('undated end before start runs past midnight', () => {
    expect(parseBrickTimeRange('22:00 til 01:00', '2026-03-01')?.end).toEqual({ date: '2026-03-02', minutes: 60 });
  });

  test('rejects impossible values', () => {
    expect(parseBrickTimeRange('31/2-2026 08:00 til 09:00', '2026-02-28')).toBeNull();
    expect(parseBrickTimeRange('25:00 til 26:00', '2026-02-28')).toBeNull();
    expect(parseBrickTimeRange('Hele dagen', '2026-02-28')).toBeNull();
    expect(parseBrickTimeRange('5/5-2026 10:00 til 4/5-2026 09:00', '2026-05-05')).toBeNull();
  });
});

describe('brickTimesOnDay', () => {
  const range = parseBrickTimeRange('12/12-2026 08:00 til 14/12-2026 16:00', '2026-12-12')!;

  test('first day ends at 23:59', () => {
    expect(brickTimesOnDay(range, '2026-12-12')).toEqual({
      startMinutes: 480,
      endMinutes: 1439,
      startTime: '08:00',
      endTime: '23:59',
      coversWholeDay: false,
      multiDay: true,
    });
  });

  test('middle day is covered whole', () => {
    expect(brickTimesOnDay(range, '2026-12-13')).toMatchObject({ startTime: '00:00', endTime: '23:59', coversWholeDay: true });
  });

  test('last day starts at 00:00', () => {
    expect(brickTimesOnDay(range, '2026-12-14')).toMatchObject({ startTime: '00:00', endTime: '16:00', coversWholeDay: false });
  });

  test('days outside the range', () => {
    expect(brickTimesOnDay(range, '2026-12-11')).toBeNull();
    expect(brickTimesOnDay(range, '2026-12-15')).toBeNull();
  });

  test('same-day bricks are unchanged', () => {
    expect(parseBrickTimesOnDay('Matematik\n23/2-2026 08:10 til 09:50\nHold: 1x MA', '2026-02-23')).toEqual({
      startMinutes: 490,
      endMinutes: 590,
      startTime: '08:10',
      endTime: '09:50',
      coversWholeDay: false,
      multiDay: false,
    });
  });

  test('a range ending at midnight belongs to its start day only', () => {
    const r = parseBrickTimeRange('20:00 til 24:00', '2026-03-01')!;
    expect(brickTimesOnDay(r, '2026-03-01')).toMatchObject({ endTime: '23:59', multiDay: false });
    expect(brickTimesOnDay(r, '2026-03-02')).toBeNull();
  });
});
