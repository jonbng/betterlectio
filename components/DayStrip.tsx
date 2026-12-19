import { cn } from '@/lib/utils';
import { formatClock } from '@/lib/schedule-free-time';
import {
  hourTicks,
  markerPercent,
  stripSegments,
  stripWindow,
  type BusyStretch,
  type StripWindow,
} from '@/lib/room-day';

export interface DayStripProps {
  /** Busy time (see mergeBookings). */
  stretches: readonly BusyStretch[];
  /** Minute of the now/chosen-time marker; null hides it. */
  at: number | null;
  /** Accessible summary of the whole strip. */
  label: string;
  /** `thin` in list rows and cards, `large` (hour labels) in the popover. */
  size?: 'thin' | 'large';
  /** Segment colour: rooms are "booked" (orange), people are "in class" (primary). */
  tone?: 'busy' | 'lesson';
  /** Hover text per stretch. */
  describe?: (stretch: BusyStretch) => string;
  window?: StripWindow;
  className?: string;
}

/**
 * Thin 08–17 bar of a day: busy stretches as segments, plus a marker at the
 * current (or chosen) time. Shared by the Lokaler rows, the room popover and
 * the person card's "lige nu" line.
 */
export function DayStrip({
  stretches,
  at,
  label,
  size = 'thin',
  tone = 'busy',
  describe,
  window: fixedWindow,
  className,
}: DayStripProps) {
  const window = fixedWindow ?? stripWindow(stretches);
  const segments = stripSegments(stretches, window);
  const marker = at === null ? null : markerPercent(at, window);
  const large = size === 'large';
  const ticks = large ? hourTicks(window) : [];

  return (
    <div className={cn('w-full', className)} role="img" aria-label={label}>
      <div
        className={cn(
          'relative w-full rounded-full bg-muted',
          large ? 'h-3' : 'h-1.5',
        )}
      >
        {ticks.map((tick) => (
          <span
            key={tick}
            aria-hidden="true"
            className="absolute inset-y-0 w-px bg-background/70"
            style={{ left: `${markerPercent(tick, window)}%` }}
          />
        ))}
        {segments.map((segment, i) => (
          <span
            key={`${segment.start}-${i}`}
            title={describe ? describe(stretches.find((s) => s.start === segment.start) ?? stretches[i]) : `${formatClock(segment.start)}–${formatClock(segment.end)}`}
            className={cn(
              'absolute inset-y-0 rounded-full',
              tone === 'busy'
                ? 'bg-orange-500/75 dark:bg-orange-400/70'
                : 'bg-primary/70',
            )}
            style={{ left: `${segment.left}%`, width: `max(${segment.width}%, 3px)` }}
          />
        ))}
        {marker !== null && (
          <span
            aria-hidden="true"
            className={cn(
              'absolute -translate-x-1/2 rounded-full bg-foreground ring-2 ring-card',
              large ? '-inset-y-1 w-[3px]' : '-inset-y-[3px] w-[2px]',
            )}
            style={{ left: `${marker}%` }}
          />
        )}
      </div>
      {large && (
        <div className="relative mt-1.5 h-4 text-xs tabular-nums text-muted-foreground" aria-hidden="true">
          {[window.start, ...ticks.filter((tick) => (tick - window.start) % 120 === 0 && window.end - tick >= 90), window.end].map((tick, i, all) => (
            <span
              key={`${tick}-${i}`}
              className={cn(
                'absolute',
                i === 0 ? 'left-0' : i === all.length - 1 ? 'right-0' : '-translate-x-1/2',
              )}
              style={i === 0 || i === all.length - 1 ? undefined : { left: `${markerPercent(tick, window)}%` }}
            >
              {formatClock(tick).slice(0, 2)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
