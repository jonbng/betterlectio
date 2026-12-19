/**
 * Shared helpers for Beskeder (message) components.
 * Extracted to avoid duplication between BeskederPage and BeskederThreadView.
 */

import { formatMonth, formatWeekdayCapitalized, t } from '@/lib/i18n';
import { inferYearForDayMonth } from '@/lib/local-date';

/** Generate a deterministic hue from a name string. */
export function nameToHue(name: string): number {
  const clean = name.replace(/\s*\([^)]*\)/g, '').trim();
  let hash = 0;
  for (let i = 0; i < clean.length; i++) {
    hash = clean.charCodeAt(i) + ((hash << 5) - hash);
  }
  return Math.abs(hash) % 360;
}

/** Generate initials from a name, stripping parenthetical suffixes. */
export function getInitials(name: string): string {
  const clean = name.replace(/\s*\([^)]*\)/g, '').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Format a date relative to "now" for the thread list.
 * Today → "14:30", yesterday → "I går 14:30", this week → "Tirsdag 14:30", older → "5. jan"
 */
export function formatRelativeDate(dateText: string, date: Date | null): string {
  if (!date) return dateText;

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((today.getTime() - target.getTime()) / (1000 * 60 * 60 * 24));

  const timeStr = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

  if (diffDays === 0) return timeStr;
  if (diffDays === 1) return `${t('dates.yesterdayCapitalized')} ${timeStr}`;
  if (diffDays > 1 && diffDays < 7) {
    return `${formatWeekdayCapitalized(date)} ${timeStr}`;
  }
  return `${date.getDate()}. ${formatMonth(date, 'short')} ${date.getFullYear() !== now.getFullYear() ? date.getFullYear() : ''}`.trim();
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The date of a thread-list row. The parser resolves "HH:mm", "ma HH:mm" and
 * "dd/MM-yyyy"; Lectio's other list form, "on 09/12" (weekday + day/month, no
 * year), is resolved here (nearest year), so every row gets one format.
 */
export function resolveListDate(dateText: string, date: Date | null, now: Date = new Date()): Date | null {
  if (date && !Number.isNaN(date.getTime())) return date;
  const match = dateText.trim().match(/^(?:[a-zæøå]{2,3}\.?\s+)?(\d{1,2})\/(\d{1,2})(?:-(\d{4}))?$/i);
  if (!match) return null;
  const day = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const year = match[3] ? parseInt(match[3], 10) : inferYearForDayMonth(month, day, now);
  return new Date(year, month - 1, day);
}

/**
 * One date format for every row in the thread list (and Kladder):
 * today → "14:30", yesterday → "I går", the last week → "Torsdag",
 * older → "9. dec" ("9. dec 2025" for another year).
 * Pass `dateText` = '' when `date` is a full timestamp (Kladder).
 */
export function formatListDate(dateText: string, date: Date | null, now: Date = new Date()): string {
  const resolved = resolveListDate(dateText, date, now);
  if (!resolved) return dateText.trim();
  const hasTime = !dateText.trim() || /\d:\d{2}/.test(dateText);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(resolved.getFullYear(), resolved.getMonth(), resolved.getDate());
  const diffDays = Math.round((today.getTime() - target.getTime()) / DAY_MS);
  if (diffDays <= 0) {
    return hasTime
      ? `${String(resolved.getHours()).padStart(2, '0')}:${String(resolved.getMinutes()).padStart(2, '0')}`
      : t('dates.todayCapitalized');
  }
  if (diffDays === 1) return t('dates.yesterdayCapitalized');
  if (diffDays < 7) return formatWeekdayCapitalized(resolved);
  const month = formatMonth(resolved, 'short').replace(/\.$/, '');
  const year = resolved.getFullYear() !== now.getFullYear() ? ` ${resolved.getFullYear()}` : '';
  return `${resolved.getDate()}. ${month}${year}`;
}

/**
 * Format a message date for the thread view.
 * Today → "I dag 14:30", yesterday → "I går 14:30", older → "5. jan 14:30"
 */
export function formatMessageDate(date: Date | null, timestamp: string): string {
  if (!date) return timestamp;

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round(
    (today.getTime() - target.getTime()) / (1000 * 60 * 60 * 24),
  );

  const timeStr = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

  if (diffDays === 0) return `${t('dates.todayCapitalized')} ${timeStr}`;
  if (diffDays === 1) return `${t('dates.yesterdayCapitalized')} ${timeStr}`;
  return `${date.getDate()}. ${formatMonth(date, 'short')} ${date.getFullYear() !== now.getFullYear() ? date.getFullYear() + ' ' : ''}${timeStr}`;
}
