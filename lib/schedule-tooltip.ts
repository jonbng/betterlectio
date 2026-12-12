// Pure parser for a schedule brick's `data-tooltip` text. Shared by the
// in-page tooltip (lib/brick-tooltip.ts) and the background notification
// poller, so it must not touch the DOM or window.

// ── Types ──────────────────────────────────────────────

export interface TooltipData {
  changed: boolean;
  /** "Aflyst!" prefix (Lectio's cancelled marker). */
  cancelled: boolean;
  title: string;
  date: string;
  time: string; // e.g. "08:10 til 09:50" or "Hele dagen"
  hold: string[];
  teachers: string[];
  room: string;
  students: string;
  homework: HomeworkItem[];
  otherContent: HomeworkItem[];
  note: string;
}

export interface HomeworkItem {
  label: string;
  description: string;
}

// ── Parsing ────────────────────────────────────────────

export function parseTooltip(raw: string): TooltipData {
  const lines = raw.split(/\r?\n/);
  const data: TooltipData = {
    changed: false,
    cancelled: false,
    title: "",
    date: "",
    time: "",
    hold: [],
    teachers: [],
    room: "",
    students: "",
    homework: [],
    otherContent: [],
    note: "",
  };

  let i = 0;

  // "Ændret!" / "Aflyst!" status prefix
  while (i < lines.length) {
    const status = lines[i]?.trim();
    if (status === "Ændret!") data.changed = true;
    else if (status === "Aflyst!") data.cancelled = true;
    else break;
    i++;
  }

  // Title line(s) — everything before the date line
  // Date line matches: "23/2-2026 08:10 til 09:50" or "23/2-2026 Hele dagen"
  const datePattern = /^\d{1,2}\/\d{1,2}-\d{4}\s/;
  const titleParts: string[] = [];

  while (i < lines.length && !datePattern.test(lines[i].trim())) {
    const line = lines[i].trim();
    // Stop if we hit a meta line (Hold:, Lærer:, etc.)
    if (/^(Hold:|Lærer:|Lokale:|Elever:|Lektier:)/.test(line)) break;
    if (line) titleParts.push(line);
    i++;
  }
  data.title = titleParts.join(" ");

  // Date/time line
  if (i < lines.length && datePattern.test(lines[i].trim())) {
    const dateLine = lines[i].trim();
    const dateMatch = dateLine.match(
      /^(\d{1,2}\/\d{1,2}-\d{4})\s+(.+)$/,
    );
    if (dateMatch) {
      data.date = dateMatch[1];
      data.time = dateMatch[2];
    }
    i++;
  }

  // After the date line Lectio emits meta lines (Hold/Lærer/Lokale/Elever)
  // and then sections in any order: "Lektier:", "Øvrigt indhold:" and
  // "Note:" (the note usually comes *last*, after homework, and may span
  // several paragraphs). Section headers switch the state; a section runs
  // until the next header.
  type Section = "meta" | "homework" | "other" | "note";
  let section: Section = "meta";
  let currentItem: HomeworkItem | null = null;
  const noteLines: string[] = [];
  const flushItem = () => {
    if (!currentItem) return;
    if (section === "homework") data.homework.push(currentItem);
    else if (section === "other") data.otherContent.push(currentItem);
    currentItem = null;
  };

  for (; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^Lektier:\s*$/.test(trimmed)) {
      flushItem();
      section = "homework";
      continue;
    }
    if (/^Øvrigt indhold:\s*$/.test(trimmed)) {
      flushItem();
      section = "other";
      continue;
    }
    if (/^Note:/.test(trimmed)) {
      flushItem();
      section = "note";
      const rest = trimmed.slice("Note:".length).trim();
      if (rest) noteLines.push(rest);
      continue;
    }

    if (section === "note") {
      noteLines.push(trimmed);
      continue;
    }

    if (section === "meta") {
      if (!trimmed) continue;
      if (trimmed.startsWith("Hold:")) {
        data.hold = trimmed
          .slice("Hold:".length)
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean);
      } else if (trimmed.startsWith("Lærere:") || trimmed.startsWith("Lærer:")) {
        const prefix = trimmed.startsWith("Lærere:") ? "Lærere:" : "Lærer:";
        data.teachers = trimmed
          .slice(prefix.length)
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean);
      } else if (trimmed.startsWith("Lokaler:")) {
        data.room = trimmed.slice("Lokaler:".length).trim();
      } else if (trimmed.startsWith("Lokale:")) {
        data.room = trimmed.slice("Lokale:".length).trim();
      } else if (trimmed.startsWith("Elever:")) {
        data.students = trimmed.slice("Elever:".length).trim();
      }
      continue;
    }

    // Homework / Øvrigt indhold items: "- label" plus an optional
    // indented "(description)" that may wrap over several lines.
    if (!trimmed) continue;
    if (trimmed.startsWith("- ")) {
      flushItem();
      currentItem = { label: trimmed.slice(2), description: "" };
    } else if (currentItem && trimmed.startsWith("(") && trimmed.endsWith(")")) {
      currentItem.description = trimmed.slice(1, -1);
    } else if (currentItem && (line.startsWith("    ") || line.startsWith("\t"))) {
      let descLine = trimmed;
      if (descLine.startsWith("(")) descLine = descLine.slice(1);
      else if (descLine.endsWith(")")) descLine = descLine.slice(0, -1);
      currentItem.description += (currentItem.description ? " " : "") + descLine;
    }
  }
  flushItem();

  // Keep paragraph breaks (single blank line) but drop leading/trailing and
  // repeated blank lines.
  data.note = noteLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return data;
}
