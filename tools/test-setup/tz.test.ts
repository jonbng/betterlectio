// T20: the suite runs in a pinned zone (bunfig.toml preloads ./tz.ts), so
// date logic gives the same answer on every machine.
import { describe, expect, test } from 'bun:test';

const wanted = process.env.BL_TEST_TZ?.trim() || 'Europe/Copenhagen';

describe('test time zone', () => {
  test('Date and Intl both use the pinned zone', () => {
    expect(process.env.TZ).toBe(wanted);
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(wanted);
  });

  test.skipIf(wanted !== 'Europe/Copenhagen')('Copenhagen offsets, including the DST switch', () => {
    expect(new Date(2026, 0, 15, 12).getTimezoneOffset()).toBe(-60);
    expect(new Date(2026, 6, 15, 12).getTimezoneOffset()).toBe(-120);
    // 29 March 2026 02:00 local does not exist; the clock jumps to 03:00.
    expect(new Date(2026, 2, 29, 1, 59).getTimezoneOffset()).toBe(-60);
    expect(new Date(2026, 2, 29, 3, 0).getTimezoneOffset()).toBe(-120);
  });
});
