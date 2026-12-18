import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../database.types';
import type { SupabaseMessage, SupabaseResponse, Filter, TableName } from '@/lib/supabase/messages';
import { invalidateTable, writeCache, cacheKey, queryFingerprint } from '@/lib/supabase/cache';
import {
  capture,
  captureException,
  identify,
  getDistinctId,
  isLectioStudentDistinctId,
  loadOptOutFlag,
  setPostHogSink,
} from '@/lib/posthog';
import { createNodeSink, installPostHogMessageHandler } from '@/lib/posthog-node-sink';
import jsQR from 'jsqr';
import { QR_DECODE_MESSAGE_TYPE, readQrDecodeMessage, type QrDecodeResponse } from '@/lib/qr-decode';
import { DICTIONARY_MESSAGE_TYPE, fetchDictionaryAsset } from '@/lib/i18n/dictionaries/asset';
import { DEFAULT_LOCALE, isSupportedLocale } from '@/lib/i18n/locales';
import { queueLifecycleEvent } from '@/lib/posthog-lifecycle';
import { maybeFinalizeReferral } from '@/lib/referral';
import { installBadge } from '@/lib/popup/badge';
import {
  extractSupabaseErrorMessage as extractErrorMessage,
  isTransientNetworkError,
  isAuthOwnershipError,
  isExpiredJwtError,
  isSessionExpiredAuthError,
} from '@/lib/supabase-error-noise';
import { waitForRealtimeChannelReady } from '@/lib/supabase/realtime-channel-ready';
import {
  ANON_ALLOWED_RPCS,
  AUTH_BACKOFF_ERROR,
  AUTH_LECTIO_LOGGED_OUT_ERROR,
  NO_SESSION_ERROR,
  isAuthBackoffActive,
} from '@/lib/supabase/auth-backoff';
import {
  AUTH_NEEDS_QR_ERROR,
  BACKEND_HEALTH_STORAGE_KEY,
  BACKEND_UNREACHABLE_ERROR,
  QR_MINT_LEDGER_STORAGE_KEY,
  createGuardedFetch,
  decideQrMint,
  parseQrMintLedger,
  qrMintKey,
  reserveQrMint,
  wasBackendReachableRecently,
} from '@/lib/supabase/backend-health';
import {
  REMOTE_CONFIG_STORAGE_KEY,
  applyFetchResult,
  fetchRemoteConfig,
  isCacheFresh,
  parseCache,
  type RemoteConfigCache,
} from '@/lib/remote-config';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

// ── Supabase reachability circuit breaker ───────────────────────────
// Every request to Supabase (supabase-js, edge functions, remote config)
// goes through this fetch. While the backend is unreachable (network error,
// timeout, gateway 5xx) requests fail fast without touching the network and
// the state is persisted, so page loads and worker restarts keep backing off.
// See lib/supabase/backend-health.ts.
const supabaseFetch = createGuardedFetch({
  fetchImpl: (input, init) => fetch(input, init),
  store: {
    load: async () => (await browser.storage.local.get(BACKEND_HEALTH_STORAGE_KEY))[BACKEND_HEALTH_STORAGE_KEY],
    save: async (state) => {
      await browser.storage.local.set({ [BACKEND_HEALTH_STORAGE_KEY]: state });
    },
  },
});


// ── Remote kill switch config ───────────────────────────────────────
// Data-only page/feature modes (see lib/remote-config.ts). One anonymous GET
// per REMOTE_CONFIG_TTL_MS for all tabs; never needs a Supabase session and
// never reports errors (a missing RPC simply means "everything enabled").

let remoteConfigInFlight: Promise<RemoteConfigCache> | null = null;

async function getRemoteConfigCache(): Promise<RemoteConfigCache> {
  const stored = await browser.storage.local.get(REMOTE_CONFIG_STORAGE_KEY).catch(() => ({}));
  const previous = parseCache((stored as Record<string, unknown>)[REMOTE_CONFIG_STORAGE_KEY]);
  if (isCacheFresh(previous, Date.now())) return previous!;

  remoteConfigInFlight ??= (async () => {
    const result = await fetchRemoteConfig(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, supabaseFetch);
    const next = applyFetchResult(previous, result, Date.now());
    await browser.storage.local.set({ [REMOTE_CONFIG_STORAGE_KEY]: next }).catch(() => {});
    return next;
  })().finally(() => {
    remoteConfigInFlight = null;
  });
  return remoteConfigInFlight;
}

// ── Supabase client (background-only) ───────────────────────────────

const extensionStorage = {
  async getItem(key: string): Promise<string | null> {
    const result = await browser.storage.local.get(key);
    return (result[key] as string) ?? null;
  },
  async setItem(key: string, value: string): Promise<void> {
    await browser.storage.local.set({ [key]: value });
  },
  async removeItem(key: string): Promise<void> {
    await browser.storage.local.remove(key);
  },
};

let client: SupabaseClient | null = null;
let cachedDistinctId: string | null = null;
let cachedAnalyticsIdentity: {
  distinctId: string;
  properties: {
    school_id: number;
    extension_version: string;
  };
} | null = null;
const UNINSTALL_URL_BASE = 'https://betterlectio.dk/uninstall';
let lastUninstallStudentId: string | null = null;

async function runReferralFinalize(opts: {
  studentId: string;
  schoolId?: string;
  accessToken: string;
  distinctId?: string;
}): Promise<void> {
  try {
    const result = await maybeFinalizeReferral({
      studentId: opts.studentId,
      schoolId: opts.schoolId,
      accessToken: opts.accessToken,
      extensionVersion: browser.runtime.getManifest().version,
      fetchImpl: supabaseFetch,
    });
    if (!result?.attributed) return;

    // Side-channel through extension storage. We can't broadcast via
    // `tabs.sendMessage` reliably here because:
    //   1. `tabs.query({ url: '*://*.lectio.dk/*' })` needs `tabs` perm
    //      or matching host_permissions, neither of which we have.
    //   2. We don't have any other way to enumerate Lectio tabs.
    // Content scripts subscribe to `browser.storage.onChanged` for this
    // key and pop the toast. The flag carries a `ts` so a subsequent
    // identical attribution from elsewhere (shouldn't happen, but
    // defensive) doesn't fire a duplicate toast.
    const payload = {
      ts: Date.now(),
      studentId: opts.studentId,
      referrerName: result.referrerName ?? null,
      referrerStudentId: result.referrerStudentId ?? null,
    };
    try {
      await browser.storage.local.set({
        'bl-referral-toast-pending': payload,
      });
    } catch (err) {
      console.warn('[BetterLectio] Referral toast handoff failed:', err);
    }
  } catch (err) {
    console.warn('[BetterLectio] Referral finalize failed:', err);
  }
}

function setUninstallUrlForStudent(studentId: string): void {
  if (!studentId || lastUninstallStudentId === studentId) return;
  try {
    const url = `${UNINSTALL_URL_BASE}?u=${encodeURIComponent(studentId)}`;
    const api = browser.runtime.setUninstallURL?.bind(browser.runtime);
    if (!api) return;
    const result = api(url) as unknown;
    if (result && typeof (result as Promise<void>).then === 'function') {
      (result as Promise<void>).catch(() => {});
    }
    lastUninstallStudentId = studentId;
  } catch {
    // Non-critical
  }
}

function getSupabase(): SupabaseClient {
  if (client) return client;
  client = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      storage: extensionStorage,
      detectSessionInUrl: false,
      autoRefreshToken: true,
      persistSession: true,
    },
    global: { fetch: supabaseFetch },
  });
  return client;
}

// supabase-js loads the persisted session asynchronously after createClient,
// AND `getSession()` happily returns the cached session even if its access
// token has expired — `autoRefreshToken: true` schedules refreshes via an
// in-memory timer, which doesn't survive MV3 service worker restarts. Result:
// the first query after a long idle goes out with an expired Bearer header,
// PostgREST treats it as anon, and every RLS-gated read silently returns
// nothing. So before each query/mutate we (1) wait for the initial storage
// restoration once, then (2) refresh the access token if it's expired or
// about to expire. Cheap when the token is fresh; correct when it isn't.
let initialRestorePromise: Promise<void> | null = null;

async function ensureSessionReady(): Promise<void> {
  if (!initialRestorePromise) {
    initialRestorePromise = (async () => {
      try {
        await getSupabase().auth.getSession();
      } catch {
        // Non-critical
      }
    })();
  }
  await initialRestorePromise;

  try {
    const supabase = getSupabase();
    const { data } = await supabase.auth.getSession();
    const session = data.session;
    if (!session) return;
    const nowSec = Math.floor(Date.now() / 1000);
    if (session.expires_at && session.expires_at <= nowSec + 30) {
      await supabase.auth.refreshSession();
    }
  } catch {
    // If refresh fails (revoked refresh_token, network), let the query run
    // anyway — its RLS-denied result will surface to the caller, which can
    // trigger ensureSupabaseSession() to redo the QR flow.
  }
}

async function getAnalyticsIdentity(context?: { studentId?: string; schoolId?: string }): Promise<
  | {
      distinctId: string;
      properties: {
        school_id: number;
        extension_version: string;
      };
    }
  | undefined
> {
  if (
    cachedAnalyticsIdentity &&
    (!context?.studentId || cachedAnalyticsIdentity.distinctId === getDistinctId(context.studentId))
  ) {
    return cachedAnalyticsIdentity;
  }

  try {
    const supabase = getSupabase();
    let studentQuery = supabase.from('students').select('id, name, class_name, school_id');

    if (context?.studentId) {
      studentQuery = studentQuery.eq('id', context.studentId);
    } else {
      const { data } = await supabase.auth.getSession();
      const supabaseUserId = data.session?.user?.id;
      if (!supabaseUserId) return undefined;
      studentQuery = studentQuery.eq('supabase_id', supabaseUserId);
    }

    if (context?.schoolId) {
      const schoolId = Number(context.schoolId);
      if (Number.isFinite(schoolId)) {
        studentQuery = studentQuery.eq('school_id', schoolId);
      }
    }

    const { data: studentRows, error } = await studentQuery.limit(1);
    const student = studentRows?.[0];
    const name = student?.name?.trim();
    if (error || !student?.id || !name) return undefined;

    const distinctId = getDistinctId(student.id);
    if (!isLectioStudentDistinctId(distinctId)) return undefined;

    const identity = {
      distinctId,
      // No name/class: PostHog must not hold student PII.
      properties: {
        school_id: student.school_id,
        extension_version: browser.runtime.getManifest().version,
      },
    };

    cachedDistinctId = distinctId;
    cachedAnalyticsIdentity = identity;
    setUninstallUrlForStudent(student.id);
    return identity;
  } catch {
    return undefined;
  }
}

// Non-actionable PostgREST query-contract errors. The caller already receives
// the error via the query response and handles it (null fallback, retry, etc.).
// Reporting these as exceptions is noise — posthog-edge synthesizes an
// identical minified stack for every background-side capture, so a single
// chatty case (e.g. the old `.single()` path before commit 4cfd779, where
// first-render queries against not-yet-upserted student rows raised PGRST116)
// can swamp the error tracker and fingerprint-collide with genuinely
// actionable errors.
function isNonActionablePostgrestError(error: unknown): boolean {
  const code = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : '';
  // PGRST116 = "Cannot coerce the result to a single JSON object" — query
  // returned the wrong row count for a single-row accessor.
  return code === 'PGRST116';
}

async function captureSupabaseError(
  error: unknown,
  context: {
    action: 'query' | 'mutate' | 'rpc' | 'auth';
    table?: string;
    method?: string;
    fn?: string;
    schoolId?: string;
    studentId?: string;
    source?: string;
    authStage?: string;
    authServerSchoolId?: string;
    requestId?: string;
    authError?: string;
    $exception_fingerprint?: string;
  },
): Promise<void> {
  try {
    if (isTransientNetworkError(error)) return;
    if (isNonActionablePostgrestError(error)) return;
    if (isExpiredJwtError(error)) return;
    if (context.action === 'rpc' && isAuthOwnershipError(error)) return;
    if (context.action === 'auth' && isSessionExpiredAuthError(error)) return;

    const identity = await getAnalyticsIdentity({
      studentId: context.studentId,
      schoolId: context.schoolId,
    });
    if (!identity) return;

    identify(identity.distinctId, identity.properties);
    captureException(error, identity.distinctId, {
      source: 'supabase-background',
      ...context,
    });
  } catch {
    // Never let analytics errors surface
  }
}

// ── Generic query builder ───────────────────────────────────────────

// Authenticated clients intentionally have no SELECT privilege for
// students.birthdate. Keep generic legacy queries and mutation return values
// on the matching safe projection; rich profiles obtain a consent-masked
// birthday through get_student_profile() instead.
const STUDENT_SAFE_COLUMNS = [
  'android_installed_at',
  'app_eligible',
  'app_installed_at',
  'app_qr_scanned_at',
  'class_name',
  'created_at',
  'custom_pfp_approved_at',
  'custom_pfp_url',
  'description',
  'dismissed_app_prompt_at',
  'extension_installed_at',
  'extension_reinstalled_at',
  'extension_uninstall_feedback',
  'extension_uninstall_reason',
  'extension_uninstalled_at',
  'id',
  'instagram',
  'iphone_installed_at',
  'last_seen_at',
  'lectio_first_name',
  'lectio_last_name',
  'lectio_pfp_url',
  'marked_android_at',
  'name',
  'pfp_hash',
  'referral_click_id',
  'referral_reward_unlocked_at',
  'referred_at',
  'referred_by',
  'school_id',
  'show_birthday',
  'supabase_id',
].join(',');

function defaultSelectForTable(table: string): string {
  return table === 'students' ? STUDENT_SAFE_COLUMNS : '*';
}

function applyFilters(query: any, filters?: Filter[]): any {
  if (!filters) return query;
  for (const f of filters) {
    switch (f.op) {
      case 'eq':
        query = query.eq(f.column, f.value);
        break;
      case 'neq':
        query = query.neq(f.column, f.value);
        break;
      case 'gt':
        query = query.gt(f.column, f.value);
        break;
      case 'gte':
        query = query.gte(f.column, f.value);
        break;
      case 'lt':
        query = query.lt(f.column, f.value);
        break;
      case 'lte':
        query = query.lte(f.column, f.value);
        break;
      case 'in':
        query = query.in(f.column, f.value as unknown[]);
        break;
      case 'is':
        query = query.is(f.column, f.value);
        break;
      case 'not.is':
        query = query.not(f.column, 'is', f.value);
        break;
      case 'like':
        query = query.like(f.column, f.value as string);
        break;
      case 'ilike':
        query = query.ilike(f.column, f.value as string);
        break;
    }
  }
  return query;
}

async function handleQuery(msg: Extract<SupabaseMessage, { type: 'bl-sb:query' }>): Promise<SupabaseResponse> {
  await ensureSessionReady();
  const supabase = getSupabase();
  const table = String(msg.table);
  const buildQuery = () => {
    let query: any = supabase.from(table).select(msg.select ?? defaultSelectForTable(table));
    query = applyFilters(query, msg.filters);
    if (msg.order) {
      query = query.order(msg.order.column, {
        ascending: msg.order.ascending ?? true,
      });
    }
    if (msg.limit) query = query.limit(msg.limit);
    return query;
  };

  let data: unknown;
  let error: { message: string } | null = null;
  if (msg.allPages && !msg.single) {
    const pageSize = 500;
    const rows: unknown[] = [];
    while (true) {
      const result = await buildQuery().range(rows.length, rows.length + pageSize - 1);
      if (result.error) {
        error = result.error;
        break;
      }
      const page = result.data ?? [];
      rows.push(...page);
      if (page.length < pageSize) break;
    }
    data = rows;
  } else {
    let query = buildQuery();
    if (msg.single) query = query.maybeSingle();
    const result = await query;
    data = result.data;
    error = result.error;
  }

  if (error) {
    await captureSupabaseError(error, {
      action: 'query',
      table: String(msg.table),
    });
    return { ok: false, error: error.message };
  }
  return { ok: true, data };
}

async function handleMutate(msg: Extract<SupabaseMessage, { type: 'bl-sb:mutate' }>): Promise<SupabaseResponse> {
  await ensureSessionReady();
  const supabase = getSupabase();
  let query: any;

  switch (msg.method) {
    case 'insert':
      query = supabase.from(String(msg.table)).insert(msg.data!);
      break;
    case 'update':
      query = applyFilters(supabase.from(String(msg.table)).update(msg.data!), msg.filters);
      break;
    case 'upsert':
      query = supabase.from(String(msg.table)).upsert(msg.data!);
      break;
    case 'delete':
      query = applyFilters(supabase.from(String(msg.table)).delete(), msg.filters);
      break;
  }

  const table = String(msg.table);
  const { data, error } = await query.select(defaultSelectForTable(table));
  if (error) {
    await captureSupabaseError(error, {
      action: 'mutate',
      table: String(msg.table),
      method: msg.method,
    });
    return { ok: false, error: error.message };
  }
  return { ok: true, data };
}

async function handleStorageUpload(
  msg: Extract<SupabaseMessage, { type: 'bl-sb:storage:upload' }>,
): Promise<SupabaseResponse> {
  await ensureSessionReady();
  const supabase = getSupabase();
  try {
    const binary = Uint8Array.from(atob(msg.dataBase64), (c) => c.charCodeAt(0));
    const { error } = await supabase.storage.from(msg.bucket).upload(msg.path, binary, {
      contentType: msg.contentType,
      upsert: msg.upsert ?? false,
    });
    if (error) {
      await captureSupabaseError(error, {
        action: 'mutate',
        method: 'storage_upload',
        table: msg.bucket,
      });
      return { ok: false, error: error.message };
    }
    return { ok: true, data: { path: msg.path } };
  } catch (err) {
    await captureSupabaseError(err, {
      action: 'mutate',
      method: 'storage_upload',
      table: msg.bucket,
    });
    return { ok: false, error: extractErrorMessage(err) || 'upload failed' };
  }
}

async function handleProfilePictureSubmit(
  msg: Extract<SupabaseMessage, { type: 'bl-sb:profile-picture:submit' }>,
): Promise<SupabaseResponse> {
  await ensureSessionReady();
  const supabase = getSupabase();
  try {
    const binary = Uint8Array.from(atob(msg.dataBase64), (c) => c.charCodeAt(0));
    const form = new FormData();
    form.set('studentId', msg.studentId);
    form.set('schoolId', String(msg.schoolId));
    form.set('platform', msg.platform);
    form.set('file', new File([binary], msg.fileName, { type: msg.contentType }));
    const lectioBinary = Uint8Array.from(atob(msg.lectioDataBase64), (c) => c.charCodeAt(0));
    form.set('lectioFile', new File([lectioBinary], msg.lectioFileName, { type: msg.lectioContentType }));
    const { data, error } = await supabase.functions.invoke('profile-picture-submit', {
      body: form,
    });
    if (error) {
      let detail: Record<string, unknown> | null = null;
      const context = (error as { context?: Response }).context;
      if (context) {
        try {
          detail = (await context.clone().json()) as Record<string, unknown>;
        } catch {
          // Keep the SDK error when the response body is not JSON.
        }
      }
      return {
        ok: false,
        error: typeof detail?.error === 'string' ? detail.error : error.message,
        data: detail ?? undefined,
      };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: extractErrorMessage(err) || 'Profile picture upload failed',
    };
  }
}

async function handleRpc(msg: Extract<SupabaseMessage, { type: 'bl-sb:rpc' }>): Promise<SupabaseResponse> {
  await ensureSessionReady();
  const supabase = getSupabase();
  // Never send an authenticated RPC as `anon`: PostgREST answers
  // "permission denied for function" and callers used to treat that as a
  // reason to sign out + re-auth, feeding a loop. Return a clean result and
  // let the caller decide whether to (throttled) ensure a session first.
  if (!ANON_ALLOWED_RPCS.has(String(msg.fn))) {
    const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    if (!sessionData.session) {
      return { ok: false, error: NO_SESSION_ERROR };
    }
  }
  const { data, error } = await supabase.rpc(msg.fn as string, msg.args);
  if (error) {
    const studentId = typeof msg.args?.p_student_id === 'string' ? msg.args.p_student_id : undefined;
    const schoolId =
      typeof msg.args?.p_school_id === 'number'
        ? String(msg.args.p_school_id)
        : typeof msg.args?.schoolId === 'string'
          ? msg.args.schoolId
          : undefined;
    await captureSupabaseError(error, {
      action: 'rpc',
      fn: String(msg.fn),
      schoolId,
      studentId,
    });
    return { ok: false, error: error.message };
  }
  return { ok: true, data };
}

// ── Realtime subscriptions ──────────────────────────────────────────

const activeChannels = new Map<string, ReturnType<SupabaseClient['channel']>>();
const pendingChannels = new Map<string, Promise<SupabaseResponse>>();

async function handleSubscribe(msg: Extract<SupabaseMessage, { type: 'bl-sb:subscribe' }>): Promise<SupabaseResponse> {
  if (activeChannels.has(msg.channel)) {
    return { ok: true };
  }

  const pending = pendingChannels.get(msg.channel);
  if (pending) return pending;

  const subscription = startSubscribe(msg);
  pendingChannels.set(msg.channel, subscription);
  try {
    return await subscription;
  } finally {
    if (pendingChannels.get(msg.channel) === subscription) {
      pendingChannels.delete(msg.channel);
    }
  }
}

async function startSubscribe(msg: Extract<SupabaseMessage, { type: 'bl-sb:subscribe' }>): Promise<SupabaseResponse> {
  // Realtime postgres_changes is RLS-gated — without a user JWT the websocket
  // connects anon and our row-scoped events get filtered out server-side. In
  // MV3 the service worker can spin up after createClient with a stale auth
  // state, so wait for the persisted session and push the access token onto
  // the realtime socket before subscribing.
  await ensureSessionReady();
  const supabase = getSupabase();
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (token) supabase.realtime.setAuth(token);
  } catch {
    // Fall through — channel will subscribe with whatever auth it has.
  }

  const channel = supabase.channel(msg.channel).on(
    'postgres_changes' as any,
    {
      event: msg.event ?? '*',
      schema: 'public',
      table: String(msg.table),
      filter: msg.filter,
    },
    (_payload: any) => {
      // Invalidate cache for this table — storage.onChanged will notify content scripts
      invalidateTable(msg.schoolId, msg.table).catch(() => {});
    },
  );

  const cleanup = () => {
    if (activeChannels.get(msg.channel) === channel) {
      activeChannels.delete(msg.channel);
    }
    void supabase.removeChannel(channel).catch(() => {});
  };

  try {
    await waitForRealtimeChannelReady(channel);
    activeChannels.set(msg.channel, channel);
    return { ok: true };
  } catch (err) {
    cleanup();
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Supabase Realtime subscription failed',
    };
  }
}

function handleUnsubscribe(msg: Extract<SupabaseMessage, { type: 'bl-sb:unsubscribe' }>): SupabaseResponse {
  const channel = activeChannels.get(msg.channel);
  if (channel) {
    const supabase = getSupabase();
    supabase.removeChannel(channel);
    activeChannels.delete(msg.channel);
  }
  return { ok: true };
}

// ── Auth logic ──────────────────────────────────────────────────────

const LOCK_KEY = 'bl-supabase-auth-lock';
const FAILURES_KEY = 'bl-supabase-auth-failures';
const REAUTH_KEY = 'bl-supabase-needs-reauth';
const LOCK_TTL_MS = 30_000; // 30s — edge function should finish well within this

interface FailureState {
  count: number;
  lastAttempt: number;
}

let inFlightAuth: {
  key: string;
  promise: Promise<SupabaseResponse>;
  source: string;
  startedAt: number;
} | null = null;

// Backoff: exponential (30 s doubling, 6 h cap) via lib/supabase/auth-backoff.
// The old 15 min cap — combined with the REAUTH bypass — let persistently
// failing users retry hundreds of times a week, each attempt minting a QR.

// Set when the content script saw that the user's own Lectio session is
// logged out (QR page redirected to login). No auth attempts until the next
// authenticated Lectio page load (`source: 'bootstrap'`) clears it.
const LECTIO_LOGGED_OUT_KEY = 'bl-supabase-lectio-logged-out';

async function isLectioLoggedOutPaused(): Promise<boolean> {
  const result = await browser.storage.local.get(LECTIO_LOGGED_OUT_KEY);
  return typeof result[LECTIO_LOGGED_OUT_KEY] === 'number';
}

async function getFailures(): Promise<FailureState> {
  const result = await browser.storage.local.get(FAILURES_KEY);
  return (result[FAILURES_KEY] as FailureState) ?? { count: 0, lastAttempt: 0 };
}

async function setFailures(state: FailureState): Promise<void> {
  await browser.storage.local.set({ [FAILURES_KEY]: state });
}

async function isLocked(): Promise<boolean> {
  const result = await browser.storage.local.get(LOCK_KEY);
  const lockTime = result[LOCK_KEY] as number | undefined;
  if (!lockTime) return false;
  return Date.now() - lockTime < LOCK_TTL_MS;
}

async function setLock(): Promise<void> {
  await browser.storage.local.set({ [LOCK_KEY]: Date.now() });
}

async function clearLock(): Promise<void> {
  await browser.storage.local.remove(LOCK_KEY);
}

// NOTE: qrData.userId is the QR auth userId, NOT the Lectio elevid.
// Deduping by school is safer than using QR payload values, which can rotate
// between fetches and cause duplicate one-time magic-link consumption.
function getAuthDedupeKey(qrData?: { qrId: string; userId: string }, schoolId?: string): string {
  return qrData ? `qr:${schoolId ?? 'unknown'}` : `session:${schoolId ?? 'unknown'}`;
}

interface AuthAttemptResult {
  success: boolean;
  error?: string;
  authStage?: string;
  authServerSchoolId?: string;
  elevid?: string;
  wasFirstInstall?: boolean;
  requestId?: string;
}

async function triggerSupabaseAuth(qrId: string, userId: string, schoolId?: string): Promise<AuthAttemptResult> {
  if (!schoolId) {
    return {
      success: false,
      error: 'schoolId er påkrævet.',
      authStage: 'validate-input',
    };
  }
  const resp = await supabaseFetch(`${SUPABASE_URL}/functions/v1/lectio-auth`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      qrId,
      userId,
      schoolId,
      client: {
        platform: 'extension',
        app_version: browser.runtime.getManifest().version,
        app_build: browser.runtime.getManifest().version,
      },
    }),
  });

  if (!resp.ok) {
    // Parse the edge error body for the stage and request id, but keep the
    // per-request UUID out of the error string. Embedding the raw body here
    // gave every failure a unique message, so error tracking filed a fresh
    // issue per occurrence. The stage drives a stable message and fingerprint
    // upstream; the request id travels as a property instead.
    const rawBody = await resp.text();
    let parsed: {
      error?: string;
      stage?: string;
      schoolId?: string;
      request_id?: string;
    } | null = null;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      // Non-JSON body (e.g. an upstream HTML error page).
    }
    return {
      success: false,
      error: parsed?.error ?? `Serverfejl (${resp.status})`,
      authStage: parsed?.stage ?? 'edge-error',
      authServerSchoolId: parsed?.schoolId,
      requestId: parsed?.request_id,
    };
  }

  const {
    token_hash: tokenHash,
    error,
    school_id: serverSchoolId,
    student_id: elevid,
    was_first_install: wasFirstInstall,
    request_id: requestId,
  } = await resp.json();
  if (error || !tokenHash) {
    return {
      success: false,
      error: error || 'Ingen token modtaget.',
      authStage: 'edge-response',
      authServerSchoolId: typeof serverSchoolId === 'string' ? serverSchoolId : undefined,
    };
  }

  const supabase = getSupabase();
  const { error: verifyError } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type: 'magiclink',
  });
  if (verifyError) {
    return {
      success: false,
      error: verifyError.message,
      authStage: 'verify-otp',
      authServerSchoolId: typeof serverSchoolId === 'string' ? serverSchoolId : undefined,
      elevid: typeof elevid === 'string' ? elevid : undefined,
    };
  }

  if (typeof requestId === 'string') {
    try {
      const { error: confirmationError } = await supabase.rpc('confirm_auth_attempt', {
        p_request_id: requestId,
        p_completion_kind: 'session_ready',
      });
      if (confirmationError) {
        console.warn('[BetterLectio] Auth-attempt confirmation failed:', confirmationError.message);
      }
    } catch (confirmationError) {
      console.warn('[BetterLectio] Auth-attempt confirmation failed:', confirmationError);
    }
  }

  return {
    success: true,
    authStage: 'verify-otp',
    authServerSchoolId: typeof serverSchoolId === 'string' ? serverSchoolId : undefined,
    elevid: typeof elevid === 'string' ? elevid : undefined,
    wasFirstInstall: wasFirstInstall === true,
  };
}

/**
 * Decide whether the content script may mint one Lectio QR now, and reserve
 * it in the persisted per-student daily ledger if so. Probes Supabase's
 * cheap auth health endpoint first when the backend has not answered in the
 * last couple of minutes, so an unreachable backend never costs a QR.
 */
async function grantQrMintTicket(schoolId?: string, expectedStudentId?: string): Promise<SupabaseResponse> {
  const now = Date.now();
  if (!wasBackendReachableRecently(await supabaseFetch.getState(), now)) {
    try {
      await supabaseFetch(`${SUPABASE_URL}/auth/v1/health`, {
        headers: { apikey: SUPABASE_PUBLISHABLE_KEY },
      });
    } catch {
      // Recorded by the circuit breaker (its own timeout counts as an outage).
    }
  }
  const backend = await supabaseFetch.getState();
  const stored = await browser.storage.local.get(QR_MINT_LEDGER_STORAGE_KEY).catch(() => ({}));
  const ledger = parseQrMintLedger((stored as Record<string, unknown>)[QR_MINT_LEDGER_STORAGE_KEY]);
  const key = qrMintKey(schoolId, expectedStudentId);
  const decision = decideQrMint({
    backend,
    authBackoffActive: isAuthBackoffActive(await getFailures()),
    ledger,
    key,
    now: Date.now(),
    authBackoffError: AUTH_BACKOFF_ERROR,
  });
  if (!decision.allowed) {
    console.warn('[BetterLectio] QR mint withheld:', decision.reason);
    return { ok: false, error: decision.error };
  }
  await browser.storage.local.set({ [QR_MINT_LEDGER_STORAGE_KEY]: reserveQrMint(ledger, key, Date.now()) });
  return { ok: false, error: AUTH_NEEDS_QR_ERROR };
}

async function getUsableSessionExpiry(): Promise<number | null> {
  try {
    const { data } = await getSupabase().auth.getSession();
    const expiresAt = data.session?.expires_at;
    if (!expiresAt) return null;
    return expiresAt > Date.now() / 1000 + 300 ? expiresAt : null;
  } catch {
    return null;
  }
}

/**
 * Verifies that the current Supabase session owns the student/school the
 * caller is acting on behalf of. Returns `true` if no validation is
 * requested, if ownership checks out, or if the DB lookup fails (we stay
 * permissive on transient errors to avoid cascading auth loops).
 *
 * Returns `false` only when we can confirm the session belongs to a
 * different Lectio user — in that case the caller should sign out the
 * stale session and re-authenticate via QR.
 */
async function isSessionOwnedByExpected(
  expectedStudentId: string | undefined,
  expectedSchoolId: string | undefined,
  qrUserPresent: boolean,
): Promise<boolean> {
  if (!expectedStudentId && !qrUserPresent) return true;

  try {
    const supabase = getSupabase();
    const { data: sessionData } = await supabase.auth.getSession();
    const sessionUserId = sessionData.session?.user?.id;
    if (!sessionUserId) return false;

    if (expectedStudentId) {
      // Strong check: the student with this elevid must be linked to the
      // current Supabase auth user (and optionally to the expected school).
      let query = supabase.from('students').select('id').eq('id', expectedStudentId).eq('supabase_id', sessionUserId);

      if (expectedSchoolId) {
        const schoolIdNum = Number(expectedSchoolId);
        if (Number.isFinite(schoolIdNum)) {
          query = query.eq('school_id', schoolIdNum);
        }
      }

      const { data, error } = await query.limit(1);
      if (error) {
        console.warn('[BetterLectio] Could not validate session ownership:', error.message);
        return true; // transient DB error — stay permissive
      }
      if (!data?.length) {
        console.log('[BetterLectio] Existing Supabase session does not own expected student, reauthenticating');
        return false;
      }
      return true;
    }

    // Legacy check used when only qrData is available: verify *some* student
    // row exists for this auth user. This protects against completely stale
    // sessions even when the caller did not pass an expected studentId.
    const { data: studentRows, error: studentLookupError } = await supabase
      .from('students')
      .select('id')
      .eq('supabase_id', sessionUserId)
      .limit(1);

    if (studentLookupError) {
      console.warn('[BetterLectio] Could not validate existing Supabase session owner:', studentLookupError.message);
      return true;
    }
    if (!studentRows?.length) {
      console.log('[BetterLectio] Existing Supabase session belongs to a different Lectio user, reauthenticating');
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

async function runEnsureSupabaseSession(
  qrData?: { qrId: string; userId: string },
  schoolId?: string,
  source = 'unknown',
  expectedStudentId?: string,
): Promise<SupabaseResponse> {
  try {
    const supabase = getSupabase();
    // Bootstrap only runs on an authenticated Lectio page, so the user's
    // Lectio session is alive again: lift the logged-out pause.
    if (source === 'bootstrap') {
      await browser.storage.local.remove(LECTIO_LOGGED_OUT_KEY).catch(() => {});
    }
    const existingSessionExpiry = await getUsableSessionExpiry();
    if (existingSessionExpiry) {
      const ownershipOk = await isSessionOwnedByExpected(expectedStudentId, schoolId, !!qrData?.userId);
      if (ownershipOk) {
        await browser.storage.local.remove(REAUTH_KEY);
        const { data: existingData } = await supabase.auth.getSession();
        if (expectedStudentId && existingData.session?.access_token) {
          await runReferralFinalize({
            studentId: expectedStudentId,
            schoolId,
            accessToken: existingData.session.access_token,
          });
        }
        return { ok: true, session: { expires_at: existingSessionExpiry } };
      }
      // The session is confirmed to belong to a DIFFERENT Lectio user
      // (shared browser). Sign it out so that user's data is never served to
      // this one — this is the only case where we sign out before a
      // replacement exists. Otherwise verifyOtp below simply replaces the
      // session, and a failed attempt leaves the current one in place.
      await supabase.auth.signOut().catch(() => {});
    }

    const sessionExpiryAfterSignout = qrData ? null : await getUsableSessionExpiry();
    if (sessionExpiryAfterSignout && !qrData) {
      await browser.storage.local.remove(REAUTH_KEY);
      const { data: existingData } = await supabase.auth.getSession();
      if (expectedStudentId && existingData.session?.access_token) {
        await runReferralFinalize({
          studentId: expectedStudentId,
          schoolId,
          accessToken: existingData.session.access_token,
        });
      }
      return { ok: true, session: { expires_at: sessionExpiryAfterSignout } };
    }

    // Throttle before the content script mints a QR: the quick (no-QR)
    // call reports backoff/pause so no Lectio write happens at all. The
    // REAUTH flag (set on every SIGNED_OUT) no longer bypasses backoff —
    // that bypass is what turned failures into a retry storm.
    if (await isLectioLoggedOutPaused()) {
      return { ok: false, error: AUTH_LECTIO_LOGGED_OUT_ERROR };
    }
    if (isAuthBackoffActive(await getFailures())) {
      return { ok: false, error: AUTH_BACKOFF_ERROR };
    }

    if (await supabaseFetch.isOpen()) {
      return { ok: false, error: BACKEND_UNREACHABLE_ERROR };
    }

    if (!qrData) {
      // The content script may mint a Lectio QR (a write to the student's
      // Lectio account) only with an explicit ticket from here. Granting one
      // requires a recently reachable backend and spends the daily budget.
      return await grantQrMintTicket(schoolId, expectedStudentId);
    }

    // If another auth attempt is in progress, wait for it to finish
    // instead of immediately giving up (handles page reload during auth)
    if (await isLocked()) {
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        // Check if the other attempt succeeded
        const inFlightSessionExpiry = await getUsableSessionExpiry();
        if (inFlightSessionExpiry) {
          return { ok: true, session: { expires_at: inFlightSessionExpiry } };
        }
        if (!(await isLocked())) break; // lock released, we can try
      }
      if (await isLocked()) {
        return { ok: false, error: 'Auth in progress' };
      }
      // The attempt we waited for failed: respect the backoff it recorded.
      if (isAuthBackoffActive(await getFailures())) {
        return { ok: false, error: AUTH_BACKOFF_ERROR };
      }
    }

    await setLock();
    try {
      let result: AuthAttemptResult;
      try {
        result = await triggerSupabaseAuth(qrData.qrId, qrData.userId, schoolId);
      } catch (err) {
        // Network error / timeout / circuit open. The circuit breaker has
        // recorded the outage; count it as a failed attempt too so the next
        // page load backs off instead of minting another QR.
        result = {
          success: false,
          error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
          authStage: 'network',
        };
      }
      // Use the real elevid from the edge function — qrData.userId is the QR auth userId, NOT the elevid
      const studentId = result.elevid;
      if (result.success) {
        await setFailures({ count: 0, lastAttempt: 0 });
        await browser.storage.local.remove(REAUTH_KEY);
        const { data: newData } = await supabase.auth.getSession();
        const identity = await getAnalyticsIdentity({ studentId, schoolId });
        if (identity) {
          identify(identity.distinctId, identity.properties);
          capture('auth_supabase_completed', identity.distinctId, {
            school_id: schoolId,
            source,
            auth_stage: result.authStage,
            auth_server_school_id: result.authServerSchoolId,
          });
        }
        // Keep the auth request alive until referral finalization completes.
        // The client-side attempted flag prevents repeat calls after a
        // definitive response; network/5xx failures remain retryable from a
        // later ensure-session call. Eligibility stays server-side.
        if (studentId && newData.session?.access_token) {
          await runReferralFinalize({
            studentId,
            schoolId,
            accessToken: newData.session.access_token,
            distinctId: identity?.distinctId,
          });
        }
        return {
          ok: true,
          session: newData.session ? { expires_at: newData.session.expires_at! } : null,
        };
      }

      const recoveredSessionExpiry = await getUsableSessionExpiry();
      if (recoveredSessionExpiry) {
        await setFailures({ count: 0, lastAttempt: 0 });
        await browser.storage.local.remove(REAUTH_KEY);
        const identity = await getAnalyticsIdentity({ studentId, schoolId });
        if (identity) {
          identify(identity.distinctId, identity.properties);
          capture('auth_supabase_completed', identity.distinctId, {
            school_id: schoolId,
            source,
            auth_stage: 'verify-otp-recovered',
            auth_server_school_id: result.authServerSchoolId,
            recovered_from_error: result.error,
          });
        }
        const { data: recoveredData } = await supabase.auth.getSession();
        if (studentId && recoveredData.session?.access_token) {
          await runReferralFinalize({
            studentId,
            schoolId,
            accessToken: recoveredData.session.access_token,
          });
        }
        return { ok: true, session: { expires_at: recoveredSessionExpiry } };
      }

      // Don't count transient QR errors as failures (race conditions, expired QR)
      const isTransient = result.error?.includes('QR code') || result.error?.includes('elevid');
      if (!isTransient) {
        const failures = await getFailures();
        await setFailures({
          count: failures.count + 1,
          lastAttempt: Date.now(),
        });
        const authStage = result.authStage ?? 'edge-error';
        // A session-expired failure carries no elevid, so fall back to the
        // expected student from bootstrap to keep the failure attributable.
        const failureStudentId = studentId ?? expectedStudentId;
        const identity = await getAnalyticsIdentity({ studentId: failureStudentId, schoolId });

        // Message and fingerprint key on the stable stage, never the raw edge
        // body — repeats of the same failure group into one error-tracking
        // issue instead of one per request. session-expired is dropped whole
        // by the noise guard in captureSupabaseError.
        if (authStage !== 'network') await captureSupabaseError(new Error(`Auth failed: ${authStage}`), {
          action: 'auth',
          schoolId,
          studentId: failureStudentId,
          source,
          authStage,
          authServerSchoolId: result.authServerSchoolId,
          requestId: result.requestId,
          authError: result.error,
          $exception_fingerprint: `auth-error:${authStage}`,
        });

        // The event is the honest, non-spamming way to measure auth failure
        // rate (incl. session-expired), so emit it even when the exception was
        // suppressed. Prefer the resolved identity, else attribute to the
        // expected student.
        const failureDistinctId = identity?.distinctId
          ?? (failureStudentId ? getDistinctId(failureStudentId) : undefined);
        if (failureDistinctId && isLectioStudentDistinctId(failureDistinctId)) {
          if (identity) identify(identity.distinctId, identity.properties);
          capture('auth_supabase_failed', failureDistinctId, {
            error: result.error,
            failure_count: failures.count + 1,
            school_id: schoolId,
            source,
            auth_stage: authStage,
            auth_server_school_id: result.authServerSchoolId,
          });
        }
      }
      console.warn('[BetterLectio] Auto Supabase auth failed:', result.error);
      return { ok: false, error: result.error };
    } finally {
      await clearLock();
    }
  } catch (err) {
    console.warn('[BetterLectio] Auto Supabase auth error:', err);
    await clearLock().catch(() => {});
    await captureSupabaseError(err, {
      action: 'auth',
      schoolId,
      source,
      authStage: 'ensure-session',
    });
    return { ok: false, error: String(err) };
  }
}

async function mintWebsiteLoginOtp(): Promise<SupabaseResponse & { token_hash?: string }> {
  const supabase = getSupabase();
  const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  if (sessionErr || !accessToken) {
    return { ok: false, error: 'not_signed_in' };
  }

  try {
    const resp = await supabaseFetch(`${SUPABASE_URL}/functions/v1/mint-website-login`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: SUPABASE_PUBLISHABLE_KEY,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    const body = (await resp.json().catch(() => ({}))) as {
      token_hash?: string;
      error?: string;
    };
    if (!resp.ok || !body.token_hash) {
      return { ok: false, error: body.error ?? `http_${resp.status}` };
    }
    return { ok: true, token_hash: body.token_hash };
  } catch (err) {
    console.error('[BetterLectio] mint-website-login failed', err);
    return { ok: false, error: 'network_error' };
  }
}

async function ensureSupabaseSession(
  qrData?: { qrId: string; userId: string },
  schoolId?: string,
  source = 'unknown',
  expectedStudentId?: string,
): Promise<SupabaseResponse> {
  const dedupeKey = getAuthDedupeKey(qrData, schoolId);
  if (inFlightAuth && inFlightAuth.key === dedupeKey) {
    return inFlightAuth.promise;
  }

  const promise = runEnsureSupabaseSession(qrData, schoolId, source, expectedStudentId).finally(() => {
    if (inFlightAuth?.promise === promise) {
      inFlightAuth = null;
    }
  });

  inFlightAuth = {
    key: dedupeKey,
    promise,
    source,
    startedAt: Date.now(),
  };

  return promise;
}

// ── Auth state listener ─────────────────────────────────────────────

function initAuthStateListener(): void {
  try {
    const supabase = getSupabase();
    supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        cachedDistinctId = null;
        cachedAnalyticsIdentity = null;
        lastUninstallStudentId = null;
        browser.storage.local.set({ [REAUTH_KEY]: true }).catch(() => {});
      }
    });
  } catch {
    // Non-critical
  }
}

function initLifecycleTracking(): void {
  try {
    browser.runtime.onInstalled.addListener((details) => {
      void queueLifecycleEvent(details.reason === 'update' ? 'extension_updated' : 'extension_installed', {
        extension_version: browser.runtime.getManifest().version,
        previous_version: details.previousVersion,
        install_reason: details.reason,
      });
    });
  } catch {
    // Non-critical
  }
}

// ── Background entry ────────────────────────────────────────────────

export default defineBackground(() => {
  console.log('[BetterLectio] Background script loaded');

  // This context owns the only posthog-node client. Content scripts forward
  // their already-gated calls here (lib/posthog-wire.ts) so the SDK is not
  // bundled into, and re-parsed by, every Lectio page load.
  const posthogSink = createNodeSink();
  setPostHogSink(posthogSink);
  installPostHogMessageHandler(posthogSink);

  // Load analytics opt-out flag from extension storage (no localStorage in service workers)
  loadOptOutFlag();

  // Capture uncaught errors in the background/service worker
  self.addEventListener('error', (e) => {
    const id = cachedDistinctId;
    if (!id) return;
    const err =
      e.error instanceof Error
        ? e.error
        : typeof e.error === 'string'
          ? new Error(e.error)
          : new Error(typeof e.message === 'string' && e.message ? e.message : 'worker error');
    captureException(err, id, {
      source: 'background',
      error_filename: e.filename || undefined,
      error_lineno: e.lineno || undefined,
      error_colno: e.colno || undefined,
    });
  });
  self.addEventListener('unhandledrejection', (e) => {
    const id = cachedDistinctId;
    if (!id) return;
    captureException(e.reason, id, { source: 'background-unhandledrejection' });
  });

  initLifecycleTracking();
  initAuthStateListener();

  // User-initiated update checks for version-targeted support notices. This
  // uses the existing runtime API only: no extra permission or manifest key.
  browser.runtime.onMessage.addListener((message: any, _sender: any, sendResponse: (response?: any) => void) => {
    if (message?.type !== 'bl-extension:update-check') return false;

    const requestUpdateCheck = (browser.runtime as unknown as {
      requestUpdateCheck?: () => Promise<{ status?: string; version?: string }>;
    }).requestUpdateCheck;
    if (!requestUpdateCheck) {
      sendResponse({ ok: false, status: 'unsupported' });
      return false;
    }

    Promise.resolve(requestUpdateCheck.call(browser.runtime))
      .then((result) => {
        const status = result?.status;
        if (status === 'update_available' || status === 'no_update' || status === 'throttled') {
          sendResponse({ ok: true, status, version: result.version });
          return;
        }
        sendResponse({ ok: false, status: 'error', error: 'Unknown update status' });
      })
      .catch((error) => sendResponse({
        ok: false,
        status: 'error',
        error: error instanceof Error ? error.message : 'Update check failed',
      }));
    return true;
  });

  // QR decoding for content-script Supabase auth (keeps jsQR out of them).
  browser.runtime.onMessage.addListener((message: any, _sender: any, sendResponse: (response?: any) => void) => {
    if (message?.type !== QR_DECODE_MESSAGE_TYPE) return false;
    let response: QrDecodeResponse = { ok: false, data: null };
    try {
      const image = readQrDecodeMessage(message);
      if (image) {
        const result = jsQR(image.data, image.width, image.height);
        response = { ok: true, data: result?.data || null };
      }
    } catch {
      // Treated like an undecodable image by the caller.
    }
    sendResponse(response);
    return false;
  });

  // Fallback for content scripts whose own fetch of a packaged UI dictionary
  // failed (lib/i18n/dictionaries). Only bundled locale assets are served.
  browser.runtime.onMessage.addListener((message: any, _sender: any, sendResponse: (response?: any) => void) => {
    if (message?.type !== DICTIONARY_MESSAGE_TYPE) return false;
    const locale = message.locale;
    if (!isSupportedLocale(locale) || locale === DEFAULT_LOCALE) {
      sendResponse({ ok: false });
      return false;
    }
    fetchDictionaryAsset(locale)
      .then((dictionary) => sendResponse({ ok: true, dictionary }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  });

  // Remote kill switch: refresh on browser start and on install/update, so the
  // first Lectio page of the day already sees current rules.
  try {
    browser.runtime.onStartup.addListener(() => {
      void getRemoteConfigCache().catch(() => {});
    });
    browser.runtime.onInstalled.addListener(() => {
      void getRemoteConfigCache().catch(() => {});
    });
  } catch {
    // Non-critical: content scripts still ask on every page load.
  }

  // Remote kill switch config for content scripts (stale-while-revalidate).
  browser.runtime.onMessage.addListener((message: any, _sender: any, sendResponse: (response?: any) => void) => {
    if (message?.type !== 'bl-remote-config:get') return false;
    getRemoteConfigCache()
      .then(sendResponse)
      .catch(() => sendResponse(null));
    return true;
  });

  if (import.meta.env.MODE === 'admin') {
    browser.runtime.onMessage.addListener((message: any, sender: any, sendResponse: (response?: any) => void) => {
      if (message?.type !== 'bl-admin:redeem-handoff') return false;
      const expectedOrigin = (import.meta.env.VITE_ADMIN_API_ORIGIN || 'http://localhost:3000').replace(/\/$/, '');
      let senderOrigin = '';
      try {
        senderOrigin = sender.url ? new URL(sender.url).origin : '';
      } catch {
        // Invalid sender URL is rejected below.
      }
      if (senderOrigin !== expectedOrigin || typeof message.token !== 'string') {
        sendResponse({ ok: false, error: 'Invalid admin handoff sender' });
        return false;
      }

      void import('@/lib/admin-session-handoff').then(async ({ redeemAndInstallAdminSession }) => {
        const storeId = (sender.tab as { cookieStoreId?: string } | undefined)?.cookieStoreId;
        await getSupabase().auth.signOut().catch(() => undefined);
        return await redeemAndInstallAdminSession(message.token, storeId);
      }).then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : 'Could not import the Lectio session',
        }));
      return true;
    });
  }

  // Toolbar badge = unread notification-center entries. Chrome/Edge only, like
  // the toolbar popup (entrypoints/popup); Firefox and Safari keep the plain
  // click-to-open-settings button below.
  if (import.meta.env.BROWSER === 'chrome') installBadge();

  // Handle extension icon click. Only fires where no popup is declared
  // (Firefox, Safari); on Chrome/Edge the popup's settings button does the same.
  const actionApi = browser.action ?? (browser as any).browserAction;
  actionApi?.onClicked.addListener(async (tab: { id?: number }) => {
    if (!tab.id) return;
    try {
      await browser.tabs.sendMessage(tab.id, { action: 'openSettings' });
    } catch {
      await browser.tabs.create({ url: 'https://www.lectio.dk/' });
    }
  });

  // While Supabase is unreachable, answer proxy calls locally instead of
  // queueing work against a backend that cannot respond.
  const whenBackendReachable = async (run: () => Promise<SupabaseResponse>): Promise<SupabaseResponse> => {
    if (await supabaseFetch.isOpen()) return { ok: false, error: BACKEND_UNREACHABLE_ERROR };
    return run();
  };

  // Handle all Supabase messages from content scripts
  browser.runtime.onMessage.addListener((message: any, _sender: any, sendResponse: (response?: any) => void) => {
    if (!message?.type?.startsWith('bl-sb:')) return false;

    const msg = message as SupabaseMessage;

    switch (msg.type) {
      // ── Data operations ─────────────────────────────────────────
      case 'bl-sb:query':
        whenBackendReachable(() => handleQuery(msg))
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false }));
        return true;

      case 'bl-sb:mutate':
        whenBackendReachable(() => handleMutate(msg))
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false }));
        return true;

      case 'bl-sb:rpc':
        whenBackendReachable(() => handleRpc(msg))
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false }));
        return true;

      case 'bl-sb:storage:upload':
        whenBackendReachable(() => handleStorageUpload(msg))
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false }));
        return true;

      case 'bl-sb:profile-picture:submit':
        whenBackendReachable(() => handleProfilePictureSubmit(msg))
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false }));
        return true;

      // ── Realtime ────────────────────────────────────────────────
      case 'bl-sb:subscribe':
        whenBackendReachable(() => handleSubscribe(msg))
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false }));
        return true;

      case 'bl-sb:unsubscribe':
        sendResponse(handleUnsubscribe(msg));
        return false;

      // ── Auth ────────────────────────────────────────────────────
      case 'bl-sb:auth:ensure':
        ensureSupabaseSession(msg.qrData, msg.schoolId, msg.source, msg.expectedStudentId)
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false }));
        return true;

      case 'bl-sb:auth:lectio-logged-out':
        browser.storage.local
          .set({ [LECTIO_LOGGED_OUT_KEY]: Date.now() })
          .then(() => sendResponse({ ok: true }))
          .catch(() => sendResponse({ ok: false }));
        return true;

      case 'bl-sb:auth:session': {
        const supabase = getSupabase();
        supabase.auth
          .getSession()
          .then(({ data }) => {
            sendResponse({
              ok: true,
              session: data.session
                ? {
                    expires_at: data.session.expires_at!,
                    user_id: data.session.user?.id ?? null,
                  }
                : null,
            } satisfies SupabaseResponse);
          })
          .catch(() => sendResponse({ ok: false } satisfies SupabaseResponse));
        return true;
      }

      case 'bl-sb:auth:signout': {
        const supabase = getSupabase();
        supabase.auth
          .signOut()
          .then(() => sendResponse({ ok: true }))
          .catch(() => sendResponse({ ok: false }));
        return true;
      }

      case 'bl-sb:auth:mint-website-otp': {
        mintWebsiteLoginOtp()
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false, error: 'mint_failed' }));
        return true;
      }

      default:
        return false;
    }
  });
});
