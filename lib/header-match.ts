// Exact header/label matching for Lectio tables.
//
// Parsers and health checks find columns by their header text. Substring or
// prefix matching is ambiguous: "Karakter" also matches "Karaktertype", and
// "Hold" matches "Holdelement". When Lectio adds such a column before the one
// we want, a prefix match silently reads the wrong column. So every lookup
// here compares the whole normalized label. A label we don't know simply
// doesn't match; callers then fall back (or the health check fails loudly)
// instead of reading the wrong data.

/**
 * Normalize a header/label for comparison: drop soft hyphens, turn NBSP and
 * runs of whitespace into one space, trim, lowercase (da-DK) and drop one
 * trailing colon ("Hold:" == "Hold").
 */
export function normalizeHeaderLabel(text: string | null | undefined): string {
  return (text || '')
    .replace(/­/g, '')
    .replace(/[\s ]+/g, ' ')
    .trim()
    .toLocaleLowerCase('da-DK')
    .replace(/\s*:$/, '');
}

/** One wanted header: a label, or a list of accepted exact alternatives. */
export type HeaderSpec = string | readonly string[];

/** True when `label` equals the wanted label (or one of its alternatives). */
export function headerMatches(label: string | null | undefined, wanted: HeaderSpec): boolean {
  const normalized = normalizeHeaderLabel(label);
  if (!normalized) return false;
  const options = typeof wanted === 'string' ? [wanted] : wanted;
  return options.some((option) => normalizeHeaderLabel(option) === normalized);
}

/** Index of the first label that exactly matches `wanted`, or -1. */
export function findHeaderIndex(labels: ReadonlyArray<string | null | undefined>, wanted: HeaderSpec): number {
  return labels.findIndex((label) => headerMatches(label, wanted));
}
