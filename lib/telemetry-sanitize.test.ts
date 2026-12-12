import { describe, expect, test } from 'bun:test';
import { sanitizeTelemetryProperties, toPathnameOnly } from './telemetry-sanitize';

describe('sanitizeTelemetryProperties', () => {
  test('drops names, class, titles and student id; keeps school and page', () => {
    const out = sanitizeTelemetryProperties({
      user_name: 'Test Elev',
      name: 'Test Elev',
      $name: 'Test Elev',
      student_id: '123',
      class_name: '1x',
      document_title: 'Skema for Test Elev',
      school_id: '94',
      page: 'skemany.aspx',
    });
    expect(out).toEqual({ school_id: '94', page: 'skemany.aspx' });
  });

  test('keeps student_id for person updates when asked', () => {
    expect(sanitizeTelemetryProperties({ student_id: '123', name: 'X' }, { keepStudentId: true })).toEqual({
      student_id: '123',
    });
  });

  test('reduces URLs to pathname only', () => {
    const out = sanitizeTelemetryProperties({
      $current_url: 'https://www.lectio.dk/lectio/94/SkemaNy.aspx?type=elev&elevid=123',
      current_url: 'https://www.lectio.dk/lectio/94/forside.aspx#x',
      recent_urls: ['https://www.lectio.dk/lectio/94/beskeder2.aspx?id=9', '/lectio/94/x.aspx?a=1'],
      original_url: '/lectio/94/aktivitet/aktivitetforside2.aspx?absid=5',
      referrer: 'https://www.lectio.dk/lectio/94/a.aspx?elevid=1',
      blocked_uri: 'inline',
      $pathname: '/lectio/94/SkemaNy.aspx',
      iframe_action: 'beskeder2.aspx?type=visbesked&id=42',
      action: 'rpc',
    });
    expect(out).toEqual({
      $current_url: '/lectio/94/SkemaNy.aspx',
      current_url: '/lectio/94/forside.aspx',
      recent_urls: ['/lectio/94/beskeder2.aspx', '/lectio/94/x.aspx'],
      original_url: '/lectio/94/aktivitet/aktivitetforside2.aspx',
      referrer: '/lectio/94/a.aspx',
      blocked_uri: 'inline',
      $pathname: '/lectio/94/SkemaNy.aspx',
      iframe_action: '/beskeder2.aspx',
      action: 'rpc',
    });
  });

  test('toPathnameOnly handles garbage', () => {
    expect(toPathnameOnly('')).toBe('');
    expect(toPathnameOnly('eval')).toBe('eval');
  });
});
