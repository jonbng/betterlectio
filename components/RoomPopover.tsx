import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useTranslation, formatLocaleDate } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { formatClock } from '@/lib/schedule-free-time';
import { formatLectioWeekParam } from '@/lib/iso-week';
import { getScheduleUrl } from '@/lib/findskema-storage';
import { fetchRoomWeek, getCachedRoomWeek, type RoomDays } from '@/lib/lokaler-occupancy';
import { mergeBookings, roomStatusAt, stepSchoolDay, stripWindow, type Booking, type RoomStatus } from '@/lib/room-day';
import { DayStrip } from './DayStrip';

export interface RoomPopoverRoom {
  id: string;
  shortName: string;
  name: string;
}

interface RoomPopoverProps {
  schoolId: string;
  room: RoomPopoverRoom;
  /** The element that opened the popover; it gets focus back on close. */
  anchor: HTMLElement;
  /** Minute shown as "status at" for today (the page's time picker). */
  at: number;
  onClose: () => void;
}

type DayState =
  | { kind: 'loading' }
  | { kind: 'ready'; bookings: Booking[] }
  | { kind: 'unavailable' };

function isoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

const PANEL_WIDTH = 352;

/** "Ledig til 11:30" / "Ledig resten af dagen" / "Optaget til 12:05", coloured like the badges. */
export function RoomStatusText({ status, className }: { status: RoomStatus; className?: string }) {
  const { t } = useTranslation();
  const busy = status.kind === 'busy';
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-sm font-medium tabular-nums',
        busy ? 'text-orange-700 dark:text-orange-300' : 'text-emerald-700 dark:text-emerald-300',
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', busy ? 'bg-orange-500' : 'bg-emerald-500')} />
      {status.kind === 'busy'
        ? t('lokalerPage.busyUntil', { time: formatClock(status.until) })
        : status.kind === 'free'
          ? t('lokalerPage.freeUntil', { time: formatClock(status.until) })
          : t('lokalerPage.freeRest')}
    </span>
  );
}

/**
 * One room's day, opened from the room code on the Lokaler page: status,
 * the day strip, the bookings, ← → between school days. Weeks come from the
 * same session cache as the list; another week is one user-lane GET.
 */
export function RoomPopover({ schoolId, room, anchor, at, onClose }: RoomPopoverProps) {
  const { t, locale } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);
  // Starts on today, like the list; ← → step between school days.
  const [day, setDay] = useState<Date>(startOfToday);
  const [state, setState] = useState<DayState>({ kind: 'loading' });
  const [position, setPosition] = useState<{ top: number; left: number; maxHeight: number } | null>(null);

  const todayIso = isoDate(startOfToday());
  const dayIso = isoDate(day);
  const isToday = dayIso === todayIso;

  // Load the week holding `day` (cached → instant).
  useEffect(() => {
    let cancelled = false;
    const cached: RoomDays | null = getCachedRoomWeek(schoolId, room.id, day);
    if (cached) {
      setState({ kind: 'ready', bookings: cached[dayIso] ?? [] });
      return;
    }
    setState({ kind: 'loading' });
    fetchRoomWeek(schoolId, room.id, day, { lane: 'user' }).then((result) => {
      if (cancelled) return;
      setState(result.kind === 'ok' ? { kind: 'ready', bookings: result.days[dayIso] ?? [] } : { kind: 'unavailable' });
    });
    return () => { cancelled = true; };
  }, [schoolId, room.id, dayIso]);

  // Anchor below (or above) the room code, kept inside the viewport.
  useLayoutEffect(() => {
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(PANEL_WIDTH, window.innerWidth - 16);
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const panelHeight = panelRef.current?.offsetHeight ?? 320;
      if (below >= Math.min(panelHeight, 320) || below >= above) {
        setPosition({ top: rect.bottom + 6, left, maxHeight: Math.max(200, below) });
      } else {
        setPosition({ top: Math.max(8, rect.top - 6 - Math.min(panelHeight, above)), left, maxHeight: Math.max(200, above) });
      }
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor, state.kind]);

  // Click-outside closes. Focus moves into the panel and back on close.
  useEffect(() => {
    panelRef.current?.focus();
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (panelRef.current?.contains(target) || anchor.contains(target))) return;
      onClose();
    };
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      if (anchor.isConnected) anchor.focus();
    };
  }, [anchor, onClose]);

  // Esc and ←/→ while focus is in the panel (handled on the panel itself, so
  // page-level shortcut handlers never see them).
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      setDay((d) => stepSchoolDay(d, event.key === 'ArrowLeft' ? -1 : 1));
    }
  };

  const bookings = state.kind === 'ready' ? state.bookings : [];
  const stretches = useMemo(() => mergeBookings(bookings), [bookings]);
  const statusAt = isToday ? at : null;
  const status = statusAt === null ? null : roomStatusAt(stretches, statusAt);
  const markerAt = isToday ? at : null;
  const roomLabel = room.shortName;

  const dayLabel = isToday
    ? t('lokalerPage.popoverToday')
    : formatLocaleDate(day, { weekday: 'long', day: 'numeric', month: 'short' }, locale);
  const scheduleHref = (() => {
    const base = getScheduleUrl(`L${room.id}`, schoolId, { name: `${room.shortName} ${room.name}`.trim() });
    const url = new URL(base, window.location.origin);
    url.searchParams.set('week', formatLectioWeekParam(day));
    return `${url.pathname}${url.search}`;
  })();
  const sorted = bookings.slice().sort((a, b) => a.start - b.start || a.end - b.end);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-label={t('lokalerPage.showDay', { room: roomLabel })}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="fixed z-50 flex flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-[0_12px_32px_oklch(0_0_0/0.18)] outline-none"
      style={{
        top: position?.top ?? -9999,
        left: position?.left ?? -9999,
        width: `min(${PANEL_WIDTH}px, calc(100vw - 16px))`,
        maxHeight: position?.maxHeight ?? 420,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      <div className="flex items-start justify-between gap-3 px-4 pt-3.5">
        <div className="min-w-0">
          <div className="text-base font-semibold text-foreground truncate">{room.shortName}</div>
          {room.name && <div className="text-sm text-muted-foreground truncate">{room.name}</div>}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="-mr-1.5 -mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground cursor-pointer"
          aria-label={t('lokalerPage.close')}
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="mt-3 flex items-center gap-1 px-3">
        <button
          type="button"
          onClick={() => setDay((d) => stepSchoolDay(d, -1))}
          className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground cursor-pointer"
          aria-label={t('lokalerPage.prevDay')}
        >
          <ChevronLeft className="size-4" />
        </button>
        <button
          type="button"
          onClick={() => setDay(startOfToday())}
          disabled={isToday}
          className={cn(
            'flex-1 rounded-lg px-2 py-1 text-sm font-medium first-letter:uppercase transition-colors duration-150',
            isToday ? 'text-foreground cursor-default' : 'text-foreground hover:bg-accent cursor-pointer',
          )}
          title={isToday ? undefined : t('lokalerPage.popoverToday')}
          aria-live="polite"
        >
          {dayLabel}
        </button>
        <button
          type="button"
          onClick={() => setDay((d) => stepSchoolDay(d, 1))}
          className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground cursor-pointer"
          aria-label={t('lokalerPage.nextDay')}
        >
          <ChevronRight className="size-4" />
        </button>
      </div>

      <div className="px-4 pb-3 pt-3">
        {state.kind === 'loading' && (
          <div className="space-y-3" aria-busy="true">
            <div className="h-4 w-32 rounded bg-muted animate-pulse" />
            <div className="h-3 w-full rounded-full bg-muted animate-pulse" />
            <span className="sr-only">{t('lokalerPage.dayLoading')}</span>
          </div>
        )}
        {state.kind === 'unavailable' && (
          <p className="text-sm text-muted-foreground">{t('lokalerPage.dayUnavailable')}</p>
        )}
        {state.kind === 'ready' && (
          <>
            {status && (
              <div className="mb-2.5">
                <RoomStatusText status={status} />
              </div>
            )}
            <DayStrip
              size="large"
              stretches={stretches}
              at={markerAt}
              label={t('lokalerPage.stripLabel', { room: roomLabel, from: formatClock(stripWindow(stretches).start), to: formatClock(stripWindow(stretches).end) })}
              describe={(s) => `${formatClock(s.start)}–${formatClock(s.end)}`}
            />
          </>
        )}
      </div>

      {state.kind === 'ready' && (
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-border/60">
          {sorted.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">{t('lokalerPage.noBookings')}</p>
          ) : (
            <ul className="divide-y divide-border/50">
              {sorted.map((booking, i) => (
                <li key={`${booking.start}-${i}`} className="flex items-baseline gap-3 px-4 py-2">
                  <span className={cn('shrink-0 text-xs tabular-nums text-muted-foreground', booking.cancelled && 'line-through')}>
                    {formatClock(booking.start)}–{formatClock(booking.end)}
                  </span>
                  <span className={cn('min-w-0 flex-1 truncate text-sm text-foreground', booking.cancelled && 'text-muted-foreground line-through')}>
                    {booking.title}
                    {booking.teacher && <span className="text-muted-foreground"> · {booking.teacher}</span>}
                  </span>
                  {booking.cancelled && (
                    <span className="shrink-0 text-xs font-medium text-muted-foreground">{t('lokalerPage.bookingCancelled')}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="border-t border-border/60 px-2 py-1.5">
        <a
          href={scheduleHref}
          className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-medium text-primary no-underline transition-colors duration-150 hover:bg-accent"
        >
          <CalendarDays className="size-4" aria-hidden="true" />
          {t('lokalerPage.openSchedule')}
        </a>
      </div>
    </div>
  );
}
