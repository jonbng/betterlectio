import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Circle,
  ClipboardList,
  Clock,
  ExternalLink,
  FileText,
  GraduationCap,
  Layers,
  Link2,
  List,
  MapPin,
  Maximize2,
  PanelRightOpen,
  RefreshCw,
  StickyNote,
  User,
  Users,
  WifiOff,
  X,
} from "lucide-react";
import {
  fetchActivityDetail,
  postbackNavigateActivity,
  type ActivityDetail,
  type ActivityHomeworkItem,
  type ActivityQuestionnaire,
  type ActivityRelatedItem,
  type ActivityStatus,
  type ActivityTeacherRef,
} from "@/lib/activity-detail";
import { fetchMembersFromUrls, type Member } from "@/lib/members-fetch";
import { getHoldDisplayName, getHoldHue } from "@/lib/hold-mapping";
import { getTeacherName, loadTeacherNames, type TeacherCache } from "@/lib/teacher-cache";
import { useSchoolStudents } from "@/lib/supabase/student-lookup";
import { sanitizeHtml } from "@/lib/sanitize-html";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/lib/i18n";
import { MembersPanel } from "@/components/ActivityMembersPanel";
import { ElevfeedbackSection } from "@/components/ElevfeedbackSection";
import { activityTabsExcludingElevfeedback } from "@/lib/elevfeedback";
import { keyEventRoot } from '@/lib/key-events';
import { LectioImg } from '@/components/LectioImg';
import { FileViewer, type FileViewerItem } from "@/components/FileViewer";
import { InlineEmbedList } from "@/components/InlineEmbed";
import {
  classifyEmbedUrl,
  extractEmbedsFromHtml,
  extractEmbedsFromText,
  fileExtension,
  fileNameFromUrl,
  splitTextLinks,
  viewerKindForExtension,
  visibleEmbeds,
  type InlineEmbed,
} from "@/lib/inline-embeds";
import { isQuestionnaireUrl } from "@/lib/activity-detail";
import { classifyActivityLoadError } from "@/lib/activity-load-error";
import { isLectioHostedUrl } from "@/lib/lectio-fetch";
import { getLoggedInUserId, isViewingOwnPage } from "@/lib/profile-cache";
import { toLocalISODate } from "@/lib/local-date";
import { useSyncedHomeworkDone, type HomeworkDoneItem } from "@/lib/use-homework-done";

export type ActivityDetailViewMode = "modal" | "sheet";

interface ActivityDetailOverlayProps {
  open: boolean;
  url: string | null;
  mode: ActivityDetailViewMode;
  onOpenChange: (open: boolean) => void;
  onSwapViewMode?: () => void;
}

export function ActivityDetailOverlay({
  open,
  url,
  mode,
  onOpenChange,
  onSwapViewMode,
}: ActivityDetailOverlayProps) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<ActivityDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [navigating, setNavigating] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);
  const [lastNavTarget, setLastNavTarget] = useState<string | null>(null);
  const [teacherCache, setTeacherCache] = useState<TeacherCache | null>(null);
  const [membersOpen, setMembersOpen] = useState(false);
  const [members, setMembers] = useState<Member[] | null>(null);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [viewerItem, setViewerItem] = useState<FileViewerItem | null>(null);
  // A transient load failure (offline, timeout, 5xx) keeps the overlay open
  // with a retry card instead of navigating away. Tagged with the url it
  // belongs to, so a different lesson never shows a stale card.
  const [loadError, setLoadError] = useState<{ kind: ActivityLoadFailure; url: string } | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const activeLoadError = open && loadError && loadError.url === url ? loadError.kind : null;
  const retryLoad = useCallback(() => {
    setLoadError(null);
    setReloadToken((token) => token + 1);
  }, []);
  const closeViewer = useCallback(() => setViewerItem(null), []);
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const viewerOpenRef = useRef(false);
  viewerOpenRef.current = viewerItem !== null;

  useEffect(() => {
    if (!open || !url) return;

    let cancelled = false;
    const controller = new AbortController();
    setDetail(null);
    setNavigating(false);
    setNavError(null);
    setLastNavTarget(null);
    setLoadError(null);
    setLoading(true);

    fetchActivityDetail(url, controller.signal)
      .then((next) => {
        if (cancelled) return;
        setDetail(next);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const kind = classifyActivityLoadError(err, navigator.onLine !== false);
        if (kind === "cancelled") return;
        if (kind === "navigate") {
          // Logged out, 4xx or a page we cannot read: let Lectio show it.
          // Never retried here, so a stale autologin key is not presented again.
          onOpenChange(false);
          window.location.href = new URL(url, window.location.origin).href;
          return;
        }
        setLoadError({ kind, url });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, url, onOpenChange, reloadToken]);

  // Closing drops the card, so a reopen starts from a fresh load.
  useEffect(() => {
    if (!open) setLoadError(null);
  }, [open]);

  // While the offline card shows, retry once when the browser is back online.
  useEffect(() => {
    if (activeLoadError !== "offline") return;
    const onOnline = () => retryLoad();
    window.addEventListener("online", onOnline, { once: true });
    return () => window.removeEventListener("online", onOnline);
  }, [activeLoadError, retryLoad]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

    const onKeyDown = (event: KeyboardEvent) => {
      // The nested file viewer owns its own Escape/keyboard handling while open.
      if (viewerOpenRef.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenChange(false);
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;

      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => !element.hasAttribute("hidden") && element.offsetParent !== null);
      if (focusable.length === 0) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeElement = document.activeElement;
      if (event.shiftKey && (activeElement === first || activeElement === dialogRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (activeElement === last || !dialogRef.current.contains(activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    keyEventRoot().addEventListener("keydown", onKeyDown);
    document.body.style.overflow = "hidden";
    requestAnimationFrame(() => dialogRef.current?.focus());
    return () => {
      keyEventRoot().removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = "";
      restoreFocusRef.current?.focus();
      restoreFocusRef.current = null;
    };
  }, [open, onOpenChange]);

  const schoolId = useMemo(() => {
    if (!url) return null;
    return new URL(url, window.location.origin).pathname.match(/\/lectio\/(\d+)\//)?.[1] || null;
  }, [url]);

  const { studentsMap } = useSchoolStudents(schoolId || "0");

  useEffect(() => {
    setMembersOpen(false);
    setMembers(null);
    setMembersLoading(false);
    setMembersError(null);
    setViewerItem(null);
  }, [detail?.url]);

  useEffect(() => {
    if (!open || !url || !schoolId) return;
    let cancelled = false;
    loadTeacherNames(schoolId).then((cache) => {
      if (cancelled) return;
      setTeacherCache(cache);
    });
    return () => {
      cancelled = true;
    };
  }, [open, url, schoolId]);

  const teacherName = useMemo(() => {
    const rawTeacher = detail?.meta.teacher?.trim() || "";
    if (!rawTeacher) return "";
    const parts = rawTeacher.split(",").map((s) => s.trim()).filter(Boolean);
    const resolved = parts.map((part) => {
      const fullNameMatch = part.match(/^(.+?)\s*\(([^)]+)\)$/);
      if (fullNameMatch) return fullNameMatch[1].trim() || part;
      const initialsMatch = part.match(/^[A-ZÆØÅ]{1,5}$/);
      if (initialsMatch && teacherCache) return getTeacherName(teacherCache, part) || part;
      return part;
    });
    return resolved.join(", ");
  }, [detail?.meta.teacher, teacherCache]);

  const holdHue = detail?.meta.hold ? getHoldHue(detail.meta.hold) : 265;
  const holdDisplayName = detail?.meta.hold ? getHoldDisplayName(detail.meta.hold) : "";
  const resolvedTitle = (() => {
    if (!detail) return "";
    const rawTitle = detail.meta.title?.trim() || "";
    const holdCode = detail.meta.hold?.trim() || "";
    if (!rawTitle) return holdDisplayName || t('activityModal.defaultTitle');
    if (holdCode && rawTitle === holdCode && holdDisplayName && holdDisplayName !== holdCode) {
      return holdDisplayName;
    }
    return rawTitle;
  })();

  const navigateByPostback = async (eventTarget: string | null) => {
    if (!detail || !eventTarget || navigating) return;
    setLastNavTarget(eventTarget);
    setNavError(null);
    setNavigating(true);
    try {
      const next = await postbackNavigateActivity(detail, eventTarget);
      setDetail(next);
      setNavError(null);
    } catch {
      setNavError(t('activityModal.navError'));
    } finally {
      setNavigating(false);
    }
  };

  const holdelementId = useMemo(() => {
    const listUrl = detail?.navigation.hold.listUrl;
    if (!listUrl) return null;
    try {
      const parsed = new URL(listUrl, window.location.origin);
      return parsed.searchParams.get("holdelementid");
    } catch {
      return null;
    }
  }, [detail?.navigation.hold.listUrl]);

  const toggleMembers = useCallback(async () => {
    if (membersOpen) {
      setMembersOpen(false);
      return;
    }
    setMembersOpen(true);
    if (members) return;
    if (!holdelementId || !schoolId) {
      setMembersError(t('activityModal.membersError'));
      return;
    }
    setMembersLoading(true);
    setMembersError(null);
    try {
      const membersUrl = new URL(`/lectio/${schoolId}/subnav/members.aspx`, window.location.origin);
      membersUrl.searchParams.set("holdelementid", holdelementId);
      membersUrl.searchParams.set("showteachers", "1");
      membersUrl.searchParams.set("showstudents", "1");
      membersUrl.searchParams.set("reporttype", "withpics");
      const result = await fetchMembersFromUrls([membersUrl.href]);
      setMembers(result);
    } catch {
      setMembersError(t('activityModal.fetchMembersError'));
    } finally {
      setMembersLoading(false);
    }
  }, [membersOpen, members, holdelementId, schoolId, t]);

  if (!open || !url) return null;

  const metaLine = [detail?.meta.dateText, detail?.meta.timeText].filter(Boolean).join(" · ");

  const extraTabs = activityTabsExcludingElevfeedback(detail?.tabs ?? []).filter((t) => !t.active && t.url);
  const hasPrimary =
    !!detail?.note ||
    (detail?.homework.length ?? 0) > 0 ||
    (detail?.questionnaires?.length ?? 0) > 0;
  const hasSecondary =
    (detail?.presentation?.length ?? 0) > 0 ||
    (detail?.otherContent?.length ?? 0) > 0;
  const hasSupplemental =
    (detail?.related.length ?? 0) > 0 ||
    !!detail?.elevfeedback ||
    !!detail?.phase ||
    extraTabs.length > 0;
  const hasContent = hasPrimary || hasSecondary || hasSupplemental;

  const accentStyle = { "--accent-hue": holdHue } as Record<string, string | number>;

  const portalTarget = document.getElementById("il-root") || document.body;

  const modal = (
    <div
      className={cn(
        "fixed inset-0 z-200 flex pointer-events-auto",
        mode === "sheet" ? "justify-end" : "items-center justify-center",
      )}
      style={accentStyle}
    >
      <div
        className={cn(
          "absolute inset-0 animate-[act-sheet-fade-in_0.18s_ease-out]",
          mode === "sheet"
            ? "bg-[oklch(0_0_0/0.42)] backdrop-blur-[6px]"
            : "bg-[oklch(0_0_0/0.52)] backdrop-blur-md",
        )}
        onClick={() => onOpenChange(false)}
        aria-hidden="true"
      />

      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="activity-detail-title"
        className={cn(
          "relative z-10 flex w-full flex-col overflow-hidden border-border bg-background text-foreground outline-none",
          mode === "sheet"
            ? "h-screen max-w-[640px] border-l shadow-[-12px_0_48px_oklch(0_0_0/0.12)] animate-[act-sheet-slide-in_0.3s_cubic-bezier(0.16,1,0.3,1)] dark:shadow-[-12px_0_48px_oklch(0_0_0/0.45)] max-[680px]:absolute max-[680px]:bottom-0 max-[680px]:right-0 max-[680px]:h-auto max-[680px]:max-h-[92vh] max-[680px]:max-w-none max-[680px]:rounded-t-2xl max-[680px]:border-l-0 max-[680px]:border-t max-[680px]:animate-[act-sheet-mobile-in_0.3s_cubic-bezier(0.16,1,0.3,1)]"
            : "mx-4 max-h-[92vh] max-w-[1200px] rounded-2xl border bg-card shadow-[0_24px_64px_-28px_oklch(0_0_0/0.38),0_8px_20px_-14px_oklch(0_0_0/0.2)] animate-[bl-act-pop_0.26s_cubic-bezier(0.23,1,0.32,1)] motion-reduce:animate-[act-sheet-fade-in_0.2s_ease-out]",
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Hold-hue accent rail along the top edge */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-[oklch(0.62_0.18_var(--accent-hue))] dark:bg-[oklch(0.7_0.14_var(--accent-hue))]"
        />
        {navigating && (
          <div className="absolute inset-x-0 top-[3px] z-20 h-0.5 overflow-hidden">
            <div className="h-full w-[35%] rounded-sm bg-[oklch(0.62_0.18_var(--accent-hue))] animate-[act-sheet-progress-slide_1.4s_ease-in-out_infinite]" />
          </div>
        )}

        {activeLoadError && !loading && url ? (
          <ActivityLoadErrorCard
            kind={activeLoadError}
            mode={mode}
            lectioUrl={new URL(url, window.location.origin).href}
            onRetry={() => {
              retryLoad();
              // The button unmounts; keep focus inside the dialog.
              dialogRef.current?.focus();
            }}
            onClose={() => onOpenChange(false)}
            onSwapViewMode={onSwapViewMode}
          />
        ) : loading || !detail ? (
          <ModalSkeleton mode={mode} />
        ) : (
          <>
            <header
              className={cn(
                "relative shrink-0 border-b border-border/70 animate-[bl-rise_0.32s_cubic-bezier(0.23,1,0.32,1)]",
                mode === "sheet"
                  ? "px-7 pb-5 pt-6 max-[600px]:px-5 max-[600px]:pb-4 max-[600px]:pt-5"
                  : "px-8 pb-6 pt-7 max-[720px]:px-6 max-[720px]:pb-5 max-[720px]:pt-6",
              )}
            >
              {/* Top row: eyebrow + controls */}
              <div className="mb-5 flex items-start justify-between gap-4">
                <div className="flex flex-wrap items-center gap-2 text-sm font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  {detail.meta.hold ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-semibold tracking-[0.06em] text-[oklch(0.4_0.14_var(--accent-hue))] bg-[oklch(0.95_0.06_var(--accent-hue))] dark:text-[oklch(0.78_0.13_var(--accent-hue))] dark:bg-[oklch(0.26_0.06_var(--accent-hue))]">
                      <GraduationCap size={13} />
                      {holdDisplayName || detail.meta.hold}
                    </span>
                  ) : null}
                  {detail.meta.status !== "normal" ? (
                    <StatusBadge status={detail.meta.status} />
                  ) : null}
                  {detail.meta.moduleText ? (
                    <>
                      <span className="opacity-40">·</span>
                      <span className="normal-case tracking-normal text-muted-foreground">{detail.meta.moduleText}</span>
                    </>
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <IconButton
                    onClick={() => navigateByPostback(detail.navigation.schedule.prevEventTarget)}
                    disabled={!detail.navigation.schedule.prevEventTarget || navigating}
                    aria-label={t('activityModal.prevActivity')}
                  >
                    <ChevronLeft size={16} />
                  </IconButton>
                  <IconButton
                    onClick={() => navigateByPostback(detail.navigation.schedule.nextEventTarget)}
                    disabled={!detail.navigation.schedule.nextEventTarget || navigating}
                    aria-label={t('activityModal.nextActivity')}
                  >
                    <ChevronRight size={16} />
                  </IconButton>
                  {onSwapViewMode ? (
                    <>
                      <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
                      <IconButton
                        onClick={onSwapViewMode}
                        aria-label={mode === "sheet" ? t('activityModal.swapToModal') : t('activityModal.swapToSheet')}
                        title={mode === "sheet" ? t('activityModal.swapToModal') : t('activityModal.swapToSheet')}
                      >
                        {mode === "sheet" ? <Maximize2 size={16} /> : <PanelRightOpen size={16} />}
                      </IconButton>
                    </>
                  ) : null}
                  <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
                  <IconButton onClick={() => onOpenChange(false)} aria-label={t('activityModal.closeLabel')}>
                    <X size={16} />
                  </IconButton>
                </div>
              </div>

              {/* Title */}
              <h2
                id="activity-detail-title"
                className={cn(
                  "m-0 font-semibold tracking-tight text-balance text-foreground",
                  mode === "sheet" ? "text-3xl leading-tight" : "text-4xl leading-[1.1] max-[720px]:text-3xl",
                )}
              >
                {resolvedTitle}
              </h2>

              {/* Meta row */}
              <div
                className={cn(
                  "flex flex-wrap items-center gap-x-5 gap-y-2.5 text-muted-foreground",
                  mode === "sheet" ? "mt-4 text-base" : "mt-5 text-lg",
                )}
              >
                {metaLine ? (
                  <span className="inline-flex items-center gap-2">
                    <CalendarDays size={16} className="opacity-70" />
                    <span className="text-foreground/85">{detail.meta.dateText}</span>
                  </span>
                ) : null}
                {detail.meta.timeText ? (
                  <span className="inline-flex items-center gap-2">
                    <Clock size={16} className="opacity-70" />
                    <span className="text-foreground/85 [font-variant-numeric:tabular-nums]">{detail.meta.timeText}</span>
                  </span>
                ) : null}
                {detail.meta.room ? (
                  <RoomMeta room={detail.meta.room} roomId={detail.meta.roomId} schoolId={schoolId} />
                ) : null}
                {detail.meta.teachers.length > 0 ? (
                  <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                    <User size={16} className="opacity-70" />
                    {detail.meta.teachers.map((teacher, idx) => (
                      <TeacherMetaChip
                        key={teacher.id || idx}
                        teacher={teacher}
                        displayName={resolveTeacherDisplay(teacher, teacherCache)}
                        schoolId={schoolId}
                        showSeparator={idx > 0}
                      />
                    ))}
                  </span>
                ) : teacherName ? (
                  <span className="inline-flex items-center gap-2">
                    <User size={16} className="opacity-70" />
                    <span className="text-foreground/85">{teacherName}</span>
                  </span>
                ) : null}
                {holdelementId ? (
                  <button
                    type="button"
                    onClick={toggleMembers}
                    className={cn(
                      "ml-auto inline-flex min-h-10 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-base transition-[background-color,color,border-color] duration-150 cursor-pointer active:scale-[0.96]",
                      membersOpen
                        ? "border border-[oklch(0.62_0.14_var(--accent-hue)/0.35)] bg-[oklch(0.62_0.14_var(--accent-hue)/0.12)] text-[oklch(0.4_0.14_var(--accent-hue))] dark:text-[oklch(0.78_0.13_var(--accent-hue))]"
                        : "border border-border text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    <Users size={14} />
                    {t('activityModal.participants')}
                    {members ? <span className="text-sm font-semibold opacity-60">{members.length}</span> : null}
                    <ChevronDown
                      size={14}
                      className={cn("transition-transform duration-200", membersOpen && "rotate-180")}
                    />
                  </button>
                ) : null}
              </div>

              {membersOpen ? (
                <MembersPanel
                  members={members}
                  loading={membersLoading}
                  error={membersError}
                  studentsMap={studentsMap}
                  schoolId={schoolId}
                  accentHue={holdHue}
                />
              ) : null}

              {navError ? (
                <div
                  className="mt-4 flex items-center justify-between gap-2.5 rounded-xl border border-[oklch(0.83_0.07_65)] bg-[oklch(0.97_0.03_65)] px-4 py-3 text-base text-[oklch(0.38_0.08_65)] dark:border-[oklch(0.45_0.06_65)] dark:bg-[oklch(0.22_0.03_65)] dark:text-[oklch(0.82_0.07_65)]"
                  role="status"
                  aria-live="polite"
                >
                  <span>{navError}</span>
                  <div className="inline-flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      className="cursor-pointer rounded-lg border border-[oklch(0.78_0.06_65)] bg-[oklch(0.94_0.04_65)] px-2.5 py-1 text-sm font-semibold text-[oklch(0.36_0.08_65)] transition-[background-color] duration-150 hover:bg-[oklch(0.91_0.05_65)] disabled:cursor-not-allowed disabled:opacity-40 dark:border-[oklch(0.42_0.05_65)] dark:bg-[oklch(0.26_0.03_65)] dark:text-[oklch(0.82_0.06_65)]"
                      onClick={() => navigateByPostback(lastNavTarget)}
                      disabled={!lastNavTarget || navigating}
                    >
                      {t('activityModal.retry')}
                    </button>
                    <button
                      type="button"
                      className="cursor-pointer rounded-lg border border-border bg-background px-2.5 py-1 text-sm font-semibold text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
                      onClick={() => setNavError(null)}
                    >
                      {t('activityModal.closeLabel')}
                    </button>
                  </div>
                </div>
              ) : null}
            </header>

            <div
              className={cn(
                "min-h-0 flex-1 overflow-y-auto overscroll-contain",
                mode === "sheet"
                  ? "px-7 py-6 max-[600px]:px-5 max-[600px]:py-5"
                  : "px-8 py-7 max-[720px]:px-6 max-[720px]:py-5",
              )}
            >
              {!hasContent ? (
                <div className="flex flex-col items-center justify-center gap-3.5 py-16 text-center text-muted-foreground">
                  <FileText size={32} strokeWidth={1.2} />
                  <p className="m-0 text-lg leading-relaxed text-pretty">{t('activityModal.noContent')}</p>
                </div>
              ) : (
                <div className="flex flex-col gap-7">
                  <div
                    className={cn(
                      "grid gap-x-10 gap-y-7",
                      mode === "modal" && hasPrimary && hasSecondary
                        ? "md:[grid-template-columns:minmax(0,1.55fr)_minmax(0,1fr)]"
                        : "grid-cols-1",
                    )}
                  >
                    {hasPrimary ? (
                      <div className="flex min-w-0 flex-col gap-7 animate-[bl-rise_0.36s_cubic-bezier(0.23,1,0.32,1)_40ms_both]">
                        {detail.note ? <NoteSection note={detail.note} onOpenViewer={setViewerItem} /> : null}

                        {(detail.questionnaires?.length ?? 0) > 0 ? (
                          <QuestionnaireSection questionnaires={detail.questionnaires} />
                        ) : null}

                        {detail.homework.length > 0 ? (
                          <Section
                            icon={<BookOpen size={14} />}
                            label={t('activityModal.homework')}
                            count={detail.homework.length}
                            accent
                            action={<HomeworkDoneControl detail={detail} schoolId={schoolId} />}
                          >
                            <div className="flex flex-col gap-3">
                              {detail.homework.map((item) => (
                                <ContentCard key={item.id} item={item} primary onOpenViewer={setViewerItem} />
                              ))}
                            </div>
                          </Section>
                        ) : null}
                      </div>
                    ) : null}

                    {hasSecondary ? (
                      <div className="flex min-w-0 flex-col gap-7 animate-[bl-rise_0.36s_cubic-bezier(0.23,1,0.32,1)_80ms_both]">
                        {detail.presentation.length > 0 ? (
                          <Section icon={<Layers size={14} />} label={t('activityModal.presentation')} count={detail.presentation.length}>
                            <div className="flex flex-col gap-3">
                              {detail.presentation.map((item) => (
                                <ContentCard key={item.id} item={item} onOpenViewer={setViewerItem} />
                              ))}
                            </div>
                          </Section>
                        ) : null}

                        {(detail.otherContent?.length ?? 0) > 0 ? (
                          <Section icon={<StickyNote size={14} />} label={t('activityModal.otherContent')} count={detail.otherContent.length}>
                            <div className="flex flex-col gap-3">
                              {detail.otherContent.map((item) => (
                                <ContentCard key={item.id} item={item} onOpenViewer={setViewerItem} />
                              ))}
                            </div>
                          </Section>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  {detail.elevfeedback ? (
                    <ElevfeedbackSection
                      refInfo={detail.elevfeedback}
                      studentsMap={studentsMap}
                      className="mb-0"
                    />
                  ) : null}

                  {detail.related.length > 0 ? (
                    <Section icon={<Link2 size={14} />} label={t('activityModal.related')}>
                      <div className={cn("grid gap-2", mode === "modal" && "md:grid-cols-2")}>
                        {detail.related.map((item, index) => (
                          <RelatedRow key={`${item.label}-${index}`} item={item} />
                        ))}
                      </div>
                    </Section>
                  ) : null}

                  {detail.phase || extraTabs.length > 0 ? (
                    <Section icon={<Link2 size={14} />} label={t('activityModal.activityLinks')}>
                      <div className="flex flex-wrap gap-2">
                        {detail.phase ? (
                          <ActivityLink href={detail.phase.url} icon={<BookOpen size={14} />}>
                            {detail.phase.title}
                          </ActivityLink>
                        ) : null}
                        {extraTabs.map((tab) => (
                          <ActivityLink key={tab.label} href={tab.url} icon={<Link2 size={14} />}>
                            {tab.label}
                          </ActivityLink>
                        ))}
                      </div>
                    </Section>
                  ) : null}
                </div>
              )}
            </div>

            <footer
              className={cn(
                "flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border bg-[color-mix(in_oklch,var(--muted)_30%,transparent)] py-3",
                mode === "sheet" ? "px-7 max-[600px]:px-5" : "px-8 max-[720px]:px-6",
              )}
            >
              <div className="flex items-center gap-1">
                <FooterControl
                  onClick={() => navigateByPostback(detail.navigation.hold.prevEventTarget)}
                  disabled={!detail.navigation.hold.prevEventTarget || navigating}
                  title={t('activityModal.prevHoldActivity')}
                >
                  <ChevronLeft size={15} />
                </FooterControl>
                {detail.navigation.hold.listUrl ? (
                  <a
                    href={detail.navigation.hold.listUrl}
                    data-no-activity-modal="true"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground no-underline transition-colors duration-150 hover:bg-muted hover:text-foreground active:scale-[0.96]"
                    title={t('activityModal.holdActivityList')}
                  >
                    <List size={15} />
                  </a>
                ) : (
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground opacity-30">
                    <List size={15} />
                  </span>
                )}
                <FooterControl
                  onClick={() => navigateByPostback(detail.navigation.hold.nextEventTarget)}
                  disabled={!detail.navigation.hold.nextEventTarget || navigating}
                  title={t('activityModal.nextHoldActivity')}
                >
                  <ChevronRight size={15} />
                </FooterControl>
                <span className={cn("ml-2 text-base text-muted-foreground/80", mode === "sheet" && "hidden", "max-[720px]:hidden")}>
                  {t('activityModal.holdNavLabel')}
                </span>
              </div>

              <a
                href={detail.url}
                data-no-activity-modal="true"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 py-2 text-base text-muted-foreground no-underline transition-colors duration-150 hover:bg-muted hover:text-foreground"
              >
                <ExternalLink size={15} />
                {t('activityModal.openInLectio')}
              </a>
            </footer>
          </>
        )}
      </div>

      <FileViewer item={viewerItem} onClose={closeViewer} />
    </div>
  );

  return createPortal(modal, portalTarget);
}

function IconButton({
  children,
  onClick,
  disabled,
  ...rest
}: {
  children: preact.ComponentChildren;
  onClick?: () => void;
  disabled?: boolean;
  "aria-label"?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-muted hover:text-foreground active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-30 disabled:active:scale-100"
      {...rest}
    >
      {children}
    </button>
  );
}

function FooterControl({
  children,
  onClick,
  disabled,
  title,
}: {
  children: preact.ComponentChildren;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-muted hover:text-foreground active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-30 disabled:active:scale-100"
    >
      {children}
    </button>
  );
}

function Section({
  icon,
  label,
  count,
  accent,
  action,
  children,
}: {
  icon: preact.ComponentChildren;
  label: string;
  count?: number;
  accent?: boolean;
  /** Control at the right end of the heading row (e.g. the homework done toggle). */
  action?: preact.ComponentChildren;
  children: preact.ComponentChildren;
}) {
  const heading = (
      <h3
        className={cn(
          "flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.1em]",
          !action && "mb-3.5",
          accent
            ? "text-[oklch(0.4_0.14_var(--accent-hue))] dark:text-[oklch(0.78_0.13_var(--accent-hue))]"
            : "text-muted-foreground",
        )}
      >
        <span className="opacity-80">{icon}</span>
        {label}
        {typeof count === "number" ? (
          <span
            className={cn(
              "inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-sm font-semibold normal-case tracking-normal",
              accent
                ? "bg-[oklch(0.62_0.14_var(--accent-hue)/0.15)] text-[oklch(0.4_0.14_var(--accent-hue))] dark:text-[oklch(0.82_0.12_var(--accent-hue))]"
                : "bg-muted text-muted-foreground",
            )}
          >
            {count}
          </span>
        ) : null}
      </h3>
  );
  return (
    <section>
      {action ? (
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          {heading}
          {action}
        </div>
      ) : (
        heading
      )}
      {children}
    </section>
  );
}

function ActivityLink({
  href,
  icon,
  children,
}: {
  href: string;
  icon: preact.ComponentChildren;
  children: preact.ComponentChildren;
}) {
  return (
    <a
      href={href}
      data-no-activity-modal="true"
      className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-border bg-background/60 px-3.5 py-1.5 text-base text-muted-foreground no-underline transition-[background-color,color,transform] duration-150 hover:bg-muted hover:text-foreground active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {icon}
      {children}
    </a>
  );
}

function NoteSection({ note, onOpenViewer }: { note: string; onOpenViewer: (item: FileViewerItem) => void }) {
  const { t } = useTranslation();
  const segments = useMemo(() => splitTextLinks(note), [note]);
  const embeds = useMemo(() => visibleEmbeds(extractEmbedsFromText(note)), [note]);
  return (
    <section
      aria-label={t('activityModal.note')}
      className="rounded-xl border border-border bg-[color-mix(in_oklch,var(--muted)_45%,transparent)] px-5 py-4"
    >
      <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.1em] text-muted-foreground">
        <StickyNote size={13} className="opacity-80" />
        {t('activityModal.note')}
      </div>
      <p className="mt-2 m-0 whitespace-pre-wrap overflow-wrap-anywhere text-lg leading-[1.65] text-foreground text-pretty">
        {segments.map((segment, index) =>
          segment.href ? (
            <a
              key={index}
              href={segment.href}
              target="_blank"
              rel="noopener noreferrer"
              data-no-activity-modal="true"
              className="text-[oklch(0.5_0.15_255)] underline underline-offset-2 dark:text-[oklch(0.75_0.06_265)]"
            >
              {segment.text}
            </a>
          ) : (
            segment.text
          ),
        )}
      </p>
      <InlineEmbedList embeds={embeds} onOpenImage={onOpenViewer} className="mt-3" />
    </section>
  );
}

function isEmptyHtml(html: string): boolean {
  const stripped = html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim();
  return stripped.length === 0;
}

/**
 * The in-page viewer item for an attachment link, or null when the link should
 * just open normally. PDFs only open in the viewer when Lectio hosts them (the
 * viewer fetches them through the session queue); images on other hosts load
 * directly.
 */
function buildViewerItem(url: string, name: string): FileViewerItem | null {
  const ext = fileExtension(name) || fileExtension(url);
  const kind = viewerKindForExtension(ext);
  if (!kind) return null;
  if (kind === "pdf" && !isLectioHostedUrl(url, window.location.origin)) return null;
  const urlName = fileNameFromUrl(url);
  const displayName = fileExtension(name) ? name : fileExtension(urlName) ? urlName : name || urlName;
  return { url, name: displayName, ext, kind };
}

function isPlainClick(e: MouseEvent): boolean {
  return !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0);
}

function ContentCard({
  item,
  primary,
  onOpenViewer,
}: {
  item: ActivityHomeworkItem;
  primary?: boolean;
  onOpenViewer: (item: FileViewerItem) => void;
}) {
  const sanitizedContent = useMemo(
    () => (item.contentHtml && !isEmptyHtml(item.contentHtml) ? sanitizeHtml(item.contentHtml) : ""),
    [item.contentHtml],
  );
  const hasContent = sanitizedContent.length > 0;
  const hasImage = !!item.image;
  const titleAsLink = !!item.primaryLink;

  // Previews for YouTube links and direct image links in the text, the link
  // pills and a link-only title. Lectio-hosted files keep opening from their
  // own link (in the viewer), so they get no extra preview.
  const embeds = useMemo(() => {
    const all: InlineEmbed[] = [];
    const seen = new Set<string>();
    const add = (embed: InlineEmbed | null) => {
      if (!embed) return;
      const key = embed.kind === "youtube" ? `yt:${embed.videoId}` : embed.url;
      if (seen.has(key)) return;
      seen.add(key);
      all.push(embed);
    };
    extractEmbedsFromHtml(sanitizedContent).forEach(add);
    item.links.forEach((link) => add(classifyEmbedUrl(link.url, link.label)));
    if (item.primaryLink) add(classifyEmbedUrl(item.primaryLink.url, item.primaryLink.label));
    return visibleEmbeds(all);
  }, [sanitizedContent, item.links, item.primaryLink]);

  // A pill is redundant when the same link already has a preview card, and
  // spørgeskema links have their own card at the top of the overlay.
  const pillLinks = useMemo(() => {
    const embedded = new Set<string>();
    for (const embed of embeds) {
      embedded.add(embed.url);
    }
    return item.links.filter((link) => {
      if (isQuestionnaireUrl(link.url)) return false;
      const embed = classifyEmbedUrl(link.url, link.label);
      return !(embed && embed.kind !== "lectio-file" && embedded.has(embed.url));
    });
  }, [item.links, embeds]);

  const hasLinks = pillLinks.length > 0;
  const hasEmbeds = embeds.length > 0;
  const hasBody = hasContent || hasImage || hasLinks || hasEmbeds;

  const titleViewer = item.primaryLink
    ? buildViewerItem(item.primaryLink.url, item.primaryLink.label || item.title)
    : null;

  // Lectio attachments linked inside the rich text open in the viewer too.
  const onRichTextClick = (e: MouseEvent) => {
    if (!isPlainClick(e)) return;
    const anchor = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor) return;
    const href = anchor.getAttribute("href") || "";
    const embed = classifyEmbedUrl(href, anchor.textContent || "");
    if (embed?.kind !== "lectio-file") return;
    const viewerItem = buildViewerItem(embed.url, embed.fileName);
    if (!viewerItem) return;
    e.preventDefault();
    onOpenViewer(viewerItem);
  };

  const HeadingTag: any = titleAsLink ? "a" : "h4";
  const headingProps: any = titleAsLink
    ? {
        href: item.primaryLink!.url,
        target: "_blank",
        rel: "noopener noreferrer",
        "data-no-activity-modal": "true",
        onClick: titleViewer
          ? (e: MouseEvent) => {
              if (!isPlainClick(e)) return;
              e.preventDefault();
              onOpenViewer(titleViewer);
            }
          : undefined,
      }
    : {};

  return (
    <article
      className={cn(
        "overflow-hidden rounded-xl border border-border bg-background/60 transition-[border-color,box-shadow] duration-200",
        primary && "shadow-[0_2px_0_oklch(0_0_0/0.02),0_1px_2px_oklch(0_0_0/0.06)]",
      )}
    >
      <HeadingTag
        {...headingProps}
        className={cn(
          "m-0 block px-5 py-4 text-lg font-semibold leading-snug text-foreground no-underline text-pretty",
          hasBody && "border-b border-border/70 bg-[color-mix(in_oklch,var(--muted)_45%,transparent)]",
          titleAsLink && "flex items-center gap-2 transition-[background-color] duration-150 hover:bg-muted",
        )}
      >
        {titleAsLink ? <FileText size={15} className="shrink-0 text-muted-foreground" /> : null}
        <span className="min-w-0 break-words">{item.title}</span>
        {titleAsLink ? <ExternalLink size={13} className="ml-auto shrink-0 text-muted-foreground" /> : null}
      </HeadingTag>

      {hasImage ? (
        <button
          type="button"
          onClick={() =>
            onOpenViewer({
              url: item.image!.src,
              name: item.image!.alt || item.title,
              ext: fileExtension(item.image!.src) || fileExtension(item.image!.alt || ""),
              kind: "image",
            })
          }
          className="block w-full cursor-zoom-in border-0 bg-[color-mix(in_oklch,var(--muted)_30%,transparent)] p-0 text-left"
          aria-label={item.image!.alt || item.title}
        >
          <LectioImg
            src={item.image!.src}
            alt={item.image!.alt || item.title}
            loading="lazy"
            className="block max-h-[480px] w-full object-contain"
          />
        </button>
      ) : null}

      {hasContent ? (
        <div
          className="il-activity-rich-text overflow-wrap-anywhere px-5 py-4 text-lg leading-[1.65] text-foreground text-pretty [&_a]:text-[oklch(0.5_0.15_255)] [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-4 [&_h1]:mb-2 [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mb-2 [&_h3]:text-lg [&_h3]:font-semibold [&_img]:mt-2 [&_img]:h-auto [&_img]:max-h-[480px] [&_img]:max-w-full [&_img]:w-auto [&_img]:rounded-lg [&_img]:border [&_img]:border-border [&_img]:object-contain [&_li]:mb-1.5 [&_ol]:my-2.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-2.5 [&_p:last-child]:mb-0 [&_section]:grid [&_section]:gap-3 [&_ul]:my-2.5 [&_ul]:list-disc [&_ul]:pl-5 dark:[&_a]:text-[oklch(0.75_0.06_265)]"
          onClick={onRichTextClick}
          dangerouslySetInnerHTML={{ __html: sanitizedContent }}
        />
      ) : null}

      {hasEmbeds ? (
        <InlineEmbedList
          embeds={embeds}
          onOpenImage={onOpenViewer}
          className={cn("px-5 pb-4", !hasContent && !hasImage && "pt-4")}
        />
      ) : null}

      {hasLinks ? (
        <div className={cn("flex flex-wrap gap-2 px-[1.1rem] pb-[0.85rem] pt-[0.6rem]", !hasContent && !hasImage && !hasEmbeds && "pt-[0.85rem]")}>
          {pillLinks.map((link, index) => {
            const viewerItem = buildViewerItem(link.url, link.label);
            return (
              <a
                key={`${link.url}-${index}`}
                href={link.url}
                data-no-activity-modal="true"
                target="_blank"
                rel="noopener noreferrer"
                onClick={
                  viewerItem
                    ? (e) => {
                        if (!isPlainClick(e as unknown as MouseEvent)) return;
                        e.preventDefault();
                        onOpenViewer(viewerItem);
                      }
                    : undefined
                }
                className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-base text-muted-foreground no-underline transition-colors duration-150 hover:bg-muted hover:text-foreground"
              >
                <FileText size={14} />
                {link.label}
              </a>
            );
          })}
        </div>
      ) : null}
    </article>
  );
}

/**
 * Spørgeskemaer the teacher attached to the lesson. Read-only: the buttons
 * open Lectio's own form, which does the submitting.
 */
function QuestionnaireSection({ questionnaires }: { questionnaires: ActivityQuestionnaire[] }) {
  const { t } = useTranslation();
  return (
    <Section
      icon={<ClipboardList size={14} />}
      label={t('lessonOverlay.questionnaire')}
      count={questionnaires.length > 1 ? questionnaires.length : undefined}
      accent
    >
      <div className="flex flex-col gap-3">
        {questionnaires.map((q) => {
          const finished = q.state === "answered" || q.state === "closed" || q.action !== "answer";
          const label =
            q.action === "results"
              ? t('lessonOverlay.viewResults')
              : q.action === "view" || q.state === "answered" || q.state === "closed"
                ? t('lessonOverlay.viewQuestionnaire')
                : t('lessonOverlay.answerInLectio');
          return (
            <article
              key={q.id}
              data-bl-questionnaire={q.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-[oklch(0.62_0.14_var(--accent-hue)/0.3)] bg-[oklch(0.62_0.14_var(--accent-hue)/0.06)] px-5 py-4"
            >
              <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-[oklch(0.62_0.14_var(--accent-hue)/0.14)] text-[oklch(0.42_0.14_var(--accent-hue))] dark:text-[oklch(0.8_0.12_var(--accent-hue))]">
                <ClipboardList size={18} />
              </span>
              <div className="min-w-0 flex-1 basis-48">
                <h4 className="m-0 text-lg font-semibold leading-snug text-foreground text-pretty break-words">
                  {q.title || t('lessonOverlay.questionnaireFallbackTitle')}
                </h4>
                <p className="m-0 mt-0.5 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
                  {q.state ? (
                    <span className="inline-flex items-center gap-1 font-medium text-foreground/80">
                      <CircleCheck size={13} className="text-[oklch(0.55_0.13_145)]" />
                      {q.state === "answered" ? t('lessonOverlay.stateAnswered') : t('lessonOverlay.stateClosed')}
                    </span>
                  ) : null}
                  {q.action === "answer" && !q.state ? <span>{t('lessonOverlay.questionnaireHint')}</span> : null}
                  {q.resultsUrl ? (
                    <a
                      href={q.resultsUrl}
                      data-no-activity-modal="true"
                      className="font-medium text-[oklch(0.5_0.15_255)] underline underline-offset-2 dark:text-[oklch(0.75_0.06_265)]"
                    >
                      {t('lessonOverlay.results')}
                    </a>
                  ) : null}
                </p>
              </div>
              <a
                href={q.url}
                data-no-activity-modal="true"
                className={cn(
                  "inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg px-4 py-2 text-base font-semibold no-underline transition-[background-color,color,transform] duration-150 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  finished
                    ? "border border-border bg-background text-foreground hover:bg-muted"
                    : "bg-[oklch(0.5_0.17_var(--accent-hue))] text-[oklch(0.99_0_0)] hover:bg-[oklch(0.45_0.17_var(--accent-hue))] dark:bg-[oklch(0.68_0.14_var(--accent-hue))] dark:text-[oklch(0.15_0_0)] dark:hover:bg-[oklch(0.73_0.13_var(--accent-hue))]",
                )}
              >
                {label}
                <ExternalLink size={14} />
              </a>
            </article>
          );
        })}
      </div>
    </Section>
  );
}

/** `14/12-2026` → local Date, else null. */
function parseLectioDate(text: string): Date | null {
  const m = text.match(/(\d{1,2})\/(\d{1,2})-(\d{4})/);
  if (!m) return null;
  const date = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Same synced done-state as Lektier and "I aften" (one tick per lesson, keyed
 * by the lesson's absid). Only on the student's own pages, and only when the
 * lesson's absid is known, so a tick here always matches the Lektier page.
 */
function HomeworkDoneControl({ detail, schoolId }: { detail: ActivityDetail; schoolId: string | null }) {
  const studentId = useMemo(() => getLoggedInUserId(), []);
  const ownPage = useMemo(() => isViewingOwnPage(), []);
  if (!detail.homeworkEntryId || !schoolId || !studentId || !ownPage) return null;
  return (
    <HomeworkDoneToggle detail={detail} entryId={detail.homeworkEntryId} schoolId={schoolId} studentId={studentId} />
  );
}

function HomeworkDoneToggle({
  detail,
  entryId,
  schoolId,
  studentId,
}: {
  detail: ActivityDetail;
  entryId: string;
  schoolId: string;
  studentId: string;
}) {
  const { t } = useTranslation();
  const items = useMemo((): HomeworkDoneItem[] => {
    const lessonDate = parseLectioDate(detail.meta.dateText);
    const title = detail.meta.title && detail.meta.title !== detail.meta.hold ? detail.meta.title : null;
    return [
      {
        key: entryId,
        entryId,
        rpcEntry: () => ({
          displayDate: detail.meta.dateText,
          hold: detail.meta.hold,
          lessonDate: lessonDate ? toLocalISODate(lessonDate) : "",
          note: detail.note || null,
          room: detail.meta.room || null,
          teacher: detail.meta.teacher || null,
          title,
          itemsJson: detail.homework.map((hw, index) => ({
            id: `${entryId}_${index}`,
            text: hw.title,
            file_url: hw.primaryLink?.type === "file" ? hw.primaryLink.url : null,
            activity_url: detail.url,
            note: null,
          })),
        }),
      },
    ];
  }, [detail, entryId]);
  const { doneKeys, toggle } = useSyncedHomeworkDone(items, schoolId, studentId, 'activity_homework_toggle');
  const done = doneKeys.has(entryId);

  return (
    <button
      type="button"
      onClick={() => toggle(items[0])}
      aria-pressed={done}
      aria-label={done ? t('lessonOverlay.markNotDoneAria') : t('lessonOverlay.markDoneAria')}
      data-bl-homework-done={done ? "true" : "false"}
      className={cn(
        "inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 py-1 text-sm font-semibold transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        done
          ? "border-[oklch(0.72_0.1_145)] bg-[oklch(0.95_0.05_145)] text-[oklch(0.38_0.1_145)] hover:bg-[oklch(0.92_0.06_145)] dark:border-[oklch(0.45_0.08_145)] dark:bg-[oklch(0.27_0.05_145)] dark:text-[oklch(0.84_0.1_145)] dark:hover:bg-[oklch(0.3_0.06_145)]"
          : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      {done ? <CircleCheck size={15} /> : <Circle size={15} />}
      {done ? t('lessonOverlay.done') : t('lessonOverlay.markDone')}
    </button>
  );
}

type ActivityLoadFailure = "offline" | "unavailable";

/**
 * Shown instead of the lesson when it could not be fetched for a transient
 * reason. Same card as the Opgaver/Fravær sheets: icon, message, Prøv igen
 * and a plain link to the lesson in Lectio.
 */
function ActivityLoadErrorCard({
  kind,
  mode,
  lectioUrl,
  onRetry,
  onClose,
  onSwapViewMode,
}: {
  kind: ActivityLoadFailure;
  mode: ActivityDetailViewMode;
  lectioUrl: string;
  onRetry: () => void;
  onClose: () => void;
  onSwapViewMode?: () => void;
}) {
  const { t } = useTranslation();
  const Icon = kind === "offline" ? WifiOff : AlertTriangle;
  return (
    <div className="flex flex-1 flex-col" data-bl-activity-load-error={kind}>
      <div className="flex items-center justify-end gap-1.5 px-5 pt-5">
        {onSwapViewMode ? (
          <IconButton
            onClick={onSwapViewMode}
            aria-label={mode === "sheet" ? t("activityModal.swapToModal") : t("activityModal.swapToSheet")}
            title={mode === "sheet" ? t("activityModal.swapToModal") : t("activityModal.swapToSheet")}
          >
            {mode === "sheet" ? <Maximize2 size={16} /> : <PanelRightOpen size={16} />}
          </IconButton>
        ) : null}
        <IconButton onClick={onClose} aria-label={t("activityModal.closeLabel")}>
          <X size={16} />
        </IconButton>
      </div>
      <div className="flex flex-1 items-center justify-center px-8 py-12 max-[600px]:px-5">
        <div
          role="alert"
          className="flex max-w-sm flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card px-6 py-10 text-center"
        >
          <Icon size={28} className="text-muted-foreground" aria-hidden="true" />
          <h2 id="activity-detail-title" className="m-0 text-base font-semibold text-foreground">
            {t("activityModal.loadErrorTitle")}
          </h2>
          <p className="m-0 text-sm text-muted-foreground">
            {kind === "offline" ? t("activityModal.loadErrorOffline") : t("activityModal.loadErrorUnavailable")}
          </p>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-input bg-background px-3 text-sm font-medium text-foreground transition-[color,background-color] duration-150 hover:bg-accent"
              onClick={onRetry}
            >
              <RefreshCw size={15} aria-hidden="true" />
              {t("activityModal.loadErrorRetry")}
            </button>
            <a
              href={lectioUrl}
              data-no-activity-modal="true"
              className="inline-flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium text-muted-foreground no-underline transition-[color,background-color] duration-150 hover:bg-accent hover:text-foreground"
            >
              <ExternalLink size={15} aria-hidden="true" />
              {t("activityModal.loadErrorOpenInLectio")}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

function ModalSkeleton({ mode }: { mode: ActivityDetailViewMode }) {
  return (
    <div className="flex flex-col gap-5 px-8 py-9 max-[720px]:px-6 max-[720px]:py-7">
      <div className="h-3 w-28 rounded-full bg-[linear-gradient(90deg,var(--muted),color-mix(in_oklch,var(--muted)_55%,var(--background)),var(--muted))] bg-size-[200%_100%] animate-[act-sheet-shimmer_1.3s_linear_infinite]" />
      <div className="h-9 w-[60%] rounded-xl bg-[linear-gradient(90deg,var(--muted),color-mix(in_oklch,var(--muted)_55%,var(--background)),var(--muted))] bg-size-[200%_100%] animate-[act-sheet-shimmer_1.3s_linear_infinite]" />
      <div className="h-4 w-[45%] rounded-lg bg-[linear-gradient(90deg,var(--muted),color-mix(in_oklch,var(--muted)_55%,var(--background)),var(--muted))] bg-size-[200%_100%] animate-[act-sheet-shimmer_1.3s_linear_infinite]" />
      <div className={cn("mt-4 grid gap-6", mode === "modal" && "md:[grid-template-columns:1.5fr_1fr]")}>
        <div className="space-y-3">
          <div className="h-3 w-24 rounded-full bg-muted" />
          <div className="h-32 rounded-xl bg-[linear-gradient(90deg,var(--muted),color-mix(in_oklch,var(--muted)_55%,var(--background)),var(--muted))] bg-size-[200%_100%] animate-[act-sheet-shimmer_1.3s_linear_infinite]" />
          <div className="h-20 rounded-xl bg-[linear-gradient(90deg,var(--muted),color-mix(in_oklch,var(--muted)_55%,var(--background)),var(--muted))] bg-size-[200%_100%] animate-[act-sheet-shimmer_1.3s_linear_infinite]" />
        </div>
        <div className="space-y-3">
          <div className="h-3 w-20 rounded-full bg-muted" />
          <div className="h-24 rounded-xl bg-[linear-gradient(90deg,var(--muted),color-mix(in_oklch,var(--muted)_55%,var(--background)),var(--muted))] bg-size-[200%_100%] animate-[act-sheet-shimmer_1.3s_linear_infinite]" />
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: ActivityStatus }) {
  const { t } = useTranslation();
  if (status === "normal") return null;

  const config: Record<
    Exclude<ActivityStatus, "normal">,
    { icon: preact.ComponentChildren; labelKey: string; classes: string }
  > = {
    cancelled: {
      icon: <Ban size={12} />,
      labelKey: "activityModal.statusCancelled",
      classes:
        "text-[oklch(0.42_0.16_25)] bg-[oklch(0.95_0.05_25)] dark:text-[oklch(0.82_0.13_25)] dark:bg-[oklch(0.26_0.06_25)]",
    },
    changed: {
      icon: <RefreshCw size={12} />,
      labelKey: "activityModal.statusChanged",
      classes:
        "text-[oklch(0.45_0.13_70)] bg-[oklch(0.96_0.06_70)] dark:text-[oklch(0.82_0.12_70)] dark:bg-[oklch(0.27_0.06_70)]",
    },
    moved: {
      icon: <ArrowRightLeft size={12} />,
      labelKey: "activityModal.statusMoved",
      classes:
        "text-[oklch(0.45_0.12_220)] bg-[oklch(0.95_0.05_220)] dark:text-[oklch(0.82_0.11_220)] dark:bg-[oklch(0.26_0.06_220)]",
    },
  };

  const cfg = config[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-semibold tracking-[0.06em]",
        cfg.classes,
      )}
    >
      {cfg.icon}
      {t(cfg.labelKey as any)}
    </span>
  );
}

function buildRoomScheduleUrl(roomId: string | null, schoolId: string | null): string | null {
  if (!roomId || !schoolId) return null;
  const numeric = roomId.replace(/^RO/i, "");
  if (!numeric) return null;
  return `/lectio/${schoolId}/SkemaNy.aspx?type=lokale&lokaleid=${numeric}`;
}

function buildTeacherScheduleUrl(teacherId: string | null, schoolId: string | null): string | null {
  if (!teacherId || !schoolId) return null;
  const numeric = teacherId.replace(/^T/i, "");
  if (!numeric) return null;
  return `/lectio/${schoolId}/SkemaNy.aspx?type=laerer&laererid=${numeric}`;
}

function RoomMeta({
  room,
  roomId,
  schoolId,
}: {
  room: string;
  roomId: string | null;
  schoolId: string | null;
}) {
  const url = buildRoomScheduleUrl(roomId, schoolId);
  const inner = (
    <>
      <MapPin size={16} className="opacity-70" />
      <span className="text-foreground/85">{room}</span>
    </>
  );
  if (url) {
    return (
      <a
        href={url}
        data-no-activity-modal="true"
        className="inline-flex items-center gap-2 rounded-md text-foreground/85 no-underline transition-colors duration-150 hover:text-foreground hover:underline hover:underline-offset-2"
      >
        {inner}
      </a>
    );
  }
  return <span className="inline-flex items-center gap-2">{inner}</span>;
}

function TeacherMetaChip({
  teacher,
  displayName,
  schoolId,
  showSeparator,
}: {
  teacher: ActivityTeacherRef;
  displayName: string;
  schoolId: string | null;
  showSeparator: boolean;
}) {
  const url = buildTeacherScheduleUrl(teacher.id, schoolId);
  const label = (
    <span className="text-foreground/85">{displayName || teacher.initials}</span>
  );
  return (
    <>
      {showSeparator ? <span className="opacity-30">·</span> : null}
      {url ? (
        <a
          href={url}
          data-no-activity-modal="true"
          className="rounded-md no-underline transition-colors duration-150 hover:underline hover:underline-offset-2 hover:text-foreground"
        >
          {label}
        </a>
      ) : (
        label
      )}
    </>
  );
}

function resolveTeacherDisplay(
  teacher: ActivityTeacherRef,
  cache: TeacherCache | null,
): string {
  if (cache) {
    const resolved = getTeacherName(cache, teacher.initials);
    if (resolved) return resolved;
  }
  return teacher.initials;
}

function classifyRelatedItem(item: ActivityRelatedItem): "activity" | "document" | "external" | "other" {
  const url = item.url || "";
  if (!url) return "other";
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.origin !== window.location.origin) return "external";
    if (/\/lc\/.*\/res\//i.test(parsed.pathname) || /dokumenthent\.aspx/i.test(parsed.pathname)) {
      return "document";
    }
    if (/aktivitet|skema|lektie/i.test(parsed.pathname)) return "activity";
    return "other";
  } catch {
    return "other";
  }
}

function RelatedRow({ item }: { item: ActivityRelatedItem }) {
  const { t } = useTranslation();
  const kind = classifyRelatedItem(item);
  const Icon =
    kind === "document"
      ? FileText
      : kind === "external"
        ? ExternalLink
        : kind === "activity"
          ? BookOpen
          : Link2;

  const content = (
    <>
      <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <Icon size={14} />
      </span>
      <span className="min-w-0 flex-1 truncate text-lg leading-snug text-foreground">
        {item.label}
      </span>
      {item.url ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-base font-semibold text-[oklch(0.5_0.13_255)] dark:text-[oklch(0.75_0.06_265)]">
          {t('activityModal.openLink')}
          <ExternalLink size={13} />
        </span>
      ) : (
        <span className="text-base text-muted-foreground">&mdash;</span>
      )}
    </>
  );

  if (item.url) {
    return (
      <a
        href={item.url}
        data-no-activity-modal="true"
        className="group flex min-h-12 items-center gap-3 rounded-xl border border-border bg-background/60 px-4 py-3 no-underline transition-[background-color,border-color] duration-150 hover:bg-muted hover:border-[color-mix(in_oklch,var(--border)_120%,var(--foreground)_10%)]"
      >
        {content}
      </a>
    );
  }

  return (
    <div className="flex min-h-12 items-center gap-3 rounded-xl border border-border bg-background/60 px-4 py-3">
      {content}
    </div>
  );
}
