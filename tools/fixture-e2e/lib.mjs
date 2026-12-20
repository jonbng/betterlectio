// Pure helpers for the fixture end-to-end run (tools/fixture-e2e/run.mjs).
// No Playwright, no file system: everything here is unit-tested in
// lib.test.ts with plain strings.

export const LECTIO_ORIGIN = 'https://www.lectio.dk';

/** Methods that can change something on Lectio. Every one of them is answered 403 and counted. */
export function isWriteMethod(method) {
  const m = String(method || '').toUpperCase();
  return m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS';
}

export function isLectioHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'lectio.dk' || h.endsWith('.lectio.dk');
}

/**
 * Route key for a Lectio URL: lowercase path plus the query sorted by key
 * (then value). Values keep their case; empty queries give the bare path.
 */
export function normaliseRouteKey(input) {
  const url = new URL(input, LECTIO_ORIGIN);
  const path = url.pathname.toLowerCase();
  const pairs = [...url.searchParams.entries()]
    .map(([k, v]) => [k.toLowerCase(), v])
    .sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  if (pairs.length === 0) return path;
  return `${path}?${pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`;
}

/**
 * Fixture for a Lectio URL from routes.json's `routes` map: exact normalised
 * key first, then the same path without the query. `routes` keys are
 * normalised on the fly so the JSON can be written by hand.
 */
export function resolveRoute(routes, input) {
  const table = new Map(Object.entries(routes || {}).map(([k, v]) => [normaliseRouteKey(k), v]));
  const key = normaliseRouteKey(input);
  if (table.has(key)) return { fixture: table.get(key), key, exact: true };
  const path = key.split('?')[0];
  if (table.has(path)) return { fixture: table.get(path), key: path, exact: false };
  return null;
}

/** `eu.i.posthog.com` matches `eu.i.posthog.com`; `*.supabase.co` matches any subdomain. */
export function hostMatches(host, pattern) {
  const h = String(host || '').toLowerCase();
  const p = String(pattern || '').toLowerCase();
  if (p.startsWith('*.')) return h.endsWith(p.slice(1)) && h.length > p.length - 1;
  return h === p;
}

export function allowedHost(host, entries) {
  return (entries || []).find((entry) => hostMatches(host, entry.host)) ?? null;
}

/**
 * Allowlist entry for a console error, or null. An entry has `pattern` (a
 * regular expression source, matched against the text) and optionally
 * `url` (a regular expression matched against the message's source URL).
 */
export function allowedConsoleError(message, entries) {
  const text = String(message?.text ?? '');
  const url = String(message?.url ?? '');
  return (entries || []).find((entry) => {
    if (!new RegExp(entry.pattern, 'i').test(text)) return false;
    if (entry.url && !new RegExp(entry.url, 'i').test(url)) return false;
    return true;
  }) ?? null;
}

/**
 * Value of one form field in a write's body, or null when the field is
 * absent (an empty value stays ''). Handles urlencoded and multipart bodies.
 */
export function formField(body, contentType, name) {
  const text = String(body ?? '');
  if (!text) return null;
  if (/multipart\/form-data/i.test(contentType || '') || /^--/.test(text)) {
    const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = text.match(new RegExp(`name="${escaped}"\\r?\\n\\r?\\n([^\\r\\n]*)`));
    return m ? m[1] : null;
  }
  try {
    return new URLSearchParams(text).get(name);
  } catch {
    return null;
  }
}

/**
 * ASP.NET postback target (`__EVENTTARGET`) of a write, for the report:
 * names the control that posted. Handles urlencoded and multipart bodies.
 */
export function postbackTarget(body, contentType = '') {
  return formField(body, contentType, '__EVENTTARGET') || null;
}

/**
 * Why a `writes` allowlist entry is unusable, or null when it is fine. An
 * entry names the page kind it applies to, the method, an optional `path`
 * (case-insensitive regex on the URL path), a non-empty `bodyMatch`
 * ({ field: regex }, every field must be present and match) and a reason.
 */
export function invalidWriteEntry(entry) {
  if (!entry || typeof entry !== 'object') return 'not an object';
  if (!entry.page || typeof entry.page !== 'string') return 'no page';
  if (!entry.method || typeof entry.method !== 'string') return 'no method';
  if (!isWriteMethod(entry.method)) return `${entry.method} is not a write`;
  if (!entry.reason || typeof entry.reason !== 'string') return 'no reason';
  const fields = entry.bodyMatch && typeof entry.bodyMatch === 'object' ? Object.entries(entry.bodyMatch) : [];
  if (fields.length === 0) return 'no bodyMatch (a write is allowed only for a known body)';
  for (const [field, pattern] of fields) {
    if (typeof pattern !== 'string') return `bodyMatch.${field} is not a regex source`;
    try { new RegExp(pattern); } catch { return `bodyMatch.${field} is not a valid regex`; }
  }
  if (entry.path !== undefined) {
    if (typeof entry.path !== 'string') return 'path is not a regex source';
    try { new RegExp(entry.path); } catch { return 'path is not a valid regex'; }
  }
  return null;
}

/**
 * Allowlist entry for a Lectio write, or null (then the write fails the run).
 * `write` is { page, method, path, body, contentType }; `page` is the corpus
 * kind of the page under test. Allowed writes are still answered 403 and
 * reported; they just do not fail the run.
 */
export function allowedWrite(write, entries) {
  const method = String(write?.method || '').toUpperCase();
  return (entries || []).find((entry) => {
    if (invalidWriteEntry(entry)) return false;
    if (entry.page !== write?.page) return false;
    if (entry.method.toUpperCase() !== method) return false;
    if (entry.path !== undefined && !new RegExp(entry.path, 'i').test(String(write?.path ?? ''))) return false;
    return Object.entries(entry.bodyMatch).every(([field, pattern]) => {
      const value = formField(write?.body, write?.contentType, field);
      return value !== null && new RegExp(pattern).test(value);
    });
  }) ?? null;
}

// 1×1 transparent PNG for every Lectio image (profile pictures, icons).
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/**
 * Answer for a Lectio GET that has no fixture. Static assets the corpus does
 * not carry (Lectio's JS/CSS bundles, images) get an empty 200 so Chrome
 * does not log a load error for something the harness left out on purpose.
 * Documents and data requests get a 404: the run reports them as unmapped.
 */
export function stubResponse(resourceType, pathname) {
  const path = String(pathname || '').toLowerCase();
  if (resourceType === 'script' || /\.js$|\/(webresource|scriptresource)\.axd$/.test(path)) {
    return { kind: 'stub', status: 200, contentType: 'text/javascript; charset=utf-8', body: '' };
  }
  if (resourceType === 'stylesheet' || /\.css$/.test(path)) {
    return { kind: 'stub', status: 200, contentType: 'text/css; charset=utf-8', body: '' };
  }
  if (resourceType === 'image' || /\.(png|gif|jpe?g|ico|svg|webp)$|\/getimage\.aspx$/.test(path)) {
    return { kind: 'stub', status: 200, contentType: 'image/png', body: PIXEL_PNG };
  }
  return {
    kind: 'unmapped',
    status: 404,
    contentType: 'text/html; charset=utf-8',
    body: '<!DOCTYPE html><html><head><title>Ikke i fixture-korpus</title></head><body></body></html>',
  };
}

/**
 * The anonymizer empties `__VIEWSTATE`. Put a sentinel back so the run can
 * prove the extension never rewrites it: set the value of the existing input,
 * or add one right after `<form id="aspnetForm" ...>` when there is none.
 */
export function injectViewState(html, sentinel) {
  const input = /<input\b[^>]*\bname="__VIEWSTATE"[^>]*>/i;
  const match = html.match(input);
  if (match) {
    const tag = match[0];
    const next = /\bvalue="[^"]*"/i.test(tag)
      ? tag.replace(/\bvalue="[^"]*"/i, `value="${sentinel}"`)
      : tag.replace(/<input\b/i, `<input value="${sentinel}"`);
    return { html: html.replace(tag, next), injected: true };
  }
  const form = /<form\b[^>]*\bid="aspnetForm"[^>]*>/i;
  const formMatch = html.match(form);
  if (!formMatch) return { html, injected: false };
  const added = `${formMatch[0]}\n<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="${sentinel}">`;
  return { html: html.replace(formMatch[0], added), injected: true };
}

/** A whole Lectio page (master header and main form), not a parser fragment. */
export function isFullPage(html) {
  return /\bls-master-header\b/.test(html) && /\bid="aspnetForm"/.test(html);
}

/** The logged-in student's (anonymized) id, from Lectio's start-url meta tag. */
export function elevIdFromFixture(html) {
  const meta = html.match(/<meta\b[^>]*name="msapplication-starturl"[^>]*>/i)?.[0] ?? '';
  return meta.match(/elevid=(\d+)/)?.[1] ?? null;
}

export function isoWeek(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return { week: Math.ceil(((d - yearStart) / 86400000 + 1) / 7), year: d.getUTCFullYear() };
}

/** Lectio's `week=` value (`512026`) for the first day column of a schedule page. */
export function weekParamFromFixture(html) {
  const date = html.match(/\bdata-date="(\d{4})-(\d{2})-(\d{2})"/);
  if (!date) return null;
  const { week, year } = isoWeek(new Date(Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]))));
  return `${String(week).padStart(2, '0')}${year}`;
}

/** Fill `{name}` placeholders; throws when a placeholder has no value. */
export function fillTemplate(template, vars) {
  return template.replace(/\{(\w+)\}/g, (_, name) => {
    const value = vars[name];
    if (value === null || value === undefined || value === '') throw new Error(`no value for {${name}} in ${template}`);
    return encodeURIComponent(String(value));
  });
}

/**
 * The runs to do: one per page in routes.json (its routed fixture), or with
 * `all` every whole-page fixture of that kind in the corpus manifest. Pages
 * without a fixture are returned as skipped, with the reason.
 */
export function planRuns({ pages, routes, manifest, only = null, all = false, exists = () => true }) {
  const wanted = only && only.length ? new Set(only) : null;
  const runs = [];
  const skipped = [];
  for (const def of pages) {
    if (wanted && !wanted.has(def.page)) continue;
    const routed = resolveRoute(routes, def.route)?.fixture ?? null;
    const fixtures = all
      ? (manifest?.entries ?? []).filter((e) => e.page === def.page && e.kind === 'real').map((e) => e.fixture)
      : routed ? [routed] : [];
    const present = fixtures.filter((f) => exists(f));
    if (present.length === 0) {
      skipped.push({ page: def.page, reason: 'ingen fixture i test-corpus' });
      continue;
    }
    for (const fixture of present) {
      const variant = fixture.split('/').pop().replace(/\.html$/, '');
      const name = all && fixture !== routed ? `${def.page}--${variant}` : def.page;
      runs.push({ ...def, fixture, name });
    }
  }
  if (wanted) {
    const known = new Set(pages.map((p) => p.page));
    for (const page of wanted) if (!known.has(page)) skipped.push({ page, reason: 'ukendt side (ikke i routes.json)' });
  }
  return { runs, skipped };
}

/** Plain-text table, every column padded to its widest cell. */
export function formatTable(header, rows) {
  const all = [header, ...rows].map((r) => r.map((c) => String(c)));
  const widths = header.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  return [line(all[0]), widths.map((w) => '-'.repeat(w)).join('  '), ...all.slice(1).map(line)].join('\n');
}
