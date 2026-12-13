// School-year picker, the "you are viewing another year" banner, and Lectio's
// second-row tabs (Karaktermeddelelse, Valgfag, …) for the sidebar layout.
//
// The picker and the banner's switch-back button are the ONLY callers of
// `switchSchoolYear` (lib/school-year-switch.ts): Lectio keeps the year in the
// server session, so it changes only when the student picks one here.

import { useState } from 'preact/hooks';
import { CalendarRange, History, Loader2 } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { render } from '@/lib/i18n/render';
import { cn } from '@/lib/utils';
import type { LectioNavigationItem } from '@/lib/lectio-navigation';
import { parseLectioNavigation } from '@/lib/lectio-navigation';
import { isSidebarNavigation, subTabFamily, usableSubTabs } from '@/lib/lectio-subtabs';
import {
  readSchoolYear,
  schoolYearLabel,
  schoolYearStatus,
  currentSchoolYear,
  type SchoolYearInfo,
} from '@/lib/school-year';
import { canSwitchSchoolYear, switchSchoolYear } from '@/lib/school-year-switch';

function useSwitch() {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = async (year: number) => {
    setFailed(false);
    setPending(true);
    const result = await switchSchoolYear(year);
    // 'submitted' navigates away; keep the pending state until then.
    if (result !== 'submitted' && result !== 'busy') {
      setPending(false);
      if (result === 'failed' || result === 'unavailable') setFailed(true);
    }
  };
  return { pending, failed, run };
}

// ── Picker ──────────────────────────────────────────────────────────

export function SchoolYearPicker({ info, className }: { info: SchoolYearInfo; className?: string }) {
  const { t } = useTranslation();
  const { pending, failed, run } = useSwitch();
  const current = currentSchoolYear(info, new Date());
  const years = [...info.options].sort((a, b) => b - a);
  return (
    <div className={cn('flex flex-col items-end gap-1', className)}>
      <label
        className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm text-muted-foreground shadow-xs focus-within:ring-2 focus-within:ring-ring"
        title={t('schoolYear.pickerHint')}
      >
        {pending
          ? <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          : <CalendarRange className="size-4" aria-hidden="true" />}
        <span className="font-medium">{t('schoolYear.label')}</span>
        <select
          data-bl-school-year-picker
          className="cursor-pointer bg-transparent pr-1 text-sm font-semibold text-foreground tabular-nums outline-none disabled:cursor-progress"
          value={String(info.selected)}
          disabled={pending}
          aria-describedby="bl-school-year-picker-hint"
          onChange={(e) => {
            const year = Number((e.currentTarget as HTMLSelectElement).value);
            if (Number.isFinite(year) && year !== info.selected) void run(year);
          }}
        >
          {years.map((year) => (
            <option key={year} value={String(year)}>
              {year === current ? t('schoolYear.current', { year: schoolYearLabel(year) }) : schoolYearLabel(year)}
            </option>
          ))}
        </select>
      </label>
      <span id="bl-school-year-picker-hint" className="sr-only">{t('schoolYear.pickerHint')}</span>
      {pending && <span className="text-xs text-muted-foreground" role="status">{t('schoolYear.switching')}</span>}
      {failed && <span className="text-xs text-destructive" role="alert">{t('schoolYear.failed')}</span>}
    </div>
  );
}

/** The picker when this page carries Lectio's enabled year menu with a choice, else null. */
export function SchoolYearPickerFromPage({ className }: { className?: string }) {
  const info = readSchoolYear(document);
  if (!info || info.options.length < 2 || !canSwitchSchoolYear(document)) return null;
  return <SchoolYearPicker info={info} className={className} />;
}

// ── Banner ──────────────────────────────────────────────────────────

export function SchoolYearBanner({ selected, current, canSwitch }: { selected: number; current: number; canSwitch: boolean }) {
  const { t } = useTranslation();
  const { pending, failed, run } = useSwitch();
  return (
    <div
      role="status"
      className="mx-4 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-[oklch(0.8_0.12_80)] bg-[oklch(0.97_0.04_85)] px-4 py-3 text-[oklch(0.35_0.08_70)] dark:border-[oklch(0.45_0.08_80)] dark:bg-[oklch(0.27_0.04_80)] dark:text-[oklch(0.9_0.06_85)] sm:mx-6"
    >
      <History className="size-5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{t('schoolYear.bannerTitle', { year: schoolYearLabel(selected) })}</p>
        <p className="text-sm opacity-85">{t('schoolYear.bannerBody')}</p>
        {failed && <p className="mt-1 text-xs font-medium" role="alert">{t('schoolYear.failed')}</p>}
      </div>
      {canSwitch && (
        <button
          type="button"
          data-bl-school-year-switch-back
          disabled={pending}
          onClick={() => void run(current)}
          className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-[oklch(0.45_0.1_70)] px-3 py-1.5 text-sm font-semibold text-[oklch(0.99_0.01_85)] transition-colors hover:bg-[oklch(0.4_0.1_70)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-progress disabled:opacity-80 dark:bg-[oklch(0.85_0.1_85)] dark:text-[oklch(0.22_0.04_70)] dark:hover:bg-[oklch(0.9_0.08_85)]"
        >
          {pending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
          {pending ? t('schoolYear.switching') : t('schoolYear.switchBack', { current: schoolYearLabel(current) })}
        </button>
      )}
    </div>
  );
}

const BANNER_ID = 'bl-school-year-banner';

/**
 * Show (or remove) the banner at the top of the content area for the page now
 * shown. Pages without the year menu, or with Lectio's disabled single-year
 * menu (forside, beskeder), carry no signal and show nothing.
 */
export function syncSchoolYearBanner(doc: Document = document, now = new Date()): void {
  const container = doc.getElementById('il-lectio-content');
  const status = schoolYearStatus(readSchoolYear(doc), now);
  let host = doc.getElementById(BANNER_ID);
  if (!container || status.kind !== 'other') {
    if (host) {
      render(null, host);
      host.remove();
    }
    return;
  }
  if (!host) {
    host = doc.createElement('div');
    host.id = BANNER_ID;
    host.className = 'shrink-0';
  }
  if (host.parentElement !== container || container.firstElementChild !== host) {
    container.insertBefore(host, container.firstChild);
  }
  render(<SchoolYearBanner selected={status.selected} current={status.current} canSwitch={canSwitchSchoolYear(doc)} />, host);
}

// ── Lectio second-row tabs ─────────────────────────────────────────

export function LectioSubTabs({ items, className }: { items: LectioNavigationItem[]; className?: string }) {
  const { t } = useTranslation();
  if (items.length < 2) return null;
  return (
    <nav aria-label={t('lectioSubTabs.label')} className={cn('-mb-px flex min-w-0 gap-1 overflow-x-auto', className)}>
      {items.map((item) => (
        <a
          key={item.href}
          href={item.href}
          aria-current={item.active ? 'page' : undefined}
          className={cn(
            'whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-t-md',
            item.active
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:border-border hover:text-foreground',
          )}
        >
          {item.label}
        </a>
      ))}
    </nav>
  );
}

/** Tabs for the current page, sidebar layout only (the top bar shows the row itself). */
export function currentPageSubTabs(doc: Document = document): LectioNavigationItem[] {
  if (!isSidebarNavigation(doc)) return [];
  if (!subTabFamily(location.pathname, location.search)) return [];
  return usableSubTabs(parseLectioNavigation(doc).secondaryItems);
}

const NATIVE_HEADER_ID = 'bl-native-subnav';

/**
 * Native (not rebuilt) pages in an allowlisted family — Karaktermeddelelse,
 * Studieplan, Studieretning, Valgfag, Fagvalg — get Lectio's tabs back above
 * the native content, plus the year picker on grades pages. Returns false
 * when there is nothing to show.
 */
export function mountNativeSubnav(doc: Document = document): boolean {
  const container = doc.getElementById('il-lectio-content');
  const wrapper = doc.getElementById('il-original-content');
  if (!container || !wrapper || doc.getElementById(NATIVE_HEADER_ID)) return false;
  const family = subTabFamily(location.pathname, location.search);
  if (!family) return false;
  const tabs = currentPageSubTabs(doc);
  const info = readSchoolYear(doc);
  const showPicker = family === 'grades' && !!info && info.options.length > 1 && canSwitchSchoolYear(doc);
  if (tabs.length === 0 && !showPicker) return false;
  const host = doc.createElement('div');
  host.id = NATIVE_HEADER_ID;
  host.className = 'shrink-0';
  container.insertBefore(host, wrapper);
  render(
    <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-6 pt-5">
      <LectioSubTabs items={tabs} />
      {showPicker && <SchoolYearPickerFromPage className="pb-2" />}
    </div>,
    host,
  );
  return true;
}
