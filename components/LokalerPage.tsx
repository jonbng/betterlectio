import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import { AlertCircle, CalendarDays, Clock, DoorOpen, RefreshCw } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { getScheduleUrl } from '@/lib/findskema-storage';
import {
  clearRoomWeekCache,
  fetchLokalerOccupancy,
  fetchRoomWeek,
  getCachedLokalerOccupancy,
  getCachedRoomWeek,
  isRoomDayOff,
  LOKALER_FRESH_MS,
  type RoomWithOccupancy,
} from '@/lib/lokaler-occupancy';
import { formatClock } from '@/lib/schedule-free-time';
import {
  freeLongestRank,
  mergeBookings,
  stripWindow,
  minutesOfDay,
  roomStatusAt,
  timeOptions,
  type Booking,
  type BusyStretch,
  type RoomStatus,
} from '@/lib/room-day';
import { DayStrip } from './DayStrip';
import { RoomPopover, RoomStatusText } from './RoomPopover';

type OccupancyFilter = 'all' | 'free' | 'busy' | 'unknown';
type SortMode = 'name' | 'free-longest';
type TimeChoice = 'now' | number;

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; rooms: RoomWithOccupancy[]; refreshing: boolean };

/** Today's bookings of one room, or why we have none. Missing = not loaded yet. */
type RoomDayEntry =
  | { kind: 'ready'; stretches: BusyStretch[] }
  | { kind: 'unavailable' };

interface LoaderProgress {
  done: number;
  total: number;
  stopped: boolean;
}

/** What a row shows, from the best source we have. */
type RowStatus =
  | { source: 'day'; status: RoomStatus; stretches: BusyStretch[] }
  | { source: 'live'; inUse: boolean }
  | { source: 'pending' }
  | { source: 'unknown' };

interface LokalerPageProps {
  schoolId: string;
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

const ROOM_COLLATOR = new Intl.Collator('da', { numeric: true, sensitivity: 'base' });
/** Consecutive failed room fetches before the loader gives up for this visit. */
const MAX_FAILURES_IN_A_ROW = 4;

/** Wait until the tab is visible again (no Lectio traffic for a hidden tab). */
function whenVisible(): Promise<void> {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return Promise.resolve();
  return new Promise((resolve) => {
    const onChange = () => {
      if (document.visibilityState === 'hidden') return;
      document.removeEventListener('visibilitychange', onChange);
      resolve();
    };
    document.addEventListener('visibilitychange', onChange);
  });
}

export function LokalerPage({ schoolId }: LokalerPageProps) {
  const { t } = useTranslation();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [filter, setFilter] = useState<OccupancyFilter>('free');
  const [sort, setSort] = useState<SortMode>('name');
  const [time, setTime] = useState<TimeChoice>('now');
  const [nowMinute, setNowMinute] = useState(() => minutesOfDay(new Date()));
  const [reloadKey, setReloadKey] = useState(0);
  const [roomDays, setRoomDays] = useState<Map<string, RoomDayEntry>>(() => new Map());
  const [progress, setProgress] = useState<LoaderProgress | null>(null);
  const [popover, setPopover] = useState<{ room: RoomWithOccupancy; anchor: HTMLElement } | null>(null);
  const dayOff = useMemo(() => isRoomDayOff(), []);

  // The "Nu" marker and statuses follow the clock.
  useEffect(() => {
    const id = window.setInterval(() => setNowMinute(minutesOfDay(new Date())), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const at = time === 'now' ? nowMinute : time;

  useEffect(() => {
    let cancelled = false;

    const cached = getCachedLokalerOccupancy(schoolId);
    const fresh = cached && Date.now() - cached.fetchedAt < LOKALER_FRESH_MS;

    if (cached) {
      setState({ kind: 'ready', rooms: cached.value, refreshing: !fresh });
    } else {
      setState({ kind: 'loading' });
    }

    // A click on Refresh must bypass the freshness window.
    if (fresh && reloadKey === 0) return () => { cancelled = true; };

    (async () => {
      try {
        const rooms = await fetchLokalerOccupancy(schoolId);
        if (cancelled) return;
        setState({ kind: 'ready', rooms, refreshing: false });
      } catch (err) {
        if (cancelled) return;
        if (cached) {
          setState({ kind: 'ready', rooms: cached.value, refreshing: false });
        } else {
          setState({
            kind: 'error',
            message: err instanceof Error ? err.message : t('lokalerPage.fetchError'),
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [schoolId, reloadKey]);

  // Room weeks: cached ones at once, the rest one at a time on the
  // background lane, in the order the list shows them.
  const roomIdsKey = state.kind === 'ready'
    ? state.rooms.map((room) => room.id).join(',')
    : '';
  useEffect(() => {
    if (dayOff || state.kind !== 'ready') return;
    let cancelled = false;
    const today = new Date();
    const iso = todayIso();
    const ordered = state.rooms
      .slice()
      .sort((a, b) => ROOM_COLLATOR.compare(a.shortName, b.shortName));
    const entries = new Map<string, RoomDayEntry>();
    const toEntry = (bookings: Booking[] | undefined): RoomDayEntry => ({ kind: 'ready', stretches: mergeBookings(bookings ?? []) });
    for (const room of ordered) {
      const cached = getCachedRoomWeek(schoolId, room.id, today);
      if (cached) entries.set(room.id, toEntry(cached[iso]));
    }
    setRoomDays(new Map(entries));
    const missing = ordered.filter((room) => !entries.has(room.id));
    setProgress(missing.length ? { done: ordered.length - missing.length, total: ordered.length, stopped: false } : null);
    if (missing.length === 0) return;

    (async () => {
      let failures = 0;
      for (const room of missing) {
        await whenVisible();
        if (cancelled) return;
        const result = await fetchRoomWeek(schoolId, room.id, today, { lane: 'background' });
        if (cancelled) return;
        if (result.kind === 'paused' || result.kind === 'other-year') {
          setProgress((p) => (p ? { ...p, stopped: true } : p));
          return;
        }
        failures = result.kind === 'ok' ? 0 : failures + 1;
        entries.set(room.id, result.kind === 'ok' ? toEntry(result.days[iso]) : { kind: 'unavailable' });
        setRoomDays(new Map(entries));
        if (failures >= MAX_FAILURES_IN_A_ROW) {
          setProgress((p) => (p ? { ...p, done: entries.size, stopped: true } : p));
          return;
        }
        setProgress({ done: entries.size, total: ordered.length, stopped: false });
      }
      if (!cancelled) setProgress(null);
    })();

    return () => {
      cancelled = true;
    };
  }, [schoolId, roomIdsKey, reloadKey, dayOff]);

  const rowStatus = useCallback((room: RoomWithOccupancy): RowStatus => {
    const entry = roomDays.get(room.id);
    if (entry?.kind === 'ready') {
      return { source: 'day', status: roomStatusAt(entry.stretches, at), stretches: entry.stretches };
    }
    if (time === 'now' && room.inUse !== null) return { source: 'live', inUse: room.inUse };
    if (!entry && !dayOff && progress && !progress.stopped) return { source: 'pending' };
    return { source: 'unknown' };
  }, [roomDays, at, time, dayOff, progress]);

  const statuses = useMemo(() => {
    const map = new Map<string, RowStatus>();
    if (state.kind === 'ready') for (const room of state.rooms) map.set(room.id, rowStatus(room));
    return map;
  }, [state, rowStatus]);

  const bucket = (status: RowStatus | undefined): 'free' | 'busy' | 'pending' | 'unknown' => {
    if (!status) return 'unknown';
    if (status.source === 'day') return status.status.kind === 'busy' ? 'busy' : 'free';
    if (status.source === 'live') return status.inUse ? 'busy' : 'free';
    return status.source;
  };

  const counts = useMemo(() => {
    const out = { all: 0, free: 0, busy: 0, unknown: 0 };
    if (state.kind !== 'ready') return out;
    out.all = state.rooms.length;
    for (const room of state.rooms) {
      const b = bucket(statuses.get(room.id));
      if (b === 'free') out.free++;
      else if (b === 'busy') out.busy++;
      else if (b === 'unknown') out.unknown++;
    }
    return out;
  }, [state, statuses]);

  const visibleRooms = useMemo(() => {
    if (state.kind !== 'ready') return [];
    const filtered = state.rooms.filter((room) => {
      const b = bucket(statuses.get(room.id));
      if (filter === 'all') return true;
      // Rooms whose day is still loading stay in the list until we know.
      if (b === 'pending') return filter === 'free' || filter === 'busy';
      return b === filter;
    });
    const rank = (room: RoomWithOccupancy) => {
      const b = bucket(statuses.get(room.id));
      return b === 'free' ? 0 : b === 'busy' ? 1 : b === 'pending' ? 2 : 3;
    };
    const freeScore = (room: RoomWithOccupancy) => {
      const status = statuses.get(room.id);
      // Free for the rest of the day ranks first; Infinity is capped so the maths stays finite.
      if (status?.source === 'day') return Math.min(freeLongestRank(status.status, at), 1e6);
      if (status?.source === 'live') return status.inUse ? -2e6 : 0;
      return -3e6;
    };
    return filtered.slice().sort((a, b) => {
      if (sort === 'free-longest') {
        const diff = freeScore(b) - freeScore(a);
        if (diff !== 0) return diff;
      } else if (rank(a) !== rank(b)) {
        return rank(a) - rank(b);
      }
      return ROOM_COLLATOR.compare(a.shortName, b.shortName);
    });
  }, [state, statuses, filter, sort, at]);

  const retry = () => {
    clearRoomWeekCache();
    setState({ kind: 'loading' });
    setReloadKey((k) => k + 1);
  };
  const closePopover = useCallback(() => setPopover(null), []);

  const pickerTimes = useMemo(() => timeOptions(), []);
  // One window for every row, so the strips and markers line up down the list.
  const listWindow = useMemo(
    () => stripWindow(Array.from(roomDays.values()).flatMap((entry) => (entry.kind === 'ready' ? entry.stretches : []))),
    [roomDays],
  );
  const timeLabel = formatClock(at);
  const hasDayData = !dayOff && (roomDays.size > 0 || (progress !== null && !progress.stopped));

  return (
    <div className="mx-auto max-w-3xl px-6 py-6">
      <header className="mb-6 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-foreground">{t('lokalerPage.title')}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t('lokalerPage.subtitle')}
          </p>
        </div>
        <div className="shrink-0 flex items-center gap-2 mt-1">
          {state.kind === 'ready' && state.refreshing && (
            <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <RefreshCw className="size-3.5 animate-spin" />
              <span>{t('lokalerPage.refreshing')}</span>
            </div>
          )}
          {state.kind === 'ready' && !state.refreshing && (
            <button
              type="button"
              onClick={retry}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 bg-card px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent transition-[color,background-color] duration-150 cursor-pointer"
              title={t('lokalerPage.refresh')}
            >
              <RefreshCw className="size-3.5" />
              {t('lokalerPage.refresh')}
            </button>
          )}
        </div>
      </header>

      {state.kind === 'loading' && (
        <div className="space-y-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-14 rounded-xl border border-border/60 bg-card animate-pulse"
            />
          ))}
        </div>
      )}

      {state.kind === 'error' && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 flex items-start gap-3">
          <AlertCircle className="size-5 text-destructive shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <h2 className="font-medium text-foreground">{t('lokalerPage.errorTitle')}</h2>
            <p className="text-sm text-muted-foreground mt-1">{state.message}</p>
            <button
              type="button"
              onClick={retry}
              className="mt-3 inline-flex items-center gap-1.5 text-sm text-primary hover:underline cursor-pointer"
            >
              <RefreshCw className="size-3.5" /> {t('lokalerPage.retry')}
            </button>
          </div>
        </div>
      )}

      {state.kind === 'ready' && (
        <>
          {!dayOff && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <label className="relative inline-flex items-center">
                <span className="sr-only">{t('lokalerPage.timeLabel')}</span>
                <Clock className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" aria-hidden="true" />
                <select
                  value={time === 'now' ? 'now' : String(time)}
                  onChange={(e) => {
                    const value = (e.currentTarget as HTMLSelectElement).value;
                    setTime(value === 'now' ? 'now' : Number(value));
                  }}
                  className="h-8 cursor-pointer appearance-none rounded-lg border border-border/60 bg-card pl-8 pr-7 text-sm font-medium tabular-nums text-foreground transition-colors duration-150 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="now">{t('lokalerPage.timeNow')} ({formatClock(nowMinute)})</option>
                  {pickerTimes.map((minute) => (
                    <option key={minute} value={String(minute)}>{formatClock(minute)}</option>
                  ))}
                </select>
                <span className="pointer-events-none absolute right-2.5 text-xs text-muted-foreground" aria-hidden="true">▾</span>
              </label>

              <div role="radiogroup" aria-label={t('lokalerPage.sortLabel')} className="inline-flex h-8 items-center rounded-lg border border-border/60 bg-card p-0.5">
                {([['name', t('lokalerPage.sortName')], ['free-longest', t('lokalerPage.sortFreeLongest')]] as const).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={sort === mode}
                    onClick={() => setSort(mode)}
                    className={cn(
                      'h-full rounded-md px-2.5 text-sm font-medium transition-[background-color,color] duration-150 cursor-pointer',
                      sort === mode ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {time !== 'now' && (
                <button
                  type="button"
                  onClick={() => setTime('now')}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm text-primary hover:bg-accent/50 transition-colors duration-150 cursor-pointer"
                >
                  {t('lokalerPage.viewingAt', { time: timeLabel })} · {t('lokalerPage.backToNow')}
                </button>
              )}
            </div>
          )}

          <div className="mb-4 flex flex-wrap items-center gap-2">
            <FilterChip
              active={filter === 'all'}
              onClick={() => setFilter('all')}
              label={t('lokalerPage.filterAll')}
              count={counts.all}
            />
            <FilterChip
              active={filter === 'free'}
              onClick={() => setFilter('free')}
              label={t('lokalerPage.filterFree')}
              count={counts.free}
              tone="free"
            />
            <FilterChip
              active={filter === 'busy'}
              onClick={() => setFilter('busy')}
              label={t('lokalerPage.filterBusy')}
              count={counts.busy}
              tone="busy"
            />
            {counts.unknown > 0 && (
              <FilterChip
                active={filter === 'unknown'}
                onClick={() => setFilter('unknown')}
                label={t('lokalerPage.filterUnknown')}
                count={counts.unknown}
              />
            )}
          </div>

          {progress && (
            <div className="mb-3" aria-live="polite">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {!progress.stopped && <RefreshCw className="size-3 animate-spin" aria-hidden="true" />}
                <span>
                  {progress.stopped
                    ? t('lokalerPage.progressStopped', { done: String(progress.done), total: String(progress.total) })
                    : t('lokalerPage.progress', { done: String(progress.done), total: String(progress.total) })}
                </span>
              </div>
              {!progress.stopped && (
                <div className="mt-1.5 h-0.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary/60 transition-[width] duration-300"
                    style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }}
                  />
                </div>
              )}
            </div>
          )}

          {state.rooms.length === 0 ? (
            <div className="rounded-xl border border-border/60 bg-card p-10 text-center">
              <DoorOpen className="size-8 text-muted-foreground mx-auto mb-3 opacity-60" />
              <p className="text-sm text-muted-foreground">{t('lokalerPage.empty')}</p>
            </div>
          ) : visibleRooms.length === 0 ? (
            <div className="rounded-xl border border-border/60 bg-card p-10 text-center">
              <p className="text-sm text-muted-foreground">
                {filter === 'free'
                  ? time === 'now' ? t('lokalerPage.emptyFree') : t('lokalerPage.emptyFreeAt', { time: timeLabel })
                  : filter === 'busy'
                    ? time === 'now' ? t('lokalerPage.emptyBusy') : t('lokalerPage.emptyBusyAt', { time: timeLabel })
                    : filter === 'unknown'
                      ? t('lokalerPage.emptyUnknown')
                      : t('lokalerPage.empty')}
              </p>
            </div>
          ) : (
            <ul className="rounded-xl border border-border/60 bg-card overflow-hidden divide-y divide-border/50">
              {visibleRooms.map((room) => {
                const href = getScheduleUrl(`L${room.id}`, schoolId, {
                  name: `${room.shortName} ${room.name}`.trim(),
                });
                const status = statuses.get(room.id) ?? { source: 'unknown' as const };
                const open = popover?.room.id === room.id;
                return (
                  <li key={room.id} className="group px-4 py-3 transition-colors duration-150 hover:bg-accent/40">
                    <div className="flex items-center justify-between gap-3">
                      {dayOff ? (
                        <a href={href} className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground no-underline hover:underline">
                          {room.shortName}
                          {room.name && <span className="font-normal text-muted-foreground"> · {room.name}</span>}
                        </a>
                      ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          const anchor = e.currentTarget as HTMLElement;
                          setPopover((current) => (current?.room.id === room.id ? null : { room, anchor }));
                        }}
                        aria-haspopup="dialog"
                        aria-expanded={open}
                        title={t('lokalerPage.showDay', { room: room.shortName })}
                        className="min-w-0 flex-1 cursor-pointer rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="block truncate text-sm font-semibold text-foreground">
                          <span className="underline-offset-2 group-hover:underline">{room.shortName}</span>
                          {room.name && (
                            <span className="font-normal text-muted-foreground">
                              {' '}· {room.name}
                            </span>
                          )}
                        </span>
                      </button>
                      )}
                      <div className="flex shrink-0 items-center gap-1.5">
                        <RowStatusCell status={status} />
                        <a
                          href={href}
                          aria-label={t('lokalerPage.openScheduleFor', { room: room.shortName })}
                          title={t('lokalerPage.openSchedule')}
                          className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground"
                        >
                          <CalendarDays className="size-4" />
                        </a>
                      </div>
                    </div>
                    {hasDayData && (
                      status.source === 'day' ? (
                        <DayStrip
                          className="mt-2 pr-10"
                          stretches={status.stretches}
                          at={at}
                          window={listWindow}
                          label={t('lokalerPage.stripLabel', { room: room.shortName, from: formatClock(listWindow.start), to: formatClock(listWindow.end) })}
                        />
                      ) : status.source === 'pending' ? (
                        <div className="mt-2 mr-10 h-1.5 rounded-full bg-muted animate-pulse" aria-hidden="true" />
                      ) : null
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {popover && state.kind === 'ready' && (
        <RoomPopover
          schoolId={schoolId}
          room={popover.room}
          anchor={popover.anchor}
          at={at}
          onClose={closePopover}
        />
      )}
    </div>
  );
}

function RowStatusCell({ status }: { status: RowStatus }) {
  const { t } = useTranslation();
  if (status.source === 'day') return <RoomStatusText status={status.status} className="text-xs sm:text-sm" />;
  if (status.source === 'live') return <OccupancyBadge inUse={status.inUse} />;
  if (status.source === 'pending') {
    return (
      <span className="inline-block h-4 w-24 rounded bg-muted animate-pulse" aria-label={t('lokalerPage.dayLoading')} />
    );
  }
  return <OccupancyBadge inUse={null} />;
}

function FilterChip({
  active,
  onClick,
  label,
  count,
  tone,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
  tone?: 'free' | 'busy';
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-[background-color,border-color,color] duration-150 cursor-pointer',
        active
          ? tone === 'free'
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            : tone === 'busy'
              ? 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300'
              : 'border-border bg-accent text-foreground'
          : 'border-border/60 bg-card text-muted-foreground hover:text-foreground hover:bg-accent/50',
      )}
    >
      {label}
      <span className="tabular-nums text-xs opacity-80">{count}</span>
    </button>
  );
}

function OccupancyBadge({ inUse }: { inUse: boolean | null }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn(
        'shrink-0 inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium',
        inUse === true
          ? 'bg-orange-500/10 text-orange-700 dark:text-orange-300'
          : inUse === false
            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            : 'bg-muted text-muted-foreground',
      )}
    >
      {inUse === true
        ? t('lokalerPage.inUse')
        : inUse === false
          ? t('lokalerPage.free')
          : t('lokalerPage.unknown')}
    </span>
  );
}
