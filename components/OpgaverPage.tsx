import { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'preact/hooks';
import {
  ClipboardList,
  Clock,
  Check,
  AlertTriangle,
  Search,
  X,
  XCircle,
  ChevronUp,
  Eye,
  EyeOff,
  CornerDownLeft,
  Hourglass,
  MessageSquareText,
  FileText,
  Loader2,
  List,
  CalendarDays,
  CalendarCheck,
  ChevronDown,
  History,
} from 'lucide-react';
import { OpgaveDetailSheet } from '@/components/OpgaveDetailSheet';
import { OpgaverCalendar, type CalendarTone } from '@/components/OpgaverCalendar';
import {
  countdownApplies,
  formatDeadlineCountdown,
  getDeadlineCountdown,
  minuteTicker,
  COUNTDOWN_WINDOW_MS,
  type DeadlineCountdown,
} from '@/lib/deadline-countdown';
import { normalizeString } from '@/lib/fuzzy-search';
import { PinCountdownButton, canPinAssignment, useAssignmentPins } from '@/components/PinCountdownButton';
import { isMeaningfulAssignmentGrade } from '@/lib/opgave-detail';
import { getSettings, updateSetting } from '@/lib/settings-storage';
import { getHoldHue, getHoldDisplayName, getSubjectIdentityKey } from '@/lib/hold-mapping';
import { getExerciseIdFromUrl, loadIgnoredMissingIds } from '@/lib/opgaver-ignored';
import { saveCachedOpgaver } from '@/lib/opgaver-deadlines-cache';
import { isOtherSchoolYearSelected } from '@/lib/school-year';
import {
  enrichTeacherReturns,
  teacherReturnFromListFields,
  type TeacherReturnSummary,
} from '@/lib/opgave-return';
import { cn } from '@/lib/utils';
import { parseOpgaveRowsFromDOM, type OpgaveRow } from '@/lib/opgaver-parser';
import { getIsoWeekKey } from '@/lib/iso-week';
import {
  pastExpandedKey,
  readPastExpanded,
  resolvePastSection,
  splitTimeline,
  writePastExpanded,
} from '@/lib/opgaver-timeline';
import { getCachedProfile, getLoggedInUserId } from '@/lib/profile-cache';
import { useTranslation, formatMonth, formatWeekday } from '@/lib/i18n';
import { keyEventRoot } from '@/lib/key-events';
import { lectioFetch } from '@/lib/lectio-fetch';

// ── Types ──────────────────────────────────────────────────────────────

export interface OpgaveEntry extends OpgaveRow {
  teacherReturn: TeacherReturnSummary;
}

// ── Week helpers ──────────────────────────────────────────────────────

function getWeekKey(date: Date): string {
  // ISO week-year, not the Monday's calendar year: 2024-12-30 is 2025-W01.
  return getIsoWeekKey(date);
}

function getWeekLabel(weekKey: string, now: Date, labels: { thisWeek: string; nextWeek: string; lastWeek: string; weekNumber: (n: number) => string }): string {
  const thisWeekKey = getWeekKey(now);
  if (weekKey === thisWeekKey) return labels.thisWeek;

  const nextWeek = new Date(now);
  nextWeek.setDate(nextWeek.getDate() + 7);
  if (weekKey === getWeekKey(nextWeek)) return labels.nextWeek;

  const lastWeek = new Date(now);
  lastWeek.setDate(lastWeek.getDate() - 7);
  if (weekKey === getWeekKey(lastWeek)) return labels.lastWeek;

  const weekNum = parseInt(weekKey.split('-W')[1], 10);
  return labels.weekNumber(weekNum);
}

function getWeekDateRange(weekKey: string): string {
  const [yearStr, wStr] = weekKey.split('-W');
  const year = parseInt(yearStr, 10);
  const week = parseInt(wStr, 10);

  const jan4 = new Date(year, 0, 4);
  const dayOfWeek = jan4.getDay() || 7;
  const monday = new Date(jan4);
  monday.setDate(jan4.getDate() - dayOfWeek + 1 + (week - 1) * 7);

  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  const fmtDay = (d: Date) => `${d.getDate()}. ${formatMonth(d)}`;

  if (monday.getMonth() === sunday.getMonth()) {
    return `${monday.getDate()}–${sunday.getDate()}. ${formatMonth(monday)}`;
  }
  return `${fmtDay(monday)} – ${fmtDay(sunday)}`;
}

// ── School year helpers ───────────────────────────────────────────────
// Danish school year runs Aug–Jul. Returns the starting calendar year:
// Aug 2025 → Jul 2026 = 2025 ("2025/26").

function getSchoolYear(date: Date): number {
  const m = date.getMonth();
  return m >= 7 ? date.getFullYear() : date.getFullYear() - 1;
}

function formatSchoolYear(startYear: number): string {
  const endShort = String((startYear + 1) % 100).padStart(2, '0');
  return `${startYear}/${endShort}`;
}

interface WeekGroup {
  key: string;
  label: string;
  dateRange: string;
  entries: OpgaveEntry[];
  totalHours: number;
}

function groupAllByWeek(items: OpgaveEntry[], now: Date, weekLabels: Parameters<typeof getWeekLabel>[2]): WeekGroup[] {
  const groups = new Map<string, OpgaveEntry[]>();

  for (const item of items) {
    const key = getWeekKey(item.deadline);
    const existing = groups.get(key);
    if (existing) existing.push(item);
    else groups.set(key, [item]);
  }

  const sortedKeys = [...groups.keys()].sort();
  return sortedKeys.map(key => {
    const entries = groups.get(key)!;
    let totalHours = 0;
    for (const e of entries) totalHours += parseStudentTimeHours(e.studentTime);
    return {
      key,
      label: getWeekLabel(key, now, weekLabels),
      dateRange: getWeekDateRange(key),
      entries,
      totalHours,
    };
  });
}

// ── Helpers ────────────────────────────────────────────────────────────

function formatTime(date: Date): string {
  return `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
}

function parseStudentTimeHours(studentTime: string): number {
  const normalized = studentTime.trim().replace(',', '.');
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseAbsencePercent(absence: string): number | null {
  const normalized = absence.replace(/\s|\u00a0/g, '').replace(',', '.');
  if (!normalized) return null;
  const match = normalized.match(/(\d+(?:\.\d+)?)%?/);
  if (!match) return null;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Lectio reports opgavefravær for this assignment. Any status counts: a late
 * hand-in is "afleveret" and can still carry fravær (e.g. "50 %"), and the
 * student needs to see that. "0 %" and an empty cell mean none.
 */
export function hasAssignmentFravaer(entry: Pick<OpgaveEntry, 'status' | 'absence' | 'statusText'>): boolean {
  const absencePercent = parseAbsencePercent(entry.absence);
  if (absencePercent !== null && absencePercent > 0) return true;
  return /frav[æa]r/i.test(entry.statusText);
}

/** Calendar pill colour for an assignment (see OpgaverCalendar). */
export function getCalendarTone(
  entry: Pick<OpgaveEntry, 'status' | 'awaiting' | 'grade' | 'teacherReturn'>,
  ignoredMissing = false,
): CalendarTone {
  if (entry.status === 'mangler') return ignoredMissing ? 'muted' : 'danger';
  if (entry.status === 'venter') return 'accent';
  if (isAwaitingReply(entry)) return 'neutral';
  return 'muted';
}

/** Mac shows ⌘K, everything else Ctrl K (navigator.userAgentData first). */
export function searchShortcutLabel(nav: { platform?: string; userAgent?: string; userAgentData?: { platform?: string } } | undefined
  = typeof navigator === 'undefined' ? undefined : navigator as any): string {
  const platform = nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(platform) ? '⌘K' : 'Ctrl K';
}

// Permanent teacher-return state comes from explicit grade/note evidence or
// background enrichment of the detail page. `Afventer` is workflow routing,
// not proof that the teacher responded.
function hasTeacherReturn(entry: Pick<OpgaveEntry, 'teacherReturn'>): boolean {
  return entry.teacherReturn?.state === 'returned';
}

/**
 * Handed in and Lectio routes it to the teacher ("Afventer: Lærer"), with no
 * grade or teacher return yet. `Afventer` is routing, so this only says
 * "waiting", never that feedback exists.
 */
export function isAwaitingReply(entry: Pick<OpgaveEntry, 'status' | 'awaiting' | 'grade' | 'teacherReturn'>): boolean {
  return entry.status === 'afleveret'
    && /l[æa]rer/i.test(entry.awaiting || '')
    && !isMeaningfulAssignmentGrade(entry.grade)
    && !hasTeacherReturn(entry);
}

function getAssignmentFravaerLabel(entry: Pick<OpgaveEntry, 'absence'>): string {
  const absencePercent = parseAbsencePercent(entry.absence);
  if (absencePercent === null) return 'Fravær';
  return `${String(absencePercent).replace('.', ',')}%`;
}

// ── Deadline display ──────────────────────────────────────────────────

type Urgency = 'overdue' | 'imminent' | 'soon' | 'normal';

interface DeadlineInfo {
  primary: string;
  secondary: string;
  urgency: Urgency;
}

function getDeadlineInfo(deadline: Date): DeadlineInfo {
  const now = new Date();
  const diffMs = deadline.getTime() - now.getTime();
  const timeStr = `kl. ${formatTime(deadline)}`;

  if (diffMs < 0) {
    const absDays = Math.floor(Math.abs(diffMs) / 86400000);
    const absHours = Math.floor(Math.abs(diffMs) / 3600000);
    let primary: string;
    if (absDays === 0) primary = absHours < 1 ? 'Lige overskredet' : `${absHours} t. siden`;
    else if (absDays === 1) primary = 'I går';
    else if (absDays <= 7) primary = `${absDays} dage siden`;
    else primary = `${deadline.getDate()}/${deadline.getMonth() + 1}`;
    return { primary, secondary: timeStr, urgency: 'overdue' };
  }

  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const deadlineDay = new Date(deadline);
  deadlineDay.setHours(0, 0, 0, 0);
  const calDayDiff = Math.round((deadlineDay.getTime() - todayStart.getTime()) / 86400000);

  const urgency: Urgency =
    diffMs < 24 * 3600000 ? 'imminent' :
    diffMs < 72 * 3600000 ? 'soon' : 'normal';

  let primary: string;
  let secondary: string;

  if (calDayDiff === 0) {
    primary = 'I dag';
    secondary = timeStr;
  } else if (calDayDiff === 1) {
    primary = 'I morgen';
    secondary = timeStr;
  } else if (calDayDiff === 2) {
    primary = 'I overmorgen';
    secondary = timeStr;
  } else if (calDayDiff <= 7) {
    const wd = formatWeekday(deadline);
    primary = wd.charAt(0).toUpperCase() + wd.slice(1);
    secondary = timeStr;
  } else {
    primary = `${deadline.getDate()}. ${formatMonth(deadline)}`;
    secondary = timeStr;
  }

  return { primary, secondary, urgency };
}

// ── Grade color ───────────────────────────────────────────────────────

function getGradeHue(grade: string): number {
  switch (grade.trim()) {
    case '12': return 145;
    case '10': return 145;
    case '7': return 210;
    case '4': return 50;
    case '02': return 40;
    case '00': return 25;
    case '-3': return 0;
    default: return 145;
  }
}

// ── DOM parser ─────────────────────────────────────────────────────────

export function parseOpgaverFromDOM(root: Document | Element = document): OpgaveEntry[] {
  return parseOpgaveRowsFromDOM(root).map((row) => ({
    ...row,
    teacherReturn: teacherReturnFromListFields({
      grade: row.grade,
      gradeNote: row.gradeExtra,
      studentNote: row.studentNote,
    }),
  }));
}

// ── Fetch all opgaver ─────────────────────────────────────────────────

/**
 * Post back to untick Lectio's "Vis kun aktuelle" / "indeværende skoleår"
 * filters and parse the full list. Lectio has no read-only (GET) way to get
 * the unfiltered list. Only the Opgaver page may call this, while the student
 * is on it and the "Vis alle opgaver" toggle is on (default ON, see
 * lib/opgaver-show-all.ts). It's a real postback against their account, so
 * background features (forside, schedule cache, notifications) must never
 * call it; they read the full list this page caches.
 */
export async function fetchAllOpgaver(lane: 'user' | 'page' = 'user'): Promise<OpgaveEntry[] | null> {
  const currentCB = document.querySelector<HTMLInputElement>(
    '#s_m_Content_Content_CurrentExerciseFilterCB'
  );
  const thisTermCB = document.querySelector<HTMLInputElement>(
    '#s_m_Content_Content_ShowThisTermOnlyCB'
  );
  // Nothing to disable — page already shows everything.
  if (!currentCB?.checked && !thisTermCB?.checked) return null;

  const form = document.querySelector<HTMLFormElement>('#aspnetForm');
  if (!form) return null;

  const formData = new URLSearchParams();

  const elements = form.elements;
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i] as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const name = el.getAttribute('name');
    if (!name) continue;

    if (el instanceof HTMLInputElement) {
      if (el.type === 'checkbox' || el.type === 'radio') {
        // Omitting the field = unchecked after postback
        if (name === 's$m$Content$Content$CurrentExerciseFilterCB') continue;
        if (name === 's$m$Content$Content$ShowThisTermOnlyCB') continue;
        if (el.checked) formData.append(name, el.value || 'on');
      } else if (el.type !== 'submit' && el.type !== 'button' && el.type !== 'image') {
        formData.append(name, el.value);
      }
    } else if (el instanceof HTMLSelectElement) {
      formData.append(name, el.value);
    } else if (el instanceof HTMLTextAreaElement) {
      formData.append(name, el.value);
    }
  }

  // Target whichever checkbox is currently checked; that's what the postback toggles
  const eventTarget = currentCB?.checked
    ? 's$m$Content$Content$CurrentExerciseFilterCB'
    : 's$m$Content$Content$ShowThisTermOnlyCB';
  formData.set('__EVENTTARGET', eventTarget);
  formData.set('__EVENTARGUMENT', '');

  try {
    const pageUrl = new URL(window.location.pathname + window.location.search, window.location.origin).href;
    const response = await lectioFetch(pageUrl, {
      method: 'POST',
      credentials: 'include', lane,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formData.toString(),
    });

    if (!response.ok) return null;

    const html = await response.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    return parseOpgaverFromDOM(doc);
  } catch (err) {
    // Transient network failures here are expected and handled — we degrade to
    // an empty list. Use console.warn so the global console.error capture in
    // entrypoints/content.tsx doesn't report this as an error-tracking issue.
    console.warn('[BetterLectio] Failed to fetch all opgaver:', err);
    return null;
  }
}

// ── Storage ───────────────────────────────────────────────────────────

const MISSING_IGNORED_PREFIX = 'bl-opgaver-ignored-missing-';

function getMissingIgnoreStorageKey(schoolId: string): string {
  return `${MISSING_IGNORED_PREFIX}${schoolId}`;
}

// ── Component ──────────────────────────────────────────────────────────

/** Lectio's own default filter on OpgaverElev, mirrored as an explicit toggle. */
export interface LectioFilterControl {
  /** True once the full (unfiltered) list is shown. */
  showAll: boolean;
  loading: boolean;
  onChange: (showAll: boolean) => void;
}

interface OpgaverPageProps {
  entries: OpgaveEntry[];
  schoolId: string;
  /** Present when Lectio's "Vis kun aktuelle"/skoleår filter is on for this page. */
  lectioFilter?: LectioFilterControl;
}

/** `svar` = handed in, waiting on the teacher (see isAwaitingReply). */
type StatusFilter = 'venter' | 'mangler' | 'afleveret' | 'svar';

// ── View mode (Liste / Kalender) ──────────────────────────────────────

export type OpgaverViewMode = 'list' | 'calendar';
const VIEW_MODE_KEY = 'bl-opgaver-view';

function loadViewMode(): OpgaverViewMode {
  try {
    return localStorage.getItem(VIEW_MODE_KEY) === 'calendar' ? 'calendar' : 'list';
  } catch {
    return 'list';
  }
}

function saveViewMode(mode: OpgaverViewMode): void {
  try {
    localStorage.setItem(VIEW_MODE_KEY, mode);
  } catch { /* private mode / blocked storage: the choice just isn't remembered */ }
}

/** With more subjects than this, the pills collapse into a searchable picker. */
export const SUBJECT_PICKER_THRESHOLD = 8;

interface SubjectOption {
  key: string;
  representativeHold: string;
  label: string;
  /** Every raw Lectio hold grouped under this subject (search matches them too). */
  holds: string[];
}

/** Picker search: Danish-folded, every word must match the name or a raw hold code. */
export function filterSubjectOptions<T extends { label: string; holds: string[] }>(options: T[], query: string): T[] {
  const terms = normalizeString(query).split(' ').filter(Boolean);
  if (terms.length === 0) return options;
  return options.filter(option => {
    const text = [option.label, ...option.holds].join(' ');
    // Both "oe" and "o" spellings of ø (æ, å likewise) find the subject.
    const haystack = `${normalizeString(text)} ${normalizeString(text.replace(/[øØ]/g, 'o').replace(/[æÆåÅ]/g, 'a'))}`;
    return terms.every(term => haystack.includes(term));
  });
}

// ── Live countdown (shared minute ticker) ─────────────────────────────

/**
 * Countdown state for a row, re-rendered by the page-wide minute ticker.
 * Only rows that are not handed in and are within ~2 days of their deadline
 * subscribe, so a long list adds no timers and almost no re-renders.
 */
function useLiveCountdown(deadline: Date, applies: boolean): DeadlineCountdown | null {
  const [now, setNow] = useState(() => Date.now());
  const due = deadline.getTime();
  const watch = applies
    && Number.isFinite(due)
    && due - now <= 2 * COUNTDOWN_WINDOW_MS
    && now - due <= COUNTDOWN_WINDOW_MS + 60_000;
  useEffect(() => {
    if (!watch) return;
    setNow(Date.now());
    return minuteTicker.subscribe(setNow);
  }, [watch, due]);
  return applies ? getDeadlineCountdown(deadline, new Date(now)) : null;
}

export function OpgaverPage({ entries: entriesProp, schoolId, lectioFilter }: OpgaverPageProps) {
  const { t } = useTranslation();
  const { isPinned, togglePin } = useAssignmentPins(schoolId);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSubjectKey, setSelectedSubjectKey] = useState<string | null>(null);
  const [selectedSchoolYear, setSelectedSchoolYear] = useState<number | null>(() => getSchoolYear(new Date()));
  const [showAllSubjects, setShowAllSubjects] = useState(false);
  const [subjectPillsHeight, setSubjectPillsHeight] = useState<number | null>(null);
  const [subjectPillsOverflow, setSubjectPillsOverflow] = useState(false);
  const [hiddenSubjectKeys, setHiddenSubjectKeys] = useState<Set<string>>(
    () => new Set(getSettings().assignments.hiddenSubjectKeys),
  );
  const [statusFilter, setStatusFilter] = useState<StatusFilter | null>(null);
  const [viewMode, setViewMode] = useState<OpgaverViewMode>(loadViewMode);
  const changeViewMode = (mode: OpgaverViewMode) => {
    setViewMode(mode);
    saveViewMode(mode);
  };
  const [teacherReturnOnly, setTeacherReturnOnly] = useState(false);
  const [enrichedReturns, setEnrichedReturns] = useState<Record<string, TeacherReturnSummary>>({});
  const [selectedEntry, setSelectedEntry] = useState<OpgaveEntry | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [opgaveViewMode, setOpgaveViewMode] = useState<'modal' | 'sheet'>(
    () => getSettings().behavior?.opgaveViewMode ?? 'sheet',
  );
  const swapOpgaveViewMode = () => {
    const next = opgaveViewMode === 'modal' ? 'sheet' : 'modal';
    setOpgaveViewMode(next);
    updateSetting('behavior', 'opgaveViewMode', next);
  };
  const [ignoredMissingIds, setIgnoredMissingIds] = useState<Set<string>>(new Set());
  // Locally patched statuses (keyed by exerciseId) so successful submits flip
  // the row to "afleveret" without a page reload. Survives prop replacement
  // when injectOpgaverPage re-renders with the fetched full list.
  const [submittedOverrides, setSubmittedOverrides] = useState<Set<string>>(new Set());
  // "Tidligere uger" open/closed, remembered per browser and student.
  const pastKey = useMemo(
    () => pastExpandedKey(schoolId, getLoggedInUserId() || getCachedProfile()?.studentId),
    [schoolId],
  );
  const [pastExpanded, setPastExpanded] = useState(() => readPastExpanded(pastKey));
  useEffect(() => { setPastExpanded(readPastExpanded(pastKey)); }, [pastKey]);
  // Where this week is relative to the view when the "Denne uge" button has a job, else null.
  const [jumpDirection, setJumpDirection] = useState<'up' | 'down' | null>(null);
  const currentWeekRef = useRef<HTMLDivElement>(null);
  const pastToggleRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const subjectPillsRef = useRef<HTMLDivElement>(null);

  const baseEntries = submittedOverrides.size === 0
    ? entriesProp
    : entriesProp.map((e) => {
        const eid = getExerciseIdFromUrl(e.url);
        if (eid && submittedOverrides.has(eid) && e.status !== 'afleveret') {
          return { ...e, status: 'afleveret' as const, statusText: 'Afleveret' };
        }
        return e;
      });
  const entries = baseEntries.map(entry => ({
    ...entry,
    studentNote: entry.studentNote ?? '',
    teacherReturn: enrichedReturns[entry.url]
      || entry.teacherReturn
      || teacherReturnFromListFields({
        grade: entry.grade,
        gradeNote: entry.gradeExtra,
        studentNote: entry.studentNote,
      }),
  }));

  useEffect(() => {
    setIgnoredMissingIds(loadIgnoredMissingIds(schoolId));
  }, [schoolId]);

  useEffect(() => {
    const reloadHiddenSubjects = () => {
      const next = new Set(getSettings().assignments.hiddenSubjectKeys);
      setHiddenSubjectKeys(next);
      setSelectedSubjectKey(current => current && next.has(current) ? null : current);
    };
    window.addEventListener('betterlectio:opgaverSettingsChanged', reloadHiddenSubjects);
    window.addEventListener('betterlectio:settings-hydrated', reloadHiddenSubjects);
    return () => {
      window.removeEventListener('betterlectio:opgaverSettingsChanged', reloadHiddenSubjects);
      window.removeEventListener('betterlectio:settings-hydrated', reloadHiddenSubjects);
    };
  }, []);

  // Persist parsed opgaver list to school-scoped cache so the schedule page
  // can render deadline bricks without re-fetching.
  useEffect(() => {
    if (entriesProp.length === 0) return;
    // Another school year selected in the Lectio session: that list must not
    // replace the current year's cache (deadline bricks, calendar feed).
    if (isOtherSchoolYearSelected(document)) return;
    // A filtered (Lectio default) list is merged over the cache so it doesn't
    // wipe older assignments loaded earlier with "Vis alle opgaver".
    saveCachedOpgaver(schoolId, entriesProp, { partial: !!lectioFilter && !lectioFilter.showAll });
  }, [entriesProp, schoolId, lectioFilter?.showAll]);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ url: string; exerciseId: string | null }>).detail;
      const eid = detail?.exerciseId;
      if (!eid) return;
      setSubmittedOverrides((prev) => {
        if (prev.has(eid)) return prev;
        const next = new Set(prev);
        next.add(eid);
        return next;
      });
    };
    window.addEventListener('betterlectio:opgaveSubmitted', handler);
    return () => window.removeEventListener('betterlectio:opgaveSubmitted', handler);
  }, []);

  // Position the scroll container so this week (the first upcoming week) is at
  // the top — runs synchronously before paint so the user never sees it jump.
  // Offset matches the compact content padding so the week lands just below
  // the top fade instead of leaving a large empty runway. Earlier weeks sit
  // folded at the end ("Tidligere uger"), so nothing old is above it.
  // With missing work, the page opens on the "Kræver opmærksomhed" groups
  // (Mangler first); this week follows right below them.
  useLayoutEffect(() => {
    if (!scrollRef.current || entries.length === 0) return;
    if (viewMode === 'calendar' || focusRef.current?.dataset.hasMissing === 'true') {
      scrollRef.current.scrollTop = 0;
      return;
    }
    if (!currentWeekRef.current) return;
    scrollRef.current.scrollTop = currentWeekRef.current.offsetTop - 32;
  }, [entries.length, viewMode]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    keyEventRoot().addEventListener('keydown', handler);
    return () => keyEventRoot().removeEventListener('keydown', handler);
  }, []);

  const openEntry = (entry: OpgaveEntry) => {
    setSelectedEntry(entry);
    setSheetOpen(true);
  };
  const openDetail = (e: MouseEvent, entry: OpgaveEntry) => {
    e.preventDefault();
    openEntry(entry);
  };

  const toggleIgnoreMissing = (entry: OpgaveEntry) => {
    const exerciseId = getExerciseIdFromUrl(entry.url);
    if (!exerciseId) return;

    setIgnoredMissingIds((prev) => {
      const next = new Set(prev);
      if (next.has(exerciseId)) next.delete(exerciseId);
      else next.add(exerciseId);

      try {
        const key = getMissingIgnoreStorageKey(schoolId);
        localStorage.setItem(key, JSON.stringify([...next]));
      } catch { /* noop */ }

      return next;
    });
  };

  const togglePast = (next: boolean, fromBottom = false) => {
    setPastExpanded(next);
    writePastExpanded(pastKey, next);
    if (next || !fromBottom) return;
    // Collapsing from the bottom of a long list: bring the section header back
    // into view and keep focus on a control that still exists.
    requestAnimationFrame(() => {
      const container = scrollRef.current;
      const toggle = pastToggleRef.current;
      if (!container || !toggle) return;
      toggle.focus({ preventScroll: true });
      const top = toggle.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 32;
      container.scrollTo({ top: Math.max(0, top) });
    });
  };

  const scrollToCurrentWeek = () => {
    if (scrollRef.current && currentWeekRef.current) {
      scrollRef.current.scrollTo({
        top: currentWeekRef.current.offsetTop - 32,
        behavior: 'smooth',
      });
    }
  };

  // ── Filtering ──
  const queryLower = searchQuery.toLowerCase().trim();
  const now = new Date();
  const currentSchoolYear = getSchoolYear(now);
  const visibleEntries = entries.filter(entry => !hiddenSubjectKeys.has(getSubjectIdentityKey(entry.hold)));
  const entriesForSelectedYear = selectedSchoolYear === null
    ? visibleEntries
    : visibleEntries.filter(e => getSchoolYear(e.deadline) === selectedSchoolYear);
  const enrichmentKey = entriesForSelectedYear
    .filter(entry => entry.status === 'afleveret' && !!entry.url)
    .map(entry => entry.url)
    .sort()
    .join('|');

  useEffect(() => {
    if (!enrichmentKey) return;
    let current = true;
    const urls = enrichmentKey.split('|');
    void enrichTeacherReturns(urls, schoolId, (url, summary) => {
      if (!current) return;
      setEnrichedReturns(previous => {
        const existing = previous[url];
        if (existing && JSON.stringify(existing) === JSON.stringify(summary)) return previous;
        return { ...previous, [url]: summary };
      });
    });
    return () => { current = false; };
  }, [enrichmentKey, schoolId]);

  useEffect(() => {
    const handler = (event: Event) => {
      const payload = (event as CustomEvent<{ url?: string; summary?: TeacherReturnSummary }>).detail;
      if (!payload?.url || !payload.summary) return;
      setEnrichedReturns(previous => ({ ...previous, [payload.url!]: payload.summary! }));
    };
    window.addEventListener('betterlectio:opgaveReturnUpdated', handler as EventListener);
    return () => window.removeEventListener('betterlectio:opgaveReturnUpdated', handler as EventListener);
  }, []);
  const hiddenSubjectsInSelectedYear = new Set(
    entries
      .filter(entry => selectedSchoolYear === null || getSchoolYear(entry.deadline) === selectedSchoolYear)
      .map(entry => getSubjectIdentityKey(entry.hold))
      .filter(key => hiddenSubjectKeys.has(key)),
  ).size;

  const subjectOptions: SubjectOption[] = [...entriesForSelectedYear.reduce((options, entry) => {
    const key = getSubjectIdentityKey(entry.hold);
    const existing = options.get(key);
    if (!existing) {
      options.set(key, {
        key,
        representativeHold: entry.hold,
        label: getHoldDisplayName(entry.hold),
        holds: [entry.hold],
      });
    } else if (!existing.holds.includes(entry.hold)) {
      existing.holds.push(entry.hold);
    }
    return options;
  }, new Map<string, SubjectOption>()).values()]
    .sort((a, b) => a.label.localeCompare(b.label, 'da'));
  const useSubjectPicker = subjectOptions.length > SUBJECT_PICKER_THRESHOLD;

  // Keep the active filter visible in the collapsed two-row view.
  const displayedSubjectOptions = selectedSubjectKey
    ? [
        ...subjectOptions.filter(option => option.key === selectedSubjectKey),
        ...subjectOptions.filter(option => option.key !== selectedSubjectKey),
      ]
    : subjectOptions;

  useLayoutEffect(() => {
    const container = subjectPillsRef.current;
    if (!container) {
      setSubjectPillsHeight(null);
      setSubjectPillsOverflow(false);
      return;
    }

    const measure = () => {
      const pills = Array.from(container.children) as HTMLElement[];
      const containerTop = container.getBoundingClientRect().top;
      const pillMetrics = pills.map(pill => ({
        element: pill,
        top: Math.round(pill.getBoundingClientRect().top - containerTop),
      }));
      const rowTops = [...new Set(pillMetrics.map(pill => pill.top))].sort((a, b) => a - b);
      if (rowTops.length <= 2) {
        setSubjectPillsHeight(null);
        setSubjectPillsOverflow(false);
        return;
      }

      const secondRowTop = rowTops[1];
      const secondRowBottom = Math.max(
        ...pillMetrics
          .filter(pill => pill.top === secondRowTop)
          .map(pill => pill.top + pill.element.offsetHeight),
      );
      setSubjectPillsHeight(secondRowBottom);
      setSubjectPillsOverflow(true);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [displayedSubjectOptions.length, selectedSchoolYear, selectedSubjectKey, useSubjectPicker]);

  const matchesNonStatusFilters = (entry: OpgaveEntry, ignoreSubject = false) => {
    if (hiddenSubjectKeys.has(getSubjectIdentityKey(entry.hold))) return false;
    if (!ignoreSubject && selectedSubjectKey && getSubjectIdentityKey(entry.hold) !== selectedSubjectKey) return false;
    if (selectedSchoolYear !== null && getSchoolYear(entry.deadline) !== selectedSchoolYear) return false;
    if (queryLower && !entry.title.toLowerCase().includes(queryLower) &&
        !entry.hold.toLowerCase().includes(queryLower) &&
        !getHoldDisplayName(entry.hold).toLowerCase().includes(queryLower)) return false;
    return true;
  };

  const matchesStatusFilters = (e: OpgaveEntry) => {
    if (teacherReturnOnly && !hasTeacherReturn(e)) return false;
    if (statusFilter === 'svar') {
      if (!isAwaitingReply(e)) return false;
    } else if (statusFilter) {
      if (e.status !== statusFilter) return false;
      // When filtering to "mangler", exclude ignored so the list matches the count.
      if (statusFilter === 'mangler') {
        const eid = getExerciseIdFromUrl(e.url);
        if (eid && ignoredMissingIds.has(eid)) return false;
      }
    }
    return true;
  };
  const filtered = visibleEntries.filter(e => matchesNonStatusFilters(e) && matchesStatusFilters(e));

  // Per-subject counts for the current tab: every filter except the subject
  // itself, so "Matematik 3" says what you get when you click it.
  const subjectCounts = new Map<string, number>();
  let subjectCountTotal = 0;
  for (const entry of visibleEntries) {
    if (!matchesNonStatusFilters(entry, true) || !matchesStatusFilters(entry)) continue;
    const key = getSubjectIdentityKey(entry.hold);
    subjectCounts.set(key, (subjectCounts.get(key) ?? 0) + 1);
    subjectCountTotal++;
  }
  const selectedSubjectOption = selectedSubjectKey
    ? subjectOptions.find(option => option.key === selectedSubjectKey) ?? null
    : null;

  const sorted = [...filtered].sort((a, b) => a.deadline.getTime() - b.deadline.getTime());
  const weekLabels = {
    thisWeek: t('opgaver.timeline.thisWeek'),
    nextWeek: t('opgaverPage.nextWeek'),
    lastWeek: t('opgaverPage.lastWeek'),
    weekNumber: (n: number) => t('opgaverPage.weekNumber', { n: String(n) }),
  };
  const weekGroups = groupAllByWeek(sorted, now, weekLabels);
  const currentWeekKey = getWeekKey(now);
  // Below the attention groups: this week and what comes after, then every
  // earlier week folded into one "Tidligere uger" section at the end.
  const { upcoming: upcomingWeeks, past: pastWeeks } = splitTimeline(weekGroups, now);
  const pastCount = pastWeeks.reduce((n, group) => n + group.entries.length, 0);
  // A past school year has nothing upcoming by definition: no "Ingen kommende" note there.
  const viewingPastYear = selectedSchoolYear !== null && selectedSchoolYear < currentSchoolYear;
  const pastSection = resolvePastSection({
    savedExpanded: pastExpanded,
    narrowed: queryLower !== '' || statusFilter !== null || teacherReturnOnly,
    upcomingEmpty: upcomingWeeks.length === 0,
  });
  // Where the page opens (without missing work) and where "Denne uge" jumps:
  // the first upcoming week, else the "Ingen kommende opgaver" note, else the
  // past section (past school year).
  const anchorKey = upcomingWeeks[0]?.key ?? (viewingPastYear ? 'past' : 'none');

  // The "Denne uge" button only has a job while the anchor is out of view and
  // the list can actually scroll to it (never a dead button on a short list).
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container || viewMode !== 'list') {
      setJumpDirection(null);
      return;
    }
    const update = () => {
      const anchor = currentWeekRef.current;
      if (!anchor) {
        setJumpDirection(null);
        return;
      }
      const top = anchor.getBoundingClientRect().top - container.getBoundingClientRect().top;
      const outOfView = top < 0 || top > container.clientHeight - 96;
      const target = Math.min(
        Math.max(0, top + container.scrollTop - 32),
        container.scrollHeight - container.clientHeight,
      );
      const reachable = Math.abs(target - container.scrollTop) > 24;
      setJumpDirection(outOfView && reachable ? (top < 0 ? 'up' : 'down') : null);
    };
    update();
    container.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(container);
    if (container.firstElementChild) observer.observe(container.firstElementChild);
    return () => {
      container.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, [viewMode, anchorKey, filtered.length]);

  // Always keep the current year available as an explicit selection, even for
  // a new student with no assignments yet or an alumnus viewing old history.
  const schoolYears = [...new Set([currentSchoolYear, ...entries.map(e => getSchoolYear(e.deadline))])]
    .sort((a, b) => b - a);
  const countScope = visibleEntries.filter(entry => matchesNonStatusFilters(entry));

  const missingCount = countScope.filter(e => {
    if (e.status !== 'mangler') return false;
    const eid = getExerciseIdFromUrl(e.url);
    return !eid || !ignoredMissingIds.has(eid);
  }).length;

  const submittedCount = countScope.filter(e => e.status === 'afleveret').length;
  const awaitingReply = countScope.filter(isAwaitingReply).sort((a, b) => b.deadline.getTime() - a.deadline.getTime());
  const awaitingReplyCount = awaitingReply.length;
  const missingFocus = countScope
    .filter(e => {
      if (e.status !== 'mangler') return false;
      const eid = getExerciseIdFromUrl(e.url);
      return !eid || !ignoredMissingIds.has(eid);
    })
    .sort((a, b) => b.deadline.getTime() - a.deadline.getTime());
  // The "Kræver opmærksomhed" groups sit above the timeline in the plain view.
  const showFocusGroups = !statusFilter && !teacherReturnOnly && !queryLower
    && (missingFocus.length > 0 || awaitingReplyCount > 0);
  const waitingCount = countScope.filter(e => e.status === 'venter').length;
  const returnedCount = countScope.filter(hasTeacherReturn).length;

  const hasActiveFilters = selectedSubjectKey !== null || queryLower !== '' || statusFilter !== null || teacherReturnOnly || selectedSchoolYear !== currentSchoolYear;

  const selectSchoolYear = (year: number | null) => {
    setSelectedSchoolYear(year);
    if (!selectedSubjectKey) return;
    const subjectStillExists = entries.some(entry =>
      (year === null || getSchoolYear(entry.deadline) === year)
      && getSubjectIdentityKey(entry.hold) === selectedSubjectKey,
    );
    if (!subjectStillExists) setSelectedSubjectKey(null);
  };

  const toggleStatusFilter = (next: StatusFilter) => {
    setStatusFilter(prev => (prev === next ? null : next));
  };

  const pastCountLabel = (n: number) => n === 1
    ? t('opgaverPage.assignmentCountSingular', { n: String(n) })
    : t('opgaverPage.assignmentCountPlural', { n: String(n) });

  const renderWeek = (group: WeekGroup, isAnchor: boolean) => (
    <div key={group.key} ref={isAnchor ? currentWeekRef : undefined}>
      <WeekHeader group={group} isCurrentWeek={group.key === currentWeekKey} />
      <div className="mt-3 space-y-2.5">
        {group.entries.map((entry, i) => (
          <AssignmentRow
            key={entry.url || i}
            entry={entry}
            ignoredIds={ignoredMissingIds}
            onToggleIgnore={toggleIgnoreMissing}
            onClick={openDetail}
            index={i}
            pinned={isPinned(entry)}
            onTogglePin={togglePin}
          />
        ))}
      </div>
    </div>
  );

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden">
      {/* ── Fixed header — never scrolls ───────── */}
      <div className="shrink-0 bg-background px-10 pb-4 pt-6">
        <div className="mx-auto max-w-7xl">
          {/* Title row */}
          <div className="flex flex-wrap items-center justify-between gap-4 pb-3">
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <h1 className="text-[2.25rem] font-[800] tracking-[-0.02em] text-foreground">{t('opgaverPage.title')}</h1>
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-base text-muted-foreground">
                <span className="px-0.5">
                  <span className="tabular-nums">{filtered.length === 1 ? t('opgaverPage.assignmentSingular', { n: String(filtered.length) }) : t('opgaverPage.assignmentPlural', { n: String(filtered.length) })}</span>
                </span>
                {missingCount > 0 && (
                  <>
                    <span aria-hidden className="text-muted-foreground/30">&middot;</span>
                    <StatusPill
                      tone="missing"
                      active={statusFilter === 'mangler'}
                      onToggle={() => toggleStatusFilter('mangler')}
                      removeFilterLabel={t('opgaverPage.removeFilter')}
                      showOnlyLabel={t('opgaverPage.showOnly')}
                    >
                      <span className="tabular-nums">{missingCount}</span> {t('opgaverPage.missing')}
                    </StatusPill>
                  </>
                )}
                {waitingCount > 0 && (
                  <>
                    <span aria-hidden className="text-muted-foreground/30">&middot;</span>
                    <StatusPill
                      tone="waiting"
                      active={statusFilter === 'venter'}
                      onToggle={() => toggleStatusFilter('venter')}
                      removeFilterLabel={t('opgaverPage.removeFilter')}
                      showOnlyLabel={t('opgaverPage.showOnly')}
                    >
                      <span className="tabular-nums">{waitingCount}</span> {t('opgaverPage.pending')}
                    </StatusPill>
                  </>
                )}
                {awaitingReplyCount > 0 && (
                  <>
                    <span aria-hidden className="text-muted-foreground/30">&middot;</span>
                    <StatusPill
                      tone="waiting"
                      active={statusFilter === 'svar'}
                      onToggle={() => toggleStatusFilter('svar')}
                      removeFilterLabel={t('opgaverPage.removeFilter')}
                      showOnlyLabel={t('opgaverPage.showOnly')}
                    >
                      <Hourglass size={13} aria-hidden />
                      <span className="tabular-nums">{awaitingReplyCount}</span> {t('opgaverPage.awaitingReply')}
                    </StatusPill>
                  </>
                )}
                {submittedCount > 0 && (
                  <>
                    <span aria-hidden className="text-muted-foreground/30">&middot;</span>
                    <StatusPill
                      tone="done"
                      active={statusFilter === 'afleveret'}
                      onToggle={() => toggleStatusFilter('afleveret')}
                      removeFilterLabel={t('opgaverPage.removeFilter')}
                      showOnlyLabel={t('opgaverPage.showOnly')}
                    >
                      <span className="tabular-nums">{submittedCount}</span> {t('opgaverPage.submitted')}
                    </StatusPill>
                  </>
                )}
                {returnedCount > 0 && (
                  <>
                    <span aria-hidden className="text-muted-foreground/30">&middot;</span>
                    <StatusPill
                      tone="returned"
                      active={teacherReturnOnly}
                      onToggle={() => setTeacherReturnOnly(value => !value)}
                      removeFilterLabel={t('opgaverPage.removeFilter')}
                      showOnlyLabel={t('opgaverPage.showOnly')}
                    >
                      <CornerDownLeft size={13} aria-hidden />
                      <span className="tabular-nums">{returnedCount}</span> {t('opgaverPage.returnedBadge')}
                    </StatusPill>
                  </>
                )}
              </div>
            </div>
            {viewMode === 'list' && filtered.length > 0 && (
              // Only offered while this week is out of view (e.g. below the
              // Mangler group, or after scrolling into Tidligere uger). Hidden
              // rather than unmounted so the header never shifts.
              <button
                type="button"
                aria-hidden={jumpDirection === null}
                tabIndex={jumpDirection === null ? -1 : 0}
                className={cn(
                  'inline-flex min-h-10 shrink-0 items-center gap-2 rounded-xl border border-border bg-card px-4 text-sm font-medium text-muted-foreground transition-[background-color,transform,opacity,visibility] duration-150 hover:bg-accent hover:text-foreground active:scale-[0.97]',
                  jumpDirection === null && 'invisible opacity-0',
                )}
                onClick={scrollToCurrentWeek}
              >
                <ChevronUp size={16} aria-hidden className={cn(jumpDirection !== 'up' && 'rotate-180')} />
                {t('opgaverPage.jumpToCurrentWeek')}
              </button>
            )}
          </div>

          {/* Search + filters */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[min(100%,24rem)] flex-1">
              <Search size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground/50" />
              <input
                ref={searchRef}
                data-bl-cmdk-local=""
                type="text"
                className="h-10 w-full rounded-xl border border-border bg-card pl-11 pr-28 text-base text-foreground outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted-foreground/50 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
                placeholder={t('opgaverPage.searchPlaceholder')}
                value={searchQuery}
                onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="absolute right-[4.25rem] top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:text-foreground"
                  onClick={() => setSearchQuery('')}
                >
                  <X size={16} />
                </button>
              )}
              <kbd className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 rounded-md border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{searchShortcutLabel()}</kbd>
              </div>

              {(schoolYears.length > 1 || lectioFilter) && (
                <div className="flex flex-wrap items-center gap-2">
                  {schoolYears.length > 1 && (<>
                  <span className="text-sm font-semibold uppercase tracking-wide text-muted-foreground/60">
                    {t('opgaverPage.schoolYearLabel')}
                  </span>
                  <button
                    type="button"
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition-[background-color,transform] duration-150 active:scale-[0.97]',
                      selectedSchoolYear === null
                        ? 'border-primary/30 bg-primary/10 text-foreground'
                        : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                    onClick={() => selectSchoolYear(null)}
                  >
                    {t('opgaverPage.allYears')}
                  </button>
                  {schoolYears.map(year => {
                    const active = selectedSchoolYear === year;
                    const isCurrent = year === currentSchoolYear;
                    return (
                      <button
                        key={year}
                        type="button"
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium tabular-nums transition-[background-color,transform] duration-150 active:scale-[0.97]',
                          active
                            ? 'border-primary/30 bg-primary/10 text-foreground'
                            : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground',
                        )}
                        onClick={() => selectSchoolYear(active ? null : year)}
                      >
                        {formatSchoolYear(year)}
                        {isCurrent && (
                          <span className="rounded-full bg-primary/15 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-primary">
                            {t('opgaverPage.currentYearBadge')}
                          </span>
                        )}
                      </button>
                    );
                  })}
                  </>)}
                  {lectioFilter && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={lectioFilter.showAll}
                      disabled={lectioFilter.loading}
                      title={t('opgaverPage.showAllHint')}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition-[background-color,transform] duration-150 active:scale-[0.97] disabled:opacity-70',
                        lectioFilter.showAll
                          ? 'border-primary/30 bg-primary/10 text-foreground'
                          : 'border-dashed border-border text-muted-foreground hover:bg-accent hover:text-foreground',
                      )}
                      onClick={() => lectioFilter.onChange(!lectioFilter.showAll)}
                    >
                      {lectioFilter.loading
                        ? <Loader2 size={14} className="animate-spin" />
                        : lectioFilter.showAll ? <Check size={14} /> : null}
                      {t('opgaverPage.showAll')}
                    </button>
                  )}
                </div>
              )}
              <ViewModeToggle value={viewMode} onChange={changeViewMode} />
            </div>

            {(subjectOptions.length > 1 || selectedSubjectKey !== null) && (
              useSubjectPicker ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={cn(
                      'inline-flex items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1.5 text-sm font-medium transition-[background-color,transform] duration-150 active:scale-[0.97]',
                      selectedSubjectKey === null
                        ? 'border-primary/30 bg-primary/10 text-foreground'
                        : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                    onClick={() => setSelectedSubjectKey(null)}
                  >
                    {t('opgaverPage.allSubjects')}
                    <SubjectCount n={subjectCountTotal} />
                  </button>
                  {selectedSubjectOption && (
                    <SubjectPill
                      option={selectedSubjectOption}
                      count={subjectCounts.get(selectedSubjectOption.key) ?? 0}
                      active
                      onClick={() => setSelectedSubjectKey(null)}
                    />
                  )}
                  <SubjectPicker
                    options={subjectOptions}
                    counts={subjectCounts}
                    selectedKey={selectedSubjectKey}
                    onSelect={setSelectedSubjectKey}
                  />
                </div>
              ) : (
              <div>
                <div
                  ref={subjectPillsRef}
                  id="bl-opgaver-subject-pills"
                  className="flex flex-wrap gap-2 overflow-hidden"
                  style={!showAllSubjects && subjectPillsHeight !== null
                    ? { maxHeight: `${subjectPillsHeight}px` }
                    : undefined}
                >
                  <button
                    type="button"
                    className={cn(
                      'inline-flex items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1.5 text-sm font-medium transition-[background-color,transform] duration-150 active:scale-[0.97]',
                      selectedSubjectKey === null
                        ? 'border-primary/30 bg-primary/10 text-foreground'
                        : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                    onClick={() => setSelectedSubjectKey(null)}
                  >
                    {t('opgaverPage.allSubjects')}
                    <SubjectCount n={subjectCountTotal} />
                  </button>
                  {displayedSubjectOptions.map(option => {
                    const active = selectedSubjectKey === option.key;
                    return (
                      <SubjectPill
                        key={option.key}
                        option={option}
                        count={subjectCounts.get(option.key) ?? 0}
                        active={active}
                        onClick={() => setSelectedSubjectKey(active ? null : option.key)}
                      />
                    );
                  })}
                </div>
                {subjectPillsOverflow && (
                  <button
                    type="button"
                    className="mt-2 inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
                    aria-expanded={showAllSubjects}
                    aria-controls="bl-opgaver-subject-pills"
                    onClick={() => setShowAllSubjects(value => !value)}
                  >
                    <ChevronUp size={14} className={cn(!showAllSubjects && 'rotate-180')} />
                    {showAllSubjects ? t('opgaverPage.showFewerSubjects') : t('opgaverPage.showAllSubjects')}
                  </button>
                )}
              </div>
              )
            )}

            {hiddenSubjectsInSelectedYear > 0 && (
              <button
                type="button"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
                onClick={() => window.dispatchEvent(new CustomEvent('betterlectio:openSettings', { detail: { section: 'subjects' } }))}
              >
                <EyeOff size={14} />
                {hiddenSubjectsInSelectedYear === 1
                  ? t('opgaverPage.hiddenSubjectSingular', { n: String(hiddenSubjectsInSelectedYear) })
                  : t('opgaverPage.hiddenSubjectPlural', { n: String(hiddenSubjectsInSelectedYear) })}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ── Scrollable timeline viewport ───────── */}
      <div className="relative min-h-0 flex-1">
        {/* Top fade — hints at past content above (list only: the calendar starts at its month header) */}
        {viewMode === 'list' && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-16 bg-gradient-to-b from-background via-background/40 to-transparent" />
        )}

        {/* Bottom fade */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-20 bg-gradient-to-t from-background via-background/40 to-transparent" />

        <div
          ref={scrollRef}
          className="h-full overflow-y-auto px-10"
        >
          <div className={cn('mx-auto max-w-7xl', viewMode === 'list' ? 'pb-24 pt-10' : 'pb-12 pt-2')}>
            {/* ── Empty state ──────────────────── */}
            {filtered.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card px-8 py-20 text-center">
                {hasActiveFilters ? (
                  <>
                    <Search className="mb-5 size-8 text-muted-foreground/30" />
                    <p className="text-xl font-semibold text-foreground">{t('opgaverPage.noResults')}</p>
                    <p className="mt-1.5 text-base text-muted-foreground">{t('opgaverPage.tryOtherFilters')}</p>
                    <button
                      type="button"
                      className="mt-6 rounded-xl border border-border bg-background px-6 py-3 text-base font-medium transition-[background-color,transform] duration-150 hover:bg-accent active:scale-[0.97]"
                      onClick={() => { setSearchQuery(''); setSelectedSubjectKey(null); setStatusFilter(null); setTeacherReturnOnly(false); setSelectedSchoolYear(currentSchoolYear); }}
                    >
                      {t('opgaverPage.reset')}
                    </button>
                  </>
                ) : (
                  <>
                    <ClipboardList className="mb-5 size-8 text-muted-foreground/30" />
                    <p className="text-xl font-semibold text-foreground">{t('opgaverPage.noAssignments')}</p>
                    <p className="mt-1.5 text-base text-muted-foreground">{t('opgaverPage.noAssignmentsMessage')}</p>
                  </>
                )}
              </div>
            ) : viewMode === 'calendar' ? (
              <OpgaverCalendar
                entries={sorted}
                toneOf={(entry) => {
                  const eid = getExerciseIdFromUrl(entry.url);
                  return getCalendarTone(entry, !!eid && ignoredMissingIds.has(eid));
                }}
                onOpen={openEntry}
                loading={lectioFilter?.loading}
                filtered={hasActiveFilters}
                renderRow={(entry, i) => (
                  <AssignmentRow
                    key={`day-${entry.url || i}`}
                    entry={entry}
                    ignoredIds={ignoredMissingIds}
                    onToggleIgnore={toggleIgnoreMissing}
                    onClick={openDetail}
                    index={i}
                    pinned={isPinned(entry)}
                    onTogglePin={togglePin}
                  />
                )}
              />
            ) : (
              /* ── Week groups ──────────────── */
              <div className="space-y-10">
                {showFocusGroups && (
                  <div ref={focusRef} data-has-missing={missingFocus.length > 0 ? 'true' : 'false'} className="space-y-6">
                    {missingFocus.length > 0 && (
                      <FocusGroup
                        tone="missing"
                        title={t('opgaverPage.missingGroup')}
                        entries={missingFocus}
                        onShowAll={() => toggleStatusFilter('mangler')}
                        renderRow={(entry, i) => (
                          <AssignmentRow
                            key={`missing-${entry.url || i}`}
                            entry={entry}
                            ignoredIds={ignoredMissingIds}
                            onToggleIgnore={toggleIgnoreMissing}
                            onClick={openDetail}
                            index={i}
                            pinned={isPinned(entry)}
                            onTogglePin={togglePin}
                          />
                        )}
                      />
                    )}
                    {awaitingReplyCount > 0 && (
                      <FocusGroup
                        tone="waiting"
                        title={t('opgaverPage.awaitingReplyGroup')}
                        entries={awaitingReply}
                        onShowAll={() => toggleStatusFilter('svar')}
                        renderRow={(entry, i) => (
                          <AssignmentRow
                            key={`reply-${entry.url || i}`}
                            entry={entry}
                            ignoredIds={ignoredMissingIds}
                            onToggleIgnore={toggleIgnoreMissing}
                            onClick={openDetail}
                            index={i}
                            pinned={isPinned(entry)}
                            onTogglePin={togglePin}
                          />
                        )}
                      />
                    )}
                  </div>
                )}
                {upcomingWeeks.map(group => renderWeek(group, group.key === anchorKey))}
                {upcomingWeeks.length === 0 && !viewingPastYear && (
                  <div
                    ref={currentWeekRef}
                    className="flex items-center gap-3 rounded-xl border border-dashed border-border px-5 py-4 text-base text-muted-foreground"
                  >
                    <CalendarCheck size={18} aria-hidden className="shrink-0 text-muted-foreground/60" />
                    {t('opgaver.timeline.noUpcoming')}
                  </div>
                )}
                {pastWeeks.length > 0 && (
                  <section
                    ref={anchorKey === 'past' ? currentWeekRef : undefined}
                    aria-labelledby="bl-opgaver-past-title"
                    data-bl-opgaver-past=""
                  >
                    {pastSection.forced ? (
                      <h2 id="bl-opgaver-past-title" className="flex flex-wrap items-center gap-x-2 text-base font-bold text-muted-foreground">
                        <History size={16} aria-hidden className="text-muted-foreground/70" />
                        {t('opgaver.timeline.pastWeeks')}
                        <span aria-hidden className="font-normal text-muted-foreground/30">&middot;</span>
                        <span className="font-normal tabular-nums text-muted-foreground/60">{pastCountLabel(pastCount)}</span>
                      </h2>
                    ) : (
                      <h2 id="bl-opgaver-past-title">
                        <button
                          ref={pastToggleRef}
                          type="button"
                          aria-expanded={pastSection.expanded}
                          aria-controls="bl-opgaver-past-weeks"
                          title={pastSection.expanded ? t('opgaver.timeline.hidePast') : t('opgaver.timeline.showPast')}
                          onClick={() => togglePast(!pastSection.expanded)}
                          className="group flex min-h-12 w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 text-left transition-[background-color,transform] duration-150 hover:bg-accent active:scale-[0.99]"
                        >
                          <History size={16} aria-hidden className="shrink-0 text-muted-foreground/70" />
                          <span className="text-base font-bold text-foreground">{t('opgaver.timeline.pastWeeks')}</span>
                          <span aria-hidden className="text-muted-foreground/30">&middot;</span>
                          <span className="text-base font-normal tabular-nums text-muted-foreground">{pastCountLabel(pastCount)}</span>
                          <ChevronDown
                            size={18}
                            aria-hidden
                            className={cn(
                              'ml-auto shrink-0 text-muted-foreground transition-transform duration-200 group-hover:text-foreground',
                              pastSection.expanded && 'rotate-180',
                            )}
                          />
                        </button>
                      </h2>
                    )}
                    {pastSection.expanded && (
                      <div id="bl-opgaver-past-weeks" className="mt-6 space-y-10">
                        {pastWeeks.map(group => renderWeek(group, false))}
                      </div>
                    )}
                    {pastSection.expanded && !pastSection.forced && pastWeeks.length > 1 && (
                      <button
                        type="button"
                        aria-controls="bl-opgaver-past-weeks"
                        onClick={() => togglePast(false, true)}
                        className="mt-6 inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
                      >
                        <ChevronUp size={14} aria-hidden />
                        {t('opgaver.timeline.hidePast')}
                      </button>
                    )}
                  </section>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <OpgaveDetailSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        entry={selectedEntry}
        schoolId={schoolId}
        viewMode={opgaveViewMode}
        onSwapViewMode={swapOpgaveViewMode}
      />
    </div>
  );
}

// ── Focus groups ("Mangler", "Venter på svar") ──────────────────────────

const FOCUS_PREVIEW = 3;

function FocusGroup({
  tone,
  title,
  entries,
  onShowAll,
  renderRow,
}: {
  tone: 'missing' | 'waiting';
  title: string;
  entries: OpgaveEntry[];
  onShowAll: () => void;
  renderRow: (entry: OpgaveEntry, index: number) => any;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? entries : entries.slice(0, FOCUS_PREVIEW);
  const Icon = tone === 'missing' ? AlertTriangle : Hourglass;
  return (
    <section aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <Icon
            size={14}
            aria-hidden
            className={tone === 'missing'
              ? 'text-[oklch(0.55_0.18_25)] dark:text-[oklch(0.72_0.16_25)]'
              : 'text-[oklch(0.55_0.14_80)] dark:text-[oklch(0.78_0.13_80)]'}
          />
          {title}
          <span className="tabular-nums">{entries.length}</span>
        </h2>
        <button
          type="button"
          onClick={onShowAll}
          className="rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
        >
          {t('opgaverPage.showOnly')}
        </button>
      </div>
      <div className="mt-3 space-y-2.5">{shown.map(renderRow)}</div>
      {entries.length > FOCUS_PREVIEW && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="mt-2 inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
        >
          <ChevronUp size={14} className={cn(!expanded && 'rotate-180')} />
          {expanded ? t('opgaverPage.showFewerSubjects') : t('opgaverPage.showAllCount', { n: String(entries.length) })}
        </button>
      )}
    </section>
  );
}

// ── Translated label helpers ───────────────────────────────────────────

function AbsenceBadgeLabel({ entry }: { entry: Pick<OpgaveEntry, 'absence'> }) {
  const { t } = useTranslation();
  return <>{t('opgaverPage.fravaerBadge')} {getAssignmentFravaerLabel(entry)}</>;
}

function MissingBadge() {
  const { t } = useTranslation();
  return <>{t('opgaverPage.manglerBadge')}</>;
}

function IgnoredLabel() {
  const { t } = useTranslation();
  return <>{t('opgaverPage.ignored')}</>;
}

function IgnoreShowLabel({ show }: { show: boolean }) {
  const { t } = useTranslation();
  return <>{show ? t('opgaverPage.show') : t('opgaverPage.ignore')}</>;
}

function ReturnedLabel() {
  const { t } = useTranslation();
  return <>{t('opgaverPage.returnedBadge')}</>;
}

// ── WeekHeader ─────────────────────────────────────────────────────────

function WeekHeader({ group, isCurrentWeek }: { group: WeekGroup; isCurrentWeek: boolean }) {
  const { t } = useTranslation();
  const hoursStr = group.totalHours > 0
    ? group.totalHours.toFixed(2).replace('.', ',')
    : null;

  return (
    <div className={cn(
      'mb-1',
      isCurrentWeek
        ? 'text-[oklch(0.48_0.16_265)] dark:text-[oklch(0.72_0.14_265)]'
        : 'text-muted-foreground',
    )}>
      <span className="text-base font-bold">
        {group.label}
      </span>
      {group.dateRange && (
        <span className={cn(
          'ml-2 text-base font-normal',
          isCurrentWeek ? 'opacity-60' : 'text-muted-foreground/60',
        )}>
          {group.dateRange}
        </span>
      )}
      <span className={cn(
        'ml-2',
        isCurrentWeek ? 'opacity-30' : 'text-muted-foreground/30',
      )}>&middot;</span>
      <span className={cn(
        'ml-2 text-base tabular-nums',
        isCurrentWeek ? 'opacity-70' : 'text-muted-foreground/60',
      )}>
        {group.entries.length === 1
          ? t('opgaverPage.assignmentCountSingular', { n: String(group.entries.length) })
          : t('opgaverPage.assignmentCountPlural', { n: String(group.entries.length) })}
      </span>
      {hoursStr && (
        <>
          <span className={cn(
            'ml-2',
            isCurrentWeek ? 'opacity-30' : 'text-muted-foreground/30',
          )}>&middot;</span>
          <span className={cn(
            'ml-2 text-base tabular-nums',
            isCurrentWeek ? 'opacity-70' : 'text-muted-foreground/60',
          )}>
            {hoursStr} {t('opgaverPage.hours')}
          </span>
        </>
      )}
    </div>
  );
}

// ── AssignmentRow ──────────────────────────────────────────────────────

function AssignmentRow({
  entry,
  ignoredIds,
  onToggleIgnore,
  onClick,
  index,
  pinned,
  onTogglePin,
}: {
  entry: OpgaveEntry;
  ignoredIds: Set<string>;
  onToggleIgnore: (entry: OpgaveEntry) => void;
  onClick: (e: MouseEvent, entry: OpgaveEntry) => void;
  index: number;
  pinned: boolean;
  onTogglePin: (entry: OpgaveEntry) => void;
}) {
  const exerciseId = getExerciseIdFromUrl(entry.url);
  const isIgnored = exerciseId ? ignoredIds.has(exerciseId) : false;
  const { t } = useTranslation();
  const isMissing = entry.status === 'mangler' && !isIgnored;
  // The badge shows whenever Lectio reports opgavefravær (late hand-ins too);
  // the red row treatment stays reserved for work that is still missing.
  const hasFravaer = hasAssignmentFravaer(entry) && !isIgnored;
  const fravaerAlarm = hasFravaer && entry.status !== 'afleveret';
  const deadline = getDeadlineInfo(entry.deadline);
  const countdown = useLiveCountdown(entry.deadline, countdownApplies(entry.status) && !isIgnored);
  const countdownText = countdown ? formatDeadlineCountdown(countdown, {
    hoursMinutes: t('opgaverPage.countdownHoursMinutes'),
    hoursOnly: t('opgaverPage.countdownHoursOnly'),
    minutesOnly: t('opgaverPage.countdownMinutesOnly'),
    overdue: t('opgaverPage.countdownOverdue'),
  }) : null;
  const countdownUrgent = countdown?.state === 'overdue' || (countdown?.state === 'upcoming' && countdown.urgent);
  const hue = getHoldHue(entry.hold);
  const hasHours = entry.studentTime && parseStudentTimeHours(entry.studentTime) > 0;

  const bgClass =
    fravaerAlarm
      ? 'bg-[oklch(0.99_0.008_25)] dark:bg-[oklch(0.14_0.01_25)]'
      : isMissing
        ? 'bg-[oklch(0.995_0.004_50)] dark:bg-[oklch(0.14_0.006_50)]'
        : hasTeacherReturn(entry)
          ? 'bg-[oklch(0.985_0.012_210)] dark:bg-[oklch(0.17_0.018_210)]'
        : 'bg-card';

  return (
    <a
      href={entry.url}
      className={cn(
        'group flex items-start gap-4 rounded-xl border border-border px-5 py-3.5 no-underline transition-[background-color,transform] duration-150 ease-out hover:bg-accent/30 active:scale-[0.995]',
        'animate-[bl-fade-in_300ms_var(--ease-out)_both]',
        bgClass,
        isIgnored && 'opacity-50',
      )}
      style={{ animationDelay: `${index * 30}ms` }}
      onClick={(e) => onClick(e as unknown as MouseEvent, entry)}
    >
      {/* Status icon */}
      <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center">
        {fravaerAlarm ? (
          <AlertTriangle size={18} className="text-[oklch(0.55_0.20_25)] dark:text-[oklch(0.72_0.18_25)]" />
        ) : isMissing ? (
          <XCircle size={18} className="text-[oklch(0.58_0.16_50)] dark:text-[oklch(0.72_0.14_50)]" />
        ) : hasTeacherReturn(entry) ? (
          <CornerDownLeft size={18} className="text-[oklch(0.50_0.15_210)] dark:text-[oklch(0.72_0.12_210)]" />
        ) : entry.status === 'venter' ? (
          <Clock size={18} className="text-[oklch(0.55_0.14_80)] dark:text-[oklch(0.70_0.12_80)]" />
        ) : entry.status === 'afleveret' ? (
          <Check size={18} className="text-[oklch(0.55_0.14_145)] dark:text-[oklch(0.65_0.12_145)]" />
        ) : (
          <div className="size-3 rounded-full bg-muted-foreground/30" />
        )}
      </div>

      {/* Main content */}
      <div className="min-w-0 flex-1">
        {/* Title */}
        <span className="block truncate text-base font-semibold text-foreground">
          {entry.title}
        </span>

        {/* Metadata row — hold + single-shot status pills, no separate grade row */}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground">
          {/* Hold */}
          <span
            className="hold-pill-dynamic rounded-full px-2.5 py-0.5 text-sm font-medium"
            style={{ '--hold-hue': hue } as any}
          >
            {getHoldDisplayName(entry.hold)}
          </span>

          {/* Grade — compact inline, primary visual for completed feedback */}
          {isMeaningfulAssignmentGrade(entry.grade) && <GradeBadge grade={entry.grade} />}

          {/* Elevtimer */}
          {hasHours && (
            <span className="tabular-nums">{entry.studentTime} t</span>
          )}

          {/* Fravær badge */}
          {hasFravaer && (
            <span
              className="inline-flex items-center gap-1 rounded-md bg-[oklch(0.95_0.03_25)] px-2 py-0.5 text-sm font-semibold text-[oklch(0.45_0.18_25)] dark:bg-[oklch(0.22_0.03_25)] dark:text-[oklch(0.75_0.14_25)]"
              title={entry.status === 'afleveret' ? t('opgaverPage.fravaerHandedInHint') : undefined}
              data-bl-opgave-fravaer=""
            >
              <AlertTriangle size={12} />
              <AbsenceBadgeLabel entry={entry} />
            </span>
          )}

          {/* Missing badge (non-fravær) */}
          {isMissing && !hasFravaer && (
            <span className="rounded-md bg-[oklch(0.95_0.02_50)] px-2 py-0.5 text-sm font-medium text-[oklch(0.48_0.12_50)] dark:bg-[oklch(0.22_0.02_50)] dark:text-[oklch(0.75_0.10_50)]">
              <MissingBadge />
            </span>
          )}

          {/* Ignored marker */}
          {entry.status === 'mangler' && isIgnored && (
            <span className="rounded-md bg-muted px-2 py-0.5 text-sm text-muted-foreground/60">
              <IgnoredLabel />
            </span>
          )}

          {/* Awaiting (pending) */}
          {entry.status === 'venter' && entry.awaiting && (
            <span className="text-muted-foreground/60">{entry.awaiting}</span>
          )}

          {/* Teacher returned corrected version / feedback */}
          {hasTeacherReturn(entry) && (
            <span className="inline-flex items-center gap-1 rounded-md bg-[oklch(0.95_0.03_210)] px-2 py-0.5 text-sm font-medium text-[oklch(0.42_0.14_210)] dark:bg-[oklch(0.22_0.04_210)] dark:text-[oklch(0.78_0.12_210)]">
              <CornerDownLeft size={12} />
              <ReturnedLabel />
            </span>
          )}
        </div>

        {/* Grade feedback and assignment note are distinct Lectio fields. */}
        {entry.gradeExtra && (
          <p className="mt-1 line-clamp-1 flex items-center gap-1.5 text-sm text-muted-foreground/70">
            <MessageSquareText size={12} className="shrink-0 opacity-60" aria-hidden />
            <span className="truncate italic">{entry.gradeExtra}</span>
          </p>
        )}
        {entry.note && (
          <p className="mt-1 line-clamp-1 flex items-center gap-1.5 text-sm text-muted-foreground/70">
            <FileText size={12} className="shrink-0 opacity-60" aria-hidden />
            <span className="truncate">{entry.note}</span>
          </p>
        )}
      </div>

      {/* Right side: deadline + actions */}
      <div className="flex shrink-0 flex-col items-end gap-0.5 pt-0.5">
        {countdownText ? (
          <>
            <span
              className={cn(
                'text-base font-semibold tabular-nums',
                countdownUrgent
                  ? 'text-[oklch(0.50_0.20_25)] dark:text-[oklch(0.72_0.17_25)]'
                  : 'text-[oklch(0.50_0.15_50)] dark:text-[oklch(0.72_0.14_50)]',
              )}
              data-bl-countdown={countdown?.state}
            >
              {countdownText}
            </span>
            <span className="text-xs tabular-nums text-muted-foreground/60">
              {countdown?.state === 'overdue' ? deadline.secondary : `${deadline.primary} ${deadline.secondary}`}
            </span>
          </>
        ) : (
          <>
            <span className={cn(
              'text-base font-semibold tabular-nums',
              deadline.urgency === 'overdue' && isMissing && 'text-[oklch(0.50_0.18_25)] dark:text-[oklch(0.72_0.16_25)]',
              deadline.urgency === 'imminent' && 'text-[oklch(0.50_0.15_50)] dark:text-[oklch(0.72_0.14_50)]',
              deadline.urgency === 'soon' && 'text-[oklch(0.48_0.12_80)] dark:text-[oklch(0.70_0.10_80)]',
              deadline.urgency === 'normal' && 'text-muted-foreground',
            )}>
              {deadline.primary}
            </span>
            <span className="text-xs tabular-nums text-muted-foreground/50">
              {deadline.secondary}
            </span>
          </>
        )}

        {/* Ignore toggle (hover-visible) */}
        {entry.status === 'mangler' && (
          <button
            type="button"
            className="mt-1.5 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground/50 opacity-0 transition-[opacity,color,background-color] duration-150 hover:bg-accent hover:text-foreground group-hover:opacity-100"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onToggleIgnore(entry);
            }}
          >
            {isIgnored ? (
              <><Eye size={14} /> <IgnoreShowLabel show={true} /></>
            ) : (
              <><EyeOff size={14} /> <IgnoreShowLabel show={false} /></>
            )}
          </button>
        )}

        {/* Pin a forside countdown (hover-visible, stays visible once pinned) */}
        {canPinAssignment(entry) && (
          <PinCountdownButton
            variant="row"
            className="mt-1"
            pinned={pinned}
            onToggle={() => onTogglePin(entry)}
          />
        )}
      </div>
    </a>
  );
}

// ── StatusPill ─────────────────────────────────────────────────────────
// The status counts in the header ("X mangler", "X kommende", "X afleveret")
// are themselves the filter control. At rest they read as prose. On hover, a
// soft colored chip materialises under the words. When active, the chip fills
// in and a small × slides in to clear. No new toolbar row, no layout shift —
// the information *is* the interaction.

type StatusTone = 'waiting' | 'missing' | 'done' | 'returned';

const STATUS_PILL_STYLES: Record<StatusTone, { inactive: string; active: string }> = {
  // hue 80 — amber/yellow-green for venter
  waiting: {
    inactive:
      'text-muted-foreground hover:bg-[oklch(0.96_0.035_80)] hover:text-[oklch(0.42_0.14_80)] '
      + 'dark:hover:bg-[oklch(0.24_0.045_80)] dark:hover:text-[oklch(0.78_0.13_80)]',
    active:
      'bg-[oklch(0.93_0.075_80)] text-[oklch(0.36_0.15_80)] shadow-[inset_0_0_0_1px_oklch(0.82_0.08_80)] '
      + 'dark:bg-[oklch(0.28_0.08_80)] dark:text-[oklch(0.84_0.15_80)] dark:shadow-[inset_0_0_0_1px_oklch(0.40_0.10_80)]',
  },
  // hue 25 — red for mangler (the star of the show)
  missing: {
    inactive:
      'text-[oklch(0.55_0.18_25)] hover:bg-[oklch(0.94_0.055_25)] hover:text-[oklch(0.44_0.21_25)] '
      + 'dark:text-[oklch(0.72_0.16_25)] dark:hover:bg-[oklch(0.26_0.065_25)] dark:hover:text-[oklch(0.82_0.19_25)]',
    active:
      'bg-[oklch(0.91_0.095_25)] text-[oklch(0.38_0.23_25)] shadow-[inset_0_0_0_1px_oklch(0.78_0.12_25)] '
      + 'dark:bg-[oklch(0.32_0.12_25)] dark:text-[oklch(0.88_0.19_25)] dark:shadow-[inset_0_0_0_1px_oklch(0.46_0.15_25)]',
  },
  // hue 145 — green for afleveret
  done: {
    inactive:
      'text-muted-foreground hover:bg-[oklch(0.96_0.035_145)] hover:text-[oklch(0.40_0.14_145)] '
      + 'dark:hover:bg-[oklch(0.24_0.045_145)] dark:hover:text-[oklch(0.76_0.13_145)]',
    active:
      'bg-[oklch(0.93_0.075_145)] text-[oklch(0.34_0.15_145)] shadow-[inset_0_0_0_1px_oklch(0.80_0.09_145)] '
      + 'dark:bg-[oklch(0.28_0.08_145)] dark:text-[oklch(0.82_0.15_145)] dark:shadow-[inset_0_0_0_1px_oklch(0.40_0.10_145)]',
  },
  returned: {
    inactive:
      'text-[oklch(0.48_0.14_210)] hover:bg-[oklch(0.95_0.035_210)] hover:text-[oklch(0.39_0.16_210)] '
      + 'dark:text-[oklch(0.72_0.12_210)] dark:hover:bg-[oklch(0.25_0.045_210)] dark:hover:text-[oklch(0.82_0.12_210)]',
    active:
      'bg-[oklch(0.92_0.065_210)] text-[oklch(0.34_0.16_210)] shadow-[inset_0_0_0_1px_oklch(0.78_0.08_210)] '
      + 'dark:bg-[oklch(0.29_0.07_210)] dark:text-[oklch(0.84_0.13_210)] dark:shadow-[inset_0_0_0_1px_oklch(0.43_0.09_210)]',
  },
};

function StatusPill({
  tone,
  active,
  onToggle,
  children,
  removeFilterLabel,
  showOnlyLabel,
}: {
  tone: StatusTone;
  active: boolean;
  onToggle: () => void;
  children: any;
  removeFilterLabel: string;
  showOnlyLabel: string;
}) {
  const styles = STATUS_PILL_STYLES[tone];
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={active}
      title={active ? removeFilterLabel : showOnlyLabel}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-medium',
        'cursor-pointer select-none',
        'transition-[background-color,color,box-shadow,transform] duration-200 ease-out',
        'active:scale-[0.96]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
        active ? styles.active : styles.inactive,
      )}
    >
      {children}
      {active && (
        <X
          size={12}
          strokeWidth={2.75}
          className="-mr-0.5 shrink-0 opacity-70 animate-[bl-fade-in_180ms_ease-out_both]"
          aria-hidden
        />
      )}
    </button>
  );
}

// ── View mode toggle ───────────────────────────────────────────────────

function ViewModeToggle({ value, onChange }: { value: OpgaverViewMode; onChange: (mode: OpgaverViewMode) => void }) {
  const { t } = useTranslation();
  const options: Array<{ mode: OpgaverViewMode; label: string; Icon: typeof List }> = [
    { mode: 'list', label: t('opgaverPage.viewList'), Icon: List },
    { mode: 'calendar', label: t('opgaverPage.viewCalendar'), Icon: CalendarDays },
  ];
  return (
    <div role="group" aria-label={t('opgaverPage.viewLabel')} className="inline-flex min-h-10 items-center gap-0.5 rounded-xl border border-border bg-muted/50 p-0.5">
      {options.map(({ mode, label, Icon }) => {
        const active = value === mode;
        return (
          <button
            key={mode}
            type="button"
            aria-pressed={active}
            data-bl-opgaver-view={mode}
            className={cn(
              'inline-flex h-9 items-center gap-1.5 rounded-[0.6rem] px-3 text-sm font-medium transition-[background-color,color,box-shadow,transform] duration-150 active:scale-[0.97]',
              active
                ? 'bg-card text-foreground shadow-[0_1px_2px_oklch(0_0_0/0.08),0_0_0_1px_var(--border)]'
                : 'text-muted-foreground hover:text-foreground',
            )}
            onClick={() => onChange(mode)}
          >
            <Icon size={15} aria-hidden />
            {label}
          </button>
        );
      })}
    </div>
  );
}

// ── Subject pills, counts and picker ───────────────────────────────────

function SubjectCount({ n }: { n: number }) {
  return <span className="tabular-nums text-xs font-semibold opacity-60">{n}</span>;
}

function SubjectPill({
  option,
  count,
  active,
  onClick,
}: {
  option: SubjectOption;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const hue = getHoldHue(option.representativeHold);
  const countText = count === 1
    ? t('opgaverPage.assignmentCountSingular', { n: String(count) })
    : t('opgaverPage.assignmentCountPlural', { n: String(count) });
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={t('opgaverPage.subjectCountLabel', { name: option.label, count: countText })}
      className={cn(
        'inline-flex items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1.5 text-sm font-medium transition-[background-color,transform,opacity] duration-150 active:scale-[0.97]',
        active
          ? 'border-transparent'
          : 'border-border text-muted-foreground hover:bg-accent hover:text-foreground',
        !active && count === 0 && 'opacity-50',
      )}
      style={active ? {
        background: `oklch(0.94 0.05 ${hue})`,
        color: `oklch(0.38 0.12 ${hue})`,
        borderColor: `oklch(0.85 0.08 ${hue})`,
      } : undefined}
      onClick={onClick}
    >
      <span
        className="inline-block size-3 rounded-full"
        style={{ background: `oklch(0.58 0.18 ${hue})` }}
        aria-hidden
      />
      {option.label}
      <SubjectCount n={count} />
      {active && <X size={12} strokeWidth={2.75} className="-mr-0.5 opacity-70" aria-hidden />}
    </button>
  );
}

const SUBJECT_PICKER_LIST_ID = 'bl-opgaver-hold-picker-list';

/** Raw Lectio hold codes worth showing next to the name (not when they just repeat it). */
function holdCodesLabel(option: SubjectOption): string {
  const label = normalizeString(option.label);
  return option.holds.filter(hold => normalizeString(hold) !== label).join(', ');
}

function SubjectPicker({
  options,
  counts,
  selectedKey,
  onSelect,
}: {
  options: SubjectOption[];
  counts: Map<string, number>;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const results = filterSubjectOptions(options, query);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    const selectedIndex = options.findIndex(option => option.key === selectedKey);
    setActiveIndex(Math.max(0, selectedIndex));
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  };
  const choose = (option: SubjectOption) => {
    onSelect(option.key === selectedKey ? null : option.key);
    close(true);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActiveIndex(index => Math.min(results.length - 1, index + 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActiveIndex(index => Math.max(0, index - 1));
        break;
      case 'Home':
        event.preventDefault();
        setActiveIndex(0);
        break;
      case 'End':
        event.preventDefault();
        setActiveIndex(Math.max(0, results.length - 1));
        break;
      case 'Enter': {
        event.preventDefault();
        const option = results[activeIndex];
        if (option) choose(option);
        break;
      }
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case 'Tab':
        close(false);
        break;
    }
  };

  const activeOption = results[activeIndex];

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cn(
          'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-3 py-1.5 text-sm font-medium text-muted-foreground transition-[background-color,transform] duration-150 hover:bg-accent hover:text-foreground active:scale-[0.97]',
          open && 'bg-accent text-foreground',
        )}
        onClick={() => setOpen(value => !value)}
      >
        <Search size={14} aria-hidden />
        {t('opgaverPage.pickHold')}
        <span className="tabular-nums text-xs font-semibold opacity-60">{options.length}</span>
        <ChevronDown size={14} className={cn('transition-transform duration-150', open && 'rotate-180')} aria-hidden />
      </button>

      {open && (
        <div
          className="absolute left-0 top-full z-30 mt-2 w-[min(20rem,calc(100vw-3rem))] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-xl animate-[bl-fade-in_140ms_var(--ease-out)_both]"
          data-bl-shortcut-block=""
        >
          <div className="relative border-b border-border">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/60" aria-hidden />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-controls={SUBJECT_PICKER_LIST_ID}
              aria-autocomplete="list"
              aria-activedescendant={activeOption ? `${SUBJECT_PICKER_LIST_ID}-${activeOption.key}` : undefined}
              aria-label={t('opgaverPage.pickHoldSearch')}
              placeholder={t('opgaverPage.pickHoldSearch')}
              className="h-10 w-full bg-transparent pl-9 pr-3 text-sm text-foreground outline-none placeholder:text-muted-foreground/60"
              value={query}
              onInput={(event) => {
                setQuery((event.target as HTMLInputElement).value);
                setActiveIndex(0);
              }}
              onKeyDown={onKeyDown}
            />
          </div>
          {results.length === 0 ? (
            <p className="px-3 py-4 text-center text-sm text-muted-foreground">{t('opgaverPage.pickHoldEmpty')}</p>
          ) : (
            <ul
              ref={listRef}
              id={SUBJECT_PICKER_LIST_ID}
              role="listbox"
              aria-label={t('opgaverPage.pickHold')}
              className="max-h-72 overflow-y-auto overscroll-contain p-1"
            >
              {results.map((option, index) => {
                const hue = getHoldHue(option.representativeHold);
                const selected = option.key === selectedKey;
                const count = counts.get(option.key) ?? 0;
                return (
                  <li
                    key={option.key}
                    id={`${SUBJECT_PICKER_LIST_ID}-${option.key}`}
                    role="option"
                    aria-selected={selected}
                    data-index={index}
                    className={cn(
                      'flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm',
                      index === activeIndex ? 'bg-accent text-foreground' : 'text-foreground/90',
                      count === 0 && !selected && 'opacity-55',
                    )}
                    onPointerMove={() => setActiveIndex(index)}
                    onClick={() => choose(option)}
                  >
                    <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: `oklch(0.58 0.18 ${hue})` }} aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium">{option.label}</span>
                    {holdCodesLabel(option) && (
                      <span className="max-w-[6rem] truncate text-xs text-muted-foreground">{holdCodesLabel(option)}</span>
                    )}
                    <span className="w-6 text-right text-xs font-semibold tabular-nums text-muted-foreground">{count}</span>
                    {selected ? <Check size={14} className="shrink-0 text-primary" aria-hidden /> : <span className="w-3.5 shrink-0" aria-hidden />}
                  </li>
                );
              })}
            </ul>
          )}
          {selectedKey && (
            <div className="border-t border-border p-1">
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
                onClick={() => { onSelect(null); close(true); }}
              >
                <X size={14} aria-hidden />
                {t('opgaverPage.pickHoldClear')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── GradeBadge ─────────────────────────────────────────────────────────

function GradeBadge({ grade }: { grade: string }) {
  const hue = getGradeHue(grade);
  return (
    <span
      className="inline-flex items-center rounded-md border px-2 py-0.5 text-sm font-bold tabular-nums"
      style={{
        background: `oklch(0.95 0.05 ${hue})`,
        color: `oklch(0.40 0.14 ${hue})`,
        borderColor: `oklch(0.82 0.08 ${hue} / 0.4)`,
      }}
    >
      {grade}
    </span>
  );
}
