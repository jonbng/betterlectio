import { useEffect, useMemo, useState } from 'preact/hooks';
import { AlertTriangle, BookOpen, Check, ChevronDown, ClipboardX, Clock, Flame, ListTodo, Upload } from 'lucide-react';
import { useTranslation, formatWeekdayCapitalized, formatLocaleTime, type TFunction } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { getHoldDisplayName, getHoldHue } from '@/lib/hold-mapping';
import { getLoggedInUserId } from '@/lib/profile-cache';
import { toLocalISODate } from '@/lib/local-date';
import { getCachedOpgaver } from '@/lib/opgaver-deadlines-cache';
import { fetchOpgaverScan, type OpgaverScan } from '@/lib/missing-opgaver';
import { loadIgnoredMissingIds } from '@/lib/opgaver-ignored';
import { HOMEWORK_TOGGLED_EVENT } from '@/lib/onboarding-tour';
import { useSyncedHomeworkDone, type HomeworkDoneItem } from '@/lib/use-homework-done';
import {
  MAX_AGE_MS as ABSENCE_CACHE_MAX_AGE_MS,
  OPEN_ABSENCE_EDIT_EVENT,
  SCHEDULE_ABSENCE_CHANGED_EVENT,
  readScheduleAbsenceCache,
  toFravaerRecord,
  type ScheduleAbsenceEntry,
} from '@/lib/schedule-absence';
import { findNextSchoolDay } from '@/lib/tonight/dates';
import { extractAbsId, homeworkForDay, splitHoldPrefix, type TonightHomework } from '@/lib/tonight/model';
import { buildDayKnowledge, lessonCountsFromSnapshot, readRecordedSchoolDays, SCHOOL_DAYS_EVENT } from '@/lib/tonight/school-days';
import { readLektierSnapshot } from '@/lib/tonight/lektier-snapshot';
import { readNotifySnapshot } from '@/lib/tonight/storage';
import {
  BRUG_FOR_DIG_VISIBLE_ROWS,
  absenceLessonsFromCache,
  buildBrugForDig,
  isUrgentGroup,
  lessonAt,
  readAbsenceIsland,
  showsDate,
  type AbsenceIslandState,
  type AbsenceSource,
  type BrugForDigGroup,
  type BrugForDigItem,
  type DeadlineCandidate,
  type HomeworkCandidate,
} from '@/lib/brug-for-dig';
import type { LektieEntry } from '@/components/ForsideDashboard';
import type { ForsideOpgave } from '@/components/ForsideOpgaverCard';

// "Brug for dig": one ranked list of what needs the student now. Built only
// from data this page already has (Lectio's own islands, local caches, the
// once-per-page OpgaverElev scan that the greeting and Opgaver card share and
// the synced homework done-state). It never asks Lectio for anything itself.

const DEFAULT_FORSIDE_HOMEWORK_LIMIT = 5;
/** Re-read the done-state this long after a tick elsewhere (the sync RPC lands first). */
const HOMEWORK_RESYNC_DELAY_MS = 1500;

// ── Adapters ──────────────────────────────────────────────────────────

function readForsideHomeworkLimit(): number {
  const title = document.getElementById('s_m_Content_Content_LektierDashBoardBlock')?.getAttribute('title') || '';
  const n = Number(title.match(/(\d+)/)?.[1]);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FORSIDE_HOMEWORK_LIMIT;
}

function homeworkFromForside(entry: LektieEntry): TonightHomework | null {
  if (!entry.dateRaw) return null;
  const entryId = extractAbsId(entry.activityUrl);
  const { hold, text } = splitHoldPrefix(entry.holdCode, entry.description);
  const fullText = entry.fullDescription.split(/\n\s*\n\s*Øvrigt indhold:/)[0].trim();
  return {
    key: entryId || entry.activityUrl || `${entry.date}-${hold}`,
    entryId,
    hold,
    text: text || fullText,
    fullText,
    activityUrl: entry.activityUrl,
    lessonAt: entry.dateRaw,
    dateText: entry.date,
    title: null,
    items: [],
    note: null,
    teacher: null,
    room: null,
  };
}

function homeworkFromSnapshot(schoolId: string, studentId: string | null): TonightHomework[] {
  return readLektierSnapshot(schoolId, studentId).map((entry) => {
    const text = entry.items[0] || entry.title || '';
    return {
      key: entry.entryId || entry.activityUrl || `${entry.dateText}-${entry.hold}`,
      entryId: entry.entryId,
      hold: entry.hold,
      text,
      fullText: entry.items.join('\n') || text,
      activityUrl: entry.activityUrl,
      lessonAt: new Date(entry.date),
      dateText: entry.dateText,
      title: entry.title,
      items: entry.items,
      note: entry.note,
      teacher: entry.teacherName || null,
      room: entry.room || null,
    };
  });
}

/** Read-only use of the shared done-state: this card never ticks anything. */
function toDoneItem(item: TonightHomework): HomeworkDoneItem {
  return {
    key: item.key,
    entryId: item.entryId,
    rpcEntry: () => ({
      displayDate: item.dateText || toLocalISODate(item.lessonAt),
      hold: item.hold,
      lessonDate: toLocalISODate(item.lessonAt),
      note: item.note,
      room: item.room,
      teacher: item.teacher,
      title: item.title,
      itemsJson: item.items.map((text, index) => ({
        id: `${item.entryId || item.key}_${index}`,
        text,
        file_url: null,
        activity_url: null,
        note: null,
      })),
    }),
  };
}

function readCachedAbsence(schoolId: string, studentId: string | null, now = Date.now()) {
  if (!studentId) return null;
  const cache = readScheduleAbsenceCache(schoolId, studentId);
  if (!cache || now - cache.fetchedAt > ABSENCE_CACHE_MAX_AGE_MS) return null;
  return cache;
}

/** When this forside document was loaded (a cache written later is newer than its islands). */
function pageLoadedAt(): number {
  try {
    const origin = performance.timeOrigin;
    if (Number.isFinite(origin) && origin > 0) return origin;
  } catch { /* non-browser */ }
  return Date.now();
}

// ── Formatting ────────────────────────────────────────────────────────

function time(date: Date): string {
  return formatLocaleTime(date, { hour: '2-digit', minute: '2-digit' });
}

function dayLabel(date: Date): string {
  return `${formatWeekdayCapitalized(date)} ${date.getDate()}/${date.getMonth() + 1}`;
}

/** "Fre 25/12": short weekday without Intl's trailing dot, plus the date. */
function shortDayDate(date: Date): string {
  return `${formatWeekdayCapitalized(date, 'short').replace(/\.$/, '')} ${date.getDate()}/${date.getMonth() + 1}`;
}

function dueLabel(item: { group: BrugForDigGroup; at: Date | null }, t: TFunction): string {
  if (!item.at) return '';
  // Past the coming Sunday the weekday alone is ambiguous (next Friday reads as today).
  if (showsDate(item.group)) return t('forside.brugForDig.dueDayAt', { day: shortDayDate(item.at), time: time(item.at) });
  if (item.group === 'thisWeek') return t('forside.brugForDig.dueDayAt', { day: formatWeekdayCapitalized(item.at), time: time(item.at) });
  return t('forside.brugForDig.dueTodayAt', { time: time(item.at) });
}

function lateLabel(deadline: Date, now: Date, t: TFunction): string {
  const hours = Math.floor((now.getTime() - deadline.getTime()) / 3_600_000);
  if (hours < 1) return t('forside.brugForDig.lateJust');
  if (hours < 24) return t('forside.brugForDig.lateHours', { n: hours });
  return t('forside.brugForDig.lateDays', { n: Math.floor(hours / 24) });
}

interface RowView {
  title: string;
  meta: string;
  hold: string;
  href: string;
  icon: any;
}

function viewFor(item: BrugForDigItem, now: Date, t: TFunction, schoolId: string): RowView {
  switch (item.kind) {
    case 'absence': {
      if (item.variant === 'lesson') {
        const when = lessonAt(item.lesson);
        const parts = [when ? dayLabel(when) : '', item.lesson.module || (item.lesson.start ? t('forside.brugForDig.dueTodayAt', { time: item.lesson.start }) : '')];
        return {
          title: t('forside.brugForDig.absenceLesson'),
          meta: parts.filter(Boolean).join(' · '),
          hold: item.hold,
          href: item.href,
          icon: ClipboardX,
        };
      }
      if (item.variant === 'summary') {
        const holds = item.hold.split(', ').filter(Boolean).map((h) => getHoldDisplayName(h)).join(', ');
        return {
          title: t('forside.brugForDig.absenceSummary', { n: item.count }),
          meta: holds,
          hold: '',
          href: item.href,
          icon: ClipboardX,
        };
      }
      return {
        title: t('forside.brugForDig.absenceGeneric'),
        meta: t('forside.brugForDig.absenceGenericMeta'),
        hold: '',
        href: item.href || `/lectio/${schoolId}/subnav/fravaerelev_fravaersaarsager.aspx`,
        icon: ClipboardX,
      };
    }
    case 'assignment': {
      const kind = t('forside.brugForDig.kindAssignment');
      const meta = item.group === 'overdue' && item.at
        ? `${item.missing ? t('forside.brugForDig.missingHandIn') : kind} · ${lateLabel(item.at, now, t)}`
        : `${kind} · ${dueLabel(item, t)}`;
      return {
        title: item.title,
        meta,
        hold: item.hold,
        href: item.url,
        icon: item.group === 'overdue' ? (item.missing ? Upload : AlertTriangle) : item.group === 'today' ? Flame : Clock,
      };
    }
    case 'homework':
      return {
        title: item.title,
        meta: `${t('forside.brugForDig.kindHomework')} · ${dueLabel(item, t)}`,
        hold: item.hold,
        href: item.activityUrl,
        icon: BookOpen,
      };
  }
}

// Semantic hues (25 red, 50 orange, 80 yellow) like the rest of the forside.
const GROUP_CHIP: Record<BrugForDigGroup, string> = {
  missingReason: 'bg-[oklch(0.93_0.05_25)] text-[oklch(0.46_0.2_25)] dark:bg-[oklch(0.25_0.06_25)] dark:text-[oklch(0.78_0.14_25)]',
  overdue: 'bg-[oklch(0.93_0.05_25)] text-[oklch(0.46_0.2_25)] dark:bg-[oklch(0.25_0.06_25)] dark:text-[oklch(0.78_0.14_25)]',
  today: 'bg-[oklch(0.94_0.045_50)] text-[oklch(0.48_0.16_50)] dark:bg-[oklch(0.25_0.05_50)] dark:text-[oklch(0.78_0.13_50)]',
  tomorrow: 'bg-[oklch(0.95_0.04_80)] text-[oklch(0.47_0.1_80)] dark:bg-[oklch(0.25_0.04_80)] dark:text-[oklch(0.8_0.1_80)]',
  thisWeek: 'bg-muted text-muted-foreground',
  nextWeek: 'bg-muted text-muted-foreground',
  later: 'bg-muted text-muted-foreground',
};

const GROUP_ICON: Record<BrugForDigGroup, string> = {
  missingReason: 'bg-[oklch(0.92_0.05_25)] text-[oklch(0.5_0.22_25)] dark:bg-[oklch(0.22_0.05_25)] dark:text-[oklch(0.72_0.18_25)]',
  overdue: 'bg-[oklch(0.92_0.05_25)] text-[oklch(0.5_0.22_25)] dark:bg-[oklch(0.22_0.05_25)] dark:text-[oklch(0.72_0.18_25)]',
  today: 'bg-[oklch(0.93_0.04_50)] text-[oklch(0.52_0.18_50)] dark:bg-[oklch(0.22_0.04_50)] dark:text-[oklch(0.72_0.15_50)]',
  tomorrow: 'bg-[oklch(0.95_0.03_80)] text-[oklch(0.55_0.12_80)] dark:bg-[oklch(0.22_0.03_80)] dark:text-[oklch(0.72_0.1_80)]',
  thisWeek: 'bg-muted text-muted-foreground',
  nextWeek: 'bg-muted text-muted-foreground',
  later: 'bg-muted text-muted-foreground',
};

function isPlainLeftClick(e: MouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

function relayoutSoon() {
  requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('betterlectio:relayoutMasonry')));
}

// ── Card ──────────────────────────────────────────────────────────────

interface Props {
  lektier: LektieEntry[];
  opgaver: ForsideOpgave[];
  schoolId: string;
}

/**
 * Outer shell: keeps the expanded state and remounts the body shortly after
 * homework is ticked elsewhere (I aften, Lektier in another tab), so the
 * done-state is read fresh instead of showing a row the student just ticked.
 */
export function ForsideBrugForDigCard(props: Props) {
  const [expanded, setExpanded] = useState(false);
  const [syncKey, setSyncKey] = useState(0);
  useEffect(() => {
    let timer: number | undefined;
    const onToggled = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setSyncKey((n) => n + 1), HOMEWORK_RESYNC_DELAY_MS);
    };
    window.addEventListener(HOMEWORK_TOGGLED_EVENT, onToggled);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(HOMEWORK_TOGGLED_EVENT, onToggled);
    };
  }, []);
  return <BrugForDigBody key={syncKey} {...props} expanded={expanded} onExpandedChange={setExpanded} />;
}

function BrugForDigBody({
  lektier,
  opgaver,
  schoolId,
  expanded,
  onExpandedChange,
}: Props & { expanded: boolean; onExpandedChange: (next: boolean) => void }) {
  const { t } = useTranslation();
  const studentId = useMemo(() => getLoggedInUserId(), []);
  const forsideLimit = useMemo(() => readForsideHomeworkLimit(), []);
  const loadedAt = useMemo(() => pageLoadedAt(), []);
  // Lectio's Registreringer island stays in the DOM (hidden) after the redesign.
  const island = useMemo<AbsenceIslandState>(() => readAbsenceIsland(document), []);

  // Minute ticks: deadlines pass, "today" becomes "overdue", midnight rolls over.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Fravær cache: re-read when a reason is saved (edit sheet) or Fravær refreshed it.
  const [absenceTick, setAbsenceTick] = useState(0);
  useEffect(() => {
    const onChanged = () => setAbsenceTick((n) => n + 1);
    window.addEventListener(SCHEDULE_ABSENCE_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(SCHEDULE_ABSENCE_CHANGED_EVENT, onChanged);
  }, []);
  const cachedAbsence = useMemo(
    () => readCachedAbsence(schoolId, studentId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [schoolId, studentId, absenceTick],
  );
  const absenceEntryByKey = useMemo(() => {
    const map = new Map<string, ScheduleAbsenceEntry>();
    for (const entry of cachedAbsence?.entries ?? []) {
      if (entry.missing) map.set(entry.editUrl || entry.absid || `${entry.dateISO}|${entry.start}|${entry.hold}`, entry);
    }
    return map;
  }, [cachedAbsence]);

  // The shared OpgaverElev scan (already requested by the greeting and the
  // Opgaver card on this page; the promise is cached per page load).
  const [scan, setScan] = useState<OpgaverScan | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchOpgaverScan(schoolId).then((result) => {
      if (!cancelled) setScan(result);
    });
    return () => { cancelled = true; };
  }, [schoolId]);

  // "Skjul" on a missing assignment (Opgaver card / Opgaver page) hides it here too.
  const [ignoredIds, setIgnoredIds] = useState<Set<string>>(() => loadIgnoredMissingIds(schoolId));
  useEffect(() => {
    const onDismiss = () => setIgnoredIds(loadIgnoredMissingIds(schoolId));
    window.addEventListener('betterlectio:dismissMissing', onDismiss);
    return () => window.removeEventListener('betterlectio:dismissMissing', onDismiss);
  }, [schoolId]);

  // Next school day, with the same knowledge sources as I aften.
  const [knowledgeTick, setKnowledgeTick] = useState(0);
  const [snapshotCounts, setSnapshotCounts] = useState<Map<string, number>>(() => new Map());
  useEffect(() => {
    const onDays = () => setKnowledgeTick((n) => n + 1);
    window.addEventListener(SCHOOL_DAYS_EVENT, onDays);
    let cancelled = false;
    void readNotifySnapshot().then((snapshot) => {
      if (!cancelled) setSnapshotCounts(lessonCountsFromSnapshot(snapshot as any, `${schoolId}:${studentId}`));
    }).catch(() => {});
    return () => {
      cancelled = true;
      window.removeEventListener(SCHOOL_DAYS_EVENT, onDays);
    };
  }, [schoolId, studentId]);

  const forsideHomework = useMemo(
    () => lektier.map(homeworkFromForside).filter((h): h is TonightHomework => h !== null),
    [lektier],
  );
  const snapshotHomework = useMemo(() => homeworkFromSnapshot(schoolId, studentId), [schoolId, studentId]);

  const dayKey = toLocalISODate(now);
  const hourBucket = now.getHours() < 5 ? 'night' : 'day';
  const nextSchoolDay = useMemo(() => {
    const knowledge = buildDayKnowledge({
      recorded: readRecordedSchoolDays(schoolId, studentId, now),
      snapshot: snapshotCounts,
      homeworkDates: [...forsideHomework, ...snapshotHomework].map((h) => toLocalISODate(h.lessonAt)),
    });
    return findNextSchoolDay(now, knowledge);
    // Recompute on day/rollover changes and new knowledge, not every minute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayKey, hourBucket, knowledgeTick, snapshotCounts, forsideHomework, snapshotHomework, schoolId, studentId]);

  const homework = useMemo(
    () => homeworkForDay(forsideHomework, snapshotHomework, nextSchoolDay, forsideLimit),
    [forsideHomework, snapshotHomework, nextSchoolDay, forsideLimit],
  );
  const doneItems = useMemo(() => homework.map(toDoneItem), [homework]);
  const { doneKeys } = useSyncedHomeworkDone(doneItems, schoolId, studentId, 'brug_for_dig_homework');

  const items = useMemo(() => {
    const absence: AbsenceSource = {
      island,
      cached: cachedAbsence
        ? { fetchedAt: cachedAbsence.fetchedAt, missing: absenceLessonsFromCache(cachedAbsence.entries) }
        : null,
      pageLoadedAt: loadedAt,
      fallbackHref: `/lectio/${schoolId}/subnav/fravaerelev_fravaersaarsager.aspx`,
    };
    const fromIsland: DeadlineCandidate[] = opgaver.map((o) => ({
      title: o.title, url: o.url, hold: o.holdCode, deadline: o.deadline, deadlineText: o.deadlineText,
      status: o.isMissing ? 'mangler' : undefined,
    }));
    const fromScan: DeadlineCandidate[] = (scan?.missing ?? []).map((m) => ({
      title: m.title, url: m.url, hold: m.hold, deadline: m.deadline, deadlineText: m.deadlineText, status: 'mangler',
    }));
    const fromCache: DeadlineCandidate[] = (getCachedOpgaver(schoolId) ?? []).map((o) => ({
      title: o.title, url: o.url, hold: o.hold, deadline: o.deadline, deadlineText: o.deadlineText,
      status: o.status, studentTime: o.studentTime,
    }));
    const homeworkCandidates: HomeworkCandidate[] = homework.map((h) => ({
      key: h.key, hold: h.hold, text: h.text, activityUrl: h.activityUrl, lessonAt: h.lessonAt, done: doneKeys.has(h.key),
    }));
    return buildBrugForDig({
      now,
      nextSchoolDay,
      absence,
      deadlines: [fromIsland, fromScan, fromCache],
      submittedIds: scan?.submittedIds,
      ignoredIds,
      homework: homeworkCandidates,
    });
  }, [island, cachedAbsence, loadedAt, schoolId, opgaver, scan, homework, doneKeys, now, nextSchoolDay, ignoredIds]);

  const total = items.length;
  const shown = expanded ? items : items.slice(0, BRUG_FOR_DIG_VISIBLE_ROWS);
  const urgent = items.some((item) => isUrgentGroup(item.group));
  // Until the scan lands, overdue/missing work may still be on its way: show a
  // quiet placeholder instead of flashing "Du er helt med".
  const loading = scan === null && total === 0;

  const toggleExpanded = () => {
    onExpandedChange(!expanded);
    relayoutSoon();
  };

  const openItem = (e: MouseEvent, item: BrugForDigItem) => {
    if (!isPlainLeftClick(e)) return; // new tab / window: follow the link
    if (item.kind === 'absence') {
      if (item.variant !== 'lesson') return; // the Fraværsårsager page itself
      const entry = absenceEntryByKey.get(item.lesson.key);
      if (!entry?.editUrl || !studentId) return;
      e.preventDefault();
      window.dispatchEvent(new CustomEvent(OPEN_ABSENCE_EDIT_EVENT, {
        detail: { record: toFravaerRecord(entry), schoolId, studentId },
      }));
      return;
    }
    if (item.kind === 'assignment') {
      if (!item.url) return;
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('betterlectio:openOpgaveDetail', {
        detail: {
          entry: {
            title: item.title,
            url: item.url,
            hold: item.hold,
            deadline: item.at,
            deadlineText: item.deadlineText,
            studentTime: '',
            status: item.missing ? 'mangler' as const : 'venter' as const,
            absence: '',
            awaiting: '',
            note: '',
            grade: '',
            gradeExtra: '',
          },
        },
      }));
      return;
    }
    if (!item.activityUrl) return;
    e.preventDefault();
    const url = item.activityUrl.startsWith('/') ? `${window.location.origin}${item.activityUrl}` : item.activityUrl;
    window.dispatchEvent(new CustomEvent('betterlectio:openActivityModal', { detail: { url } }));
  };

  return (
    <section
      className="@container flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm"
      aria-labelledby="bl-brug-for-dig-title"
      data-bl-brug-for-dig
    >
      <div className="flex items-center gap-2.5 px-4 py-3">
        <div className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <ListTodo size={15} strokeWidth={2} aria-hidden="true" />
        </div>
        <h2 id="bl-brug-for-dig-title" className="m-0 text-base font-semibold tracking-[-0.01em] text-foreground">
          {t('forside.brugForDig.title')}
        </h2>
        {total > 0 && (
          <span
            className={cn(
              'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold leading-none tabular-nums',
              urgent
                ? 'bg-[oklch(0.55_0.22_25)] text-white dark:bg-[oklch(0.6_0.18_25)]'
                : 'bg-primary text-primary-foreground',
            )}
            aria-label={t('forside.brugForDig.count', { n: total })}
            title={t('forside.brugForDig.count', { n: total })}
          >
            {total}
          </span>
        )}
      </div>

      {loading ? (
        <div className="flex flex-col" aria-busy="true" aria-label={t('forside.brugForDig.loading')}>
          {[0, 1].map((i) => (
            <div key={i} className="flex items-center gap-2.5 border-t border-border px-4 py-2.5">
              <div className="size-7 shrink-0 animate-pulse rounded-md bg-muted" />
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="h-3.5 w-2/3 animate-pulse rounded bg-muted" />
                <div className="h-3 w-1/3 animate-pulse rounded bg-muted" />
              </div>
            </div>
          ))}
        </div>
      ) : total === 0 ? (
        <div className="flex items-start gap-2.5 border-t border-border px-4 py-3 text-sm leading-[1.5] text-muted-foreground" data-bl-brug-for-dig-empty>
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-[oklch(0.92_0.06_145)] text-[oklch(0.45_0.16_145)] dark:bg-[oklch(0.22_0.05_145)] dark:text-[oklch(0.72_0.14_145)]">
            <Check size={16} strokeWidth={2.75} aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1 pt-0.5">{t('forside.brugForDig.empty')}</span>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {shown.map((item) => {
            const view = viewFor(item, now, t, schoolId);
            const Icon = view.icon;
            const groupLabel = t(`forside.brugForDig.groups.${item.group}`);
            return (
              <li key={item.key} className="m-0 p-0" data-bl-brug-for-dig-row={item.group}>
                <a
                  href={view.href}
                  onClick={(e) => openItem(e as unknown as MouseEvent, item)}
                  title={item.kind === 'absence' ? t('forside.brugForDig.absenceAction') : undefined}
                  className="flex items-center gap-2.5 border-t border-border px-4 py-2.5 text-foreground no-underline transition-[background-color] duration-150 hover:bg-accent/30 focus-visible:bg-accent/30 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                >
                  <span className={cn('inline-flex size-7 shrink-0 items-center justify-center rounded-md', GROUP_ICON[item.group])}>
                    <Icon size={15} aria-hidden="true" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-px">
                    <span className="truncate text-sm font-medium leading-[1.3] text-foreground">{view.title}</span>
                    {(view.meta || view.hold) && (
                      <span className="truncate text-xs leading-[1.4] text-muted-foreground">
                        {/* The hold pill only fits from 26rem; below that the subject leads the meta line instead. */}
                        {view.hold && (
                          <span className="font-medium text-foreground/75 @[26rem]:hidden" data-bl-brug-for-dig-hold>
                            {getHoldDisplayName(view.hold)}
                            {view.meta ? ' · ' : ''}
                          </span>
                        )}
                        {view.meta}
                      </span>
                    )}
                    {/* Very narrow card: the chip moves under the text instead of squeezing it. */}
                    <span className={cn('mt-1 inline-block w-fit max-w-full truncate rounded-full px-2 py-0.5 text-xs font-semibold leading-[1.5] whitespace-nowrap @[18rem]:hidden', GROUP_CHIP[item.group])}>
                      {groupLabel}
                    </span>
                  </span>
                  <span className="hidden shrink-0 items-center gap-1.5 @[18rem]:flex">
                    {view.hold && (
                      <span
                        className="hold-pill-dynamic hidden max-w-[7rem] truncate rounded-full px-2 py-0.5 text-xs font-semibold leading-[1.5] whitespace-nowrap @[26rem]:inline-block"
                        style={{ '--hold-hue': getHoldHue(view.hold) } as any}
                      >
                        {getHoldDisplayName(view.hold)}
                      </span>
                    )}
                    <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold leading-[1.5] whitespace-nowrap', GROUP_CHIP[item.group])}>
                      {groupLabel}
                    </span>
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}

      {total > BRUG_FOR_DIG_VISIBLE_ROWS && (
        <button
          type="button"
          onClick={toggleExpanded}
          aria-expanded={expanded}
          className="flex w-full items-center justify-center gap-1.5 border-t border-border bg-transparent px-4 py-2 text-sm font-medium text-primary transition-[background-color] duration-150 hover:bg-primary/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          {expanded ? t('forside.brugForDig.showFewer') : t('forside.brugForDig.showAll', { n: total })}
          <ChevronDown size={14} aria-hidden="true" className={cn('transition-transform duration-200', expanded && 'rotate-180')} />
        </button>
      )}
    </section>
  );
}
