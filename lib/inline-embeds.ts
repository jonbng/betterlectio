/**
 * Inline embeds for lesson notes and homework: which links in Lectio rich text
 * deserve a preview, and how the in-page file viewer types a file.
 *
 * - YouTube links become a thumbnail card that opens YouTube in a new tab
 *   (no iframe: Lectio's CSP and the extension's permissions stay as they are).
 * - Direct links to images on other hosts render inline.
 * - Lectio-hosted attachments (PDF, images) open in `components/FileViewer.tsx`,
 *   fetched through the session queue. Lectio serves them as
 *   `application/octet-stream`, so the viewer retypes the blob from the file
 *   extension before showing it.
 *
 * Everything here is pure (no Lectio traffic). HTML input always goes through
 * `sanitizeHtml` first; URLs go through `sanitizeUrl`.
 */

import { sanitizeHtml, sanitizeUrl } from '@/lib/sanitize-html';

export type ViewerKind = 'pdf' | 'image';

export interface YouTubeEmbed {
  kind: 'youtube';
  /** Canonical watch URL we open. */
  url: string;
  videoId: string;
  /** Link text when it says something more than the URL itself, else ''. */
  title: string;
  thumbnailUrl: string;
}

export interface ImageEmbed {
  kind: 'image';
  url: string;
  title: string;
}

export interface LectioFileEmbed {
  kind: 'lectio-file';
  url: string;
  title: string;
  fileName: string;
  ext: string;
  viewer: ViewerKind;
}

export type InlineEmbed = YouTubeEmbed | ImageEmbed | LectioFileEmbed;

/** The viewer refuses to render files bigger than this and offers a download. */
export const MAX_VIEWER_BYTES = 20 * 1024 * 1024;

/** At most this many previews per block, so a link dump stays readable. */
export const MAX_EMBEDS_PER_BLOCK = 6;

const INLINE_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const VIEWER_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif']);

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

function defaultOrigin(): string {
  return typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'https://www.lectio.dk';
}

function isLectioHost(host: string, origin: string): boolean {
  const h = host.toLowerCase();
  let originHost = '';
  try {
    originHost = new URL(origin).hostname.toLowerCase();
  } catch {
    // ignore
  }
  return h === originHost || h === 'lectio.dk' || h.endsWith('.lectio.dk');
}

/** Lowercase extension of the last path segment (or of a file name), '' if none. */
export function fileExtension(input: string): string {
  const cleaned = input.split('#')[0].split('?')[0];
  let tail = cleaned.split('/').pop() || cleaned;
  try {
    tail = decodeURIComponent(tail);
  } catch {
    // keep the raw segment
  }
  const dot = tail.lastIndexOf('.');
  if (dot < 0 || dot === tail.length - 1) return '';
  const ext = tail.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : '';
}

/** Decoded last path segment, '' if none. */
export function fileNameFromUrl(url: string): string {
  try {
    const segment = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    return decodeURIComponent(segment);
  } catch {
    return '';
  }
}

export function viewerKindForExtension(ext: string): ViewerKind | null {
  const e = ext.toLowerCase().replace(/^\./, '');
  if (e === 'pdf') return 'pdf';
  if (VIEWER_IMAGE_EXTS.has(e)) return 'image';
  return null;
}

export function mimeTypeForExtension(ext: string): string {
  return MIME_BY_EXT[ext.toLowerCase().replace(/^\./, '')] || 'application/octet-stream';
}

/** Lectio sends octet-stream; give the blob the type its file name says. */
export function retypeBlob(blob: Blob, ext: string): Blob {
  const type = mimeTypeForExtension(ext);
  if (type === 'application/octet-stream' || blob.type === type) return blob;
  return new Blob([blob], { type });
}

/** Reads `Content-Length`; null when missing or not a number. */
export function declaredLength(headers: Pick<Headers, 'get'>): number | null {
  const raw = headers.get('content-length');
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isFinite(n) ? n : null;
}

export function isTooLargeForViewer(bytes: number | null | undefined): boolean {
  return typeof bytes === 'number' && bytes > MAX_VIEWER_BYTES;
}

/** YouTube video id from the usual URL shapes; null for channels, playlists, search, etc. */
export function parseYouTubeId(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  let id: string | null = null;

  if (host === 'youtu.be') {
    id = parts[0] || null;
  } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    if (parts[0] === 'watch') id = url.searchParams.get('v');
    else if (['shorts', 'embed', 'live', 'v'].includes(parts[0] || '')) id = parts[1] || null;
  } else if (host === 'youtube-nocookie.com') {
    if (parts[0] === 'embed') id = parts[1] || null;
  }

  return id && YOUTUBE_ID.test(id) ? id : null;
}

/** `t=90`, `t=1m30s` or `start=90` in seconds; null if absent or odd. */
function parseStartSeconds(rawUrl: string): number | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const raw = url.searchParams.get('t') || url.searchParams.get('start');
  if (!raw) return null;
  if (/^\d+s?$/.test(raw)) return parseInt(raw, 10);
  const m = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

function looksLikeUrl(text: string): boolean {
  return /^(?:https?:\/\/|www\.)/i.test(text.trim());
}

function cleanLabel(label: string): string {
  const text = label.replace(/\s+/g, ' ').trim();
  return looksLikeUrl(text) ? '' : text;
}

function isLectioAttachmentPath(pathname: string): boolean {
  return /\/lc\/.*\/res\//i.test(pathname) || /\/dokumenthent\.aspx$/i.test(pathname);
}

/**
 * The preview a link deserves, or null for a plain link. `label` is the link
 * text (also used to find a file name when the URL has none).
 */
export function classifyEmbedUrl(
  href: string,
  label = '',
  origin: string = defaultOrigin(),
): InlineEmbed | null {
  const safe = sanitizeUrl(href, 'link');
  if (!safe) return null;
  let url: URL;
  try {
    url = new URL(safe, origin);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const absolute = url.href;
  const title = cleanLabel(label);

  const videoId = parseYouTubeId(absolute);
  if (videoId) {
    const start = parseStartSeconds(absolute);
    return {
      kind: 'youtube',
      url: `https://www.youtube.com/watch?v=${videoId}${start ? `&t=${start}s` : ''}`,
      videoId,
      title,
      thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    };
  }

  if (isLectioHost(url.hostname, origin)) {
    if (!isLectioAttachmentPath(url.pathname)) return null;
    // `/lc/…/res/…/<name>.pdf` carries the file name; `dokumenthent.aspx`
    // does not, so the link text supplies it.
    const urlName = fileNameFromUrl(absolute);
    const urlHasFile = !!viewerKindForExtension(fileExtension(urlName));
    const ext = urlHasFile ? fileExtension(urlName) : fileExtension(label.trim());
    const viewer = viewerKindForExtension(ext);
    if (!viewer) return null;
    const fileName = urlHasFile ? urlName : label.trim();
    return { kind: 'lectio-file', url: absolute, title: title || fileName, fileName, ext, viewer };
  }

  const ext = fileExtension(url.pathname);
  if (INLINE_IMAGE_EXTS.has(ext)) {
    return { kind: 'image', url: absolute, title: title || fileNameFromUrl(absolute) };
  }
  return null;
}

function pushUnique(out: InlineEmbed[], seen: Set<string>, embed: InlineEmbed | null): void {
  if (!embed || out.length >= MAX_EMBEDS_PER_BLOCK) return;
  const key = embed.kind === 'youtube' ? `yt:${embed.videoId}` : embed.url;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(embed);
}

/** Previews for every link in (sanitized) rich text, in document order, deduped. */
export function extractEmbedsFromHtml(html: string, origin: string = defaultOrigin()): InlineEmbed[] {
  if (!html || !/<a\b/i.test(html)) return [];
  const clean = sanitizeHtml(html);
  const doc = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${clean}</body></html>`, 'text/html');
  const out: InlineEmbed[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('a[href]').forEach((anchor) => {
    pushUnique(out, seen, classifyEmbedUrl(anchor.getAttribute('href') || '', anchor.textContent || '', origin));
  });
  return out;
}

export interface TextSegment {
  text: string;
  /** Set for a URL segment: the safe absolute href. */
  href?: string;
}

const TEXT_URL = /\bhttps?:\/\/[^\s<>"']+/gi;
const TRAILING_PUNCT = /[.,;:!?)\]}'"»]+$/;

/**
 * Splits plain text (the lesson note) into text and link segments. Trailing
 * punctuation stays text; only http(s) URLs that pass `sanitizeUrl` become links.
 */
export function splitTextLinks(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(TEXT_URL)) {
    const start = match.index ?? 0;
    let raw = match[0];
    const trail = raw.match(TRAILING_PUNCT)?.[0] || '';
    // Keep a closing paren that belongs to the URL, e.g. wiki links with "(...)".
    if (trail.startsWith(')') && raw.slice(0, -trail.length).includes('(')) {
      raw = raw.slice(0, raw.length - trail.length + 1);
    } else if (trail) {
      raw = raw.slice(0, raw.length - trail.length);
    }
    const href = sanitizeUrl(raw, 'link');
    if (!href) continue;
    if (start > last) segments.push({ text: text.slice(last, start) });
    segments.push({ text: raw, href });
    last = start + raw.length;
  }
  if (last < text.length) segments.push({ text: text.slice(last) });
  return segments;
}

/** Previews for URLs in plain text (the lesson note). */
export function extractEmbedsFromText(text: string, origin: string = defaultOrigin()): InlineEmbed[] {
  const out: InlineEmbed[] = [];
  const seen = new Set<string>();
  for (const segment of splitTextLinks(text)) {
    if (segment.href) pushUnique(out, seen, classifyEmbedUrl(segment.href, '', origin));
  }
  return out;
}

/** Embeds that render as a card/preview (Lectio files open from their link instead). */
export function visibleEmbeds(embeds: InlineEmbed[]): (YouTubeEmbed | ImageEmbed)[] {
  return embeds.filter((e): e is YouTubeEmbed | ImageEmbed => e.kind !== 'lectio-file');
}
