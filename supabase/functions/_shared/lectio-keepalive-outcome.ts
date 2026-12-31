// Pure decisions for lectio-session-keepalive, kept apart from Deno.serve so
// they can be tested without Lectio or Supabase.

import { SessionExpiredError, UnsafeRedirectError } from "./lectio-http.ts"

const AUTOLOGIN_COOKIE = "autologinkeyv2"

export interface KeepaliveFailure {
  code: string
  /** The stored session is unusable; retrying cannot help. */
  terminal: boolean
}

export function autologinKey(jar: Map<string, string>): string | null {
  for (const [name, value] of jar) {
    if (name.toLowerCase() === AUTOLOGIN_COOKIE) return value || null
  }
  return null
}

/**
 * Lectio's autologin key is single use: once it has issued a new one, the old
 * one must never be sent again (reuse logs the student out everywhere). So a
 * jar with a new key has to be stored even when Lectio then fails.
 */
export function mustSaveRotatedKey(before: string | null, jar: Map<string, string>, error: unknown): boolean {
  if (error instanceof SessionExpiredError || error instanceof UnsafeRedirectError) return false
  const after = autologinKey(jar)
  return after !== null && after !== before
}

/**
 * `lectio_http_5xx`, `lectio_http_429` and `lectio_unreachable` mean Lectio is
 * down, not that the session is dead; fail_lectio_session_keepalive keeps
 * retrying those instead of disabling the credential after five attempts.
 */
export function classifyKeepaliveError(error: unknown): KeepaliveFailure {
  if (error instanceof SessionExpiredError) return { code: "session_expired", terminal: true }
  if (error instanceof DOMException && error.name === "OperationError") return { code: "decrypt_failed", terminal: true }
  if (error instanceof LectioUnreachableError) return { code: "lectio_unreachable", terminal: false }
  if (error instanceof Error && /^lectio_http_\d+$/.test(error.message)) return { code: error.message, terminal: false }
  return { code: "keepalive_failed", terminal: false }
}

/** The request to Lectio itself failed (DNS, connect, reset), so there is no HTTP status. */
export class LectioUnreachableError extends Error {
  constructor() {
    super("Lectio unreachable")
    this.name = "LectioUnreachableError"
  }
}
