import { useEffect, useMemo, useState } from 'preact/hooks';
import { OpgaveDetailSheet } from '@/components/OpgaveDetailSheet';
import type { OpgaveEntry } from '@/components/OpgaverPage';
import { parseOpgaveDetail, type OpgaveDetail } from '@/lib/opgave-detail';
import { summarizeTeacherReturn } from '@/lib/opgave-return';
import { PageHealthError } from '@/lib/page-health';
import { getExerciseIdFromUrl } from '@/lib/opgaver-ignored';
import { ELEVAFLEVERING_PAGE, ELEVAFLEVERING_PARSE_REASON } from '@/lib/elevaflevering-route';
import { useTranslation } from '@/lib/i18n';

export { ELEVAFLEVERING_PARSE_REASON, isElevAfleveringUrl, shouldInjectElevAflevering } from '@/lib/elevaflevering-route';

/**
 * Parse the assignment page Lectio already served (first paint, no extra
 * GET). Throws a PageHealthError (`elevaflevering_parse`) when the document
 * is not a readable assignment page, so safeInject keeps native Lectio.
 */
export function parseElevAfleveringDocument(doc: Document, pageUrl: string): OpgaveDetail {
  // Source `guard`: a page we could not read, not a broken parser contract.
  const fail = () => Object.assign(
    new PageHealthError(ELEVAFLEVERING_PAGE, ELEVAFLEVERING_PARSE_REASON),
    { source: 'guard' as const },
  );
  if (!doc.querySelector('#m_Content_NameLbl')) throw fail();
  if (!doc.querySelector('form#aspnetForm')) throw fail();
  let detail: OpgaveDetail;
  try {
    detail = parseOpgaveDetail(doc, pageUrl);
  } catch {
    throw fail();
  }
  if (!detail.title.trim() || !detail.formTokens.action) throw fail();
  return detail;
}

/** "25/9-2026 20:00" (Lectio's Afleveringsfrist) → local Date, or null. */
export function parseAfleveringsfrist(text: string): Date | null {
  const match = text.trim().match(/^(\d{1,2})[/-](\d{1,2})-(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!match) return null;
  const [, d, m, y, hh = '23', mm = '59'] = match;
  const date = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm));
  return Number.isNaN(date.getTime()) ? null : date;
}

function studentRow(detail: OpgaveDetail): OpgaveDetail['students'][number] | null {
  let elevId = '';
  try {
    elevId = new URL(detail.sourceUrl, 'https://www.lectio.dk/').searchParams.get('elevid') ?? '';
  } catch { /* no elevid */ }
  return detail.students.find((s) => elevId && s.contextCardId === `S${elevId}`) ?? detail.students[0] ?? null;
}

/**
 * The Opgaver row this page is about, from the assignment page alone.
 * The detail page writes "Ikke aflev." for any work not handed in: before
 * the deadline that is Venter, after it Mangler.
 */
export function entryFromDetail(detail: OpgaveDetail, now: Date = new Date()): OpgaveEntry {
  const student = studentRow(detail);
  const [statusPart = '', absencePart = ''] = (student?.statusText ?? '').split('/');
  const statusText = statusPart.trim();
  const absence = (absencePart.match(/Fravær:\s*(.+)$/i)?.[1] ?? '').trim();
  const deadline = parseAfleveringsfrist(detail.deadline) ?? now;
  const lower = statusText.toLowerCase();
  let status: OpgaveEntry['status'];
  if (/ikke\s*aflev|ej\s*aflev|mangler/.test(lower)) status = deadline.getTime() < now.getTime() ? 'mangler' : 'venter';
  else if (/venter|afventer|under behandling/.test(lower)) status = 'venter';
  else if (/aflev|bedømt|rettet|godkendt/.test(lower)) status = 'afleveret';
  else status = 'venter';
  return {
    title: detail.title,
    url: detail.sourceUrl,
    hold: detail.hold,
    deadline,
    deadlineText: detail.deadline,
    studentTime: detail.studentTime,
    status,
    statusText,
    absence,
    awaiting: student?.awaiting ?? '',
    note: '',
    grade: student?.grade ?? '',
    gradeExtra: student?.gradeNote ?? '',
    studentNote: student?.studentNote ?? '',
    teacherReturn: summarizeTeacherReturn(detail),
  };
}

/** The entry as handed in (what the Opgaver list shows after a submit). */
export function markEntrySubmitted(entry: OpgaveEntry): OpgaveEntry {
  if (entry.status === 'afleveret') return entry;
  return { ...entry, status: 'afleveret', statusText: 'Afleveret' };
}

/**
 * Calls `onSubmitted` when the detail sheet reports a hand-in that landed
 * (`betterlectio:opgaveSubmitted`) for this assignment. Returns the unsubscribe.
 */
export function subscribeOpgaveSubmitted(
  target: EventTarget,
  entryUrl: string,
  onSubmitted: () => void,
): () => void {
  const exerciseId = getExerciseIdFromUrl(entryUrl);
  const handler = (e: Event) => {
    const eid = (e as CustomEvent<{ url?: string; exerciseId?: string | null }>).detail?.exerciseId;
    if (exerciseId && eid === exerciseId) onSubmitted();
  };
  target.addEventListener('betterlectio:opgaveSubmitted', handler);
  return () => target.removeEventListener('betterlectio:opgaveSubmitted', handler);
}

interface Props {
  detail: OpgaveDetail;
  schoolId: string;
}

/** BetterLectio's assignment page on a direct ElevAflevering link. */
export function ElevAfleveringPage({ detail, schoolId }: Props) {
  const { t } = useTranslation();
  const baseEntry = useMemo(() => entryFromDetail(detail), [detail]);
  // The sheet refetches its own detail after a hand-in, but the status chip,
  // the overdue text and "Ignorer manglende" come from this entry: flip it to
  // Afleveret when the hand-in lands, like the Opgaver list does.
  const [submitted, setSubmitted] = useState(false);
  useEffect(
    () => subscribeOpgaveSubmitted(window, baseEntry.url, () => setSubmitted(true)),
    [baseEntry.url],
  );
  const entry = useMemo(
    () => (submitted ? markEntrySubmitted(baseEntry) : baseEntry),
    [submitted, baseEntry],
  );

  useEffect(() => {
    try {
      document.title = t('elevAflevering.pageTitle', { title: detail.title });
    } catch { /* title is cosmetic */ }
  }, [detail.title, t]);

  return (
    <OpgaveDetailSheet
      open
      onOpenChange={() => {}}
      entry={entry}
      schoolId={schoolId}
      viewMode="page"
      initialDetail={detail}
    />
  );
}
