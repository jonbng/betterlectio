// Content-script proxy for Supabase operations.
// Sends messages to background script and manages local cache reads.

import type {
  TableName,
  FunctionName,
  Filter,
  OrderBy,
  QueryMessage,
  MutateMessage,
  RpcMessage,
  SupabaseMessage,
  SupabaseResponse,
} from './messages';
import { cacheKey, queryFingerprint, readCache, writeCache, invalidateTable } from './cache';
import { BACKGROUND_NOT_READY, extractSupabaseErrorMessage } from '../supabase-error-noise';
import { NO_SESSION_ERROR } from './auth-backoff';

// ── Message sender ──────────────────────────────────────────────────

const BACKGROUND_RETRY_DELAY_MS = 1000;

// Chrome rejects with "Receiving end does not exist" while the MV3 worker has
// no listener (restart, reload, update). No listener received the message, so
// one retry is safe even for mutations.
function isBackgroundUnreachable(error: unknown): boolean {
  return /receiving end does not exist/i.test(extractSupabaseErrorMessage(error));
}

async function send(msg: SupabaseMessage): Promise<SupabaseResponse> {
  let resp: SupabaseResponse | undefined;
  try {
    resp = await browser.runtime.sendMessage(msg);
  } catch (error) {
    if (!isBackgroundUnreachable(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, BACKGROUND_RETRY_DELAY_MS));
    try {
      resp = await browser.runtime.sendMessage(msg);
    } catch (retryError) {
      if (!isBackgroundUnreachable(retryError)) throw retryError;
    }
  }
  // Firefox can return undefined if background script hasn't loaded yet
  if (!resp) return { ok: false, error: BACKGROUND_NOT_READY };
  return resp;
}

// ── Query / Mutate / RPC ────────────────────────────────────────────

export async function sendQuery(opts: Omit<QueryMessage, 'type'>): Promise<SupabaseResponse> {
  return send({ type: 'bl-sb:query', ...opts });
}

export async function sendMutation(opts: Omit<MutateMessage, 'type'>): Promise<SupabaseResponse> {
  return send({ type: 'bl-sb:mutate', ...opts });
}

/**
 * Security-definer ownership rejection: a session exists but does not own
 * the (student, school) tuple. Recover by re-establishing an owned session.
 */
export function isRpcAuthorizationError(resp: SupabaseResponse): boolean {
  if (resp.ok) return false;
  const message = typeof resp.error === 'string' ? resp.error : '';
  return /\bunauthorized\b/i.test(message);
}

/**
 * No Supabase session at all: the background refused to send the RPC as
 * anon (`no_session`), or PostgREST saw no JWT ("permission denied for
 * function"). That is not an ownership problem, so it must never trigger a
 * sign-out-first reauth — only a throttled ensure.
 */
export function isRpcNoSessionError(resp: SupabaseResponse): boolean {
  if (resp.ok) return false;
  const message = typeof resp.error === 'string' ? resp.error : '';
  return message === NO_SESSION_ERROR || /\bpermission denied for function\b/i.test(message);
}

function extractRpcIdentity(args: Record<string, unknown>): {
  schoolId: string | null;
  studentId: string | undefined;
} {
  const rawSchool = args.p_school_id ?? (args as { schoolId?: unknown }).schoolId;
  const schoolId =
    typeof rawSchool === 'number' && Number.isFinite(rawSchool)
      ? String(rawSchool)
      : typeof rawSchool === 'string' && rawSchool
        ? rawSchool
        : null;
  const rawStudent = args.p_student_id;
  const studentId = typeof rawStudent === 'string' && rawStudent ? rawStudent : undefined;
  return { schoolId, studentId };
}

export async function sendStorageUpload(opts: {
  bucket: string;
  path: string;
  dataBase64: string;
  contentType: string;
  upsert?: boolean;
}): Promise<SupabaseResponse> {
  return send({
    type: 'bl-sb:storage:upload',
    bucket: opts.bucket,
    path: opts.path,
    dataBase64: opts.dataBase64,
    contentType: opts.contentType,
    upsert: opts.upsert,
  });
}

export async function sendProfilePictureSubmission(opts: {
  studentId: string;
  schoolId: number;
  dataBase64: string;
  contentType: string;
  fileName: string;
  lectioDataBase64: string;
  lectioContentType: string;
  lectioFileName: string;
}): Promise<SupabaseResponse> {
  return send({
    type: 'bl-sb:profile-picture:submit',
    platform: 'extension',
    ...opts,
  });
}

export async function sendRpc(fn: FunctionName, args: Record<string, unknown>): Promise<SupabaseResponse> {
  const resp = await send({ type: 'bl-sb:rpc', fn, args });

  // Our security-definer RPCs (`upsert_user_lesson_override_v2`,
  // `reset_user_lesson_override_v2`, `upsert_student_homework_status`)
  // raise `'Unauthorized'` when the current Supabase session doesn't own
  // the (student_id, school_id) tuple the caller is acting on (stale session
  // from another Lectio user, or a students row whose `supabase_id` never
  // landed). Re-establish an owned session and retry once.
  //
  // With no session at all (`no_session` / "permission denied for function")
  // just run the normal, backoff-throttled ensure and retry once if it
  // succeeds. Both helpers are deduped, so a burst of RPCs (e.g. the
  // 40-upsert hold-mapping seed loop) drives at most one auth attempt.
  const noSession = isRpcNoSessionError(resp);
  if (noSession || isRpcAuthorizationError(resp)) {
    const { schoolId, studentId } = extractRpcIdentity(args);
    if (schoolId) {
      const session = await import('./session');
      const recovered = noSession
        ? await session.ensureSupabaseSession(schoolId, 'rpc-no-session', studentId)
        : await session.forceReauthenticate(schoolId, 'rpc-unauthorized-retry', studentId);
      if (recovered) {
        return send({ type: 'bl-sb:rpc', fn, args });
      }
    }
  }

  return resp;
}

// ── Cached query (stale-while-revalidate) ───────────────────────────

export interface CachedQueryOpts {
  schoolId: string;
  table: TableName;
  select?: string;
  filters?: Filter[];
  order?: OrderBy;
  limit?: number;
  allPages?: boolean;
  single?: boolean;
  /** Skip the local cache and fetch a fresh result. */
  bypassCache?: boolean;
}

/**
 * Cache-first query. Reads browser.storage.local directly (no message
 * roundtrip on cache hit). Background-refetches when stale.
 */
export async function cachedQuery<T>(opts: CachedQueryOpts): Promise<T> {
  const key = cacheKey(
    opts.schoolId,
    opts.table,
    queryFingerprint({
      select: opts.select,
      filters: opts.filters,
      order: opts.order,
      limit: opts.limit,
      allPages: opts.allPages,
      single: opts.single,
    }),
  );

  // 1. Try cache unless the caller explicitly requests fresh data.
  const cached = opts.bypassCache ? null : await readCache<T>(key);

  // Treat a previously-cached null single-row result as a cache miss. Older
  // extension versions could poison the cache with `null` when the query ran
  // before auth landed (RLS returned an empty row). Keep the safety net in
  // both directions so existing users get unstuck without waiting for TTL.
  const cachedIsNullSingle = Boolean(cached && opts.single && cached.data === null);

  if (cached && !cachedIsNullSingle) {
    if (cached.isFresh) {
      return cached.data;
    }
    // Stale — serve cached data, background refetch
    sendQuery({
      table: opts.table,
      select: opts.select,
      filters: opts.filters,
      order: opts.order,
      limit: opts.limit,
      allPages: opts.allPages,
      single: opts.single,
    })
      .then((resp) => {
        if (resp.ok && resp.data !== undefined) {
          writeCache(key, resp.data, opts.table);
        }
      })
      .catch(() => {});
    return cached.data;
  }

  // 2. Cache miss — fetch and cache
  const resp = await sendQuery({
    table: opts.table,
    select: opts.select,
    filters: opts.filters,
    order: opts.order,
    limit: opts.limit,
    allPages: opts.allPages,
    single: opts.single,
  });

  if (!resp.ok) {
    throw new Error(resp.error ?? 'Query failed');
  }

  const data = resp.data as T;
  // Don't persist an empty single-row result. An empty result here is almost
  // always "the row isn't readable yet" (RLS blocked before auth landed, row
  // not upserted yet, transient race) — caching null would mask the next
  // retry for the whole table TTL. Non-single queries can legitimately return
  // `[]`, so only null-guard the single-row case.
  const shouldCache = !(opts.single && data === null);
  if (shouldCache) {
    await writeCache(key, data, opts.table);
  }
  return data;
}

// ── Mutation with cache invalidation ────────────────────────────────

export interface MutationOpts {
  table: TableName;
  method: 'insert' | 'update' | 'upsert' | 'delete';
  data?: Record<string, unknown>;
  filters?: Filter[];
  schoolId: string;
  /** Additional tables to invalidate on success. */
  invalidates?: TableName[];
}

export async function mutate(opts: MutationOpts): Promise<unknown> {
  const resp = await sendMutation({
    table: opts.table,
    method: opts.method,
    data: opts.data,
    filters: opts.filters,
  });

  if (!resp.ok) {
    throw new Error(resp.error ?? 'Mutation failed');
  }

  // Invalidate caches
  const tables = [opts.table, ...(opts.invalidates ?? [])];
  await Promise.all(tables.map((t) => invalidateTable(opts.schoolId, t)));

  return resp.data;
}

// ── Auth helpers ────────────────────────────────────────────────────

export async function getSession(): Promise<{
  expires_at: number;
  user_id?: string | null;
} | null> {
  try {
    const resp = await send({ type: 'bl-sb:auth:session' });
    return resp.ok ? (resp.session ?? null) : null;
  } catch {
    return null;
  }
}

export async function isAuthenticated(): Promise<boolean> {
  const session = await getSession();
  return isSessionUsable(session);
}

/** A cached session object is not authentication once its access token expired. */
export function isSessionUsable(
  session: { expires_at: number } | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  return Boolean(session?.expires_at && session.expires_at > nowSeconds + 30);
}

export async function signOut(): Promise<void> {
  try {
    await send({ type: 'bl-sb:auth:signout' });
  } catch {
    // Non-critical
  }
}
