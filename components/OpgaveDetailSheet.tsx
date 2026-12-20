import { useState, useEffect, useRef, useCallback, useMemo } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { captureException } from '@/lib/posthog';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import {
  FileDown,
  Upload,
  X,
  Send,
  AlertTriangle,
  Loader2,
  ExternalLink,
  User,
  Users,
  GraduationCap,
  Clock,
  Hourglass,
  FileText,
  Plus,
  ChevronDown,
  MessageSquare,
  PanelRightOpen,
  Maximize2,
  Sparkles,
  CornerDownLeft,
  ChevronLeft,
} from 'lucide-react';
import { toast } from 'sonner';
import { PinCountdownButton, canPinAssignment, useAssignmentPins } from '@/components/PinCountdownButton';
import {
  fetchOpgaveDetail,
  isMeaningfulAssignmentGrade,
  submitComment,
  addGroupMember,
  removeGroupMember,
  type SubmissionStatus,
  uploadFileAndSubmit,
  LectioSubmissionError,
} from '@/lib/opgave-detail';
import type { OpgaveDetail, AvailableGroupStudent } from '@/lib/opgave-detail';
import { fetchPictureUrl, getCachedPictureUrl, isPictureCacheStale } from '@/lib/findskema-storage';
import { getHoldHue, getHoldDisplayName } from '@/lib/hold-mapping';
import { getExerciseIdFromUrl, loadIgnoredMissingIds } from '@/lib/opgaver-ignored';
import { cacheTeacherReturn, summarizeTeacherReturn } from '@/lib/opgave-return';
import { sanitizeHtml } from '@/lib/sanitize-html';
import { cn } from '@/lib/utils';
import { LectioUploadError } from '@/lib/lectio-file-upload';
import { getDisplayNameFromLookupId, getPictureUrlFromLookupId, useSchoolStudents, type StudentsMap } from '@/lib/supabase/student-lookup';
import { useTranslation, type TFunction } from '@/lib/i18n';
import { countdownApplies, formatDeadlineCountdown, getDeadlineCountdown, minuteTicker } from '@/lib/deadline-countdown';

// ── Types ──────────────────────────────────────────────────────────────

import type { OpgaveEntry } from '@/components/OpgaverPage';
import { keyEventRoot } from '@/lib/key-events';
import { draftContext, useDraft } from '@/lib/use-draft';
import { DraftRestoredNotice } from '@/components/DraftRestoredNotice';
import { LectioImg } from '@/components/LectioImg';
import { openInLectio } from '@/lib/beskeder-route';
import { openInLectioHref } from '@/lib/elevaflevering-route';

const EMPTY_COMMENT_DRAFT = { comment: '' };

interface OpgaveDetailSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: OpgaveEntry | null;
  schoolId: string;
  /**
   * `page` = the full-width assignment page on a direct ElevAflevering link:
   * in the page flow (no portal, backdrop or close button), a "‹ Opgaver"
   * link back and "Åbn i Lectio" through the native flow.
   */
  viewMode?: 'modal' | 'sheet' | 'page';
  onSwapViewMode?: () => void;
  /**
   * Already-parsed detail for `entry.url` (page mode: the current document),
   * shown on first paint instead of fetching the same page again.
   */
  initialDetail?: OpgaveDetail | null;
}

type DerivedStatus = 'mangler' | 'venter' | 'afleveret' | 'bedoemt';

// ── Helpers ────────────────────────────────────────────────────────────

function getGradeHue(grade: string): number {
  const g = grade.trim();
  switch (g) {
    case '12': return 145;
    case '10': return 130;
    case '7': return 85;
    case '4': return 55;
    case '02': return 40;
    case '00': return 25;
    case '-3': return 10;
    default: return 145;
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseAbsencePercent(absence: string): number | null {
  const normalized = absence.replace(/\s| /g, '').replace(',', '.');
  if (!normalized) return null;
  const match = normalized.match(/(\d+(?:\.\d+)?)%?/);
  if (!match) return null;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

// Same rule as the list (OpgaverPage#hasAssignmentFravaer): any status, so a
// late hand-in that Lectio still charges opgavefravær for shows it too.
function hasAssignmentFravaer(entry: Pick<OpgaveEntry, 'status' | 'absence' | 'statusText'>): boolean {
  const absencePercent = parseAbsencePercent(entry.absence);
  if (absencePercent !== null && absencePercent > 0) return true;
  return /frav[æa]r/i.test(entry.statusText);
}

function getAssignmentFravaerLabel(entry: Pick<OpgaveEntry, 'absence'>, fallback: string): string {
  const absencePercent = parseAbsencePercent(entry.absence);
  if (absencePercent === null) return fallback;
  return `${fallback} ${String(absencePercent).replace('.', ',')} %`;
}

function deriveStatus(entry: OpgaveEntry): DerivedStatus {
  if (entry.status === 'mangler') return 'mangler';
  if (entry.status === 'venter') return 'venter';
  if (isMeaningfulAssignmentGrade(entry.grade)) return 'bedoemt';
  return 'afleveret';
}

function formatRelativeDeadline(deadline: Date, now: Date, isMissing: boolean, t: TFunction): string | null {
  if (!deadline || Number.isNaN(deadline.getTime())) return null;
  const diffMs = deadline.getTime() - now.getTime();
  const absMs = Math.abs(diffMs);
  const minutes = Math.floor(absMs / 60_000);
  const hours = Math.floor(absMs / 3_600_000);
  const days = Math.floor(absMs / 86_400_000);

  const sameDay =
    deadline.getFullYear() === now.getFullYear() &&
    deadline.getMonth() === now.getMonth() &&
    deadline.getDate() === now.getDate();

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    deadline.getFullYear() === tomorrow.getFullYear() &&
    deadline.getMonth() === tomorrow.getMonth() &&
    deadline.getDate() === tomorrow.getDate();

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday =
    deadline.getFullYear() === yesterday.getFullYear() &&
    deadline.getMonth() === yesterday.getMonth() &&
    deadline.getDate() === yesterday.getDate();

  if (sameDay) return t('opgaveDetail.deadline.today');
  if (diffMs >= 0 && isTomorrow) return t('opgaveDetail.deadline.tomorrow');
  if (diffMs < 0 && isYesterday) return t('opgaveDetail.deadline.yesterday');

  let unit: string;
  if (days >= 1) {
    unit = days === 1
      ? t('opgaveDetail.deadline.units.dayOne')
      : t('opgaveDetail.deadline.units.day', { n: String(days) });
  } else if (hours >= 1) {
    unit = t('opgaveDetail.deadline.units.hour', { n: String(hours) });
  } else {
    unit = t('opgaveDetail.deadline.units.minute', { n: String(Math.max(minutes, 1)) });
  }
  if (diffMs >= 0) return t('opgaveDetail.deadline.dueIn', { value: unit });
  return isMissing
    ? t('opgaveDetail.deadline.overdueBy', { value: unit })
    : t('opgaveDetail.deadline.wasDueAgo', { value: unit });
}

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50 MB

// ── Component ──────────────────────────────────────────────────────────

export function OpgaveDetailSheet({ open, onOpenChange, entry, schoolId, viewMode = 'sheet', onSwapViewMode, initialDetail = null }: OpgaveDetailSheetProps) {
  const { t } = useTranslation();
  const isPage = viewMode === 'page';
  // The page reuses the wide overview layout of the modal.
  const isModal = viewMode === 'modal' || isPage;
  const [detail, setDetail] = useState<OpgaveDetail | null>(null);
  /** URL `detail` was fetched for: the comment draft only binds to its own assignment. */
  const [detailUrl, setDetailUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<SubmissionStatus | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [ignoredMissing, setIgnoredMissing] = useState(false);
  const [groupAdding, setGroupAdding] = useState(false);
  const [groupRemoving, setGroupRemoving] = useState<string | null>(null);
  const [showAllEntries, setShowAllEntries] = useState(false);
  const [submitFormOpen, setSubmitFormOpen] = useState(false);
  const { studentsMap } = useSchoolStudents(schoolId);
  const { isPinned, togglePin } = useAssignmentPins(schoolId);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Comment draft autosave per assignment (survives session-expiry reloads).
  const commentDraft = useDraft({
    context: entry?.url ? draftContext('opgave', getExerciseIdFromUrl(entry.url) ?? entry.url) : null,
    fields: { comment },
    baseline: EMPTY_COMMENT_DRAFT,
    enabled: open && !!entry?.url && detailUrl === entry.url && !!detail?.hasSubmissionForm,
    onRestore: (fields) => {
      setComment(fields.comment ?? '');
      if (fields.comment) setSubmitFormOpen(true);
    },
  });

  const showDetail = useCallback((url: string, fetched: OpgaveDetail) => {
    setDetail(fetched);
    setDetailUrl(url);
    const summary = summarizeTeacherReturn(fetched);
    cacheTeacherReturn(url, schoolId, summary);
    window.dispatchEvent(new CustomEvent('betterlectio:opgaveReturnUpdated', {
      detail: { url, summary },
    }));
  }, [schoolId]);

  const loadDetail = useCallback(async (url: string) => {
    setError(null);
    setLoading(true);
    try {
      const fetched = await fetchOpgaveDetail(url);
      showDetail(url, fetched);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Ukendt fejl';
      if (message === 'SESSION_EXPIRED') {
        setError(t('opgaveDetail.errors.sessionExpired'));
      } else {
        setError(t('opgaveDetail.errors.fetchFailed'));
      }
    } finally {
      setLoading(false);
    }
  }, [showDetail, t]);

  useEffect(() => {
    if (open && entry?.url) {
      setDetail(null);
      setComment('');
      setSelectedFile(null);
      setSubmitStatus(null);
      setShowAllEntries(false);
      setSubmitFormOpen(false);
      // First paint from the document we already have (no extra GET).
      if (initialDetail) {
        setError(null);
        setLoading(false);
        showDetail(entry.url, initialDetail);
      } else {
        loadDetail(entry.url);
      }

      if (entry.status === 'mangler') {
        const eid = getExerciseIdFromUrl(entry.url);
        if (eid) {
          setIgnoredMissing(loadIgnoredMissingIds(schoolId).has(eid));
        }
      } else {
        setIgnoredMissing(false);
      }
    }
  }, [open, entry?.url, loadDetail]);

  useEffect(() => {
    // A page has nothing to close and must not lock the page scroll.
    if (!open || isPage) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    keyEventRoot().addEventListener('keydown', handleKeyDown);

    // Lock body scroll in modal mode so the centered dialog feels like a modal.
    let prevOverflow: string | null = null;
    if (isModal) {
      prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }

    return () => {
      keyEventRoot().removeEventListener('keydown', handleKeyDown);
      if (isModal) document.body.style.overflow = prevOverflow ?? '';
    };
  }, [open, onOpenChange, isModal, isPage]);

  const handleSubmit = async () => {
    if (!detail || !entry || (!comment.trim() && !selectedFile)) return;
    setSubmitting(true);
    setSubmitStatus(selectedFile ? 'uploading' : 'sending');

    try {
      const outcome = selectedFile
        ? await uploadFileAndSubmit(detail, selectedFile, comment.trim(), schoolId, setSubmitStatus)
        : await submitComment(detail, comment.trim(), setSubmitStatus);

      if (outcome === 'unknown') {
        // The hand-in may have landed but Lectio could not be re-read: keep the
        // form (so nothing is lost) but show the real state instead of a
        // failure that invites a duplicate hand-in.
        toast.warning(t('opgaveDetail.errors.maybeSent'));
        commentDraft.markMaybeSent();
        loadDetail(entry.url);
      } else if (outcome === 'landed') {
        toast.success(t('opgaveDetail.success.entrySent'));
        void commentDraft.clear();
        setComment('');
        setSelectedFile(null);
        setSubmitFormOpen(false);
        loadDetail(entry.url);
        window.dispatchEvent(
          new CustomEvent('betterlectio:opgaveSubmitted', {
            detail: { url: entry.url, exerciseId: getExerciseIdFromUrl(entry.url) },
          }),
        );
      } else {
        toast.error(t('opgaveDetail.errors.sendFailed'));
      }
    } catch (err) {
      if (err instanceof LectioSubmissionError) {
        toast.error(t('opgaveDetail.errors.sendFailed'), {
          description: err.message,
        });
      } else if (err instanceof LectioUploadError) {
        captureException(err, undefined, { source: 'opgave-submit', ...err.telemetry });
        toast.error(t('opgaveDetail.errors.sendFailed'), {
          description: err.code === 'session_expired'
            ? t('opgaveDetail.errors.sessionExpired')
            : err.code === 'lectio_rejected'
              ? t('opgaveDetail.errors.uploadRejected')
              : t('opgaveDetail.errors.uploadUnreadable'),
        });
      } else {
        captureException(err, undefined, { source: 'opgave-submit' });
        toast.error(t('opgaveDetail.errors.sendError'));
      }
    } finally {
      setSubmitting(false);
      setSubmitStatus(null);
    }
  };

  const handleFileDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      if (file.size > MAX_FILE_SIZE) {
        toast.error(t('opgaveDetail.errors.fileTooLarge'));
        return;
      }
      setSelectedFile(file);
    }
  };

  const handleFileSelect = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) {
      if (file.size > MAX_FILE_SIZE) {
        toast.error(t('opgaveDetail.errors.fileTooLarge'));
        return;
      }
      setSelectedFile(file);
    }
    input.value = '';
  };

  const handleAddGroupMember = async (studentValue: string) => {
    if (!detail) return;
    setGroupAdding(true);
    try {
      const updated = await addGroupMember(detail, studentValue);
      if (updated) {
        setDetail(updated);
        toast.success(t('opgaveDetail.success.groupMemberAdded'));
      } else {
        toast.error(t('opgaveDetail.errors.groupAddFailed'));
      }
    } catch {
      toast.error(t('opgaveDetail.errors.groupError'));
    } finally {
      setGroupAdding(false);
    }
  };

  const handleRemoveGroupMember = async (postbackTarget: string, postbackArgument: string, contextCardId: string) => {
    if (!detail) return;
    setGroupRemoving(contextCardId);
    try {
      const updated = await removeGroupMember(detail, postbackTarget, postbackArgument);
      if (updated) {
        setDetail(updated);
        toast.success(t('opgaveDetail.success.groupMemberRemoved'));
      } else {
        toast.error(t('opgaveDetail.errors.groupRemoveFailed'));
      }
    } catch {
      toast.error(t('opgaveDetail.errors.groupError'));
    } finally {
      setGroupRemoving(null);
    }
  };

  const toggleIgnoreMissing = () => {
    if (!entry) return;
    const eid = getExerciseIdFromUrl(entry.url);
    if (!eid) return;

    const ids = loadIgnoredMissingIds(schoolId);
    if (ids.has(eid)) ids.delete(eid);
    else ids.add(eid);

    try {
      localStorage.setItem(`bl-opgaver-ignored-missing-${schoolId}`, JSON.stringify([...ids]));
    } catch { /* ignore */ }

    setIgnoredMissing(ids.has(eid));
  };

  // ── Derived values ──────────────────────────────────────────────────
  const derivedStatus: DerivedStatus | null = entry ? deriveStatus(entry) : null;
  const holdHue = entry ? getHoldHue(entry.hold) : 200;
  const hasFravaer = entry ? hasAssignmentFravaer(entry) : false;
  const fravaerLabel = entry ? getAssignmentFravaerLabel(entry, t('opgaveDetail.absenceRegistered')) : '';

  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    if (!open) return;
    setNowTick(Date.now());
    // The page-wide minute ticker (shared with the Opgaver rows' countdowns).
    return minuteTicker.subscribe(setNowTick);
  }, [open]);

  // Last 24 h before the deadline of work not handed in: a live countdown
  // ("om 5 t 12 min", red under 2 h), then "Fristen er overskredet".
  const deadlineCountdown = entry?.deadline && countdownApplies(entry.status)
    ? getDeadlineCountdown(entry.deadline, new Date(nowTick))
    : null;
  const countdownUrgent = deadlineCountdown?.state === 'overdue'
    || (deadlineCountdown?.state === 'upcoming' && deadlineCountdown.urgent);

  const relativeDeadline = useMemo(() => {
    if (!entry?.deadline) return null;
    if (deadlineCountdown) {
      return formatDeadlineCountdown(deadlineCountdown, {
        hoursMinutes: t('opgaverPage.countdownHoursMinutes'),
        hoursOnly: t('opgaverPage.countdownHoursOnly'),
        minutesOnly: t('opgaverPage.countdownMinutesOnly'),
        overdue: t('opgaverPage.countdownOverdue'),
      });
    }
    return formatRelativeDeadline(entry.deadline, new Date(nowTick), entry.status === 'mangler', t);
  }, [entry?.deadline, entry?.status, nowTick, t]);

  const requestedStudentContextCardId = useMemo(() => {
    if (!detail) return '';
    try {
      const studentId = new URL(detail.sourceUrl, window.location.origin).searchParams.get('elevid');
      return studentId ? `S${studentId}` : '';
    } catch {
      return '';
    }
  }, [detail]);

  const feedbackStudent = useMemo(() => {
    if (!detail) return null;
    return detail.students.find(student => student.contextCardId === requestedStudentContextCardId)
      || detail.students.find(student => isMeaningfulAssignmentGrade(student.grade) || student.gradeNote.trim() || student.studentNote.trim())
      || detail.students[0]
      || null;
  }, [detail, requestedStudentContextCardId]);

  const awaitingLabel = useMemo(() => {
    const raw = (feedbackStudent?.awaiting || entry?.awaiting || '').trim();
    if (!raw) return '';
    if (/l[aæ]rer/i.test(raw)) return t('opgaveDetail.awaiting.laerer');
    if (/elev/i.test(raw)) return t('opgaveDetail.awaiting.elev');
    return raw;
  }, [feedbackStudent?.awaiting, entry?.awaiting, t]);

  const latestReturn = useMemo(() => {
    if (!detail) return null;
    for (let i = detail.entries.length - 1; i >= 0; i--) {
      if (detail.entries[i].isReturn) return detail.entries[i];
    }
    return null;
  }, [detail]);

  // Every file a teacher returned, newest first. Only the latest return is
  // featured as text, but older corrected files must not hide behind the
  // collapsed timeline ("Vis alle").
  const returnedFiles = useMemo(() => {
    if (!detail) return [] as OpgaveDetail['entries'];
    const seen = new Set<string>();
    return detail.entries
      .filter(item => item.isTeacher && !!item.documentName)
      .reverse()
      .filter(item => {
        const key = `${item.documentUrl}|${item.documentName}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }, [detail]);

  const latestStudentSubmission = useMemo(() => {
    if (!detail) return null;
    for (let i = detail.entries.length - 1; i >= 0; i--) {
      if (!detail.entries[i].isTeacher) return detail.entries[i];
    }
    return null;
  }, [detail]);

  const submittedAgoLabel = useMemo(() => {
    if (derivedStatus !== 'afleveret') return null;
    const raw = latestStudentSubmission?.timestamp?.trim();
    if (!raw) return null;
    // Lectio timestamps look like "28/2-2026 14:03" or "28-2-2026 14:03".
    const match = raw.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:[ ,]+(\d{1,2}):(\d{2}))?/);
    if (!match) return null;
    const [, d, m, y, hh = '0', mm = '0'] = match;
    const year = Number(y) < 100 ? 2000 + Number(y) : Number(y);
    const submittedAt = new Date(year, Number(m) - 1, Number(d), Number(hh), Number(mm));
    if (Number.isNaN(submittedAt.getTime())) return null;

    const now = new Date(nowTick);
    const diffMs = now.getTime() - submittedAt.getTime();
    if (diffMs < 0) return null;

    const minutes = Math.floor(diffMs / 60_000);
    const hours = Math.floor(diffMs / 3_600_000);
    const days = Math.floor(diffMs / 86_400_000);

    const sameDay =
      submittedAt.getFullYear() === now.getFullYear()
      && submittedAt.getMonth() === now.getMonth()
      && submittedAt.getDate() === now.getDate();
    if (sameDay) return t('opgaveDetail.awaiting.submittedToday');

    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const isYesterday =
      submittedAt.getFullYear() === yesterday.getFullYear()
      && submittedAt.getMonth() === yesterday.getMonth()
      && submittedAt.getDate() === yesterday.getDate();
    if (isYesterday) return t('opgaveDetail.awaiting.submittedYesterday');

    let unit: string;
    if (days >= 1) {
      unit = days === 1
        ? t('opgaveDetail.deadline.units.dayOne')
        : t('opgaveDetail.deadline.units.day', { n: String(days) });
    } else if (hours >= 1) {
      unit = t('opgaveDetail.deadline.units.hour', { n: String(hours) });
    } else {
      unit = t('opgaveDetail.deadline.units.minute', { n: String(Math.max(minutes, 1)) });
    }
    return t('opgaveDetail.awaiting.submittedAgo', { value: unit });
  }, [derivedStatus, latestStudentSubmission?.timestamp, nowTick, t]);

  const rawDisplayGrade = (feedbackStudent?.grade || entry?.grade || '').trim();
  const displayGrade = isMeaningfulAssignmentGrade(rawDisplayGrade) ? rawDisplayGrade : '';
  const gradeNote = (feedbackStudent?.gradeNote || entry?.gradeExtra || '').trim();
  // `entry.note` is Lectio's Opgavenote (the assignment instructions), not
  // teacher feedback. It is rendered from `detail.note` in the brief section.
  const studentNote = (feedbackStudent?.studentNote || '').trim();
  const hasTeacherFeedback = !!(
    gradeNote
    || studentNote
    || latestReturn?.comment
    || latestReturn?.documentName
    || returnedFiles.length > 0
  );
  const hasTeacherReturnContent = !!(displayGrade || hasTeacherFeedback);
  const effectiveStatus: DerivedStatus | null = displayGrade ? 'bedoemt' : derivedStatus;

  const showCustomGradeScale = !!detail?.gradeScale
    && detail.gradeScale.trim() !== ''
    && !/^7[-\s]*trin/i.test(detail.gradeScale.trim());

  if (!open) return null;

  const submitLabel =
    submitStatus === 'uploading'
      ? t('opgaveDetail.submit.uploading')
      : submitStatus === 'sending'
        ? t('opgaveDetail.submit.sending')
        : submitStatus === 'verifying'
          ? t('opgaveDetail.submit.verifying')
          : t('opgaveDetail.submit.sending2');

  // The latest teacher response is featured with the other feedback, so don't
  // duplicate it in the timeline.
  const timelineEntries = detail
    ? (hasTeacherFeedback && latestReturn
      ? detail.entries.filter(e => e !== latestReturn)
      : detail.entries)
    : [];
  const visibleEntries = showAllEntries ? timelineEntries : timelineEntries.slice(-3);
  const hiddenEntryCount = Math.max(0, timelineEntries.length - visibleEntries.length);

  const shouldCollapseSubmit = effectiveStatus === 'bedoemt' || effectiveStatus === 'afleveret';
  const submitFormExpanded = !shouldCollapseSubmit || submitFormOpen;

  // ── Shared submission form fields ────────────────────────────────────
  // Identical markup in the sheet footer and the modal's submit section.
  const renderSubmitFields = () => (
    <>
      <DraftRestoredNotice draft={commentDraft} />
      <textarea
        className="min-h-12 w-full resize-none rounded-md border border-border bg-background px-3 py-2 text-base text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/20 disabled:cursor-not-allowed disabled:opacity-60"
        placeholder={t('opgaveDetail.submit.commentPlaceholder')}
        value={comment}
        onInput={(e) => setComment((e.target as HTMLTextAreaElement).value)}
        rows={2}
        disabled={submitting}
      />

      <div
        className={cn(
          "group relative cursor-pointer rounded-xl border border-dashed border-border bg-card px-4 py-3 transition-[color,background-color] duration-150 hover:bg-accent/20",
          dragOver && "border-ring bg-accent/30",
          selectedFile && "border-border bg-background",
          submitting && "cursor-not-allowed opacity-70",
        )}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleFileDrop}
        onClick={() => !selectedFile && fileInputRef.current?.click()}
        role={selectedFile ? undefined : 'button'}
        tabIndex={selectedFile || submitting ? -1 : 0}
        onKeyDown={(event) => {
          if (!selectedFile && !submitting && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        aria-disabled={submitting}
      >
        {selectedFile ? (
          <div className="flex items-center gap-2">
            <FileText size={16} />
            <span className="min-w-0 flex-1 truncate text-base font-medium text-foreground">
              {selectedFile.name}
            </span>
            <span className="shrink-0 text-sm text-muted-foreground">
              {formatFileSize(selectedFile.size)}
            </span>
            <button
              type="button"
              className="ml-1 inline-flex size-7 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-[color,background-color] duration-150 hover:bg-accent hover:text-foreground"
              onClick={(e) => { e.stopPropagation(); setSelectedFile(null); }}
              aria-label={t('opgaveDetail.submit.removeFile')}
            >
              <X size={15} />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-base text-muted-foreground">
            <Upload size={16} />
            <span>{t('opgaveDetail.submit.fileDropLabel')}</span>
          </div>
        )}
      </div>
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={handleFileSelect}
        disabled={submitting}
      />

      <button
        type="button"
        className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-md bg-primary px-4 text-base font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
        disabled={submitting || (!comment.trim() && !selectedFile)}
        onClick={handleSubmit}
      >
        {submitting ? (
          <Loader2 size={16} className="animate-spin" />
        ) : (
          <Send size={16} />
        )}
        {submitting ? submitLabel : t('opgaveDetail.submit.sendButton')}
      </button>
    </>
  );

  // ── Modal-layout content flags ───────────────────────────────────────
  const hasBrief = !!detail && (!!detail.note || detail.descriptionFiles.length > 0);
  const hasGroup = !!detail && (detail.groupMembers.length > 0 || detail.hasGroupForm);
  const hasLeftColumn = hasTeacherReturnContent || hasBrief;
  const hasRightColumn = !!detail && (detail.hasSubmissionForm || hasGroup || timelineEntries.length > 0);
  const emptyCopy = effectiveStatus === 'mangler' || effectiveStatus === 'venter'
    ? t('opgaveDetail.empty.pendingCopy')
    : t('opgaveDetail.empty.otherCopy');
  const accentStyle = { '--accent-hue': holdHue } as Record<string, string | number>;
  const groupMembersContent = detail ? (
    <div className="flex flex-col gap-2.5">
      <p className="m-0 text-sm leading-relaxed text-muted-foreground">
        {t('opgaveDetail.groupSection.description')}
      </p>
      {detail.groupMembers.length > 0 ? detail.groupMembers.map((member, index) => (
        <GroupMemberRow
          key={member.contextCardId || `${member.name}-${index}`}
          member={member}
          schoolId={schoolId}
          studentsMap={studentsMap}
          isCurrentStudent={!!requestedStudentContextCardId && member.contextCardId === requestedStudentContextCardId}
          removing={groupRemoving === (member.contextCardId || member.name)}
          onRemove={member.removePostbackTarget && member.removePostbackArgument !== null
            ? () => handleRemoveGroupMember(
                member.removePostbackTarget!,
                member.removePostbackArgument!,
                member.contextCardId || member.name,
              )
            : undefined
          }
        />
      )) : (
        <div className="rounded-xl border border-dashed border-border bg-background/40 px-4 py-3 text-sm text-muted-foreground">
          {t('opgaveDetail.groupSection.empty')}
        </div>
      )}

      {detail.hasGroupForm && (
        <GroupStudentPicker
          students={detail.availableGroupStudents}
          schoolId={schoolId}
          studentsMap={studentsMap}
          adding={groupAdding}
          onAdd={handleAddGroupMember}
        />
      )}
    </div>
  ) : null;
  const assignmentBriefContent = detail ? (
    <>
      {detail.note && (
        <section className="rounded-2xl border border-border bg-[color-mix(in_oklch,var(--muted)_45%,transparent)] px-5 py-4">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">
            <MessageSquare size={13} className="opacity-80" />
            {t('opgaveDetail.primary.teacherNote')}
          </div>
          <div
            className="mt-2 text-pretty text-base leading-[1.65] text-foreground [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2 [&_li]:mb-1.5 [&_ol]:my-2.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-2.5 [&_p:last-child]:mb-0 [&_ul]:my-2.5 [&_ul]:list-disc [&_ul]:pl-5"
            dangerouslySetInnerHTML={{ __html: sanitizeHtml(detail.note) }}
          />
        </section>
      )}

      {detail.descriptionFiles.length > 0 && (
        <ModalSection icon={<FileText size={14} />} label={t('opgaveDetail.primary.taskFiles')} count={detail.descriptionFiles.length}>
          <div className="flex flex-col gap-2">
            {detail.descriptionFiles.map((file, index) => (
              <a
                key={`${file.url}-${index}`}
                href={file.url}
                target="_blank"
                rel="noopener"
                data-bl-no-instant
                className="group flex items-start gap-3 rounded-xl border border-border bg-background/60 px-3 py-2.5 no-underline transition-[background-color,border-color] duration-150 hover:bg-muted"
              >
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <FileDown size={15} />
                </span>
                <span className="line-clamp-2 min-w-0 flex-1 break-words pt-1 text-base font-medium text-foreground">{file.name}</span>
                <ExternalLink size={14} className="mt-2 shrink-0 text-muted-foreground" />
              </a>
            ))}
          </div>
        </ModalSection>
      )}
    </>
  ) : null;

  const sheetContent = (
    <div className="fixed inset-0 z-100 pointer-events-auto">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-[oklch(0_0_0/0.45)] backdrop-blur-sm animate-in fade-in-0 duration-200"
        onClick={() => onOpenChange(false)}
        aria-hidden="true"
      />

      {/* Panel */}
      <div
        className="absolute right-0 top-0 bottom-0 flex w-full max-w-[40rem] flex-col overflow-hidden border-l border-border bg-background shadow-[-12px_0_48px_oklch(0_0_0/0.12)] animate-in slide-in-from-right duration-300 sm:w-[94%]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={entry?.title || t('opgaveDetail.defaultTitle')}
        style={accentStyle}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[3px] bg-[oklch(0.62_0.18_var(--accent-hue))] dark:bg-[oklch(0.7_0.14_var(--accent-hue))]"
        />
        {/* Swap view mode */}
        {onSwapViewMode && (
          <button
            type="button"
            className="absolute right-[3.75rem] top-5 z-10 inline-flex size-9 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-[color,background-color] duration-150 hover:bg-muted hover:text-foreground cursor-pointer"
            onClick={onSwapViewMode}
            aria-label={isModal ? t('opgaveDetail.swapToSheet') : t('opgaveDetail.swapToModal')}
            title={isModal ? t('opgaveDetail.swapToSheet') : t('opgaveDetail.swapToModal')}
          >
            {isModal ? <PanelRightOpen size={18} /> : <Maximize2 size={18} />}
          </button>
        )}

        {/* Close */}
        <button
          type="button"
          className="absolute right-5 top-5 z-10 inline-flex size-9 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-[color,background-color] duration-150 hover:bg-muted hover:text-foreground cursor-pointer"
          onClick={() => onOpenChange(false)}
          aria-label={t('opgaveDetail.closeLabel')}
        >
          <X size={18} />
        </button>

        {/* Header */}
        <div className="shrink-0 border-b border-border px-7 pb-5 pt-7">
          <div className="flex flex-col gap-3">
            <h2 className={cn('text-2xl font-bold tracking-[-0.02em] text-foreground leading-snug', onSwapViewMode ? 'pr-24' : 'pr-12')}>
              {entry?.title || t('opgaveDetail.defaultTitle')}
            </h2>
            {entry && (
              <div className="flex flex-wrap items-center gap-2">
                {effectiveStatus && <StatusChip status={effectiveStatus} t={t} />}
                <span
                  className="inline-flex items-center rounded-md border border-border px-2 py-1 text-sm font-medium text-foreground"
                  style={{ '--hold-hue': holdHue } as any}
                >
                  {getHoldDisplayName(entry.hold)}
                </span>
                {relativeDeadline && (
                  <span className="inline-flex items-center gap-1.5 text-base text-foreground">
                    <Clock size={15} className="text-muted-foreground" />
                    <span className={cn('font-medium', countdownUrgent && 'text-[oklch(0.50_0.20_25)] dark:text-[oklch(0.72_0.17_25)]')} data-bl-countdown={deadlineCountdown?.state}>{relativeDeadline}</span>
                    {(entry.status === 'mangler' || entry.deadline.getTime() >= nowTick) && (
                      <span className="text-muted-foreground">· {entry.deadlineText}</span>
                    )}
                  </span>
                )}
                {detail?.studentTime && (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 text-sm font-medium text-foreground">
                    <Hourglass size={13} className="text-muted-foreground" />
                    {t('opgaveDetail.meta.studentTime', { value: detail.studentTime })}
                  </span>
                )}
                {awaitingLabel && effectiveStatus === 'afleveret' && (
                  <span className="inline-flex items-center rounded-md border border-border bg-muted/60 px-2 py-1 text-sm font-medium text-foreground">
                    {awaitingLabel}
                  </span>
                )}
                {submittedAgoLabel && (
                  <span className="inline-flex items-center rounded-md border border-border bg-background px-2 py-1 text-sm text-muted-foreground">
                    {submittedAgoLabel}
                  </span>
                )}
                {hasFravaer && (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-[oklch(0.72_0.14_25/0.5)] bg-[oklch(0.95_0.03_25)] px-2.5 py-1 text-sm font-semibold text-[oklch(0.42_0.16_25)] dark:border-[oklch(0.58_0.18_25/0.35)] dark:bg-[oklch(0.28_0.03_25/0.75)] dark:text-[oklch(0.79_0.12_25)]" title={entry?.status === 'afleveret' ? t('opgaverPage.fravaerHandedInHint') : undefined}>
                    <AlertTriangle size={14} />
                    {fravaerLabel}
                  </span>
                )}
                {entry.status === 'mangler' && getExerciseIdFromUrl(entry.url) && (
                  <button
                    type="button"
                    className="inline-flex items-center rounded-md border border-input bg-background px-2.5 py-1 text-xs font-medium transition-[color,background-color] duration-150 hover:bg-accent cursor-pointer dark:border-[oklch(0.38_0.004_285)] dark:bg-[oklch(0.2_0.003_285)] dark:text-[oklch(0.66_0.006_285)] dark:hover:border-[oklch(0.5_0.006_285)] dark:hover:bg-[oklch(0.24_0.003_285)] dark:hover:text-[oklch(0.86_0.003_90)]"
                    onClick={toggleIgnoreMissing}
                  >
                    {ignoredMissing ? t('opgaveDetail.showAsMissing') : t('opgaveDetail.ignoreMissing')}
                  </button>
                )}
                {canPinAssignment(entry) && (
                  <PinCountdownButton pinned={isPinned(entry)} onToggle={() => togglePin(entry)} />
                )}
              </div>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-7 py-6">
          {loading && <LoadingSkeleton />}

          {error && (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card px-6 py-10 text-center">
              <AlertTriangle size={28} className="text-muted-foreground" />
              <p className="text-sm text-foreground">{error}</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  className="inline-flex h-9 items-center rounded-md border border-input bg-background px-3 text-sm font-medium text-foreground transition-[color,background-color] duration-150 hover:bg-accent cursor-pointer"
                  onClick={() => entry && loadDetail(entry.url)}
                >
                  {t('opgaveDetail.retry')}
                </button>
                {entry && (
                  <a
                    href={openInLectioHref(entry.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium text-muted-foreground transition-[color,background-color] duration-150 hover:bg-accent hover:text-foreground no-underline"
                  >
                    <ExternalLink size={15} />
                    {t('opgaveDetail.openInLectio')}
                  </a>
                )}
              </div>
            </div>
          )}

          {detail && !loading && !error && (() => {
            const bodyIsEmpty = !hasTeacherReturnContent && !hasBrief && !hasGroup && timelineEntries.length === 0;

            return (
            <>
              {hasTeacherReturnContent && (
                <TeacherReturnPanel
                  grade={displayGrade}
                  gradeNote={gradeNote}
                  studentNote={studentNote}
                  latestReturn={latestReturn}
                  returnedFiles={returnedFiles}
                  t={t}
                />
              )}

              {/* Brief — primary for non-graded */}
              {effectiveStatus !== 'bedoemt' && assignmentBriefContent}

              {/* Empty state — when the teacher has added nothing */}
              {bodyIsEmpty && (
                <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/40 px-6 py-10 text-center">
                  <FileText size={28} className="text-muted-foreground/60" />
                  <h3 className="text-base font-semibold text-foreground">
                    {t('opgaveDetail.empty.title')}
                  </h3>
                  <p className="max-w-sm text-sm text-muted-foreground">
                    {emptyCopy}
                  </p>
                </div>
              )}

              {/* Group members */}
              {hasGroup && (
                <>
                  <Separator />
                  <ModalSection icon={<Users size={14} />} label={t('opgaveDetail.groupSection.title')} count={detail.groupMembers.length}>
                    {groupMembersContent}
                  </ModalSection>
                </>
              )}

              {/* Timeline */}
              {timelineEntries.length > 0 && (
                <>
                  <Separator />
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
                        <FileText size={16} />
                        {t('opgaveDetail.timeline.title')}
                        <span className="ml-1 inline-flex min-w-6 items-center justify-center rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">
                          {timelineEntries.length}
                        </span>
                      </h3>
                      {timelineEntries.length > 3 && (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
                          onClick={() => setShowAllEntries(v => !v)}
                        >
                          {showAllEntries
                            ? t('opgaveDetail.timeline.showFewer')
                            : t('opgaveDetail.timeline.showAll', { n: String(hiddenEntryCount) })}
                        </button>
                      )}
                    </div>
                    <div className="space-y-3">
                      {visibleEntries.map((historyEntry, i) => (
                        <TimelineEntryCard
                          key={`${historyEntry.timestamp}-${i}`}
                          entry={historyEntry}
                          studentsMap={studentsMap}
                          t={t}
                        />
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* Brief — demoted for graded assignments (reference material) */}
              {effectiveStatus === 'bedoemt' && hasBrief && (
                <>
                  <Separator />
                  {assignmentBriefContent}
                </>
              )}

              {/* Meta line — (non-standard) karakterskala · ansvarlig */}
              {(showCustomGradeScale || detail.responsible) && (() => {
                const parts: string[] = [];
                if (showCustomGradeScale) parts.push(detail.gradeScale);
                if (detail.responsible) parts.push(t('opgaveDetail.meta.responsible', { name: detail.responsible }));
                return (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-4 text-sm text-muted-foreground">
                    {parts.map((part, i) => (
                      <span key={i} className="inline-flex items-center gap-3">
                        {i > 0 && <span aria-hidden="true" className="text-muted-foreground/50">·</span>}
                        <span>{part}</span>
                      </span>
                    ))}
                  </div>
                );
              })()}
            </>
            );
          })()}
        </div>

        {/* Footer — submission form + "Åbn i Lectio" */}
        {detail && !error && (
          <div className="shrink-0 border-t border-border bg-background">
            {detail.hasSubmissionForm && shouldCollapseSubmit && !submitFormOpen && (
              <button
                type="button"
                className="flex w-full cursor-pointer items-center justify-center gap-2 px-7 py-3 text-sm font-medium text-muted-foreground transition-[color,background-color] duration-150 hover:bg-accent hover:text-foreground"
                onClick={() => setSubmitFormOpen(true)}
              >
                <Plus size={14} />
                {t('opgaveDetail.submit.addCommentOrFile')}
              </button>
            )}

            {detail.hasSubmissionForm && submitFormExpanded && (
              <div className="space-y-3 px-7 py-5">
                {shouldCollapseSubmit && (
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {t('opgaveDetail.submit.addCommentOrFile')}
                    </span>
                    <button
                      type="button"
                      className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color] duration-150 hover:bg-muted hover:text-foreground cursor-pointer"
                      onClick={() => {
                        setSubmitFormOpen(false);
                        setComment('');
                        setSelectedFile(null);
                      }}
                      aria-label={t('opgaveDetail.closeLabel')}
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}

                {renderSubmitFields()}
              </div>
            )}

            {entry && (
              <a
                href={openInLectioHref(entry.url)}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  "flex items-center justify-center gap-2 px-7 py-3 text-sm font-medium text-muted-foreground no-underline transition-[color,background-color] duration-150 hover:bg-accent hover:text-foreground",
                  detail.hasSubmissionForm && "border-t border-border",
                )}
              >
                <ExternalLink size={14} />
                {t('opgaveDetail.openInLectio')}
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );

  // "Åbn i Lectio" keeps native Lectio for the rest of that flow (its
  // postbacks too), so the student can finish there. Page mode: same tab.
  // Sheet/modal (and a modified click): a new tab, marked #bl-native.
  const openNative = (event: MouseEvent) => {
    if (!isPage || !entry) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openInLectio(new URL(entry.url, window.location.href).href);
  };
  const openInLectioProps = isPage
    ? { onClick: openNative, 'data-bl-no-instant': true }
    : { target: '_blank', rel: 'noopener noreferrer' };

  // ── Modal layout — wide, horizontal overview (matches schedule modal) ─
  const modalContent = (
    <div
      className={isPage
        ? "relative mx-auto flex w-full max-w-[1080px] flex-col gap-3 px-4 pb-10 pt-4 sm:px-6 sm:pt-6"
        : "fixed inset-0 z-100 flex items-center justify-center pointer-events-auto"}
      role={isPage ? undefined : 'dialog'}
      aria-modal={isPage ? undefined : 'true'}
      aria-label={isPage ? undefined : (entry?.title || t('opgaveDetail.defaultTitle'))}
      style={accentStyle}
      data-bl-opgave-page={isPage ? '' : undefined}
    >
      {isPage ? (
        <nav className="flex items-center justify-between gap-3" aria-label={t('elevAflevering.navLabel')}>
          <a
            href={`/lectio/${encodeURIComponent(schoolId)}/OpgaverElev.aspx`}
            className="-ml-2 inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm font-medium text-muted-foreground no-underline transition-[color,background-color] duration-150 hover:bg-muted hover:text-foreground"
          >
            <ChevronLeft size={16} aria-hidden="true" />
            {t('elevAflevering.back')}
          </a>
          {entry && (
            <a
              href={openInLectioHref(entry.url)}
              {...openInLectioProps}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-muted-foreground no-underline transition-[color,background-color] duration-150 hover:bg-muted hover:text-foreground"
            >
              <ExternalLink size={15} aria-hidden="true" />
              {t('opgaveDetail.openInLectio')}
            </a>
          )}
        </nav>
      ) : (
        <div
          className="absolute inset-0 bg-[oklch(0_0_0/0.55)] backdrop-blur-md animate-[act-sheet-fade-in_0.18s_ease-out]"
          onClick={() => onOpenChange(false)}
          aria-hidden="true"
        />
      )}

      <div
        className={isPage
          ? "relative flex w-full flex-col overflow-hidden rounded-2xl border border-border bg-card text-foreground shadow-[0_1px_2px_oklch(0_0_0/0.04),0_18px_48px_-36px_oklch(0_0_0/0.28)]"
          : "relative z-10 mx-4 flex w-full max-w-[1080px] max-h-[88vh] flex-col overflow-hidden rounded-2xl border border-border bg-card text-foreground shadow-[0_32px_72px_-24px_oklch(0_0_0/0.45),0_12px_24px_-12px_oklch(0_0_0/0.22)] animate-[bl-act-pop_0.26s_cubic-bezier(0.23,1,0.32,1)] motion-reduce:animate-[act-sheet-fade-in_0.2s_ease-out]"}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Hold-hue accent rail + soft glow behind the hero */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-[oklch(0.62_0.18_var(--accent-hue))] dark:bg-[oklch(0.7_0.14_var(--accent-hue))]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-32 left-1/2 -translate-x-1/2 h-64 w-[640px] rounded-full opacity-50 blur-3xl"
          style={{ background: "radial-gradient(closest-side, oklch(0.85 0.16 var(--accent-hue) / 0.45), transparent 70%)" }}
        />

        {loading || (!detail && !error) ? (
          <ModalSkeleton />
        ) : error ? (
          <div className="flex flex-1 flex-col">
            {!isPage && (
            <div className="flex items-center justify-end gap-1.5 px-5 pt-5">
              {onSwapViewMode && (
                <ModalIconButton onClick={onSwapViewMode} aria-label={t('opgaveDetail.swapToSheet')} title={t('opgaveDetail.swapToSheet')}>
                  <PanelRightOpen size={16} />
                </ModalIconButton>
              )}
              <ModalIconButton onClick={() => onOpenChange(false)} aria-label={t('opgaveDetail.closeLabel')}>
                <X size={16} />
              </ModalIconButton>
            </div>
            )}
            <div className="flex flex-1 items-center justify-center px-8 py-12">
              <div className="flex max-w-sm flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card px-6 py-10 text-center">
                <AlertTriangle size={28} className="text-muted-foreground" />
                <p className="text-sm text-foreground">{error}</p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    className="inline-flex h-9 items-center rounded-md border border-input bg-background px-3 text-sm font-medium text-foreground transition-[color,background-color] duration-150 hover:bg-accent cursor-pointer"
                    onClick={() => entry && loadDetail(entry.url)}
                  >
                    {t('opgaveDetail.retry')}
                  </button>
                  {entry && (
                    <a
                      href={openInLectioHref(entry.url)}
                      {...openInLectioProps}
                      className="inline-flex h-9 items-center gap-2 rounded-md px-3 text-sm font-medium text-muted-foreground transition-[color,background-color] duration-150 hover:bg-accent hover:text-foreground no-underline"
                    >
                      <ExternalLink size={15} />
                      {t('opgaveDetail.openInLectio')}
                    </a>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : detail ? (
          <>
            {/* Header — at-a-glance overview */}
            <header className="relative shrink-0 border-b border-border/70 px-8 pb-6 pt-8 max-[720px]:px-6 max-[720px]:pb-5 max-[720px]:pt-7 animate-[bl-rise_0.32s_cubic-bezier(0.23,1,0.32,1)]">
              <div className="mb-4 flex items-start justify-between gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  {effectiveStatus && <StatusChip status={effectiveStatus} t={t} />}
                  {entry && (
                    <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[0.7rem] font-semibold tracking-[0.06em] text-[oklch(0.4_0.14_var(--accent-hue))] bg-[oklch(0.95_0.06_var(--accent-hue))] dark:text-[oklch(0.78_0.13_var(--accent-hue))] dark:bg-[oklch(0.26_0.06_var(--accent-hue))]">
                      <Sparkles size={12} />
                      {getHoldDisplayName(entry.hold)}
                    </span>
                  )}
                  {hasFravaer && (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-[oklch(0.72_0.14_25/0.5)] bg-[oklch(0.95_0.03_25)] px-2.5 py-1 text-sm font-semibold text-[oklch(0.42_0.16_25)] dark:border-[oklch(0.58_0.18_25/0.35)] dark:bg-[oklch(0.28_0.03_25/0.75)] dark:text-[oklch(0.79_0.12_25)]" title={entry?.status === 'afleveret' ? t('opgaverPage.fravaerHandedInHint') : undefined}>
                      <AlertTriangle size={14} />
                      {fravaerLabel}
                    </span>
                  )}
                  {entry?.status === 'mangler' && getExerciseIdFromUrl(entry.url) && (
                    <button
                      type="button"
                      className="inline-flex items-center rounded-md border border-input bg-background px-2.5 py-1 text-xs font-medium transition-[color,background-color] duration-150 hover:bg-accent cursor-pointer dark:border-[oklch(0.38_0.004_285)] dark:bg-[oklch(0.2_0.003_285)] dark:text-[oklch(0.66_0.006_285)] dark:hover:border-[oklch(0.5_0.006_285)] dark:hover:bg-[oklch(0.24_0.003_285)] dark:hover:text-[oklch(0.86_0.003_90)]"
                      onClick={toggleIgnoreMissing}
                    >
                      {ignoredMissing ? t('opgaveDetail.showAsMissing') : t('opgaveDetail.ignoreMissing')}
                    </button>
                  )}
                </div>

                {!isPage && (
                <div className="flex shrink-0 items-center gap-1.5">
                  {onSwapViewMode && (
                    <ModalIconButton onClick={onSwapViewMode} aria-label={t('opgaveDetail.swapToSheet')} title={t('opgaveDetail.swapToSheet')}>
                      <PanelRightOpen size={16} />
                    </ModalIconButton>
                  )}
                  <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
                  <ModalIconButton onClick={() => onOpenChange(false)} aria-label={t('opgaveDetail.closeLabel')}>
                    <X size={16} />
                  </ModalIconButton>
                </div>
                )}
              </div>

              {isPage ? (
                <h1 className="m-0 text-3xl font-semibold leading-[1.1] tracking-tight text-balance text-foreground md:text-[2.2rem]">
                  {entry?.title || t('opgaveDetail.defaultTitle')}
                </h1>
              ) : (
                <h2 className="m-0 text-3xl font-semibold leading-[1.1] tracking-tight text-balance text-foreground md:text-[2.2rem]">
                  {entry?.title || t('opgaveDetail.defaultTitle')}
                </h2>
              )}

              <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-base text-muted-foreground">
                {relativeDeadline && (
                  <span className="inline-flex items-center gap-2">
                    <Clock size={16} className="opacity-70" />
                    <span className={cn('font-medium', countdownUrgent ? 'text-[oklch(0.50_0.20_25)] dark:text-[oklch(0.72_0.17_25)]' : 'text-foreground/85')} data-bl-countdown={deadlineCountdown?.state}>{relativeDeadline}</span>
                    {entry && (entry.status === 'mangler' || entry.deadline.getTime() >= nowTick) && (
                      <span className="text-muted-foreground">· {entry.deadlineText}</span>
                    )}
                  </span>
                )}
                {detail.studentTime && (
                  <span className="inline-flex items-center gap-2">
                    <Hourglass size={15} className="opacity-70" />
                    <span className="text-foreground/85">{t('opgaveDetail.meta.studentTime', { value: detail.studentTime })}</span>
                  </span>
                )}
                {detail.responsible && (
                  <span className="inline-flex items-center gap-2">
                    <User size={16} className="opacity-70" />
                    <span className="text-foreground/85">{t('opgaveDetail.meta.responsible', { name: detail.responsible })}</span>
                  </span>
                )}
                {awaitingLabel && effectiveStatus === 'afleveret' && (
                  <span className="inline-flex items-center rounded-md border border-border bg-muted/60 px-2 py-1 text-sm font-medium text-foreground">
                    {awaitingLabel}
                  </span>
                )}
                {submittedAgoLabel && (
                  <span className="inline-flex items-center text-sm text-muted-foreground">{submittedAgoLabel}</span>
                )}
                {entry && canPinAssignment(entry) && (
                  <PinCountdownButton pinned={isPinned(entry)} onToggle={() => togglePin(entry)} />
                )}
              </div>
            </header>

            {/* Body */}
            <div className={cn(
              "px-8 py-7 max-[720px]:px-6 max-[720px]:py-5",
              !isPage && "min-h-0 flex-1 overflow-y-auto overscroll-contain",
            )}>
              {!hasLeftColumn && !hasRightColumn ? (
                <div className="flex flex-col items-center justify-center gap-3 py-16 text-center text-muted-foreground">
                  <FileText size={32} strokeWidth={1.2} />
                  <h3 className="m-0 text-base font-semibold text-foreground">{t('opgaveDetail.empty.title')}</h3>
                  <p className="m-0 max-w-sm text-sm text-pretty">{emptyCopy}</p>
                </div>
              ) : (
                <div
                  className={cn(
                    "grid gap-x-10 gap-y-8",
                    hasLeftColumn && hasRightColumn
                      ? "md:[grid-template-columns:minmax(0,1.55fr)_minmax(0,1fr)]"
                      : "grid-cols-1",
                  )}
                >
                  {/* LEFT — the task & feedback */}
                  {hasLeftColumn && (
                    <div className="flex min-w-0 flex-col gap-7 animate-[bl-rise_0.4s_cubic-bezier(0.23,1,0.32,1)_60ms_both]">
                      {hasTeacherReturnContent && (
                        <TeacherReturnPanel
                          grade={displayGrade}
                          gradeNote={gradeNote}
                          studentNote={studentNote}
                          latestReturn={latestReturn}
                          returnedFiles={returnedFiles}
                          t={t}
                        />
                      )}

                      {assignmentBriefContent}
                    </div>
                  )}

                  {/* RIGHT — your submission & activity */}
                  {hasRightColumn && (
                    <div className="flex min-w-0 flex-col gap-7 animate-[bl-rise_0.4s_cubic-bezier(0.23,1,0.32,1)_120ms_both]">
                      {detail.hasSubmissionForm && !shouldCollapseSubmit && (
                        <ModalSection icon={<Send size={14} />} label={t('opgaveDetail.submit.addCommentOrFile')} accent>
                          <div className="flex flex-col gap-3 rounded-2xl border border-border bg-background/60 p-4">
                            {renderSubmitFields()}
                          </div>
                        </ModalSection>
                      )}

                      {hasGroup && (
                        <ModalSection icon={<Users size={14} />} label={t('opgaveDetail.groupSection.title')} count={detail.groupMembers.length}>
                          {groupMembersContent}
                        </ModalSection>
                      )}

                      {timelineEntries.length > 0 && (
                        <ModalSection
                          icon={<FileText size={14} />}
                          label={t('opgaveDetail.timeline.title')}
                          count={timelineEntries.length}
                          action={timelineEntries.length > 3 ? (
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
                              onClick={() => setShowAllEntries(v => !v)}
                            >
                              {showAllEntries
                                ? t('opgaveDetail.timeline.showFewer')
                                : t('opgaveDetail.timeline.showAll', { n: String(hiddenEntryCount) })}
                            </button>
                          ) : undefined}
                        >
                          <div className="space-y-3">
                            {visibleEntries.map((historyEntry, i) => (
                              <TimelineEntryCard
                                key={`${historyEntry.timestamp}-${i}`}
                                entry={historyEntry}
                                studentsMap={studentsMap}
                                t={t}
                              />
                            ))}
                          </div>
                        </ModalSection>
                      )}

                      {detail.hasSubmissionForm && shouldCollapseSubmit && (
                        submitFormOpen ? (
                          <ModalSection
                            icon={<Send size={14} />}
                            label={t('opgaveDetail.submit.addCommentOrFile')}
                            action={(
                              <button
                                type="button"
                                className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color] duration-150 hover:bg-muted hover:text-foreground cursor-pointer"
                                onClick={() => { setSubmitFormOpen(false); setComment(''); setSelectedFile(null); }}
                                aria-label={t('opgaveDetail.closeLabel')}
                              >
                                <X size={14} />
                              </button>
                            )}
                          >
                            <div className="flex flex-col gap-3 rounded-2xl border border-border bg-background/60 p-4">
                              {renderSubmitFields()}
                            </div>
                          </ModalSection>
                        ) : (
                          <button
                            type="button"
                            className="inline-flex items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-background/40 px-4 py-3 text-sm font-medium text-muted-foreground transition-[color,background-color] duration-150 hover:bg-muted hover:text-foreground cursor-pointer"
                            onClick={() => setSubmitFormOpen(true)}
                          >
                            <Plus size={14} />
                            {t('opgaveDetail.submit.addCommentOrFile')}
                          </button>
                        )
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border bg-[color-mix(in_oklch,var(--muted)_30%,transparent)] px-8 py-3 max-[720px]:px-6">
              <div className="min-w-0 truncate text-sm text-muted-foreground">
                {[
                  showCustomGradeScale ? detail.gradeScale : null,
                  detail.responsible ? t('opgaveDetail.meta.responsible', { name: detail.responsible }) : null,
                ].filter(Boolean).join('  ·  ')}
              </div>
              {entry && (
                <a
                  href={openInLectioHref(entry.url)}
                  {...openInLectioProps}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm text-muted-foreground no-underline transition-colors duration-150 hover:bg-muted hover:text-foreground"
                >
                  <ExternalLink size={15} />
                  {t('opgaveDetail.openInLectio')}
                </a>
              )}
            </footer>
          </>
        ) : null}
      </div>
    </div>
  );

  // The page renders where it is mounted, in the content area's flow.
  if (isPage) return modalContent;
  const portalTarget = document.getElementById('il-root') || document.body;
  return createPortal(isModal ? modalContent : sheetContent, portalTarget);
}

// ── Sub-components ─────────────────────────────────────────────────────

function StatusChip({ status, t }: { status: DerivedStatus; t: TFunction }) {
  const styles: Record<DerivedStatus, string> = {
    mangler: 'border-[oklch(0.72_0.14_25/0.55)] bg-[oklch(0.96_0.03_25)] text-[oklch(0.42_0.18_25)] dark:border-[oklch(0.58_0.18_25/0.4)] dark:bg-[oklch(0.3_0.04_25/0.7)] dark:text-[oklch(0.82_0.14_25)]',
    venter: 'border-[oklch(0.74_0.13_70/0.55)] bg-[oklch(0.97_0.04_70)] text-[oklch(0.44_0.14_70)] dark:border-[oklch(0.6_0.14_70/0.4)] dark:bg-[oklch(0.3_0.04_70/0.65)] dark:text-[oklch(0.84_0.12_70)]',
    afleveret: 'border-border bg-muted/60 text-foreground',
    bedoemt: 'border-[oklch(0.72_0.14_145/0.55)] bg-[oklch(0.96_0.04_145)] text-[oklch(0.36_0.12_145)] dark:border-[oklch(0.58_0.14_145/0.45)] dark:bg-[oklch(0.28_0.04_145/0.55)] dark:text-[oklch(0.82_0.12_145)]',
  };
  const label: Record<DerivedStatus, string> = {
    mangler: t('opgaveDetail.status.mangler'),
    venter: t('opgaveDetail.status.venter'),
    afleveret: t('opgaveDetail.status.afleveret'),
    bedoemt: t('opgaveDetail.status.bedoemt'),
  };
  return (
    <span className={cn(
      "inline-flex items-center rounded-md border px-2.5 py-1 text-sm font-semibold",
      styles[status],
    )}>
      {label[status]}
    </span>
  );
}

function TeacherReturnPanel({
  grade,
  gradeNote,
  studentNote,
  latestReturn,
  returnedFiles,
  t,
}: {
  grade: string;
  gradeNote: string;
  studentNote: string;
  latestReturn: OpgaveDetail['entries'][number] | null;
  returnedFiles: OpgaveDetail['entries'];
  t: TFunction;
}) {
  const hue = grade ? getGradeHue(grade) : 145;
  const hasWrittenFeedback = !!(gradeNote || studentNote || latestReturn?.comment);
  return (
    <section className="overflow-hidden rounded-xl border border-[oklch(0.72_0.12_210/0.5)] bg-card dark:border-[oklch(0.55_0.10_210/0.45)]">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border bg-[oklch(0.96_0.035_210)] px-4 py-3 dark:bg-[oklch(0.25_0.035_210)]">
        <div className="inline-flex items-center gap-2 text-sm font-semibold text-[oklch(0.36_0.14_210)] dark:text-[oklch(0.82_0.11_210)]">
          <CornerDownLeft size={15} aria-hidden />
          {t('opgaveDetail.timeline.teacherReturn')}
        </div>
        {latestReturn && (latestReturn.user || latestReturn.timestamp) && (
          <div className="text-sm text-[oklch(0.43_0.07_210)] dark:text-[oklch(0.74_0.07_210)]">
            {[latestReturn.user, latestReturn.timestamp].filter(Boolean).join(' · ')}
          </div>
        )}
      </header>

      <div className="flex flex-col gap-4 p-4">
        {grade && (
          <div className="flex items-center gap-4">
            <div
              className="flex size-20 shrink-0 items-center justify-center rounded-xl text-3xl font-bold tracking-tight"
              style={{
                background: `oklch(0.96 0.05 ${hue})`,
                color: `oklch(0.32 0.14 ${hue})`,
              }}
            >
              {grade}
            </div>
            <div className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              {t('opgaveDetail.primary.gradeLabel')}
            </div>
          </div>
        )}

        {hasWrittenFeedback && (
          <div className="flex flex-col gap-2 border-t border-border pt-4 first:border-0 first:pt-0">
            <div className="inline-flex items-center gap-2 text-sm font-semibold text-muted-foreground">
              <MessageSquare size={14} aria-hidden />
              {t('opgaveDetail.primary.teacherFeedback')}
            </div>
            {gradeNote && <p className="m-0 whitespace-pre-wrap text-base font-medium leading-relaxed text-foreground">{gradeNote}</p>}
            {studentNote && <p className="m-0 whitespace-pre-wrap text-base leading-relaxed text-foreground">{studentNote}</p>}
            {latestReturn?.comment && <p className="m-0 whitespace-pre-wrap text-base leading-relaxed text-foreground">{latestReturn.comment}</p>}
          </div>
        )}

        {returnedFiles.length > 0 && (
          <div className="flex flex-col gap-2 border-t border-border pt-4">
            <div className="inline-flex items-center gap-2 text-sm font-semibold text-muted-foreground">
              <FileDown size={14} aria-hidden />
              {t('opgaveDetail.primary.returnedFile')}
            </div>
            {returnedFiles.map((file, index) => (
              // A plain same-origin link: the click itself is the GET, exactly
              // like Lectio's own "Dokument" link. Nothing is pre-fetched.
              <a
                key={`${file.documentUrl}-${index}`}
                href={file.documentUrl}
                target="_blank"
                rel="noopener"
                data-bl-no-instant
                className="inline-flex min-h-11 items-center gap-2 self-start rounded-md border border-border bg-background px-3 py-2 text-base font-medium text-foreground no-underline transition-[color,background-color] duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <FileDown size={15} className="shrink-0 text-muted-foreground" />
                <span className="line-clamp-2 min-w-0 break-words">{file.documentName}</span>
                {returnedFiles.length > 1 && file.timestamp && (
                  <span className="shrink-0 text-sm font-normal text-muted-foreground">{file.timestamp}</span>
                )}
              </a>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function TimelineEntryCard({
  entry,
  studentsMap,
  t,
}: {
  entry: OpgaveDetail['entries'][number];
  studentsMap: StudentsMap | null;
  t: TFunction;
}) {
  const displayName = getDisplayNameFromLookupId(studentsMap, entry.userContextCardId, entry.user);
  return (
    <div
      className={cn(
        "rounded-xl border px-4 py-3",
        entry.isReturn
          ? "border-[oklch(0.72_0.12_210/0.55)] bg-[oklch(0.97_0.025_210)] dark:border-[oklch(0.55_0.10_210/0.45)] dark:bg-[oklch(0.24_0.035_210)]"
          : entry.isTeacher
            ? "border-border/70 bg-muted/30"
            : "border-border bg-card",
      )}
    >
      {entry.isReturn && (
        <div className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-[oklch(0.72_0.12_210/0.6)] bg-[oklch(0.98_0.018_210)] px-2 py-0.5 text-xs font-semibold text-[oklch(0.38_0.14_210)] dark:border-[oklch(0.55_0.10_210/0.5)] dark:bg-[oklch(0.29_0.05_210)] dark:text-[oklch(0.82_0.11_210)]">
          <CornerDownLeft size={12} />
          {t('opgaveDetail.timeline.teacherReturn')}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-base font-semibold text-foreground">
          {entry.isTeacher ? <GraduationCap size={14} /> : <User size={14} />}
          {displayName}
        </span>
        <span className="text-sm text-muted-foreground">{entry.timestamp}</span>
      </div>
      {entry.comment && (
        <p className="mt-2 whitespace-pre-wrap text-base text-foreground">{entry.comment}</p>
      )}
      {entry.documentName && (
        <a
          href={entry.documentUrl}
          target="_blank"
          rel="noopener"
          data-bl-no-instant
          className={cn(
            "mt-3 inline-flex items-start gap-2 rounded-md border px-3 py-2 text-base font-medium no-underline transition-[color,background-color] duration-150",
            entry.isReturn
              ? "border-[oklch(0.72_0.12_210/0.5)] bg-background text-foreground hover:bg-[oklch(0.97_0.025_210)] dark:border-[oklch(0.55_0.10_210/0.4)] dark:hover:bg-[oklch(0.29_0.05_210)]"
              : "border-border bg-background text-foreground hover:bg-accent/40",
          )}
        >
          <FileDown size={15} className="mt-0.5 shrink-0" />
          <span className="line-clamp-2 min-w-0 break-words">{entry.documentName}</span>
        </a>
      )}
    </div>
  );
}

// ── Group member with picture ──────────────────────────────────────────

function GroupMemberAvatar({ contextCardId, name, schoolId, size = 32, studentsMap }: {
  contextCardId: string;
  name: string;
  schoolId: string;
  size?: number;
  studentsMap: StudentsMap | null;
}) {
  const [pictureUrl, setPictureUrl] = useState<string | null>(null);
  const displayName = getDisplayNameFromLookupId(studentsMap, contextCardId, name);
  const preferredPictureUrl = getPictureUrlFromLookupId(studentsMap, contextCardId);

  useEffect(() => {
    if (preferredPictureUrl) {
      setPictureUrl(preferredPictureUrl);
      return;
    }
    if (!contextCardId) return;
    const cached = getCachedPictureUrl(contextCardId, { allowStale: true });
    if (cached !== undefined) {
      setPictureUrl(cached);
      if (!isPictureCacheStale(contextCardId)) return;
    }
    fetchPictureUrl(contextCardId, schoolId).then(setPictureUrl);
  }, [contextCardId, preferredPictureUrl, schoolId]);

  const initials = displayName
    .split(/[\s,]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');

  return (
    <div
      className="shrink-0 overflow-hidden rounded-full bg-muted"
      style={{ width: size, height: size }}
    >
      {pictureUrl ? (
        <LectioImg src={pictureUrl} alt="" className="size-full object-cover object-top" loading="lazy" />
      ) : (
        <div className="flex size-full items-center justify-center text-xs font-medium text-muted-foreground">
          {initials}
        </div>
      )}
    </div>
  );
}

function GroupMemberRow({ member, schoolId, removing, onRemove, studentsMap, isCurrentStudent }: {
  member: import('@/lib/opgave-detail').GroupMember;
  schoolId: string;
  removing: boolean;
  onRemove?: () => void;
  studentsMap: StudentsMap | null;
  isCurrentStudent: boolean;
}) {
  const { t } = useTranslation();
  const displayName = getDisplayNameFromLookupId(studentsMap, member.contextCardId, member.name);
  return (
    <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-2.5">
      <GroupMemberAvatar
        contextCardId={member.contextCardId}
        name={displayName}
        schoolId={schoolId}
        studentsMap={studentsMap}
      />
      <span className="min-w-0 flex-1 truncate text-base font-medium text-foreground">
        {displayName}
      </span>
      {isCurrentStudent && (
        <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">
          {t('opgaveDetail.groupSection.you')}
        </span>
      )}
      {onRemove && (
        <button
          type="button"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-[color,background-color] duration-150 hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          onClick={onRemove}
          disabled={removing}
          aria-label={t('opgaveDetail.groupSection.removeLabel', { name: displayName })}
        >
          {removing ? <Loader2 size={14} className="animate-spin" /> : <X size={14} />}
        </button>
      )}
    </div>
  );
}

function GroupStudentPicker({ students, schoolId, adding, onAdd, studentsMap }: {
  students: AvailableGroupStudent[];
  schoolId: string;
  adding: boolean;
  onAdd: (value: string) => void;
  studentsMap: StudentsMap | null;
}) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightIndex, setHighlightIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const hasStudents = students.length > 0;

  const filtered = search
    ? students.filter((s) => s.name.toLowerCase().includes(search.toLowerCase()))
    : students;

  useEffect(() => { setHighlightIndex(0); }, [search]);

  useEffect(() => {
    if (!hasStudents) {
      setIsOpen(false);
      setSearch('');
    }
  }, [hasStudents]);

  useEffect(() => {
    if (!isOpen) return;
    const handle = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const items = listRef.current.children;
    if (items[highlightIndex]) {
      (items[highlightIndex] as HTMLElement).scrollIntoView({ block: 'nearest' });
    }
  }, [highlightIndex, isOpen]);

  const handleKeyDown = (e: KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setHighlightIndex((i) => Math.min(i + 1, filtered.length - 1));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setHighlightIndex((i) => Math.max(i - 1, 0));
        break;
      case 'Enter':
        e.preventDefault();
        if (filtered[highlightIndex]) {
          onAdd(filtered[highlightIndex].value);
          setIsOpen(false);
          setSearch('');
        }
        break;
      case 'Escape':
        e.preventDefault();
        setIsOpen(false);
        break;
    }
  };

  return (
    <div ref={containerRef} className="relative">
      {isOpen ? (
        <div
          className={cn(
            "flex items-center gap-2 rounded-xl border border-dashed border-ring bg-card px-4 py-2.5 ring-2 ring-ring/20 transition-[color,background-color] duration-150",
            adding ? "cursor-not-allowed opacity-70" : "hover:bg-accent/20",
          )}
        >
          {adding ? <Loader2 size={16} className="animate-spin text-muted-foreground" /> : <Plus size={16} className="text-muted-foreground" />}
          <input
            ref={inputRef}
            className="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground"
            placeholder={t('opgaveDetail.groupSection.searchPlaceholder')}
            value={search}
            onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
            onKeyDown={handleKeyDown}
            role="combobox"
            aria-expanded="true"
            aria-controls="opgave-group-student-options"
            aria-autocomplete="list"
          />
          {!adding && <ChevronDown size={16} className="ml-auto rotate-180 text-muted-foreground transition-transform" />}
        </div>
      ) : (
        <button
          type="button"
          className={cn(
            "flex w-full items-center gap-2 rounded-xl border border-dashed border-border bg-card px-4 py-2.5 text-left transition-[color,background-color] duration-150",
            adding || !hasStudents ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-accent/20",
          )}
          onClick={() => {
            if (!adding && hasStudents) {
              setIsOpen(true);
              setTimeout(() => inputRef.current?.focus(), 0);
            }
          }}
          disabled={adding || !hasStudents}
        >
          {adding ? <Loader2 size={16} className="animate-spin text-muted-foreground" /> : <Plus size={16} className="text-muted-foreground" />}
          <span className="text-base text-muted-foreground">
            {adding
              ? t('opgaveDetail.groupSection.adding')
              : hasStudents
                ? t('opgaveDetail.groupSection.addButton')
                : t('opgaveDetail.groupSection.noStudentsAvailable')}
          </span>
          {!adding && <ChevronDown size={16} className="ml-auto text-muted-foreground transition-transform" />}
        </button>
      )}

      {isOpen && (
        <div
          id="opgave-group-student-options"
          className="mt-1 max-h-64 overflow-y-auto rounded-xl border border-border bg-popover shadow-lg"
          role="listbox"
        >
          <div ref={listRef}>
            {filtered.length === 0 ? (
              <div className="px-4 py-3 text-sm text-muted-foreground">{t('opgaveDetail.groupSection.noStudents')}</div>
            ) : (
              filtered.map((student, i) => (
                <GroupStudentOption
                  key={student.value}
                  student={student}
                  schoolId={schoolId}
                  studentsMap={studentsMap}
                  highlighted={i === highlightIndex}
                  onSelect={() => {
                    onAdd(student.value);
                    setIsOpen(false);
                    setSearch('');
                  }}
                  onHover={() => setHighlightIndex(i)}
                />
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function GroupStudentOption({ student, schoolId, highlighted, onSelect, onHover, studentsMap }: {
  student: AvailableGroupStudent;
  schoolId: string;
  highlighted: boolean;
  onSelect: () => void;
  onHover: () => void;
  studentsMap: StudentsMap | null;
}) {
  const contextCardId = `S${student.value}`;
  const displayName = getDisplayNameFromLookupId(studentsMap, contextCardId, student.name);
  return (
    <button
      type="button"
      role="option"
      aria-selected={highlighted}
      className={cn(
        "flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left transition-[color,background-color] duration-150",
        highlighted ? "bg-accent" : "hover:bg-accent/50",
      )}
      onClick={onSelect}
      onMouseEnter={onHover}
    >
      <GroupMemberAvatar
        contextCardId={contextCardId}
        name={displayName}
        schoolId={schoolId}
        size={28}
        studentsMap={studentsMap}
      />
      <span className="min-w-0 flex-1 truncate text-base text-foreground">{displayName}</span>
    </button>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-20 w-full rounded-lg" />
      <Separator />
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-20 w-full rounded-lg" />
      <Skeleton className="h-20 w-full rounded-lg" />
    </div>
  );
}

// ── Modal-layout helpers ───────────────────────────────────────────────

function ModalIconButton({
  children,
  onClick,
  disabled,
  ...rest
}: {
  children: preact.ComponentChildren;
  onClick?: () => void;
  disabled?: boolean;
  'aria-label'?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-muted hover:text-foreground active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-30 disabled:active:scale-100 cursor-pointer"
      {...rest}
    >
      {children}
    </button>
  );
}

function ModalSection({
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
  action?: preact.ComponentChildren;
  children: preact.ComponentChildren;
}) {
  return (
    <section>
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h3
          className={cn(
            "flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.1em]",
            accent
              ? "text-[oklch(0.4_0.14_var(--accent-hue))] dark:text-[oklch(0.78_0.13_var(--accent-hue))]"
              : "text-muted-foreground",
          )}
        >
          <span className="opacity-80">{icon}</span>
          {label}
          {typeof count === "number" && (
            <span
              className={cn(
                "inline-flex h-[1.35rem] min-w-[1.35rem] items-center justify-center rounded-full px-1.5 text-[0.7rem] font-semibold normal-case tracking-normal",
                accent
                  ? "bg-[oklch(0.62_0.14_var(--accent-hue)/0.15)] text-[oklch(0.4_0.14_var(--accent-hue))] dark:text-[oklch(0.82_0.12_var(--accent-hue))]"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {count}
            </span>
          )}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function ModalSkeleton() {
  return (
    <div className="flex flex-col gap-5 px-8 py-9 max-[720px]:px-6 max-[720px]:py-7">
      <Skeleton className="h-3 w-28 rounded-full" />
      <Skeleton className="h-9 w-[55%] rounded-xl" />
      <Skeleton className="h-4 w-[40%] rounded-lg" />
      <div className="mt-4 grid gap-8 md:[grid-template-columns:minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="space-y-3">
          <Skeleton className="h-32 w-full rounded-xl" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
        <div className="space-y-3">
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}
