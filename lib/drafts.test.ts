import { describe, expect, test } from 'bun:test';
import {
  DRAFT_KEY_PREFIX,
  DRAFT_TTL_MS,
  createDraftStore,
  decideDraftRestore,
  draftContext,
  draftKey,
  fieldsHash,
  isBlankFields,
  sameFields,
  sanitizeDraft,
  type DraftStorageArea,
  type StoredDraft,
} from './drafts';

class MemoryArea implements DraftStorageArea {
  data: Record<string, unknown> = {};
  /** Delay `set` to simulate slow storage IPC. */
  setDelayMs = 0;
  async get(keys: string | string[] | null) {
    if (keys === null) return { ...this.data };
    const list = Array.isArray(keys) ? keys : [keys];
    const out: Record<string, unknown> = {};
    for (const key of list) if (key in this.data) out[key] = this.data[key];
    return out;
  }
  async set(items: Record<string, unknown>) {
    if (this.setDelayMs) await new Promise((r) => setTimeout(r, this.setDelayMs));
    Object.assign(this.data, JSON.parse(JSON.stringify(items)));
  }
  async remove(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) delete this.data[key];
  }
}

const scope = { schoolId: '94', studentId: '72721772841' };
const otherStudent = { schoolId: '94', studentId: '11111111111' };
const EMPTY = { body: '' };

function setup(start = 1_000_000) {
  const area = new MemoryArea();
  let now = start;
  const store = createDraftStore(() => area, () => now);
  return { area, store, advance: (ms: number) => { now += ms; }, setNow: (t: number) => { now = t; } };
}

describe('keys and contexts', () => {
  test('keys are scoped per school, student and context', () => {
    expect(draftKey(scope, 'thread:123')).toBe(`${DRAFT_KEY_PREFIX}94:72721772841:thread:123`);
    expect(draftKey(scope, 'thread:123')).not.toBe(draftKey(otherStudent, 'thread:123'));
  });

  test('simple ids are kept, unsafe or long ones hashed deterministically', () => {
    expect(draftContext('opgave', '4711')).toBe('opgave:4711');
    const url = 'https://www.lectio.dk/lectio/94/fravaer_aarsag.aspx?id=1&x=2';
    expect(draftContext('fravaer', url)).toBe(draftContext('fravaer', url));
    expect(draftContext('fravaer', url)).toMatch(/^fravaer:h[0-9a-z]+$/);
    expect(draftContext('fravaer', url)).not.toBe(draftContext('fravaer', `${url}3`));
    expect(draftContext('thread', '')).toMatch(/^thread:h/);
  });

  test('field comparison ignores key order', () => {
    expect(sameFields({ a: '1', b: '2' }, { b: '2', a: '1' })).toBe(true);
    expect(fieldsHash({ a: '1', b: '2' })).toBe(fieldsHash({ b: '2', a: '1' }));
    expect(sameFields({ a: '1' }, { a: '2' })).toBe(false);
  });

  test('whitespace and empty editor markup count as blank', () => {
    expect(isBlankFields({ body: '  \n ' })).toBe(true);
    expect(isBlankFields({ body: '<p><br></p>', title: '' })).toBe(true);
    expect(isBlankFields({ body: '[b][/b]' })).toBe(true);
    expect(isBlankFields({ body: 'hej' })).toBe(false);
  });
});

describe('createDraftStore', () => {
  test('save then load round-trips the draft', async () => {
    const { store } = setup();
    expect(await store.save(scope, 'thread:1', { body: 'Hej lærer' }, { baseline: EMPTY })).toBe(true);
    const draft = await store.load(scope, 'thread:1');
    expect(draft?.fields).toEqual({ body: 'Hej lærer' });
    expect(draft?.baselineHash).toBe(fieldsHash(EMPTY));
    expect(draft?.maybeSent).toBeUndefined();
  });

  test('drafts of another student or context are invisible', async () => {
    const { store } = setup();
    await store.save(scope, 'thread:1', { body: 'privat' }, { baseline: EMPTY });
    expect(await store.load(otherStudent, 'thread:1')).toBeNull();
    expect(await store.load(scope, 'thread:2')).toBeNull();
  });

  test('saving blank text or the baseline removes the draft', async () => {
    const { store, area } = setup();
    await store.save(scope, 'c', { body: 'x' }, { baseline: EMPTY });
    expect(Object.keys(area.data)).toHaveLength(1);
    expect(await store.save(scope, 'c', { body: '   ' }, { baseline: EMPTY })).toBe(false);
    expect(area.data).toEqual({});

    const baseline = { aarsag: 'syg', note: 'feber' };
    await store.save(scope, 'f', { aarsag: 'syg', note: 'feber og hoste' }, { baseline });
    expect(await store.load(scope, 'f')).not.toBeNull();
    await store.save(scope, 'f', { ...baseline }, { baseline });
    expect(await store.load(scope, 'f')).toBeNull();
  });

  test('drafts expire after 7 days and are removed on load', async () => {
    const { store, area, advance } = setup();
    await store.save(scope, 'c', { body: 'gammel' }, { baseline: EMPTY });
    advance(DRAFT_TTL_MS - 1);
    expect(await store.load(scope, 'c')).not.toBeNull();
    advance(2);
    expect(await store.load(scope, 'c')).toBeNull();
    expect(area.data).toEqual({});
  });

  test('maybeSent flag and marker are stored and survive re-saves', async () => {
    const { store } = setup();
    await store.save(scope, 'c', { body: 'svar' }, { baseline: EMPTY, maybeSent: true, marker: '4' });
    const draft = await store.load(scope, 'c');
    expect(draft?.maybeSent).toBe(true);
    expect(draft?.marker).toBe('4');
  });

  test('clear() wins over a slow save issued before it', async () => {
    const { store, area } = setup();
    area.setDelayMs = 20;
    const pendingSave = store.save(scope, 'c', { body: 'sendt' }, { baseline: EMPTY });
    const cleared = store.clear(scope, 'c');
    await Promise.all([pendingSave, cleared]);
    expect(area.data).toEqual({});
  });

  test('prune() removes only expired or unreadable drafts', async () => {
    const { store, area, advance } = setup();
    await store.save(scope, 'old', { body: 'gammel' }, { baseline: EMPTY });
    advance(DRAFT_TTL_MS + 1);
    await store.save(scope, 'new', { body: 'ny' }, { baseline: EMPTY });
    area.data[`${DRAFT_KEY_PREFIX}94:1:broken`] = { v: 99 };
    area.data['bl-tonight-todos:94:1'] = [{ id: 'keep' }];
    expect(await store.prune()).toBe(2);
    expect(Object.keys(area.data).sort()).toEqual([draftKey(scope, 'new'), 'bl-tonight-todos:94:1'].sort());
  });

  test('a missing or invalidated extension context never throws', async () => {
    const gone = createDraftStore(() => { throw new Error('Extension context invalidated.'); });
    expect(await gone.load(scope, 'c')).toBeNull();
    expect(await gone.save(scope, 'c', { body: 'x' }, { baseline: EMPTY })).toBe(false);
    await gone.clear(scope, 'c');
    expect(await gone.prune()).toBe(0);

    const failing: DraftStorageArea = {
      get: async () => { throw new Error('boom'); },
      set: async () => { throw new Error('boom'); },
      remove: async () => { throw new Error('boom'); },
    };
    const store = createDraftStore(() => failing);
    expect(await store.load(scope, 'c')).toBeNull();
    expect(await store.save(scope, 'c', { body: 'x' }, { baseline: EMPTY })).toBe(false);
  });
});

describe('sanitizeDraft', () => {
  test('rejects malformed records and drops non-string fields', () => {
    expect(sanitizeDraft(null, 0)).toBeNull();
    expect(sanitizeDraft({ v: 1, fields: {}, savedAt: 'x', baselineHash: 'a' }, 0)).toBeNull();
    expect(sanitizeDraft({ v: 1, fields: null, savedAt: 0, baselineHash: 'a' }, 0)).toBeNull();
    expect(sanitizeDraft({ v: 1, fields: { body: 'ok', n: 3 }, savedAt: 0, baselineHash: 'a' }, 0)?.fields).toEqual({ body: 'ok' });
  });
});

describe('decideDraftRestore', () => {
  const draftFor = (fields: Record<string, string>, baseline: Record<string, string>, extra: Partial<StoredDraft> = {}): StoredDraft => ({
    v: 1, fields, baselineHash: fieldsHash(baseline), savedAt: 0, ...extra,
  });

  test('restores onto an untouched editor with the same baseline', () => {
    expect(decideDraftRestore(draftFor({ body: 'hej' }, EMPTY), EMPTY, EMPTY)).toBe('restore');
  });

  test('never overwrites text the student already started typing', () => {
    expect(decideDraftRestore(draftFor({ body: 'hej' }, EMPTY), EMPTY, { body: 'nyt' })).toBe('keep');
  });

  test('drops a draft written against another server state', () => {
    const draft = draftFor({ aarsag: 'syg', note: 'feber' }, { aarsag: '', note: '' });
    expect(decideDraftRestore(draft, { aarsag: 'andet', note: '' }, { aarsag: 'andet', note: '' })).toBe('drop');
  });

  test('drops a draft equal to the baseline (the save did land)', () => {
    const baseline = { aarsag: 'syg', note: 'feber' };
    expect(decideDraftRestore(draftFor(baseline, baseline), baseline, baseline)).toBe('drop');
  });

  test('a "may have been sent" draft is dropped only when verified sent', () => {
    const draft = draftFor({ body: 'hej' }, EMPTY, { maybeSent: true, marker: '3' });
    expect(decideDraftRestore(draft, EMPTY, EMPTY, () => true)).toBe('drop');
    expect(decideDraftRestore(draft, EMPTY, EMPTY, () => false)).toBe('restore');
    expect(decideDraftRestore(draft, EMPTY, EMPTY)).toBe('restore');
    // The check is never consulted for ordinary drafts.
    expect(decideDraftRestore(draftFor({ body: 'hej' }, EMPTY), EMPTY, EMPTY, () => true)).toBe('restore');
  });
});
