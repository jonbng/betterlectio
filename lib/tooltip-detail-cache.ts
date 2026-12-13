/**
 * In-memory cache for the schedule hover tooltip's activity enrichment
 * (`lib/brick-tooltip.ts`). Hovering the same brick again — or moving back
 * and forth between neighbours — must not send one Lectio request per hover.
 *
 * - Parsed results are kept per school + activity for `ttlMs` (LRU-capped).
 * - Concurrent loads of the same key share one promise.
 * - Failures are never cached, so the next hover simply retries.
 *
 * Deliberately memory-only (per document): activity pages hold notes and
 * homework that can change, and a fresh page load should see fresh data.
 */

export const TOOLTIP_DETAIL_TTL_MS = 5 * 60_000;
export const TOOLTIP_DETAIL_MAX_ENTRIES = 80;

interface Entry<V> {
  value: V;
  at: number;
}

export interface DetailCache<V> {
  get(key: string): V | undefined;
  set(key: string, value: V): void;
  /** Cached value, an in-flight load for the same key, or a new `loader()` call. */
  load(key: string, loader: () => Promise<V>): Promise<V>;
  clear(): void;
  readonly size: number;
}

export function createDetailCache<V>(opts: {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
} = {}): DetailCache<V> {
  const ttlMs = opts.ttlMs ?? TOOLTIP_DETAIL_TTL_MS;
  const maxEntries = opts.maxEntries ?? TOOLTIP_DETAIL_MAX_ENTRIES;
  const now = opts.now ?? (() => Date.now());
  const entries = new Map<string, Entry<V>>();
  const inflight = new Map<string, Promise<V>>();

  const get = (key: string): V | undefined => {
    const hit = entries.get(key);
    if (!hit) return undefined;
    if (now() - hit.at > ttlMs) {
      entries.delete(key);
      return undefined;
    }
    // Refresh LRU position.
    entries.delete(key);
    entries.set(key, hit);
    return hit.value;
  };

  const set = (key: string, value: V): void => {
    entries.delete(key);
    entries.set(key, { value, at: now() });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };

  return {
    get,
    set,
    load(key, loader) {
      const cached = get(key);
      if (cached !== undefined) return Promise.resolve(cached);
      const running = inflight.get(key);
      if (running) return running;
      const promise = loader().then(
        (value) => {
          set(key, value);
          return value;
        },
      );
      inflight.set(key, promise);
      const forget = () => {
        if (inflight.get(key) === promise) inflight.delete(key);
      };
      promise.then(forget, forget);
      return promise;
    },
    clear() {
      entries.clear();
      inflight.clear();
    },
    get size() {
      return entries.size;
    },
  };
}

/**
 * Cache key for an activity URL: school + the activity id (`absid`/`id`),
 * ignoring navigation-only parameters such as `prevurl` so the same lesson
 * reached from SkemaNy and the forside panel shares one entry.
 */
export function tooltipDetailKey(url: string, base = 'https://www.lectio.dk'): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url, base);
  } catch {
    return null;
  }
  const school = parsed.pathname.match(/\/lectio\/(\d+)\//)?.[1];
  if (!school) return null;
  const id = parsed.searchParams.get('absid') || parsed.searchParams.get('id');
  if (id) return `${school}|${parsed.pathname.toLowerCase()}|${id}`;
  const params = new URLSearchParams(parsed.search);
  params.delete('prevurl');
  params.sort();
  return `${school}|${parsed.pathname.toLowerCase()}|${params.toString()}`;
}
