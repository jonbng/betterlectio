import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { ChevronLeft, ChevronRight, Hourglass, Loader2, X } from 'lucide-react';
import type { OpgaveEntry } from '@/components/OpgaverPage';
import { getHoldDisplayName, getHoldHue } from '@/lib/hold-mapping';
import { formatMonth, formatWeekday, useTranslation } from '@/lib/i18n';
import {
  buildMonthLayout,
  monthOf,
  nearestMonthWithItems,
  sameMonth,
  shiftMonth,
  splitDayItems,
  type MonthDay,
  type MonthRef,
} from '@/lib/opgaver-month';
import { cn } from '@/lib/utils';

/**
 * Status colour of a pill: mangler = danger, afleveret = muted grey,
 * kommende = accent, venter på svar = neutral.
 */
export type CalendarTone = 'danger' | 'muted' | 'accent' | 'neutral';

interface OpgaverCalendarProps {
  /** The assignments of the current tab (same filters as the list). */
  entries: OpgaveEntry[];
  toneOf: (entry: OpgaveEntry) => CalendarTone;
  onOpen: (entry: OpgaveEntry) => void;
  /** Renders a full assignment row for the expanded day list. */
  renderRow: (entry: OpgaveEntry, index: number) => ComponentChildren;
  /** Lectio's full list is still loading ("Vis alle opgaver"). */
  loading?: boolean;
  /** Search/subject/status filters are active (changes the empty-month copy). */
  filtered?: boolean;
}

const getDeadline = (entry: OpgaveEntry) => entry.deadline;

const TONE_CLASSES: Record<CalendarTone, string> = {
  danger:
    'bg-[oklch(0.95_0.04_25)] text-[oklch(0.42_0.17_25)] shadow-[inset_2px_0_0_oklch(0.6_0.2_25)] hover:bg-[oklch(0.92_0.06_25)] '
    + 'dark:bg-[oklch(0.26_0.05_25)] dark:text-[oklch(0.84_0.12_25)] dark:shadow-[inset_2px_0_0_oklch(0.68_0.18_25)] dark:hover:bg-[oklch(0.3_0.07_25)]',
  muted:
    'bg-muted text-muted-foreground hover:bg-muted/70 hover:text-foreground',
  accent:
    'bg-primary/10 text-[oklch(0.42_0.17_265)] shadow-[inset_2px_0_0_var(--primary)] hover:bg-primary/15 '
    + 'dark:text-[oklch(0.82_0.1_265)]',
  neutral:
    'bg-background text-foreground shadow-[inset_0_0_0_1px_var(--border)] hover:bg-accent',
};

const TONE_PRIORITY: Record<CalendarTone, number> = { danger: 0, accent: 1, neutral: 2, muted: 3 };

const LEGEND_SWATCH: Record<CalendarTone, string> = {
  danger: 'bg-[oklch(0.6_0.2_25)] dark:bg-[oklch(0.68_0.18_25)]',
  muted: 'bg-muted-foreground/40',
  accent: 'bg-primary',
  neutral: 'bg-background shadow-[inset_0_0_0_1.5px_var(--muted-foreground)]',
};

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function monthTitle(ref: MonthRef): string {
  const date = new Date(ref.year, ref.month, 1);
  return `${capitalize(formatMonth(date))} ${ref.year}`;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

export function OpgaverCalendar({ entries, toneOf, onOpen, renderRow, loading, filtered }: OpgaverCalendarProps) {
  const { t } = useTranslation();
  const [month, setMonth] = useState<MonthRef>(() => monthOf(new Date()));
  const [expandedDay, setExpandedDay] = useState<string | null>(null);
  const dayListRef = useRef<HTMLElement>(null);

  const today = new Date();
  const layout = useMemo(
    () => buildMonthLayout(month, entries, getDeadline, today),
    // `today` only matters by calendar day.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [month, entries, today.toDateString()],
  );
  const isCurrentMonth = sameMonth(month, monthOf(today));
  const goTo = (next: MonthRef) => {
    setMonth(next);
    setExpandedDay(null);
  };

  const days = layout.weeks.flatMap(week => week.days);
  const expanded = expandedDay ? days.find(day => day.key === expandedDay && day.items.length > 0) ?? null : null;

  useEffect(() => {
    if (!expanded) return;
    dayListRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [expanded?.key]);

  const nearest = layout.itemsInMonth === 0 ? nearestMonthWithItems(entries, getDeadline, month) : null;
  const weekdayHeaders = layout.weeks[0].days.map(day => ({
    key: day.key,
    short: capitalize(formatWeekday(day.date, 'short').replace(/\.$/, '')),
    long: capitalize(formatWeekday(day.date, 'long')),
  }));

  const countLabel = (n: number) => n === 1
    ? t('opgaverPage.assignmentCountSingular', { n: String(n) })
    : t('opgaverPage.assignmentCountPlural', { n: String(n) });
  const dayLabel = (day: MonthDay<OpgaveEntry>) => t('opgaverPage.calendarDayLabel', {
    date: `${capitalize(formatWeekday(day.date))} ${day.date.getDate()}. ${formatMonth(day.date)}`,
    count: countLabel(day.items.length),
  });
  const toggleDay = (key: string) => setExpandedDay(current => (current === key ? null : key));

  return (
    <div className="@container" data-bl-opgaver-calendar="">
      {/* Month navigation */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="min-w-[10.5rem] text-xl font-bold tracking-[-0.01em] text-foreground" aria-live="polite">
          {monthTitle(month)}
        </h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="inline-flex size-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-accent hover:text-foreground active:scale-[0.96]"
            aria-label={t('opgaverPage.calendarPrevMonth')}
            title={t('opgaverPage.calendarPrevMonth')}
            onClick={() => goTo(shiftMonth(month, -1))}
          >
            <ChevronLeft size={18} aria-hidden />
          </button>
          <button
            type="button"
            className="inline-flex size-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-accent hover:text-foreground active:scale-[0.96]"
            aria-label={t('opgaverPage.calendarNextMonth')}
            title={t('opgaverPage.calendarNextMonth')}
            onClick={() => goTo(shiftMonth(month, 1))}
          >
            <ChevronRight size={18} aria-hidden />
          </button>
          <button
            type="button"
            disabled={isCurrentMonth}
            className="ml-1 inline-flex h-9 items-center rounded-lg border border-border bg-card px-3 text-sm font-medium text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-accent hover:text-foreground active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50"
            onClick={() => goTo(monthOf(new Date()))}
          >
            {t('opgaverPage.calendarToday')}
          </button>
        </div>
        {loading && (
          <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground" role="status">
            <Loader2 size={14} className="animate-spin" aria-hidden />
            {t('opgaverPage.calendarLoadingAll')}
          </span>
        )}
        <CalendarLegend />
      </div>

      {layout.itemsInMonth === 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-dashed border-border bg-card px-4 py-2.5 text-sm text-muted-foreground">
          <span>
            {t(filtered ? 'opgaverPage.calendarEmptyMonthFiltered' : 'opgaverPage.calendarEmptyMonth', { month: formatMonth(new Date(month.year, month.month, 1)) })}
          </span>
          {nearest && (
            <button
              type="button"
              className="rounded-md px-2 py-0.5 font-medium text-foreground underline-offset-2 transition-colors duration-150 hover:bg-accent hover:underline"
              onClick={() => goTo(nearest)}
            >
              {t('opgaverPage.calendarGoToMonth', { month: monthTitle(nearest) })} →
            </button>
          )}
        </div>
      )}

      {/* Grid */}
      <div className="overflow-hidden rounded-xl border border-border bg-card" role="table" aria-label={monthTitle(month)}>
        <div className="grid grid-cols-[2.25rem_repeat(7,minmax(0,1fr))] border-b border-border bg-muted/40 text-xs font-semibold uppercase tracking-wide text-muted-foreground" role="row">
          <div className="px-1 py-2 text-center" role="columnheader">{t('opgaverPage.calendarWeekHeader')}</div>
          {weekdayHeaders.map(header => (
            <div key={header.key} className="px-2 py-2" role="columnheader" title={header.long}>
              {header.short}
            </div>
          ))}
        </div>
        {layout.weeks.map((week, weekIndex) => (
          <div
            key={`${week.isoYear}-${week.isoWeek}`}
            className={cn('grid grid-cols-[2.25rem_repeat(7,minmax(0,1fr))]', weekIndex > 0 && 'border-t border-border')}
            role="row"
          >
            <div
              className="flex justify-center pt-2 text-xs font-medium tabular-nums text-muted-foreground/70"
              role="rowheader"
              aria-label={t('opgaverPage.weekNumber', { n: String(week.isoWeek) })}
            >
              {week.isoWeek}
            </div>
            {week.days.map(day => (
              <CalendarDay
                key={day.key}
                day={day}
                expanded={expandedDay === day.key}
                label={dayLabel(day)}
                toneOf={toneOf}
                onOpen={onOpen}
                onToggle={() => toggleDay(day.key)}
              />
            ))}
          </div>
        ))}
      </div>

      {/* Expanded day */}
      {expanded && (
        <section
          ref={dayListRef}
          aria-label={dayLabel(expanded)}
          className="mt-4 scroll-mt-6 animate-[bl-fade-in_200ms_var(--ease-out)_both]"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setExpandedDay(null);
            }
          }}
        >
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="text-base font-bold text-foreground">
              {capitalize(formatWeekday(expanded.date))} {expanded.date.getDate()}. {formatMonth(expanded.date)}
              <span className="ml-2 font-normal tabular-nums text-muted-foreground">{countLabel(expanded.items.length)}</span>
            </h3>
            <button
              type="button"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
              onClick={() => setExpandedDay(null)}
            >
              <X size={14} aria-hidden />
              {t('opgaverPage.calendarCloseDay')}
            </button>
          </div>
          <div className="space-y-2.5">{expanded.items.map((entry, index) => renderRow(entry, index))}</div>
        </section>
      )}
    </div>
  );
}

function CalendarDay({
  day,
  expanded,
  label,
  toneOf,
  onOpen,
  onToggle,
}: {
  day: MonthDay<OpgaveEntry>;
  expanded: boolean;
  label: string;
  toneOf: (entry: OpgaveEntry) => CalendarTone;
  onOpen: (entry: OpgaveEntry) => void;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  // The pills that fit show the most pressing work first (missing before
  // upcoming before awaiting a reply before done), by time within a tone; the
  // expanded list below the grid keeps plain time order.
  const prioritized = [...day.items].sort((a, b) => TONE_PRIORITY[toneOf(a)] - TONE_PRIORITY[toneOf(b)]);
  const { visible, overflow } = splitDayItems(prioritized);
  const hasItems = day.items.length > 0;

  const dateNumber = (
    <span
      className={cn(
        'inline-flex size-7 items-center justify-center rounded-full text-sm tabular-nums',
        day.isToday
          ? 'bg-primary font-semibold text-primary-foreground'
          : day.inMonth ? 'font-medium text-foreground' : 'text-muted-foreground/50',
      )}
    >
      {day.date.getDate()}
    </span>
  );

  return (
    <div
      role="cell"
      aria-current={day.isToday ? 'date' : undefined}
      className={cn(
        'flex min-h-[6.5rem] min-w-0 flex-col gap-1 border-l border-border p-1.5',
        day.isWeekend && 'bg-muted/25',
        !day.inMonth && 'bg-muted/40',
        expanded && 'bg-primary/5 shadow-[inset_0_0_0_2px_var(--primary)]',
      )}
    >
      <div className="flex items-center justify-between">
        {hasItems ? (
          <button
            type="button"
            className="rounded-full transition-[background-color,transform] duration-150 hover:bg-accent active:scale-[0.94]"
            aria-label={label}
            aria-expanded={expanded}
            onClick={onToggle}
          >
            {dateNumber}
          </button>
        ) : dateNumber}
        {/* Narrow layout: colored dots instead of pills; the date opens the list. */}
        {hasItems && (
          <span className="flex items-center gap-0.5 pr-0.5 @2xl:hidden" aria-hidden>
            {prioritized.slice(0, 4).map((entry, index) => (
              <span key={entry.url || index} className={cn('size-1.5 rounded-full', LEGEND_SWATCH[toneOf(entry)])} />
            ))}
          </span>
        )}
      </div>

      {hasItems && (
        <div className={cn('hidden min-w-0 flex-col gap-1 @2xl:flex', !day.inMonth && 'opacity-60')}>
          {visible.map((entry, index) => (
            <CalendarPill key={entry.url || `${day.key}-${index}`} entry={entry} tone={toneOf(entry)} onOpen={onOpen} />
          ))}
          {overflow > 0 && (
            <button
              type="button"
              className={cn(
                'self-start rounded-md px-1.5 py-0.5 text-xs font-semibold tabular-nums text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground',
                expanded && 'bg-accent text-foreground',
              )}
              aria-expanded={expanded}
              aria-label={t('opgaverPage.calendarMoreLabel', { n: String(overflow) })}
              onClick={onToggle}
            >
              {t('opgaverPage.calendarMore', { n: String(overflow) })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function CalendarPill({ entry, tone, onOpen }: { entry: OpgaveEntry; tone: CalendarTone; onOpen: (entry: OpgaveEntry) => void }) {
  const hold = getHoldDisplayName(entry.hold);
  const time = `${twoDigits(entry.deadline.getHours())}:${twoDigits(entry.deadline.getMinutes())}`;
  return (
    <a
      href={entry.url || undefined}
      className={cn(
        'flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium leading-tight no-underline transition-[background-color,color,transform] duration-150 active:scale-[0.98]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        TONE_CLASSES[tone],
      )}
      title={`${entry.title} · ${hold} · ${time}`}
      data-tone={tone}
      onClick={(event) => {
        // Plain clicks open the sheet; modified clicks keep the native link.
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        onOpen(entry);
      }}
    >
      {tone === 'neutral' ? (
        <Hourglass size={10} className="shrink-0 opacity-70" aria-hidden />
      ) : (
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{ background: `oklch(0.62 0.17 ${getHoldHue(entry.hold)})` }}
          aria-hidden
        />
      )}
      <span className="truncate">{entry.title}</span>
    </a>
  );
}

function CalendarLegend() {
  const { t } = useTranslation();
  const items: Array<{ tone: CalendarTone; label: string }> = [
    { tone: 'danger', label: t('opgaverPage.missing') },
    { tone: 'accent', label: t('opgaverPage.pending') },
    { tone: 'neutral', label: t('opgaverPage.awaitingReply') },
    { tone: 'muted', label: t('opgaverPage.submitted') },
  ];
  return (
    <ul className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label={t('opgaverPage.calendarLegendLabel')}>
      {items.map(item => (
        <li key={item.tone} className="inline-flex items-center gap-1.5">
          <span className={cn('size-2.5 rounded-sm', LEGEND_SWATCH[item.tone])} aria-hidden />
          {item.label}
        </li>
      ))}
    </ul>
  );
}
