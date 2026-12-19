import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { getHoldHue } from '@/lib/hold-mapping';
import { elapsedPercent, type CountdownState } from '@/lib/countdown-state';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { fmtCountdown, fmtClock } from '@/lib/countdown-format';

/**
 * Fullscreen countdown (feedback a5d5f93b). Rendered by `ScheduleCountdown`
 * into a host element on <body>; the host is put into browser fullscreen
 * (Fullscreen API, no permission) and falls back to a fixed overlay when the
 * browser refuses. It re-renders from the parent's 1 s tick and never fetches.
 */
export function CountdownFullscreen({
  state,
  subjectColors,
  showPercent,
  reducedMotion = false,
  onClose,
}: {
  state: CountdownState;
  subjectColors: boolean;
  showPercent: boolean;
  /** `prefers-reduced-motion: reduce` (live, from the widget): no animated bar. */
  reducedMotion?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeRef.current?.focus(); }, []);

  const hueOf = (holdCode?: string) => (holdCode && subjectColors ? getHoldHue(holdCode) : 265);

  let body: React.ReactNode;
  if (state.type === 'in-class') {
    const [primary, ...others] = state.lessons;
    const pct = elapsedPercent(primary);
    body = (
      <div className="flex w-full max-w-5xl flex-col items-center gap-6" style={{ '--cd-hue': hueOf(primary.holdCode) } as React.CSSProperties}>
        <div className="il-cd-subject max-w-full truncate text-center text-[clamp(1.5rem,4vw,3rem)] font-semibold">{primary.label}</div>
        <div className="il-cd-time text-center text-[clamp(5rem,22vw,18rem)] font-bold leading-none tabular-nums tracking-tight" role="timer" aria-live="off">
          {fmtCountdown(primary.remaining)}
        </div>
        <div className="h-2 w-full max-w-3xl overflow-hidden rounded-full bg-border">
          <div className={cn('il-cd-bar h-full rounded-full', reducedMotion ? 'transition-none' : 'transition-[width] duration-1000 ease-linear')} style={{ width: `${((primary.elapsed / primary.total) * 100).toFixed(2)}%` }} />
        </div>
        <div className="text-[clamp(1rem,2vw,1.5rem)] tabular-nums text-muted-foreground">
          {t('scheduleCountdown.endsAt', { time: fmtClock(primary.end) })}
          {showPercent && <> · {t('scheduleCountdown.percentElapsed', { pct })}</>}
        </div>
        {others.length > 0 && (
          <div className="mt-4 flex w-full max-w-3xl flex-col gap-3 border-t border-dashed border-border pt-5">
            {others.map((l) => (
              <div key={`${l.label}-${l.start}-${l.end}`} className="flex items-baseline justify-between gap-4 text-[clamp(1rem,2.2vw,1.75rem)]" style={{ '--cd-hue': hueOf(l.holdCode) } as React.CSSProperties}>
                <span className="il-cd-subject min-w-0 truncate font-semibold">{l.label}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {showPercent && <span className="mr-3 text-[0.75em]">{t('scheduleCountdown.percentElapsed', { pct: elapsedPercent(l) })}</span>}
                  <span className="il-cd-time font-bold">{fmtCountdown(l.remaining)}</span>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  } else if (state.type === 'break' || state.type === 'before-school') {
    body = (
      <div className="flex w-full max-w-5xl flex-col items-center gap-6" style={{ '--cd-hue': hueOf(state.holdCode) } as React.CSSProperties}>
        <div className="text-center text-[clamp(1.25rem,3vw,2.25rem)] font-semibold text-muted-foreground">
          {state.type === 'break' ? t('scheduleCountdown.pause') : t('scheduleCountdown.untilFirst')}
        </div>
        <div className="il-cd-time text-center text-[clamp(5rem,22vw,18rem)] font-bold leading-none tabular-nums tracking-tight" role="timer" aria-live="off">
          {fmtCountdown(state.remaining)}
        </div>
        <div className="text-[clamp(1rem,2.2vw,1.75rem)] text-muted-foreground">
          <span className="il-cd-subject font-semibold">{state.label}</span> {t('scheduleCountdown.startingAt', { time: fmtClock(state.start) })}
        </div>
      </div>
    );
  } else {
    body = (
      <div className="text-center text-[clamp(2rem,6vw,5rem)] font-semibold text-foreground">
        {t('scheduleCountdown.afterSchool.dayOver')}
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('scheduleCountdown.fullscreen')}
      data-reduced-motion={reducedMotion ? '' : undefined}
      className={cn(
        'fixed inset-0 z-[10001] flex flex-col items-center justify-center bg-background px-6 font-sans text-foreground',
      )}
    >
      <button
        ref={closeRef}
        type="button"
        onClick={onClose}
        className="absolute right-4 top-4 inline-flex size-10 items-center justify-center rounded-full text-muted-foreground transition-colors motion-reduce:transition-none hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={t('scheduleCountdown.exitFullscreen')}
        title={t('scheduleCountdown.exitFullscreen')}
      >
        <X className="size-5" />
      </button>
      {body}
      <div className="absolute bottom-4 text-xs text-muted-foreground">{t('scheduleCountdown.escToClose')}</div>
    </div>
  );
}
