// Fravær on the schedule: mark a lesson brick when the student was registered
// absent for it ("Fravær 100%", "Fravær 50%", "Mangler årsag").
//
// Data source: the Fraværsårsager page (subnav/fravaerelev_fravaersaarsager.aspx),
// parsed by lib/fravaer-parse.ts. It lists every absence registration of the
// school year with the lesson's activity brick, so a record matches a schedule
// brick by its activity id (`data-brikid="ABS<id>"` / `?absid=<id>`), with a
// date + hold (+ start time) fallback for bricks without one.
//
// Traffic: one background GET at most every REFRESH_AFTER_MS, only for a
// logged-in student viewing their own schedule, and never while another school
// year is selected in the Lectio session. Visiting the Fravær page refreshes
// the cache for free, and saving a reason from the chip forces one refresh.

import { parseFravaersaarsager, type FravaerRecord } from '@/lib/fravaer-parse';
import { lectioFetch } from '@/lib/lectio-fetch';
import { isOtherSchoolYearSelected } from '@/lib/school-year';
import { isSessionExpired } from '@/lib/iframe-post';

const CACHE_PREFIX = 'bl-schedule-absence-v1';
/** Background refresh interval (a schedule view older than this refetches). */
export const REFRESH_AFTER_MS = 4 * 60 * 60 * 1000;
/** Older data is not shown at all (a reason may have been added since). */
export const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** Back-off after a page without the absence tables (e.g. no fravær module). */
const UNSUPPORTED_BACKOFF_MS = 3 * 24 * 60 * 60 * 1000;

export const SCHEDULE_ABSENCE_CHANGED_EVENT = 'betterlectio:scheduleAbsenceChanged';
export const OPEN_ABSENCE_EDIT_EVENT = 'betterlectio:openFravaerEdit';

export type ScheduleAbsenceEntry = Omit<FravaerRecord, 'activityBrikHtml'> & {
  /** Lesson start "HH:MM" from the brick tooltip ('' when unknown). */
  start: string;
  /** Hold context-card id ("HE123"), '' when unknown. */
  holdId: string;
  /** Listed under "Manglende fraværsårsager". */
  missing: boolean;
};

interface CacheShape {
  v: 1;
  fetchedAt: number;
  /** Last attempt that found no absence tables (back-off), if any. */
  unsupportedAt?: number;
  entries: ScheduleAbsenceEntry[];
}

// ── Pure helpers ───────────────────────────────────────────────────────

const ABSID_HREF = /[?&]absid=(\d+)/i;

/** Activity id of a schedule brick (from `data-brikid` or the href). */
export function brickActivityId(brick: Element): string {
  const brikId = brick.getAttribute('data-brikid') || '';
  const fromBrik = /^ABS(\d+)$/i.exec(brikId)?.[1];
  if (fromBrik) return fromBrik;
  return ABSID_HREF.exec(brick.getAttribute('href') || '')?.[1] ?? '';
}

const TOOLTIP_WHEN = /(\d{1,2})\/(\d{1,2})-(\d{4})\s+(\d{1,2}):(\d{2})\s+til\b/;

/** `{ dateISO, start }` from a brick tooltip ("8/12-2026 12:25 til 14:05"). */
export function tooltipWhen(tooltip: string): { dateISO: string; start: string } {
  const m = TOOLTIP_WHEN.exec(tooltip);
  if (!m) return { dateISO: '', start: '' };
  const [, dd, mm, yyyy, hh, min] = m;
  return {
    dateISO: `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`,
    start: `${hh.padStart(2, '0')}:${min}`,
  };
}

function holdSpans(root: Element): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>('span[data-lectiocontextcard^="HE"], span[data-lectioContextCard^="HE"]'),
  );
}

/** Hold codes + context ids on a brick. The title keeps the code after renaming. */
function brickHolds(brick: Element): { codes: string[]; ids: string[] } {
  const codes: string[] = [];
  const ids: string[] = [];
  for (const span of holdSpans(brick)) {
    const code = (span.getAttribute('title') || span.textContent || '').trim();
    if (code) codes.push(normHold(code));
    const id = span.getAttribute('data-lectiocontextcard') || span.getAttribute('data-lectioContextCard') || '';
    if (id) ids.push(id);
  }
  return { codes, ids };
}

function normHold(code: string): string {
  return code.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Slim, serializable form of a parsed record (drops the brick HTML). */
export function toScheduleAbsenceEntry(record: FravaerRecord, missing: boolean): ScheduleAbsenceEntry {
  let start = '';
  let holdId = '';
  let dateISO = record.dateISO;
  if (record.activityBrikHtml && typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(record.activityBrikHtml, 'text/html');
      const link = doc.querySelector('a');
      if (link) {
        const when = tooltipWhen(link.getAttribute('data-tooltip') || '');
        start = when.start;
        if (!dateISO) dateISO = when.dateISO;
        holdId = holdSpans(link)[0]?.getAttribute('data-lectiocontextcard')
          || holdSpans(link)[0]?.getAttribute('data-lectioContextCard') || '';
      }
    } catch { /* keep what we have */ }
  }
  const { activityBrikHtml: _html, ...rest } = record;
  return { ...rest, dateISO, start, holdId, missing };
}

/** Rebuild a FravaerRecord for the edit sheet. */
export function toFravaerRecord(entry: ScheduleAbsenceEntry): FravaerRecord {
  const { start: _s, holdId: _h, missing: _m, ...rest } = entry;
  return { ...rest, activityBrikHtml: '' };
}

/** Records + missing-reason rows → entries (missing rows win, deduped by absid+edit id). */
export function entriesFromParsed(parsed: { records: FravaerRecord[]; missingReasons: FravaerRecord[] }): ScheduleAbsenceEntry[] {
  const out: ScheduleAbsenceEntry[] = [];
  const seen = new Set<string>();
  const add = (record: FravaerRecord, missing: boolean) => {
    const key = `${record.absid}|${record.editUrl}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(toScheduleAbsenceEntry(record, missing));
  };
  parsed.missingReasons.forEach((r) => add(r, true));
  parsed.records.forEach((r) => add(r, false));
  return out;
}

export interface AbsenceIndex {
  byAbsid: Map<string, ScheduleAbsenceEntry[]>;
  byDate: Map<string, ScheduleAbsenceEntry[]>;
}

export function buildAbsenceIndex(entries: readonly ScheduleAbsenceEntry[]): AbsenceIndex {
  const byAbsid = new Map<string, ScheduleAbsenceEntry[]>();
  const byDate = new Map<string, ScheduleAbsenceEntry[]>();
  const push = (map: Map<string, ScheduleAbsenceEntry[]>, key: string, entry: ScheduleAbsenceEntry) => {
    const list = map.get(key);
    if (list) list.push(entry);
    else map.set(key, [entry]);
  };
  for (const entry of entries) {
    if (entry.absid) push(byAbsid, entry.absid, entry);
    if (entry.dateISO) push(byDate, entry.dateISO, entry);
  }
  return { byAbsid, byDate };
}

/**
 * The absence registration(s) for a brick: by activity id first; otherwise
 * same date and hold (context id or code), narrowed by start time when known.
 * The fallback only matches a single unambiguous registration.
 */
export function matchBrick(brick: Element, index: AbsenceIndex): ScheduleAbsenceEntry | null {
  const absid = brickActivityId(brick);
  if (absid) {
    const hits = index.byAbsid.get(absid);
    if (hits && hits.length > 0) return pickStrongest(hits);
  }
  const { dateISO, start } = tooltipWhen(brick.getAttribute('data-tooltip') || '');
  if (!dateISO) return null;
  const sameDay = index.byDate.get(dateISO);
  if (!sameDay) return null;
  const { codes, ids } = brickHolds(brick);
  if (codes.length === 0 && ids.length === 0) return null;
  let candidates = sameDay.filter((e) =>
    (e.holdId && ids.includes(e.holdId)) || (e.hold && codes.includes(normHold(e.hold))),
  );
  if (start) {
    const timed = candidates.filter((e) => e.start === start);
    if (timed.length > 0 || candidates.every((e) => e.start)) candidates = timed;
  }
  // A brick that has its own activity id is a different lesson from any
  // record carrying another id (e.g. a double lesson split in two bricks).
  if (absid) candidates = candidates.filter((e) => !e.absid || e.absid === absid);
  return candidates.length === 1 ? candidates[0] : null;
}

/** Several registrations for one lesson (rare): show the most actionable. */
function pickStrongest(hits: ScheduleAbsenceEntry[]): ScheduleAbsenceEntry {
  return [...hits].sort((a, b) =>
    Number(b.missing) - Number(a.missing)
    || Number(a.fravaerType === 'godskrevet') - Number(b.fravaerType === 'godskrevet')
    || b.fravaerPct - a.fravaerPct,
  )[0];
}

/** Worth a chip: real absence > 0 %, or a credited (godskrevet) registration. */
export function isShownAbsence(entry: ScheduleAbsenceEntry): boolean {
  return entry.fravaerType === 'godskrevet' || entry.fravaerPct > 0 || entry.missing;
}

export function formatPct(pct: number): string {
  const rounded = Math.round(pct * 10) / 10;
  return `${String(rounded).replace('.', ',')}%`;
}

// ── DOM rendering ──────────────────────────────────────────────────────

export interface AbsenceChipLabels {
  /** "Fravær 50%" */
  absent: (pct: string) => string;
  /** "Mangler årsag" */
  missing: string;
  /** "Godskrevet" */
  credited: string;
  /** Tooltip / aria label: "Fravær 50% · Syg · klik for at redigere" */
  title: (entry: ScheduleAbsenceEntry) => string;
}

export const CHIP_ATTR = 'data-bl-absence-chip';
const BRICK_CLASS = 'il-absent';

export function clearAbsenceChips(root: ParentNode): void {
  root.querySelectorAll(`[${CHIP_ATTR}]`).forEach((chip) => chip.remove());
  root.querySelectorAll(`.${BRICK_CLASS}`).forEach((brick) => {
    brick.classList.remove(BRICK_CLASS, 'il-absent-missing', 'il-absent-credited');
  });
}

/** Build the chip element (button semantics; the caller wires the click). */
export function renderAbsenceChip(doc: Document, entry: ScheduleAbsenceEntry, labels: AbsenceChipLabels): HTMLElement {
  const chip = doc.createElement('span');
  chip.setAttribute(CHIP_ATTR, entry.absid || '1');
  chip.setAttribute('role', entry.editUrl ? 'button' : 'note');
  if (entry.editUrl) {
    chip.setAttribute('tabindex', '0');
    // The global brick-click interceptor must leave the chip to its own handler.
    chip.setAttribute('data-no-activity-modal', '');
  }
  const kind = entry.fravaerType === 'godskrevet' ? 'credited' : entry.missing ? 'missing' : 'absent';
  chip.className = `il-absence-chip il-absence-chip--${kind}`;
  const title = labels.title(entry);
  chip.title = title;
  chip.setAttribute('aria-label', title);

  const dot = doc.createElement('span');
  dot.className = 'il-absence-chip-dot';
  dot.setAttribute('aria-hidden', 'true');
  chip.appendChild(dot);

  const text = doc.createElement('span');
  text.className = 'il-absence-chip-text';
  text.textContent = kind === 'credited'
    ? labels.credited
    : kind === 'missing'
      ? labels.missing
      : labels.absent(formatPct(entry.fravaerPct));
  chip.appendChild(text);

  // Compact form for narrow (side-by-side) bricks.
  const short = doc.createElement('span');
  short.className = 'il-absence-chip-short';
  short.setAttribute('aria-hidden', 'true');
  short.textContent = kind === 'credited' ? '✓' : formatPct(entry.fravaerPct);
  chip.appendChild(short);
  return chip;
}

/** Where a chip goes inside an (enhanced or native) brick. */
function chipSlot(brick: HTMLElement): HTMLElement | null {
  const inner = brick.querySelector<HTMLElement>('.s2skemabrikInnerContainer');
  if (!inner) return null;
  if (inner.classList.contains('il-enhanced')) {
    return inner.querySelector<HTMLElement>('.il-brick-holds-row')
      || inner.querySelector<HTMLElement>('.il-brick-header')
      || inner;
  }
  return inner;
}

/**
 * Add chips to every matching brick under `root`. Returns how many bricks got
 * one. Idempotent: existing chips are removed first.
 */
export function decorateAbsenceBricks(
  root: ParentNode,
  entries: readonly ScheduleAbsenceEntry[],
  labels: AbsenceChipLabels,
  onActivate?: (entry: ScheduleAbsenceEntry, chip: HTMLElement) => void,
): number {
  clearAbsenceChips(root);
  if (entries.length === 0) return 0;
  const index = buildAbsenceIndex(entries.filter(isShownAbsence));
  let count = 0;
  root.querySelectorAll<HTMLElement>('a.s2skemabrik.s2bgbox, a.s2skemabrik.s2brik').forEach((brick) => {
    if (brick.style.display === 'none') return;
    if (brick.classList.contains('s2dagsbemaerkning') || brick.classList.contains('s2ambient')) return;
    const entry = matchBrick(brick, index);
    if (!entry) return;
    const slot = chipSlot(brick);
    if (!slot) return;
    const chip = renderAbsenceChip(brick.ownerDocument, entry, labels);
    if (onActivate && entry.editUrl) {
      const activate = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        onActivate(entry, chip);
      };
      chip.addEventListener('click', activate);
      chip.addEventListener('keydown', (event) => {
        const key = (event as KeyboardEvent).key;
        if (key === 'Enter' || key === ' ') activate(event);
      });
    }
    slot.appendChild(chip);
    brick.classList.add(BRICK_CLASS);
    if (entry.missing) brick.classList.add('il-absent-missing');
    if (entry.fravaerType === 'godskrevet') brick.classList.add('il-absent-credited');
    count++;
  });
  return count;
}

// ── Cache ──────────────────────────────────────────────────────────────

function cacheKey(schoolId: string, studentId: string): string {
  return `${CACHE_PREFIX}:${schoolId}:${studentId}`;
}

function readCache(schoolId: string, studentId: string): CacheShape | null {
  try {
    const raw = localStorage.getItem(cacheKey(schoolId, studentId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheShape;
    if (!parsed || parsed.v !== 1 || typeof parsed.fetchedAt !== 'number' || !Array.isArray(parsed.entries)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(schoolId: string, studentId: string, data: CacheShape): void {
  try {
    localStorage.setItem(cacheKey(schoolId, studentId), JSON.stringify(data));
  } catch { /* quota: non-critical */ }
}

/** Cached entries, or null when missing / older than MAX_AGE_MS. */
export function getCachedScheduleAbsence(schoolId: string, studentId: string, now = Date.now()): ScheduleAbsenceEntry[] | null {
  const cache = readCache(schoolId, studentId);
  if (!cache || cache.fetchedAt <= 0) return null;
  if (now - cache.fetchedAt > MAX_AGE_MS) return null;
  return cache.entries;
}

/**
 * The raw cache with its age (the notification engine decides freshness
 * itself). Null when missing or never successfully fetched.
 */
export function readScheduleAbsenceCache(
  schoolId: string,
  studentId: string,
): { fetchedAt: number; entries: ScheduleAbsenceEntry[] } | null {
  const cache = readCache(schoolId, studentId);
  if (!cache || cache.fetchedAt <= 0) return null;
  return { fetchedAt: cache.fetchedAt, entries: cache.entries };
}

/** True when a background refresh is due. */
export function isScheduleAbsenceRefreshDue(schoolId: string, studentId: string, now = Date.now()): boolean {
  const cache = readCache(schoolId, studentId);
  if (!cache) return true;
  if (cache.unsupportedAt && now - cache.unsupportedAt < UNSUPPORTED_BACKOFF_MS) return false;
  return now - cache.fetchedAt >= REFRESH_AFTER_MS;
}

function notifyChanged(): void {
  try {
    window.dispatchEvent(new CustomEvent(SCHEDULE_ABSENCE_CHANGED_EVENT));
  } catch { /* non-browser */ }
}

/** Store freshly parsed records (Fravær page visit or background fetch). */
export function saveScheduleAbsence(
  schoolId: string,
  studentId: string,
  parsed: { records: FravaerRecord[]; missingReasons: FravaerRecord[] },
  now = Date.now(),
): void {
  writeCache(schoolId, studentId, { v: 1, fetchedAt: now, entries: entriesFromParsed(parsed) });
  notifyChanged();
}

/** True when `doc` is really the Fraværsårsager page with its records table. */
export function isFravaersaarsagerDocument(doc: Document): boolean {
  if (isSessionExpired(doc)) return false;
  return !!doc.querySelector('#s_m_Content_Content_FatabAbsenceFravaerGV');
}

const inFlight = new Map<string, Promise<ScheduleAbsenceEntry[] | null>>();

/**
 * Refresh from Lectio when due (or `force`). One GET through the serialized
 * queue; never caches a login/error page or another school year's records.
 */
export function fetchAndCacheScheduleAbsence(
  schoolId: string,
  studentId: string,
  options: { force?: boolean; now?: number } = {},
): Promise<ScheduleAbsenceEntry[] | null> {
  const now = options.now ?? Date.now();
  if (!options.force && !isScheduleAbsenceRefreshDue(schoolId, studentId, now)) return Promise.resolve(null);
  const key = cacheKey(schoolId, studentId);
  const existing = inFlight.get(key);
  if (existing) return existing;

  const req = (async (): Promise<ScheduleAbsenceEntry[] | null> => {
    try {
      const url = `${window.location.origin}/lectio/${schoolId}/subnav/fravaerelev_fravaersaarsager.aspx`;
      const resp = await lectioFetch(url, {
        credentials: 'include',
        lane: options.force ? 'page' : 'background',
      });
      if (!resp.ok) return null;
      if (resp.redirected && /login/i.test(resp.url)) return null;
      const html = await resp.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      if (isOtherSchoolYearSelected(doc)) return null;
      if (!isFravaersaarsagerDocument(doc)) {
        // A real Lectio page without the tables (no fravær module for this
        // user): back off instead of retrying every few hours.
        if (!isSessionExpired(doc) && doc.querySelector('#s_m_HeaderContent_MainTitle')) {
          const prev = readCache(schoolId, studentId);
          writeCache(schoolId, studentId, {
            v: 1,
            fetchedAt: prev?.fetchedAt ?? 0,
            unsupportedAt: Date.now(),
            entries: prev?.entries ?? [],
          });
        }
        return null;
      }
      const parsed = parseFravaersaarsager(doc);
      saveScheduleAbsence(schoolId, studentId, parsed);
      return readCache(schoolId, studentId)?.entries ?? null;
    } catch {
      return null;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, req);
  return req;
}
