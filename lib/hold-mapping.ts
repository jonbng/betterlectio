import { looksLikeAcademicClassPrefix } from './class-name';

const STORAGE_KEY = 'bl-hold-mappings';
const LEGACY_STORAGE_KEY = 'il-hold-mappings';
const STORE_VERSION = 3;
const UNMAPPED_HUE = 235;

export interface LessonMapping {
  kind: 'mapping';
  canonicalKey: string;
  defaultName: string;
  displayName: string;
  autoGuessed: boolean;
  colorHue: number | null;
  icon: string | null;
  sampleHoldCode: string | null;
}

export interface HoldMappingRow {
  id: string;
  /**
   * `mapping` = shared subject key (synced per school in Supabase).
   * `hold` = a single hold the dictionary cannot name (cross-class valgfag,
   * custom codes). Hold rows stay on this device so mobile clients reading
   * `school_lesson_mappings` never see per-hold keys.
   */
  kind: 'mapping' | 'hold';
  /** Identity used by Opgaver's subject filters / "skjul fra Opgaver". */
  subjectKey: string;
  codeLabel: string;
  displayName: string;
  autoGuessed: boolean;
  colorHue: number | null;
  effectiveHue: number;
  description: string;
  sortLabel: string;
}

export interface LessonMappingSnapshot extends LessonMapping {
  defaultColorHue: number;
}

export interface SupabaseLessonMappingRow {
  canonical_key: string;
  default_color_hue: number | null;
  default_icon: string | null;
  default_name: string;
  override_color_hue: number | null;
  override_display_name: string | null;
  override_icon: string | null;
  display_color_hue: number | null;
  display_icon: string | null;
  display_name: string;
  is_overridden: boolean;
  mapping_id: string;
  override_id: string | null;
  school_id: number;
  student_id: string | null;
  updated_at: string;
}

interface HoldMappingStore {
  version: 3;
  schoolId: string;
  mappings: Record<string, LessonMapping>;
  updatedAt: number;
}

interface LegacySubjectMapping {
  subjectAbbrev?: string;
  defaultName?: string;
  displayName?: string;
  autoGuessed?: boolean;
  colorHue?: number | null;
  icon?: string | null;
  sampleHoldCode?: string | null;
}

interface LegacyHoldOverride {
  holdCode?: string;
  subjectAbbrev?: string | null;
  defaultName?: string;
  displayName?: string;
  autoGuessed?: boolean;
  colorHue?: number | null;
  icon?: string | null;
}

interface LegacyHoldMappingStore {
  version?: number;
  schoolId?: string;
  subjects?: Record<string, LegacySubjectMapping>;
  holdOverrides?: Record<string, LegacyHoldOverride>;
  updatedAt?: number;
}

type HoldClassification = 'ignored' | 'mapping' | 'fallback';

interface HoldDescriptor {
  holdCode: string;
  prefix: string | null;
  suffix: string;
  classification: HoldClassification;
  canonicalKey: string | null;
  defaultName: string | null;
}

const SUBJECT_DICTIONARY: Record<string, string> = {
  hi: 'Historie',
  ma: 'Matematik',
  da: 'Dansk',
  en: 'Engelsk',
  fy: 'Fysik',
  ke: 'Kemi',
  ty: 'Tysk',
  sa: 'Samfundsfag',
  id: 'Idræt',
  bi: 'Biologi',
  ge: 'Geografi',
  mu: 'Musik',
  bk: 'Billedkunst',
  re: 'Religion',
  fr: 'Fransk',
  frb: 'Fransk',
  frf: 'Fransk',
  sp: 'Spansk',
  fi: 'Filosofi',
  ps: 'Psykologi',
  me: 'Mediefag',
  dr: 'Dramatik',
  nv: 'Naturvidenskab',
  ol: 'Oldtidskundskab',
  la: 'Latin',
  it: 'Informatik',
  de: 'Design',
  bt: 'Bioteknologi',
  bro: 'Brobygning',
  // `er` is ambiguous (Erhvervsøkonomi at STX/HF, Erhvervsjura at HHX); its
  // name is resolved from school evidence in `resolveAmbiguousSubjectName`.
  er: 'Erhvervsøkonomi',
  eø: 'Erhvervsøkonomi',
  ej: 'Erhvervsjura',
  ng: 'Naturgeografi',
  if: 'Informatik',
  ap: 'Almen sprogforståelse',
  at: 'Almen studieforberedelse',
  srp: 'Studieretningsprojekt',
  sro: 'Studieretningsopgave',
  ks: 'Kultur- og samfundsfag',
  ti: 'Teknologi',
  tk: 'Teknikfag',
  ih: 'Idéhistorie',
  st: 'Studievejledning',
  kt: 'Klassens time',
  ff: 'Fælles fagligt',
  tek: 'Teknologi',
  as: 'Astronomi',
  kit: 'Kommunikation/IT',
  mat: 'Matematik',
  pro: 'Programmering',
  fys: 'Fysik',
  pu: 'Produktudvikling',
  sam: 'Samfundsfag',
  skr: 'Skriftlige opgaver',
  ss: 'Statistik',
  bio: 'Biologi',
  geo: 'Geografi',
  inf: 'Informatik',
  his: 'Historie',
  dan: 'Dansk',
  eng: 'Engelsk',
  vø: 'Virksomhedsøkonomi',
  af: 'Afsætning',
  afs: 'Afsætning',
  in: 'Innovation',
  mak: 'Makroøkonomisk analyse',
  idehis: 'Idéhistorie',
  sop: 'Studieområdeprojekt',
};

/**
 * Two-letter codes whose subject differs between school types. They keep their
 * canonical key (so existing per-student overrides keep working) but are never
 * named from the dictionary alone: only Lectio's own subject names (grade
 * report "Fag"), the student's school-type subjects, or a shared school row
 * that was not the legacy dictionary guess may name them.
 */
const AMBIGUOUS_SUBJECT_ALIASES: Record<string, { legacyGuess: string; business: string; general: string }> = {
  er: { legacyGuess: 'Erhvervsøkonomi', business: 'Erhvervsjura', general: 'Erhvervsøkonomi' },
};
/** Subjects that only exist at HHX (business gymnasium). */
const BUSINESS_SCHOOL_KEYS = ['vø', 'af', 'mak'];
/** Subjects that only exist at STX. */
const GENERAL_SCHOOL_KEYS = ['at', 'sro'];

const SUBJECT_NAME_LOOKUP = new Map<string, string>();
const SUBJECT_CANONICAL_KEY_BY_NAME = new Map<string, string>();
for (const [alias, displayName] of Object.entries(SUBJECT_DICTIONARY)) {
  const normalizedName = normalizeKey(displayName);
  SUBJECT_NAME_LOOKUP.set(normalizedName, displayName);
  if (!SUBJECT_CANONICAL_KEY_BY_NAME.has(normalizedName)) {
    SUBJECT_CANONICAL_KEY_BY_NAME.set(normalizedName, alias);
  }
}

const SUBJECT_DEFAULT_HUES: Record<string, number> = {
  da: 8,
  en: 218,
  ty: 52,
  fr: 330,
  sp: 15,
  la: 358,

  hi: 34,
  re: 285,
  sa: 200,
  fi: 272,
  ps: 312,
  if: 248,
  st: 286,
  kt: 24,
  ff: 172,
  ks: 186,
  ol: 40,
  ih: 262,

  ma: 235,
  fy: 248,
  ke: 175,
  bi: 132,
  ge: 95,
  nv: 145,
  ng: 88,
  bt: 160,
  as: 260,

  it: 248,
  ti: 205,
  de: 342,
  me: 318,
  bk: 355,
  mu: 292,
  dr: 25,
  id: 118,
  er: 65,
  vø: 72,
  ss: 225,
  tk: 210,
  kit: 305,
  pro: 242,
  pu: 22,
  skr: 12,
  bro: 155,
  af: 336,
  in: 295,
  mak: 80,

  ap: 48,
  at: 188,
  srp: 280,
  sro: 300,
  sop: 280,
};

const IGNORED_HOLD_PATTERNS = [
  /^alle\b/i,
  /\belever\b/i,
  /\blærere\b/i,
  /\bkost(?:elever|tutor|lærere|skole)?\b/i,
  /\blæsekursus\b/i,
  /\budvalg\b/i,
  /\bråd\b/i,
  /\bguider\b/i,
  /\bbuddies\b/i,
  /\bfrivillig(?:hedskæmpere)?\b/i,
  /\byoga\b/i,
  /\bintro\b/i,
  /\bledelsen\b/i,
  /\bsamarbejdsudvalg\b/i,
  /\balumneråd\b/i,
  /\bskolerådet\b/i,
  /\bkor\b/i,
  /\bai-udvalg\b/i,
];

export const CURATED_HUES = [
  0,
  8,
  15,
  22,
  28,
  34,
  40,
  48,
  52,
  65,
  72,
  80,
  88,
  95,
  108,
  118,
  132,
  145,
  160,
  172,
  175,
  186,
  188,
  200,
  205,
  210,
  218,
  225,
  235,
  242,
  248,
  258,
  272,
  280,
  286,
  295,
  300,
  305,
  312,
  318,
  330,
  336,
  342,
  355,
];

let cachedStore: HoldMappingStore | null = null;

function normalizeWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function normalizeKey(value: string): string {
  return normalizeWhitespace(value).toLocaleLowerCase('da');
}

function hashToHue(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = seed.charCodeAt(i) + ((hash << 5) - hash);
  }
  return CURATED_HUES[Math.abs(hash) % CURATED_HUES.length];
}

function getCurrentSchoolId(): string {
  const match = window.location.pathname.match(/\/lectio\/(\d+)\//);
  return match?.[1] ?? '';
}

function createFreshStore(schoolId: string): HoldMappingStore {
  return {
    version: STORE_VERSION,
    schoolId,
    mappings: {},
    updatedAt: Date.now(),
  };
}

function getCanonicalKeyForSubjectName(subjectName: string): string | null {
  return SUBJECT_CANONICAL_KEY_BY_NAME.get(normalizeKey(subjectName)) ?? null;
}

function resolveCanonicalLesson(value: string): { canonicalKey: string; defaultName: string } | null {
  const normalizedValue = normalizeKey(value);
  if (AMBIGUOUS_SUBJECT_ALIASES[normalizedValue]) {
    return {
      canonicalKey: normalizedValue,
      defaultName: resolveAmbiguousSubjectName(normalizedValue),
    };
  }
  const subjectNameFromAlias = SUBJECT_DICTIONARY[normalizedValue];
  if (subjectNameFromAlias) {
    return {
      canonicalKey: getCanonicalKeyForSubjectName(subjectNameFromAlias) ?? normalizedValue,
      defaultName: subjectNameFromAlias,
    };
  }

  const subjectNameFromFullName = SUBJECT_NAME_LOOKUP.get(normalizedValue);
  if (!subjectNameFromFullName) return null;

  return {
    canonicalKey: getCanonicalKeyForSubjectName(subjectNameFromFullName) ?? normalizedValue,
    defaultName: subjectNameFromFullName,
  };
}

// ── School evidence (Lectio's own subject names) ───────────────────────

const EVIDENCE_STORAGE_KEY = 'bl-hold-subject-evidence';
const HOLD_ENTRIES_STORAGE_KEY = 'bl-hold-entries';
const SEEN_WRITE_INTERVAL_MS = 24 * 60 * 60_000;
/** Subjects not seen in the student's own holds for this long leave the Fag list. */
const STALE_SUBJECT_MS = 120 * 24 * 60 * 60_000;

interface SubjectEvidenceStore {
  version: 1;
  schoolId: string;
  /** Normalized hold code → subject name from Lectio (e.g. grade report "Fag"). */
  holdNames: Record<string, string>;
  /** Ambiguous token (e.g. `er`) → subject name proven by one of the student's holds. */
  tokenNames: Record<string, string>;
  /** Canonical key → last time one of this student's own holds used it. */
  seenAt: Record<string, number>;
  /** Shared school default names for ambiguous keys (from Supabase rows). */
  schoolNames: Record<string, string>;
}

interface HoldEntry {
  holdCode: string;
  defaultName: string;
  displayName: string;
  autoGuessed: boolean;
  colorHue: number | null;
  seenAt: number;
}

interface HoldEntryStore {
  version: 1;
  schoolId: string;
  entries: Record<string, HoldEntry>;
}

let cachedEvidence: SubjectEvidenceStore | null = null;
let cachedHoldEntries: HoldEntryStore | null = null;

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage errors.
  }
}

function loadEvidence(): SubjectEvidenceStore {
  const schoolId = getCurrentSchoolId();
  if (cachedEvidence && cachedEvidence.schoolId === schoolId) return cachedEvidence;
  const parsed = readJson<Partial<SubjectEvidenceStore>>(EVIDENCE_STORAGE_KEY);
  cachedEvidence = parsed && parsed.version === 1 && parsed.schoolId === schoolId
    ? {
        version: 1,
        schoolId,
        holdNames: parsed.holdNames ?? {},
        tokenNames: parsed.tokenNames ?? {},
        seenAt: parsed.seenAt ?? {},
        schoolNames: parsed.schoolNames ?? {},
      }
    : { version: 1, schoolId, holdNames: {}, tokenNames: {}, seenAt: {}, schoolNames: {} };
  return cachedEvidence;
}

function saveEvidence(evidence: SubjectEvidenceStore): void {
  cachedEvidence = evidence;
  writeJson(EVIDENCE_STORAGE_KEY, evidence);
}

function loadHoldEntries(): HoldEntryStore {
  const schoolId = getCurrentSchoolId();
  if (cachedHoldEntries && cachedHoldEntries.schoolId === schoolId) return cachedHoldEntries;
  const parsed = readJson<Partial<HoldEntryStore>>(HOLD_ENTRIES_STORAGE_KEY);
  cachedHoldEntries = parsed && parsed.version === 1 && parsed.schoolId === schoolId && parsed.entries
    ? { version: 1, schoolId, entries: parsed.entries }
    : { version: 1, schoolId, entries: {} };
  return cachedHoldEntries;
}

function saveHoldEntries(store: HoldEntryStore): void {
  cachedHoldEntries = store;
  writeJson(HOLD_ENTRIES_STORAGE_KEY, store);
}

/** "Erhvervsjura B, Mundtlig" → "Erhvervsjura". */
export function subjectNameFromLectioFag(fag: string): string {
  return normalizeWhitespace(fag)
    .replace(/,\s*(?:skriftlig|mundtlig|skr\.?|mdt\.?|praktisk)\s*$/i, '')
    .replace(/\s+(?:[ABC]|[ABC]\d|[ABC]-niveau)$/i, '')
    .trim();
}

function holdTokens(holdCode: string): string[] {
  return normalizeKey(holdCode).split(/[\s_\-/]+/).filter(Boolean);
}

function resolveAmbiguousSubjectName(alias: string): string {
  const rule = AMBIGUOUS_SUBJECT_ALIASES[alias];
  if (!rule) return SUBJECT_DICTIONARY[alias] ?? alias.toLocaleUpperCase('da');
  const evidence = loadEvidence();
  // 1. Lectio itself named one of the student's holds with this code.
  const proven = evidence.tokenNames[alias];
  if (proven) return proven;
  // 2. The student's own subjects reveal the school type.
  const seen = (key: string) => evidence.seenAt[key] !== undefined;
  if (BUSINESS_SCHOOL_KEYS.some(seen)) return rule.business;
  if (GENERAL_SCHOOL_KEYS.some(seen)) return rule.general;
  // 3. A shared school row written with evidence (never the legacy guess).
  const shared = evidence.schoolNames[alias];
  if (shared && shared !== rule.legacyGuess) return shared;
  // 4. Unknown: show Lectio's own code instead of guessing a subject.
  return alias.toLocaleUpperCase('da');
}

/**
 * Learn subject names Lectio itself attaches to holds (grade report "Hold" +
 * "Fag" columns). Used to name ambiguous codes and holds the dictionary does
 * not know. Returns true when something new was learned.
 */
export function learnHoldSubjectNames(pairs: Array<{ hold: string; fag: string }>): boolean {
  const evidence = loadEvidence();
  let changed = false;
  for (const { hold, fag } of pairs) {
    const holdKey = normalizeKey(hold || '');
    const name = subjectNameFromLectioFag(fag || '');
    if (!holdKey || !name || name.length > 80) continue;
    if (evidence.holdNames[holdKey] !== name) {
      evidence.holdNames[holdKey] = name;
      changed = true;
    }
    for (const token of holdTokens(hold)) {
      if (!AMBIGUOUS_SUBJECT_ALIASES[token]) continue;
      if (evidence.tokenNames[token] !== name) {
        evidence.tokenNames[token] = name;
        changed = true;
      }
    }
  }
  if (!changed) return false;
  saveEvidence(evidence);
  refreshAmbiguousDefaults();
  refreshHoldEntryDefaults();
  return true;
}

function markCanonicalKeySeen(canonicalKey: string): void {
  const evidence = loadEvidence();
  const previous = evidence.seenAt[canonicalKey];
  const now = Date.now();
  if (previous !== undefined && now - previous < SEEN_WRITE_INTERVAL_MS) return;
  evidence.seenAt[canonicalKey] = now;
  saveEvidence(evidence);
  // A newly seen school-type subject can settle an ambiguous name.
  if (previous === undefined && (BUSINESS_SCHOOL_KEYS.includes(canonicalKey) || GENERAL_SCHOOL_KEYS.includes(canonicalKey))) {
    refreshAmbiguousDefaults();
  }
}

/** Re-derive default names of ambiguous keys after new evidence arrived. */
function refreshAmbiguousDefaults(): void {
  const store = loadStore();
  let changed = false;
  for (const alias of Object.keys(AMBIGUOUS_SUBJECT_ALIASES)) {
    const mapping = store.mappings[alias];
    if (!mapping) continue;
    const nextDefault = resolveAmbiguousSubjectName(alias);
    if (mapping.defaultName === nextDefault) continue;
    if (mapping.autoGuessed) mapping.displayName = nextDefault;
    mapping.defaultName = nextDefault;
    mapping.autoGuessed = mapping.displayName === nextDefault;
    changed = true;
  }
  if (changed) saveStore(store);
}

function refreshHoldEntryDefaults(): void {
  const holdStore = loadHoldEntries();
  const evidence = loadEvidence();
  let changed = false;
  for (const [key, entry] of Object.entries(holdStore.entries)) {
    const nextDefault = evidence.holdNames[key] ?? entry.holdCode;
    if (entry.defaultName === nextDefault) continue;
    if (entry.autoGuessed) entry.displayName = nextDefault;
    entry.defaultName = nextDefault;
    entry.autoGuessed = entry.displayName === nextDefault;
    changed = true;
  }
  if (changed) saveHoldEntries(holdStore);
}

function migrateLegacyStore(parsed: LegacyHoldMappingStore, schoolId: string): HoldMappingStore {
  const nextStore = createFreshStore(schoolId);

  const upsertMapping = (candidate: Omit<LessonMapping, 'kind' | 'canonicalKey'> & { canonicalKey: string }) => {
    const existing = nextStore.mappings[candidate.canonicalKey];
    if (!existing) {
      nextStore.mappings[candidate.canonicalKey] = {
        kind: 'mapping',
        canonicalKey: candidate.canonicalKey,
        defaultName: candidate.defaultName,
        displayName: candidate.displayName,
        autoGuessed: candidate.autoGuessed,
        colorHue: candidate.colorHue,
        icon: candidate.icon,
        sampleHoldCode: candidate.sampleHoldCode,
      };
      return;
    }

    if (!existing.sampleHoldCode && candidate.sampleHoldCode) {
      existing.sampleHoldCode = candidate.sampleHoldCode;
    }
    if (!existing.icon && candidate.icon) {
      existing.icon = candidate.icon;
    }
    if (existing.colorHue === null && candidate.colorHue !== null) {
      existing.colorHue = candidate.colorHue;
    }
    if (!candidate.autoGuessed && existing.autoGuessed) {
      existing.displayName = candidate.displayName;
      existing.autoGuessed = false;
    }
  };

  for (const mapping of Object.values(parsed.subjects ?? {})) {
    const resolved = resolveCanonicalLesson(mapping.subjectAbbrev ?? mapping.defaultName ?? mapping.displayName ?? '');
    if (!resolved) continue;
    upsertMapping({
      canonicalKey: resolved.canonicalKey,
      defaultName: mapping.defaultName ?? resolved.defaultName,
      displayName: mapping.displayName ?? mapping.defaultName ?? resolved.defaultName,
      autoGuessed: mapping.autoGuessed ?? true,
      colorHue: mapping.colorHue ?? null,
      icon: mapping.icon ?? null,
      sampleHoldCode: mapping.sampleHoldCode ?? null,
    });
  }

  for (const override of Object.values(parsed.holdOverrides ?? {})) {
    const resolved = resolveCanonicalLesson(override.subjectAbbrev ?? override.holdCode ?? override.defaultName ?? override.displayName ?? '');
    if (!resolved) continue;
    upsertMapping({
      canonicalKey: resolved.canonicalKey,
      defaultName: resolved.defaultName,
      displayName: override.displayName ?? override.defaultName ?? resolved.defaultName,
      autoGuessed: override.autoGuessed ?? true,
      colorHue: override.colorHue ?? null,
      icon: override.icon ?? null,
      sampleHoldCode: override.holdCode ?? null,
    });
  }

  nextStore.updatedAt = parsed.updatedAt ?? Date.now();
  return nextStore;
}

function loadStore(): HoldMappingStore {
  if (cachedStore && cachedStore.schoolId === getCurrentSchoolId()) {
    return cachedStore;
  }

  const schoolId = getCurrentSchoolId();

  try {
    const raw = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!localStorage.getItem(STORAGE_KEY) && raw) {
      localStorage.setItem(STORAGE_KEY, raw);
    }
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<HoldMappingStore> & LegacyHoldMappingStore;
      if (parsed.schoolId === schoolId) {
        if (parsed.version === STORE_VERSION && parsed.mappings) {
          const hydrated: HoldMappingStore = {
            version: STORE_VERSION,
            schoolId,
            mappings: parsed.mappings,
            updatedAt: parsed.updatedAt ?? Date.now(),
          };
          cachedStore = hydrated;
          return hydrated;
        }

        const migrated = migrateLegacyStore(parsed, schoolId);
        saveStore(migrated);
        return migrated;
      }
    }
  } catch {
    // Ignore parse errors
  }

  const fresh = createFreshStore(schoolId);
  cachedStore = fresh;
  return fresh;
}

function saveStore(store: HoldMappingStore): void {
  store.updatedAt = Date.now();
  cachedStore = store;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage errors
  }
}

function isIgnoredHold(holdCode: string): boolean {
  const normalized = normalizeWhitespace(holdCode);
  return IGNORED_HOLD_PATTERNS.some((pattern) => pattern.test(normalized));
}

function stripSubjectLevelSuffix(token: string): string {
  return token.replace(/(?:-[a-zæøå]+|\/[a-zæøå0-9])$/i, '');
}

function resolveCompoundSubjectToken(token: string): { canonicalKey: string; defaultName: string } | null {
  const match = token.match(/^(.+)-([a-zæøå]+)$/i);
  if (!match) return null;

  const [, categoryToken, subjectToken] = match;
  if (!resolveCanonicalLesson(categoryToken)) return null;

  return resolveCanonicalLesson(subjectToken);
}

function resolveSubjectToken(token: string): {
  resolved: { canonicalKey: string; defaultName: string };
  effectiveToken: string;
} | null {
  const direct = resolveCanonicalLesson(token);
  if (direct) return { resolved: direct, effectiveToken: token };

  const compound = resolveCompoundSubjectToken(token);
  if (compound) {
    return {
      resolved: compound,
      effectiveToken: token.slice(token.lastIndexOf('-') + 1),
    };
  }

  // Keep the legacy school-specific suffix behavior, but only after checking
  // whether both sides describe known subjects (for example `ks-sa`).
  const strippedToken = stripSubjectLevelSuffix(token);
  if (strippedToken === token) return null;

  const strippedDirect = resolveCanonicalLesson(strippedToken);
  if (strippedDirect) return { resolved: strippedDirect, effectiveToken: strippedToken };

  const strippedCompound = resolveCompoundSubjectToken(strippedToken);
  if (!strippedCompound) return null;

  return {
    resolved: strippedCompound,
    effectiveToken: strippedToken.slice(strippedToken.lastIndexOf('-') + 1),
  };
}

function getDefaultHue(canonicalKey: string): number {
  return SUBJECT_DEFAULT_HUES[canonicalKey] ?? hashToHue(canonicalKey);
}

function isAutoDetectableSubjectSuffix(subjectToken: string, suffix: string): boolean {
  if (suffix === '' || /^\d+$/.test(suffix)) {
    return true;
  }

  if (subjectToken.toLocaleLowerCase('da') === 'st') {
    return /^[a-zæøå]{1,4}$/i.test(suffix);
  }

  return false;
}

function resolveStandaloneSubject(holdCode: string): HoldDescriptor | null {
  const direct = resolveCanonicalLesson(holdCode);
  if (direct) {
    return {
      holdCode,
      prefix: null,
      suffix: '',
      classification: 'mapping',
      canonicalKey: direct.canonicalKey,
      defaultName: direct.defaultName,
    };
  }

  const match = holdCode.match(/^(\S+)(.*)$/);
  if (!match) return null;

  const [, token, suffix] = match;
  const categorySubject = resolveCategorySubjectSuffix(token, suffix);
  if (categorySubject) {
    return {
      holdCode,
      prefix: null,
      suffix: categorySubject.suffix,
      classification: 'mapping',
      canonicalKey: categorySubject.resolved.canonicalKey,
      defaultName: categorySubject.resolved.defaultName,
    };
  }
  const subject = resolveSubjectToken(token);
  const trimmedSuffix = suffix.trim();
  if (!subject || !isAutoDetectableSubjectSuffix(subject.effectiveToken, trimmedSuffix)) {
    return null;
  }

  return {
    holdCode,
    prefix: null,
    suffix,
    classification: 'mapping',
    canonicalKey: subject.resolved.canonicalKey,
    defaultName: subject.resolved.defaultName,
  };
}

function resolveCompactSubject(value: string): {
  resolved: { canonicalKey: string; defaultName: string };
  suffix: string;
} | null {
  const direct = resolveCanonicalLesson(value.replace(/_/g, ' '));
  if (direct) return { resolved: direct, suffix: '' };

  const compound = resolveCompoundSubjectToken(value.replace(/_/g, ' '));
  if (compound) return { resolved: compound, suffix: '' };

  const separatedLevel = value.match(/^(.+?)([_-][ABC])$/i);
  if (separatedLevel) {
    const resolved = resolveCanonicalLesson(separatedLevel[1].replace(/_/g, ' '));
    if (resolved) return { resolved, suffix: separatedLevel[2] };
  }

  const attachedLevel = value.match(/^(.+?)([ABC])$/);
  if (attachedLevel) {
    const resolved = resolveCanonicalLesson(attachedLevel[1].replace(/_/g, ' '));
    if (resolved) return { resolved, suffix: attachedLevel[2] };
  }

  return null;
}

function resolveUnderscoreDelimitedHold(holdCode: string): HoldDescriptor | null {
  for (let index = holdCode.indexOf('_'); index !== -1; index = holdCode.indexOf('_', index + 1)) {
    const prefix = holdCode.slice(0, index);
    if (!looksLikeAcademicClassPrefix(prefix)) continue;
    const subject = resolveCompactSubject(holdCode.slice(index + 1));
    if (!subject) continue;
    return {
      holdCode,
      prefix,
      suffix: subject.suffix,
      classification: 'mapping',
      canonicalKey: subject.resolved.canonicalKey,
      defaultName: subject.resolved.defaultName,
    };
  }
  return null;
}

/**
 * Some schools join class and subject with a hyphen and append the level
 * letter to the subject, e.g. `1abc-dana` (class `1abc`, Dansk A) or
 * `1abc-fysb`.
 */
function resolveHyphenatedHold(holdCode: string): HoldDescriptor | null {
  if (/\s/.test(holdCode)) return null;
  const separatorIndex = holdCode.lastIndexOf('-');
  if (separatorIndex <= 0) return null;

  const prefix = holdCode.slice(0, separatorIndex);
  const subjectToken = holdCode.slice(separatorIndex + 1);
  if (!prefix || !subjectToken || !looksLikeAcademicClassPrefix(prefix)) return null;

  const resolved =
    resolveCanonicalLesson(subjectToken) ??
    (/^[a-zæøå]{3,}[abc]$/i.test(subjectToken) ? resolveCanonicalLesson(subjectToken.slice(0, -1)) : null);
  if (!resolved) return null;

  return {
    holdCode,
    prefix,
    suffix: '',
    classification: 'mapping',
    canonicalKey: resolved.canonicalKey,
    defaultName: resolved.defaultName,
  };
}

/**
 * Umbrella subjects that Lectio splits into sub-subjects: `ks sa`, `KS hi`
 * are Samfundsfag/Historie inside Kultur- og samfundsfag. They must not merge
 * under the umbrella key (the hyphenated `ks-sa` form is handled by
 * `resolveCompoundSubjectToken`).
 */
const UMBRELLA_SUBJECT_KEYS = new Set(['ks']);

function resolveCategorySubjectSuffix(categoryToken: string, suffix: string): {
  resolved: { canonicalKey: string; defaultName: string };
  suffix: string;
} | null {
  const category = resolveCanonicalLesson(categoryToken);
  if (!category || !UMBRELLA_SUBJECT_KEYS.has(category.canonicalKey)) return null;
  const match = suffix.match(/^\s+(\S+)(.*)$/);
  if (!match) return null;
  const [, subjectToken, rest] = match;
  const subject = resolveSubjectToken(subjectToken);
  if (!subject || subject.resolved.canonicalKey === category.canonicalKey) return null;
  if (!isAutoDetectableSubjectSuffix(subject.effectiveToken, rest.trim())) return null;
  return { resolved: subject.resolved, suffix: rest };
}

function analyzeHold(holdCode: string): HoldDescriptor {
  const normalizedHoldCode = normalizeWhitespace(holdCode);
  if (!normalizedHoldCode) {
    return {
      holdCode: '',
      prefix: null,
      suffix: '',
      classification: 'fallback',
      canonicalKey: null,
      defaultName: null,
    };
  }

  if (isIgnoredHold(normalizedHoldCode)) {
    return {
      holdCode: normalizedHoldCode,
      prefix: null,
      suffix: '',
      classification: 'ignored',
      canonicalKey: null,
      defaultName: null,
    };
  }

  const standalone = resolveStandaloneSubject(normalizedHoldCode);
  if (standalone) return standalone;

  const underscoreDelimited = resolveUnderscoreDelimitedHold(normalizedHoldCode);
  if (underscoreDelimited) return underscoreDelimited;

  const hyphenated = resolveHyphenatedHold(normalizedHoldCode);
  if (hyphenated) return hyphenated;

  const match = normalizedHoldCode.match(/^(\S+)\s+(\S+)(.*)$/);
  if (!match) {
    return {
      holdCode: normalizedHoldCode,
      prefix: null,
      suffix: '',
      classification: 'fallback',
      canonicalKey: null,
      defaultName: null,
    };
  }

  const [, prefix, subjectToken, suffix] = match;
  if (!looksLikeAcademicClassPrefix(prefix)) {
    return {
      holdCode: normalizedHoldCode,
      prefix,
      suffix,
      classification: 'fallback',
      canonicalKey: null,
      defaultName: null,
    };
  }

  const categorySubject = resolveCategorySubjectSuffix(subjectToken, suffix);
  if (categorySubject) {
    return {
      holdCode: normalizedHoldCode,
      prefix,
      suffix: categorySubject.suffix,
      classification: 'mapping',
      canonicalKey: categorySubject.resolved.canonicalKey,
      defaultName: categorySubject.resolved.defaultName,
    };
  }

  const subject = resolveSubjectToken(subjectToken);
  const trimmedSuffix = suffix.trim();
  if (subject && isAutoDetectableSubjectSuffix(subject.effectiveToken, trimmedSuffix)) {
    return {
      holdCode: normalizedHoldCode,
      prefix,
      suffix,
      classification: 'mapping',
      canonicalKey: subject.resolved.canonicalKey,
      defaultName: subject.resolved.defaultName,
    };
  }

  return {
    holdCode: normalizedHoldCode,
    prefix,
    suffix,
    classification: 'fallback',
    canonicalKey: null,
    defaultName: null,
  };
}

function upsertMapping(
  store: HoldMappingStore,
  canonicalKey: string,
  candidate: Omit<LessonMapping, 'kind' | 'canonicalKey'>,
): boolean {
  const existing = store.mappings[canonicalKey];
  if (!existing) {
    store.mappings[canonicalKey] = {
      kind: 'mapping',
      canonicalKey,
      ...candidate,
    };
    return true;
  }

  let changed = false;

  if (!existing.sampleHoldCode && candidate.sampleHoldCode) {
    existing.sampleHoldCode = candidate.sampleHoldCode;
    changed = true;
  }

  if (!existing.icon && candidate.icon) {
    existing.icon = candidate.icon;
    changed = true;
  }

  if (existing.colorHue === null && candidate.colorHue !== null) {
    existing.colorHue = candidate.colorHue;
    changed = true;
  }

  if (!candidate.autoGuessed && existing.autoGuessed) {
    existing.displayName = candidate.displayName;
    existing.autoGuessed = false;
    changed = true;
  }

  return changed;
}

function getDisplayName(store: HoldMappingStore, descriptor: HoldDescriptor): string {
  if (!descriptor.canonicalKey || !descriptor.defaultName) return descriptor.holdCode;
  return store.mappings[descriptor.canonicalKey]?.displayName ?? descriptor.defaultName;
}

function expandHoldLabel(descriptor: HoldDescriptor, displayName: string): string {
  const trimmedDisplayName = displayName.trim();
  if (!trimmedDisplayName) return descriptor.holdCode;

  if (!descriptor.prefix && !descriptor.suffix.trim()) {
    return trimmedDisplayName;
  }

  if (descriptor.prefix) {
    if (trimmedDisplayName.toLocaleLowerCase('da').startsWith(`${descriptor.prefix.toLocaleLowerCase('da')} `)) {
      return trimmedDisplayName;
    }
    return `${descriptor.prefix} ${trimmedDisplayName}${descriptor.suffix}`;
  }

  return `${trimmedDisplayName}${descriptor.suffix}`;
}

function holdEntryKey(holdCode: string): string {
  return normalizeKey(holdCode);
}

/** The device-local entry for a hold the dictionary cannot name. */
function getHoldEntry(descriptor: HoldDescriptor): HoldEntry | null {
  if (descriptor.classification !== 'fallback' || !descriptor.holdCode) return null;
  return loadHoldEntries().entries[holdEntryKey(descriptor.holdCode)] ?? null;
}

/** Name for an unmapped hold: user rename > Lectio's own subject name > code. */
function getFallbackHoldName(descriptor: HoldDescriptor): string {
  const entry = getHoldEntry(descriptor);
  if (entry) return entry.displayName;
  return loadEvidence().holdNames[holdEntryKey(descriptor.holdCode)] ?? descriptor.holdCode;
}

export function getCanonicalHoldKey(holdCode: string): string | null {
  const descriptor = analyzeHold(holdCode);
  return descriptor.classification === 'mapping' ? descriptor.canonicalKey : null;
}

/**
 * Stable identity for subject-level filtering and grouping.
 *
 * Academic holds such as `1x FY` and `2x fy` intentionally share an identity,
 * while unknown/custom holds only collapse case and whitespace variants. Keep
 * the prefixes so an unknown hold can never collide with a canonical subject.
 */
export function getSubjectIdentityKey(holdCode: string): string {
  const descriptor = analyzeHold(holdCode);
  if (descriptor.classification === 'mapping' && descriptor.canonicalKey) {
    return `subject:${descriptor.canonicalKey}`;
  }

  return `hold:${normalizeKey(descriptor.holdCode)}`;
}

export function getLessonMappingSnapshot(canonicalKey: string): LessonMappingSnapshot | null {
  const store = loadStore();
  const mapping = store.mappings[canonicalKey];
  if (!mapping) return null;
  return {
    ...mapping,
    defaultColorHue: getDefaultHue(mapping.canonicalKey),
  };
}

export function getAllLessonMappingSnapshots(): LessonMappingSnapshot[] {
  const store = loadStore();
  return Object.values(store.mappings)
    .map((mapping) => ({
      ...mapping,
      defaultColorHue: getDefaultHue(mapping.canonicalKey),
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'da'));
}

export function applySupabaseLessonMappings(rows: SupabaseLessonMappingRow[]): boolean {
  const store = loadStore();
  let changed = false;

  const evidence = loadEvidence();
  let evidenceChanged = false;

  for (const row of rows) {
    const canonicalKey = normalizeKey(row.canonical_key);
    if (canonicalKey.startsWith('hold:')) continue; // never shared; defensive
    let nextDefaultName = normalizeWhitespace(row.default_name);
    let nextDisplayName = normalizeWhitespace(row.display_name || row.default_name);
    if (AMBIGUOUS_SUBJECT_ALIASES[canonicalKey]) {
      // The shared default for an ambiguous code may be the old dictionary
      // guess. Derive it from evidence; a student's own rename still wins.
      if (evidence.schoolNames[canonicalKey] !== nextDefaultName) {
        evidence.schoolNames[canonicalKey] = nextDefaultName;
        evidenceChanged = true;
        cachedEvidence = evidence;
      }
      nextDefaultName = resolveAmbiguousSubjectName(canonicalKey);
      const override = row.override_display_name ? normalizeWhitespace(row.override_display_name) : '';
      nextDisplayName = override || nextDefaultName;
    }
    const nextColorHue = row.override_color_hue ?? null;
    const nextIcon = row.override_icon ?? null;
    const existing = store.mappings[canonicalKey];

    if (!existing) {
      store.mappings[canonicalKey] = {
        kind: 'mapping',
        canonicalKey,
        defaultName: nextDefaultName,
        displayName: nextDisplayName,
        autoGuessed: nextDisplayName === nextDefaultName,
        colorHue: nextColorHue,
        icon: nextIcon,
        sampleHoldCode: null,
      };
      changed = true;
      continue;
    }

    if (
      existing.defaultName !== nextDefaultName ||
      existing.displayName !== nextDisplayName ||
      existing.autoGuessed !== (nextDisplayName === nextDefaultName) ||
      existing.colorHue !== nextColorHue ||
      existing.icon !== nextIcon
    ) {
      existing.defaultName = nextDefaultName;
      existing.displayName = nextDisplayName;
      existing.autoGuessed = nextDisplayName === nextDefaultName;
      existing.colorHue = nextColorHue;
      existing.icon = nextIcon;
      changed = true;
    }
  }

  if (evidenceChanged) saveEvidence(evidence);

  if (changed) {
    saveStore(store);
  }

  return changed;
}

export function getHoldDisplayName(holdCode: string): string {
  const store = loadStore();
  const descriptor = analyzeHold(holdCode);

  if (descriptor.classification === 'fallback') return getFallbackHoldName(descriptor);
  if (descriptor.classification !== 'mapping') {
    return descriptor.holdCode;
  }

  return getDisplayName(store, descriptor);
}

export function hasHoldMapping(holdCode: string): boolean {
  const store = loadStore();
  const descriptor = analyzeHold(holdCode);
  if (descriptor.classification === 'fallback') {
    return getFallbackHoldName(descriptor) !== descriptor.holdCode;
  }
  return descriptor.classification === 'mapping' && !!descriptor.canonicalKey && !!store.mappings[descriptor.canonicalKey];
}

export function getFullHoldDisplayName(holdCode: string): string {
  const store = loadStore();
  const descriptor = analyzeHold(holdCode);

  if (descriptor.classification === 'fallback') return getFallbackHoldName(descriptor);
  if (descriptor.classification !== 'mapping') {
    return descriptor.holdCode;
  }

  return expandHoldLabel(descriptor, getDisplayName(store, descriptor));
}

export function getHoldHue(holdCode: string): number {
  const store = loadStore();
  const descriptor = analyzeHold(holdCode);

  if (descriptor.classification === 'fallback') {
    return getHoldEntry(descriptor)?.colorHue ?? UNMAPPED_HUE;
  }
  if (descriptor.classification !== 'mapping' || !descriptor.canonicalKey) {
    return UNMAPPED_HUE;
  }

  const mapping = store.mappings[descriptor.canonicalKey];
  if (mapping?.colorHue !== null && mapping?.colorHue !== undefined) {
    return mapping.colorHue;
  }

  return getDefaultHue(descriptor.canonicalKey);
}

function registerFallbackHold(descriptor: HoldDescriptor): void {
  if (!descriptor.holdCode || descriptor.holdCode.length > 80) return;
  const holdStore = loadHoldEntries();
  const key = holdEntryKey(descriptor.holdCode);
  const now = Date.now();
  const existing = holdStore.entries[key];
  if (existing) {
    if (now - existing.seenAt < SEEN_WRITE_INTERVAL_MS) return;
    existing.seenAt = now;
    saveHoldEntries(holdStore);
    return;
  }
  const defaultName = loadEvidence().holdNames[key] ?? descriptor.holdCode;
  holdStore.entries[key] = {
    holdCode: descriptor.holdCode,
    defaultName,
    displayName: defaultName,
    autoGuessed: true,
    colorHue: null,
    seenAt: now,
  };
  saveHoldEntries(holdStore);
}

export function registerHold(holdCode: string, _holdelementId?: string | null): void {
  const store = loadStore();
  const descriptor = analyzeHold(holdCode);

  // Cross-class/valgfag holds and custom codes the dictionary cannot name
  // still need a row in Fag settings so they can be named and coloured.
  if (descriptor.classification === 'fallback') {
    registerFallbackHold(descriptor);
    return;
  }

  if (descriptor.classification !== 'mapping' || !descriptor.canonicalKey || !descriptor.defaultName) {
    return;
  }

  markCanonicalKeySeen(descriptor.canonicalKey);
  if (AMBIGUOUS_SUBJECT_ALIASES[descriptor.canonicalKey]
    && store.mappings[descriptor.canonicalKey]
    && store.mappings[descriptor.canonicalKey].defaultName !== descriptor.defaultName) {
    // Stores written before ambiguity handling still carry the old guess.
    refreshAmbiguousDefaults();
  }

  const changed = upsertMapping(store, descriptor.canonicalKey, {
    defaultName: descriptor.defaultName,
    displayName: descriptor.defaultName,
    autoGuessed: true,
    colorHue: null,
    icon: null,
    sampleHoldCode: descriptor.holdCode === descriptor.defaultName ? null : descriptor.holdCode,
  });
  if (changed) saveStore(store);
}

export function scanDOMForHolds(root?: Element): void {
  const container = root ?? document;

  container.querySelectorAll('[data-tooltip]').forEach((el) => {
    const tooltip = el.getAttribute('data-tooltip') || '';
    const holdMatches = tooltip.match(/Hold:\s*(.+)/g);
    if (!holdMatches) return;

    for (const match of holdMatches) {
      const holdLine = match.replace(/^Hold:\s*/, '').trim();
      const holds = holdLine.split(',').map((hold) => hold.trim()).filter(Boolean);
      for (const hold of holds) {
        registerHold(hold);
      }
    }
  });

  container.querySelectorAll('span[data-lectioContextCard^="HE"]').forEach((el) => {
    const holdCode = el.textContent?.trim();
    if (holdCode) {
      registerHold(holdCode);
    }
  });
}

/**
 * A shared school row is listed only if this student uses it (seen in their
 * own holds recently) or has customised it. Before any hold was seen on this
 * device every row is listed, so a fresh install never shows an empty list.
 */
function isMappingRelevant(mapping: LessonMapping, evidence: SubjectEvidenceStore, now: number): boolean {
  if (!mapping.autoGuessed || mapping.colorHue !== null || mapping.icon !== null) return true;
  if (Object.keys(evidence.seenAt).length === 0) return true;
  const seenAt = evidence.seenAt[mapping.canonicalKey];
  return seenAt !== undefined && now - seenAt < STALE_SUBJECT_MS;
}

export function getAllHolds(): HoldMappingRow[] {
  const store = loadStore();
  const evidence = loadEvidence();
  const now = Date.now();

  const holdRows = Object.entries(loadHoldEntries().entries)
    .filter(([, entry]) => (
      !entry.autoGuessed || entry.colorHue !== null || now - entry.seenAt < STALE_SUBJECT_MS
    ))
    .map<HoldMappingRow>(([key, entry]) => ({
      id: `hold:${key}`,
      kind: 'hold',
      subjectKey: `hold:${key}`,
      codeLabel: entry.holdCode,
      displayName: entry.displayName,
      autoGuessed: entry.autoGuessed,
      colorHue: entry.colorHue,
      effectiveHue: entry.colorHue ?? UNMAPPED_HUE,
      description: `Hold uden kendt fagkode (fx på tværs af klasser). Gemmes på denne enhed.`,
      sortLabel: entry.displayName,
    }));

  return Object.values(store.mappings)
    .filter((mapping) => isMappingRelevant(mapping, evidence, now))
    .map<HoldMappingRow>((mapping) => ({
      id: mapping.canonicalKey,
      kind: 'mapping',
      subjectKey: `subject:${mapping.canonicalKey}`,
      codeLabel: mapping.sampleHoldCode ?? mapping.canonicalKey.toLocaleUpperCase('da'),
      displayName: mapping.displayName,
      autoGuessed: mapping.autoGuessed,
      colorHue: mapping.colorHue,
      effectiveHue: mapping.colorHue ?? getDefaultHue(mapping.canonicalKey),
      description: mapping.sampleHoldCode
        ? `Normaliseres til ${mapping.canonicalKey.toLocaleUpperCase('da')} for fx ${mapping.sampleHoldCode}.`
        : `Normaliseres til ${mapping.canonicalKey.toLocaleUpperCase('da')} på tværs af dine hold.`,
      sortLabel: mapping.displayName,
    }))
    .concat(holdRows)
    .sort((a, b) => a.sortLabel.localeCompare(b.sortLabel, 'da'));
}

function getHoldEntryById(id: string): { store: HoldEntryStore; entry: HoldEntry } | null {
  if (!id.startsWith('hold:')) return null;
  const store = loadHoldEntries();
  const entry = store.entries[id.slice('hold:'.length)];
  return entry ? { store, entry } : null;
}

export function setHoldDisplayName(id: string, _kind: HoldMappingRow['kind'], name: string): void {
  const store = loadStore();
  const trimmed = normalizeWhitespace(name);
  if (!trimmed) return;

  const holdEntry = getHoldEntryById(id);
  if (holdEntry) {
    holdEntry.entry.displayName = trimmed;
    holdEntry.entry.autoGuessed = trimmed === holdEntry.entry.defaultName;
    saveHoldEntries(holdEntry.store);
    return;
  }

  const mapping = store.mappings[id];
  if (!mapping) return;

  mapping.displayName = trimmed;
  mapping.autoGuessed = trimmed === mapping.defaultName;
  saveStore(store);
}

export function setHoldColorHue(id: string, _kind: HoldMappingRow['kind'], hue: number | null): void {
  const holdEntry = getHoldEntryById(id);
  if (holdEntry) {
    holdEntry.entry.colorHue = hue;
    saveHoldEntries(holdEntry.store);
    return;
  }
  const store = loadStore();
  const mapping = store.mappings[id];
  if (!mapping) return;

  mapping.colorHue = hue;
  saveStore(store);
}

/**
 * A picked hue only shows in the schedule while Fagfarver
 * (`schedule.subjectColors`) is on; with it off every brick is painted by
 * status (blue/green/red). True when a hue choice should switch it on.
 * Resetting to the default colour (`null`) never does.
 */
export function shouldEnableSubjectColors(hue: number | null, subjectColorsEnabled: boolean): boolean {
  return hue !== null && !subjectColorsEnabled;
}

/**
 * Save a subject's hue and, when Fagfarver is off, switch it on through
 * `enableSubjectColors` (the caller's settings update path) so the colour
 * the student just picked is actually visible. Returns whether it did.
 */
export function pickHoldColorHue(
  id: string,
  kind: HoldMappingRow['kind'],
  hue: number | null,
  options: { subjectColorsEnabled: boolean; enableSubjectColors: () => void },
): { enabledSubjectColors: boolean } {
  setHoldColorHue(id, kind, hue);
  if (!shouldEnableSubjectColors(hue, options.subjectColorsEnabled)) return { enabledSubjectColors: false };
  options.enableSubjectColors();
  return { enabledSubjectColors: true };
}

export function resetAllMappings(): void {
  const store = loadStore();

  for (const mapping of Object.values(store.mappings)) {
    mapping.displayName = mapping.defaultName;
    mapping.autoGuessed = true;
    mapping.colorHue = null;
  }

  saveStore(store);

  const holdStore = loadHoldEntries();
  for (const entry of Object.values(holdStore.entries)) {
    entry.displayName = entry.defaultName;
    entry.autoGuessed = true;
    entry.colorHue = null;
  }
  saveHoldEntries(holdStore);
}

export function replaceHoldCodesInDOM(container: Element, useFullName = false): number {
  const spans = container.querySelectorAll<HTMLElement>('span[data-lectioContextCard^="HE"]');
  let count = 0;

  spans.forEach((span) => {
    const holdCode = span.textContent?.trim();
    if (!holdCode) return;

    const displayName = useFullName ? getFullHoldDisplayName(holdCode) : getHoldDisplayName(holdCode);
    if (displayName !== holdCode) {
      span.textContent = displayName;
      span.title = holdCode;
      count++;
    }
  });

  return count;
}

export function clearHoldMappings(): void {
  cachedStore = null;
  cachedEvidence = null;
  cachedHoldEntries = null;
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    localStorage.removeItem(EVIDENCE_STORAGE_KEY);
    localStorage.removeItem(HOLD_ENTRIES_STORAGE_KEY);
  } catch {
    // Ignore errors
  }
}
