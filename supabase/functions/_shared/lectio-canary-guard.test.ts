import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1"
import {
  assertCanaryUrlAllowed,
  CANARY_PAGES,
  CanaryGuardError,
  canaryGrantId,
  canaryCookieHeader,
  canaryPageUrl,
  classifyRedirect,
  LECTIO_RO_DENY,
  looksAuthenticated,
  looksLikeLoginPage,
  mergeCanaryCookies,
  stripAutologin,
} from "./lectio-canary-guard.ts"
import { runCanaryFetches, type RunnerDeps } from "./lectio-canary-runner.ts"

const SCHOOL = "94"

Deno.test("deny regex is byte-identical to plan/tools/lectio-ro", async () => {
  const path = new URL("../../../../plan/tools/lectio-ro", import.meta.url)
  let script: string
  try {
    script = await Deno.readTextFile(path)
  } catch {
    return // lectio-ro lives outside this repo; skip when it is not checked out next to it.
  }
  const m = /deny='([^']+)'/.exec(script)
  assert(m, "deny= line not found in lectio-ro")
  assertEquals(LECTIO_RO_DENY.source, m[1])
})

Deno.test("every allowlisted page passes the guard and the lectio-ro denylist", () => {
  for (const page of CANARY_PAGES) {
    const url = canaryPageUrl(page, SCHOOL)
    assertEquals(assertCanaryUrlAllowed(url, SCHOOL).key, page.key)
    assert(!LECTIO_RO_DENY.test(url.toLowerCase()), url)
  }
})

Deno.test("guard blocks side-effect, non-allowlisted and foreign URLs", () => {
  const blocked = [
    "https://www.lectio.dk/lectio/94/logout.aspx",
    "https://www.lectio.dk/lectio/94/beskeder2.aspx?type=visbesked&id=123",
    "https://www.lectio.dk/lectio/94/beskeder2.aspx?mappeid=-70", // query strings are never allowed
    "https://www.lectio.dk/lectio/94/ElevAflevering.aspx?elevid=1&exerciseid=2",
    "https://www.lectio.dk/lectio/94/dokumenthent.aspx?documentid=1",
    "https://www.lectio.dk/lectio/94/SkemaNy.aspx?week=512026",
    "https://www.lectio.dk/lectio/94/privat_aftale.aspx",
    "https://www.lectio.dk/lectio/94/studentIndstillinger.aspx",
    "https://www.lectio.dk/lectio/52/forside.aspx", // other school
    "http://www.lectio.dk/lectio/94/forside.aspx",
    "https://lectio.dk/lectio/94/forside.aspx",
    "https://www.lectio.dk.evil.example/lectio/94/forside.aspx",
    "https://user:pw@www.lectio.dk/lectio/94/forside.aspx",
    "https://www.lectio.dk:8443/lectio/94/forside.aspx",
    "https://www.lectio.dk/lectio/94/forside.aspx#__doPostBack",
    "not a url",
  ]
  for (const url of blocked) {
    assertThrows(() => assertCanaryUrlAllowed(url, SCHOOL), CanaryGuardError, undefined, url)
  }
  assertThrows(() => canaryPageUrl(CANARY_PAGES[0], "94/../logout.aspx?"), CanaryGuardError)
})

Deno.test("redirects: login/UniLogin = session_dead, allowlisted = follow, else blocked", () => {
  const base = new URL("https://www.lectio.dk/lectio/94/forside.aspx")
  assertEquals(classifyRedirect("/lectio/94/login.aspx?prevurl=forside.aspx", base, SCHOOL).kind, "session_dead")
  assertEquals(classifyRedirect("https://broker.unilogin.dk/auth/realms/x", base, SCHOOL).kind, "session_dead")
  assertEquals(classifyRedirect("/lectio/94/default.aspx", base, SCHOOL).kind, "session_dead")
  const follow = classifyRedirect("/lectio/94/SkemaNy.aspx", base, SCHOOL)
  assertEquals(follow.kind === "follow" && follow.page.key, "skema")
  assertEquals(classifyRedirect("/lectio/94/logout.aspx", base, SCHOOL).kind, "blocked")
  assertEquals(classifyRedirect("https://evil.example/", base, SCHOOL).kind, "blocked")
})

Deno.test("cookie header never contains the autologin key", () => {
  const jar = new Map([
    ["ASP.NET_SessionId", "S1"],
    ["autologinkeyV2", "K1"],
    ["AutoLoginKeyV2", "K2"],
    ["isloggedin3", "Y"],
    ["evil", "a;autologinkeyV2=K3"],
  ])
  const header = canaryCookieHeader(jar)
  assert(!/autologin/i.test(header))
  assert(!header.includes("K1") && !header.includes("K2") && !header.includes("K3"))
  assert(header.includes("ASP.NET_SessionId=S1"))
  assertEquals(stripAutologin(jar).has("autologinkeyV2"), false)
  assertEquals(jar.get("autologinkeyV2"), "K1", "the stored jar is not mutated")
})

Deno.test("Set-Cookie merge: K never enters the jar; rotation and revocation are reported", () => {
  const jar = new Map([["ASP.NET_SessionId", "S1"], ["LastAuthenticatedPageLoad2", "t1"]])
  const h = new Headers()
  h.append("set-cookie", "autologinkeyV2=K-NEW; path=/; secure")
  h.append("set-cookie", "LastAuthenticatedPageLoad2=t2; path=/")
  h.append("set-cookie", "ASP.NET_SessionId=; path=/")
  const s = mergeCanaryCookies(jar, h, "K-OLD")
  assertEquals(s.newAutologinKey, "K-NEW")
  assertEquals(jar.has("autologinkeyV2"), false)
  assertEquals(jar.get("LastAuthenticatedPageLoad2"), "t2")
  assertEquals(jar.get("ASP.NET_SessionId"), "S1", "empty primary cookie never deletes")
  const h2 = new Headers()
  h2.append("set-cookie", "autologinkeyV2=; path=/")
  h2.append("set-cookie", "autologinkeyV2=K-OLD; path=/")
  const s2 = mergeCanaryCookies(jar, h2, "K-OLD")
  assertEquals(s2.autologinCleared, true)
  assertEquals(s2.newAutologinKey, null, "re-sending the stored key is not a rotation")
})

Deno.test("login and authenticated page detection (no bare 'unilogin' false positive)", () => {
  assert(looksLikeLoginPage(`<input name="m$Content$username">`))
  assert(looksLikeLoginPage(`<h1>Loginvælger</h1>`))
  assert(!looksLikeLoginPage(`<div id="s_m_Content_Content_x">Log ind med UniLogin-link i menuen</div>`))
  assert(looksAuthenticated(`<div id="s_m_Content_Content_x"></div>`))
  assert(!looksAuthenticated(`<div id="m_Content_x"></div>`))
})

// ── Runner safety (synthetic responses, fake fetch) ─────────────────────

const AUTH_PAGE = `<html><body><div id="s_m_Content_Content_x"><table id="s_m_Content_Content_ExerciseGV"><tr><th>Opgavetitel</th><th>Frist</th></tr></table></div></body></html>`

function fakeDeps(handler: (url: string, init: RequestInit) => Response): { deps: RunnerDeps; calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = []
  let clock = 0
  return {
    calls,
    deps: {
      fetch: (input, init) => {
        const url = String(input)
        calls.push({ url, init: init ?? {} })
        return Promise.resolve(handler(url, init ?? {}))
      },
      sleep: (ms) => {
        clock += ms
        return Promise.resolve()
      },
      now: () => clock,
      random: () => 0,
    },
  }
}

const donorJar = () => new Map([["ASP.NET_SessionId", "S1"], ["autologinkeyV2", "K1"], ["isloggedin3", "Y"]])

Deno.test("runner: GET only, serial, allowlist only, K never sent", async () => {
  const { deps, calls } = fakeDeps(() => new Response(AUTH_PAGE, { status: 200 }))
  const run = await runCanaryFetches({ schoolId: SCHOOL, jar: donorJar(), deadline: 1e9, gapMs: 2000, timeoutMs: 15000 }, deps)
  assertEquals(calls.length, CANARY_PAGES.length)
  for (const call of calls) {
    assertEquals(call.init.method, "GET")
    assertEquals(call.init.redirect, "manual")
    assertEquals(call.init.body, undefined)
    const cookie = new Headers(call.init.headers).get("cookie") ?? ""
    assert(!/autologin/i.test(cookie) && !cookie.includes("K1"), cookie)
    assertCanaryUrlAllowed(call.url, SCHOOL)
  }
  assertEquals(run.stopReason, null)
  assertEquals(run.pages.filter((p) => p.outcome === "ok").length, CANARY_PAGES.length)
})

Deno.test("runner: redirect to login stops immediately as session_dead without logging in", async () => {
  const { deps, calls } = fakeDeps(() =>
    new Response(null, { status: 302, headers: { location: "/lectio/94/login.aspx?prevurl=forside.aspx" } })
  )
  const run = await runCanaryFetches({ schoolId: SCHOOL, jar: donorJar(), deadline: 1e9, gapMs: 2000, timeoutMs: 15000 }, deps)
  assertEquals(calls.length, 1, "login page itself is never requested")
  assertEquals(run.stopReason, "session_dead")
  assertEquals(run.pages[0].outcome, "session_dead")
  assert(run.pages.slice(1).every((p) => p.outcome === "skipped"))
})

Deno.test("runner: login HTML on 200 is also session_dead", async () => {
  const { deps, calls } = fakeDeps(() => new Response(`<input name="m$Content$username">`, { status: 200 }))
  const run = await runCanaryFetches({ schoolId: SCHOOL, jar: donorJar(), deadline: 1e9, gapMs: 0, timeoutMs: 15000 }, deps)
  assertEquals(calls.length, 1)
  assertEquals(run.stopReason, "session_dead")
})

Deno.test("runner: an unexpected new autologin key stops the run and is surfaced", async () => {
  const { deps, calls } = fakeDeps(() =>
    new Response(AUTH_PAGE, { status: 200, headers: { "set-cookie": "autologinkeyV2=K2; path=/" } })
  )
  const run = await runCanaryFetches({ schoolId: SCHOOL, jar: donorJar(), deadline: 1e9, gapMs: 0, timeoutMs: 15000 }, deps)
  assertEquals(calls.length, 1)
  assertEquals(run.stopReason, "autologin_cookie")
  assertEquals(run.newAutologinKey, "K2")
})

Deno.test("runner: redirect off the allowlist is blocked, never fetched", async () => {
  const { deps, calls } = fakeDeps(() => new Response(null, { status: 302, headers: { location: "/lectio/94/logout.aspx" } }))
  const run = await runCanaryFetches({ schoolId: SCHOOL, jar: donorJar(), deadline: 1e9, gapMs: 0, timeoutMs: 15000 }, deps)
  assertEquals(calls.length, 1)
  assertEquals(run.stopReason, "blocked")
})

Deno.test("runner: respects the deadline and stops after repeated errors", async () => {
  const slow = fakeDeps(() => new Response(AUTH_PAGE, { status: 200 }))
  const run = await runCanaryFetches({ schoolId: SCHOOL, jar: donorJar(), deadline: 20_000, gapMs: 2000, timeoutMs: 15000 }, slow.deps)
  assertEquals(run.stopReason, "deadline")
  assert(slow.calls.length < CANARY_PAGES.length)

  const failing = fakeDeps(() => new Response("oops", { status: 500 }))
  const run2 = await runCanaryFetches({ schoolId: SCHOOL, jar: donorJar(), deadline: 1e9, gapMs: 0, timeoutMs: 15000 }, failing.deps)
  assertEquals(failing.calls.length, 2)
  assertEquals(run2.stopReason, "too_many_errors")
})

Deno.test("runner: 503 / maintenance stops without hammering", async () => {
  const { deps, calls } = fakeDeps(() => new Response("", { status: 503 }))
  const run = await runCanaryFetches({ schoolId: SCHOOL, jar: donorJar(), deadline: 1e9, gapMs: 0, timeoutMs: 15000 }, deps)
  assertEquals(calls.length, 1)
  assertEquals(run.stopReason, "lectio_unavailable")
})

Deno.test("canaryGrantId fails closed unless an exact UUID is configured", () => {
  assertEquals(canaryGrantId(undefined), null)
  assertEquals(canaryGrantId(null), null)
  assertEquals(canaryGrantId(""), null)
  assertEquals(canaryGrantId("   "), null)
  assertEquals(canaryGrantId("true"), null)
  assertEquals(canaryGrantId("0db505a6-79ac-4d09-b219-a7a8b6fd470d,08c26d66-b27c-4e2a-ae6d-7c11c1e85c02"), null)
  assertEquals(canaryGrantId("0db505a6-79ac-4d09-b219-a7a8b6fd470"), null)
  assertEquals(canaryGrantId("' or 1=1 --"), null)
  assertEquals(canaryGrantId("0db505a6-79ac-4d09-b219-a7a8b6fd470d"), "0db505a6-79ac-4d09-b219-a7a8b6fd470d")
  assertEquals(canaryGrantId(" 0DB505A6-79AC-4D09-B219-A7A8B6FD470D\n"), "0db505a6-79ac-4d09-b219-a7a8b6fd470d")
})

Deno.test("lectio-canary passes only the pinned grant id to the claim RPC (no fallback)", async () => {
  const source = await Deno.readTextFile(new URL("../lectio-canary/index.ts", import.meta.url))
  assert(source.includes("p_grant_id: grantIdSetting,"))
  assert(!/LECTIO_CANARY_GRANT_ID"\)\s*\|\|\s*null/.test(source))
  // The config_missing exit sits before the run cap, the claim and any fetch.
  const exit = source.indexOf('skipped: "config_missing"')
  assert(exit > 0)
  assert(exit < source.indexOf("claim_lectio_session_for_canary\""))
  assert(exit < source.indexOf("runCanaryFetches({"))
})
