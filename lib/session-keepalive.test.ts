import { describe, expect, test } from 'bun:test';
import {
  MAX_SAFE_IDLE_MS,
  RENEW_AFTER_MS,
  isRenewedResponse,
  isSafeToPing,
  keepAlivePingUrl,
  keepAliveSchoolId,
  lastKnownAlive,
  shouldProactivelyRenew,
} from './session-keepalive';

const MIN = 60_000;

describe('keep-alive ping target', () => {
  test('school id comes from the page path', () => {
    expect(keepAliveSchoolId('/lectio/5/skemany.aspx')).toBe('5');
    expect(keepAliveSchoolId('/lectio/681/subnav/fravaerelev.aspx')).toBe('681');
  });

  test('pages without a school path have no ping target', () => {
    expect(keepAliveSchoolId('/lectio/login_list.aspx')).toBeNull();
    expect(keepAliveSchoolId('/')).toBeNull();
    expect(keepAlivePingUrl('https://www.lectio.dk/lectio/login_list.aspx', 1)).toBeNull();
  });

  test('the BaseSchoolUrl cookie is never used (it pointed at other schools and 404ed)', () => {
    // Regression: on /lectio/5/ the old code pinged /lectio/844/ping.aspx,
    // which Lectio redirects to a 404 page.
    const url = keepAlivePingUrl('https://www.lectio.dk/lectio/5/skemany.aspx?week=512026', 42);
    expect(url).toBe('https://www.lectio.dk/lectio/5/ping.aspx?_ilts=42');
  });

  test('stays on the page origin', () => {
    expect(keepAlivePingUrl('https://www.lectio.dk/lectio/25/forside.aspx', 1)).toStartWith('https://www.lectio.dk/');
  });
});

describe('keep-alive never presents the autologin key', () => {
  const now = 10_000 * MIN;

  test('no known session: no ping', () => {
    expect(isSafeToPing(null, now)).toBe(false);
    expect(shouldProactivelyRenew(null, now)).toBe(false);
  });

  test('renews between 45 and 55 minutes of idle time only', () => {
    expect(shouldProactivelyRenew(now - 30 * MIN, now)).toBe(false);
    expect(shouldProactivelyRenew(now - RENEW_AFTER_MS - MIN, now)).toBe(true);
    expect(shouldProactivelyRenew(now - MAX_SAFE_IDLE_MS, now)).toBe(false);
    expect(shouldProactivelyRenew(now - 3 * 60 * MIN, now)).toBe(false);
  });

  test('a tab coming back after hours does not ping', () => {
    expect(isSafeToPing(now - 2 * 60 * MIN, now)).toBe(false);
  });

  test('the newest of cookie and own ping counts', () => {
    const cookie = `foo=1; LastAuthenticatedPageLoad2=${now - 50 * MIN}; bar=2`;
    expect(lastKnownAlive(cookie, null)).toBe(now - 50 * MIN);
    expect(lastKnownAlive(cookie, now - 5 * MIN)).toBe(now - 5 * MIN);
    expect(lastKnownAlive('', now - 5 * MIN)).toBe(now - 5 * MIN);
    expect(lastKnownAlive('XLastAuthenticatedPageLoad2=5', null)).toBeNull();
  });
});

describe('renewal answer', () => {
  test('only a non-login 2xx proves the session', () => {
    expect(isRenewedResponse({ ok: true, url: 'https://www.lectio.dk/lectio/5/ping.aspx' })).toBe(true);
    expect(isRenewedResponse({ ok: true, url: 'https://www.lectio.dk/lectio/5/login.aspx?prevurl=ping.aspx' })).toBe(false);
    expect(isRenewedResponse({ ok: false, url: 'https://www.lectio.dk/lectio/CRAPPYLECTIOURL_login.aspx' })).toBe(false);
  });
});
