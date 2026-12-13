import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { ArrowRight, Check, Compass, Crosshair, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from '@/lib/i18n';
import type { TranslationKey } from '@/lib/i18n/types';
import { getCachedProfile } from '@/lib/profile-cache';
import { capture, getDistinctId } from '@/lib/posthog';
import { keyEventRoot } from '@/lib/key-events';
import { cn } from '@/lib/utils';
import {
  HOMEWORK_TOGGLED_EVENT,
  TOUR_ACTION_STEPS,
  TOUR_START_EVENT,
  TOUR_STORAGE_KEY,
  actionStepNumber,
  applyPageVisit,
  completeStep,
  finishTour,
  isHomeworkPath,
  pauseTour,
  readTourState,
  resumeTour,
  skipStep,
  skipTour,
  startTour,
  writeTourState,
  type TourState,
  type TourStepId,
} from '@/lib/onboarding-tour';

const TARGETS: Partial<Record<TourStepId, string>> = {
  schedule: '[data-tour="nav-skema"]',
  homework: '[data-tour="homework-check"]',
  settings: '[data-tour="open-settings"]',
};
/** How long to look for a step's element before falling back to a centred card. */
const TARGET_WAIT_MS: Partial<Record<TourStepId, number>> = { schedule: 1200, homework: 4000, settings: 1200 };
const CARD_WIDTH = 340;
const GAP = 14;
const SPOT_PAD = 6;

function storage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

function schoolBase(): string {
  const schoolId = getCachedProfile()?.schoolId ?? window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1] ?? '';
  return `/lectio/${schoolId}`;
}

function isVisible(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  const check = (el as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility;
  if (typeof check === 'function') return check.call(el);
  return el.offsetParent !== null || getComputedStyle(el).position === 'fixed';
}

function findTarget(step: TourStepId): HTMLElement | null {
  const selector = TARGETS[step];
  if (!selector) return null;
  for (const el of Array.from(document.querySelectorAll(selector))) {
    if (isVisible(el)) return el;
  }
  return null;
}

function otherModalOpen(): boolean {
  return Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).some((el) => !el.closest('[data-bl-tour]'));
}

type Rect = { top: number; left: number; width: number; height: number };
const sameRect = (a: Rect | null, b: Rect | null) =>
  !!a && !!b && Math.abs(a.top - b.top) < 1 && Math.abs(a.left - b.left) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;

function placeCard(target: Rect, cardHeight: number): { top: number; left: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampTop = (top: number) => Math.min(Math.max(16, top), Math.max(16, vh - cardHeight - 16));
  const clampLeft = (left: number) => Math.min(Math.max(16, left), Math.max(16, vw - CARD_WIDTH - 16));
  // Right of the target (sidebar items), then below (top-bar items), then above.
  if (target.left + target.width + GAP + CARD_WIDTH + 16 <= vw) {
    return { top: clampTop(target.top + target.height / 2 - cardHeight / 2), left: target.left + target.width + GAP };
  }
  if (target.top + target.height + GAP + cardHeight + 16 <= vh) {
    return { top: target.top + target.height + GAP, left: clampLeft(target.left + target.width / 2 - CARD_WIDTH / 2) };
  }
  return { top: clampTop(target.top - GAP - cardHeight), left: clampLeft(target.left + target.width / 2 - CARD_WIDTH / 2) };
}

/**
 * Interactive first-run tour: highlight + do. Starts after the onboarding
 * wizard, resumes on every page load until done (Lectio reloads on each
 * navigation), and can be skipped, paused (Esc / "Senere") and resumed or
 * restarted from Settings → Generelt. Missing elements (hidden menu link, no
 * homework) fall back to a card with a button that does the step instead.
 */
export function OnboardingTour({ settingsOpen }: { settingsOpen: boolean }) {
  const { t } = useTranslation();
  const [state, setState] = useState<TourState | null>(() => readTourState(storage()));
  const stateRef = useRef(state);
  stateRef.current = state;
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const [searching, setSearching] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [cardHeight, setCardHeight] = useState(200);
  const [reduced, setReduced] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const commit = useCallback((next: TourState) => {
    const previous = stateRef.current;
    stateRef.current = next;
    writeTourState(storage(), next);
    setState(next);
    if (previous?.status === 'active' && (next.status === 'done' || next.status === 'skipped')) {
      const studentId = getCachedProfile()?.studentId;
      if (studentId) {
        capture('tour_finished', getDistinctId(studentId), {
          outcome: next.status,
          steps_done: next.completed.length,
          last_step: previous.step,
        });
      }
    }
  }, []);

  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(media.matches);
  }, []);

  // This page may prove a step (arriving on the schedule).
  useEffect(() => {
    const current = stateRef.current;
    if (!current) return;
    const next = applyPageVisit(current, new URL(window.location.href), getCachedProfile()?.studentId ?? null);
    if (next !== current) commit(next);
  }, [commit]);

  // Events: start/resume from settings or onboarding, steps done elsewhere, other tabs.
  useEffect(() => {
    const onStart = (event: Event) => {
      const mode = (event as CustomEvent<{ mode?: 'resume' | 'restart' }>).detail?.mode ?? 'restart';
      commit(mode === 'resume' ? resumeTour(stateRef.current) : startTour());
    };
    const onHomework = () => {
      const current = stateRef.current;
      if (current) {
        const next = completeStep(current, 'homework');
        if (next !== current) commit(next);
      }
    };
    const onSettings = () => {
      const current = stateRef.current;
      if (current) {
        const next = completeStep(current, 'settings');
        if (next !== current) commit(next);
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === TOUR_STORAGE_KEY) setState(readTourState(storage()));
    };
    window.addEventListener(TOUR_START_EVENT, onStart);
    window.addEventListener(HOMEWORK_TOGGLED_EVENT, onHomework);
    window.addEventListener('betterlectio:openSettings', onSettings);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(TOUR_START_EVENT, onStart);
      window.removeEventListener(HOMEWORK_TOGGLED_EVENT, onHomework);
      window.removeEventListener('betterlectio:openSettings', onSettings);
      window.removeEventListener('storage', onStorage);
    };
  }, [commit]);

  const active = state?.status === 'active';
  const step = state?.step ?? 'intro';

  // Closing settings on the last card ends the tour.
  const settingsWasOpen = useRef(settingsOpen);
  useEffect(() => {
    if (settingsWasOpen.current && !settingsOpen && stateRef.current?.status === 'active' && stateRef.current.step === 'finish') {
      commit(finishTour(stateRef.current));
    }
    settingsWasOpen.current = settingsOpen;
  }, [settingsOpen, commit]);

  // Find and follow the step's element.
  useEffect(() => {
    setTarget(null);
    setRect(null);
    if (!active) return;
    const selector = TARGETS[step];
    setSearching(!!selector);
    const startedAt = Date.now();
    let scrolled = false;
    const tick = () => {
      setBlocked(otherModalOpen() && !(step === 'finish' && settingsOpen));
      if (!selector) return;
      const el = findTarget(step);
      setTarget((prev) => (prev === el ? prev : el));
      if (el) {
        const r = el.getBoundingClientRect();
        if (!scrolled && (r.top < 0 || r.bottom > window.innerHeight)) {
          scrolled = true;
          el.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
        }
        const next = { top: r.top, left: r.left, width: r.width, height: r.height };
        setRect((prev) => (sameRect(prev, next) ? prev : next));
        setSearching(false);
      } else {
        setRect(null);
        if (Date.now() - startedAt > (TARGET_WAIT_MS[step] ?? 1000)) setSearching(false);
      }
    };
    tick();
    const interval = window.setInterval(tick, 250);
    window.addEventListener('resize', tick);
    window.addEventListener('scroll', tick, true);
    return () => {
      clearInterval(interval);
      window.removeEventListener('resize', tick);
      window.removeEventListener('scroll', tick, true);
    };
  }, [active, step, settingsOpen, reduced]);

  useLayoutEffect(() => {
    const h = cardRef.current?.offsetHeight;
    if (h && Math.abs(h - cardHeight) > 2) setCardHeight(h);
  });

  // Move focus to the new card so screen readers read it (the page stays usable: no trap).
  useEffect(() => {
    if (!active || blocked) return;
    const timer = window.setTimeout(() => headingRef.current?.focus({ preventScroll: true }), 60);
    return () => clearTimeout(timer);
  }, [active, step, blocked, searching]);

  const pause = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    commit(pauseTour(current));
    toast(t('tour.pausedToast'));
  }, [commit, t]);

  useEffect(() => {
    if (!active || blocked) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const current = stateRef.current;
      if (!current) return;
      if (current.step === 'finish') commit(finishTour(current));
      else if (!settingsOpen) pause();
    };
    keyEventRoot().addEventListener('keydown', onKey);
    return () => keyEventRoot().removeEventListener('keydown', onKey);
  }, [active, blocked, settingsOpen, pause, commit]);

  if (!state || !active || blocked) return null;
  if (settingsOpen && step !== 'finish') return null;

  const total = TOUR_ACTION_STEPS.length;
  const number = actionStepNumber(step);
  const celebrate = state.celebrate && state.celebrate !== step;
  const hasTarget = !!target && !!rect;
  const onHomeworkPage = isHomeworkPath(window.location.pathname);

  let title: TranslationKey;
  let body: TranslationKey;
  let primary: { label: string; onClick?: () => void; href?: string } | null = null;
  let showMe = false;
  switch (step) {
    case 'intro':
      title = 'tour.intro.title';
      body = 'tour.intro.body';
      primary = { label: t('tour.intro.start'), onClick: () => commit(completeStep(state, 'intro')) };
      break;
    case 'schedule':
      title = 'tour.schedule.title';
      body = hasTarget || searching ? 'tour.schedule.body' : 'tour.schedule.fallbackBody';
      if (hasTarget) showMe = true;
      else if (!searching) primary = { label: t('tour.schedule.action'), href: `${schoolBase()}/SkemaNy.aspx` };
      break;
    case 'homework':
      title = 'tour.homework.title';
      if (hasTarget) {
        body = 'tour.homework.body';
        showMe = true;
      } else if (searching) {
        body = 'tour.homework.waiting';
      } else if (onHomeworkPage) {
        body = 'tour.homework.emptyBody';
        primary = { label: t('tour.next'), onClick: () => commit(skipStep(state)) };
      } else {
        body = 'tour.homework.goBody';
        primary = { label: t('tour.homework.goAction'), href: `${schoolBase()}/material_lektieoversigt.aspx` };
      }
      break;
    case 'settings':
      title = 'tour.settings.title';
      body = hasTarget || searching ? 'tour.settings.body' : 'tour.settings.fallbackBody';
      if (hasTarget) showMe = true;
      else if (!searching) primary = { label: t('tour.settings.action'), onClick: () => window.dispatchEvent(new CustomEvent('betterlectio:openSettings')) };
      break;
    default:
      title = 'tour.finish.title';
      body = 'tour.finish.body';
      primary = { label: t('tour.done'), onClick: () => commit(finishTour(state)) };
  }

  // Where the card goes: over settings (last step), docked on phones, next to the element, or centred.
  let positionClass: string;
  let cardStyle: Record<string, string> | undefined;
  if (step === 'finish' && settingsOpen) {
    positionClass = 'bottom-6 left-1/2 w-[min(380px,calc(100vw-2rem))] -translate-x-1/2';
  } else if (window.innerWidth < 640) {
    positionClass = 'inset-x-4 bottom-4';
  } else if (hasTarget && rect) {
    const placement = placeCard(rect, cardHeight);
    positionClass = '';
    cardStyle = { top: `${placement.top}px`, left: `${placement.left}px`, width: `${CARD_WIDTH}px` };
  } else {
    positionClass = 'left-1/2 top-1/2 w-[min(380px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2';
  }

  const buttonBase = 'inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-[background-color,color,opacity,transform] duration-150 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.98] no-underline';

  const ui = (
    <div data-bl-tour="" className="pointer-events-none fixed inset-0 z-[260]">
      {hasTarget && rect && (
        <div
          aria-hidden="true"
          className={cn('absolute rounded-xl ring-2 ring-primary', !reduced && 'transition-[top,left,width,height] duration-200 ease-out')}
          style={{
            top: `${rect.top - SPOT_PAD}px`,
            left: `${rect.left - SPOT_PAD}px`,
            width: `${rect.width + SPOT_PAD * 2}px`,
            height: `${rect.height + SPOT_PAD * 2}px`,
            boxShadow: '0 0 0 9999px oklch(0 0 0 / 0.32)',
          }}
        >
          {!reduced && <span className="absolute inset-0 rounded-xl ring-4 ring-primary/40 animate-pulse" />}
        </div>
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby="bl-tour-title"
        aria-describedby="bl-tour-body"
        className={cn(
          'pointer-events-auto absolute rounded-2xl border bg-background p-4 text-foreground shadow-[0_2px_8px_oklch(0_0_0/0.1),0_24px_72px_oklch(0_0_0/0.25)]',
          positionClass,
        )}
        style={cardStyle}
      >
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            {celebrate ? <Check className="size-4" aria-hidden="true" /> : <Compass className="size-4" aria-hidden="true" />}
          </div>
          <div className="min-w-0 flex-1">
            <p className="m-0 text-xs font-semibold uppercase tracking-wide text-primary">
              {[
                celebrate ? t('tour.nice') : null,
                number > 0 ? t('tour.stepOf', { current: String(number), total: String(total) }) : celebrate ? null : t('tour.regionLabel'),
              ].filter(Boolean).join(' · ')}
            </p>
            <h2 id="bl-tour-title" ref={headingRef} tabIndex={-1} className="m-0 mt-0.5 text-base font-semibold outline-none">
              {t(title)}
            </h2>
          </div>
          {step !== 'finish' && (
            <button
              type="button"
              onClick={() => commit(skipTour(state))}
              aria-label={t('tour.end')}
              title={t('tour.end')}
              className="-mr-1 -mt-1 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-[background-color,color] duration-150 hover:bg-muted hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
        <p id="bl-tour-body" className="m-0 mt-2 text-sm text-muted-foreground text-pretty">{t(body)}</p>

        {number > 0 && (
          <div className="mt-3 flex gap-1" aria-hidden="true">
            {TOUR_ACTION_STEPS.map((id, index) => (
              <span
                key={id}
                className={cn(
                  'h-1 flex-1 rounded-full',
                  index + 1 < number ? 'bg-primary' : index + 1 === number ? 'bg-primary/60' : 'bg-muted',
                )}
              />
            ))}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {step !== 'finish' && (
            <button type="button" onClick={step === 'intro' ? pause : () => commit(skipStep(state))} className={cn(buttonBase, 'mr-auto text-muted-foreground hover:bg-muted hover:text-foreground')}>
              {step === 'intro' ? t('tour.later') : t('tour.skipStep')}
            </button>
          )}
          {showMe && target && (
            <button
              type="button"
              onClick={() => {
                target.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
                target.focus();
              }}
              className={cn(buttonBase, 'border bg-background hover:bg-muted')}
            >
              <Crosshair className="size-4" aria-hidden="true" />
              {t('tour.showMe')}
            </button>
          )}
          {primary && (primary.href ? (
            <a href={primary.href} className={cn(buttonBase, 'bg-primary font-semibold text-primary-foreground hover:opacity-90')}>
              {primary.label}
              <ArrowRight className="size-4" aria-hidden="true" />
            </a>
          ) : (
            <button type="button" onClick={primary.onClick} className={cn(buttonBase, 'bg-primary font-semibold text-primary-foreground hover:opacity-90')}>
              {primary.label}
              {step !== 'finish' && <ArrowRight className="size-4" aria-hidden="true" />}
            </button>
          ))}
        </div>
      </div>
      <div className="sr-only" aria-live="polite">
        {celebrate ? `${t('tour.nice')} ` : ''}
        {t(title)}
      </div>
    </div>
  );

  return createPortal(ui, document.getElementById('il-root') || document.body);
}
