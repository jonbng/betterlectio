import { useEffect, useState, useRef } from 'react';
import { createPortal } from 'preact/compat';
import confetti from '@hiseb/confetti';
import { Maximize2 } from 'lucide-react';
import {
  type CountdownState,
  type RunningLesson,
  elapsedPercent,
  getCountdownState,
  runningLessonKey,
} from '@/lib/countdown-state';
import { fmtClock, fmtCountdown } from '@/lib/countdown-format';
import { keyEventRoot } from '@/lib/key-events';
import { CountdownFullscreen } from './CountdownFullscreen';
import { getHoldHue } from '@/lib/hold-mapping';
import { type ScheduleBlock, getTodaySchedule, getCachedSchedule } from '@/lib/schedule-cache';
import { getSettings } from '@/lib/settings-storage';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/lib/i18n';

const END_SOON_THRESHOLD_SEC = 300;

function endSoonStage(remaining: number): 'none' | 'soft' | 'strong' | 'climax' {
  if (remaining > END_SOON_THRESHOLD_SEC) return 'none';
  if (remaining > 60) return 'soft';
  if (remaining > 10) return 'strong';
  return 'climax';
}

function endSoonIntensity(remaining: number): number {
  if (remaining >= END_SOON_THRESHOLD_SEC) return 0;
  if (remaining <= 0) return 1;
  // Gentle ease — visible earlier than pure quadratic, still accelerates toward zero
  const linear = (END_SOON_THRESHOLD_SEC - remaining) / END_SOON_THRESHOLD_SEC;
  return Math.pow(linear, 1.25);
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function readPrefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.(REDUCED_MOTION_QUERY).matches;
  } catch {
    return false;
  }
}

/**
 * Live `prefers-reduced-motion: reduce`. With it on, the countdown shows a
 * static state: no confetti, no breathing/heartbeat, no animated bar width
 * (the last-minutes colour ramp stays, it carries meaning, not motion).
 */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(readPrefersReducedMotion);
  useEffect(() => {
    let media: MediaQueryList | undefined;
    try {
      media = window.matchMedia?.(REDUCED_MOTION_QUERY);
    } catch {
      media = undefined;
    }
    if (!media) return;
    const update = () => setReduced(media!.matches);
    update();
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', update);
      return () => media!.removeEventListener('change', update);
    }
    // Safari < 14
    media.addListener?.(update);
    return () => media!.removeListener?.(update);
  }, []);
  return reduced;
}

// ── State machine ──────────────────────────────────────────────────────
// Pure logic lives in lib/countdown-state.ts; re-exported for old imports.

export { getCountdownState };
export type { CountdownState };

// ── Friendly "done" messages ─────────────────────────────────────────────
// Message arrays are built inside the component to support translations.

/** Pick a random message that stays stable for the current page session */
function pickMessage(messages: { text: string; emoji: string }[]): { text: string; emoji: string } {
  // Use a session-stable index so it doesn't change on every re-render
  const win = window as typeof window & { __ilCdMsgIdx?: Record<string, number> };
  if (!win.__ilCdMsgIdx) {
    win.__ilCdMsgIdx = {};
  }
  const store = win.__ilCdMsgIdx;
  const key = messages[0].text;
  if (!(key in store)) {
    store[key] = Math.floor(Math.random() * messages.length);
  }
  return messages[store[key]];
}

// ── Helpers ─────────────────────────────────────────────────────────────

const fmt = fmtCountdown;
const fmtTime = fmtClock;
/** Concurrent lessons shown as rows in the sidebar widget. */
const MAX_LESSON_ROWS = 3;

// ── Component ───────────────────────────────────────────────────────────

export function ScheduleCountdown({
  schoolId,
  variant = 'sidebar',
}: {
  schoolId: string;
  variant?: 'sidebar' | 'horizontal';
}) {
  const { t } = useTranslation();
  const [blocks, setBlocks] = useState<ScheduleBlock[]>(() => getCachedSchedule(schoolId) || []);
  const [state, setState] = useState<CountdownState>({ type: 'loading' });
  const [loaded, setLoaded] = useState(false);
  const fetchedRef = useRef(false);
  const widgetRef = useRef<HTMLDivElement>(null);
  /** Lessons running at the previous tick (key -> end minute). */
  const prevRunningRef = useRef<Map<string, number> | null>(null);
  const firedForLessonRef = useRef<Set<string>>(new Set());
  const [fullscreenHost, setFullscreenHost] = useState<HTMLElement | null>(null);
  const settings = getSettings();
  const subjectColorsEnabled = settings.schedule?.subjectColors ?? false;
  const endOfModuleEffectEnabled = settings.schedule?.endOfModuleEffect ?? true;
  const showPercent = settings.schedule?.countdownPercent ?? false;
  const reducedMotion = usePrefersReducedMotion();

  const weekendMessages = [
    { text: t('scheduleCountdown.weekend.goodWeekend'), emoji: '🎉' },
    { text: t('scheduleCountdown.weekend.goodWeekend'), emoji: '☀️' },
    { text: t('scheduleCountdown.weekend.goodWeekend'), emoji: '🥳' },
    { text: t('scheduleCountdown.weekend.enjoyWeekend'), emoji: '✌️' },
    { text: t('scheduleCountdown.weekend.enjoyWeekend'), emoji: '🎊' },
    { text: t('scheduleCountdown.weekend.relaxItsWeekend'), emoji: '😌' },
  ];

  const afterSchoolMessages = [
    { text: t('scheduleCountdown.afterSchool.freeToday'), emoji: '✅' },
    { text: t('scheduleCountdown.afterSchool.doneToday'), emoji: '🙌' },
    { text: t('scheduleCountdown.afterSchool.youMadeIt'), emoji: '💪' },
    { text: t('scheduleCountdown.afterSchool.wellEarned'), emoji: '⭐' },
    { text: t('scheduleCountdown.afterSchool.dayOver'), emoji: '🎒' },
    { text: t('scheduleCountdown.afterSchool.freeRestOfDay'), emoji: '😊' },
  ];

  const noClassesMessages = [
    { text: t('scheduleCountdown.noClasses.noClassesToday'), emoji: '😎' },
    { text: t('scheduleCountdown.noClasses.freeToday'), emoji: '🌟' },
    { text: t('scheduleCountdown.noClasses.noScheduleToday'), emoji: '🛋️' },
    { text: t('scheduleCountdown.noClasses.dayWithoutClasses'), emoji: '✨' },
  ];

  const cancelledMessages = [
    { text: t('scheduleCountdown.cancelled.cancelledModule'), emoji: '🎉' },
    { text: t('scheduleCountdown.cancelled.classCancelled'), emoji: '🥳' },
    { text: t('scheduleCountdown.cancelled.freetimeUnlocked'), emoji: '🔓' },
    { text: t('scheduleCountdown.cancelled.surpriseFreetime'), emoji: '🎁' },
    { text: t('scheduleCountdown.cancelled.bonusBreak'), emoji: '🙌' },
    { text: t('scheduleCountdown.cancelled.cancelledEnjoyIt'), emoji: '😎' },
  ];

  function getDoneMessage(): { text: string; emoji: string } {
    const day = new Date().getDay();
    if (day === 5 || day === 6 || day === 0) return pickMessage(weekendMessages);
    return pickMessage(afterSchoolMessages);
  }

  function getNoClassesMessage(): { text: string; emoji: string } {
    const day = new Date().getDay();
    if (day === 6 || day === 0) return pickMessage(weekendMessages);
    return pickMessage(noClassesMessages);
  }

  useEffect(() => {
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    const cached = getCachedSchedule(schoolId);
    if (cached) { setBlocks(cached); setLoaded(true); return; }
    getTodaySchedule(schoolId)
      .then((b) => { setBlocks(b); setLoaded(true); })
      .catch(() => setLoaded(true));
  }, [schoolId]);

  useEffect(() => {
    if (!loaded) return;
    function tick() {
      const now = new Date();
      setState(getCountdownState(blocks, now.getHours() * 60 + now.getMinutes(), now.getSeconds()));
    }
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [blocks, loaded]);

  // Fire confetti when a running lesson ends (also when an overlapping
  // lesson ends while another one keeps running).
  useEffect(() => {
    if (state.type === 'loading') return;
    const running = state.type === 'in-class' ? state.lessons : [];
    const next = new Map(running.map((l) => [runningLessonKey(l), l.end]));
    const prev = prevRunningRef.current;
    prevRunningRef.current = next;
    if (!prev || !endOfModuleEffectEnabled) return;
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    for (const [key, end] of prev) {
      // Only lessons that really ended, not ones a schedule refresh dropped.
      if (next.has(key) || nowMin < end) continue;
      const fireKey = `${key}::${now.toDateString()}`;
      if (firedForLessonRef.current.has(fireKey)) continue;
      firedForLessonRef.current.add(fireKey);
      fireConfetti();
      break;
    }
  }, [state]);

  // ── Fullscreen (Fullscreen API on a <body> host; overlay fallback) ──
  const fullscreenHostRef = useRef<HTMLElement | null>(null);
  function closeFullscreen() {
    const host = fullscreenHostRef.current;
    if (!host) return;
    fullscreenHostRef.current = null;
    if (document.fullscreenElement === host) void document.exitFullscreen?.().catch(() => {});
    host.remove();
    setFullscreenHost(null);
  }

  function openFullscreen(event: Event) {
    event.preventDefault();
    event.stopPropagation();
    if (fullscreenHostRef.current) return;
    const host = document.createElement('div');
    host.id = 'bl-countdown-fullscreen';
    document.body.appendChild(host);
    fullscreenHostRef.current = host;
    setFullscreenHost(host);
    // Must run inside the click: requestFullscreen needs a user gesture.
    try {
      void host.requestFullscreen?.().catch(() => { /* fixed overlay stays */ });
    } catch { /* fixed overlay stays */ }
  }

  useEffect(() => {
    if (!fullscreenHost) return;
    let entered = false;
    const onChange = () => {
      if (document.fullscreenElement === fullscreenHost) entered = true;
      else if (entered) closeFullscreen();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeFullscreen();
    };
    document.addEventListener('fullscreenchange', onChange);
    const keyRoot = keyEventRoot();
    keyRoot.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      keyRoot.removeEventListener('keydown', onKey);
    };
  }, [fullscreenHost]);

  // Leaving the page/unmounting must not strand a fullscreen host.
  useEffect(() => () => {
    const host = fullscreenHostRef.current;
    if (!host) return;
    fullscreenHostRef.current = null;
    if (document.fullscreenElement === host) void document.exitFullscreen?.().catch(() => {});
    host.remove();
  }, []);

  function fireConfetti() {
    // Checked at fire time too, so a preference changed mid-lesson counts.
    if (readPrefersReducedMotion()) return;
    try {
      const rect = widgetRef.current?.getBoundingClientRect();
      const originX = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
      const originY = rect ? rect.top + rect.height / 2 : window.innerHeight / 3;
      console.log('[BetterLectio] Firing end-of-module confetti at', originX, originY);
      confetti({ position: { x: originX, y: originY }, count: 160, size: 1.2, velocity: 260, fade: false });
      window.setTimeout(() => {
        confetti({ position: { x: originX, y: originY }, count: 80, size: 1, velocity: 200, fade: true });
      }, 250);
    } catch (err) {
      console.error('[BetterLectio] confetti failed:', err);
    }
  }

  // Debug trigger — call window.__blTestConfetti() in devtools to test.
  useEffect(() => {
    const w = window as typeof window & { __blTestConfetti?: () => void };
    w.__blTestConfetti = fireConfetti;
    return () => { delete w.__blTestConfetti; };
  }, []);

  if (state.type === 'loading') return null;

  const portal = fullscreenHost
    ? createPortal(
      <CountdownFullscreen
        state={state}
        subjectColors={subjectColorsEnabled}
        showPercent={showPercent}
        reducedMotion={reducedMotion}
        onClose={closeFullscreen}
      />,
      fullscreenHost,
    )
    : null;

  const fullscreenButton = (
    <button
      type="button"
      onClick={openFullscreen}
      onKeyDown={(e) => e.stopPropagation()}
      className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-60 transition hover:bg-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={t('scheduleCountdown.fullscreen')}
      title={t('scheduleCountdown.fullscreen')}
    >
      <Maximize2 className="size-3" aria-hidden="true" />
    </button>
  );

  const widget = (() => {

  const baseCd = cn(
    "il-schedule-countdown flex flex-col gap-1 rounded-lg border border-border px-2.5 py-1.5 font-sans bg-card",
    variant === 'horizontal' && 'il-cd-horizontal relative h-10 w-full min-w-0 justify-center gap-0 overflow-hidden border-sidebar-border bg-sidebar-accent px-2.5 py-1.5',
  );
  const baseTop = cn("flex items-baseline justify-between gap-1.5", variant === 'horizontal' && 'w-full min-w-0 gap-2');
  const baseBar = cn("h-0.5 rounded-sm overflow-hidden bg-border", variant === 'horizontal' && 'absolute inset-x-0 bottom-0 w-full rounded-none');
  const baseFill = cn("h-full rounded-sm", reducedMotion ? "transition-none" : "transition-[width] duration-1000 ease-linear");
  const interactiveClass = (url?: string) => url
    ? 'cursor-pointer transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
    : undefined;
  const openActivityUrl = (url?: string) => {
    if (!url) return;
    try {
      const parsed = new URL(url, window.location.origin);
      if (/\/lectio\/\d+\/privat_aftale\.aspx$/i.test(parsed.pathname)) {
        window.dispatchEvent(new CustomEvent('betterlectio:openPrivatAftale', { detail: { url } }));
        return;
      }
    } catch { /* fall through to activity modal */ }
    window.dispatchEvent(new CustomEvent('betterlectio:openActivityModal', { detail: { url } }));
  };
  const activityProps = (url: string | undefined, label: string) => url ? {
    role: 'button' as const,
    tabIndex: 0,
    title: label,
    onClick: () => openActivityUrl(url),
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openActivityUrl(url);
      }
    },
  } : {};

  if (state.type === 'no-classes') {
    const msg = getNoClassesMessage();
    return (
      <div className={cn(baseCd, "il-cd-done")}>
        <div className={baseTop}>
          <span className={cn("il-cd-done-text text-base font-medium", variant === 'horizontal' && 'truncate text-[0.8125rem]')}>{msg.text}</span>
          <span className="shrink-0 text-base">{msg.emoji}</span>
        </div>
        <div className={baseBar}><div className={cn(baseFill, "il-cd-done-fill")} style={{ width: '100%' }} /></div>
      </div>
    );
  }

  const hue = ('holdCode' in state && state.holdCode)
    ? (subjectColorsEnabled ? getHoldHue(state.holdCode) : 265)
    : 265;

  if (state.type === 'after-school') {
    const msg = getDoneMessage();
    return (
      <div className={cn(baseCd, "il-cd-done")}>
        <div className={baseTop}>
          <span className={cn("il-cd-done-text text-base font-medium", variant === 'horizontal' && 'truncate text-[0.8125rem]')}>{msg.text}</span>
          <span className="shrink-0 text-base">{msg.emoji}</span>
        </div>
        <div className={baseBar}><div className={cn(baseFill, "il-cd-done-fill")} style={{ width: '100%' }} /></div>
      </div>
    );
  }

  if (state.type === 'cancelled-class') {
    const msg = pickMessage(cancelledMessages);
    const cancelledHue = state.holdCode
      ? (subjectColorsEnabled ? getHoldHue(state.holdCode) : 25)
      : (subjectColorsEnabled ? 265 : 25);
    const nextHue = state.nextHoldCode
      ? (subjectColorsEnabled ? getHoldHue(state.nextHoldCode) : 265)
      : 265;
    return (
      <div
        className={cn(baseCd, "il-cd-cancelled", interactiveClass(state.nextActivityUrl))}
        style={{ '--cd-hue': cancelledHue, opacity: subjectColorsEnabled ? 0.38 : undefined } as React.CSSProperties}
        {...activityProps(state.nextActivityUrl, t('scheduleCountdown.openNextActivity'))}
      >
        <div className={baseTop}>
          <span className={cn("il-cd-cancelled-text text-base font-medium", variant === 'horizontal' && 'truncate text-[0.8125rem]')}>{msg.text}</span>
          <span className="shrink-0 text-base">{msg.emoji}</span>
        </div>
        <div className={cn("text-sm text-muted-foreground", variant === 'horizontal' && 'hidden')}>
          <s className="decoration-destructive">{state.label}</s> — {t('scheduleCountdown.freeFor', { time: fmt(state.remaining) })}
        </div>
        {state.nextLabel && state.nextStart != null && (
          <div className={cn("mt-1 flex items-center gap-1.5 border-t border-dashed border-border pt-1.5 text-sm", variant === 'horizontal' && 'hidden')}>
            <span className="size-1.5 shrink-0 rounded-full il-cd-dot" style={{ '--cd-hue': nextHue } as React.CSSProperties} />
            <span className="min-w-0 flex-1 truncate font-semibold il-cd-subject" style={{ '--cd-hue': nextHue } as React.CSSProperties}>{state.nextLabel}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{t('scheduleCountdown.startingAt', { time: fmtTime(state.nextStart) })}</span>
          </div>
        )}
      </div>
    );
  }

  if (state.type === 'before-school') {
    return (
      <div
        className={cn(baseCd, interactiveClass(state.activityUrl))}
        style={{ '--cd-hue': hue } as React.CSSProperties}
        {...activityProps(state.activityUrl, t('scheduleCountdown.openNextActivity'))}
      >
        <div className={baseTop}>
          <span className={cn("min-w-0 flex-1 truncate text-base font-semibold leading-tight il-cd-subject", variant === 'horizontal' && 'text-[0.8125rem]')}>{state.label}</span>
          <span className={cn("shrink-0 text-lg font-bold tabular-nums tracking-tight text-foreground", variant === 'horizontal' && 'text-[0.925rem]')}>{fmt(state.remaining)}</span>
        </div>
        <div className={cn("flex items-center justify-between gap-1 text-sm text-muted-foreground", variant === 'horizontal' && 'hidden')}>
          <span>{t('scheduleCountdown.startingAt', { time: fmtTime(state.start) })}</span>
          {fullscreenButton}
        </div>
      </div>
    );
  }

  if (state.type === 'break') {
    const nextStart = state.start;
    return (
      <div
        className={cn(baseCd, "border-dashed", interactiveClass(state.activityUrl))}
        style={{ '--cd-hue': hue } as React.CSSProperties}
        {...activityProps(state.activityUrl, t('scheduleCountdown.openNextActivity'))}
      >
        <div className={baseTop}>
          <span className={cn("text-base font-semibold text-muted-foreground", variant === 'horizontal' && 'truncate text-[0.8125rem]')}>{t('scheduleCountdown.pause')}</span>
          <span className={cn("shrink-0 text-lg font-bold tabular-nums tracking-tight text-foreground", variant === 'horizontal' && 'text-[0.925rem]')}>{fmt(state.remaining)}</span>
        </div>
        <div className={cn("flex items-center justify-between gap-1 text-sm text-muted-foreground", variant === 'horizontal' && 'hidden')}>
          <span className="min-w-0 truncate">
            <span className="il-cd-subject font-semibold">{state.label}</span>
            {' '}{t('scheduleCountdown.startingAt', { time: fmtTime(nextStart) })}
          </span>
          {fullscreenButton}
        </div>
      </div>
    );
  }

  // In class: one row per running lesson (overlapping lessons, 27404e21).
  const lessons = state.lessons;
  const primary = lessons[0];
  const rawStage = endOfModuleEffectEnabled ? endSoonStage(primary.remaining) : 'none';
  // The climax heartbeat is pure motion; reduced motion keeps the static tint.
  const stage = reducedMotion && rawStage === 'climax' ? 'strong' : rawStage;
  const intensity = endOfModuleEffectEnabled ? endSoonIntensity(primary.remaining) : 0;
  const endSoon = stage !== 'none';
  const lessonHue = (l: RunningLesson) => (subjectColorsEnabled && l.holdCode ? getHoldHue(l.holdCode) : 265);
  const percentChip = (l: RunningLesson) => showPercent ? (
    <span className={cn("shrink-0 text-xs font-medium tabular-nums text-muted-foreground", variant === 'horizontal' && 'text-[0.6875rem]')}>
      {t('scheduleCountdown.percentElapsed', { pct: elapsedPercent(l) })}
    </span>
  ) : null;

  if (variant === 'horizontal' || lessons.length === 1) {
    const others = lessons.slice(1);
    return (
      <div
        ref={widgetRef}
        className={cn(baseCd, endSoon && "il-cd-endsoon", interactiveClass(primary.activityUrl))}
        data-endsoon-stage={stage}
        data-reduced-motion={reducedMotion ? '' : undefined}
        style={{ '--cd-hue': hue, '--cd-intensity': intensity } as React.CSSProperties}
        {...activityProps(primary.activityUrl, t('scheduleCountdown.openActivity'))}
      >
        <div className={baseTop}>
          <span className={cn("min-w-0 flex-1 truncate text-base font-semibold leading-tight il-cd-subject", variant === 'horizontal' && 'text-[0.8125rem]')}>{primary.label}</span>
          {others.length > 0 && (
            <span
              className="shrink-0 self-center rounded bg-muted px-1 text-[0.6875rem] font-semibold text-muted-foreground"
              title={others.map((l) => `${l.label} ${fmt(l.remaining)}`).join(' · ')}
            >
              +{others.length}
            </span>
          )}
          {percentChip(primary)}
          {variant === 'horizontal' && fullscreenButton}
          <span className={cn("shrink-0 text-lg font-bold tabular-nums tracking-tight il-cd-time", variant === 'horizontal' && 'text-[0.925rem]')}>{fmt(primary.remaining)}</span>
        </div>
        <div className={baseBar}>
          <div className={cn(baseFill, "il-cd-bar")} style={{ width: `${((primary.elapsed / primary.total) * 100).toFixed(1)}%` }} />
        </div>
        <div className={cn("flex items-center justify-between gap-1 text-sm text-muted-foreground", variant === 'horizontal' && 'hidden')}>
          <span>{t('scheduleCountdown.endsAt', { time: fmtTime(primary.end) })}</span>
          {fullscreenButton}
        </div>
      </div>
    );
  }

  const rows = lessons.slice(0, MAX_LESSON_ROWS);
  return (
    <div
      ref={widgetRef}
      className={cn(baseCd, "gap-0", endSoon && "il-cd-endsoon")}
      data-endsoon-stage={stage}
      data-reduced-motion={reducedMotion ? '' : undefined}
      data-lessons={lessons.length}
      style={{ '--cd-hue': hue, '--cd-intensity': intensity } as React.CSSProperties}
    >
      {rows.map((l, idx) => (
        <div
          key={runningLessonKey(l)}
          className={cn(
            "flex flex-col gap-1 rounded-md py-1",
            idx > 0 && "border-t border-dashed border-border",
            interactiveClass(l.activityUrl),
          )}
          style={{ '--cd-hue': lessonHue(l) } as React.CSSProperties}
          {...activityProps(l.activityUrl, t('scheduleCountdown.openActivity'))}
        >
          <div className={baseTop}>
            <span className={cn("min-w-0 flex-1 truncate font-semibold leading-tight il-cd-subject", idx === 0 ? "text-base" : "text-sm")}>{l.label}</span>
            {percentChip(l)}
            <span className={cn("shrink-0 font-bold tabular-nums tracking-tight il-cd-time", idx === 0 ? "text-lg" : "text-base")}>{fmt(l.remaining)}</span>
          </div>
          <div className={baseBar}>
            <div className={cn(baseFill, "il-cd-bar")} style={{ width: `${((l.elapsed / l.total) * 100).toFixed(1)}%` }} />
          </div>
          <div className="text-xs text-muted-foreground">{t('scheduleCountdown.endsAt', { time: fmtTime(l.end) })}</div>
        </div>
      ))}
      <div className="flex items-center justify-between gap-1 pt-0.5 text-xs text-muted-foreground">
        <span>{lessons.length > rows.length ? t('scheduleCountdown.moreLessons', { count: lessons.length - rows.length }) : ''}</span>
        {fullscreenButton}
      </div>
    </div>
  );
  })();

  return <>{widget}{portal}</>;
}
