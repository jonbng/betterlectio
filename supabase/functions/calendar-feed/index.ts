// Personal iCalendar subscription feed.
//
//   GET /functions/v1/calendar-feed/<64 hex chars>.ics
//
// The path token is a 32-byte random secret minted by
// `create_calendar_feed_token`; only its SHA-256 is stored. The function is
// public (verify_jwt = false) because calendar apps cannot send a JWT, so the
// token is the only credential: it is never logged, an unknown token is a
// plain 404, and the service-role RPC returns nothing but the owning student's
// already-synced schedule. No Lectio requests are made here.
import { createClient } from "npm:@supabase/supabase-js@2.49.8";
import {
  buildCalendar,
  type FeedAssignment,
  type FeedLesson,
  parseFeedToken,
} from "../_shared/ics.ts";

interface FeedPayload {
  student_id: string;
  school_id: number;
  include_homework: boolean;
  subject_names: Record<string, string> | null;
  assignments: FeedAssignment[] | null;
  last_synced_at: string | null;
  lessons: FeedLesson[] | null;
}

const BASE_HEADERS = {
  // The URL is a bearer secret: keep it out of shared caches and referrers.
  "Cache-Control": "private, max-age=900",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};

function text(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { ...BASE_HEADERS, "Content-Type": "text/plain; charset=utf-8", ...extra },
  });
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

const admin = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  { auth: { persistSession: false, autoRefreshToken: false } },
);

Deno.serve(async (req: Request) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return text(405, "Method not allowed", { Allow: "GET, HEAD" });
  }
  if (Deno.env.get("CALENDAR_FEED_ENABLED") === "false") {
    return text(503, "Kalender-abonnementet er midlertidigt slået fra.", { "Retry-After": "3600" });
  }

  const token = parseFeedToken(new URL(req.url).pathname);
  if (!token) return text(404, "Not found");

  const { data, error } = await admin.rpc("get_calendar_feed", {
    p_token_hash: await sha256Hex(token),
  });
  if (error) {
    console.error("calendar-feed lookup failed", { code: error.code, message: error.message });
    return text(503, "Prøv igen senere.", { "Retry-After": "600" });
  }
  if (!data) return text(404, "Not found");

  const feed = data as FeedPayload;
  const body = buildCalendar({
    schoolId: feed.school_id,
    studentId: feed.student_id,
    includeHomework: feed.include_homework !== false,
    subjectNames: feed.subject_names ?? {},
    lessons: feed.lessons ?? [],
    assignments: feed.assignments ?? [],
    lastSyncedAt: feed.last_synced_at,
    now: new Date(),
  });

  // Weak validator over the body minus volatile DTSTAMPs, so unchanged
  // schedules answer 304 to clients that send If-None-Match.
  const etag = `W/"${(await sha256Hex(body.replace(/^DTSTAMP:.*$/gm, ""))).slice(0, 32)}"`;
  const headers = {
    ...BASE_HEADERS,
    "Content-Type": "text/calendar; charset=utf-8",
    "Content-Disposition": 'inline; filename="lectio-skema.ics"',
    ETag: etag,
  };
  if (req.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(req.method === "HEAD" ? null : body, { status: 200, headers });
});
