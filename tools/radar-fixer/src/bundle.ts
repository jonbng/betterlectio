// The hand-off between the two workflow jobs (C5).
//
// `draft` runs model-written code (the target's test suite) and holds no
// repository write token. It produces this bundle: the verified diff plus the
// PR text. `publish` holds the write token, runs no target code, and treats
// the bundle as untrusted: every field is re-validated here, the patch is
// re-split against the allowlist and re-applied to a fresh checkout, and the
// PR text is leak-checked again before anything is pushed.
import { editablePaths, PLATFORMS, type Platform } from './pages';

export const BUNDLE_FILE = 'draft.json';
export const BUNDLE_VERSION = 1;

const MAX_PATCH_CHARS = 256_000;
const MAX_BODY_CHARS = 60_000; // GitHub's PR body limit is 65,536
const MAX_MESSAGE_CHARS = 4_000;
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TEST_STATUSES = ['passed', 'failed', 'timed_out', 'not_run'] as const;

export interface DraftBundle {
  v: typeof BUNDLE_VERSION;
  platform: Platform;
  page: string;
  date: string;
  /** Branch the draft was made against. */
  base: string;
  /** Commit the patch was made against. */
  baseSha: string;
  /** `git diff <baseSha> -- <changed files>` (allowlisted paths only). */
  patch: string;
  changedFiles: string[];
  commitMessage: string;
  prBody: string;
  testsStatus: (typeof TEST_STATUSES)[number] | null;
  costUsd: number;
}

export class BundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BundleError';
  }
}

const KEYS: Array<keyof DraftBundle> = ['v', 'platform', 'page', 'date', 'base', 'baseSha', 'patch', 'changedFiles', 'commitMessage', 'prBody', 'testsStatus', 'costUsd'];

export function serializeBundle(bundle: DraftBundle): string {
  // Round-trip through the validator so the draft job never writes a bundle
  // the publish job would refuse.
  const text = JSON.stringify(bundle, KEYS, 1);
  parseBundle(text, { platform: bundle.platform, page: bundle.page, base: bundle.base });
  return text;
}

function str(v: unknown, field: string, max: number): string {
  if (typeof v !== 'string' || !v.length) throw new BundleError(`bundle.${field} must be a non-empty string`);
  if (v.length > max) throw new BundleError(`bundle.${field} is too long (${v.length} > ${max})`);
  if (v.includes('\0')) throw new BundleError(`bundle.${field} contains a NUL byte`);
  return v;
}

/**
 * Parse and validate a bundle. `expect` comes from the trusted plan job
 * (never from the bundle itself): a bundle for another page, platform or base
 * is refused.
 */
export function parseBundle(raw: string, expect: { platform: Platform; page: string; base: string }): DraftBundle {
  if (raw.length > MAX_PATCH_CHARS + MAX_BODY_CHARS + 50_000) throw new BundleError('bundle is too large');
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new BundleError('bundle is not JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new BundleError('bundle must be an object');
  const b = data as Record<string, unknown>;
  const unknown = Object.keys(b).filter((k) => !KEYS.includes(k as keyof DraftBundle));
  if (unknown.length) throw new BundleError(`bundle has unknown field(s): ${unknown.slice(0, 5).map((k) => k.slice(0, 30)).join(', ')}`);
  if (b.v !== BUNDLE_VERSION) throw new BundleError('unsupported bundle version');
  if (!PLATFORMS.includes(b.platform as Platform) || b.platform !== expect.platform) throw new BundleError('bundle is for another platform');
  if (b.page !== expect.page) throw new BundleError('bundle is for another page');
  if (b.base !== expect.base) throw new BundleError('bundle was drafted against another base branch');
  const date = str(b.date, 'date', 10);
  if (!DATE_RE.test(date)) throw new BundleError('bundle.date must be YYYY-MM-DD');
  const baseSha = str(b.baseSha, 'baseSha', 64);
  if (!SHA_RE.test(baseSha)) throw new BundleError('bundle.baseSha must be a full commit sha');
  const patch = str(b.patch, 'patch', MAX_PATCH_CHARS);
  const commitMessage = str(b.commitMessage, 'commitMessage', MAX_MESSAGE_CHARS);
  const prBody = str(b.prBody, 'prBody', MAX_BODY_CHARS);
  const editable = editablePaths(expect.page, expect.platform);
  if (!Array.isArray(b.changedFiles) || !b.changedFiles.length) throw new BundleError('bundle.changedFiles must be a non-empty list');
  for (const f of b.changedFiles) {
    if (typeof f !== 'string' || !editable.includes(f)) throw new BundleError('bundle.changedFiles names a file outside the allowlist');
  }
  if (b.testsStatus !== null && !TEST_STATUSES.includes(b.testsStatus as (typeof TEST_STATUSES)[number])) {
    throw new BundleError('bundle.testsStatus is invalid');
  }
  if (typeof b.costUsd !== 'number' || !Number.isFinite(b.costUsd) || b.costUsd < 0 || b.costUsd > 100) {
    throw new BundleError('bundle.costUsd is invalid');
  }
  return {
    v: BUNDLE_VERSION,
    platform: expect.platform,
    page: expect.page,
    date,
    base: expect.base,
    baseSha,
    patch,
    changedFiles: [...new Set(b.changedFiles as string[])],
    commitMessage,
    prBody,
    testsStatus: b.testsStatus as DraftBundle['testsStatus'],
    costUsd: b.costUsd,
  };
}
