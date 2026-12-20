import { useEffect, useMemo, useState } from 'preact/hooks';
import { useTranslation, formatLocaleDate, formatLocaleTime, getLocale } from '@/lib/i18n';
import { getSettings } from '@/lib/settings-storage';
import {
  countGreetingOpgaver,
  greetingOpgaveMode,
  greetingOpgaveSummary,
  type GreetingOpgaveMode,
} from '@/lib/forside-greeting-opgaver';
import { getCachedProfile } from '@/lib/profile-cache';
import { getCachedSchedule } from '@/lib/schedule-cache';
import { getHoldDisplayName } from '@/lib/hold-mapping';
import { fetchOpgaverScan } from '@/lib/missing-opgaver';
import { getExerciseIdFromUrl, loadIgnoredMissingIds } from '@/lib/opgaver-ignored';
import { getSession } from '@/lib/supabase/client';
import { useQuery } from '@/lib/supabase/hooks';
import type { Student } from '@/lib/supabase/student-lookup';
import { NextSchoolDayLine } from '@/components/schedule/NextSchoolDayLine';

function pickGreeting(pool: string[]): string {
  const store = ((window as any).__ilGreetIdx ??= {}) as Record<string, number>;
  const key = pool[0];
  if (!(key in store)) store[key] = Math.floor(Math.random() * pool.length);
  return pool[store[key]];
}

function formatTime(date: Date): string {
  return formatLocaleTime(date, { hour: '2-digit', minute: '2-digit' });
}

function formatDate(date: Date): string {
  return formatLocaleDate(date, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
}


interface UrgentOpgave {
  title: string;
  hold: string;
  deadline: Date;
  url: string;
  /** True if this assignment has exercisemissing status (past due, never submitted) */
  isMissing?: boolean;
  /** True if Lectio reports that the student has already submitted it */
  isSubmitted?: boolean;
}

/** Get urgent opgaver from the forside widget table (only has ~3 upcoming assignments) */
function getUrgentOpgaver(): UrgentOpgave[] {
  const table = document.querySelector<HTMLTableElement>(
    '#s_m_Content_Content_ElevOpgaveAfleveringerDBB',
  );
  if (!table) return [];

  const now = new Date();
  const urgent: UrgentOpgave[] = [];

  table.querySelectorAll('tr').forEach((row) => {
    const timeCell = row.querySelector<HTMLTableCellElement>('td.timeCol');
    if (!timeCell) return;

    const titleAttr = timeCell.getAttribute('title') || '';
    const match = titleAttr.match(/^(\d{1,2})\/(\d{1,2})-(\d{4})\s+(\d{2}):(\d{2})$/);
    if (!match) return;

    const deadline = new Date(
      parseInt(match[3]),
      parseInt(match[2]) - 1,
      parseInt(match[1]),
      parseInt(match[4]),
      parseInt(match[5]),
    );

    const diffMs = deadline.getTime() - now.getTime();
    // Include overdue and imminent (< 24h)
    if (diffMs < 24 * 3600000) {
      const rowTitle = row.getAttribute('title') || '';
      const holdMatch = rowTitle.match(/^Hold:\s*(.+?),\s*Titel:\s*(.+?),\s*frist:/);
      const link = row.querySelector<HTMLAnchorElement>('td.infoCol a');

      urgent.push({
        title: holdMatch?.[2]?.trim() || link?.textContent?.trim() || 'Opgave',
        hold: holdMatch?.[1]?.trim() || '',
        deadline,
        url: link?.getAttribute('href') || '',
      });
    }
  });

  // Sort by deadline (most urgent first)
  urgent.sort((a, b) => a.deadline.getTime() - b.deadline.getTime());
  return urgent;
}

/** Merge missing opgaver into urgent list, deduplicating by URL */
function mergeUrgentOpgaver(local: UrgentOpgave[], missing: UrgentOpgave[]): UrgentOpgave[] {
  const seen = new Set<string>();
  const merged: UrgentOpgave[] = [];

  // Missing assignments always come first
  for (const m of missing) {
    const key = m.url || `${m.title}|${m.hold}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(m);
    }
  }

  // Then local urgent (imminent from forside widget)
  for (const u of local) {
    const key = u.url || `${u.title}|${u.hold}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(u);
    }
  }

  return merged;
}

/**
 * The raw stored settings string, read cheaply on every render. The Tilpas
 * layout editor saves through saveSettings, which dispatches no event, so the
 * greeting notices a hidden or re-shown Brug for dig card by this string
 * changing (the clock re-renders every second). Same keys as settings-storage.
 */
function readRawSettings(): string | null {
  try {
    return localStorage.getItem('bl-feature-settings') ?? localStorage.getItem('il-feature-settings');
  } catch {
    return null;
  }
}

/** Read-only: the same `forside.cardLayout` setting ForsideDashboard renders from. */
function readOpgaveMode(): GreetingOpgaveMode {
  try {
    return greetingOpgaveMode(getSettings().forside?.cardLayout);
  } catch {
    return 'list';
  }
}

/** Scroll to the Brug for dig card and move focus there (the card renders in another root). */
function focusBrugForDig(): boolean {
  const card = document.querySelector<HTMLElement>('[data-bl-brug-for-dig]');
  if (!card) return false;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  card.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
  card.focus({ preventScroll: true });
  // A short ring so a mouse click also shows where focus went.
  card.style.outline = '2px solid var(--ring)';
  card.style.outlineOffset = '2px';
  window.setTimeout(() => {
    card.style.outline = '';
    card.style.outlineOffset = '';
  }, 1600);
  return true;
}

function formatUrgentLabel(opgave: UrgentOpgave): string {
  const now = new Date();
  const diffMs = opgave.deadline.getTime() - now.getTime();

  if (opgave.isMissing || diffMs < 0) {
    const absDays = Math.floor(Math.abs(diffMs) / 86400000);
    const absHours = Math.floor(Math.abs(diffMs) / 3600000);
    const absMin = Math.floor(Math.abs(diffMs) / 60000);
    if (absMin < 60) return 'mangler — lige overskredet';
    if (absHours < 24) return `mangler — ${absHours} ${absHours === 1 ? 'time' : 'timer'} forsinket`;
    return `mangler — ${absDays} ${absDays === 1 ? 'dag' : 'dage'} forsinket`;
  }

  const diffMin = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  if (diffMin < 60) return `om ${Math.max(1, diffMin)} min`;
  return `om ${diffHours} ${diffHours === 1 ? 'time' : 'timer'}`;
}

export function ForsideGreeting({ schoolId }: { schoolId: string }) {
  const { t } = useTranslation();
  const [time, setTime] = useState(new Date());
  const [cancelledCount, setCancelledCount] = useState(0);
  const [urgentOpgaver, setUrgentOpgaver] = useState<UrgentOpgave[]>([]);
  const [cloudConnected, setCloudConnected] = useState<boolean | null>(null);
  // Re-derived whenever the stored settings change, not only on the settings
  // events: the in-page layout editor saves without dispatching one.
  const [, setSettingsRev] = useState(0);
  const rawSettings = readRawSettings();
  const opgaveMode = useMemo<GreetingOpgaveMode>(readOpgaveMode, [rawSettings]);
  useEffect(() => {
    const onChange = () => setSettingsRev((n) => n + 1);
    window.addEventListener('betterlectio:forsideSettingsChanged', onChange);
    window.addEventListener('betterlectio:settings-hydrated', onChange);
    return () => {
      window.removeEventListener('betterlectio:forsideSettingsChanged', onChange);
      window.removeEventListener('betterlectio:settings-hydrated', onChange);
    };
  }, []);
  const cachedProfile = getCachedProfile();
  const lectioFirstName = cachedProfile?.name.trim().split(/\s+/)[0] || '';
  const { data: student } = useQuery<Pick<Student, 'name'>>({
    schoolId,
    table: 'students',
    select: 'name',
    filters: cachedProfile?.studentId
      ? [{ column: 'id', op: 'eq', value: cachedProfile.studentId }]
      : [],
    single: true,
    enabled: Boolean(cachedProfile?.studentId),
  });
  const greetingName = student?.name?.trim().split(/\s+/)[0] || lectioFirstName;

  const weekendGreetings = [
    t('forside.greeting.weekend.goodWeekend'),
    t('forside.greeting.weekend.enjoyWeekend'),
    t('forside.greeting.weekend.relaxItsWeekend'),
    t('forside.greeting.weekend.welcomeToWeekend'),
  ];

  const fridayAfternoonGreetings = [
    t('forside.greeting.fridayAfternoon.goodWeekend'),
    t('forside.greeting.fridayAfternoon.almostWeekend'),
    t('forside.greeting.fridayAfternoon.goodFriday'),
  ];

  function getGreeting(): string {
    const now = new Date();
    const day = now.getDay();
    const hour = now.getHours();
    if (day === 6 || day === 0) return pickGreeting(weekendGreetings);
    if (day === 5 && hour >= 14) return pickGreeting(fridayAfternoonGreetings);
    if (hour >= 5 && hour < 9) return t('forside.greeting.goodMorning');
    if (hour >= 9 && hour < 12) return t('forside.greeting.goodForeNoon');
    if (hour >= 12 && hour < 18) return t('forside.greeting.goodAfternoon');
    return t('forside.greeting.goodEvening');
  }

  const cancelledNudges = [
    (n: number) => n === 1 ? t('forside.cancelled.moduleSingular') : t('forside.cancelled.modulePlural', { n }),
    (n: number) => n === 1 ? t('forside.cancelled.hourSingular') : t('forside.cancelled.hourPlural', { n }),
    (n: number) => n === 1 ? t('forside.cancelled.psst1') : t('forside.cancelled.psstN', { n }),
    (n: number) => n === 1 ? t('forside.cancelled.freetimeSingular') : t('forside.cancelled.freetimePlural', { n }),
  ];

  function pickCancelledNudge(): (n: number) => string {
    if (!('__ilForsideCnIdx' in window)) {
      (window as any).__ilForsideCnIdx = Math.floor(Math.random() * cancelledNudges.length);
    }
    return cancelledNudges[(window as any).__ilForsideCnIdx];
  }

  useEffect(() => {
    let isCancelled = false;
    let retryId: ReturnType<typeof setInterval> | null = null;

    // Check for cancelled classes from schedule cache
    // The sidebar's ScheduleCountdown populates this — retry briefly if not yet ready
    function checkCancelled() {
      const blocks = getCachedSchedule(schoolId);
      if (blocks) {
        // Don't count a cancelled block as cancelled if another non-cancelled
        // block overlaps the same time slot — Lectio represents subject swaps
        // as the original being cancelled and a new brick added at the same time.
        const replaced = (b: { start: number; end: number }) =>
          blocks.some(o => !o.cancelled && o.start < b.end && o.end > b.start);
        setCancelledCount(blocks.filter(b => b.cancelled && !replaced(b)).length);
        return true;
      }
      return false;
    }
    if (!checkCancelled()) {
      // Retry a few times as the sidebar may still be fetching
      let attempts = 0;
      const id = setInterval(() => {
        if (checkCancelled() || ++attempts >= 6) clearInterval(id);
      }, 1500);
      retryId = id;
    }

    // Check Supabase auth state (delayed so auto-auth has time to complete)
    const authTimer = window.setTimeout(() => {
      getSession().then(s => {
        if (!isCancelled) setCloudConnected(s !== null);
      }).catch(() => {});
    }, 2000);

    // Check for urgent opgaver from forside DOM (only ~3 upcoming visible in widget)
    const localUrgent = getUrgentOpgaver();
    setUrgentOpgaver(localUrgent);

    // Background fetch: resolve submitted/missing status from the full opgaver page.
    // Delay slightly to avoid adding pressure during initial page boot.
    const missingTimer = window.setTimeout(() => {
      fetchOpgaverScan(schoolId).then(({ missing: missingRaw, submittedIds }) => {
        if (isCancelled) return;

        const ignoredIds = loadIgnoredMissingIds(schoolId);
        const missing: UrgentOpgave[] = missingRaw
          .filter(m => {
            const id = getExerciseIdFromUrl(m.url);
            return !id || !ignoredIds.has(id);
          })
          .map(m => ({
            title: m.title,
            hold: m.hold,
            deadline: m.deadline,
            url: m.url,
            isMissing: true,
          }));

        setUrgentOpgaver((prev) => {
          const withSubmittedStatus = prev.map((opgave) => {
            if (opgave.isMissing) return opgave;
            const id = getExerciseIdFromUrl(opgave.url);
            return id && submittedIds.has(id)
              ? { ...opgave, isSubmitted: true }
              : opgave;
          });
          return mergeUrgentOpgaver(withSubmittedStatus, missing);
        });
      });
    }, 1500);

    // Tick clock every second (drives clock + urgent labels)
    const clockInterval = setInterval(() => {
      setTime(new Date());
    }, 1000);

    const onDismiss = (e: Event) => {
      const id = (e as CustomEvent).detail?.exerciseId;
      if (!id) return;
      setUrgentOpgaver((prev) => prev.filter((o) => {
        const eid = getExerciseIdFromUrl(o.url);
        return eid !== id;
      }));
    };
    window.addEventListener('betterlectio:dismissMissing', onDismiss);

    return () => {
      isCancelled = true;
      if (retryId) clearInterval(retryId);
      clearInterval(clockInterval);
      window.clearTimeout(missingTimer);
      window.clearTimeout(authTimer);
      window.removeEventListener('betterlectio:dismissMissing', onDismiss);
    };
  }, []);

  const greeting = getGreeting();
  const opgaveCounts = countGreetingOpgaver(urgentOpgaver, time);
  const opgaveSummary = opgaveMode === 'summary' ? greetingOpgaveSummary(opgaveCounts, getLocale()) : null;
  const showOpgaveList = opgaveMode === 'list' && urgentOpgaver.length > 0;

  return (
    <div className="il-forside-hero pt-10 pb-8 animate-[bl-fade-in_400ms_var(--ease-out)_both]">
      <div className="flex items-center justify-between gap-4">
        <p className="text-base font-medium text-muted-foreground uppercase tracking-[0.2em]">
          {formatDate(time)}
        </p>
        {cloudConnected !== null && (
          <div
            className="flex shrink-0 items-center gap-1.5 text-xs font-medium select-none"
            style={{ color: cloudConnected ? 'oklch(0.55 0.08 145)' : 'oklch(0.55 0.03 285)' }}
          >
            <span
              className="inline-block size-1.5 rounded-full"
              style={{ backgroundColor: cloudConnected ? 'oklch(0.6 0.15 145)' : 'oklch(0.5 0.03 285)' }}
            />
            {cloudConnected ? t('forside.synced') : t('forside.offline')}
          </div>
        )}
      </div>

      <div className="il-forside-hero-heading mt-4 grid items-end gap-6">
        <h1 className="text-[2.75rem] font-bold leading-[1.05] tracking-[-0.035em] text-foreground">
          {greeting}{greetingName ? `, ${greetingName}` : ''}
        </h1>
        <p className="pb-0.5 text-3xl font-light leading-none text-muted-foreground tabular-nums">
          {formatTime(time)}
        </p>
      </div>

      <NextSchoolDayLine schoolId={schoolId} className="mt-3" />

      {(cancelledCount > 0 || showOpgaveList || opgaveSummary) && (
        <div className="mt-6 flex flex-col gap-2 border-t border-border/70 pt-4">
          {cancelledCount > 0 && (
            <p className="text-sm font-medium" style={{ color: 'oklch(0.55 0.1 85)' }}>
              {pickCancelledNudge()(cancelledCount)}
            </p>
          )}
          {opgaveSummary && (
            <a
              href="#bl-brug-for-dig-title"
              className="flex items-center gap-2 self-start text-sm font-medium no-underline hover:underline"
              style={{ color: opgaveCounts.missing > 0 ? 'oklch(0.55 0.15 25)' : 'oklch(0.55 0.15 55)' }}
              onClick={(e) => {
                if (focusBrugForDig()) e.preventDefault();
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  display: 'inline-block',
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  flexShrink: 0,
                  backgroundColor: opgaveCounts.missing > 0 ? 'oklch(0.55 0.2 25)' : 'oklch(0.65 0.2 55)',
                }}
              />
              <span>{opgaveSummary}</span>
            </a>
          )}
          {showOpgaveList && (
            <div className="flex flex-col gap-2">
              {urgentOpgaver.map((opgave) => {
                const isOverdue = opgave.isMissing || opgave.deadline.getTime() < Date.now();
                const statusColor = opgave.isSubmitted
                  ? 'oklch(0.5 0.15 145)'
                  : isOverdue
                    ? 'oklch(0.55 0.15 25)'
                    : 'oklch(0.55 0.15 55)';
                const dotColor = opgave.isSubmitted
                  ? 'oklch(0.6 0.17 145)'
                  : isOverdue
                    ? 'oklch(0.55 0.2 25)'
                    : 'oklch(0.65 0.2 55)';
                const label = formatUrgentLabel(opgave);
                const holdName = opgave.hold ? getHoldDisplayName(opgave.hold) : '';
                return (
                  <a
                    key={opgave.url || `${opgave.title}-${opgave.hold}`}
                    href={opgave.url || undefined}
                    className="flex items-center gap-2 text-sm font-medium no-underline hover:underline"
                    style={{ color: statusColor }}
                    onClick={(e) => {
                      if (!opgave.url) return;
                      e.preventDefault();
                      e.stopPropagation();
                      window.dispatchEvent(
                        new CustomEvent('betterlectio:openOpgaveDetail', {
                          detail: {
                            entry: {
                              title: opgave.title,
                              url: opgave.url,
                              hold: opgave.hold,
                              deadline: opgave.deadline,
                              deadlineText: '',
                              studentTime: '',
                              status: opgave.isMissing
                                ? 'mangler' as const
                                : opgave.isSubmitted
                                  ? 'afleveret' as const
                                  : 'venter' as const,
                              absence: '',
                              awaiting: '',
                              note: '',
                              grade: '',
                              gradeExtra: '',
                            },
                          },
                        }),
                      );
                    }}
                  >
                    <span style={{
                      display: 'inline-block',
                      width: opgave.isMissing ? '7px' : '6px',
                      height: opgave.isMissing ? '7px' : '6px',
                      borderRadius: '50%',
                      backgroundColor: dotColor,
                      flexShrink: 0,
                      boxShadow: opgave.isMissing ? '0 0 0 2px oklch(0.55 0.2 25 / 0.3)' : 'none',
                    }} />
                    <span>
                      {opgave.title}
                      {holdName ? ` (${holdName})` : ''}
                      {' — '}
                      <span style={{ fontWeight: 600 }}>{label}</span>
                    </span>
                  </a>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
