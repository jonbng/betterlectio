import { useState, useRef, useEffect, useCallback, useId, useMemo } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Plus,
  Printer,
  ScanLine,
  EllipsisVertical,
  CalendarRange,
  Columns2,
  EyeOff,
  Eye,
  X,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { ComparePicker } from "@/components/schedule/ComparePicker";
import { HideHoldsPanel } from "@/components/schedule/HideHoldsPanel";
import { NextSchoolDayText } from "@/components/schedule/NextSchoolDayLine";
import {
  retryCompare,
  startCompare,
  stopCompare,
  togglePeek,
  useScheduleExtras,
} from "@/lib/schedule-extras";
import { formatClock } from "@/lib/schedule-free-time";
import { cn } from "@/lib/utils";
import { PrivatAftaleDialog } from "@/components/PrivatAftaleDialog";
import { useTranslation } from "@/lib/i18n";
import { keyEventRoot } from '@/lib/key-events';
import { getSettings } from "@/lib/settings-storage";
import {
  bareShortcutsEnabled,
  isKeyOwnerTarget,
  isOverlayOpen,
  resolveDisplayedWeekStart,
  scheduleShortcutFor,
  type ScheduleShortcut,
} from "@/lib/week-jump";
import { WeekJumpPopover } from "@/components/WeekJumpPopover";

// ── Data ─────────────────────────────────────────────────────────────────

export interface ScheduleToolbarData {
  prevWeekUrl: string;
  nextWeekUrl: string;
  weekNumber: string;
  dateRange: string;
  year: string;
  isCurrentWeek: boolean;
  todayUrl: string | null;
  /** The date picker's hidden `d/M-yyyy` day of the shown week (Lectio's own value). */
  weekDayValue: string | null;
  viewModes: { label: string; url: string | null }[];
  calendarUrl: string | null;
  privatAftalUrl: string | null;
  printActions: { label: string; command: string }[];
}

// ── Parser ───────────────────────────────────────────────────────────────

export function parseScheduleToolbar(
  toolbar: Element,
): ScheduleToolbarData | null {
  // Use Lectio's specific element IDs (same pattern as ProfilePage extractWeekNav)
  const prevLink = document.getElementById(
    "s_m_Content_Content_SkemaMedNavigation_datePicker_prevLnk",
  ) as HTMLAnchorElement | null;
  const nextLink = document.getElementById(
    "s_m_Content_Content_SkemaMedNavigation_datePicker_nextLnk",
  ) as HTMLAnchorElement | null;
  const weekInput = document.getElementById(
    "s_m_Content_Content_SkemaMedNavigation_datePicker_tb",
  ) as HTMLInputElement | null;
  const weekDayInput = document.getElementById(
    "s_m_Content_Content_SkemaMedNavigation_datePicker_h",
  ) as HTMLInputElement | null;

  if (!prevLink?.href || !nextLink?.href) return null;

  // Parse "Uge 12 (16/3-22/3) 2026"
  const raw = weekInput?.value ?? "";
  const match = raw.match(/Uge\s+(\d+)\s+\(([^)]+)\)\s+(\d{4})/);
  const weekNumber = match?.[1] ?? raw;
  const dateRange = match?.[2]?.replace("-", " – ") ?? "";
  const year = match?.[3] ?? "";

  // Current week detection — same logic as ProfilePage's extractWeekNav():
  // injectTodayButton() adds .il-today-btn with <a disabled> (current week)
  // or <a href="..."> (not current week). Search from document, not toolbar,
  // to match ProfilePage's `document.querySelector('.il-today-btn a')`.
  const todayBtn = document.querySelector('.il-today-btn a') as HTMLAnchorElement | null;
  const hasHref = todayBtn?.hasAttribute('href') === true;
  const isCurrentWeek = !hasHref;
  const todayUrl = isCurrentWeek ? null : (todayBtn?.getAttribute('href') ?? null);

  // View modes — target by specific IDs to avoid picking up injected elements
  const viewModes: ScheduleToolbarData["viewModes"] = [];
  const viewBtnIds = [
    "s_m_Content_Content_SkemaMedNavigation_skemaugeVisningOneWeekBtn",
    "s_m_Content_Content_SkemaMedNavigation_skemaugeVisningFourWeeksBtn",
    "s_m_Content_Content_SkemaMedNavigation_skemaugeVisningSixteenWeeksBtn",
  ];
  const viewLabels = ["1 uge", "4 uger", "16 uger"];

  viewBtnIds.forEach((id, i) => {
    const a = document.getElementById(id) as HTMLAnchorElement | null;
    if (!a) return;
    const isDisabled = a.getAttribute("disabled") !== null;
    viewModes.push({
      label: viewLabels[i],
      url: isDisabled ? null : a.href,
    });
  });

  // Calendar link
  const calendarBtn = document.getElementById(
    "s_m_Content_Content_SkemaMedNavigation_MonthCalendarBtn",
  ) as HTMLAnchorElement | null;
  const calendarUrl = calendarBtn?.href ?? null;

  // Privat aftale
  const paLink = document.getElementById(
    "s_m_Content_Content_SkemaMedNavigation_newPA",
  ) as HTMLAnchorElement | null;
  const privatAftalUrl = paLink?.href ?? null;

  // Print actions from context menu
  const printActions: ScheduleToolbarData["printActions"] = [];
  toolbar
    .querySelectorAll<HTMLAnchorElement>(".lec-context-menu a[data-command]")
    .forEach((a) => {
      const command = a.getAttribute("data-command") ?? "";
      const textNode = Array.from(a.childNodes).find(
        (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
      );
      printActions.push({
        label: textNode?.textContent?.trim() ?? command,
        command,
      });
    });

  return {
    prevWeekUrl: prevLink.href,
    nextWeekUrl: nextLink.href,
    weekNumber,
    dateRange,
    year,
    isCurrentWeek,
    todayUrl,
    weekDayValue: weekDayInput?.value ?? null,
    viewModes,
    calendarUrl,
    privatAftalUrl,
    printActions,
  };
}

// ── Component ────────────────────────────────────────────────────────────

export function ScheduleToolbar({ data }: { data: ScheduleToolbarData }) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [panel, setPanel] = useState<"compare" | "hide" | null>(null);
  const [paDialogOpen, setPaDialogOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const extras = useScheduleExtras();
  const showMenu = data.printActions.length > 0 || extras.active;
  const [jumpOpen, setJumpOpen] = useState(false);
  /** Which navigation is loading, so the control that started it shows a spinner. */
  const [pending, setPending] = useState<ScheduleShortcut | "jump" | null>(null);
  const jumpTriggerRef = useRef<HTMLButtonElement>(null);
  const jumpPopoverId = `bl-week-jump-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const displayedWeekStart = useMemo(
    () => resolveDisplayedWeekStart({ pickerDay: data.weekDayValue, href: window.location.href }),
    [data.weekDayValue],
  );

  const closeJump = useCallback((restoreFocus: boolean) => {
    setJumpOpen(false);
    if (restoreFocus) jumpTriggerRef.current?.focus({ preventScroll: true });
  }, []);

  const navigateJump = useCallback((url: string) => {
    setPending("jump");
    window.location.assign(url);
  }, []);

  // ← / → switch week and T goes to the current week. Bare keys only, never
  // while typing or with a dialog/menu open, and off with Tastaturgenveje.
  // Bubble-phase on keyEventRoot() (content.tsx stops key events at <body>).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "t" && e.key !== "T") return;
      const shortcut = scheduleShortcutFor(e, {
        enabled: bareShortcutsEnabled(getSettings()),
        typing: isKeyOwnerTarget(e.target as Element | null),
        overlayOpen: isOverlayOpen(document),
      });
      if (!shortcut) return;
      const url =
        shortcut === "prev" ? data.prevWeekUrl : shortcut === "next" ? data.nextWeekUrl : data.todayUrl;
      if (!url) return; // T on the current week: already there
      e.preventDefault();
      setPending(shortcut);
      window.location.assign(url);
    };
    const root = keyEventRoot();
    root.addEventListener("keydown", onKey);
    return () => root.removeEventListener("keydown", onKey);
  }, [data.prevWeekUrl, data.nextWeekUrl, data.todayUrl]);

  // Back/forward cache restores this page as it was left: clear the spinner.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        setPending(null);
        setJumpOpen(false);
      }
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    setPanel(null);
  }, []);

  useEffect(() => {
    if (!menuOpen && !panel) return;
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) closeMenu();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeMenu(); };
    document.addEventListener("mousedown", onClick);
    keyEventRoot().addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      keyEventRoot().removeEventListener("keydown", onKey);
    };
  }, [menuOpen, panel, closeMenu]);

  const compareName = extras.compareTarget?.name ?? "";
  const compareErrorText = (() => {
    switch (extras.compareError) {
      case "other-year": return t("scheduleExtras.compareErrorOtherYear");
      case "not-allowed": return t("scheduleExtras.compareErrorNotAllowed", { name: compareName });
      case "logged-out": return t("scheduleExtras.compareErrorLoggedOut");
      case "wrong-week": return t("scheduleExtras.compareErrorWrongWeek");
      case "error": return t("scheduleExtras.compareError", { name: compareName });
      default: return "";
    }
  })();
  const showExtrasRow =
    extras.active &&
    (!!extras.nextDay || !!extras.compareTarget || extras.hiddenTotal > 0);

  return (
    // The toolbar is mounted inside #il-original-content, where Tailwind's
    // preflight is reverted for Lectio's DOM; opt back in so buttons do not
    // get the browser's default border and grey fill.
    <div className="mb-2" data-bl-preflight="">
    <div className="flex items-center justify-between gap-3 px-2 pt-3 pb-2">
      {/* Left: week nav + view controls */}
      <div className="flex items-center gap-3">
        {/* Week navigator */}
        <div className="flex items-center gap-0.5">
          <a
            href={data.prevWeekUrl}
            onClick={(e) => { if (!e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) setPending("prev"); }}
            className="inline-flex items-center justify-center size-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-[color,background-color] duration-150"
            title={t('scheduleToolbar.prevWeek')}
            aria-label={t('scheduleToolbar.prevWeekPlain')}
            aria-keyshortcuts="ArrowLeft"
          >
            {pending === "prev" ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ChevronLeft className="size-4" aria-hidden="true" />}
          </a>

          <div className="relative min-w-0">
            <button
              ref={jumpTriggerRef}
              type="button"
              onClick={() => setJumpOpen((open) => !open)}
              aria-haspopup="dialog"
              aria-expanded={jumpOpen}
              aria-controls={jumpOpen ? jumpPopoverId : undefined}
              aria-label={t('scheduleToolbar.chooseWeekLabel', { week: data.weekNumber, range: data.dateRange })}
              title={t('scheduleToolbar.chooseWeek')}
              className={cn(
                "group flex items-baseline gap-2 rounded-lg px-1.5 py-1 min-w-0 text-left transition-[background-color] duration-150 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                jumpOpen && "bg-muted",
              )}
            >
              <span className="text-lg font-semibold tabular-nums text-foreground leading-none whitespace-nowrap">
                {t('scheduleToolbar.week')} {data.weekNumber}
              </span>
              {data.dateRange && (
                <span className="text-sm text-muted-foreground tabular-nums whitespace-nowrap">
                  {data.dateRange}
                </span>
              )}
              {pending === "jump" ? (
                <Loader2 className="size-3.5 shrink-0 self-center animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <ChevronDown
                  className={cn(
                    "size-3.5 shrink-0 self-center text-muted-foreground transition-transform duration-150 group-hover:text-foreground motion-reduce:transition-none",
                    jumpOpen && "rotate-180",
                  )}
                  aria-hidden="true"
                />
              )}
            </button>
            {jumpOpen && (
              <WeekJumpPopover
                id={jumpPopoverId}
                displayedWeekStart={displayedWeekStart}
                todayUrl={data.todayUrl}
                triggerRef={jumpTriggerRef}
                onClose={closeJump}
                onNavigate={navigateJump}
              />
            )}
          </div>

          <a
            href={data.nextWeekUrl}
            onClick={(e) => { if (!e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) setPending("next"); }}
            className="inline-flex items-center justify-center size-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-[color,background-color] duration-150"
            title={t('scheduleToolbar.nextWeek')}
            aria-label={t('scheduleToolbar.nextWeekPlain')}
            aria-keyshortcuts="ArrowRight"
          >
            {pending === "next" ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}
          </a>
        </div>

        {/* Today indicator / button */}
        {data.isCurrentWeek ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-primary/10 text-primary text-sm font-medium select-none">
            <span className="size-1.5 rounded-full bg-primary" />
            {t('scheduleToolbar.thisWeek')}
          </span>
        ) : data.todayUrl ? (
          <a
            href={data.todayUrl}
            onClick={(e) => { if (!e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) setPending("today"); }}
            title={t('scheduleToolbar.todayTooltip')}
            aria-keyshortcuts="T"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-border text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-[color,background-color] duration-150 no-underline"
          >
            {pending === "today" && <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
            {t('scheduleToolbar.today')}
          </a>
        ) : null}

        {/* Divider */}
        <div className="w-px h-5 bg-border" />

        {/* View mode segmented control */}
        <div className="flex items-center rounded-lg bg-muted p-0.5 gap-0.5">
          {data.viewModes.map((mode) => {
            const isActive = mode.url === null;
            const cls = cn(
              "inline-flex items-center px-2.5 py-1 rounded-md text-sm font-medium transition-[color,background-color] duration-150 whitespace-nowrap",
              isActive
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            );
            return isActive ? (
              <span key={mode.label} className={cls}>{mode.label}</span>
            ) : (
              <a key={mode.label} href={mode.url!} className={cn(cls, "no-underline")}>{mode.label}</a>
            );
          })}
        </div>

        {/* Calendar link */}
        {data.calendarUrl && (
          <a
            href={data.calendarUrl}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-[color,background-color] duration-150 no-underline"
          >
            <CalendarRange className="size-3.5" />
            {t('scheduleToolbar.month')}
          </a>
        )}
      </div>

      {/* Right: actions */}
      <div className="flex items-center gap-1">
        {data.privatAftalUrl && (
          <>
            <button
              type="button"
              onClick={() => setPaDialogOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-[color,background-color] duration-150 active:scale-[0.97]"
            >
              <Plus className="size-3.5" />
              {t('scheduleToolbar.privateAppointment')}
            </button>
            <PrivatAftaleDialog
              open={paDialogOpen}
              onOpenChange={setPaDialogOpen}
              formUrl={data.privatAftalUrl}
            />
          </>
        )}

        {showMenu && (
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => {
                if (panel) { setPanel(null); return; }
                setMenuOpen(!menuOpen);
              }}
              aria-haspopup="menu"
              aria-expanded={menuOpen || !!panel}
              className={cn(
                "inline-flex items-center justify-center size-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-[color,background-color] duration-150",
                (menuOpen || panel) && "bg-muted text-foreground",
              )}
              title={t('scheduleToolbar.moreActions')}
            >
              <EllipsisVertical className="size-4" />
            </button>

            {menuOpen && (
              <div role="menu" className="absolute right-0 top-full mt-1 z-50 min-w-[220px] rounded-xl border border-border bg-popover p-1 shadow-lg animate-in fade-in-0 zoom-in-95 duration-100 origin-top-right">
                {extras.active && (
                  <>
                    {extras.compareAvailable && (
                      <button
                        type="button"
                        role="menuitem"
                        className="flex items-center gap-2.5 w-full rounded-lg px-3 py-2 text-sm text-popover-foreground hover:bg-accent transition-[color,background-color] duration-150 text-left"
                        onClick={() => { setMenuOpen(false); setPanel("compare"); }}
                      >
                        <Columns2 className="size-4 text-muted-foreground" />
                        {t("scheduleExtras.compareMenu")}
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="flex items-center gap-2.5 w-full rounded-lg px-3 py-2 text-sm text-popover-foreground hover:bg-accent transition-[color,background-color] duration-150 text-left"
                      onClick={() => { setMenuOpen(false); setPanel("hide"); }}
                    >
                      <EyeOff className="size-4 text-muted-foreground" />
                      {t("scheduleExtras.hideMenu")}
                    </button>
                    {data.printActions.length > 0 && <div className="my-1 h-px bg-border" />}
                  </>
                )}
                {data.printActions.map((action) => (
                  <button
                    key={action.command}
                    type="button"
                    role="menuitem"
                    className="flex items-center gap-2.5 w-full rounded-lg px-3 py-2 text-sm text-popover-foreground hover:bg-accent transition-[color,background-color] duration-150 text-left"
                    onClick={() => {
                      setMenuOpen(false);
                      document
                        .querySelector<HTMLAnchorElement>(
                          `.lec-context-menu a[data-command="${action.command}"]`,
                        )
                        ?.click();
                    }}
                  >
                    {action.command === "PrintPreview" ? (
                      <ScanLine className="size-4 text-muted-foreground" />
                    ) : (
                      <Printer className="size-4 text-muted-foreground" />
                    )}
                    {action.label}
                  </button>
                ))}
              </div>
            )}

            {panel && extras.schoolId && (
              <div
                role="dialog"
                data-bl-shortcut-block=""
                aria-label={panel === "compare" ? t("scheduleExtras.compareTitle") : t("scheduleExtras.hideTitle")}
                className="absolute right-0 top-full mt-1 z-50 w-[340px] max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-popover p-3 shadow-lg animate-in fade-in-0 zoom-in-95 duration-100 origin-top-right"
              >
                <div className="mb-2 flex items-center justify-between gap-2 px-1">
                  <h3 className="m-0 text-base font-semibold text-popover-foreground">
                    {panel === "compare" ? t("scheduleExtras.compareTitle") : t("scheduleExtras.hideTitle")}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setPanel(null)}
                    aria-label={t("privatAftale.closeLabel")}
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-[color,background-color] duration-150"
                  >
                    <X className="size-4" />
                  </button>
                </div>
                {panel === "compare" ? (
                  <>
                    <p className="m-0 mb-2 px-1 text-sm text-muted-foreground">{t("scheduleExtras.compareDescription")}</p>
                    <ComparePicker
                      schoolId={extras.schoolId}
                      onPick={(target) => {
                        setPanel(null);
                        startCompare(target);
                      }}
                    />
                  </>
                ) : (
                  <HideHoldsPanel state={extras} />
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>

    {showExtrasRow && (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 pb-1">
        {extras.nextDay && <NextSchoolDayText day={extras.nextDay} />}

        {extras.compareTarget && (
          <span
            className={cn(
              "inline-flex max-w-full items-center gap-1.5 rounded-full border py-0.5 pl-2.5 pr-1 text-sm",
              extras.compareStatus === "error"
                ? "border-destructive/40 bg-destructive/5 text-destructive"
                : "border-[oklch(0.62_0.14_150/0.45)] bg-[oklch(0.62_0.14_150/0.08)] text-foreground",
            )}
            role="status"
          >
            {extras.compareStatus === "loading" ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
            ) : (
              <Columns2 className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate">
              {extras.compareStatus === "loading"
                ? t("scheduleExtras.compareLoading", { name: compareName })
                : extras.compareStatus === "error"
                  ? compareErrorText
                  : t("scheduleExtras.comparing", { name: compareName })}
            </span>
            {extras.compareStatus === "error" && extras.compareError !== "other-year" && extras.compareError !== "not-allowed" && (
              <button
                type="button"
                onClick={() => retryCompare()}
                title={t("scheduleExtras.compareRetry")}
                aria-label={t("scheduleExtras.compareRetry")}
                className="inline-flex size-6 items-center justify-center rounded-full hover:bg-muted transition-[background-color] duration-150"
              >
                <RotateCcw className="size-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => stopCompare()}
              title={t("scheduleExtras.compareStop")}
              aria-label={t("scheduleExtras.compareStop")}
              className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground transition-[color,background-color] duration-150"
            >
              <X className="size-3.5" />
            </button>
          </span>
        )}

        {extras.compareTarget && extras.compareStatus === "ok" && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="inline-block size-2.5 rounded-sm bg-[oklch(0.7_0.15_150/0.35)] ring-1 ring-[oklch(0.62_0.14_150/0.5)]" />
            {t("scheduleExtras.compareLegend")}
            {extras.bothFreeFrom !== null && (
              <> · {t("scheduleExtras.compareBothFreeFrom", { time: formatClock(extras.bothFreeFrom) })}</>
            )}
          </span>
        )}

        {extras.hiddenTotal > 0 && (
          <button
            type="button"
            onClick={() => togglePeek()}
            aria-pressed={extras.peek}
            className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-0.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground transition-[color,background-color] duration-150"
          >
            {extras.peek ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
            {t("scheduleExtras.hiddenToolbar", { n: extras.hiddenTotal })}
            <span className="text-xs">· {extras.peek ? t("scheduleExtras.peekOff") : t("scheduleExtras.peekOn")}</span>
          </button>
        )}
      </div>
    )}
    </div>
  );
}
