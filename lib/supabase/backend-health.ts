// Supabase reachability circuit breaker + Lectio QR-mint policy.
//
// Why: with Supabase unreachable (offline, DNS, outage, 5xx gateway) the old
// code treated every network error as "no session, mint a new QR" — a real
// write to the student's Lectio account (POST studentIndstillinger.aspx
// getQRcodeBtn) — about twice per page load, and the generic proxy kept
// firing hundreds of requests at a backend that could not answer.
//
// This module is pure policy plus a fetch wrapper with injected storage, so
// it is unit-testable. The background service worker owns the only instance:
// every Supabase request (supabase-js, edge functions, remote config) goes
// through `createGuardedFetch`, whose state is persisted in
// `browser.storage.local` so the backoff survives page loads and MV3 worker
// restarts.

/** Error string returned while the backend is known to be unreachable. */
export const BACKEND_UNREACHABLE_ERROR = 'backend_unreachable';
/** The background asks the content script to mint exactly one Lectio QR. */
export const AUTH_NEEDS_QR_ERROR = 'needs_qr';
/** The per-student daily QR-mint budget is spent. */
export const QR_DAILY_CAP_ERROR = 'qr_daily_cap';

export const BACKEND_BACKOFF_BASE_MS = 15_000;
export const BACKEND_BACKOFF_CAP_MS = 30 * 60 * 1000;
/** A QR may only be minted when Supabase answered within this window. */
export const BACKEND_RECENTLY_REACHABLE_MS = 2 * 60 * 1000;
/** Hard cap of Lectio QR mints per student per local calendar day. */
export const QR_MINTS_PER_DAY = 3;
export const BACKEND_REQUEST_TIMEOUT_MS = 20_000;

export const BACKEND_HEALTH_STORAGE_KEY = 'bl-supabase-backend-health';
export const QR_MINT_LEDGER_STORAGE_KEY = 'bl-supabase-qr-mints';

export interface BackendHealthState {
  /** Consecutive unreachable results (network error, timeout, gateway 5xx). */
  failures: number;
  lastFailureAt: number;
  /** Last time Supabase gave any HTTP answer below the gateway-error range. */
  lastOkAt: number;
}

export const INITIAL_BACKEND_HEALTH: BackendHealthState = { failures: 0, lastFailureAt: 0, lastOkAt: 0 };

export function parseBackendHealth(raw: unknown): BackendHealthState {
  if (!raw || typeof raw !== 'object') return { ...INITIAL_BACKEND_HEALTH };
  const v = raw as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
  return { failures: num(v.failures), lastFailureAt: num(v.lastFailureAt), lastOkAt: num(v.lastOkAt) };
}

/** Backoff after `failures` consecutive unreachable results (15 s doubling, 30 min cap). */
export function getBackendBackoffMs(failures: number): number {
  if (!Number.isFinite(failures) || failures <= 0) return 0;
  const exp = Math.min(failures - 1, 30);
  return Math.min(BACKEND_BACKOFF_BASE_MS * 2 ** exp, BACKEND_BACKOFF_CAP_MS);
}

/** True while requests must not reach the network at all. */
export function isBackendBackoffActive(state: BackendHealthState, now: number): boolean {
  if (state.failures <= 0) return false;
  return now - state.lastFailureAt < getBackendBackoffMs(state.failures);
}

export function wasBackendReachableRecently(state: BackendHealthState, now: number): boolean {
  return state.lastOkAt > 0 && now - state.lastOkAt < BACKEND_RECENTLY_REACHABLE_MS && state.failures === 0;
}

export function recordBackendFailure(state: BackendHealthState, now: number): BackendHealthState {
  return { ...state, failures: state.failures + 1, lastFailureAt: now };
}

export function recordBackendSuccess(state: BackendHealthState, now: number): BackendHealthState {
  return { failures: 0, lastFailureAt: 0, lastOkAt: now };
}

/**
 * HTTP statuses that mean "the backend (or its gateway) is not answering",
 * not "this request was wrong". A plain 500 from one RPC must not black out
 * every other call, so only gateway/overload codes count.
 */
export function isUnreachableStatus(status: number): boolean {
  return status === 0 || status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 599);
}

/** fetch() rejections: offline/DNS/CORS (TypeError) and timeouts/aborts. */
export function isNetworkFailure(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  const name = (err as { name?: unknown } | null)?.name;
  return name === 'AbortError' || name === 'TimeoutError' || name === 'NetworkError';
}

// ── Guarded fetch (circuit breaker) ─────────────────────────────────

export interface HealthStore {
  load(): Promise<unknown>;
  save(state: BackendHealthState): Promise<void>;
}

export class BackendUnreachableError extends TypeError {
  constructor() {
    super(BACKEND_UNREACHABLE_ERROR);
    this.name = 'BackendUnreachableError';
  }
}

export interface GuardedFetch {
  (input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  getState(): Promise<BackendHealthState>;
  /** True while the circuit is open (requests fail fast without network). */
  isOpen(): Promise<boolean>;
}

/**
 * Wrap `fetchImpl` in a persisted circuit breaker:
 * - while the backoff is active every call rejects immediately with
 *   `BackendUnreachableError` (a TypeError, so supabase-js reports it as a
 *   fetch failure) and nothing reaches the network;
 * - when the backoff expires exactly one request goes out as a probe while
 *   concurrent callers keep failing fast (half-open);
 * - network errors, timeouts and gateway 5xx extend the backoff; any other
 *   answer closes the circuit.
 * Successful answers are persisted at most every 30 s to keep storage quiet.
 */
export function createGuardedFetch(opts: {
  fetchImpl: typeof fetch;
  store: HealthStore;
  now?: () => number;
  timeoutMs?: number;
}): GuardedFetch {
  const now = opts.now ?? (() => Date.now());
  const timeoutMs = opts.timeoutMs ?? BACKEND_REQUEST_TIMEOUT_MS;
  let state: BackendHealthState | null = null;
  let loading: Promise<BackendHealthState> | null = null;
  let probeInFlight = false;
  let lastPersistedOkAt = 0;

  const getState = async (): Promise<BackendHealthState> => {
    if (state) return state;
    loading ??= opts.store
      .load()
      .catch(() => null)
      .then((raw) => {
        state ??= parseBackendHealth(raw);
        lastPersistedOkAt = state.lastOkAt;
        return state;
      });
    return loading;
  };

  const persist = (next: BackendHealthState, force: boolean) => {
    state = next;
    if (!force && next.lastOkAt - lastPersistedOkAt < 30_000) return;
    lastPersistedOkAt = next.lastOkAt;
    void opts.store.save(next).catch(() => undefined);
  };

  const guarded = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const current = await getState();
    const circuitWasOpen = current.failures > 0;
    if (isBackendBackoffActive(current, now())) throw new BackendUnreachableError();
    let isProbe = false;
    if (circuitWasOpen) {
      if (probeInFlight) throw new BackendUnreachableError();
      probeInFlight = true;
      isProbe = true;
    }

    let signal = init?.signal ?? undefined;
    if (!signal && timeoutMs > 0 && typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal) {
      signal = AbortSignal.timeout(timeoutMs);
    }

    try {
      const resp = await opts.fetchImpl(input, signal ? { ...init, signal } : init);
      const latest = await getState();
      if (isUnreachableStatus(resp.status)) {
        persist(recordBackendFailure(latest, now()), true);
      } else {
        persist(recordBackendSuccess(latest, now()), latest.failures > 0);
      }
      return resp;
    } catch (err) {
      // A caller-supplied signal aborting is a cancellation, not an outage.
      const callerAborted = !!init?.signal?.aborted;
      if (!callerAborted && isNetworkFailure(err)) {
        persist(recordBackendFailure(await getState(), now()), true);
      }
      throw err;
    } finally {
      if (isProbe) probeInFlight = false;
    }
  }) as GuardedFetch;

  guarded.getState = getState;
  guarded.isOpen = async () => isBackendBackoffActive(await getState(), now());
  return guarded;
}

// ── QR-mint policy ──────────────────────────────────────────────────

/** `{ [studentKey]: { day: 'YYYY-MM-DD', count } }`, local calendar day. */
export type QrMintLedger = Record<string, { day: string; count: number }>;

export function localDayKey(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Ledger key: the student when known, else the school (never unbounded). */
export function qrMintKey(schoolId: string | undefined, studentId: string | undefined): string {
  return `${schoolId ?? 'unknown'}:${studentId || 'unknown'}`;
}

export function parseQrMintLedger(raw: unknown): QrMintLedger {
  if (!raw || typeof raw !== 'object') return {};
  const out: QrMintLedger = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const { day, count } = v as { day?: unknown; count?: unknown };
    if (typeof day === 'string' && typeof count === 'number' && Number.isFinite(count)) out[k] = { day, count };
  }
  return out;
}

export function qrMintsToday(ledger: QrMintLedger, key: string, now: number): number {
  const entry = ledger[key];
  return entry && entry.day === localDayKey(now) ? entry.count : 0;
}

/** Record one mint; entries from earlier days are dropped. */
export function reserveQrMint(ledger: QrMintLedger, key: string, now: number): QrMintLedger {
  const day = localDayKey(now);
  const next: QrMintLedger = {};
  for (const [k, v] of Object.entries(ledger)) if (v.day === day) next[k] = v;
  next[key] = { day, count: qrMintsToday(ledger, key, now) + 1 };
  return next;
}

export type QrMintDecision =
  | { allowed: true }
  | { allowed: false; error: string; reason: 'backend-backoff' | 'backend-not-verified' | 'auth-backoff' | 'daily-cap' };

/**
 * May the content script mint a Lectio QR right now? Every condition must
 * hold: the backend circuit is closed, Supabase answered recently (callers
 * run a cheap health probe first when it has not), the auth-failure backoff
 * is inactive, and the student's daily budget is not spent.
 */
export function decideQrMint(input: {
  backend: BackendHealthState;
  authBackoffActive: boolean;
  ledger: QrMintLedger;
  key: string;
  now: number;
  authBackoffError: string;
}): QrMintDecision {
  if (isBackendBackoffActive(input.backend, input.now) || input.backend.failures > 0) {
    return { allowed: false, error: BACKEND_UNREACHABLE_ERROR, reason: 'backend-backoff' };
  }
  if (!wasBackendReachableRecently(input.backend, input.now)) {
    return { allowed: false, error: BACKEND_UNREACHABLE_ERROR, reason: 'backend-not-verified' };
  }
  if (input.authBackoffActive) {
    return { allowed: false, error: input.authBackoffError, reason: 'auth-backoff' };
  }
  if (qrMintsToday(input.ledger, input.key, input.now) >= QR_MINTS_PER_DAY) {
    return { allowed: false, error: QR_DAILY_CAP_ERROR, reason: 'daily-cap' };
  }
  return { allowed: true };
}
