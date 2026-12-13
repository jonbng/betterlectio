import { useEffect, useState } from 'preact/hooks';
import { CalendarClock } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { getLoggedInUserId } from '@/lib/profile-cache';
import { getSettings } from '@/lib/settings-storage';
import { readNotifySnapshot } from '@/lib/tonight/storage';
import { DAY_SPANS_EVENT, daySpanLookup, daySpansFromSnapshot, readRecordedDaySpans } from '@/lib/day-spans';
import { getHiddenHoldMatcher, HIDDEN_HOLDS_EVENT } from '@/lib/schedule-hidden-holds';
import { formatClock, nextSchoolDay, type DaySpan, type NextSchoolDay } from '@/lib/schedule-free-time';
import { formatNextSchoolDay } from '@/lib/schedule-extras';
import { cn } from '@/lib/utils';

/** Presentational line: "I morgen 08:15–15:30". */
export function NextSchoolDayText({ day, className }: { day: NextSchoolDay; className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn('inline-flex items-center gap-1.5 text-sm text-muted-foreground tabular-nums', className)}
      title={t('scheduleExtras.nextDayTitle', { from: formatClock(day.start), to: formatClock(day.end) })}
    >
      <CalendarClock className="size-3.5 shrink-0" />
      {formatNextSchoolDay(day)}
    </span>
  );
}

/**
 * Forside line, built only from schedule data the extension already has
 * (recorded own-schedule weeks + the notification snapshot). Hidden when the
 * next school day is unknown or the setting is off.
 */
export function NextSchoolDayLine({ schoolId, className }: { schoolId: string; className?: string }) {
  useTranslation(); // re-render on locale change
  const [snapshot, setSnapshot] = useState<Map<string, DaySpan[]> | undefined>(undefined);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const studentId = getLoggedInUserId();
    void readNotifySnapshot()
      .then((snap) => setSnapshot(daySpansFromSnapshot(snap as any, `${schoolId}:${studentId}`)))
      .catch(() => {});
    const bump = () => setTick((n) => n + 1);
    const events = [DAY_SPANS_EVENT, HIDDEN_HOLDS_EVENT, 'betterlectio:scheduleExtrasChanged', 'betterlectio:settings-hydrated'];
    events.forEach((e) => window.addEventListener(e, bump));
    const interval = window.setInterval(bump, 10 * 60 * 1000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, bump));
      window.clearInterval(interval);
    };
  }, [schoolId]);

  void tick;
  if (!(getSettings().schedule.nextDayLine ?? true)) return null;
  const matcher = getHiddenHoldMatcher(schoolId);
  const lookup = daySpanLookup(readRecordedDaySpans(schoolId, getLoggedInUserId()), snapshot);
  const day = nextSchoolDay(lookup, new Date(), (codes) => matcher.allCodesHidden(codes));
  if (!day) return null;
  return <NextSchoolDayText day={day} className={className} />;
}
