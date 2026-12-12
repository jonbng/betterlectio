import { describe, expect, test } from 'bun:test';
import { isSafePrefetchUrl } from './preload';

const O = 'https://www.lectio.dk';
const safe = (path: string) => isSafePrefetchUrl(`${O}${path}`, O);

describe('isSafePrefetchUrl', () => {
  test('never prefetches logout or login', () => {
    expect(safe('/lectio/94/logout.aspx')).toBe(false);
    expect(safe('/lectio/94/LogOut.aspx?x=1')).toBe(false);
    expect(safe('/lectio/94/login.aspx')).toBe(false);
  });

  test('allows read-only overview pages', () => {
    expect(safe('/lectio/94/forside.aspx')).toBe(true);
    expect(safe('/lectio/94/SkemaNy.aspx?type=elev&elevid=1&week=012027')).toBe(true);
    expect(safe('/lectio/94/OpgaverElev.aspx')).toBe(true);
    expect(safe('/lectio/94/beskeder2.aspx?mappeid=-70')).toBe(true);
  });

  test('rejects side-effect pages and unknown pages', () => {
    expect(safe('/lectio/94/beskeder2.aspx?type=visbesked&id=123')).toBe(false);
    expect(safe('/lectio/94/ElevAflevering.aspx?exerciseid=1')).toBe(false);
    expect(safe('/lectio/94/dokumenthent.aspx?documentid=1')).toBe(false);
    expect(safe('/lectio/94/privat_aftale.aspx')).toBe(false);
  });

  test('rejects cross-origin links', () => {
    expect(isSafePrefetchUrl('https://evil.example/lectio/94/forside.aspx', O)).toBe(false);
  });
});
