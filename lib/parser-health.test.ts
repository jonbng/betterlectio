import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DOMParser } from 'linkedom';
import { isPageHealthError, unhealthy } from './page-health';
import {
  BROAD_CONTENT_MIN_ROWS,
  LAST_ROWS_MAX_AGE_MS,
  PARSER_RUN_OK_SAMPLE_RATE,
  assertParsedPage,
  broadNativeRows,
  checkWasNonEmpty,
  decideParserRun,
  lectioVersionFromDocument,
  readLastRows,
  rowCountBucket,
  sampleFraction,
  schoolIdFromPath,
  takeParsedPage,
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
