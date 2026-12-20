import { describe, expect, test } from 'bun:test';
import { classifyActivityLoadError } from './activity-load-error';
import { ActivityFetchHttpError } from './activity-detail';
import { LectioLoggedOutError, LectioNetworkError, LectioRequestTimeoutError } from './lectio-fetch';

describe('classifyActivityLoadError', () => {
  test('an abort is cancelled', () => {
    expect(classifyActivityLoadError(new DOMException('aborted', 'AbortError'), true)).toBe('cancelled');
    const err = new Error('aborted');
    err.name = 'AbortError';
    expect(classifyActivityLoadError(err, false)).toBe('cancelled');
  });

  test('a network error the probe saw as browser_offline is offline', () => {
    const err = new LectioNetworkError(new TypeError('Failed to fetch'), 'browser_offline');
    expect(classifyActivityLoadError(err, true)).toBe('offline');
    expect(classifyActivityLoadError(err, false)).toBe('offline');
  });

  test('a network error with Lectio reachable is unavailable', () => {
    const err = new LectioNetworkError(new TypeError('Failed to fetch'), 'reachable');
    expect(classifyActivityLoadError(err, true)).toBe('unavailable');
  });

  test('a bare browser network TypeError follows the online flag', () => {
    expect(classifyActivityLoadError(new TypeError('Failed to fetch'), true)).toBe('unavailable');
    expect(classifyActivityLoadError(new TypeError('NetworkError when attempting to fetch resource.'), false)).toBe('offline');
  });

  test('a TypeError from a parser bug navigates', () => {
    expect(classifyActivityLoadError(new TypeError("Cannot read properties of null (reading 'textContent')"), true)).toBe('navigate');
  });

  test('a timeout is unavailable while online', () => {
    expect(classifyActivityLoadError(new LectioRequestTimeoutError(), true)).toBe('unavailable');
    expect(classifyActivityLoadError(new DOMException('timed out', 'TimeoutError'), true)).toBe('unavailable');
  });

  test('a timeout while offline is offline', () => {
    expect(classifyActivityLoadError(new LectioRequestTimeoutError(), false)).toBe('offline');
  });

  test.each([500, 502, 503, 504, 429, 408])('HTTP %i is unavailable', (status: number) => {
    expect(classifyActivityLoadError(new ActivityFetchHttpError(status), true)).toBe('unavailable');
  });

  test('HTTP 503 while offline is offline', () => {
    expect(classifyActivityLoadError(new ActivityFetchHttpError(503), false)).toBe('offline');
  });

  test.each([404, 403, 400, 401])('HTTP %i navigates', (status: number) => {
    expect(classifyActivityLoadError(new ActivityFetchHttpError(status), true)).toBe('navigate');
    expect(classifyActivityLoadError(new ActivityFetchHttpError(status), false)).toBe('navigate');
  });

  test('the HTTP error keeps its message', () => {
    const err = new ActivityFetchHttpError(503);
    expect(err.message).toBe('Failed to fetch activity (503)');
    expect(err.status).toBe(503);
    expect(err).toBeInstanceOf(Error);
  });

  test('SESSION_EXPIRED navigates, even offline', () => {
    expect(classifyActivityLoadError(new Error('SESSION_EXPIRED'), true)).toBe('navigate');
    expect(classifyActivityLoadError(new Error('SESSION_EXPIRED'), false)).toBe('navigate');
  });

  test('LectioLoggedOutError navigates, even offline', () => {
    expect(classifyActivityLoadError(new LectioLoggedOutError('logged_out'), true)).toBe('navigate');
    expect(classifyActivityLoadError(new LectioLoggedOutError('known_logged_out'), false)).toBe('navigate');
    // Crossing the MAIN-world bridge loses the class but keeps the name.
    expect(classifyActivityLoadError({ name: 'LectioLoggedOutError', message: 'x' }, true)).toBe('navigate');
  });

  test('a generic or unknown error navigates', () => {
    expect(classifyActivityLoadError(new Error('boom'), true)).toBe('navigate');
    expect(classifyActivityLoadError(new Error('boom'), false)).toBe('navigate');
    expect(classifyActivityLoadError('weird', true)).toBe('navigate');
    expect(classifyActivityLoadError(null, true)).toBe('navigate');
    expect(classifyActivityLoadError(undefined, false)).toBe('navigate');
  });
});
