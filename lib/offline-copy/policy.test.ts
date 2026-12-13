import { describe, expect, test } from 'bun:test';
import { classifyInstantUrl } from '@/lib/instant-nav/routes';
import {
  OFFLINE_RETENTION_MS,
  formatSavedAt,
  isCacheableScheduleWeek,
  isLectioUnavailableDocument,
  isUnavailableFetch,
  isUsableLastGood,
  isoWeekKeyFromDate,
  isoWeekKeyOffset,
  offlineBannerText,
  offlineKillKey,
  offlineRouteKeys,
  shouldWipeForOwner,
  type DocumentSignals,
} from './policy';

const ctx = { origin: 'https://www.lectio.dk', schoolId: '94', ownStudentId: '111' };
const route = (path: string) => classifyInstantUrl(`https://www.lectio.dk/lectio/94/${path}`, ctx);

const errorDoc: DocumentSignals = {
  status: null,
  hasMasterHeader: false,
  hasPasswordField: false,
  isLoginPath: false,
  loginHtml: false,
  text: '',
};

describe('retention', () => {
  test('usable up to 7 days, never from the future', () => {
    const now = Date.UTC(2026, 11, 12, 12);
    expect(isUsableLastGood(now - 1000, now)).toBe(true);
    expect(isUsableLastGood(now - OFFLINE_RETENTION_MS, now)).toBe(true);
    expect(isUsableLastGood(now - OFFLINE_RETENTION_MS - 1, now)).toBe(false);
    expect(isUsableLastGood(now + 60_000, now)).toBe(false);
    expect(isUsableLastGood(Number.NaN, now)).toBe(false);
  });
});

describe('isLectioUnavailableDocument', () => {
  test('5xx without master header is unavailable', () => {
    expect(isLectioUnavailableDocument({ ...errorDoc, status: 503 })).toBe(true);
    expect(isLectioUnavailableDocument({ ...errorDoc, status: 500 })).toBe(true);
  });

  test('error/maintenance wording without a status is unavailable', () => {
    expect(isLectioUnavailableDocument({ ...errorDoc, text: 'Service Unavailable' })).toBe(true);
    expect(isLectioUnavailableDocument({ ...errorDoc, text: 'Der opstod en ukendt fejl' })).toBe(true);
    expect(isLectioUnavailableDocument({ ...errorDoc, text: 'Lectio er lukket for vedligehold' })).toBe(true);
  });

  test('never covers a login page', () => {
    expect(isLectioUnavailableDocument({ ...errorDoc, status: 503, isLoginPath: true })).toBe(false);
    expect(isLectioUnavailableDocument({ ...errorDoc, status: 503, hasPasswordField: true })).toBe(false);
    expect(isLectioUnavailableDocument({ ...errorDoc, status: 503, loginHtml: true })).toBe(false);
  });

  test('a real Lectio page is shown as is, even with an error', () => {
    expect(isLectioUnavailableDocument({ ...errorDoc, status: 500, hasMasterHeader: true })).toBe(false);
    expect(isLectioUnavailableDocument({ ...errorDoc, hasMasterHeader: true, text: 'Der opstod en fejl' })).toBe(false);
  });

  test('4xx and unknown blank pages are not treated as Lectio being down', () => {
    expect(isLectioUnavailableDocument({ ...errorDoc, status: 404, text: 'Server error' })).toBe(false);
    expect(isLectioUnavailableDocument({ ...errorDoc, status: 200, text: 'Udskriv' })).toBe(false);
  });
});

describe('isUnavailableFetch', () => {
  test('network errors/timeouts and 5xx only', () => {
    expect(isUnavailableFetch({ networkError: true })).toBe(true);
    expect(isUnavailableFetch({ networkError: false, status: 502 })).toBe(true);
    expect(isUnavailableFetch({ networkError: false, status: 200 })).toBe(false);
    expect(isUnavailableFetch({ networkError: false, status: 403 })).toBe(false);
    expect(isUnavailableFetch({ networkError: false, status: null })).toBe(false);
  });
});

describe('offlineRouteKeys', () => {
  const now = new Date(2026, 11, 9, 10); // Wednesday, week 50

  test('key pages share one copy regardless of own elevid/prevurl', () => {
    const a = offlineRouteKeys(route('material_lektieoversigt.aspx?elevid=111'), now);
    const b = offlineRouteKeys(route('material_lektieoversigt.aspx'), now);
    expect(a).toHaveLength(1);
    expect(a[0].key).toBe(b[0].key);
    expect(a[0].page).toBe('lektier');
  });

  test('both fravær tabs are separate copies', () => {
    const oversigt = offlineRouteKeys(route('subnav/fravaerelev.aspx'), now)[0];
    const aarsager = offlineRouteKeys(route('subnav/fravaerelev_fravaersaarsager.aspx'), now)[0];
    expect(oversigt.key).not.toBe(aarsager.key);
  });

  test('other students, other schools, forside and unknown pages get nothing', () => {
    expect(offlineRouteKeys(route('grades/grade_report.aspx?elevid=222'), now)).toEqual([]);
    expect(offlineRouteKeys(classifyInstantUrl('https://www.lectio.dk/lectio/95/OpgaverElev.aspx', ctx), now)).toEqual([]);
    expect(offlineRouteKeys(route('forside.aspx'), now)).toEqual([]);
    expect(offlineRouteKeys(route('login.aspx'), now)).toEqual([]);
    expect(offlineRouteKeys(route('beskeder2.aspx'), now)).toEqual([]);
    expect(offlineRouteKeys(null, now)).toEqual([]);
  });

  test('schedule is keyed by ISO week; no week param = this week', () => {
    const bare = offlineRouteKeys(route('SkemaNy.aspx'), now);
    const explicit = offlineRouteKeys(route('SkemaNy.aspx?week=502026'), now);
    expect(bare).toHaveLength(1);
    expect(bare[0].key).toBe(explicit[0].key);
    expect(bare[0].key).toContain('2026-W50');
    expect(bare[0].page).toBe('skema');
  });

  test('weekend without week param also tries next week', () => {
    const saturday = new Date(2026, 11, 12, 10);
    const keys = offlineRouteKeys(route('SkemaNy.aspx'), saturday);
    expect(keys.map((k) => k.key.split('|').pop())).toEqual(['2026-W50', '2026-W51']);
  });

  test("someone else's schedule and invalid weeks get nothing", () => {
    expect(offlineRouteKeys(route('SkemaNy.aspx?type=laerer&laererid=5'), now)).toEqual([]);
    expect(offlineRouteKeys(route('SkemaNy.aspx?week=992026'), now)).toEqual([]);
  });
});

describe('schedule weeks', () => {
  test('only this and next week are cacheable, across New Year', () => {
    const now = new Date(2026, 11, 30, 9); // Wednesday, ISO week 53 of 2026
    expect(isCacheableScheduleWeek(isoWeekKeyOffset(now, 0), now)).toBe(true);
    expect(isCacheableScheduleWeek(isoWeekKeyOffset(now, 1), now)).toBe(true);
    expect(isoWeekKeyOffset(now, 1)).toBe('2027-W01');
    expect(isCacheableScheduleWeek(isoWeekKeyOffset(now, -1), now)).toBe(false);
    expect(isCacheableScheduleWeek(isoWeekKeyOffset(now, 2), now)).toBe(false);
  });

  test('week key from a day column', () => {
    expect(isoWeekKeyFromDate('2026-12-07')).toBe('2026-W50');
    expect(isoWeekKeyFromDate('2027-01-04')).toBe('2027-W01');
    expect(isoWeekKeyFromDate('nope')).toBeNull();
  });
});

describe('owner', () => {
  test('wipe only when another owner is stored', () => {
    expect(shouldWipeForOwner(null, '94:111')).toBe(false);
    expect(shouldWipeForOwner('94:111', '94:111')).toBe(false);
    expect(shouldWipeForOwner('94:222', '94:111')).toBe(true);
    expect(shouldWipeForOwner('95:111', '94:111')).toBe(true);
  });
});

describe('kill switch keys', () => {
  test('schedule uses the schedule key', () => {
    expect(offlineKillKey('skema')).toBe('schedule');
    expect(offlineKillKey('karakterer')).toBe('karakterer');
  });
});

describe('banner text', () => {
  const now = new Date(2026, 11, 12, 9, 30).getTime();

  test('relative day labels', () => {
    expect(formatSavedAt(new Date(2026, 11, 12, 8, 5).getTime(), now)).toBe('i dag 08:05');
    expect(formatSavedAt(new Date(2026, 11, 11, 14, 5).getTime(), now)).toBe('i går 14:05');
    expect(formatSavedAt(new Date(2026, 11, 8, 14, 5).getTime(), now)).toBe('tirsdag 14:05');
    expect(formatSavedAt(new Date(2026, 11, 3, 14, 5).getTime(), now)).toBe('3. dec. 14:05');
    expect(formatSavedAt(new Date(2026, 11, 11, 14, 5).getTime(), now, 'en')).toBe('yesterday 14:05');
  });

  test('always says it is saved data and why', () => {
    const yesterday = new Date(2026, 11, 11, 14, 5).getTime();
    expect(offlineBannerText('unavailable', yesterday, now).title)
      .toBe('Viser gemt data fra i går 14:05 – Lectio svarer ikke lige nu');
    expect(offlineBannerText('offline', yesterday, now).title)
      .toBe('Viser gemt data fra i går 14:05 – du er offline');
    expect(offlineBannerText('offline', yesterday, now).detail).toContain('Handlinger virker ikke');
  });
});
