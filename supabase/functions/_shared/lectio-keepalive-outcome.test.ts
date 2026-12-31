import { assertEquals } from "jsr:@std/assert@1"
import { SessionExpiredError, UnsafeRedirectError } from "./lectio-http.ts"
import {
  autologinKey,
  classifyKeepaliveError,
  LectioUnreachableError,
  mustSaveRotatedKey,
} from "./lectio-keepalive-outcome.ts"

const jar = (key?: string) => new Map<string, string>([["ASP.NET_SessionId", "s"], ...(key ? [["autologinkeyV2", key] as [string, string]] : [])])

Deno.test("only an expired session or an undecryptable jar is terminal", () => {
  assertEquals(classifyKeepaliveError(new SessionExpiredError()), { code: "session_expired", terminal: true })
  assertEquals(classifyKeepaliveError(new DOMException("x", "OperationError")), { code: "decrypt_failed", terminal: true })
  assertEquals(classifyKeepaliveError(new Error("lectio_http_503")), { code: "lectio_http_503", terminal: false })
  assertEquals(classifyKeepaliveError(new LectioUnreachableError()), { code: "lectio_unreachable", terminal: false })
})

Deno.test("unknown errors never leak their message", () => {
  assertEquals(classifyKeepaliveError(new Error("secret cookie=abc")), { code: "keepalive_failed", terminal: false })
  assertEquals(classifyKeepaliveError("boom"), { code: "keepalive_failed", terminal: false })
})

Deno.test("a key rotated before a Lectio failure is saved", () => {
  assertEquals(autologinKey(jar("a")), "a")
  assertEquals(mustSaveRotatedKey("a", jar("b"), new Error("lectio_http_503")), true)
  assertEquals(mustSaveRotatedKey("a", jar("b"), new LectioUnreachableError()), true)
})

Deno.test("an unchanged or missing key, or a dead session, is not saved", () => {
  assertEquals(mustSaveRotatedKey("a", jar("a"), new Error("lectio_http_503")), false)
  assertEquals(mustSaveRotatedKey("a", jar(), new Error("lectio_http_503")), false)
  assertEquals(mustSaveRotatedKey("a", jar("b"), new SessionExpiredError()), false)
  assertEquals(mustSaveRotatedKey("a", jar("b"), new UnsafeRedirectError()), false)
})
