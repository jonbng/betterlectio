// Pure parser for a schedule brick's `data-tooltip` text. Shared by the
// in-page tooltip (lib/brick-tooltip.ts) and the background notification
// poller, so it must not touch the DOM or window.

// ── Types ──────────────────────────────────────────────

export interface TooltipData {
  changed: boolean;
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

  // Check for "Ændret!" prefix
  if (lines[i]?.trim() === "Ændret!") {
    data.changed = true;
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

  // Meta lines: Hold, Lærer, Lokale, Elever
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      i++;
      continue;
    }

    if (line.startsWith("Hold: ")) {
      data.hold = line
        .slice(6)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      i++;
    } else if (line.startsWith("Lærere: ") || line.startsWith("Lærer: ")) {
      const prefix = line.startsWith("Lærere: ") ? "Lærere: " : "Lærer: ";
      data.teachers = line
        .slice(prefix.length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      i++;
    } else if (line.startsWith("Lokale: ")) {
      data.room = line.slice(8);
      i++;
    } else if (line.startsWith("Elever: ")) {
      data.students = line.slice(8);
      i++;
    } else if (line.startsWith("Lektier:") || line === "Lektier:") {
      i++;
      break;
    } else if (line.startsWith("Note:") || line === "Note:") {
      i++;
      // Collect note lines until blank line or EOF
      const noteParts: string[] = [];
      while (i < lines.length && lines[i].trim()) {
        noteParts.push(lines[i].trim());
        i++;
      }
      data.note = noteParts.join(" ");
    } else {
      // Unknown line — could be part of a multi-line hold or students
      i++;
    }
  }

  // Homework items — lines starting with "- " and indented descriptions
  // Stop when hitting "Øvrigt indhold:" so those items don't bleed into homework
  let currentItem: HomeworkItem | null = null;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith("Øvrigt indhold:") || trimmed === "Øvrigt indhold:") {
      if (currentItem) data.homework.push(currentItem);
      currentItem = null;
      i++;
      break;
    }

    if (trimmed.startsWith("- ")) {
      if (currentItem) data.homework.push(currentItem);
      currentItem = { label: trimmed.slice(2), description: "" };
    } else if (currentItem && trimmed.startsWith("(") && trimmed.endsWith(")")) {
      // Parenthesized description block
      currentItem.description = trimmed.slice(1, -1);
    } else if (currentItem && (line.startsWith("    ") || line.startsWith("\t"))) {
      // Indented continuation of description
      const descLine = trimmed;
      if (descLine.startsWith("(")) {
        currentItem.description += (currentItem.description ? " " : "") + descLine.slice(1);
      } else if (descLine.endsWith(")")) {
        currentItem.description += (currentItem.description ? " " : "") + descLine.slice(0, -1);
      } else {
        currentItem.description += (currentItem.description ? " " : "") + descLine;
      }
    }
    i++;
  }
  if (currentItem) data.homework.push(currentItem);

  // Øvrigt indhold items — same format as homework
  currentItem = null;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith("- ")) {
      if (currentItem) data.otherContent.push(currentItem);
      currentItem = { label: trimmed.slice(2), description: "" };
    } else if (currentItem && trimmed.startsWith("(") && trimmed.endsWith(")")) {
      currentItem.description = trimmed.slice(1, -1);
    } else if (currentItem && (line.startsWith("    ") || line.startsWith("\t"))) {
      const descLine = trimmed;
      if (descLine.startsWith("(")) {
        currentItem.description += (currentItem.description ? " " : "") + descLine.slice(1);
      } else if (descLine.endsWith(")")) {
        currentItem.description += (currentItem.description ? " " : "") + descLine.slice(0, -1);
      } else {
        currentItem.description += (currentItem.description ? " " : "") + descLine;
      }
    }
    i++;
  }
  if (currentItem) data.otherContent.push(currentItem);

  return data;
}
