import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  allowedConsoleError,
  allowedHost,
  elevIdFromFixture,
  fillTemplate,
  formatTable,
  hostMatches,
  injectViewState,
  isFullPage,
  isLectioHost,
  isWriteMethod,
  normaliseRouteKey,
  planRuns,
  postbackTarget,
  resolveRoute,
  stubResponse,
  weekParamFromFixture,
} from './lib.mjs';

const HERE = import.meta.dir;
const CORPUS = path.resolve(HERE, '..', '..', 'test-corpus');
const config = JSON.parse(readFileSync(path.join(HERE, 'routes.json'), 'utf8'));
const allow = JSON.parse(readFileSync(path.join(HERE, 'allowlist.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(path.join(CORPUS, 'manifest.json'), 'utf8'));

describe('route keys', () => {
  test('lowercase path, query sorted by key', () => {
    expect(normaliseRouteKey('https://www.lectio.dk/lectio/999/SkemaNy.aspx?week=512026&type=elev&elevid=1'))
      .toBe('/lectio/999/skemany.aspx?elevid=1&type=elev&week=512026');
    expect(normaliseRouteKey('/lectio/999/Forside.aspx')).toBe('/lectio/999/forside.aspx');
  });

  test('values keep their case', () => {
    expect(normaliseRouteKey('/x.aspx?B=Hej&a=X')).toBe('/x.aspx?a=X&b=Hej');
  });

  test('exact key wins, else the path without the query', () => {
    const routes = {
      '/lectio/999/SkemaNy.aspx': 'week.html',
      '/lectio/999/skemany.aspx?week=522026': 'next.html',
    };
    expect(resolveRoute(routes, 'https://www.lectio.dk/lectio/999/SkemaNy.aspx?week=522026')).toEqual({ fixture: 'next.html', key: '/lectio/999/skemany.aspx?week=522026', exact: true });
    expect(resolveRoute(routes, 'https://www.lectio.dk/lectio/999/skemany.aspx?week=012027&elevid=5')?.fixture).toBe('week.html');
    expect(resolveRoute(routes, 'https://www.lectio.dk/lectio/999/forside.aspx')).toBeNull();
  });
});

describe('request classes', () => {
  test('writes', () => {
    expect(isWriteMethod('POST')).toBe(true);
    expect(isWriteMethod('put')).toBe(true);
    expect(isWriteMethod('DELETE')).toBe(true);
    expect(isWriteMethod('GET')).toBe(false);
    expect(isWriteMethod('HEAD')).toBe(false);
  });

  test('lectio hosts', () => {
    expect(isLectioHost('www.lectio.dk')).toBe(true);
    expect(isLectioHost('lectio.dk')).toBe(true);
    expect(isLectioHost('evil-lectio.dk')).toBe(false);
    expect(isLectioHost('lectio.dk.example.com')).toBe(false);
  });

  test('host allowlist with wildcard', () => {
    expect(hostMatches('abc.supabase.co', '*.supabase.co')).toBe(true);
    expect(hostMatches('supabase.co', '*.supabase.co')).toBe(false);
    expect(hostMatches('evilsupabase.co', '*.supabase.co')).toBe(false);
    expect(allowedHost('eu.i.posthog.com', allow.foreignHosts)?.reason).toBeTruthy();
    expect(allowedHost('us.i.posthog.com', allow.foreignHosts)).toBeNull();
  });

  test('postback target from urlencoded and multipart bodies', () => {
    expect(postbackTarget('__EVENTTARGET=s%24m%24Content%24Content%24CurrentExerciseFilterCB&__VIEWSTATE=x', 'application/x-www-form-urlencoded'))
      .toBe('s$m$Content$Content$CurrentExerciseFilterCB');
    const multipart = '--b\r\nContent-Disposition: form-data; name="__EVENTTARGET"\r\n\r\ns$m$x\r\n--b--\r\n';
    expect(postbackTarget(multipart, 'multipart/form-data; boundary=b')).toBe('s$m$x');
    expect(postbackTarget('', '')).toBeNull();
    expect(postbackTarget('a=1', 'application/x-www-form-urlencoded')).toBeNull();
  });
});

describe('stub responses', () => {
  test('assets get an empty 200, data requests a 404', () => {
    expect(stubResponse('script', '/lectio/content/lectio.bundle.js')).toMatchObject({ kind: 'stub', status: 200 });
    expect(stubResponse('other', '/lectio/WebResource.axd')).toMatchObject({ kind: 'stub', status: 200 });
    expect(stubResponse('stylesheet', '/x.css').contentType).toContain('text/css');
    expect(stubResponse('image', '/lectio/999/GetImage.aspx').contentType).toBe('image/png');
    expect(stubResponse('fetch', '/lectio/999/FindSkema.aspx')).toMatchObject({ kind: 'unmapped', status: 404 });
    expect(stubResponse('document', '/lectio/999/ukendt.aspx')).toMatchObject({ kind: 'unmapped', status: 404 });
  });
});

describe('console allowlist', () => {
  test('every entry has a reason', () => {
    for (const entry of [...allow.foreignHosts, ...allow.consoleErrors]) expect(entry.reason?.length).toBeGreaterThan(20);
  });

  test('blocked foreign hosts are benign, a blocked lectio.dk resource is not', () => {
    const text = 'Failed to load resource: net::ERR_BLOCKED_BY_CLIENT';
    expect(allowedConsoleError({ text, url: 'https://fonts.googleapis.com/css2?family=Geist' }, allow.consoleErrors)).not.toBeNull();
    expect(allowedConsoleError({ text, url: 'https://www.lectio.dk/lectio/999/forside.aspx' }, allow.consoleErrors)).toBeNull();
  });

  test('a real script error is never allowlisted', () => {
    expect(allowedConsoleError({ text: 'pageerror: TypeError: x is undefined', url: '' }, allow.consoleErrors)).toBeNull();
    expect(allowedConsoleError({ text: '[BetterLectio] Failed to render', url: 'chrome-extension://id/content.js' }, allow.consoleErrors)).toBeNull();
  });
});

describe('__VIEWSTATE sentinel', () => {
  test('fills the empty input the anonymizer left', () => {
    const html = '<form id="aspnetForm"><input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value=""></form>';
    const out = injectViewState(html, 'S1');
    expect(out.injected).toBe(true);
    expect(out.html).toContain('name="__VIEWSTATE" id="__VIEWSTATE" value="S1"');
  });

  test('does not touch look-alike fields', () => {
    const html = '<input name="__VIEWSTATEX" value=""><input name="__VIEWSTATE" value="">';
    const out = injectViewState(html, 'S2').html;
    expect(out).toContain('name="__VIEWSTATEX" value=""');
    expect(out).toContain('name="__VIEWSTATE" value="S2"');
  });

  test('adds one inside aspnetForm when missing', () => {
    const out = injectViewState('<form method="post" id="aspnetForm"><div></div></form>', 'S3');
    expect(out.injected).toBe(true);
    expect(out.html).toMatch(/<form[^>]*>\n<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="S3">/);
    expect(injectViewState('<div></div>', 'S4').injected).toBe(false);
  });
});

describe('fixture facts', () => {
  test('elevid from the start-url meta tag', () => {
    expect(elevIdFromFixture('<meta name="msapplication-starturl" content="/lectio/999/forside.aspx?elevid=123">')).toBe('123');
    expect(elevIdFromFixture('<html></html>')).toBeNull();
  });

  test('week param of the first day column (ISO week, zero padded)', () => {
    expect(weekParamFromFixture('<td data-date="2026-12-14">')).toBe('512026');
    expect(weekParamFromFixture('<td data-date="2027-01-04">')).toBe('012027');
    expect(weekParamFromFixture('<td data-date="2026-12-31">')).toBe('532026');
    expect(weekParamFromFixture('<td>')).toBeNull();
  });

  test('templates refuse a missing value', () => {
    expect(fillTemplate('/x.aspx?elevid={elevid}', { elevid: '42' })).toBe('/x.aspx?elevid=42');
    expect(() => fillTemplate('/x.aspx?week={week}', { week: null })).toThrow();
  });
});

describe('routes.json against the corpus', () => {
  test('every routed fixture exists, is a whole page and has an elevid', () => {
    for (const [key, fixture] of Object.entries(config.routes as Record<string, string>)) {
      expect(key).toBe(normaliseRouteKey(key));
      const file = path.join(CORPUS, fixture);
      expect(existsSync(file)).toBe(true);
      const html = readFileSync(file, 'utf8');
      expect(isFullPage(html)).toBe(true);
      expect(elevIdFromFixture(html)).toMatch(/^\d+$/);
    }
  });

  test('every page points at a route and fills its url', () => {
    for (const page of config.pages) {
      const hit = resolveRoute(config.routes, page.route);
      expect(hit).not.toBeNull();
      const html = readFileSync(path.join(CORPUS, hit!.fixture), 'utf8');
      const url = fillTemplate(page.url, { elevid: elevIdFromFixture(html), week: weekParamFromFixture(html) });
      // The address bar must come back to the same fixture.
      expect(resolveRoute(config.routes, url)?.fixture).toBe(hit!.fixture);
      expect(page.rendered).toBeTruthy();
    }
  });

  test('covers every page kind in the corpus manifest', () => {
    const kinds = new Set(manifest.entries.map((e: { page: string }) => e.page));
    const pages = new Set(config.pages.map((p: { page: string }) => p.page));
    for (const kind of kinds) expect(pages.has(kind)).toBe(true);
  });
});

describe('planRuns', () => {
  test('one run per page, --page subsets, unknown pages reported', () => {
    const all = planRuns({ pages: config.pages, routes: config.routes, manifest });
    expect(all.runs.map((r) => r.name)).toEqual(config.pages.map((p: { page: string }) => p.page));
    const one = planRuns({ pages: config.pages, routes: config.routes, manifest, only: ['forside', 'nope'] });
    expect(one.runs.map((r) => r.name)).toEqual(['forside']);
    expect(one.skipped).toEqual([{ page: 'nope', reason: 'ukendt side (ikke i routes.json)' }]);
  });

  test('a page without a fixture is skipped, not failed', () => {
    const plan = planRuns({ pages: config.pages, routes: config.routes, manifest, exists: (f: string) => !f.includes('lektier') });
    expect(plan.runs.some((r) => r.page === 'lektier')).toBe(false);
    expect(plan.skipped).toContainEqual({ page: 'lektier', reason: 'ingen fixture i test-corpus' });
  });

  test('--all adds every real fixture of a kind, named by variant', () => {
    const plan = planRuns({ pages: config.pages, routes: config.routes, manifest, only: ['schedule-week'], all: true });
    expect(plan.runs.map((r) => r.name)).toContain('schedule-week');
    expect(plan.runs.map((r) => r.name)).toContain('schedule-week--24.031-real-7day');
    expect(plan.runs.every((r) => !r.fixture.includes('synthetic'))).toBe(true);
  });
});

test('formatTable pads columns', () => {
  expect(formatTable(['a', 'bb'], [['ccc', 'd']])).toBe('a    bb\n---  --\nccc  d');
});
