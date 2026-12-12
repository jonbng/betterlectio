import assert from 'node:assert/strict';
import { test } from 'node:test';

const storage = new Map<string, unknown>();
let queryCount = 0;
let cacheReadCount = 0;
let sendMessageOverride: ((message: { type: string }) => Promise<unknown>) | null = null;

// cachedQuery reaches browser.storage directly, while its network fallback
// goes through browser.runtime. Keep this mock limited to that boundary.
(globalThis as typeof globalThis & { browser: unknown }).browser = {
  runtime: {
    async sendMessage(message: { type: string }) {
      if (sendMessageOverride) return sendMessageOverride(message);
      if (message.type === 'bl-sb:query') {
        queryCount += 1;
        return { ok: true, data: [{ id: 'network-result' }] };
      }
      throw new Error(`Unexpected message: ${message.type}`);
    },
  },
  storage: {
    local: {
      async get(key: string | null) {
        cacheReadCount += 1;
        if (key === null) return Object.fromEntries(storage);
        const value = storage.get(key);
        return value === undefined ? {} : { [key]: value };
      },
      async set(values: Record<string, unknown>) {
        for (const [key, value] of Object.entries(values)) storage.set(key, value);
      },
      async remove(keys: string | string[]) {
        for (const key of Array.isArray(keys) ? keys : [keys]) storage.delete(key);
      },
    },
  },
};

const {
  cachedQuery,
  isRpcAuthorizationError,
  isRpcNoSessionError,
  isSessionUsable,
  sendRpc,
} = await import('./client');
const { cacheKey, queryFingerprint, writeCache } = await import('./cache');

test('cachedQuery bypassCache fetches and overwrites the query cache entry', async () => {
  storage.clear();
  queryCount = 0;
  cacheReadCount = 0;

  const opts = {
    schoolId: '94',
    table: 'students' as const,
    select: 'id,name',
    filters: [{ column: 'school_id', op: 'eq' as const, value: 94 }],
  };
  const key = cacheKey(opts.schoolId, opts.table, queryFingerprint(opts));
  await writeCache(key, [{ id: 'cached-result' }], opts.table);

  assert.deepEqual(await cachedQuery(opts), [{ id: 'cached-result' }]);
  assert.equal(queryCount, 0);
  assert.equal(cacheReadCount, 1);

  assert.deepEqual(
    await cachedQuery({ ...opts, bypassCache: true }),
    [{ id: 'network-result' }],
  );
  assert.equal(queryCount, 1);
  assert.equal(cacheReadCount, 1);
  assert.deepEqual((storage.get(key) as { data: unknown }).data, [{ id: 'network-result' }]);
});

test('isRpcAuthorizationError recognizes only ownership rejections', () => {
  assert.equal(isRpcAuthorizationError({ ok: false, error: 'Unauthorized' }), true);
  // "permission denied for function" means no JWT at all, never a reason to
  // sign out and re-auth.
  assert.equal(
    isRpcAuthorizationError({
      ok: false,
      error: 'permission denied for function touch_student_last_seen',
    }),
    false,
  );
});

test('isRpcNoSessionError recognizes missing-session failures', () => {
  assert.equal(isRpcNoSessionError({ ok: false, error: 'no_session' }), true);
  assert.equal(
    isRpcNoSessionError({ ok: false, error: 'permission denied for function get_student_lesson_mappings_v2' }),
    true,
  );
  assert.equal(isRpcNoSessionError({ ok: false, error: 'Unauthorized' }), false);
  assert.equal(isRpcNoSessionError({ ok: true }), false);
});

test('isRpcAuthorizationError does not retry unrelated RPC failures', () => {
  assert.equal(isRpcAuthorizationError({ ok: false, error: 'invalid input syntax' }), false);
  assert.equal(isRpcAuthorizationError({ ok: true }), false);
});

const RECEIVING_END_ERROR = 'Could not establish connection. Receiving end does not exist.';

test('send retries once when the background worker has no listener', async () => {
  let attempts = 0;
  sendMessageOverride = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error(RECEIVING_END_ERROR);
    return { ok: true, data: 'recovered' };
  };
  try {
    assert.deepEqual(await sendRpc('get_student_lesson_mappings_v2', {}), { ok: true, data: 'recovered' });
    assert.equal(attempts, 2);
  } finally {
    sendMessageOverride = null;
  }
});

test('send returns Background not ready when the retry also has no listener', async () => {
  let attempts = 0;
  sendMessageOverride = async () => {
    attempts += 1;
    throw new Error(RECEIVING_END_ERROR);
  };
  try {
    assert.deepEqual(await sendRpc('get_student_lesson_mappings_v2', {}), {
      ok: false,
      error: 'Background not ready',
    });
    assert.equal(attempts, 2);
  } finally {
    sendMessageOverride = null;
  }
});

test('send does not retry other runtime errors', async () => {
  let attempts = 0;
  sendMessageOverride = async () => {
    attempts += 1;
    throw new Error('Extension context invalidated.');
  };
  try {
    await assert.rejects(sendRpc('get_student_lesson_mappings_v2', {}), /Extension context invalidated/);
    assert.equal(attempts, 1);
  } finally {
    sendMessageOverride = null;
  }
});

test('isSessionUsable rejects missing, expired, and nearly-expired sessions', () => {
  const now = 1_800_000_000;
  assert.equal(isSessionUsable(null, now), false);
  assert.equal(isSessionUsable({ expires_at: now - 1 }, now), false);
  assert.equal(isSessionUsable({ expires_at: now + 30 }, now), false);
  assert.equal(isSessionUsable({ expires_at: now + 31 }, now), true);
});
