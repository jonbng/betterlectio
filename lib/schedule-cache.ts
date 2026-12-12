import { getHoldDisplayName, hasHoldMapping } from '@/lib/hold-mapping';
import { parseBrickTimesOnDay } from '@/lib/brick-time';
import { lectioFetch } from '@/lib/lectio-fetch';
import { isOtherSchoolYearSelected } from '@/lib/school-year';

const CACHE_KEY = 'bl-schedule-today';
const LEGACY_CACHE_KEY = 'il-schedule-today';
const CACHE_TTL = 45 * 60 * 1000; // 45 minutes

export interface ScheduleBlock {
  start: number; // minutes since midnight
  end: number;   // minutes since midnight
  label: string; // hold/subject display name
  holdCode: string; // raw hold code for color
  cancelled?: boolean; // true if "Aflyst"
  activityUrl?: string; // absolute aktivitetforside2.aspx / privat_aftale.aspx URL from the brick href
}

interface CachedSchedule {
  date: string; // ISO date
  schoolId: string;
  blocks: ScheduleBlock[];
  fetchedAt: number; // timestamp
}

function getCacheKey(schoolId: string): string {
  return `${CACHE_KEY}:${schoolId}`;
}

function getLegacyCacheKey(schoolId: string): string {
  return `${LEGACY_CACHE_KEY}:${schoolId}`;
}

/** Parse "8:10" → 490 */
/** Get today as YYYY-MM-DD in local timezone */
function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Try to read a valid cached schedule for today */
export function getCachedSchedule(schoolId: string): ScheduleBlock[] | null {
  try {
    const key = getCacheKey(schoolId);
    const legacyKey = getLegacyCacheKey(schoolId);
    const raw = localStorage.getItem(key) ?? localStorage.getItem(legacyKey);
    if (!localStorage.getItem(key) && raw) {
      localStorage.setItem(key, raw);
    }
    if (!raw) return null;
    const cached: CachedSchedule = JSON.parse(raw);
    if (cached.schoolId !== schoolId) return null;
    if (cached.date !== todayISO()) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL) return null;
    return cached.blocks;
  } catch {
    return null;
  }
}

function saveCachedSchedule(schoolId: string, blocks: ScheduleBlock[]): void {
  const data: CachedSchedule = {
    schoolId,
    date: todayISO(),
    blocks,
    fetchedAt: Date.now(),
  };
  try {
    localStorage.setItem(getCacheKey(schoolId), JSON.stringify(data));
  } catch { /* ignore quota errors */ }
}

/** Parse schedule blocks from a fetched Lectio schedule HTML document */
function parseScheduleFromDoc(doc: Document): ScheduleBlock[] {
  const today = todayISO();
  const todayCell = doc.querySelector(`.s2skema td[data-date="${today}"]`);
  if (!todayCell) return [];

  const bricks = todayCell.querySelectorAll<HTMLElement>('.s2skemabrik.s2bgbox.s2brik');
  const blocks: ScheduleBlock[] = [];

  bricks.forEach((brick) => {
    if (brick.style.display === 'none') return;

    const isCancelled = brick.classList.contains('s2cancelled');

    // Parse time from tooltip: "27/2-2026 08:10 til 09:50", or the multi-day
    // form "26/2-2026 08:00 til 28/2-2026 16:00" (clamped to today).
    const tooltip = brick.getAttribute('data-tooltip') || '';
    const times = parseBrickTimesOnDay(tooltip, today);
    // A day fully inside a multi-day range is an all-day item, like "Hele dagen".
    if (!times || times.coversWholeDay) return;

    const start = times.startMinutes;
    const end = times.endMinutes;

    // Extract hold code from tooltip: "Hold: 1x En" or from context card spans
    let holdCode = '';
    const holdLine = tooltip.match(/^Hold:\s*(.+)$/m);
    if (holdLine) {
      // Take first hold if comma-separated
      holdCode = holdLine[1].split(',')[0].trim();
    }

    // Match brick title fallback: mapped hold name → activity title → raw hold code
    const label = holdCode && hasHoldMapping(holdCode)
      ? getHoldDisplayName(holdCode)
      : extractTitleFromTooltip(tooltip) || holdCode || 'Lektion';

    // Brick href points at the activity (aktivitetforside2.aspx) or, for
    // private appointments, privat_aftale.aspx. Normalize to an absolute URL.
    const href = brick.getAttribute('href') || '';
    const activityUrl = href ? (href.startsWith('/') ? `${window.location.origin}${href}` : href) : undefined;

    blocks.push({ start, end, label, holdCode, ...(activityUrl ? { activityUrl } : {}), ...(isCancelled ? { cancelled: true } : {}) });
  });

  blocks.sort((a, b) => a.start - b.start);
  return blocks;
}

/**
 * Extract the activity title from a Lectio tooltip. The title always appears
 * before the date line; everything after the date is structured metadata
 * (Hold/Lærer/Lokale/Lektier/Note/...). Stop at the date line so multi-line
 * section bodies (e.g. a Lektier bullet list) can never be returned as the title.
 */
function extractTitleFromTooltip(tooltip: string): string | null {
  const lines = tooltip.split('\n').map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (/^\d+\/\d+-\d{4}/.test(line)) return null; // hit the date — no title above it
    if (/^(Aflyst|Ændret)!/i.test(line)) continue;
    return line;
  }
  return null;
}

/** Fetch today's schedule from the network, parse, and cache */
export async function fetchTodaySchedule(schoolId: string): Promise<ScheduleBlock[]> {
  const url = new URL(`/lectio/${schoolId}/SkemaNy.aspx`, window.location.origin).href;
  const response = await lectioFetch(url, { credentials: 'include', lane: 'page' });
  if (!response.ok) throw new Error(`Schedule fetch failed: ${response.status}`);

  const html = await response.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const blocks = parseScheduleFromDoc(doc);

  // Another school year selected in Lectio: show what Lectio shows, but don't
  // cache a wrong-year day for 45 minutes.
  if (!isOtherSchoolYearSelected(doc)) saveCachedSchedule(schoolId, blocks);
  return blocks;
}

/** Get schedule blocks: from cache if fresh, otherwise fetch */
export async function getTodaySchedule(schoolId: string): Promise<ScheduleBlock[]> {
  const cached = getCachedSchedule(schoolId);
  if (cached) return cached;
  return fetchTodaySchedule(schoolId);
}
