// RFC 5545 (iCalendar) generation for the personal calendar subscription feed.
//
// Pure functions only: no Deno/Supabase APIs, so the module is unit-testable
// and the edge function stays a thin I/O wrapper. Lessons are stored as
// Copenhagen wall-clock times ("08:10") on a calendar date, so they are emitted
// with TZID=Europe/Copenhagen and never converted through UTC; the bundled
// VTIMEZONE lets clients place them correctly on both sides of a DST change.

export const FEED_TIMEZONE = "Europe/Copenhagen";
const CRLF = "\r\n";
const MAX_LINE_OCTETS = 75;

export interface FeedLesson {
  lesson_key: string;
  lesson_date: string; // YYYY-MM-DD (Copenhagen calendar date)
  start_time: string; // "HH:MM" or "" for all-day
  end_time: string;
  title: string;
  teacher: string | null;
  room: string | null;
  status: string; // normal | cancelled | changed | moved
  notes: string | null;
  homework: string | null;
  updated_at: string | null; // ISO timestamp
}

export interface FeedAssignment {
  id: string;
  title: string;
  hold: string | null;
  deadline: string; // ISO timestamp (absolute instant)
  status: string | null; // venter | mangler | afleveret
}

export interface FeedInput {
  schoolId: number;
  studentId: string;
  includeHomework: boolean;
  subjectNames: Record<string, string>;
  lessons: FeedLesson[];
  assignments: FeedAssignment[];
  /** Most recent schedule sync for this student, ISO; null = never. */
  lastSyncedAt: string | null;
  /** Generation instant, used for DTSTAMP fallbacks and staleness. */
  now: Date;
  calendarName?: string;
}

// ── Low-level RFC 5545 helpers ─────────────────────────────────────────

/** Escape a TEXT value (RFC 5545 §3.3.11). */
export function escapeText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

const encoder = new TextEncoder();

function octets(char: string): number {
  return encoder.encode(char).length;
}

/**
 * Fold a content line to at most 75 octets per physical line (RFC 5545 §3.1).
 * Continuation lines start with a single space, which counts towards their 75
 * octets. Never splits a UTF-8 multi-byte sequence or a surrogate pair.
 */
export function foldLine(line: string): string {
  if (encoder.encode(line).length <= MAX_LINE_OCTETS) return line;
  const parts: string[] = [];
  let current = "";
  let currentOctets = 0;
  let limit = MAX_LINE_OCTETS;
  for (const char of line) { // iterates by code point
    const size = octets(char);
    if (currentOctets + size > limit) {
      parts.push(current);
      current = "";
      currentOctets = 0;
      limit = MAX_LINE_OCTETS - 1; // leading space on continuation lines
    }
    current += char;
    currentOctets += size;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Lectio tooltips are sometimes double-escaped (`&amp;`). Decode the basics. */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X"
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

function cleanText(value: string | null | undefined): string {
  if (!value) return "";
  return decodeEntities(value)
    // Strip control characters that are illegal in iCalendar TEXT.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** UTC DATE-TIME form: 20261214T071000Z. Returns null for invalid input. */
export function formatUtc(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function parseIsoDate(value: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    return null;
  }
  return { y, m, d };
}

/** "8:10" / "08:10" -> minutes since midnight; null when not a clock time. */
export function parseClock(value: string | null | undefined): number | null {
  const match = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(value ?? "");
  if (!match) return null;
  const h = Number(match[1]);
  const min = Number(match[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null;
  return h * 60 + min;
}

function formatDate(y: number, m: number, d: number): string {
  return `${pad(y, 4)}${pad(m)}${pad(d)}`;
}

function addDays(y: number, m: number, d: number, days: number) {
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

function localDateTime(y: number, m: number, d: number, minutes: number): string {
  // 24:00 is legal in Lectio-land ("til 24:00") but not in iCalendar.
  const dayShift = Math.floor(minutes / 1440);
  const rest = minutes % 1440;
  const day = addDays(y, m, d, dayShift);
  return `${formatDate(day.y, day.m, day.d)}T${pad(Math.floor(rest / 60))}${pad(rest % 60)}00`;
}

/** The Europe/Copenhagen VTIMEZONE (EU rules since 1996). */
export function copenhagenVTimezone(): string[] {
  return [
    "BEGIN:VTIMEZONE",
    `TZID:${FEED_TIMEZONE}`,
    `X-LIC-LOCATION:${FEED_TIMEZONE}`,
    "BEGIN:DAYLIGHT",
    "TZOFFSETFROM:+0100",
    "TZOFFSETTO:+0200",
    "TZNAME:CEST",
    "DTSTART:19700329T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:+0200",
    "TZOFFSETTO:+0100",
    "TZNAME:CET",
    "DTSTART:19701025T030000",
    "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
}

/** UID-safe token: keeps the lesson key stable but strips anything odd. */
function uidPart(value: string): string {
  return value.trim().replace(/[^A-Za-z0-9._-]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

// ── Domain mapping ─────────────────────────────────────────────────────

/** Display name for a Lectio hold/title, using the student's own mappings. */
export function resolveSubjectName(title: string, subjectNames: Record<string, string>): string {
  const trimmed = title.trim();
  const direct = subjectNames[trimmed];
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  return trimmed || "Lektion";
}

function lectioActivityUrl(schoolId: number, lessonKey: string): string | null {
  const abs = /^ABS(\d+)$/i.exec(lessonKey.trim());
  if (abs) {
    return `https://www.lectio.dk/lectio/${schoolId}/aktivitet/aktivitetforside2.aspx?absid=${abs[1]}`;
  }
  return null;
}

function assignmentUrl(schoolId: number, id: string): string | null {
  if (!/^\d+$/.test(id)) return null;
  return `https://www.lectio.dk/lectio/${schoolId}/ElevAflevering.aspx?exerciseid=${id}`;
}

function textProp(name: string, value: string): string {
  return `${name}:${escapeText(value)}`;
}

function lessonEvent(lesson: FeedLesson, input: FeedInput): string[] | null {
  const date = parseIsoDate(lesson.lesson_date);
  if (!date || !lesson.lesson_key?.trim()) return null;

  const status = (lesson.status || "normal").toLowerCase();
  const cancelled = status === "cancelled";
  const changed = status === "changed" || status === "moved";
  const rawTitle = cleanText(lesson.title) || "Lektion";
  const subject = resolveSubjectName(rawTitle, input.subjectNames);
  const summary = cancelled ? `Aflyst: ${subject}` : changed ? `Ændret: ${subject}` : subject;

  const teacher = cleanText(lesson.teacher);
  const room = cleanText(lesson.room);
  const description: string[] = [];
  if (cancelled) description.push("Aflyst i Lectio.");
  else if (changed) description.push("Ændret i Lectio.");
  if (subject !== rawTitle) description.push(`Hold: ${rawTitle}`);
  if (teacher) description.push(`Lærer: ${teacher}`);
  if (room) description.push(`Lokale: ${room}`);
  if (input.includeHomework) {
    const homework = cleanText(lesson.homework);
    const notes = cleanText(lesson.notes);
    if (notes) description.push("", "Note:", notes);
    if (homework) description.push("", "Lektier:", homework);
  }

  const start = parseClock(lesson.start_time);
  const end = parseClock(lesson.end_time);
  const lines = [
    "BEGIN:VEVENT",
    `UID:${uidPart(lesson.lesson_key)}-${input.schoolId}@betterlectio.dk`,
    `DTSTAMP:${formatUtc(lesson.updated_at) ?? formatUtc(input.now)}`,
  ];
  if (start === null) {
    // All-day ("Hele dagen") entries carry no clock times.
    const next = addDays(date.y, date.m, date.d, 1);
    lines.push(
      `DTSTART;VALUE=DATE:${formatDate(date.y, date.m, date.d)}`,
      `DTEND;VALUE=DATE:${formatDate(next.y, next.m, next.d)}`,
    );
  } else {
    lines.push(`DTSTART;TZID=${FEED_TIMEZONE}:${localDateTime(date.y, date.m, date.d, start)}`);
    if (end !== null && end > start) {
      lines.push(`DTEND;TZID=${FEED_TIMEZONE}:${localDateTime(date.y, date.m, date.d, end)}`);
    }
  }
  lines.push(textProp("SUMMARY", summary));
  if (room) lines.push(textProp("LOCATION", room));
  if (description.length > 0) lines.push(textProp("DESCRIPTION", description.join("\n").trim()));
  const url = lectioActivityUrl(input.schoolId, lesson.lesson_key);
  if (url) lines.push(`URL:${url}`);
  const modified = formatUtc(lesson.updated_at);
  if (modified) lines.push(`LAST-MODIFIED:${modified}`);
  lines.push(`STATUS:${cancelled ? "CANCELLED" : "CONFIRMED"}`);
  lines.push(`TRANSP:${cancelled || start === null ? "TRANSPARENT" : "OPAQUE"}`);
  lines.push("CATEGORIES:Lectio");
  lines.push("END:VEVENT");
  return lines;
}

function assignmentEvent(assignment: FeedAssignment, input: FeedInput): string[] | null {
  const deadline = formatUtc(assignment.deadline);
  const id = assignment.id?.trim();
  if (!deadline || !id) return null;
  const title = cleanText(assignment.title) || "Opgave";
  const hold = cleanText(assignment.hold);
  const subject = hold ? resolveSubjectName(hold, input.subjectNames) : "";
  const submitted = assignment.status === "afleveret";
  const summary = `Aflevering: ${title}${submitted ? " (afleveret)" : ""}`;
  const description = [
    subject ? `Fag: ${subject}${subject !== hold ? ` (${hold})` : ""}` : "",
    assignment.status ? `Status: ${assignment.status}` : "",
  ].filter(Boolean);
  // DTSTART without DTEND/DURATION is a zero-length instant (RFC 5545 §3.6.1),
  // which is what a deadline is.
  const lines = [
    "BEGIN:VEVENT",
    `UID:opgave-${uidPart(id)}-${input.schoolId}@betterlectio.dk`,
    `DTSTAMP:${formatUtc(input.now)}`,
    `DTSTART:${deadline}`,
    textProp("SUMMARY", summary),
  ];
  if (description.length > 0) lines.push(textProp("DESCRIPTION", description.join("\n")));
  const url = assignmentUrl(input.schoolId, id);
  if (url) lines.push(`URL:${url}`);
  lines.push("STATUS:CONFIRMED", "TRANSP:TRANSPARENT", "CATEGORIES:Lectio,Opgave", "END:VEVENT");
  return lines;
}

const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** Copenhagen calendar date (YYYY-MM-DD) for an instant. */
export function copenhagenDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: FEED_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function staleNotice(input: FeedInput): string[] | null {
  const last = input.lastSyncedAt ? new Date(input.lastSyncedAt) : null;
  if (last && !Number.isNaN(last.getTime()) && input.now.getTime() - last.getTime() < STALE_AFTER_MS) {
    return null;
  }
  const today = parseIsoDate(copenhagenDate(input.now));
  if (!today) return null;
  const next = addDays(today.y, today.m, today.d, 1);
  const since = last && !Number.isNaN(last.getTime())
    ? `Skemaet blev sidst opdateret ${copenhagenDate(last)}.`
    : "Skemaet er ikke blevet synkroniseret endnu.";
  return [
    "BEGIN:VEVENT",
    `UID:stale-${uidPart(input.studentId)}-${input.schoolId}@betterlectio.dk`,
    `DTSTAMP:${formatUtc(input.now)}`,
    `DTSTART;VALUE=DATE:${formatDate(today.y, today.m, today.d)}`,
    `DTEND;VALUE=DATE:${formatDate(next.y, next.m, next.d)}`,
    textProp("SUMMARY", "BetterLectio: kalenderen er ikke opdateret"),
    textProp(
      "DESCRIPTION",
      `${since} Åbn Lectio med BetterLectio-udvidelsen eller -appen for at opdatere kalenderen.`,
    ),
    "TRANSP:TRANSPARENT",
    "END:VEVENT",
  ];
}

/** Build the complete VCALENDAR document (CRLF line endings, folded). */
export function buildCalendar(input: FeedInput): string {
  const name = input.calendarName ?? "Lectio skema";
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//BetterLectio//Kalender-abonnement//DA",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    textProp("X-WR-CALNAME", name),
    textProp("X-WR-CALDESC", "Dit Lectio-skema via BetterLectio"),
    `X-WR-TIMEZONE:${FEED_TIMEZONE}`,
    // Hints for Apple/Outlook; Google ignores them and polls on its own clock.
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    ...copenhagenVTimezone(),
  ];

  const seen = new Set<string>();
  const sorted = [...input.lessons].sort((a, b) =>
    a.lesson_date.localeCompare(b.lesson_date) ||
    (a.start_time ?? "").localeCompare(b.start_time ?? "") ||
    a.lesson_key.localeCompare(b.lesson_key)
  );
  for (const lesson of sorted) {
    if (seen.has(lesson.lesson_key)) continue;
    const event = lessonEvent(lesson, input);
    if (!event) continue;
    seen.add(lesson.lesson_key);
    lines.push(...event);
  }

  const seenAssignments = new Set<string>();
  for (const assignment of input.assignments) {
    if (seenAssignments.has(assignment.id)) continue;
    const event = assignmentEvent(assignment, input);
    if (!event) continue;
    seenAssignments.add(assignment.id);
    lines.push(...event);
  }

  const notice = staleNotice(input);
  if (notice) lines.push(...notice);

  lines.push("END:VCALENDAR");
  return lines.map(foldLine).join(CRLF) + CRLF;
}

/** The URL path token: 32 random bytes as lowercase hex. */
export function parseFeedToken(pathname: string): string | null {
  const match = /\/calendar-feed\/([0-9a-f]{64})(?:\.ics)?\/?$/.exec(pathname);
  return match ? match[1] : null;
}
