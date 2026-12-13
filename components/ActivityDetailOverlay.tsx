import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import {
  ArrowRightLeft,
  Ban,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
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
  X,
} from "lucide-react";
import {
  fetchActivityDetail,
  postbackNavigateActivity,
  type ActivityDetail,
  type ActivityHomeworkItem,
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
import {
  Lightbox,
  type LightboxItem,
  extensionFromUrlOrName,
  lightboxKindForExtension,
} from "@/components/Lightbox";
import { keyEventRoot } from '@/lib/key-events';
import { LectioImg } from '@/components/LectioImg';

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
  const [lightboxItem, setLightboxItem] = useState<LightboxItem | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const lightboxOpenRef = useRef(false);
  lightboxOpenRef.current = lightboxItem !== null;

  useEffect(() => {
    if (!open || !url) return;

    let cancelled = false;
    setDetail(null);
    setNavigating(false);
    setNavError(null);
    setLastNavTarget(null);
    setLoading(true);

    fetchActivityDetail(url)
      .then((next) => {
        if (cancelled) return;
        setDetail(next);
      })
      .catch(() => {
        if (cancelled) return;
        onOpenChange(false);
        window.location.href = new URL(url, window.location.origin).href;
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, url, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

    const onKeyDown = (event: KeyboardEvent) => {
      // The nested Lightbox owns its own Escape/keyboard handling while open.
      if (lightboxOpenRef.current) return;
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
    (detail?.homework.length ?? 0) > 0;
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

        {loading || !detail ? (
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
                        {detail.note ? <NoteSection note={detail.note} /> : null}

                        {detail.homework.length > 0 ? (
                          <Section
                            icon={<BookOpen size={14} />}
                            label={t('activityModal.homework')}
                            count={detail.homework.length}
                            accent
                          >
                            <div className="flex flex-col gap-3">
                              {detail.homework.map((item) => (
                                <ContentCard key={item.id} item={item} primary onOpenLightbox={setLightboxItem} />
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
                                <ContentCard key={item.id} item={item} onOpenLightbox={setLightboxItem} />
                              ))}
                            </div>
                          </Section>
                        ) : null}

                        {(detail.otherContent?.length ?? 0) > 0 ? (
                          <Section icon={<StickyNote size={14} />} label={t('activityModal.otherContent')} count={detail.otherContent.length}>
                            <div className="flex flex-col gap-3">
                              {detail.otherContent.map((item) => (
                                <ContentCard key={item.id} item={item} onOpenLightbox={setLightboxItem} />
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

      <Lightbox item={lightboxItem} onClose={() => setLightboxItem(null)} />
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
  children,
}: {
  icon: preact.ComponentChildren;
  label: string;
  count?: number;
  accent?: boolean;
  children: preact.ComponentChildren;
}) {
  return (
    <section>
      <h3
        className={cn(
          "mb-3.5 flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.1em]",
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

function NoteSection({ note }: { note: string }) {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t('activityModal.note')}
      className="rounded-xl border border-border bg-[color-mix(in_oklch,var(--muted)_45%,transparent)] px-5 py-4"
    >
      <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-[0.1em] text-muted-foreground">
        <StickyNote size={13} className="opacity-80" />
        {t('activityModal.note')}
      </div>
      <p className="mt-2 m-0 whitespace-pre-wrap text-lg leading-[1.65] text-foreground text-pretty">{note}</p>
    </section>
  );
}

function isEmptyHtml(html: string): boolean {
  const stripped = html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim();
  return stripped.length === 0;
}

function buildLightboxItem(url: string, name: string): LightboxItem | null {
  const ext = extensionFromUrlOrName(name) || extensionFromUrlOrName(url);
  const kind = lightboxKindForExtension(ext);
  if (!kind) return null;
  return { url, name, ext, kind };
}

function ContentCard({
  item,
  primary,
  onOpenLightbox,
}: {
  item: ActivityHomeworkItem;
  primary?: boolean;
  onOpenLightbox: (item: LightboxItem) => void;
}) {
  const hasContent = item.contentHtml && !isEmptyHtml(item.contentHtml);
  const hasLinks = item.links.length > 0;
  const hasImage = !!item.image;
  const titleAsLink = !!item.primaryLink;
  const hasBody = hasContent || hasImage || hasLinks;

  const titleLightbox = item.primaryLink
    ? buildLightboxItem(item.primaryLink.url, item.primaryLink.label || item.title)
    : null;

  const HeadingTag: any = titleAsLink ? "a" : "h4";
  const headingProps: any = titleAsLink
    ? {
        href: item.primaryLink!.url,
        target: "_blank",
        rel: "noopener noreferrer",
        "data-no-activity-modal": "true",
        onClick: titleLightbox
          ? (e: MouseEvent) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e as any).button === 1) return;
              e.preventDefault();
              onOpenLightbox(titleLightbox);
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
            onOpenLightbox({
              url: item.image!.src,
              name: item.image!.alt || item.title,
              ext: extensionFromUrlOrName(item.image!.src),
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
          dangerouslySetInnerHTML={{ __html: sanitizeHtml(item.contentHtml) }}
        />
      ) : null}

      {hasLinks ? (
        <div className={cn("flex flex-wrap gap-2 px-[1.1rem] pb-[0.85rem] pt-[0.6rem]", !hasContent && !hasImage && "pt-[0.85rem]")}>
          {item.links.map((link, index) => {
            const lightboxItem = buildLightboxItem(link.url, link.label);
            return (
              <a
                key={`${link.url}-${index}`}
                href={link.url}
                data-no-activity-modal="true"
                target="_blank"
                rel="noopener noreferrer"
                onClick={
                  lightboxItem
                    ? (e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e as any).button === 1) return;
                        e.preventDefault();
                        onOpenLightbox(lightboxItem);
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
