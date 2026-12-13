import { Eye, EyeOff, Cloud } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { getHoldDisplayName } from '@/lib/hold-mapping';
import { getHiddenHoldMatcher, setHoldHidden } from '@/lib/schedule-hidden-holds';
import type { ScheduleExtrasState } from '@/lib/schedule-extras';
import { cn } from '@/lib/utils';

/** "Skjul hold": this week's holds with eye toggles (synced setting). */
export function HideHoldsPanel({ state }: { state: ScheduleExtrasState }) {
  const { t } = useTranslation();
  const schoolId = state.schoolId;
  if (!schoolId) return null;
  const matcher = getHiddenHoldMatcher(schoolId);

  const rows = [
    ...state.weekHolds.map((h) => ({ id: h.id, code: h.code, lessons: h.lessons })),
    ...state.hiddenElsewhere.map((h) => ({ id: h.id, code: h.code, lessons: 0 })),
  ];

  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 px-1 text-sm text-muted-foreground">{t('scheduleExtras.hideDescription')}</p>
      {rows.length === 0 ? (
        <p className="m-0 px-1 py-3 text-center text-sm text-muted-foreground">{t('scheduleExtras.hideNoHolds')}</p>
      ) : (
        <ul className="m-0 max-h-72 list-none overflow-y-auto p-0">
          {rows.map((row) => {
            const hidden = matcher.hasId(row.id);
            const name = row.code ? getHoldDisplayName(row.code) : row.id;
            const label = hidden ? t('scheduleExtras.hideShow', { code: row.code || name }) : t('scheduleExtras.hideHide', { code: row.code || name });
            return (
              <li key={row.id}>
                <button
                  type="button"
                  aria-pressed={hidden}
                  aria-label={label}
                  title={label}
                  onClick={() => setHoldHidden(schoolId, { id: row.id, code: row.code }, !hidden)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-[background-color] duration-100 hover:bg-accent"
                >
                  <span className={cn('min-w-0 flex-1', hidden && 'text-muted-foreground line-through decoration-muted-foreground/50')}>
                    <span className="block truncate font-medium">{name}</span>
                    {name !== row.code && row.code && (
                      <span className="block truncate text-xs text-muted-foreground">{row.code}</span>
                    )}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {row.lessons === 0
                      ? t('scheduleExtras.hideNotThisWeek')
                      : row.lessons === 1
                        ? t('scheduleExtras.hideLessonsOne')
                        : t('scheduleExtras.hideLessons', { n: row.lessons })}
                  </span>
                  {hidden ? (
                    <EyeOff className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <Eye className="size-4 shrink-0 text-foreground" />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="m-0 flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
        <Cloud className="size-3" /> {t('scheduleExtras.hideSynced')}
      </p>
    </div>
  );
}
