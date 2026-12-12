// Read-only guard for the Lectio change radar canary (lectio-canary).
//
// The canary uses a consented donor session (a real student's account), so
// every request it can make is pinned down here:
// - GET only (the fetch helper hard-codes the method; nothing here builds a body);
// - https://www.lectio.dk only, school id from the grant;
// - an exact allowlist of list pages, with no query strings at all;
// - the same deny regex as plan/tools/lectio-ro (kept byte-identical, tested),
//   applied to every request URL and every redirect target;
// - the autologin cookie (autologinkeyV2, "K") is NEVER sent: without K a
//   dead ASP.NET session cannot be revived by Lectio, so the canary can never
//   rotate or replay K. Only lectio-session-keepalive ever presents K.

export interface CanaryPage {
  /** stable key stored in the database */
  key: string
  /** path below /lectio/{school}/ */
  path: string
  label: string
}

/** Fixed order: forside first (cheapest liveness signal), then the list pages. */
export const CANARY_PAGES: readonly CanaryPage[] = [
  { key: "forside", path: "forside.aspx", label: "Forside" },
  { key: "skema", path: "SkemaNy.aspx", label: "Skema (denne uge)" },
  { key: "opgaver", path: "OpgaverElev.aspx", label: "Opgaver" },
  { key: "lektier", path: "material_lektieoversigt.aspx", label: "Lektier" },
  { key: "beskeder", path: "beskeder2.aspx", label: "Beskeder (indbakke, liste)" },
  { key: "karakterer", path: "grades/grade_report.aspx", label: "Karakterer" },
  { key: "fravaer", path: "subnav/fravaerelev.aspx", label: "Fravær oversigt" },
  { key: "fravaer_aarsager", path: "subnav/fravaerelev_fravaersaarsager.aspx", label: "Fraværsårsager" },
  { key: "dokumenter", path: "DokumentOversigt.aspx", label: "Dokumenter (rod)" },
] as const

/** Identical to the deny regex in plan/tools/lectio-ro (matched on the lowercased URL). */
export const LECTIO_RO_DENY =
  /logout|logoff|log_off|afslut|beskeder2\.aspx.*(id=|thread|mitid|nybesked|besked=|reply|svar)|showthread|nybesked|slet|delete|remove|opret|create|rediger|edit|aendr|gem|save|submit|aflever|upload|besvar|spoergeskema.*(svar|besvar)|tilmeld|afmeld|accept|godkend|confirm|bekraeft|postback|__eventtarget|mark/

const LECTIO_HOST = "www.lectio.dk"

export class CanaryGuardError extends Error {
  constructor(readonly code: string) {
    super(`lectio-canary guard: ${code}`)
    this.name = "CanaryGuardError"
  }
}

export function assertSchoolId(schoolId: string | number): string {
  const s = String(schoolId)
  if (!/^[1-9]\d{0,5}$/.test(s)) throw new CanaryGuardError("bad_school_id")
  return s
}

export function canaryPageUrl(page: CanaryPage, schoolId: string | number): string {
  return `https://${LECTIO_HOST}/lectio/${assertSchoolId(schoolId)}/${page.path}`
}

/** The allowlisted page a URL corresponds to, or null. Case-insensitive path match. */
export function matchAllowlistedPage(url: URL, schoolId: string | number): CanaryPage | null {
  const school = assertSchoolId(schoolId)
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== LECTIO_HOST) return null
  if (url.port !== "" || url.username !== "" || url.password !== "") return null
  if (url.search !== "" || url.hash !== "") return null
  const path = url.pathname.toLowerCase()
  for (const page of CANARY_PAGES) {
    if (path === `/lectio/${school}/${page.path}`.toLowerCase()) return page
  }
  return null
}

/**
 * Throws unless `rawUrl` is an allowlisted canary page that also passes the
 * lectio-ro denylist. Call before EVERY request, including redirect hops.
 */
export function assertCanaryUrlAllowed(rawUrl: string, schoolId: string | number): CanaryPage {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new CanaryGuardError("unparseable_url")
  }
  if (LECTIO_RO_DENY.test(rawUrl.toLowerCase())) throw new CanaryGuardError("denied_by_lectio_ro_rule")
  const page = matchAllowlistedPage(url, schoolId)
  if (!page) throw new CanaryGuardError("not_allowlisted")
  return page
}

export type RedirectVerdict =
  | { kind: "follow"; page: CanaryPage }
  | { kind: "session_dead" }
  | { kind: "blocked"; code: string }

/** Login / UniLogin / school-chooser targets mean the ASP.NET session is gone. */
export function isLoginLocation(url: URL): boolean {
  const host = url.hostname.toLowerCase()
  if (host === "unilogin.dk" || host.endsWith(".unilogin.dk")) return true
  if (host === "mitid.dk" || host.endsWith(".mitid.dk")) return true
  if (host !== LECTIO_HOST) return false
  const path = url.pathname.toLowerCase()
  return /\/(login|login_list|loginv[a-z]*|default)\.aspx$/.test(path) || /\/lectio\/?$/.test(path)
}

/**
 * Decide what to do with a 3xx Location. Never follows to a login page (and
 * so never "logs in"); never follows anywhere outside the allowlist.
 */
export function classifyRedirect(location: string, base: URL, schoolId: string | number): RedirectVerdict {
  let next: URL
  try {
    next = new URL(location, base)
  } catch {
    return { kind: "blocked", code: "unparseable_redirect" }
  }
  if (isLoginLocation(next)) return { kind: "session_dead" }
  try {
    return { kind: "follow", page: assertCanaryUrlAllowed(next.toString(), schoolId) }
  } catch (error) {
    return { kind: "blocked", code: error instanceof CanaryGuardError ? `redirect_${error.code}` : "redirect_blocked" }
  }
}

// ── Grant pinning ─────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The single consented grant the canary may use (Edge secret
 * LECTIO_CANARY_GRANT_ID), or null when unset/malformed. Null means the
 * canary must fail closed: record config_missing and send no Lectio request.
 * There is deliberately no fallback to "some other grant".
 */
export function canaryGrantId(raw: string | undefined | null): string | null {
  const value = (raw ?? "").trim()
  return UUID_RE.test(value) ? value.toLowerCase() : null
}

// ── Cookies ───────────────────────────────────────────────────────────────

export function isAutologinCookieName(name: string): boolean {
  return /^autologinkey/i.test(name.trim())
}

/** A copy of the donor jar without any autologin cookie. */
export function stripAutologin(jar: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>()
  for (const [name, value] of jar) if (!isAutologinCookieName(name)) out.set(name, value)
  return out
}

/** Cookie header for a canary request. Throws if K could ever slip through. */
export function canaryCookieHeader(jar: Map<string, string>): string {
  const header = Array.from(stripAutologin(jar).entries())
    .filter(([name, value]) => /^[A-Za-z0-9_.\-$!#%&'*+^`|~]+$/.test(name) && !/[;\r\n]/.test(value))
    .map(([name, value]) => `${name}=${value}`)
    .join("; ")
  if (/autologinkey/i.test(header)) throw new CanaryGuardError("autologin_cookie_in_header")
  return header
}

export interface SetCookieSummary {
  /** Non-empty autologinkeyV2 value Lectio tried to set (should never happen without K). */
  newAutologinKey: string | null
  /** Lectio sent an empty autologinkeyV2 (revocation signal). */
  autologinCleared: boolean
  /** Lectio replaced the ASP.NET session id (the canary never persists this). */
  sessionIdChanged: boolean
}

function parseSetCookie(headers: Headers): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const raw of headers.getSetCookie()) {
    const head = raw.split(";", 1)[0] ?? ""
    const eq = head.indexOf("=")
    if (eq < 0) continue
    const name = head.slice(0, eq).trim()
    if (name) out.push([name, head.slice(eq + 1).trim()])
  }
  return out
}

/**
 * Merge Set-Cookie into the canary's IN-MEMORY jar (never persisted), and
 * report anything touching the primary cookies. Autologin cookies are never
 * added to the in-memory jar, and empty primary cookies never delete entries
 * (same replay-detection rule as _shared/lectio-http.ts).
 */
export function mergeCanaryCookies(
  jar: Map<string, string>,
  headers: Headers,
  storedAutologinKey: string | null,
): SetCookieSummary {
  const summary: SetCookieSummary = { newAutologinKey: null, autologinCleared: false, sessionIdChanged: false }
  for (const [name, value] of parseSetCookie(headers)) {
    if (isAutologinCookieName(name)) {
      if (value === "") summary.autologinCleared = true
      else if (value !== storedAutologinKey) summary.newAutologinKey = value
      continue
    }
    if (name === "ASP.NET_SessionId") {
      if (value === "") continue
      if (jar.get(name) !== value) summary.sessionIdChanged = true
    }
    if (value === "") jar.delete(name)
    else jar.set(name, value)
  }
  return summary
}

// ── Page classification ──────────────────────────────────────────────────

/** Login markers (deliberately without a bare "unilogin" match, which normal pages contain). */
export function looksLikeLoginPage(html: string): boolean {
  return /name="m\$Content\$username"/i.test(html) ||
    /id="m_Content_password"/i.test(html) ||
    /Loginv(æ|ae|&aelig;)lger/i.test(html) ||
    /id="m_Content_loginLinks"/i.test(html)
}

/** Authenticated Lectio pages render the student master page (s_m_ prefix). */
export function looksAuthenticated(html: string): boolean {
  return /id="s_m_(Content|masterfooter|HeaderContent)/.test(html)
}

export function looksLikeMaintenance(html: string): boolean {
  return /midlertidigt\s+(lukket|utilg(æ|ae)ngelig)|under\s+vedligehold|robot/i.test(html) && !looksAuthenticated(html)
}
