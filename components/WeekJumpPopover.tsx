import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { formatLocaleDate, formatWeekday } from '@/lib/i18n/dates';
import { getIsoWeek } from '@/lib/iso-week';
import { cn } from '@/lib/utils';
import {
  buildMonthGrid,
  buildWeekJumpUrl,
  dateKey,
  mondayOf,
  moveFocusDate,
  sameIsoWeek,
} from '@/lib/week-jump';

/**
 * Month popover opened from the schedule toolbar's "Uge NN" button. Picking a
 * day (or a week number) opens that week's SkemaNy with only `week=` changed,
 * so someone else's schedule stays the one shown. Keyboard: arrows move by
 * day/week, Home/End to Monday/Sunday, PageUp/PageDown by month (+Shift: year),
 * Enter/Space picks, Esc closes and returns focus to the trigger.
 */
export function WeekJumpPopover({
  id,
  displayedWeekStart,
  todayUrl,
  triggerRef,
  onClose,
  onNavigate,
  currentHref,
  now,
}: {
  id: string;
  /** Monday of the week the schedule shows now. */
  displayedWeekStart: Date;
  /** Lectio's own "current week" URL; null when this already is the current week. */
  todayUrl: string | null;
  triggerRef: { current: HTMLElement | null };
  /** `restoreFocus` is false when focus already moved somewhere else. */
  onClose: (restoreFocus: boolean) => void;
  onNavigate: (url: string, week: number) => void;
  currentHref?: string;
  now?: Date;
}) {
  const { t, locale } = useTranslation();
  const today = useMemo(() => now ?? new Date(), [now]);
  const initialFocus = sameIsoWeek(today, displayedWeekStart) ? today : displayedWeekStart;

  const [view, setView] = useState(() => ({ year: initialFocus.getFullYear(), month: initialFocus.getMonth() }));
  const [focusDate, setFocusDate] = useState<Date>(initialFocus);
  const [pending, setPending] = useState<{ key: string; week: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const cellRefs = useRef(new Map<string, HTMLButtonElement>());
  const wantFocus = useRef(true);

  const rows = useMemo(() => buildMonthGrid(view.year, view.month, today), [view.year, view.month, today]);
  const monthTitle = useMemo(() => {
    const label = formatLocaleDate(new Date(view.year, view.month, 1), { month: 'long', year: 'numeric' }, locale);
    return label.charAt(0).toUpperCase() + label.slice(1);
  }, [view.year, view.month, locale]);
  const weekdayHeaders = useMemo(() => {
    // 4 Jan 2027 is a Monday.
    return Array.from({ length: 7 }, (_, i) => {
      const day = new Date(2027, 0, 4 + i);
      const short = formatWeekday(day, 'short', locale).replace(/\./g, '');
      return {
        short: short.charAt(0).toUpperCase() + short.slice(1, 2),
        long: formatWeekday(day, 'long', locale),
      };
    });
  }, [locale]);

  // Layout effect: focus lands in the grid before the next key press can.
  useLayoutEffect(() => {
    if (!wantFocus.current) return;
    const el = cellRefs.current.get(dateKey(focusDate));
    if (!el) return;
    wantFocus.current = false;
    el.focus({ preventScroll: true });
  });

  // Click outside closes; focus moving out (Tab away) closes without stealing it back.
  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      onClose(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [onClose, triggerRef]);

  const moveFocus = (next: Date) => {
    wantFocus.current = true;
    setFocusDate(next);
    if (next.getFullYear() !== view.year || next.getMonth() !== view.month) {
      setView({ year: next.getFullYear(), month: next.getMonth() });
    }
  };

  const shiftMonth = (delta: number) => {
    const first = new Date(view.year, view.month + delta, 1);
    setView({ year: first.getFullYear(), month: first.getMonth() });
    // Keep the roving tab stop inside the new month without stealing focus
    // from the ‹ › buttons.
    const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    setFocusDate(new Date(first.getFullYear(), first.getMonth(), Math.min(focusDate.getDate(), lastDay)));
  };

  const pick = (date: Date) => {
    if (pending) return;
    if (sameIsoWeek(date, displayedWeekStart)) {
      onClose(true);
      return;
    }
    const { week } = getIsoWeek(date);
    setPending({ key: dateKey(mondayOf(date)), week });
    onNavigate(buildWeekJumpUrl(currentHref ?? window.location.href, date), week);
  };

  const goToday = () => {
    if (pending) return;
    if (sameIsoWeek(today, displayedWeekStart)) {
      onClose(true);
      return;
    }
    const { week } = getIsoWeek(today);
    setPending({ key: dateKey(mondayOf(today)), week });
    onNavigate(todayUrl ?? buildWeekJumpUrl(currentHref ?? window.location.href, today), week);
  };

  const onGridKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const next = moveFocusDate(focusDate, event.key, event.shiftKey);
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    moveFocus(next);
  };

  const onRootKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }
  };

  const onRootFocusOut = (event: React.FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (!next) return; // focus went to the page/browser chrome; keep it open
    if (rootRef.current?.contains(next) || triggerRef.current?.contains(next)) return;
    onClose(false);
  };

  const titleId = `${id}-title`;
  const todayInView = sameIsoWeek(today, displayedWeekStart);
  const dayLabel = (date: Date) =>
    formatLocaleDate(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }, locale);

  return (
    <div
      ref={rootRef}
      id={id}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-busy={pending ? true : undefined}
      data-bl-shortcut-block=""
      onKeyDown={onRootKeyDown}
      onFocusOut={onRootFocusOut}
      className="absolute left-0 top-full z-50 mt-1.5 w-[19rem] max-w-[calc(100vw-2rem)] origin-top-left rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg animate-in fade-in-0 zoom-in-95 duration-100 motion-reduce:animate-none"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => shiftMonth(-1)}
          aria-label={t('scheduleToolbar.prevMonth')}
          title={t('scheduleToolbar.prevMonth')}
          className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-[color,background-color] duration-150 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
        </button>
        <h2 id={titleId} className="m-0 text-sm font-semibold text-popover-foreground" aria-live="polite">
          {monthTitle}
        </h2>
        <button
          type="button"
          onClick={() => shiftMonth(1)}
          aria-label={t('scheduleToolbar.nextMonth')}
          title={t('scheduleToolbar.nextMonth')}
          className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-[color,background-color] duration-150 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight className="size-4" aria-hidden="true" />
        </button>
      </div>

      <div role="grid" aria-labelledby={titleId} onKeyDown={onGridKeyDown} className="flex flex-col gap-0.5">
        <div role="row" className="grid grid-cols-[2rem_repeat(7,minmax(0,1fr))] pb-1">
          <span role="columnheader" className="text-center text-xs font-medium text-muted-foreground">
            {t('scheduleToolbar.weekColumn')}
          </span>
          {weekdayHeaders.map((day) => (
            <span key={day.long} role="columnheader" className="text-center text-xs font-medium text-muted-foreground">
              <abbr title={day.long} className="no-underline">{day.short}</abbr>
            </span>
          ))}
        </div>

        {rows.map((row) => {
          const isShown = sameIsoWeek(row.monday, displayedWeekStart);
          const rowPending = pending?.key === dateKey(row.monday);
          return (
            <div
              key={dateKey(row.monday)}
              role="row"
              className={cn(
                'group/row grid grid-cols-[2rem_repeat(7,minmax(0,1fr))] items-center rounded-lg transition-[background-color] duration-100',
                isShown ? 'bg-primary/10' : 'hover:bg-muted',
              )}
            >
              <span role="rowheader" className="flex justify-center">
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => pick(row.monday)}
                  aria-label={t('scheduleToolbar.goToWeek', { week: row.week })}
                  title={t('scheduleToolbar.goToWeek', { week: row.week })}
                  className={cn(
                    'inline-flex h-8 w-7 items-center justify-center rounded-md text-xs tabular-nums transition-[color] duration-100',
                    isShown ? 'font-semibold text-primary' : 'text-muted-foreground group-hover/row:text-foreground',
                  )}
                >
                  {rowPending ? <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : row.week}
                </button>
              </span>
              {row.days.map((cell) => {
                const focused = dateKey(focusDate) === cell.key;
                const labelParts = [dayLabel(cell.date), t('scheduleToolbar.goToWeek', { week: row.week })];
                if (cell.isToday) labelParts.push(t('scheduleToolbar.todayMarker'));
                if (isShown) labelParts.push(t('scheduleToolbar.shownWeek'));
                return (
                  <span key={cell.key} role="gridcell" aria-selected={isShown || undefined} className="flex justify-center">
                    <button
                      ref={(el) => {
                        if (el) cellRefs.current.set(cell.key, el);
                        else cellRefs.current.delete(cell.key);
                      }}
                      type="button"
                      tabIndex={focused ? 0 : -1}
                      onClick={() => pick(cell.date)}
                      onFocus={() => { if (!focused) setFocusDate(cell.date); }}
                      aria-label={labelParts.join(', ')}
                      aria-current={cell.isToday ? 'date' : undefined}
                      disabled={!!pending && !rowPending}
                      className={cn(
                        'inline-flex size-8 items-center justify-center rounded-md text-sm tabular-nums transition-[color,background-color,box-shadow] duration-100',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        cell.inMonth ? 'text-popover-foreground' : 'text-muted-foreground',
                        cell.isToday && 'font-semibold text-primary ring-1 ring-inset ring-primary',
                        !isShown && 'hover:bg-background',
                        isShown && 'font-medium',
                        pending && !rowPending && 'opacity-50',
                      )}
                    >
                      {cell.day}
                    </button>
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2">
        <span className="min-w-0 text-xs text-muted-foreground" role="status">
          {pending ? t('scheduleToolbar.opening', { week: pending.week }) : t('scheduleToolbar.jumpHint')}
        </span>
        <button
          type="button"
          onClick={goToday}
          disabled={!!pending}
          className={cn(
            'inline-flex shrink-0 items-center rounded-md border border-border px-2.5 py-1 text-sm font-medium transition-[color,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
            todayInView ? 'text-muted-foreground hover:bg-muted' : 'text-foreground hover:bg-muted',
          )}
        >
          {t('scheduleToolbar.today')}
        </button>
      </div>
    </div>
  );
}
