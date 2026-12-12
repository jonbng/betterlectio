import { describe, expect, test } from 'bun:test';
import { canSwap, classifyInstantUrl, isInterceptableClick, type AnchorLike, type ClickLike, type RouteContext } from './routes';
import { isSafePrefetchUrl } from '../preload';

const O = 'https://www.lectio.dk';
const ctx: RouteContext = { origin: O, schoolId: '94', ownStudentId: '111' };
const cls = (path: string, c = ctx) => classifyInstantUrl(`${O}${path}`, c);

describe('classifyInstantUrl', () => {
  test('recognises the four swap targets case-insensitively', () => {
    expect(cls('/lectio/94/material_lektieoversigt.aspx')?.page).toBe('lektier');
    expect(cls('/lectio/94/grade_report.aspx?elevid=111')?.page).toBe('karakterer');
    expect(cls('/lectio/94/grades/grade_report.aspx')?.page).toBe('karakterer');
    expect(cls('/lectio/94/OpgaverElev.aspx')?.page).toBe('opgaver');
    expect(cls('/lectio/94/subnav/fravaerelev.aspx')?.page).toBe('fravaer');
    expect(cls('/lectio/94/subnav/FravaerElev_Fravaersaarsager.aspx')?.page).toBe('fravaer');
    for (const p of ['/lectio/94/material_lektieoversigt.aspx', '/lectio/94/OpgaverElev.aspx']) {
      expect(cls(p)?.target).toBe(true);
    }
  });

  test('forside and own schedule are source-only (can leave, not enter)', () => {
    const forside = cls('/lectio/94/forside.aspx');
    expect(forside?.page).toBe('forside');
    expect(forside?.target).toBe(false);
    expect(cls('/lectio/94/SkemaNy.aspx?type=elev&elevid=111&week=022027')?.target).toBe(false);
    expect(canSwap(forside, cls('/lectio/94/grade_report.aspx'))).toBe(true);
    expect(canSwap(cls('/lectio/94/grade_report.aspx'), forside)).toBe(false);
  });

  test('never classifies logout, login, messages, hand-ins or documents', () => {
    for (const p of [
      '/lectio/94/logout.aspx',
      '/lectio/94/login.aspx?ReturnUrl=%2flectio%2f94%2fgrade_report.aspx',
      '/lectio/94/beskeder2.aspx',
      '/lectio/94/beskeder2.aspx?type=visbesked&id=1',
      '/lectio/94/ElevAflevering.aspx?exerciseid=1',
      '/lectio/94/dokumenthent.aspx?documentid=1',
      '/lectio/94/dokumentoversigt.aspx',
      '/lectio/94/aktivitet/aktivitetforside2.aspx?absid=1',
      '/lectio/94/studentIndstillinger.aspx',
    ]) {
      expect(cls(p)).toBeNull();
    }
  });

  test("rejects other students' pages and unknown own id", () => {
    expect(cls('/lectio/94/grade_report.aspx?elevid=222')).toBeNull();
    expect(cls('/lectio/94/grade_report.aspx?elevid=111&elevid=222')).toBeNull();
    expect(cls('/lectio/94/grade_report.aspx?elevid=111', { ...ctx, ownStudentId: null })).toBeNull();
    expect(cls('/lectio/94/SkemaNy.aspx?type=hold&holdelementid=5')).toBeNull();
    expect(cls('/lectio/94/SkemaNy.aspx?laererid=5')).toBeNull();
  });

  test('rejects unknown query params, overlays, other schools and origins', () => {
    expect(cls('/lectio/94/OpgaverElev.aspx?exerciseid=1')).toBeNull();
    expect(cls('/lectio/94/forside.aspx?bl=modulregnskaber')).toBeNull();
    expect(cls('/lectio/95/grade_report.aspx')).toBeNull();
    expect(classifyInstantUrl('https://evil.example/lectio/94/grade_report.aspx', ctx)).toBeNull();
    expect(classifyInstantUrl('javascript:alert(1)', ctx)).toBeNull();
  });

  test('cache key ignores hash, param order and param case', () => {
    const a = cls('/lectio/94/grade_report.aspx?prevurl=x&elevid=111#top');
    const b = cls('/lectio/94/Grade_Report.aspx?ElevId=111&prevurl=x');
    expect(a?.key).toBe(b?.key);
    expect(a?.href.includes('#')).toBe(false);
  });

  test('every swap target is also on the global read-only prefetch allowlist', () => {
    for (const p of [
      '/lectio/94/material_lektieoversigt.aspx',
      '/lectio/94/grade_report.aspx?elevid=111',
      '/lectio/94/grades/grade_report.aspx',
      '/lectio/94/OpgaverElev.aspx',
      '/lectio/94/subnav/fravaerelev.aspx',
      '/lectio/94/subnav/fravaerelev_fravaersaarsager.aspx',
    ]) {
      expect(cls(p)?.target).toBe(true);
      expect(isSafePrefetchUrl(`${O}${p}`, O)).toBe(true);
    }
  });
});

describe('isInterceptableClick', () => {
  const click: ClickLike = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  const a: AnchorLike = { hrefAttr: '/lectio/94/grade_report.aspx', target: null, hasDownload: false, hasOnclick: false, optedOut: false };

  test('plain left click on a normal link', () => {
    expect(isInterceptableClick(click, a)).toBe(true);
    expect(isInterceptableClick(click, { ...a, target: '_self' })).toBe(true);
  });

  test('respects modifiers, other buttons and handled events', () => {
    expect(isInterceptableClick({ ...click, metaKey: true }, a)).toBe(false);
    expect(isInterceptableClick({ ...click, ctrlKey: true }, a)).toBe(false);
    expect(isInterceptableClick({ ...click, shiftKey: true }, a)).toBe(false);
    expect(isInterceptableClick({ ...click, button: 1 }, a)).toBe(false);
    expect(isInterceptableClick({ ...click, defaultPrevented: true }, a)).toBe(false);
  });

  test('leaves special links alone', () => {
    expect(isInterceptableClick(click, { ...a, target: '_blank' })).toBe(false);
    expect(isInterceptableClick(click, { ...a, hasDownload: true })).toBe(false);
    expect(isInterceptableClick(click, { ...a, hasOnclick: true })).toBe(false);
    expect(isInterceptableClick(click, { ...a, optedOut: true })).toBe(false);
    expect(isInterceptableClick(click, { ...a, hrefAttr: '#' })).toBe(false);
    expect(isInterceptableClick(click, { ...a, hrefAttr: "javascript:__doPostBack('x','')" })).toBe(false);
  });
});
