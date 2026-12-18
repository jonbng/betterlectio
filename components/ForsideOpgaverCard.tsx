import { useEffect, useMemo, useState } from 'preact/hooks';
import { useTranslation, formatWeekdayCapitalized } from '@/lib/i18n';
import { ArrowUpRight, Clock, AlertTriangle, Flame, Upload, Check, MoreHorizontal } from 'lucide-react';
import { getHoldHue, getHoldDisplayName } from '@/lib/hold-mapping';
import { fetchOpgaverScan } from '@/lib/missing-opgaver';
import { getExerciseIdFromUrl, loadIgnoredMissingIds, addIgnoredMissingId } from '@/lib/opgaver-ignored';
import { getCachedOpgaver } from '@/lib/opgaver-deadlines-cache';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

// ── Types ────────────────────────────────────────────────────────────

export interface ForsideOpgave {
  title: string;
  url: string;
  holdCode: string;
  deadline: Date;
  deadlineText: string;
  /** True for exercisemissing assignments fetched from OpgaverElev.aspx */
  isMissing?: boolean;
}

type Urgency = 'overdue' | 'imminent' | 'soon' | 'later' | 'missing' | 'submitted';

const URGENCY_BAR: Record<Urgency, string> = {
  overdue: 'bg-[oklch(0.55_0.22_25)] dark:bg-[oklch(0.58_0.18_25)]',
  missing: 'bg-[oklch(0.5_0.25_25)] dark:bg-[oklch(0.55_0.2_25)]',
  imminent: 'bg-[oklch(0.6_0.18_50)] dark:bg-[oklch(0.58_0.15_50)]',
  soon: 'bg-[oklch(0.72_0.12_80)] dark:bg-[oklch(0.55_0.1_80)]',
  later: 'bg-border',
  submitted: 'bg-[oklch(0.62_0.15_145)] dark:bg-[oklch(0.58_0.13_145)]',
};

const URGENCY_ICON: Record<Urgency, string> = {
  overdue: 'bg-[oklch(0.92_0.05_25)] text-[oklch(0.5_0.22_25)] dark:bg-[oklch(0.22_0.05_25)] dark:text-[oklch(0.72_0.18_25)]',
  missing: 'bg-[oklch(0.88_0.08_25)] text-[oklch(0.45_0.25_25)] dark:bg-[oklch(0.24_0.06_25)] dark:text-[oklch(0.75_0.18_25)]',
  imminent: 'bg-[oklch(0.93_0.04_50)] text-[oklch(0.52_0.18_50)] dark:bg-[oklch(0.22_0.04_50)] dark:text-[oklch(0.72_0.15_50)]',
  soon: 'bg-[oklch(0.95_0.03_80)] text-[oklch(0.55_0.12_80)] dark:bg-[oklch(0.22_0.03_80)] dark:text-[oklch(0.72_0.1_80)]',
  later: 'bg-muted text-muted-foreground',
  submitted: 'bg-[oklch(0.92_0.06_145)] text-[oklch(0.45_0.16_145)] dark:bg-[oklch(0.22_0.05_145)] dark:text-[oklch(0.72_0.14_145)]',
};

const URGENCY_DEADLINE: Record<Urgency, string> = {
  overdue: 'text-[oklch(0.5_0.22_25)] dark:text-[oklch(0.72_0.18_25)] font-bold',
  missing: 'text-[oklch(0.45_0.25_25)] dark:text-[oklch(0.75_0.18_25)] font-bold',
  imminent: 'text-[oklch(0.52_0.18_50)] dark:text-[oklch(0.72_0.15_50)] font-bold',
  soon: 'text-[oklch(0.55_0.12_80)] dark:text-[oklch(0.72_0.1_80)] font-bold',
  later: 'text-foreground font-medium',
  submitted: 'text-[oklch(0.45_0.14_145)] dark:text-[oklch(0.74_0.12_145)] font-medium',
};

interface DeadlineInfo {
  label: string;
  sub: string;
  urgency: Urgency;
  /** 0–1 progress where 1 = deadline reached/passed */
  progress: number;
}

// ── "Skjul afleverede" (per browser) ─────────────────────────────────

export const HIDE_SUBMITTED_STORAGE_KEY = 'bl-forside-opgaver-hide-submitted';

export function readHideSubmitted(): boolean {
  try {
    return localStorage.getItem(HIDE_SUBMITTED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeHideSubmitted(hide: boolean): void {
  try {
    if (hide) localStorage.setItem(HIDE_SUBMITTED_STORAGE_KEY, '1');
    else localStorage.removeItem(HIDE_SUBMITTED_STORAGE_KEY);
  } catch {
    // Private mode / blocked storage: the toggle still works for this visit.
  }
}

// ── Helpers ──────────────────────────────────────────────────────────

function fmt2(n: number) {
  return n.toString().padStart(2, '0');
}

function getDeadlineInfo(deadline: Date, isMissing: boolean | undefined, isSubmitted: boolean, submittedLabel: string): DeadlineInfo {
  const now = new Date();
  const diffMs = deadline.getTime() - now.getTime();
  const timeStr = `kl. ${fmt2(deadline.getHours())}:${fmt2(deadline.getMinutes())}`;

  // Progress: 1 at deadline, 0 at 7 days out. Clamp 0–1.
  const sevenDaysMs = 7 * 24 * 3600000;
  const progress = Math.max(0, Math.min(1, 1 - diffMs / sevenDaysMs));

  // Handed in wins over everything: it is done, not urgent.
  if (isSubmitted) {
    const calDays = Math.round(
      (new Date(deadline).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000,
    );
    let sub: string;
    if (calDays === 0) sub = timeStr;
    else if (calDays === 1) sub = `I morgen ${timeStr}`;
    else if (calDays > 1 && calDays <= 7) sub = `${formatWeekdayCapitalized(deadline)} ${timeStr}`;
    else sub = `${deadline.getDate()}/${deadline.getMonth() + 1} ${timeStr}`;
    return { label: submittedLabel, sub, urgency: 'submitted', progress: 1 };
  }

  if (isMissing) {
    const absD = Math.floor(Math.abs(diffMs) / 86400000);
    const absH = Math.floor(Math.abs(diffMs) / 3600000);
    let label: string;
    if (absH < 1) label = 'Mangler';
    else if (absH < 24) label = `${absH}t forsinket`;
    else label = `${absD}d forsinket`;
    return { label, sub: 'Mangler aflevering', urgency: 'missing', progress: 1 };
  }

  if (diffMs < 0) {
    const absH = Math.floor(Math.abs(diffMs) / 3600000);
    const absD = Math.floor(Math.abs(diffMs) / 86400000);
    let label: string;
    if (absH < 1) label = 'Overskredet';
    else if (absH < 24) label = `${absH}t forsinket`;
    else label = `${absD}d forsinket`;
    return { label, sub: timeStr, urgency: 'overdue', progress: 1 };
  }

  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const deadlineDay = new Date(deadline);
  deadlineDay.setHours(0, 0, 0, 0);
  const calDays = Math.round((deadlineDay.getTime() - todayStart.getTime()) / 86400000);

  const urgency: Urgency =
    diffMs < 24 * 3600000 ? 'imminent' :
    diffMs < 72 * 3600000 ? 'soon' : 'later';

  let label: string;
  let sub: string;

  if (calDays === 0) {
    const mins = Math.floor(diffMs / 60000);
    const hrs = Math.floor(diffMs / 3600000);
    label = mins < 60 ? `Om ${Math.max(1, mins)} min` : `Om ${hrs}t`;
    sub = timeStr;
  } else if (calDays === 1) {
    label = 'I morgen';
    sub = timeStr;
  } else if (calDays === 2) {
    label = 'I overmorgen';
    sub = timeStr;
  } else if (calDays <= 7) {
    label = `Om ${calDays} dage`;
    sub = `${formatWeekdayCapitalized(deadline)} ${timeStr}`;
  } else {
    label = `${deadline.getDate()}/${deadline.getMonth() + 1}`;
    sub = timeStr;
  }

  return { label, sub, urgency, progress };
}

/** Exercise ids the cached Opgaver list already knows are handed in (instant, before the scan lands). */
function cachedSubmittedIds(schoolId: string): Set<string> {
  const ids = new Set<string>();
  for (const row of getCachedOpgaver(schoolId) ?? []) {
    if (row.status !== 'afleveret') continue;
    const id = getExerciseIdFromUrl(row.url);
    if (id) ids.add(id);
  }
  return ids;
}

function relayoutSoon() {
  requestAnimationFrame(() => {
    window.dispatchEvent(new CustomEvent('betterlectio:relayoutMasonry'));
  });
}

// ── DOM Parser ───────────────────────────────────────────────────────

/** Parse opgave entries from the native Lectio forside table before we replace it */
export function parseForsideOpgaver(island: Element): ForsideOpgave[] {
  const table = island.querySelector<HTMLTableElement>(
    '#s_m_Content_Content_ElevOpgaveAfleveringerDBB',
  );
  if (!table) return [];

  const entries: ForsideOpgave[] = [];

  table.querySelectorAll('tr').forEach((row) => {
    const rowTitle = row.getAttribute('title') || '';
    const holdMatch = rowTitle.match(/^Hold:\s*(.+?),\s*Titel:\s*(.+?),\s*frist:/);
    if (!holdMatch) return;

    const holdCode = holdMatch[1].trim();
    const title = holdMatch[2].trim();

    const link = row.querySelector<HTMLAnchorElement>('td.infoCol a');
    const url = link?.getAttribute('href') || '';

    const timeCell = row.querySelector<HTMLTableCellElement>('td.timeCol');
    const deadlineText = timeCell?.getAttribute('title') || '';
    const dMatch = deadlineText.match(/^(\d{1,2})\/(\d{1,2})-(\d{4})\s+(\d{2}):(\d{2})$/);
    if (!dMatch) return;

    const deadline = new Date(
      parseInt(dMatch[3]),
      parseInt(dMatch[2]) - 1,
      parseInt(dMatch[1]),
      parseInt(dMatch[4]),
      parseInt(dMatch[5]),
    );

    entries.push({ title, url, holdCode, deadline, deadlineText });
  });

  return entries;
}

// ── Component ────────────────────────────────────────────────────────

interface Props {
  initialEntries: ForsideOpgave[];
  schoolId: string;
}

/**
 * Forside Opgaver card: the forside island's upcoming hand-ins, plus missing
 * ones from the (shared, once-per-page) OpgaverElev scan. Handed-in rows are
 * marked green and can be hidden with "Skjul afleverede" in the header menu;
 * that choice is remembered in this browser.
 */
export function ForsideOpgaverCard({ initialEntries, schoolId }: Props) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<ForsideOpgave[]>(initialEntries);
  const [submittedIds, setSubmittedIds] = useState<Set<string>>(() => cachedSubmittedIds(schoolId));
  const [hideSubmitted, setHideSubmitted] = useState<boolean>(() => readHideSubmitted());

  useEffect(() => {
    let cancelled = false;
    fetchOpgaverScan(schoolId).then(({ missing: missingRaw, submittedIds: submitted }) => {
      if (cancelled) return;
      if (submitted.size > 0) {
        setSubmittedIds((prev) => new Set([...prev, ...submitted]));
        relayoutSoon();
      }
      if (missingRaw.length === 0) return;
      const ignoredIds = loadIgnoredMissingIds(schoolId);
      setEntries((prev) => {
        const existingUrls = new Set(prev.map(e => e.url).filter(Boolean));
        const newMissing: ForsideOpgave[] = missingRaw
          .filter(m => {
            if (existingUrls.has(m.url)) return false;
            const id = getExerciseIdFromUrl(m.url);
            return !id || !ignoredIds.has(id);
          })
          .map(m => ({
            title: m.title,
            url: m.url,
            holdCode: m.hold,
            deadline: m.deadline,
            deadlineText: m.deadlineText,
            isMissing: true,
          }));
        if (newMissing.length === 0) return prev;
        relayoutSoon();
        return [...newMissing, ...prev];
      });
    });
    return () => { cancelled = true; };
  }, [schoolId]);

  // Another tab (or the toggle in a second forside) changed the choice.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === HIDE_SUBMITTED_STORAGE_KEY) setHideSubmitted(readHideSubmitted());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setHide = (hide: boolean) => {
    writeHideSubmitted(hide);
    setHideSubmitted(hide);
    relayoutSoon();
  };

  const isSubmitted = (opgave: ForsideOpgave) => {
    if (opgave.isMissing) return false;
    const id = getExerciseIdFromUrl(opgave.url);
    return !!id && submittedIds.has(id);
  };

  const { shown, hiddenCount, openCount } = useMemo(() => {
    let hidden = 0;
    let open = 0;
    const list: ForsideOpgave[] = [];
    for (const opgave of entries) {
      const submitted = isSubmitted(opgave);
      if (!submitted) open++;
      if (submitted && hideSubmitted) { hidden++; continue; }
      list.push(opgave);
    }
    return { shown: list, hiddenCount: hidden, openCount: open };
    // isSubmitted reads submittedIds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, submittedIds, hideSubmitted]);

  const openDetail = (e: MouseEvent, opgave: ForsideOpgave, submitted: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    window.dispatchEvent(
      new CustomEvent('betterlectio:openOpgaveDetail', {
        detail: {
          entry: {
            title: opgave.title,
            url: opgave.url,
            hold: opgave.holdCode,
            deadline: opgave.deadline,
            deadlineText: opgave.deadlineText,
            studentTime: '',
            status: submitted ? 'afleveret' as const : opgave.isMissing ? 'mangler' as const : 'venter' as const,
            absence: '',
            awaiting: '',
            note: '',
            grade: '',
            gradeExtra: '',
          },
        },
      }),
    );
  };

  const dismissMissing = (e: Event, opgave: ForsideOpgave) => {
    e.preventDefault();
    e.stopPropagation();
    const id = getExerciseIdFromUrl(opgave.url);
    if (!id) return;
    addIgnoredMissingId(schoolId, id);
    setEntries((prev) => prev.filter((o) => o !== opgave));
    window.dispatchEvent(new CustomEvent('betterlectio:dismissMissing', { detail: { exerciseId: id } }));
    relayoutSoon();
  };

  if (entries.length === 0) return null;

  const hiddenLabel = hiddenCount === 1
    ? t('forside.opgaverCard.hiddenSubmittedOne')
    : t('forside.opgaverCard.hiddenSubmittedMany', { n: hiddenCount });

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm">
      {/* Header: link to Opgaver + options menu */}
      <div className="flex items-center">
        <a
          href={`/lectio/${schoolId}/OpgaverElev.aspx`}
          className="group flex min-w-0 flex-1 items-center gap-2.5 py-3 pl-4 pr-2 no-underline transition-[background-color] duration-150 hover:bg-accent/30"
        >
          <div className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Clock size={15} strokeWidth={2} />
          </div>
          <span className="text-base font-semibold tracking-[-0.01em] text-foreground">{t('forside.cards.opgaver')}</span>
          {openCount > 0 && (
            <span className="inline-flex min-w-5 h-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold leading-none text-primary-foreground tabular-nums">
              {openCount}
            </span>
          )}
          <ArrowUpRight
            size={14}
            className="ml-auto text-muted-foreground opacity-0 transition-[opacity,transform] group-hover:opacity-60 group-hover:translate-x-px group-hover:-translate-y-px"
          />
        </a>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={t('forside.opgaverCard.menu')}
              title={t('forside.opgaverCard.menu')}
              className="mr-2 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-[state=open]:bg-accent data-[state=open]:text-foreground"
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            <DropdownMenuCheckboxItem
              checked={hideSubmitted}
              onCheckedChange={(checked) => setHide(checked === true)}
            >
              {t('forside.opgaverCard.hideSubmitted')}
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Assignment list */}
      <div className="flex flex-col">
        {shown.length === 0 && (
          <div className="flex items-center gap-2.5 border-t border-border px-4 py-3 text-sm text-muted-foreground">
            <span className={cn('inline-flex size-7 shrink-0 items-center justify-center rounded-md', URGENCY_ICON.submitted)}>
              <Check size={16} strokeWidth={2.75} aria-hidden="true" />
            </span>
            {t('forside.opgaverCard.allSubmitted')}
          </div>
        )}
        {shown.map((opgave, i) => {
          const submitted = isSubmitted(opgave);
          const info = getDeadlineInfo(opgave.deadline, opgave.isMissing, submitted, t('forside.opgaverCard.submitted'));
          const hue = getHoldHue(opgave.holdCode);

          return (
            <a
              key={opgave.url || i}
              href={opgave.url}
              className={cn(
                "relative flex items-center gap-2.5 overflow-hidden border-t border-border px-4 py-2.5 no-underline text-foreground cursor-pointer transition-[background-color] duration-150 hover:bg-accent/30",
                info.urgency === 'missing' && "bg-[oklch(0.97_0.02_25)] hover:bg-[oklch(0.95_0.03_25)] dark:bg-[oklch(0.17_0.02_25)] dark:hover:bg-[oklch(0.2_0.025_25)]",
              )}
              onClick={(e) => openDetail(e as unknown as MouseEvent, opgave, submitted)}
            >
              {/* Urgency bar */}
              <div
                className={cn(
                  "absolute bottom-0 left-0 h-[2px] rounded-r transition-[width] duration-400",
                  info.urgency === 'missing' && "h-[3px]",
                  URGENCY_BAR[info.urgency],
                )}
                style={{ width: (info.urgency === 'overdue' || info.urgency === 'missing' || info.urgency === 'submitted') ? '100%' : `${info.progress * 100}%` }}
              />

              {/* Icon */}
              <div className={cn("inline-flex size-7 shrink-0 items-center justify-center rounded-md", URGENCY_ICON[info.urgency])}>
                {info.urgency === 'submitted' ? <Check size={16} strokeWidth={2.75} /> :
                 info.urgency === 'missing' ? <Upload size={15} /> :
                 info.urgency === 'overdue' ? <AlertTriangle size={15} /> :
                 info.urgency === 'imminent' ? <Flame size={15} /> :
                 <Clock size={15} />}
              </div>

              {/* Content */}
              <div className="min-w-0 flex-1 flex flex-col gap-px">
                <div className="flex items-baseline gap-[0.3125rem]">
                  <span className={cn("text-sm font-medium leading-[1.3] whitespace-nowrap", URGENCY_DEADLINE[info.urgency])}>
                    {info.label}
                  </span>
                  <span className="text-xs text-muted-foreground opacity-60 whitespace-nowrap">{info.sub}</span>
                </div>
                <span className="truncate text-sm leading-[1.4] text-muted-foreground">{opgave.title}</span>
              </div>

              {/* Hold pill + dismiss */}
              <div className="shrink-0 flex items-center gap-1.5">
                <span
                  className="hold-pill-dynamic inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold leading-[1.5] whitespace-nowrap"
                  style={{ '--hold-hue': hue } as any}
                >
                  {getHoldDisplayName(opgave.holdCode)}
                </span>
                {opgave.isMissing && (
                  <button
                    type="button"
                    title={t('forside.opgaverCard.hide')}
                    aria-label={t('forside.opgaverCard.hide')}
                    className="inline-flex size-6 items-center justify-center rounded-md opacity-40 transition-opacity hover:opacity-100"
                    style={{ background: 'none', border: 'none', padding: 0 }}
                    onClick={(e) => dismissMissing(e as unknown as Event, opgave)}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }}>
                      <path d="M10.733 5.076a10.744 10.744 0 0 1 1.267-.076c7 0 11 8 11 8a18.45 18.45 0 0 1-2.16 3.071" />
                      <path d="M14.12 14.12a3 3 0 0 1-4.242-4.242" />
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                      <line x1="2" x2="22" y1="2" y2="22" />
                    </svg>
                  </button>
                )}
              </div>
            </a>
          );
        })}

        {hiddenCount > 0 && (
          <div className="flex items-center gap-1.5 border-t border-border px-4 py-2 text-xs text-muted-foreground" data-bl-hidden-submitted>
            <span>{hiddenLabel}</span>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => setHide(false)}
              aria-label={t('forside.opgaverCard.showSubmittedLabel')}
              className="rounded font-medium text-primary underline-offset-2 transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {t('forside.opgaverCard.showSubmitted')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
