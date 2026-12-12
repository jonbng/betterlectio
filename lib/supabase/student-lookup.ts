import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Tables } from '@/database.types';
import { useQuery } from './hooks';
import { invalidateTable } from './cache';
import { hasBetterLectio } from '@/lib/active-user';

export type Student = Tables<'students'>;
export type StudentsMap = Map<string, Student>;

const ADOPTION_SCHOOL_THRESHOLD = 30;
const ADOPTION_CLASS_THRESHOLD = 5;

const STUDENTS_REFRESH_KEY_PREFIX = 'bl-students-last-refresh';
const STUDENTS_REFRESH_TTL_MS = 30_000;

/** Hook that fetches all students from the same school. Returns a Map for O(1) lookups. */
export function useSchoolStudents(schoolId: string, opts?: { refreshOnMount?: boolean }) {
  const [refreshReady, setRefreshReady] = useState(!opts?.refreshOnMount);

  useEffect(() => {
    let cancelled = false;

    if (!opts?.refreshOnMount) {
      setRefreshReady(true);
      return;
    }

    setRefreshReady(false);
    invalidateStudentsCacheIfStale(schoolId)
      .catch(() => false)
      .finally(() => {
        if (!cancelled) setRefreshReady(true);
      });

    return () => {
      cancelled = true;
    };
  }, [schoolId, opts?.refreshOnMount]);

  const { data: students, isLoading } = useQuery<Student[]>({
    schoolId,
    table: 'students',
    select:
      'id,name,lectio_first_name,lectio_last_name,custom_pfp_url,lectio_pfp_url,extension_installed_at,extension_uninstalled_at,last_seen_at,app_installed_at',
    filters: [{ column: 'school_id', op: 'eq', value: Number(schoolId) }],
    order: { column: 'id', ascending: true },
    allPages: true,
    enabled: refreshReady,
  });

  const studentsMap = useMemo(() => {
    if (!students) return null;
    const map = new Map<string, Student>();
    for (const s of students) {
      map.set(s.id, s);
    }
    return map;
  }, [students]);

  return { students, studentsMap, isLoading: !refreshReady || isLoading };
}

/**
 * Hook that checks BetterLectio adoption counts for skip-profile-step logic.
 *
 * "Adoption" here means *currently active* — recent heartbeat & not uninstalled,
 * or has the iOS app. Counting historical installs would inflate adoption in
 * churned schools and wrongly hide the onboarding profile prompt.
 */
export function useAdoptionCounts(
  schoolId: string,
  className: string | null,
): {
  schoolCount: number | null;
  classCount: number | null;
  isLoading: boolean;
} {
  type Row = Pick<
    Student,
    'id' | 'class_name' | 'extension_installed_at' | 'extension_uninstalled_at' | 'last_seen_at' | 'app_installed_at'
  >;

  const { data: schoolStudents, isLoading } = useQuery<Row[]>({
    schoolId,
    table: 'students',
    select: 'id,class_name,extension_installed_at,extension_uninstalled_at,last_seen_at,app_installed_at',
    filters: [{ column: 'school_id', op: 'eq', value: Number(schoolId) }],
    order: { column: 'id', ascending: true },
    allPages: true,
    enabled: Boolean(schoolId),
  });

  const counts = useMemo(() => {
    if (!schoolStudents) return { schoolCount: null, classCount: null };
    let school = 0;
    let cls = 0;
    for (const s of schoolStudents) {
      const isCurrentlyActive = hasBetterLectio(s);
      if (!isCurrentlyActive) continue;
      school++;
      if (className && s.class_name === className) cls++;
    }
    return {
      schoolCount: school,
      classCount: className ? cls : null,
    };
  }, [schoolStudents, className]);

  return {
    schoolCount: counts.schoolCount,
    classCount: counts.classCount,
    isLoading,
  };
}

export { ADOPTION_SCHOOL_THRESHOLD, ADOPTION_CLASS_THRESHOLD };

export async function invalidateStudentsCacheIfStale(
  schoolId: string,
  maxAgeMs: number = STUDENTS_REFRESH_TTL_MS,
): Promise<boolean> {
  const storageKey = `${STUDENTS_REFRESH_KEY_PREFIX}:${schoolId}`;
  const now = Date.now();

  try {
    const raw = localStorage.getItem(storageKey);
    const lastRefresh = raw ? Number(raw) : 0;
    if (Number.isFinite(lastRefresh) && now - lastRefresh < maxAgeMs) {
      return false;
    }

    await invalidateTable(schoolId, 'students');
    localStorage.setItem(storageKey, String(now));
    return true;
  } catch {
    return false;
  }
}

export function getPreferredStudentPictureUrl(
  student: Pick<Student, 'custom_pfp_url' | 'lectio_pfp_url'> | null | undefined,
  fallbackPictureUrl?: string | null,
): string | null {
  // Ordinary school portraits are authenticated Lectio assets. Do not prefer
  // the deprecated Supabase mirror over a live/context-card Lectio URL.
  return student?.custom_pfp_url || fallbackPictureUrl || null;
}

// ── Name protection (navnebeskyttelse) ─────────────────────────────────
// Lectio withholds a name-protected student's name from other students.
// BetterLectio must only ever *restyle* a name Lectio shows this viewer, never
// fill one in from Supabase (feedback 0da63f53). We do not rely on Lectio's
// exact placeholder markup: a Supabase name is used only when the name Lectio
// rendered is a real name and, when we know the student's scraped Lectio first
// name, actually contains it.

const WITHHELD_NAME_PATTERN = /navne\s*beskyt|beskyttet|skjult|anonym|hemmelig|^\s*(ukendt|elev|unknown|n\/a)\s*$/i;

function nameTokens(value: string | null | undefined): string[] {
  return (value ?? '')
    .toLocaleLowerCase('da')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** True when the name Lectio rendered is missing or a placeholder rather than a real name. */
export function isLectioNameWithheld(lectioName: string | null | undefined): boolean {
  const trimmed = lectioName?.trim() ?? '';
  if (!trimmed) return true;
  if (!/\p{L}/u.test(trimmed)) return true;
  return WITHHELD_NAME_PATTERN.test(trimmed);
}

/**
 * May Supabase identity (preferred name, scraped Lectio name, aliases) be shown
 * for this student, given the name Lectio itself rendered to the viewer?
 */
export function canUseSupabaseIdentity(
  student: Pick<Student, 'lectio_first_name'> | null | undefined,
  lectioName: string | null | undefined,
): boolean {
  if (!student) return false;
  if (isLectioNameWithheld(lectioName)) return false;
  const firstToken = nameTokens(student.lectio_first_name)[0];
  if (!firstToken) return true;
  return nameTokens(lectioName).includes(firstToken);
}

export function getPreferredStudentDisplayName(
  student: Pick<Student, 'name' | 'lectio_first_name' | 'lectio_last_name'> | null | undefined,
  fallbackName: string,
): string {
  if (!canUseSupabaseIdentity(student, fallbackName)) return fallbackName;

  const preferredName = student?.name?.trim();
  if (preferredName) return preferredName;

  const lectioName = [student?.lectio_first_name, student?.lectio_last_name]
    .map((part) => part?.trim() || '')
    .filter(Boolean)
    .join(' ');
  return lectioName || fallbackName;
}

export function getStudentNameAliases(
  student: Pick<Student, 'name' | 'lectio_first_name' | 'lectio_last_name'> | null | undefined,
  fallbackName?: string | null,
): string[] {
  const aliases = new Set<string>();

  const addAlias = (value?: string | null) => {
    const trimmed = value?.trim();
    if (trimmed) aliases.add(trimmed);
  };

  addAlias(fallbackName);
  if (!canUseSupabaseIdentity(student, fallbackName)) return [...aliases];

  addAlias(student?.name);
  addAlias(student?.lectio_first_name);
  addAlias(student?.lectio_last_name);

  const lectioFullName = [student?.lectio_first_name, student?.lectio_last_name]
    .map((part) => part?.trim() || '')
    .filter(Boolean)
    .join(' ');
  addAlias(lectioFullName);

  return [...aliases];
}

/** Strip the type prefix (e.g. "S") from a PersonCard ID to get the raw Lectio elevid. Returns null for non-student types. */
export function getStudentIdFromPersonId(personId: string): string | null {
  if (!personId || personId.length < 2) return null;
  const prefix = personId[0];
  if (prefix !== 'S') return null;
  const numericPart = personId.slice(1);
  // Some IDs have additional prefix chars (SC, etc.) — only strip single-char student prefix
  if (!/^\d+$/.test(numericPart)) return null;
  return numericPart;
}

/** Resolve a student row from either a raw student ID or a PersonCard/context-card ID like "S727..." */
export function getStudentFromLookupId(
  studentsMap: StudentsMap | null | undefined,
  lookupId: string | null | undefined,
): Student | null {
  if (!studentsMap || !lookupId) return null;
  const studentId = /^\d+$/.test(lookupId) ? lookupId : getStudentIdFromPersonId(lookupId);
  if (!studentId) return null;
  return studentsMap.get(studentId) || null;
}

export function getPictureUrlFromLookupId(
  studentsMap: StudentsMap | null | undefined,
  lookupId: string | null | undefined,
  fallbackPictureUrl?: string | null,
  /** Name Lectio rendered for this person; when given, a custom picture is only used if Lectio shows a real name. */
  lectioName?: string | null,
): string | null {
  const student = getStudentFromLookupId(studentsMap, lookupId);
  if (lectioName !== undefined && !canUseSupabaseIdentity(student, lectioName)) {
    return fallbackPictureUrl || null;
  }
  return getPreferredStudentPictureUrl(student, fallbackPictureUrl);
}

export function getDisplayNameFromLookupId(
  studentsMap: StudentsMap | null | undefined,
  lookupId: string | null | undefined,
  fallbackName: string,
): string {
  return getPreferredStudentDisplayName(getStudentFromLookupId(studentsMap, lookupId), fallbackName);
}

export function getNameAliasesFromLookupId(
  studentsMap: StudentsMap | null | undefined,
  lookupId: string | null | undefined,
  fallbackName?: string | null,
): string[] {
  return getStudentNameAliases(getStudentFromLookupId(studentsMap, lookupId), fallbackName);
}

/** Format ISO date (YYYY-MM-DD) to Danish format like "9. jan 2008" */
export function formatDanishBirthdate(isoDate: string): string {
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  const [year, month, day] = isoDate.split('-');
  const monthName = MONTHS[parseInt(month, 10) - 1] || month;
  return `${parseInt(day, 10)}. ${monthName} ${year}`;
}
