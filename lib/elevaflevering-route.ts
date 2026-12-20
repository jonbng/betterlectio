// ── Direct ElevAflevering links → BetterLectio's assignment page ─────────
//
// A link to /lectio/<id>/ElevAflevering.aspx?exerciseid=… (from a message, a
// notification, the schedule) shows our assignment page instead of Lectio's.
// Only a plain GET load is redesigned. When native Lectio's own form posts
// back (the student used "Åbn i Lectio", or the page was native for another
// reason), the answer loads at the same URL and must stay native: it can
// carry Lectio's confirmation or validation message, and our page would
// throw that away.
//
// The native flow armed by "Åbn i Lectio" (lib/beskeder-route.ts) covers its
// own postbacks. `armPostbackAnswer` covers every other native page: when its
// form is submitted, the next load at its form action is a postback answer.
//
// "Åbn i Lectio" from the sheet/modal opens a new tab (noopener), which starts
// with empty sessionStorage, so it carries `#bl-native` instead. The tab arms
// the native flow itself (`startMarkedNativeFlow`). A hash never reaches
// Lectio's server, so the request is exactly the plain GET it always was.

import { armNativeFlow } from './beskeder-route';

export const ELEVAFLEVERING_PAGE = 'elevaflevering';

/** Hash on an "Åbn i Lectio" link that opens in another tab. */
export const OPEN_IN_LECTIO_HASH = '#bl-native';

/**
 * Static fallback reason (page_fallback / parser_run) when the served page is
 * not a readable assignment page (deleted assignment, Lectio error page). There
 * is nothing to render then, so this fallback offers no "Vis BetterLectio
 * alligevel" (see `offersShowAnyway` in lib/native-fallback).
 */
export const ELEVAFLEVERING_PARSE_REASON = 'elevaflevering_parse';

export const POSTBACK_ANSWER_KEY = 'bl-elevaflevering-postback';
/** A postback answer arrives within seconds; uploads can take a while. */
export const POSTBACK_ANSWER_MS = 10 * 60_000;

interface SessionLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function session(): SessionLike | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function parseUrl(href: string): URL | null {
  try {
    return new URL(href, 'https://www.lectio.dk/');
  } catch {
    return null;
  }
}

/** The `exerciseid` query value (key matched case-insensitively), or null. */
export function exerciseIdFromUrl(href: string): string | null {
  const url = parseUrl(href);
  if (!url) return null;
  for (const [key, value] of url.searchParams) {
    if (key.toLowerCase() === 'exerciseid') {
      const id = value.trim();
      return /^\d{1,20}$/.test(id) ? id : null;
    }
  }
  return null;
}

/** True for a school's ElevAflevering.aspx with an exerciseid (any case). */
export function isElevAfleveringUrl(href: string): boolean {
  const url = parseUrl(href);
  if (!url) return false;
  if (!/^\/lectio\/\d+\/elevaflevering\.aspx$/i.test(url.pathname)) return false;
  return exerciseIdFromUrl(href) !== null;
}

/**
 * The route predicate: redesign this load? Never for a postback answer, so
 * Lectio's answer to a native submit is what the student sees.
 */
export function shouldInjectElevAflevering(href: string, load: { postbackAnswer: boolean }): boolean {
  if (load.postbackAnswer) return false;
  return isElevAfleveringUrl(href);
}

function splitHash(href: string): [string, string] {
  const i = href.indexOf('#');
  return i < 0 ? [href, ''] : [href.slice(0, i), href.slice(i)];
}

/** `href` with the "Åbn i Lectio" marker (relative hrefs stay relative). */
export function openInLectioHref(href: string): string {
  return splitHash(href)[0] + OPEN_IN_LECTIO_HASH;
}

/** True when this load came from a marked "Åbn i Lectio" link. */
export function hasOpenInLectioMarker(href: string): boolean {
  return splitHash(href)[1] === OPEN_IN_LECTIO_HASH;
}

/** `href` without the marker (any other hash is kept). */
export function withoutOpenInLectioMarker(href: string): string {
  return hasOpenInLectioMarker(href) ? splitHash(href)[0] : href;
}

/**
 * A marked load starts the native "Åbn i Lectio" flow for this URL in this
 * tab, so `continueNativeFlow` keeps it (and its postbacks) native.
 */
export function startMarkedNativeFlow(href: string, store: SessionLike | null = session(), now = Date.now()): boolean {
  if (!hasOpenInLectioMarker(href)) return false;
  armNativeFlow(withoutOpenInLectioMarker(href), store, now);
  return true;
}

function comparable(href: string): string {
  const url = parseUrl(href);
  if (!url) return href;
  const params = [...url.searchParams.entries()]
    .map(([k, v]) => [k.toLowerCase(), v] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  return `${url.pathname.toLowerCase()}?${params.map(([k, v]) => `${k}=${v}`).join('&')}`;
}

/** A native page's form was submitted: its answer will load at `formActionHref`. */
export function armPostbackAnswer(formActionHref: string, store: SessionLike | null = session(), now = Date.now()): void {
  try {
    store?.setItem(POSTBACK_ANSWER_KEY, JSON.stringify({ url: comparable(formActionHref), at: now }));
  } catch {
    // Without storage the answer may show the redesign; Lectio's write still happened.
  }
}

/**
 * True when this load is the answer to a native postback armed above. The
 * marker is single-use: any load clears it.
 */
export function consumePostbackAnswer(currentHref: string, store: SessionLike | null = session(), now = Date.now()): boolean {
  if (!store) return false;
  let raw: string | null = null;
  try {
    raw = store.getItem(POSTBACK_ANSWER_KEY);
    if (raw) store.removeItem(POSTBACK_ANSWER_KEY);
  } catch {
    return false;
  }
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as { url?: unknown; at?: unknown };
    const fresh = typeof parsed.at === 'number' && now >= parsed.at && now - parsed.at <= POSTBACK_ANSWER_MS;
    return fresh && parsed.url === comparable(currentHref);
  } catch {
    return false;
  }
}

/**
 * Arm the postback marker when this page's own ASP.NET form is submitted
 * (a button) or left through __doPostBack (__EVENTTARGET set). Our hidden
 * iframe writes use their own form and `form.submit()`, which fires no
 * submit event, so they never arm it.
 */
export function watchPostbackAnswer(doc: Document, win: Window, formActionHref: string): void {
  let submitted = false;
  doc.addEventListener(
    'submit',
    (event) => {
      const form = event.target as Element | null;
      if (form?.id !== 'aspnetForm') return;
      submitted = true;
      setTimeout(() => {
        if (event.defaultPrevented) submitted = false;
      }, 0);
    },
    true,
  );
  win.addEventListener(
    'pagehide',
    () => {
      const target = doc.querySelector<HTMLInputElement>('#aspnetForm input[name="__EVENTTARGET"], input[name="__EVENTTARGET"]')?.value ?? '';
      if (submitted || target.trim() !== '') armPostbackAnswer(formActionHref);
    },
    { once: true },
  );
}
