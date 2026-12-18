// Serial, read-only page fetches for lectio-canary. Pure apart from the
// injected fetch/sleep/clock, so the safety properties are unit-testable.

import { analyzePage, type PageAnalysis } from "./lectio-canary-analyze.ts"
import {
  assertCanaryUrlAllowed,
  CANARY_PAGES,
  type CanaryPage,
  canaryCookieHeader,
  canaryPageUrl,
  classifyRedirect,
  isAutologinCookieName,
  looksAuthenticated,
  looksLikeLoginPage,
  looksLikeMaintenance,
  mergeCanaryCookies,
  stripAutologin,
} from "./lectio-canary-guard.ts"

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 BetterLectio/1.0"
const MAX_HOPS = 3
const MAX_BODY_BYTES = 6 * 1024 * 1024

export type PageOutcome =
  | "ok"
  | "session_dead"
  | "blocked"
  | "http_error"
  | "timeout"
  | "network_error"
  | "unrecognized"
  | "too_large"
  | "lectio_unavailable"
  | "autologin_cookie"
  | "analysis_error"
  | "skipped"

export interface PageFetchResult {
  page: CanaryPage
  outcome: PageOutcome
  httpStatus: number | null
  code: string | null
  durationMs: number
  analysis: PageAnalysis | null
}

export type StopReason =
  | "session_dead"
  | "autologin_cookie"
  | "lectio_unavailable"
  | "deadline"
  | "too_many_errors"
  | "blocked"
  | null

export interface CanaryRunResult {
  pages: PageFetchResult[]
  stopReason: StopReason
  /** Requests actually sent to Lectio (including redirect hops). */
  requests: number
  /** Non-empty autologinkeyV2 Lectio set although the canary never sent K. */
  newAutologinKey: string | null
  autologinCleared: boolean
  sessionIdChanged: boolean
}

export interface RunnerDeps {
  fetch: typeof fetch
  sleep: (ms: number) => Promise<void>
  now: () => number
  random: () => number
  /** Page analysis (injectable so a parser exception can be tested). */
  analyze?: (pageKey: string, html: string) => Promise<PageAnalysis>
}

/**
 * Mutable request counter owned by the caller. It is incremented BEFORE each
 * request is sent, so it is right even when the run throws halfway (the
 * caller records it against the daily run cap).
 */
export interface RequestCounter {
  requests: number
}

export interface RunnerOptions {
  schoolId: string
  /** Decrypted donor jar. Only a K-stripped in-memory copy is ever used. */
  jar: Map<string, string>
  /** Absolute epoch ms after which no new request starts. */
  deadline: number
  gapMs: number
  timeoutMs: number
  pages?: readonly CanaryPage[]
  counter?: RequestCounter
}

export const defaultRunnerDeps: RunnerDeps = {
  fetch: (input, init) => fetch(input, init),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  random: () => Math.random(),
  analyze: analyzePage,
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")
}

function storedAutologinKey(jar: Map<string, string>): string | null {
  for (const [name, value] of jar) if (isAutologinCookieName(name)) return value
  return null
}

export async function runCanaryFetches(opts: RunnerOptions, deps: RunnerDeps = defaultRunnerDeps): Promise<CanaryRunResult> {
  const pages = opts.pages ?? CANARY_PAGES
  const counter = opts.counter ?? { requests: 0 }
  const analyze = deps.analyze ?? analyzePage
  const storedK = storedAutologinKey(opts.jar)
  const jar = stripAutologin(opts.jar)
  const result: CanaryRunResult = {
    pages: [],
    stopReason: null,
    requests: 0,
    newAutologinKey: null,
    autologinCleared: false,
    sessionIdChanged: false,
  }
  let consecutiveErrors = 0

  const skipRest = (from: number) => {
    for (const page of pages.slice(from)) {
      result.pages.push({ page, outcome: "skipped", httpStatus: null, code: result.stopReason, durationMs: 0, analysis: null })
    }
  }

  for (let index = 0; index < pages.length; index++) {
    const page = pages[index]
    if (index > 0) await deps.sleep(opts.gapMs + Math.floor(deps.random() * 1000))
    if (deps.now() + opts.timeoutMs + 1000 > opts.deadline) {
      result.stopReason = "deadline"
      skipRest(index)
      break
    }

    const started = deps.now()
    const done = (outcome: PageOutcome, httpStatus: number | null, code: string | null, analysis: PageAnalysis | null = null) => {
      result.pages.push({ page, outcome, httpStatus, code, durationMs: deps.now() - started, analysis })
    }

    let url = canaryPageUrl(page, opts.schoolId)
    let stop: StopReason = null
    let finished = false
    for (let hop = 0; hop <= MAX_HOPS && !finished; hop++) {
      if (hop === MAX_HOPS) {
        done("blocked", null, "too_many_redirects")
        stop = "blocked"
        break
      }
      // Re-checked on every hop: the guard is the single gate to the network.
      assertCanaryUrlAllowed(url, opts.schoolId)
      let response: Response
      try {
        counter.requests++
        result.requests++
        response = await deps.fetch(url, {
          method: "GET",
          headers: {
            Cookie: canaryCookieHeader(jar),
            "User-Agent": USER_AGENT,
            Referer: "https://www.lectio.dk",
            Accept: "text/html",
          },
          redirect: "manual",
          signal: AbortSignal.timeout(opts.timeoutMs),
        })
      } catch (error) {
        done(isAbort(error) ? "timeout" : "network_error", null, null)
        finished = true
        break
      }

      const cookies = mergeCanaryCookies(jar, response.headers, storedK)
      if (cookies.autologinCleared) result.autologinCleared = true
      if (cookies.sessionIdChanged) result.sessionIdChanged = true
      if (cookies.newAutologinKey) {
        // Lectio issued a key we did not ask for. Stop immediately; the
        // caller decides (under the lease) whether to persist it.
        result.newAutologinKey = cookies.newAutologinKey
        await response.body?.cancel()
        done("autologin_cookie", response.status, null)
        stop = "autologin_cookie"
        break
      }

      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        const location = response.headers.get("location")
        if (!location) {
          done("http_error", response.status, "redirect_without_location")
          finished = true
          break
        }
        const verdict = classifyRedirect(location, new URL(url), opts.schoolId)
        if (verdict.kind === "session_dead") {
          done("session_dead", response.status, "redirect_to_login")
          stop = "session_dead"
          break
        }
        if (verdict.kind === "blocked") {
          done("blocked", response.status, verdict.code)
          stop = "blocked"
          break
        }
        url = canaryPageUrl(verdict.page, opts.schoolId)
        continue
      }

      if (response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504) {
        await response.body?.cancel()
        done("lectio_unavailable", response.status, null)
        stop = "lectio_unavailable"
        break
      }
      if (response.status !== 200) {
        await response.body?.cancel()
        done("http_error", response.status, null)
        finished = true
        break
      }

      const declared = Number(response.headers.get("content-length") ?? "0")
      if (declared > MAX_BODY_BYTES) {
        await response.body?.cancel()
        done("too_large", 200, null)
        finished = true
        break
      }
      // The timeout signal also covers the body read: a slow body is a
      // timeout for this page, never a crash of the whole run.
      let buffer: ArrayBuffer
      try {
        buffer = await response.arrayBuffer()
      } catch (error) {
        done(isAbort(error) ? "timeout" : "network_error", 200, null)
        finished = true
        break
      }
      if (buffer.byteLength > MAX_BODY_BYTES) {
        done("too_large", 200, null)
        finished = true
        break
      }
      const html = new TextDecoder("utf-8").decode(buffer)
      if (looksLikeLoginPage(html)) {
        done("session_dead", 200, "login_page")
        stop = "session_dead"
        break
      }
      if (!looksAuthenticated(html)) {
        if (looksLikeMaintenance(html)) {
          done("lectio_unavailable", 200, "maintenance_page")
          stop = "lectio_unavailable"
        } else {
          done("unrecognized", 200, "no_authenticated_master")
        }
        finished = true
        break
      }
      let analysis: PageAnalysis
      try {
        analysis = await analyze(page.key, html)
      } catch {
        // A parser bug on one page must not discard the pages already fetched.
        // Static code only: the error message could quote page content.
        done("analysis_error", 200, null)
        finished = true
        break
      }
      done("ok", 200, null, analysis)
      finished = true
    }

    if (stop) {
      result.stopReason = stop
      skipRest(index + 1)
      break
    }
    const last = result.pages[result.pages.length - 1]
    consecutiveErrors = last.outcome === "ok" ? 0 : consecutiveErrors + 1
    if (consecutiveErrors >= 2) {
      result.stopReason = "too_many_errors"
      skipRest(index + 1)
      break
    }
  }
  return result
}
