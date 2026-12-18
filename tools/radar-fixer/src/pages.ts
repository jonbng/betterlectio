// Page registry: which parser files the fixer may edit, per Lectio page and
// platform, and how the canary page key maps onto the golden corpus.
//
// Page keys are the canary's (supabase/functions/_shared/lectio-canary-analyze.ts
// PAGE_SPECS). Corpus keys are lectio-corpus's (fixtures/<corpusPage>/...).
// Only the files listed here can ever appear in a drafted patch: the output
// schema's `path` field is an enum built from this list and patch.ts rejects
// anything else.
import { existsSync } from 'fs';
import { join } from 'path';

export type Platform = 'extension' | 'android' | 'ios';
export const PLATFORMS: readonly Platform[] = ['extension', 'android', 'ios'];

export interface PlatformTarget {
  /** Parser source files the model may edit (repo-relative). */
  files: string[];
  /**
   * Files the model may only REMOVE lines from (an expected-failure entry that
   * the fix makes pass). Validated in patch.ts.
   */
  removeOnlyFiles?: string[];
}

export interface PageEntry {
  /** Human description used in the prompt and PR body. */
  title: string;
  /** Lectio URL path (for the reviewer, never fetched). */
  lectioPath: string;
  /** lectio-corpus page key, or null when the corpus has no fixtures yet. */
  corpusPage: string | null;
  platforms: Partial<Record<Platform, PlatformTarget>>;
}

const ANDROID = 'app/src/main/java/dk/betterlectio/android/';
const EXT_XFAIL = ['tools/corpus/expected-failures.json'];

export const PAGES: Record<string, PageEntry> = {
  fravaer: {
    title: 'Fravær oversigt (absence overview)',
    lectioPath: 'subnav/fravaerelev.aspx',
    corpusPage: 'fravaer-overview',
    platforms: {
      extension: { files: ['lib/fravaer-parse.ts'], removeOnlyFiles: EXT_XFAIL },
      android: { files: [`${ANDROID}feature/absence/AbsenceParser.kt`] },
      ios: { files: ['BetterLectio/StudentParser.swift'] },
    },
  },
  fravaer_aarsager: {
    title: 'Fraværsårsager (absence registrations)',
    lectioPath: 'subnav/fravaerelev_fravaersaarsager.aspx',
    corpusPage: 'fravaer-aarsager',
    platforms: {
      extension: { files: ['lib/fravaer-parse.ts'], removeOnlyFiles: EXT_XFAIL },
      android: { files: [`${ANDROID}feature/absence/AbsenceParser.kt`] },
      ios: { files: ['BetterLectio/StudentParser.swift'] },
    },
  },
  karakterer: {
    title: 'Karakterer (grade report)',
    lectioPath: 'grades/grade_report.aspx',
    corpusPage: 'grades-report',
    platforms: {
      extension: { files: ['lib/karakterer-parser.ts'], removeOnlyFiles: EXT_XFAIL },
      android: { files: [`${ANDROID}feature/grades/GradeParser.kt`] },
      ios: { files: ['BetterLectio/GradeParser.swift'] },
    },
  },
  skema: {
    title: 'Skema (student week schedule)',
    lectioPath: 'SkemaNy.aspx',
    corpusPage: 'schedule-week',
    platforms: {
      extension: {
        files: ['lib/schedule-week-parse.ts', 'lib/schedule-tooltip.ts', 'lib/brick-time.ts'],
        removeOnlyFiles: EXT_XFAIL,
      },
      android: { files: [`${ANDROID}feature/schedule/ScheduleParser.kt`] },
      ios: { files: ['BetterLectio/ScheduleParser.swift'] },
    },
  },
  opgaver: {
    title: 'Opgaver (assignment list)',
    lectioPath: 'OpgaverElev.aspx',
    corpusPage: 'opgaver-list',
    platforms: {
      extension: { files: ['lib/opgaver-parser.ts'], removeOnlyFiles: EXT_XFAIL },
      android: { files: [`${ANDROID}feature/assignments/AssignmentParser.kt`] },
      ios: { files: ['BetterLectio/AssignmentParser.swift'] },
    },
  },
  lektier: {
    title: 'Lektier (homework overview)',
    lectioPath: 'material_lektieoversigt.aspx',
    corpusPage: 'lektier',
    platforms: {
      extension: { files: ['components/LektierPage.tsx'], removeOnlyFiles: EXT_XFAIL },
      android: { files: [`${ANDROID}feature/homework/HomeworkParser.kt`] },
      ios: { files: ['BetterLectio/ScheduleParser.swift'] },
    },
  },
  beskeder: {
    title: 'Beskeder (message list, never threads)',
    lectioPath: 'beskeder2.aspx',
    corpusPage: 'beskeder-list',
    platforms: {
      extension: { files: ['lib/beskeder-parser.ts'], removeOnlyFiles: EXT_XFAIL },
      android: { files: [`${ANDROID}feature/messages/MessageParser.kt`] },
      ios: { files: ['BetterLectio/MessageParser.swift'] },
    },
  },
  forside: {
    title: 'Forside (dashboard islands)',
    lectioPath: 'forside.aspx',
    corpusPage: 'forside',
    platforms: {
      extension: {
        files: ['components/ForsideDashboard.tsx', 'components/ForsideOpgaverCard.tsx'],
        removeOnlyFiles: EXT_XFAIL,
      },
    },
  },
  dokumenter: {
    title: 'Dokumenter (folder tree and document grid)',
    lectioPath: 'DokumentOversigt.aspx',
    corpusPage: null,
    platforms: {
      extension: { files: ['lib/dokumenter-parser.ts'] },
    },
  },
};

export const PAGE_KEYS = Object.keys(PAGES);

export function getPage(key: string): PageEntry {
  if (!Object.prototype.hasOwnProperty.call(PAGES, key)) {
    throw new Error(`unknown page key "${key}" (known: ${PAGE_KEYS.join(', ')})`);
  }
  return PAGES[key];
}

export function getTarget(page: string, platform: Platform): PlatformTarget {
  const target = getPage(page).platforms[platform];
  if (!target) throw new Error(`page "${page}" has no ${platform} parser`);
  return target;
}

export function platformsFor(page: string): Platform[] {
  const entry = getPage(page);
  return PLATFORMS.filter((p) => entry.platforms[p]);
}

/** Every file a patch for (page, platform) may touch. */
export function editablePaths(page: string, platform: Platform): string[] {
  const t = getTarget(page, platform);
  return [...t.files, ...(t.removeOnlyFiles ?? [])];
}

/** Every file the fixer may touch on `platform`, across all pages (deduplicated). */
export function allPlatformPaths(platform: Platform): { required: string[]; removeOnly: string[] } {
  const required = new Set<string>();
  const removeOnly = new Set<string>();
  for (const entry of Object.values(PAGES)) {
    const t = entry.platforms[platform];
    if (!t) continue;
    for (const f of t.files) required.add(f);
    for (const f of t.removeOnlyFiles ?? []) removeOnly.add(f);
  }
  return { required: [...required].sort(), removeOnly: [...removeOnly].sort() };
}

/**
 * Allowlisted paths that do not exist in a checked-out target repository. A
 * rename in a target repo must fail the plan job loudly instead of silently
 * turning that page/platform into "parser file missing" at draft time.
 */
export function missingPlatformPaths(platform: Platform, repoDir: string, exists: (abs: string) => boolean = existsSync): string[] {
  const { required, removeOnly } = allPlatformPaths(platform);
  return [...required, ...removeOnly].filter((rel) => !exists(join(repoDir, rel)));
}

// ── Target repositories and base branches ──────────────────────────────────

export interface TargetDefaults {
  /** owner/name, or null for "the repository running the workflow". */
  repo: string | null;
  /** Branch the target is checked out at and the draft PR is opened against. */
  base: string;
}

/**
 * iOS: merging to `main` in the iOS repository auto-uploads a build to App
 * Store Connect, so iOS drafts always target the iOS work branch.
 */
export const DEFAULT_TARGETS: Record<Platform, TargetDefaults> = {
  extension: { repo: null, base: 'main' },
  android: { repo: 'jonbng/betterlectio-android', base: 'main' },
  ios: { repo: 'Ell1ott/bettermobile-mobile', base: 'release/ios-next' },
};

/** Bases a platform must never target (case-insensitive exact match). */
export const FORBIDDEN_BASES: Record<Platform, readonly string[]> = {
  extension: [],
  android: [],
  ios: ['main', 'master'],
};

const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

/** A plain branch name: no options, no `..`, no ref syntax, no trailing slash or `.lock`. */
export function isSafeRef(ref: string): boolean {
  return REF_RE.test(ref) && !ref.includes('..') && !ref.includes('//') && !ref.endsWith('/') && !ref.endsWith('.lock') && !ref.endsWith('.');
}

/** The base branch for `platform`; `override` (e.g. a repository variable) wins when non-empty. */
export function resolveBase(platform: Platform, override?: string | null): string {
  const base = (override ?? '').trim() || DEFAULT_TARGETS[platform].base;
  if (!isSafeRef(base)) throw new Error(`invalid base branch for ${platform}: "${base.slice(0, 60)}"`);
  if (FORBIDDEN_BASES[platform].includes(base.toLowerCase())) {
    throw new Error(`refusing base "${base}" for ${platform}: merging there ships a release`);
  }
  return base;
}

/** The target repository for `platform`; `selfRepo` is the repository running the workflow. */
export function resolveRepo(platform: Platform, override?: string | null, selfRepo?: string | null): string {
  const repo = (override ?? '').trim() || DEFAULT_TARGETS[platform].repo || (selfRepo ?? '').trim();
  if (!REPO_RE.test(repo) || repo.split('/').some((part) => /^[.-]/.test(part))) throw new Error(`invalid repository for ${platform}: "${repo.slice(0, 60)}"`);
  return repo;
}
