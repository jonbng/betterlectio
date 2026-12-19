// ── Compose recipient search ────────────────────────────────────────────
//
// Local search over Lectio's recipient directory (DropDown.aspx bcteacher /
// bcstudent / bchold / bcgroup). Items look like
//   [title, key, …, shortName, longName]
// e.g. ["Lars Hansen (LH)", "T123", …, "LH", "Lars Hansen"]. Accents are
// folded (ø→o, æ→ae, å→aa), every query word must match, prefix matches rank
// first, at most 8 results. Teacher initials match the short name.

export type RecipientKind = 'student' | 'teacher' | 'hold' | 'group' | 'other';

export interface RecipientOption {
  key: string;
  title: string;
  kind: RecipientKind;
  shortName: string;
  longName: string;
  /** Folded words of title + short + long name. */
  words: string[];
  folded: string;
}

export function foldDanish(value: string): string {
  return value
    .toLowerCase()
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .replace(/å/g, 'aa')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function recipientKindOf(key: string): RecipientKind {
  if (/^S\d/.test(key)) return 'student';
  if (/^T\d/.test(key)) return 'teacher';
  if (/^(H|HE)\d/.test(key)) return 'hold';
  if (/^(G|GE)\d/.test(key)) return 'group';
  return 'other';
}

/** Hold/Gruppe recipients reach many people (large-audience confirmation). */
export function isGroupKind(kind: RecipientKind): boolean {
  return kind === 'hold' || kind === 'group';
}

/**
 * A clean display name for a Lectio recipient title. Lectio appends markers
 * such as "(k)" (often without a space) and the class or teacher initials in
 * parentheses: "Anna Bang-Olsen(k) (2y 04)" → { name: "Anna Bang-Olsen",
 * detail: "2y 04" }, "Lars Hansen (LH)" → { name: "Lars Hansen", detail: "LH" }.
 * Titles without parentheses (holds, groups) are returned unchanged.
 */
export function splitRecipientTitle(title: string): { name: string; detail: string } {
  const raw = title.replace(/\s+/g, ' ').trim();
  const groups = Array.from(raw.matchAll(/\(([^()]*)\)/g)).map((m) => m[1].trim());
  const meaningful = groups.filter((g) => g && !/^k$/i.test(g));
  const name = raw.replace(/\s*\([^()]*\)/g, '').replace(/\s+/g, ' ').trim();
  if (!name) return { name: raw, detail: '' };
  return { name, detail: meaningful[meaningful.length - 1] ?? '' };
}

export type DropdownItemLike = ReadonlyArray<unknown>;

export function toRecipientOption(item: DropdownItemLike): RecipientOption | null {
  const title = typeof item[0] === 'string' ? item[0].trim() : '';
  const key = typeof item[1] === 'string' ? item[1].trim() : '';
  if (!title || !key) return null;
  const shortName = typeof item[7] === 'string' ? item[7].trim() : '';
  const longName = typeof item[8] === 'string' ? item[8].trim() : '';
  const folded = foldDanish(`${title} ${shortName} ${longName}`);
  return {
    key,
    title,
    kind: recipientKindOf(key),
    shortName,
    longName,
    words: Array.from(new Set(folded.split(' ').filter(Boolean))),
    folded,
  };
}

export function buildRecipientDirectory(items: ReadonlyArray<DropdownItemLike>): RecipientOption[] {
  const seen = new Set<string>();
  const out: RecipientOption[] = [];
  for (const item of items) {
    const option = toRecipientOption(item);
    if (!option || seen.has(option.key)) continue;
    seen.add(option.key);
    out.push(option);
  }
  return out;
}

export const MAX_RESULTS = 8;

/**
 * Rank: exact short name (teacher initials) > every word a prefix of a word >
 * every word contained somewhere. Ties: people before holds/groups, then by
 * title.
 */
export function searchRecipients(
  directory: readonly RecipientOption[],
  query: string,
  opts: { exclude?: ReadonlySet<string>; limit?: number; aliases?: (option: RecipientOption) => string[] } = {},
): RecipientOption[] {
  const terms = foldDanish(query).split(' ').filter(Boolean);
  if (terms.length === 0) return [];
  const limit = opts.limit ?? MAX_RESULTS;
  const scored: Array<{ option: RecipientOption; score: number }> = [];
  for (const option of directory) {
    if (opts.exclude?.has(option.key)) continue;
    let words = option.words;
    let folded = option.folded;
    const extra = opts.aliases?.(option);
    if (extra?.length) {
      const aliasFolded = foldDanish(extra.join(' '));
      words = [...words, ...aliasFolded.split(' ').filter(Boolean)];
      folded = `${folded} ${aliasFolded}`;
    }
    let score = 0;
    const short = foldDanish(option.shortName);
    if (terms.length === 1 && short && short === terms[0]) {
      score = 400;
    } else if (terms.every((term) => words.some((word) => word.startsWith(term)))) {
      // A hit on the first word (usually the first name) ranks a little higher.
      score = words[0]?.startsWith(terms[0]) ? 300 : 280;
    } else if (terms.every((term) => folded.includes(term))) {
      score = 100;
    } else {
      continue;
    }
    if (option.kind === 'student' || option.kind === 'teacher') score += 5;
    scored.push({ option, score });
  }
  scored.sort((a, b) => b.score - a.score || a.option.title.localeCompare(b.option.title, 'da'));
  return scored.slice(0, limit).map((entry) => entry.option);
}
