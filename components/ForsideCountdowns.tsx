import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Hourglass, Plus, X } from 'lucide-react';
import { useTranslation, formatLocaleTime, type TFunction } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { getHoldHue } from '@/lib/hold-mapping';
import { getLoggedInUserId } from '@/lib/profile-cache';
import { toLocalISODate } from '@/lib/local-date';
import { countdownDays, parseLocalISODate } from '@/lib/tonight/dates';
import {
  activeCountdowns,
  COUNTDOWN_TITLE_MAX_LENGTH,
  removeCountdown,
  upsertCountdown,
  type Countdown,
} from '@/lib/tonight/model';
import { newLocalId, useCountdowns } from '@/lib/tonight/storage';

function daysLabel(days: number, t: TFunction): string {
  if (days <= 0) return t('forside.countdowns.today');
  if (days === 1) return t('forside.countdowns.tomorrow');
  return t('forside.countdowns.days', { n: days });
}

function openCountdown(countdown: Countdown) {
  if (countdown.kind !== 'assignment' || !countdown.url) return;
  const deadline = countdown.deadlineAt ? new Date(countdown.deadlineAt) : parseLocalISODate(countdown.date) ?? new Date();
  window.dispatchEvent(new CustomEvent('betterlectio:openOpgaveDetail', {
    detail: {
      entry: {
        title: countdown.title,
        url: countdown.url,
        hold: countdown.hold || '',
        deadline,
        deadlineText: countdown.deadlineText || '',
        studentTime: '',
        status: 'venter' as const,
        absence: '',
        awaiting: '',
        note: '',
        grade: '',
        gradeExtra: '',
      },
    },
  }));
}

/**
 * Pinned countdowns on the forside: "SOP · 21 dage". Assignments are pinned
 * from Opgaver / the assignment sheet; custom events are added here. Stored
 * only in this browser.
 */
export function ForsideCountdowns({ schoolId }: { schoolId: string }) {
  const { t } = useTranslation();
  const studentId = useMemo(() => getLoggedInUserId(), []);
  const { items, loaded, update } = useCountdowns(schoolId, studentId);
  const [adding, setAdding] = useState(false);

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 5 * 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Expired countdowns vanish the day after; drop them from storage too.
  useEffect(() => {
    if (!loaded) return;
    const active = activeCountdowns(items, now);
    if (active.length !== items.length) update((list) => activeCountdowns(list, new Date()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, toLocalISODate(now)]);

  const active = activeCountdowns(items, now);
  if (!loaded) return null;

  return (
    <div className="flex flex-col gap-2" aria-label={t('forside.countdowns.title')} role="region">
      <div className="flex flex-wrap items-center gap-2">
        {active.map((countdown) => {
          const date = parseLocalISODate(countdown.date)!;
          const days = countdownDays(now, date);
          const time = countdown.deadlineAt && days <= 1
            ? formatLocaleTime(new Date(countdown.deadlineAt), { hour: '2-digit', minute: '2-digit' })
            : null;
          const urgent = days <= 1;
          const soon = days > 1 && days <= 7;
          const clickable = countdown.kind === 'assignment' && !!countdown.url;
          return (
            <div
              key={countdown.id}
              className={cn(
                'group/cd relative inline-flex max-w-full items-center rounded-full border bg-card shadow-sm transition-[border-color,background-color] duration-150',
                urgent
                  ? 'border-[oklch(0.8_0.09_50)] bg-[oklch(0.97_0.025_50)] dark:border-[oklch(0.45_0.08_50)] dark:bg-[oklch(0.2_0.03_50)]'
                  : 'border-border',
              )}
            >
              <button
                type="button"
                onClick={() => openCountdown(countdown)}
                disabled={!clickable}
                title={countdown.title}
                className={cn(
                  'inline-flex min-w-0 items-center gap-2 rounded-full py-1.5 pl-3 pr-1.5 text-left text-sm disabled:cursor-default',
                  clickable && 'cursor-pointer',
                )}
              >
                {countdown.hold ? (
                  <span
                    className="size-2 shrink-0 rounded-full [background:oklch(0.62_0.15_var(--hold-hue))]"
                    style={{ '--hold-hue': getHoldHue(countdown.hold) } as any}
                    aria-hidden
                  />
                ) : (
                  <Hourglass size={13} className="shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="min-w-0 max-w-[14rem] truncate font-medium text-foreground">{countdown.title}</span>
                <span className="text-muted-foreground/60" aria-hidden>·</span>
                <span
                  className={cn(
                    'shrink-0 font-semibold tabular-nums',
                    urgent
                      ? 'text-[oklch(0.52_0.18_50)] dark:text-[oklch(0.76_0.15_50)]'
                      : soon
                        ? 'text-[oklch(0.5_0.12_80)] dark:text-[oklch(0.76_0.1_80)]'
                        : 'text-foreground',
                  )}
                >
                  {daysLabel(days, t)}{time ? ` · ${time}` : ''}
                </span>
              </button>
              <button
                type="button"
                onClick={() => update((list) => removeCountdown(list, countdown.id))}
                aria-label={`${t('forside.countdowns.remove')}: ${countdown.title}`}
                title={t('forside.countdowns.remove')}
                className="mr-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-0 transition-[opacity,background-color,color] duration-150 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/cd:opacity-100 max-md:opacity-60"
              >
                <X size={12} />
              </button>
            </div>
          );
        })}

        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            title={t('forside.countdowns.localOnly')}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-dashed border-border px-3 py-1.5 text-sm font-medium text-muted-foreground transition-[border-color,color,background-color,transform] duration-150 hover:border-primary/40 hover:bg-primary/5 hover:text-primary active:scale-[0.96]"
          >
            <Plus size={14} />
            {t('forside.countdowns.add')}
          </button>
        )}
      </div>

      {adding && (
        <NewCountdownForm
          t={t}
          minDate={toLocalISODate(now)}
          onCancel={() => setAdding(false)}
          onSave={(title, date) => {
            update((list) => upsertCountdown(list, {
              id: `custom:${newLocalId()}`,
              kind: 'custom',
              title,
              date,
              createdAt: Date.now(),
            }));
            setAdding(false);
          }}
        />
      )}
    </div>
  );
}

function NewCountdownForm({
  t,
  minDate,
  onCancel,
  onSave,
}: {
  t: TFunction;
  minDate: string;
  onCancel: () => void;
  onSave: (title: string, date: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { nameRef.current?.focus(); }, []);
  const valid = title.trim().length > 0 && !!parseLocalISODate(date) && date >= minDate;

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); if (valid) onSave(title.trim(), date); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } }}
      className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-3 shadow-sm animate-[bl-rise_200ms_var(--ease-out)_both]"
      aria-label={t('forside.countdowns.newTitle')}
    >
      <label className="flex min-w-[12rem] flex-1 flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">{t('forside.countdowns.nameLabel')}</span>
        <input
          ref={nameRef}
          type="text"
          value={title}
          maxLength={COUNTDOWN_TITLE_MAX_LENGTH}
          onInput={(e) => setTitle((e.target as HTMLInputElement).value)}
          placeholder={t('forside.countdowns.namePlaceholder')}
          className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">{t('forside.countdowns.dateLabel')}</span>
        <input
          type="date"
          value={date}
          min={minDate}
          onInput={(e) => setDate((e.target as HTMLInputElement).value)}
          className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring [color-scheme:light] dark:[color-scheme:dark]"
        />
      </label>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-9 cursor-pointer items-center rounded-md px-3 text-sm font-medium text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent hover:text-foreground"
        >
          {t('forside.countdowns.cancel')}
        </button>
        <button
          type="submit"
          disabled={!valid}
          className="inline-flex h-9 cursor-pointer items-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground transition-[background-color,opacity,transform] duration-150 hover:bg-primary/90 active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('forside.countdowns.save')}
        </button>
      </div>
    </form>
  );
}
