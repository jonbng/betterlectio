/**
 * Instant navigation — route classification (pure, no DOM access).
 *
 * Only an explicit allowlist of read-only pages that BetterLectio fully
 * re-renders may be swapped in place. Everything else (unknown pages,
 * postback/compose flows, someone else's pages, logout/login, message
 * threads, ...) must fall back to a normal full navigation.
 */

/** Pages that can be the *target* of an in-place swap. */
export type InstantTargetPage = 'lektier' | 'karakterer' | 'opgaver' | 'fravaer';

/**
 * Pages we know how to *leave* via a swap (their globals are torn down by
 * the controller), but which are not swap targets themselves yet: forside
 * and the schedule install long-lived listeners on every init.
 */
export type InstantSourceOnlyPage = 'forside' | 'skema';

export type InstantPage = InstantTargetPage | InstantSourceOnlyPage;

export interface InstantRoute {
  page: InstantPage;
  /** True when this URL may be fetched + swapped in place. */
  target: boolean;
  /** Normalised cache key: lowercased path + sorted query (no hash). */
  key: string;
  /** Absolute URL without hash. */
  href: string;
  /** Lowercased pathname, e.g. `/lectio/94/grade_report.aspx`. */
  pathname: string;
}

export interface RouteContext {
  origin: string;
  /** School of the current document; cross-school links never swap. */
  schoolId: string;
  /** Logged-in student id, needed to accept `?elevid=` links. */
  ownStudentId: string | null;
}

interface RouteRule {
  pattern: RegExp;
  page: InstantPage;
  target: boolean;
  /** Query params accepted besides `elevid` (which must be our own id). */
  allowedParams: string[];
  /** Params whose presence disqualifies the URL even if allowed above. */
  check?: (params: URLSearchParams) => boolean;
}

const RULES: RouteRule[] = [
  { pattern: /^material_lektieoversigt\.aspx$/i, page: 'lektier', target: true, allowedParams: ['prevurl'] },
  { pattern: /^(?:grades\/)?grade_report\.aspx$/i, page: 'karakterer', target: true, allowedParams: ['prevurl'] },
  { pattern: /^opgaverelev\.aspx$/i, page: 'opgaver', target: true, allowedParams: ['prevurl'] },
  {
    pattern: /^subnav\/fravaerelev(?:_fravaersaarsager)?\.aspx$/i,
    page: 'fravaer',
    target: true,
    allowedParams: ['prevurl'],
  },
  // Source-only pages. `forside.aspx?bl=…` hosts our custom overlays
  // (modulregnskaber/lokaler) and is excluded on purpose.
  { pattern: /^forside\.aspx$/i, page: 'forside', target: false, allowedParams: [] },
  {
    pattern: /^skemany\.aspx$/i,
    page: 'skema',
    target: false,
    allowedParams: ['week', 'type'],
    check: (params) => {
      const type = params.get('type');
      return type === null || type.toLowerCase() === 'elev';
    },
  },
];

/** Segments that must never be swapped, prefetched or treated as safe. */
const FORBIDDEN_PATH = /logout|login|dokumenthent|beskeder2|aflevering/i;

/**
 * Classify a URL. Returns null for anything that is not explicitly known to
 * be safe to leave/enter via an in-place swap.
 */
export function classifyInstantUrl(href: string, ctx: RouteContext): InstantRoute | null {
  let url: URL;
  try {
    url = new URL(href, ctx.origin);
  } catch {
    return null;
  }
  if (url.origin !== ctx.origin) return null;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const match = url.pathname.match(/^\/lectio\/(\d+)\/(.+)$/i);
  if (!match) return null;
  const [, schoolId, rest] = match;
  if (schoolId !== ctx.schoolId) return null;
  if (FORBIDDEN_PATH.test(rest)) return null;

  const rule = RULES.find((r) => r.pattern.test(rest));
  if (!rule) return null;

  const params = url.searchParams;
  for (const rawKey of new Set(params.keys())) {
    const key = rawKey.toLowerCase();
    if (key === 'elevid') {
      // Only our own pages: someone else's pages render different headers
      // and components (ProfilePage, viewing banner, ...).
      const values = params.getAll(rawKey);
      if (!ctx.ownStudentId) return null;
      if (values.some((v) => v !== ctx.ownStudentId)) return null;
      continue;
    }
    if (!rule.allowedParams.includes(key)) return null;
  }
  if (rule.check && !rule.check(params)) return null;

  const sorted = Array.from(params.entries())
    .map(([k, v]) => [k.toLowerCase(), v] as const)
    .sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  const query = sorted.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  const pathname = url.pathname.toLowerCase();

  url.hash = '';
  return {
    page: rule.page,
    target: rule.target,
    key: query ? `${pathname}?${query}` : pathname,
    href: url.href,
    pathname,
  };
}

/** A swap is allowed only from a known page to a target page. */
export function canSwap(from: InstantRoute | null, to: InstantRoute | null): boolean {
  return Boolean(from && to && to.target);
}

export interface ClickLike {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

export interface AnchorLike {
  /** Raw `href` attribute (not the resolved property). */
  hrefAttr: string | null;
  target: string | null;
  hasDownload: boolean;
  hasOnclick: boolean;
  /** Element (or ancestor) opted out with `data-bl-no-instant`. */
  optedOut: boolean;
}

/**
 * Plain left-clicks on ordinary links only. Anything the browser would treat
 * specially (new tab, download, modifier keys) or that page code already
 * handled (`defaultPrevented`, inline onclick postbacks) is left alone.
 */
export function isInterceptableClick(event: ClickLike, anchor: AnchorLike): boolean {
  if (event.defaultPrevented) return false;
  if (event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (anchor.optedOut || anchor.hasDownload || anchor.hasOnclick) return false;
  const target = (anchor.target ?? '').trim().toLowerCase();
  if (target && target !== '_self') return false;
  const href = (anchor.hrefAttr ?? '').trim();
  if (!href || href.startsWith('#')) return false;
  if (/^(javascript|mailto|tel|data|blob):/i.test(href)) return false;
  return true;
}
