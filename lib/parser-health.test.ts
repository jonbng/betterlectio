import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DOMParser } from 'linkedom';
import { isPageHealthError, unhealthy } from './page-health';
import {
  BROAD_CONTENT_MIN_ROWS,
  GUARD_STRIKES_TO_ACCEPT,
  LAST_ROWS_MAX_AGE_MS,
  PARSER_RUN_OK_SAMPLE_RATE,
  assertParsedPage,
  broadNativeRows,
  checkWasNonEmpty,
  decideParserRun,
  lastParserGuardDecision,
  lectioVersionFromDocument,
  localDay,
  parserGuardScope,
  readGuardStrikes,
  readLastRows,
  rowCountBucket,
  sampleFraction,
  schoolIdFromPath,
  takeParsedPage,
  viewedElevIdFromSearch,
  type KeyValueStore,
} from './parser-health';

function doc(body: string, bodyClass = ''): Document {
  return new DOMParser().parseFromString(
    `<html><body class="${bodyClass}">${body}</body></html>`,
    'text/html',
  ) as unknown as Document;
}

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const table = (rows: number) => `<table id="x"><tr><th>A</th><th>B</th></tr>${
  Array.from({ length: rows }, (_, i) => `<tr><td>${i}</td><td>v</td></tr>`).join('')}</table>`;

describe('context helpers', () => {
  test('row buckets', () => {
    assert.deepEqual([0, 1, 3, 7, 12, 30, 60, 500].map(rowCountBucket), ['0', '1', '2-4', '5-9', '10-24', '25-49', '50-99', '100+']);
    assert.equal(rowCountBucket(null), 'unknown');
  });
  test('school id only from a /lectio/<id>/ path', () => {
    assert.equal(schoolIdFromPath('/lectio/94/forside.aspx'), '94');
    assert.equal(schoolIdFromPath('/lectio/login_list.aspx'), null);
  });
  test('Lectio version: only the number, from footer link or body class', () => {
    assert.equal(lectioVersionFromDocument(doc('<a id="s_m_VersionInfoLink">Lectio version 24.092</a>')), '24.092');
    assert.equal(lectioVersionFromDocument(doc('', 'foo ls-version-25.001')), '25.001');
    assert.equal(lectioVersionFromDocument(doc('<a id="s_m_VersionInfoLink">Jonas Hansen</a>')), null);
  });
});

describe('broadNativeRows', () => {
  test('counts content tables but not the page header', () => {
    const d = doc(`<div id="masterContent"><div id="s_m_HeaderContent_x">${table(9)}</div>${table(4)}</div>`);
    assert.equal(broadNativeRows(d), 4);
  });
});

describe('was-non-empty guard', () => {
  test('fires only for >0 → 0 while Lectio shows content', () => {
    assert.equal(checkWasNonEmpty('opgaver', 0, 5, BROAD_CONTENT_MIN_ROWS).ok, false);
    assert.equal(checkWasNonEmpty('opgaver', 0, 0, 10).ok, true);
    assert.equal(checkWasNonEmpty('opgaver', 0, null, 10).ok, true);
    assert.equal(checkWasNonEmpty('opgaver', 0, 5, 1).ok, true);
    assert.equal(checkWasNonEmpty('opgaver', 2, 5, 10).ok, true);
  });

  test('assertParsedPage remembers healthy counts and throws on a silent empty', () => {
    const storage = memoryStore();
    const now = 1_000_000;
    const guard = (root: Document, at = now) => ({ key: 'fravaer:oversigt', scope: '94:1', storage, root, now: at });
    assertParsedPage('fravaer', { ok: true }, 6, guard(doc(table(6))));
    assert.equal(takeParsedPage('fravaer')?.rows, 6);
    assert.equal(readLastRows(storage, '94:1:fravaer:oversigt', now), 6);

    // Lectio renamed everything: contract passes (native = 0), parser got 0,
    // but the content area still has rows.
    assert.throws(
      () => assertParsedPage('fravaer', { ok: true }, 0, guard(doc(`<div id="masterContent">${table(8)}</div>`))),
      (err) => isPageHealthError(err) && err.reason === 'fravaer_oversigt_was_nonempty',
    );
    // The failure did not overwrite the last good count.
    assert.equal(readLastRows(storage, '94:1:fravaer:oversigt', now), 6);

    // A genuinely empty page (no content rows) passes and is remembered.
    assert.doesNotThrow(() => assertParsedPage('fravaer', { ok: true }, 0, guard(doc('<div id="masterContent"></div>'))));
    assert.equal(readLastRows(storage, '94:1:fravaer:oversigt', now), 0);
  });

  test('old memories are ignored', () => {
    const storage = memoryStore();
    assertParsedPage('karakterer', { ok: true }, 4, { key: 'karakterer', scope: 's', storage, root: doc(''), now: 0 });
    assert.doesNotThrow(() => assertParsedPage('karakterer', { ok: true }, 0, {
      key: 'karakterer', scope: 's', storage, root: doc(`<div id="masterContent">${table(8)}</div>`), now: LAST_ROWS_MAX_AGE_MS + 1,
    }));
  });

  test('a failing contract still throws its own reason', () => {
    assert.throws(
      () => assertParsedPage('opgaver', unhealthy('opgaver_empty', 3), 0),
      (err) => isPageHealthError(err) && err.reason === 'opgaver_empty',
    );
  });
});

describe('decideParserRun', () => {
  const base = { page: 'opgaver', reason: null, day: '2026-12-12' } as const;
  test('failures always send, once per user/page/reason/day', () => {
    const storage = memoryStore();
    const input = { ...base, outcome: 'fallback' as const, reason: 'opgaver_empty', distinctId: 'lectio:1' };
    assert.deepEqual(decideParserRun(input, storage), { sampleRate: 1 });
    assert.equal(decideParserRun(input, storage), null);
    assert.deepEqual(decideParserRun({ ...input, reason: 'opgaver_partial' }, storage), { sampleRate: 1 });
    assert.deepEqual(decideParserRun({ ...input, day: '2026-12-13' }, storage), { sampleRate: 1 });
  });
  test('healthy runs are sampled at the documented rate', () => {
    const storage = memoryStore();
    let sent = 0;
    for (let i = 0; i < 2000; i++) {
      if (decideParserRun({ ...base, outcome: 'ok', distinctId: `lectio:${i}` }, storage)) sent++;
    }
    assert.ok(Math.abs(sent / 2000 - PARSER_RUN_OK_SAMPLE_RATE) < 0.05, `sent ${sent}`);
    const inSample = Array.from({ length: 100 }, (_, i) => `lectio:${i}`)
      .find((id) => sampleFraction(`${base.day}:${id}:${base.page}`) < PARSER_RUN_OK_SAMPLE_RATE)!;
    const fresh = memoryStore();
    assert.deepEqual(decideParserRun({ ...base, outcome: 'ok', distinctId: inSample }, fresh), { sampleRate: PARSER_RUN_OK_SAMPLE_RATE });
    assert.equal(decideParserRun({ ...base, outcome: 'ok', distinctId: inSample }, fresh), null);
  });
});

describe('was-non-empty guard: anchors and strikes (F5)', () => {
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  // Local noon, so "+1 day" is always a different local calendar day.
  const T0 = new Date(2026, 11, 1, 12).getTime();
  const content = () => doc(`<div id="masterContent">${table(8)}</div>`);
  const KEY = 'opgaver';
  const SCOPE = '94:1';
  const STORE_KEY = `${SCOPE}:${KEY}`;

  function seeded(lastRows = 5) {
    const storage = memoryStore();
    assertParsedPage(KEY, { ok: true }, lastRows, { key: KEY, scope: SCOPE, storage, root: doc(''), now: T0 - DAY });
    return storage;
  }

  const visit = (storage: KeyValueStore, now: number, extra: { anchorFound?: boolean; root?: Document } = {}) => {
    try {
      assertParsedPage(KEY, { ok: true }, 0, { key: KEY, scope: SCOPE, storage, root: extra.root ?? content(), now, anchorFound: extra.anchorFound });
      return null;
    } catch (err) {
      if (isPageHealthError(err)) return err;
      throw err;
    }
  };

  test('anchorFound=true never fires, even with lots of content and a big memory', () => {
    const storage = seeded(40);
    assert.equal(visit(storage, T0, { anchorFound: true }), null);
    assert.equal(lastParserGuardDecision(), 'anchor_present');
    // The trusted 0 becomes the memory.
    assert.equal(readLastRows(storage, STORE_KEY, T0), 0);
  });

  test('anchorFound=false fires with a structured was_nonempty failure', () => {
    const err = visit(seeded(), T0, { anchorFound: false });
    assert.ok(err);
    assert.equal(err.reason, 'opgaver_was_nonempty');
    assert.equal(err.check, 'opgaver');
    assert.equal(err.kind, 'was_nonempty');
    assert.equal(err.nativeRows, 8);
    assert.equal(lastParserGuardDecision(), 'fired');
  });

  test('omitted anchorFound is looked up from the registered anchors on the page', () => {
    const withAnchor = doc(`<div id="masterContent"><table id="s_m_Content_Content_ExerciseGV"><tr><th>Opgavetitel</th></tr></table>${table(8)}</div>`);
    assert.equal(visit(seeded(), T0, { root: withAnchor }), null);
    assert.equal(lastParserGuardDecision(), 'anchor_present');
    assert.equal(visit(seeded(), T0)?.reason, 'opgaver_was_nonempty');
  });

  test(`accepts a legit 0 after ${GUARD_STRIKES_TO_ACCEPT} guard-only failures on different days`, () => {
    const storage = seeded(5);
    assert.equal(visit(storage, T0)?.reason, 'opgaver_was_nonempty');
    // Same day again: still fails, but it is the same strike.
    assert.equal(visit(storage, T0 + 2 * HOUR)?.reason, 'opgaver_was_nonempty');
    assert.deepEqual(readGuardStrikes(storage, STORE_KEY, T0 + 2 * HOUR), [localDay(T0)]);
    // A strike never overwrites the last good count.
    assert.equal(readLastRows(storage, STORE_KEY, T0), 5);

    assert.equal(visit(storage, T0 + DAY)?.reason, 'opgaver_was_nonempty');
    assert.deepEqual(readGuardStrikes(storage, STORE_KEY, T0 + DAY), [localDay(T0), localDay(T0 + DAY)]);

    // Third day: two earlier days failed, so 0 is the new normal.
    assert.equal(visit(storage, T0 + 2 * DAY), null);
    assert.equal(lastParserGuardDecision(), 'accepted_zero');
    assert.equal(readLastRows(storage, STORE_KEY, T0 + 2 * DAY), 0);
    assert.deepEqual(readGuardStrikes(storage, STORE_KEY, T0 + 2 * DAY), []);
    // And it stays accepted (memory is now 0, the guard can't fire).
    assert.equal(visit(storage, T0 + 3 * DAY), null);
    assert.equal(lastParserGuardDecision(), 'remembered');
  });

  test('a healthy non-empty visit in between clears the strikes', () => {
    const storage = seeded(5);
    assert.ok(visit(storage, T0));
    assertParsedPage(KEY, { ok: true }, 4, { key: KEY, scope: SCOPE, storage, root: content(), now: T0 + DAY });
    assert.deepEqual(readGuardStrikes(storage, STORE_KEY, T0 + DAY), []);
    assert.ok(visit(storage, T0 + 2 * DAY));
    assert.ok(visit(storage, T0 + 3 * DAY));
    assert.equal(visit(storage, T0 + 4 * DAY), null);
  });

  test('a failing contract leaves memory and strikes untouched', () => {
    const storage = seeded(5);
    assert.throws(() => assertParsedPage(KEY, unhealthy('opgaver_empty', 9), 0, { key: KEY, scope: SCOPE, storage, root: content(), now: T0 }));
    assert.equal(lastParserGuardDecision(), 'contract_failed');
    assert.equal(readLastRows(storage, STORE_KEY, T0), 5);
    assert.deepEqual(readGuardStrikes(storage, STORE_KEY, T0), []);
  });

  test('corrupt strike data is ignored', () => {
    const storage = memoryStore();
    storage.setItem('bl-parser-last-rows-v1', JSON.stringify({ [STORE_KEY]: { n: 5, at: T0 - DAY, strikes: 'nope' } }));
    assert.deepEqual(readGuardStrikes(storage, STORE_KEY, T0), []);
    assert.equal(visit(storage, T0)?.reason, 'opgaver_was_nonempty');
  });
});

describe('guard scope takes the viewed elevid', () => {
  test('own pages keep the original school:viewer scope', () => {
    assert.equal(parserGuardScope({ schoolId: '94', viewerId: '123' }), '94:123');
    assert.equal(parserGuardScope({ schoolId: '94', viewerId: '123', viewedElevId: '123' }), '94:123');
    assert.equal(parserGuardScope({ schoolId: '94', viewerId: '123', viewedElevId: null }), '94:123');
  });

  test('another student gets their own memory', () => {
    assert.equal(parserGuardScope({ schoolId: '94', viewerId: '123', viewedElevId: '456' }), '94:123:e456');
    assert.notEqual(
      parserGuardScope({ schoolId: '94', viewerId: '123', viewedElevId: '456' }),
      parserGuardScope({ schoolId: '94', viewerId: '123', viewedElevId: '789' }),
    );
  });

  test("one student's empty page is never compared with another's full one", () => {
    const storage = memoryStore();
    const now = new Date(2026, 11, 1, 12).getTime();
    const full = doc(`<div id="masterContent">${table(8)}</div>`);
    const a = parserGuardScope({ schoolId: '94', viewerId: '1', viewedElevId: '456' });
    const b = parserGuardScope({ schoolId: '94', viewerId: '1', viewedElevId: '789' });
    assertParsedPage('opgaver', { ok: true }, 9, { key: 'opgaver', scope: a, storage, root: full, now });
    assert.doesNotThrow(() => assertParsedPage('opgaver', { ok: true }, 0, { key: 'opgaver', scope: b, storage, root: full, now }));
    assert.throws(() => assertParsedPage('opgaver', { ok: true }, 0, { key: 'opgaver', scope: a, storage, root: full, now }));
  });

  test('viewedElevIdFromSearch reads only a numeric elevid', () => {
    assert.equal(viewedElevIdFromSearch('?elevid=456'), '456');
    assert.equal(viewedElevIdFromSearch('?type=elev&elevid=456&week=512026'), '456');
    assert.equal(viewedElevIdFromSearch('?ElevId=77'), '77');
    assert.equal(viewedElevIdFromSearch('?xelevid=456'), null);
    assert.equal(viewedElevIdFromSearch('?elevid=abc'), null);
    assert.equal(viewedElevIdFromSearch(''), null);
    assert.equal(viewedElevIdFromSearch(null), null);
  });
});
