import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Search, Star, Clock, Loader2, Users } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { fetchAvanceretSkemaDropdownItems } from '@/lib/findskema-cache';
import { getFindSkemaTypeKeyFromId } from '@/lib/findskema-types';
import { createSearchText, searchItems, type SearchableItem } from '@/lib/fuzzy-search';
import { getRecentPeople, getStarredPeople } from '@/lib/findskema-storage';
import { targetFromDropdownId, type CompareTarget } from '@/lib/schedule-compare';
import { cn } from '@/lib/utils';

/**
 * Person picker for schedule compare. Same data and search as FindSkema /
 * StudentSearch (Lectio's AvanceretSkema dropdown + the shared fuzzy search),
 * limited to students and teachers, with the FindSkema favourites and recents
 * first. Only people Lectio's own search offers can be picked.
 */
export function ComparePicker({
  schoolId,
  onPick,
}: {
  schoolId: string;
  onPick: (target: CompareTarget) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<SearchableItem[] | null>(null);
  const [error, setError] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    let cancelled = false;
    fetchAvanceretSkemaDropdownItems(schoolId)
      .then((raw) => {
        if (cancelled) return;
        const parsed: SearchableItem[] = [];
        for (const item of raw as unknown[][]) {
          const id = String(item[1] ?? '');
          if (!/^[ST]\d+$/.test(id)) continue;
          const type = getFindSkemaTypeKeyFromId(id);
          if (type !== 'S' && type !== 'T') continue;
          const name = String(item[0] ?? '');
          const shortName = (item[7] as string | null) || null;
          const longName = (item[8] as string | null) || null;
          parsed.push({ name, id, type, shortName, longName, searchText: createSearchText(name, shortName, longName) });
        }
        setItems(parsed);
      })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [schoolId]);

  const quick = useMemo(() => {
    const own = (p: { schoolId?: string }) => !p.schoolId || p.schoolId === schoolId;
    const seen = new Set<string>();
    const out: Array<{ id: string; name: string; group: 'fav' | 'recent' }> = [];
    for (const p of getStarredPeople().filter(own)) {
      if (!/^[ST]\d+$/.test(p.id) || seen.has(p.id)) continue;
      seen.add(p.id);
      out.push({ id: p.id, name: p.name, group: 'fav' });
    }
    for (const p of getRecentPeople().filter(own)) {
      if (!/^[ST]\d+$/.test(p.id) || seen.has(p.id)) continue;
      seen.add(p.id);
      out.push({ id: p.id, name: p.name, group: 'recent' });
    }
    return out.slice(0, 10);
  }, [schoolId]);

  const results = useMemo(() => {
    if (!items || query.trim().length < 2) return [];
    return searchItems(items, query, new Set(['S', 'T']), 12).map((r) => ({ id: r.item.id, name: r.item.name, group: 'result' as const }));
  }, [items, query]);

  const rows = query.trim().length >= 2 ? results : quick;
  useEffect(() => setActive(0), [query]);

  const pick = (row: { id: string; name: string }) => {
    const target = targetFromDropdownId(row.id, row.name);
    if (target) onPick(target);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(rows.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
            else if (e.key === 'Enter' && rows[active]) { e.preventDefault(); pick(rows[active]); }
          }}
          placeholder={items === null && !error ? t('scheduleExtras.compareLoadingList') : t('scheduleExtras.compareSearch')}
          aria-label={t('scheduleExtras.compareSearch')}
          className="h-9 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-sm text-foreground outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted-foreground/70 focus:border-primary focus:ring-2 focus:ring-primary/20"
        />
      </div>

      {error && <p className="m-0 px-1 text-sm text-destructive">{t('scheduleExtras.compareLoadError')}</p>}

      <ul role="listbox" className="m-0 max-h-72 list-none overflow-y-auto p-0" aria-label={t('scheduleExtras.compareTitle')}>
        {rows.length === 0 && query.trim().length >= 2 && items !== null && (
          <li className="px-3 py-4 text-center text-sm text-muted-foreground">{t('scheduleExtras.compareNoResults')}</li>
        )}
        {rows.length === 0 && query.trim().length < 2 && items === null && !error && (
          <li className="flex items-center justify-center gap-2 px-3 py-4 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> {t('scheduleExtras.compareLoadingList')}
          </li>
        )}
        {rows.map((row, i) => {
          const teacher = row.id.startsWith('T');
          return (
            <li key={row.id} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(row)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-popover-foreground transition-[background-color] duration-100',
                  i === active ? 'bg-accent' : 'hover:bg-accent',
                )}
              >
                {row.group === 'fav' ? (
                  <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-500" />
                ) : row.group === 'recent' ? (
                  <Clock className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <Users className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate">{row.name}</span>
                <span className={cn(
                  'shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium',
                  teacher
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                    : 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300',
                )}>
                  {teacher ? t('scheduleExtras.compareTeacher') : t('scheduleExtras.compareStudent')}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
