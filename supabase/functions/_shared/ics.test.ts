import assert from "node:assert/strict";
import {
  buildCalendar,
  copenhagenDate,
  decodeEntities,
  escapeText,
  type FeedInput,
  type FeedLesson,
  foldLine,
  formatUtc,
  parseClock,
  parseFeedToken,
} from "./ics.ts";

const encoder = new TextEncoder();

function lesson(overrides: Partial<FeedLesson> = {}): FeedLesson {
  return {
    lesson_key: "ABS1001",
    lesson_date: "2026-12-14",
    start_time: "08:10",
    end_time: "09:40",
    title: "1x MA",
    teacher: "AB",
    room: "12",
    status: "normal",
    notes: null,
    homework: null,
    updated_at: "2026-12-10T12:00:00Z",
    ...overrides,
  };
}

function input(overrides: Partial<FeedInput> = {}): FeedInput {
  return {
    schoolId: 94,
    studentId: "123",
    includeHomework: true,
    subjectNames: { "1x MA": "Matematik" },
    lessons: [lesson()],
    assignments: [],
    lastSyncedAt: "2026-12-12T08:00:00Z",
    now: new Date("2026-12-12T09:00:00Z"),
    ...overrides,
  };
}

/** Undo RFC 5545 folding: CRLF followed by one space/tab joins lines. */
function unfold(ics: string): string[] {
  return ics.replace(/\r\n[ \t]/g, "").split("\r\n").filter(Boolean);
}

function events(ics: string): string[][] {
  const out: string[][] = [];
  let current: string[] | null = null;
  for (const line of unfold(ics)) {
    if (line === "BEGIN:VEVENT") current = [];
    else if (line === "END:VEVENT" && current) {
      out.push(current);
      current = null;
    } else if (current) current.push(line);
  }
  return out;
}

function prop(event: string[], name: string): string | undefined {
  return event.find((line) => line.startsWith(`${name}:`) || line.startsWith(`${name};`));
}

// ── Escaping ────────────────────────────────────────────────────────────

Deno.test("escapeText escapes backslash, semicolon, comma and newlines", () => {
  assert.equal(escapeText("a\\b;c,d\ne\r\nf\rg"), "a\\\\b\\;c\\,d\\ne\\nf\\ng");
});

Deno.test("decodeEntities handles named, decimal and hex entities", () => {
  assert.equal(decodeEntities("Ethan &amp; Oskar &lt;3 &#230;&#xF8;&aring;"), "Ethan & Oskar <3 æø&aring;");
  assert.equal(decodeEntities("&#0; &#99999999;"), "&#0; &#99999999;");
});

Deno.test("text values are escaped inside SUMMARY/DESCRIPTION", () => {
  const ics = buildCalendar(input({
    subjectNames: {},
    lessons: [lesson({ title: "Fys; Kemi, 2", notes: "Linje 1\nLinje 2 &amp; mere" })],
  }));
  const [event] = events(ics);
  assert.equal(prop(event, "SUMMARY"), "SUMMARY:Fys\\; Kemi\\, 2");
  assert.ok(prop(event, "DESCRIPTION")!.includes("Note:\\nLinje 1\\nLinje 2 & mere"));
});

// ── Folding ─────────────────────────────────────────────────────────────

Deno.test("foldLine leaves short lines alone", () => {
  assert.equal(foldLine("SUMMARY:Matematik"), "SUMMARY:Matematik");
});

Deno.test("foldLine keeps every physical line within 75 octets", () => {
  const long = `DESCRIPTION:${"x".repeat(300)}`;
  const folded = foldLine(long);
  const physical = folded.split("\r\n");
  assert.ok(physical.length > 1);
  for (const [i, line] of physical.entries()) {
    assert.ok(encoder.encode(line).length <= 75, `line ${i} too long`);
    if (i > 0) assert.equal(line[0], " ");
  }
  assert.equal(folded.replace(/\r\n /g, ""), long);
});

Deno.test("foldLine never splits multi-byte characters", () => {
  const long = `SUMMARY:${"æøå😀".repeat(40)}`;
  const folded = foldLine(long);
  for (const line of folded.split("\r\n")) {
    assert.ok(encoder.encode(line).length <= 75);
    // A split code point would surface as U+FFFD after a byte round-trip.
    assert.ok(!new TextDecoder().decode(encoder.encode(line)).includes("�"));
  }
  assert.equal(folded.replace(/\r\n /g, ""), long);
});

Deno.test("whole calendar uses CRLF and no line exceeds 75 octets", () => {
  const ics = buildCalendar(input({
    lessons: [lesson({ homework: "- Læs kapitel 8.2 ".repeat(30) })],
  }));
  assert.ok(ics.endsWith("\r\n"));
  assert.ok(!/[^\r]\n/.test(ics), "bare LF found");
  for (const line of ics.split("\r\n")) assert.ok(encoder.encode(line).length <= 75);
});

// ── Times & DST ─────────────────────────────────────────────────────────

Deno.test("lessons are emitted as Copenhagen wall-clock times with a VTIMEZONE", () => {
  const ics = buildCalendar(input());
  const lines = unfold(ics);
  assert.ok(lines.includes("BEGIN:VTIMEZONE"));
  assert.ok(lines.includes("TZID:Europe/Copenhagen"));
  assert.ok(lines.includes("RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU"));
  assert.ok(lines.includes("RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU"));
  const [event] = events(ics);
  assert.equal(prop(event, "DTSTART"), "DTSTART;TZID=Europe/Copenhagen:20261214T081000");
  assert.equal(prop(event, "DTEND"), "DTEND;TZID=Europe/Copenhagen:20261214T094000");
});

Deno.test("lessons on DST change days keep their wall-clock time", () => {
  // 2027-03-28 (spring forward) and 2026-10-25 (fall back) are Sundays; use
  // the Mondays after and a lesson right at the transition hour.
  const ics = buildCalendar(input({
    lessons: [
      lesson({ lesson_key: "ABS1", lesson_date: "2027-03-28", start_time: "02:30", end_time: "03:30" }),
      lesson({ lesson_key: "ABS2", lesson_date: "2027-03-29", start_time: "08:10", end_time: "09:40" }),
      lesson({ lesson_key: "ABS3", lesson_date: "2026-10-26", start_time: "08:10", end_time: "09:40" }),
    ],
  }));
  const starts = events(ics).map((e) => prop(e, "DTSTART"));
  assert.deepEqual(starts, [
    "DTSTART;TZID=Europe/Copenhagen:20261026T081000",
    "DTSTART;TZID=Europe/Copenhagen:20270328T023000",
    "DTSTART;TZID=Europe/Copenhagen:20270329T081000",
  ]);
});

Deno.test("copenhagenDate respects DST offsets around midnight", () => {
  // 22:30Z in summer is 00:30 next day (UTC+2); in winter 23:30 same day.
  assert.equal(copenhagenDate(new Date("2026-06-30T22:30:00Z")), "2026-07-01");
  assert.equal(copenhagenDate(new Date("2026-12-30T22:30:00Z")), "2026-12-30");
});

Deno.test("assignment deadlines are absolute UTC instants", () => {
  // 23:59 Copenhagen in summer = 21:59Z, in winter = 22:59Z.
  const ics = buildCalendar(input({
    lessons: [],
    assignments: [
      { id: "111", title: "Rapport", hold: "1x MA", deadline: "2026-06-12T21:59:00Z", status: "venter" },
      { id: "222", title: "Essay", hold: null, deadline: "2026-12-18T22:59:00Z", status: "afleveret" },
    ],
  }));
  const [a, b] = events(ics);
  assert.equal(prop(a, "DTSTART"), "DTSTART:20260612T215900Z");
  assert.equal(prop(a, "DTEND"), undefined);
  assert.equal(prop(a, "SUMMARY"), "SUMMARY:Aflevering: Rapport");
  assert.ok(prop(a, "DESCRIPTION")!.includes("Fag: Matematik (1x MA)"));
  assert.equal(prop(a, "UID"), "UID:opgave-111-94@betterlectio.dk");
  assert.equal(prop(a, "URL"), "URL:https://www.lectio.dk/lectio/94/ElevAflevering.aspx?exerciseid=111");
  assert.equal(prop(b, "SUMMARY"), "SUMMARY:Aflevering: Essay (afleveret)");
});

Deno.test("parseClock accepts Lectio clock formats and rejects junk", () => {
  assert.equal(parseClock("08:10"), 490);
  assert.equal(parseClock("8:10"), 490);
  assert.equal(parseClock("24:00"), 1440);
  assert.equal(parseClock(""), null);
  assert.equal(parseClock("25:00"), null);
  assert.equal(parseClock("Hele dagen"), null);
});

Deno.test("24:00 end rolls over to the next day", () => {
  const [event] = events(buildCalendar(input({
    lessons: [lesson({ start_time: "22:00", end_time: "24:00" })],
  })));
  assert.equal(prop(event, "DTEND"), "DTEND;TZID=Europe/Copenhagen:20261215T000000");
});

Deno.test("all-day entries use VALUE=DATE and are transparent", () => {
  const [event] = events(buildCalendar(input({
    lessons: [lesson({ lesson_key: "ADabc", start_time: "", end_time: "", title: "Studietur" })],
  })));
  assert.equal(prop(event, "DTSTART"), "DTSTART;VALUE=DATE:20261214");
  assert.equal(prop(event, "DTEND"), "DTEND;VALUE=DATE:20261215");
  assert.equal(prop(event, "TRANSP"), "TRANSP:TRANSPARENT");
});

Deno.test("formatUtc formats and rejects invalid input", () => {
  assert.equal(formatUtc("2026-12-10T12:00:00.123Z"), "20261210T120000Z");
  assert.equal(formatUtc("nope"), null);
  assert.equal(formatUtc(null), null);
});

// ── Event semantics ─────────────────────────────────────────────────────

Deno.test("cancelled lessons are STATUS:CANCELLED, transparent and labelled", () => {
  const [event] = events(buildCalendar(input({ lessons: [lesson({ status: "cancelled" })] })));
  assert.equal(prop(event, "STATUS"), "STATUS:CANCELLED");
  assert.equal(prop(event, "TRANSP"), "TRANSP:TRANSPARENT");
  assert.equal(prop(event, "SUMMARY"), "SUMMARY:Aflyst: Matematik");
});

Deno.test("changed lessons are labelled but confirmed", () => {
  const [event] = events(buildCalendar(input({ lessons: [lesson({ status: "changed" })] })));
  assert.equal(prop(event, "STATUS"), "STATUS:CONFIRMED");
  assert.equal(prop(event, "SUMMARY"), "SUMMARY:Ændret: Matematik");
});

Deno.test("UIDs are stable and derived from school + lesson key", () => {
  const a = events(buildCalendar(input()))[0];
  const b = events(buildCalendar(input({ now: new Date("2026-12-13T09:00:00Z") })))[0];
  assert.equal(prop(a, "UID"), "UID:ABS1001-94@betterlectio.dk");
  assert.equal(prop(a, "UID"), prop(b, "UID"));
  // DTSTAMP follows the lesson's own updated_at, so unchanged lessons are byte-identical.
  assert.equal(prop(a, "DTSTAMP"), prop(b, "DTSTAMP"));
  assert.equal(prop(a, "URL"), "URL:https://www.lectio.dk/lectio/94/aktivitet/aktivitetforside2.aspx?absid=1001");
});

Deno.test("odd lesson keys are sanitised in UIDs", () => {
  const [event] = events(buildCalendar(input({ lessons: [lesson({ lesson_key: "A B@c" })] })));
  assert.equal(prop(event, "UID"), "UID:A%20B%40c-94@betterlectio.dk");
});

Deno.test("subject display names, teacher, room and homework are included", () => {
  const [event] = events(buildCalendar(input({
    lessons: [lesson({ homework: "- Læs s. 10-12", notes: "Husk lommeregner" })],
  })));
  assert.equal(prop(event, "SUMMARY"), "SUMMARY:Matematik");
  assert.equal(prop(event, "LOCATION"), "LOCATION:12");
  const description = prop(event, "DESCRIPTION")!;
  assert.ok(description.includes("Hold: 1x MA"));
  assert.ok(description.includes("Lærer: AB"));
  assert.ok(description.includes("Lektier:\\n- Læs s. 10-12"));
  assert.ok(description.includes("Note:\\nHusk lommeregner"));
});

Deno.test("homework and notes can be excluded", () => {
  const [event] = events(buildCalendar(input({
    includeHomework: false,
    lessons: [lesson({ homework: "Hemmeligt", notes: "Note" })],
  })));
  assert.ok(!prop(event, "DESCRIPTION")!.includes("Hemmeligt"));
});

Deno.test("duplicate lesson keys and invalid dates are skipped", () => {
  const evs = events(buildCalendar(input({
    lessons: [lesson(), lesson({ room: "99" }), lesson({ lesson_key: "ABS2", lesson_date: "2026-02-30" })],
  })));
  assert.equal(evs.length, 1);
});

Deno.test("stale or never-synced schedules add a visible notice", () => {
  const fresh = events(buildCalendar(input()));
  assert.ok(!fresh.some((e) => prop(e, "UID")!.startsWith("UID:stale-")));

  const stale = events(buildCalendar(input({ lastSyncedAt: "2026-11-01T00:00:00Z" })));
  const notice = stale.find((e) => prop(e, "UID")!.startsWith("UID:stale-"))!;
  assert.equal(prop(notice, "DTSTART"), "DTSTART;VALUE=DATE:20261212");
  assert.ok(prop(notice, "DESCRIPTION")!.includes("2026-11-01"));

  const never = events(buildCalendar(input({ lastSyncedAt: null, lessons: [] })));
  assert.equal(never.length, 1);
});

Deno.test("calendar header carries refresh hints and name", () => {
  const lines = unfold(buildCalendar(input()));
  assert.equal(lines[0], "BEGIN:VCALENDAR");
  assert.equal(lines.at(-1), "END:VCALENDAR");
  assert.ok(lines.includes("VERSION:2.0"));
  assert.ok(lines.includes("METHOD:PUBLISH"));
  assert.ok(lines.includes("X-WR-CALNAME:Lectio skema"));
  assert.ok(lines.includes("REFRESH-INTERVAL;VALUE=DURATION:PT1H"));
  assert.ok(lines.includes("X-PUBLISHED-TTL:PT1H"));
});

Deno.test("parseFeedToken accepts only 64 lowercase hex chars", () => {
  const token = "a".repeat(64);
  assert.equal(parseFeedToken(`/calendar-feed/${token}.ics`), token);
  assert.equal(parseFeedToken(`/functions/v1/calendar-feed/${token}`), token);
  assert.equal(parseFeedToken(`/calendar-feed/${"A".repeat(64)}.ics`), null);
  assert.equal(parseFeedToken(`/calendar-feed/${"a".repeat(63)}.ics`), null);
  assert.equal(parseFeedToken(`/calendar-feed/../${token}.ics/x`), null);
});
