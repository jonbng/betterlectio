import { useCallback, useMemo } from 'preact/hooks';
import { Pin, PinOff } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { getLoggedInUserId } from '@/lib/profile-cache';
import { parseLocalISODate, isCountdownExpired } from '@/lib/tonight/dates';
import { assignmentCountdown, assignmentKey, removeCountdown, upsertCountdown } from '@/lib/tonight/model';
import { useCountdowns } from '@/lib/tonight/storage';
import { toLocalISODate } from '@/lib/local-date';

export interface PinnableAssignment {
  title: string;
  url: string;
  hold: string;
  deadline: Date;
  deadlineText?: string;
}

/** One storage subscription per surface (the Opgaver list passes the result down to its rows). */
export function useAssignmentPins(schoolId: string | null) {
  const studentId = useMemo(() => getLoggedInUserId(), []);
  const { items, update } = useCountdowns(schoolId || '0', studentId);
  const pinnedIds = useMemo(() => new Set(items.map((c) => c.id)), [items]);

  const isPinned = useCallback(
    (entry: PinnableAssignment) => pinnedIds.has(assignmentKey(entry.url, entry.title, entry.hold)),
    [pinnedIds],
  );

  const togglePin = useCallback((entry: PinnableAssignment) => {
    if (!schoolId) return;
    const id = assignmentKey(entry.url, entry.title, entry.hold);
    if (pinnedIds.has(id)) update((list) => removeCountdown(list, id));
    else update((list) => upsertCountdown(list, assignmentCountdown(entry, new Date())));
  }, [pinnedIds, schoolId, update]);

  return { isPinned, togglePin };
}

/** Pinning only makes sense until the deadline's day has passed. */
export function canPinAssignment(entry: Pick<PinnableAssignment, 'deadline'>, now = new Date()): boolean {
  if (Number.isNaN(entry.deadline.getTime())) return false;
  const day = parseLocalISODate(toLocalISODate(entry.deadline));
  return day !== null && !isCountdownExpired(now, day);
}

export function PinCountdownButton({
  pinned,
  onToggle,
  variant = 'chip',
  className,
}: {
  pinned: boolean;
  onToggle: () => void;
  variant?: 'chip' | 'row';
  className?: string;
}) {
  const { t } = useTranslation();
  const label = pinned ? t('forside.countdowns.unpin') : t('forside.countdowns.pin');
  return (
    <button
      type="button"
      aria-pressed={pinned}
      aria-label={label}
      title={label}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onToggle(); }}
      className={cn(
        'inline-flex cursor-pointer items-center gap-1.5 rounded-md font-medium transition-[opacity,color,background-color,transform] duration-150 active:scale-[0.96]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        variant === 'chip'
          ? cn(
              'border px-2.5 py-1 text-xs',
              pinned
                ? 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/15'
                : 'border-input bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
            )
          : cn(
              'px-2 py-1 text-xs',
              pinned
                ? 'text-primary hover:bg-primary/10'
                : 'text-muted-foreground/60 opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100',
            ),
        className,
      )}
    >
      {pinned ? <PinOff size={13} /> : <Pin size={13} />}
      {pinned ? t('forside.countdowns.pinned') : t('forside.countdowns.pin')}
    </button>
  );
}
