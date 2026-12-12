// Egress filter for PostHog properties. Telemetry must never carry a
// student's name, class, page titles (which contain names), or raw URLs
// (query strings carry elevid/absid/message ids). School id and page slug
// are kept — they're what dashboards break down by.

/** Properties removed from every event and person update. */
const DROP_KEYS = new Set([
  'user_name',
  'name',
  '$name',
  'full_name',
  'fullName',
  'student_name',
  'class_name',
  'className',
  'document_title',
  'title',
  'email',
  'phone',
]);

/** Additionally removed from events (the distinct id already identifies the student). */
const EVENT_ONLY_DROP_KEYS = new Set(['student_id', 'studentId', 'elevid']);

// `action` covers form actions such as iframe_action (`beskeder2.aspx?id=…`);
// non-URL values like `action: 'rpc'` pass through unchanged.
const URL_KEY_PATTERN = /(^|[_$])(url|urls|uri|href|referrer|referer|filename|source_file|action|pathnames)$/i;

/** Reduce a URL-ish string to its pathname (no origin, query or hash). */
export function toPathnameOnly(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  // Keywords like "inline"/"eval" (CSP) or bare names are not URLs.
  if (!/[/:?]/.test(trimmed)) return trimmed;
  try {
    return new URL(trimmed, 'https://www.lectio.dk').pathname;
  } catch {
    return trimmed.split(/[?#]/, 1)[0];
  }
}

function sanitizeUrlValue(value: unknown): unknown {
  if (typeof value === 'string') return toPathnameOnly(value);
  if (Array.isArray(value)) return value.map((item) => (typeof item === 'string' ? toPathnameOnly(item) : item));
  return value;
}

export function sanitizeTelemetryProperties(
  properties: Record<string, unknown> | undefined,
  options: { keepStudentId?: boolean } = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!properties) return out;
  for (const [key, value] of Object.entries(properties)) {
    if (DROP_KEYS.has(key)) continue;
    if (!options.keepStudentId && EVENT_ONLY_DROP_KEYS.has(key)) continue;
    out[key] = URL_KEY_PATTERN.test(key) ? sanitizeUrlValue(value) : value;
  }
  return out;
}
