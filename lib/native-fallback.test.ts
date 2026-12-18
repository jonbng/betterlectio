import { afterEach, describe, expect, test } from 'bun:test';
import { parseHTML } from 'linkedom';
import {
  DEFAULT_FALLBACK_MESSAGE,
  SHOW_ANYWAY_LABEL,
  SHOW_ANYWAY_STORAGE_PREFIX,
  buildPageFallbackProperties,
  hasShowAnywayOverride,
  sanitizedPagePath,
  setShowAnywayOverride,
  showNativeFallbackPill,
} from './native-fallback';

function memoryStorage() {
  const map = new Map<string, string>();
  return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
}

describe('page_fallback properties', () => {
  const { document: doc } = parseHTML('<html><body><a id="s_m_VersionInfoLink">Lectio version 24.096</a></body></html>');
  const env = {
    origin: 'https://www.lectio.dk',
    pathname: '/lectio/94/OpgaverElev.aspx?elevid=60123456789',
    doc: doc as unknown as Document,
    rcRev: '2026-12-18T10:00:00+00:00',
    rcAgeBucket: '<10m' as const,
  };

  test('adds school_id, lectio_version, rule_id, rc_rev and rc_age_bucket', () => {
    expect(buildPageFallbackProperties('opgaver', 'remote', 'remote:opgaver', { ruleId: '41' }, env)).toEqual({
      page: 'opgaver',
      source: 'remote',
      reason: 'remote:opgaver',
      school_id: '94',
      lectio_version: '24.096',
      rule_id: '41',
      rc_rev: '2026-12-18T10:00:00+00:00',
      rc_age_bucket: '<10m',
      $current_url: 'https://www.lectio.dk/lectio/:school/opgaverelev.aspx',
      $pathname: '/lectio/:school/opgaverelev.aspx',
      page_path: '/lectio/:school/opgaverelev.aspx',
    });
  });

  test('guard source, wildcard reason, no rule id, no query string or ids', () => {
    const props = buildPageFallbackProperties('karakterer', 'guard', 'karakterer_was_nonempty', {}, { ...env, rcRev: null, rcAgeBucket: 'none' });
    expect(props).toMatchObject({ source: 'guard', rule_id: null, rc_rev: null, rc_age_bucket: 'none' });
    expect(buildPageFallbackProperties('lektier', 'remote', 'remote:*', {}, env).reason).toBe('remote:*');
    expect(JSON.stringify(props)).not.toContain('60123456789');
    expect(buildPageFallbackProperties('x', 'contract', 'Name <b>', {}, env).reason).toBe('Name__b_');
  });

  test('sanitizedPagePath strips the school id, long ids and the query', () => {
    expect(sanitizedPagePath('/lectio/94/subnav/fravaerelev.aspx?elevid=1')).toBe('/lectio/:school/subnav/fravaerelev.aspx');
    expect(sanitizedPagePath('/lectio/94/x/12345/y.aspx')).toBe('/lectio/:school/x/:id/y.aspx');
  });
});

describe('"Vis BetterLectio alligevel" session override', () => {
  test('is per page and per tab storage', () => {
    const storage = memoryStorage();
    expect(hasShowAnywayOverride('fravaer', storage)).toBe(false);
    expect(setShowAnywayOverride('fravaer', storage)).toBe(true);
    expect(hasShowAnywayOverride('fravaer', storage)).toBe(true);
    expect(hasShowAnywayOverride('karakterer', storage)).toBe(false);
    expect(storage.map.get(`${SHOW_ANYWAY_STORAGE_PREFIX}fravaer`)).toBe('1');
  });

  test('missing or throwing storage is a no-op', () => {
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(hasShowAnywayOverride('fravaer', null)).toBe(false);
    expect(setShowAnywayOverride('fravaer', null)).toBe(false);
    expect(hasShowAnywayOverride('fravaer', throwing)).toBe(false);
    expect(setShowAnywayOverride('fravaer', throwing)).toBe(false);
  });
});

describe('fallback pill', () => {
  const g = globalThis as Record<string, unknown>;
  const saved = g.document;
  afterEach(() => {
    Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: saved });
  });
  function withDom() {
    const { document } = parseHTML('<html><body></body></html>');
    Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: document });
    return document;
  }

  test('without the option there is no show-anyway button', () => {
    const doc = withDom();
    showNativeFallbackPill(null);
    const pill = doc.getElementById('il-native-fallback-pill')!;
    expect(pill.textContent).toContain(DEFAULT_FALLBACK_MESSAGE);
    expect(pill.querySelector('[data-il-pill-show-anyway]')).toBeNull();
  });

  test('with onShowAnyway the button appears once and calls back once', () => {
    const doc = withDom();
    let clicks = 0;
    showNativeFallbackPill('Hej', { onShowAnyway: () => clicks++ });
    showNativeFallbackPill('Igen', { onShowAnyway: () => clicks++ });
    const pill = doc.getElementById('il-native-fallback-pill')!;
    const buttons = pill.querySelectorAll('[data-il-pill-show-anyway]');
    expect(buttons.length).toBe(1);
    expect(buttons[0].textContent).toBe(SHOW_ANYWAY_LABEL);
    expect(pill.querySelector('[data-il-pill-label]')!.textContent).toBe('Igen');
    (buttons[0] as HTMLButtonElement).click();
    expect(clicks).toBe(1);
    // The close button stays last.
    expect(pill.lastElementChild!.getAttribute('aria-label')).toBe('Luk');
  });

  test('a later contract fallback adds the button to an existing remote pill', () => {
    const doc = withDom();
    showNativeFallbackPill('Remote');
    showNativeFallbackPill(null, { onShowAnyway: () => {} });
    const pill = doc.getElementById('il-native-fallback-pill')!;
    expect(pill.querySelectorAll('[data-il-pill-show-anyway]').length).toBe(1);
    expect(pill.lastElementChild!.getAttribute('aria-label')).toBe('Luk');
  });
});
