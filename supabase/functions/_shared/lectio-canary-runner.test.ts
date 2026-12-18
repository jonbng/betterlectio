import { assert, assertEquals } from "jsr:@std/assert@1"
import { CANARY_PAGES } from "./lectio-canary-guard.ts"
import { type RequestCounter, runCanaryFetches, type RunnerDeps } from "./lectio-canary-runner.ts"
import { analyzePage } from "./lectio-canary-analyze.ts"

// Runner robustness (C7). Synthetic responses and a fake fetch only: nothing
// here ever reaches the network.

const SCHOOL = "94"
const AUTH_PAGE = `<html><body><div id="s_m_Content_Content_x"><table id="s_m_Content_Content_ExerciseGV"><tr><th>Opgavetitel</th><th>Frist</th></tr></table></div></body></html>`
const donorJar = () => new Map([["ASP.NET_SessionId", "S1"], ["autologinkeyV2", "K1"]])

function deps(handler: (url: string, index: number) => Response, extra: Partial<RunnerDeps> = {}): { deps: RunnerDeps; calls: string[] } {
  const calls: string[] = []
  let clock = 0
  return {
    calls,
    deps: {
      fetch: (input) => {
        const url = String(input)
        calls.push(url)
        return Promise.resolve(handler(url, calls.length - 1))
      },
      sleep: (ms) => {
        clock += ms
        return Promise.resolve()
      },
      now: () => clock,
      random: () => 0,
      ...extra,
    },
  }
}

/** A 200 response whose body stream fails halfway (e.g. the timeout fires during the body read). */
function brokenBody(errorName: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("<html><body>"))
      controller.error(new DOMException("body read aborted", errorName))
    },
  })
  return new Response(stream, { status: 200 })
}

const opts = (counter?: RequestCounter) => ({ schoolId: SCHOOL, jar: donorJar(), deadline: 1e9, gapMs: 0, timeoutMs: 15000, counter })

Deno.test("C7: a parser exception on one page keeps the earlier pages and the request count", async () => {
  let analyzed = 0
  const counter: RequestCounter = { requests: 0 }
  const d = deps(() => new Response(AUTH_PAGE, { status: 200 }), {
    analyze: (key, html) => {
      analyzed++
      if (key === "skema") return Promise.reject(new Error("parser bug quoting <td>Anna</td>"))
      return analyzePage(key, html)
    },
  })
  const run = await runCanaryFetches(opts(counter), d.deps)
  assertEquals(run.pages.length, CANARY_PAGES.length)
  assertEquals(run.pages[0].outcome, "ok")
  assert(run.pages[0].analysis, "earlier page analysis is kept")
  const skema = run.pages.find((p) => p.page.key === "skema")!
  assertEquals([skema.outcome, skema.httpStatus, skema.code, skema.analysis], ["analysis_error", 200, null, null])
  assertEquals(run.pages.filter((p) => p.outcome === "ok").length, CANARY_PAGES.length - 1, "later pages still run")
  assertEquals(run.stopReason, null)
  assertEquals(run.requests, CANARY_PAGES.length)
  assertEquals(counter.requests, CANARY_PAGES.length)
  assertEquals(analyzed, CANARY_PAGES.length)
  assert(!JSON.stringify(run.pages.map((p) => [p.outcome, p.code])).includes("Anna"), "the error message is not kept")
})

Deno.test("C7: a body-read timeout is a per-page timeout, not a crashed run", async () => {
  const d = deps((_url, i) => i === 1 ? brokenBody("TimeoutError") : new Response(AUTH_PAGE, { status: 200 }))
  const run = await runCanaryFetches(opts(), d.deps)
  assertEquals(run.pages[0].outcome, "ok")
  assertEquals(run.pages[1].outcome, "timeout")
  assertEquals(run.pages[2].outcome, "ok")
  assertEquals(run.requests, CANARY_PAGES.length)
  const network = await runCanaryFetches(opts(), deps((_u, i) => i === 0 ? brokenBody("NetworkError") : new Response(AUTH_PAGE)).deps)
  assertEquals(network.pages[0].outcome, "network_error")
})

Deno.test("C7: two analysis errors in a row stop the run (a systematic parser bug does not hammer Lectio)", async () => {
  const d = deps(() => new Response(AUTH_PAGE, { status: 200 }), { analyze: () => Promise.reject(new Error("x")) })
  const run = await runCanaryFetches(opts(), d.deps)
  assertEquals(d.calls.length, 2)
  assertEquals(run.stopReason, "too_many_errors")
  assertEquals(run.pages.slice(2).every((p) => p.outcome === "skipped"), true)
})

Deno.test("C7: the caller's request counter survives a throw out of the runner", async () => {
  const counter: RequestCounter = { requests: 0 }
  let sleeps = 0
  const d = deps(() => new Response(AUTH_PAGE, { status: 200 }), {
    // The worker dies between page 3 and 4.
    sleep: () => (++sleeps === 3 ? Promise.reject(new Error("worker killed")) : Promise.resolve()),
  })
  let threw = false
  try {
    await runCanaryFetches(opts(counter), d.deps)
  } catch {
    threw = true
  }
  assert(threw)
  assertEquals(d.calls.length, 3)
  assertEquals(counter.requests, 3, "requests sent before the throw stay counted")
})

Deno.test("C7: redirect hops are counted as requests", async () => {
  const counter: RequestCounter = { requests: 0 }
  const d = deps((url) =>
    url.endsWith("forside.aspx") && !url.includes("hop")
      ? new Response(null, { status: 302, headers: { location: "/lectio/94/forside.aspx" } })
      : new Response(AUTH_PAGE, { status: 200 })
  )
  const run = await runCanaryFetches({ ...opts(counter), pages: CANARY_PAGES.slice(0, 1) }, d.deps)
  assertEquals(run.pages[0].outcome, "blocked", "a redirect loop ends at the hop limit")
  assertEquals(counter.requests, d.calls.length)
  assertEquals(run.requests, d.calls.length)
})

Deno.test("lectio-canary never lowers lectio_requests to 0 and finalizes abandoned runs first", async () => {
  const source = await Deno.readTextFile(new URL("../lectio-canary/index.ts", import.meta.url))
  assert(!/lectio_requests:\s*0\b/.test(source), "no write of lectio_requests: 0")
  assert(source.includes("counter,"), "the runner gets the shared counter")
  const abandoned = source.indexOf("await finalizeAbandonedRuns(admin)")
  assert(abandoned > 0)
  assert(abandoned < source.indexOf('.insert({ trigger: source, status: "running" })'), "abandoned rows are closed before a new run starts")
  assert(source.includes('skip_reason: "abandoned"'))
})
