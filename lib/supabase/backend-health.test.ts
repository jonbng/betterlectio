import { describe, expect, test } from 'bun:test';
import {
  AUTH_NEEDS_QR_ERROR,
  BACKEND_UNREACHABLE_ERROR,
  BackendUnreachableError,
  INITIAL_BACKEND_HEALTH,
  QR_DAILY_CAP_ERROR,
  QR_MINTS_PER_DAY,
  createGuardedFetch,
  decideQrMint,
  getBackendBackoffMs,
  isBackendBackoffActive,
  isUnreachableStatus,
  parseBackendHealth,
  qrMintKey,
  qrMintsToday,
  recordBackendFailure,
  recordBackendSuccess,
  reserveQrMint,
  type BackendHealthState,
  type QrMintLedger,
} from './backend-health';

function memoryStore(initial?: unknown) {
  let saved: unknown = initial;
  const saves: BackendHealthState[] = [];
  return {
    saves,
    get saved() {
      return saved;
    },
    store: {
      load: async () => saved,
      save: async (s: BackendHealthState) => {
        saved = s;
        saves.push(s);
      },
    },
  };
}

const ok = () => new Response('ok', { status: 200 });

describe('backend backoff', () => {
  test('doubles from 15 s and caps at 30 min', () => {
    expect(getBackendBackoffMs(0)).toBe(0);
    expect(getBackendBackoffMs(1)).toBe(15_000);
    expect(getBackendBackoffMs(2)).toBe(30_000);
    expect(getBackendBackoffMs(50)).toBe(30 * 60 * 1000);
  });

  test('gateway errors count as unreachable, ordinary errors do not', () => {
    for (const s of [0, 502, 503, 504, 522, 530]) expect(isUnreachableStatus(s)).toBe(true);
    for (const s of [200, 400, 401, 404, 409, 500]) expect(isUnreachableStatus(s)).toBe(false);
  });

  test('parses garbage storage as healthy', () => {
    expect(parseBackendHealth(null)).toEqual(INITIAL_BACKEND_HEALTH);
    expect(parseBackendHealth({ failures: 'x', lastOkAt: -1 })).toEqual(INITIAL_BACKEND_HEALTH);
  });
});

describe('createGuardedFetch', () => {
  test('a network error opens the circuit and later calls never hit the network', async () => {
    let now = 1_000_000;
    let calls = 0;
    const mem = memoryStore();
    const guarded = createGuardedFetch({
      fetchImpl: async () => {
        calls++;
        throw new TypeError('Failed to fetch');
      },
      store: mem.store,
      now: () => now,
      timeoutMs: 0,
    });

    await expect(guarded('https://x.supabase.co/rest/v1/a')).rejects.toThrow('Failed to fetch');
    expect(calls).toBe(1);
    for (let i = 0; i < 50; i++) {
      await expect(guarded('https://x.supabase.co/rest/v1/a')).rejects.toBeInstanceOf(BackendUnreachableError);
    }
    expect(calls).toBe(1);
    // Persisted, so a new page load / worker restart still backs off.
    expect((mem.saved as BackendHealthState).failures).toBe(1);
    const restarted = createGuardedFetch({ fetchImpl: async () => ok(), store: mem.store, now: () => now, timeoutMs: 0 });
    expect(await restarted.isOpen()).toBe(true);
    await expect(restarted('https://x')).rejects.toBeInstanceOf(BackendUnreachableError);

    now += 15_001;
    expect(await guarded.isOpen()).toBe(false);
  });

  test('half-open lets exactly one probe through, success closes the circuit', async () => {
    let now = 0;
    let calls = 0;
    let release!: () => void;
    const mem = memoryStore(recordBackendFailure(INITIAL_BACKEND_HEALTH, 0));
    const guarded = createGuardedFetch({
      fetchImpl: async () => {
        calls++;
        await new Promise<void>((r) => (release = r));
        return ok();
      },
      store: mem.store,
      now: () => now,
      timeoutMs: 0,
    });
    now = 20_000;
    const probe = guarded('https://x/probe');
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    await expect(guarded('https://x/other')).rejects.toBeInstanceOf(BackendUnreachableError);
    expect(calls).toBe(1);
    release();
    expect((await probe).status).toBe(200);
    const state = await guarded.getState();
    expect(state.failures).toBe(0);
    expect(state.lastOkAt).toBe(20_000);
    expect((mem.saved as BackendHealthState).failures).toBe(0);
  });

  test('a 503 extends the backoff, a 500 does not', async () => {
    let status = 503;
    let now = 0;
    const guarded = createGuardedFetch({
      fetchImpl: async () => new Response('', { status }),
      store: memoryStore().store,
      now: () => now,
      timeoutMs: 0,
    });
    expect((await guarded('https://x')).status).toBe(503);
    expect((await guarded.getState()).failures).toBe(1);
    now = 16_000;
    status = 500;
    expect((await guarded('https://x')).status).toBe(500);
    expect((await guarded.getState()).failures).toBe(0);
  });

  test('a caller abort is not an outage', async () => {
    const ctrl = new AbortController();
    const guarded = createGuardedFetch({
      fetchImpl: async () => {
        ctrl.abort();
        throw new DOMException('aborted', 'AbortError');
      },
      store: memoryStore().store,
      timeoutMs: 0,
    });
    await expect(guarded('https://x', { signal: ctrl.signal })).rejects.toThrow();
    expect((await guarded.getState()).failures).toBe(0);
  });

  test('two minutes of Supabase being down produces a bounded number of requests', async () => {
    let now = 0;
    let calls = 0;
    const guarded = createGuardedFetch({
      fetchImpl: async () => {
        calls++;
        throw new TypeError('Failed to fetch');
      },
      store: memoryStore().store,
      now: () => now,
      timeoutMs: 0,
    });
    // 10 calls a second for two minutes (≈ the observed storm rate).
    for (; now < 120_000; now += 100) {
      await guarded('https://x').catch(() => undefined);
    }
    // 0 s, 15 s, 45 s, 105 s → four probes instead of ~1200 requests.
    expect(calls).toBeLessThanOrEqual(5);
  });
});

describe('QR mint policy', () => {
  const healthy = (now: number): BackendHealthState => recordBackendSuccess(INITIAL_BACKEND_HEALTH, now);
  const base = (now: number, ledger: QrMintLedger = {}) => ({
    backend: healthy(now - 1_000),
    authBackoffActive: false,
    ledger,
    key: qrMintKey('94', '123'),
    now,
    authBackoffError: 'Backoff active.',
  });

  test('allowed only when the backend answered recently', () => {
    const now = Date.UTC(2026, 11, 12, 12);
    expect(decideQrMint(base(now)).allowed).toBe(true);
    expect(decideQrMint({ ...base(now), backend: INITIAL_BACKEND_HEALTH })).toEqual({
      allowed: false,
      error: BACKEND_UNREACHABLE_ERROR,
      reason: 'backend-not-verified',
    });
    expect(decideQrMint({ ...base(now), backend: healthy(now - 3 * 60_000) }).allowed).toBe(false);
  });

  test('never while the backend circuit has failures, even after the backoff window', () => {
    const now = 10_000_000;
    const down = recordBackendFailure(healthy(now - 5_000), now - 4_000);
    expect(isBackendBackoffActive(down, now)).toBe(true);
    expect(decideQrMint({ ...base(now), backend: down }).allowed).toBe(false);
    expect(decideQrMint({ ...base(now + 3_600_000), backend: down }).allowed).toBe(false);
  });

  test('respects the auth-failure backoff', () => {
    const now = 5_000_000;
    expect(decideQrMint({ ...base(now), authBackoffActive: true })).toMatchObject({ allowed: false, reason: 'auth-backoff' });
  });

  test(`caps mints at ${QR_MINTS_PER_DAY} per student per day and resets the next day`, () => {
    const day1 = new Date(2026, 11, 12, 9).getTime();
    const key = qrMintKey('94', '123');
    let ledger: QrMintLedger = {};
    let minted = 0;
    for (let i = 0; i < 20; i++) {
      const now = day1 + i * 60_000;
      if (decideQrMint(base(now, ledger)).allowed) {
        ledger = reserveQrMint(ledger, key, now);
        minted++;
      }
    }
    expect(minted).toBe(QR_MINTS_PER_DAY);
    expect(decideQrMint(base(day1 + 30 * 60_000, ledger))).toMatchObject({ error: QR_DAILY_CAP_ERROR });

    const day2 = new Date(2026, 11, 13, 9).getTime();
    expect(qrMintsToday(ledger, key, day2)).toBe(0);
    expect(decideQrMint(base(day2, ledger)).allowed).toBe(true);
    // Old days are pruned on the next reservation.
    const pruned = reserveQrMint(ledger, qrMintKey('94', '456'), day2);
    expect(Object.keys(pruned)).toEqual([qrMintKey('94', '456')]);
  });

  test('budgets are per student', () => {
    const now = new Date(2026, 11, 12, 9).getTime();
    let ledger: QrMintLedger = {};
    for (let i = 0; i < QR_MINTS_PER_DAY; i++) ledger = reserveQrMint(ledger, qrMintKey('94', 'a'), now);
    expect(decideQrMint({ ...base(now, ledger), key: qrMintKey('94', 'a') }).allowed).toBe(false);
    expect(decideQrMint({ ...base(now, ledger), key: qrMintKey('94', 'b') }).allowed).toBe(true);
  });

  test('error codes are distinct strings', () => {
    expect(new Set([AUTH_NEEDS_QR_ERROR, BACKEND_UNREACHABLE_ERROR, QR_DAILY_CAP_ERROR]).size).toBe(3);
  });
});
