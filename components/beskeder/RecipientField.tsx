import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { Loader2, Star, Users, X } from 'lucide-react';
import { searchRecipients, splitRecipientTitle, type RecipientKind, type RecipientOption } from '@/lib/beskeder-recipient-search';
import type { SavedRecipient } from '@/lib/beskeder-local';
import { getDisplayNameFromLookupId, getNameAliasesFromLookupId, type StudentsMap } from '@/lib/supabase/student-lookup';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { ChatAvatar } from './ChatAvatar';

export interface RecipientChip {
  /** Stable key: Lectio context id when known, else the name. */
  key: string;
  name: string;
  kind: RecipientKind;
  contextId: string | null;
  pending?: boolean;
  removing?: boolean;
  onRemove?: () => void;
}

export function useKindLabel() {
  const { t } = useTranslation();
  return (kind: RecipientKind): string => {
    switch (kind) {
      case 'student': return t('beskeder.compose.recipientTypes.student');
      case 'teacher': return t('beskeder.compose.recipientTypes.teacher');
      case 'hold': return t('beskeder.compose.recipientTypes.team');
      case 'group': return t('beskeder.compose.recipientTypes.group');
      default: return t('beskeder.compose.recipientTypes.recipient');
    }
  };
}

function isPersonKind(kind: RecipientKind) {
  return kind === 'student' || kind === 'teacher';
}

/**
 * "Til": chips (avatar, name, kind) plus an inline combobox. Arrow keys move,
 * Enter adds, Backspace on an empty field removes the last chip, Esc closes.
 * With an empty field it offers Favoritter, then Seneste.
 */
export function RecipientField({
  chips,
  directory,
  directoryState,
  favorites,
  recents,
  onAdd,
  onToggleFavorite,
  disabled,
  inputRef,
  invalid,
  schoolId,
  studentsMap,
}: {
  chips: RecipientChip[];
  directory: RecipientOption[];
  directoryState: 'loading' | 'ready' | 'error';
  favorites: SavedRecipient[];
  recents: SavedRecipient[];
  onAdd: (recipient: SavedRecipient) => void;
  onToggleFavorite: (recipient: SavedRecipient) => void;
  disabled?: boolean;
  inputRef: RefObject<HTMLInputElement>;
  invalid?: boolean;
  schoolId: string;
  studentsMap: StudentsMap | null;
}) {
  const { t } = useTranslation();
  const kindLabel = useKindLabel();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useMemo(() => `bl-recipients-${Math.random().toString(36).slice(2, 8)}`, []);

  const chosen = useMemo(() => new Set(chips.map((c) => c.contextId || c.key)), [chips]);
  const favoriteKeys = useMemo(() => new Set(favorites.map((f) => f.key)), [favorites]);

  const results: SavedRecipient[] = useMemo(() => {
    if (!query.trim()) return [];
    return searchRecipients(directory, query, {
      exclude: chosen,
      aliases: (option) => (option.kind === 'student' ? getNameAliasesFromLookupId(studentsMap, option.key, option.title) : []),
    }).map((option) => ({ key: option.key, title: option.title, kind: option.kind }));
  }, [query, directory, chosen, studentsMap]);

  const idle = !query.trim();
  const favoriteRows = idle ? favorites.filter((f) => !chosen.has(f.key)) : [];
  const recentRows = idle ? recents.filter((r) => !chosen.has(r.key) && !favoriteKeys.has(r.key)).slice(0, 6) : [];
  const rows = idle ? [...favoriteRows, ...recentRows] : results;

  useEffect(() => { setActive(0); }, [query]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const add = (recipient: SavedRecipient) => {
    onAdd(recipient);
    setQuery('');
    setActive(0);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(i + 1, Math.max(0, rows.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      if (!open || rows.length === 0) return;
      e.preventDefault();
      add(rows[Math.min(active, rows.length - 1)]);
    } else if (e.key === 'Escape') {
      if (open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    } else if (e.key === 'Backspace' && !query) {
      const last = [...chips].reverse().find((c) => c.onRemove && !c.pending && !c.removing);
      if (last) { e.preventDefault(); last.onRemove!(); }
    } else if (!open) {
      setOpen(true);
    }
  };

  const renderRow = (recipient: SavedRecipient, index: number) => {
    // Lectio's raw title ("Anna Bang-Olsen(k) (2y 04)") → clean name + class/initials as secondary text.
    const person = isPersonKind(recipient.kind);
    const split = person ? splitRecipientTitle(recipient.title) : { name: recipient.title, detail: '' };
    const displayName = getDisplayNameFromLookupId(studentsMap, recipient.key, split.name);
    const secondary = split.detail ? `${kindLabel(recipient.kind)} · ${split.detail}` : kindLabel(recipient.kind);
    const fav = favoriteKeys.has(recipient.key);
    return (
      <div
        key={recipient.key}
        id={`${listId}-${index}`}
        role="option"
        aria-selected={index === active}
        className={cn('group flex items-center gap-1 rounded-md pr-1', index === active ? 'bg-accent' : 'hover:bg-accent/70')}
        onMouseEnter={() => setActive(index)}
      >
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => add(recipient)}
          className="flex min-w-0 flex-1 items-center gap-3 px-2.5 py-2 text-left"
        >
          {isPersonKind(recipient.kind)
            ? <ChatAvatar name={displayName} lectioName={recipient.title} contextCardId={recipient.key} schoolId={schoolId} studentsMap={studentsMap} size={34} />
            : <span className="inline-flex size-[34px] shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Users size={16} /></span>}
          <span className="min-w-0">
            <span className="block truncate text-base font-medium text-foreground" data-bl-recipient-name>{displayName}</span>
            <span className="block truncate text-sm text-muted-foreground" data-bl-recipient-detail>{secondary}</span>
          </span>
        </button>
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onToggleFavorite(recipient)}
          aria-label={fav ? t('beskeder.v3.removeFavorite') : t('beskeder.v3.addFavorite')}
          title={fav ? t('beskeder.v3.removeFavorite') : t('beskeder.v3.addFavorite')}
          className={cn('inline-flex size-8 shrink-0 items-center justify-center rounded-md transition-opacity hover:bg-card', fav ? 'text-[oklch(0.72_0.16_80)]' : 'text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100')}
        >
          <Star size={15} className={fav ? 'fill-current' : ''} />
        </button>
      </div>
    );
  };

  return (
    <div ref={rootRef} className="relative" data-bl-recipient-field>
      <div
        className={cn(
          'flex min-h-12 flex-wrap items-center gap-1.5 rounded-lg border bg-muted/30 px-2 py-1.5 transition-[border-color,box-shadow]',
          invalid ? 'border-destructive/60 ring-2 ring-destructive/15' : open ? 'border-ring ring-2 ring-ring/15' : 'border-border',
        )}
        onClick={() => inputRef.current?.focus()}
      >
        {chips.map((chip) => {
          const chipName = isPersonKind(chip.kind) ? splitRecipientTitle(chip.name).name : chip.name;
          const displayName = chip.contextId ? getDisplayNameFromLookupId(studentsMap, chip.contextId, chipName) : chipName;
          const fav = !!chip.contextId && favoriteKeys.has(chip.contextId);
          return (
            <span
              key={chip.key}
              data-bl-chip={chip.pending ? 'pending' : 'added'}
              className={cn(
                'group/chip inline-flex max-w-full items-center gap-1.5 rounded-full border py-0.5 pl-0.5 pr-1',
                chip.pending ? 'border-dashed border-primary/40 bg-primary/[0.04] text-muted-foreground' : 'border-primary/20 bg-primary/[0.08] text-foreground',
                chip.removing && 'opacity-60',
              )}
            >
              {chip.pending
                ? <span className="inline-flex size-7 items-center justify-center"><Loader2 size={14} className="animate-spin" /></span>
                : isPersonKind(chip.kind) && chip.contextId
                  ? <ChatAvatar name={displayName} lectioName={chip.name} contextCardId={chip.contextId} schoolId={schoolId} studentsMap={studentsMap} size={28} />
                  : <span className="inline-flex size-7 items-center justify-center rounded-full bg-primary/15 text-primary"><Users size={13} /></span>}
              <span className="min-w-0 truncate text-base font-medium">{displayName}</span>
              <span className="shrink-0 text-sm text-muted-foreground">{kindLabel(chip.kind)}</span>
              {chip.contextId && !chip.pending && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onToggleFavorite({ key: chip.contextId!, title: chip.name, kind: chip.kind }); }}
                  aria-label={fav ? t('beskeder.v3.removeFavorite') : t('beskeder.v3.addFavorite')}
                  title={fav ? t('beskeder.v3.removeFavorite') : t('beskeder.v3.addFavorite')}
                  className={cn('inline-flex size-6 items-center justify-center rounded-full hover:bg-card', fav ? 'text-[oklch(0.72_0.16_80)]' : 'text-muted-foreground opacity-0 group-hover/chip:opacity-100 focus-visible:opacity-100')}
                >
                  <Star size={12} className={fav ? 'fill-current' : ''} />
                </button>
              )}
              {chip.onRemove && !chip.pending && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); chip.onRemove!(); }}
                  disabled={chip.removing || disabled}
                  aria-label={t('beskeder.compose.removeRecipient', { name: displayName })}
                  title={t('beskeder.compose.removeRecipient', { name: displayName })}
                  className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-card hover:text-foreground disabled:opacity-50"
                >
                  {chip.removing ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
                </button>
              )}
            </span>
          );
        })}
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && rows.length ? `${listId}-${active}` : undefined}
          aria-label={t('beskeder.compose.recipientsLabel')}
          value={query}
          disabled={disabled}
          onInput={(e) => { setQuery((e.target as HTMLInputElement).value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder={chips.length ? '' : t('beskeder.compose.recipientSearchPlaceholder')}
          autoComplete="off"
          spellcheck={false}
          className="h-9 min-w-40 flex-1 border-0 bg-transparent px-1.5 text-lg text-foreground outline-none"
        />
      </div>

      {open && !disabled && (
        <div id={listId} role="listbox" className="absolute left-0 top-[calc(100%+6px)] z-40 max-h-96 w-full overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-[0_4px_16px_oklch(0_0_0/0.08),0_1px_3px_oklch(0_0_0/0.04)]">
          {directoryState === 'loading' && !idle && (
            <div className="flex items-center gap-2 px-2.5 py-2 text-base text-muted-foreground"><Loader2 size={15} className="animate-spin" /> {t('beskeder.v3.recipientsLoading')}</div>
          )}
          {directoryState === 'error' && (
            <div className="px-2.5 py-2 text-base text-destructive">{t('beskeder.v3.recipientsError')}</div>
          )}
          {idle && favoriteRows.length > 0 && <GroupLabel>{t('beskeder.v3.favorites')}</GroupLabel>}
          {idle && favoriteRows.map((r, i) => renderRow(r, i))}
          {idle && recentRows.length > 0 && <GroupLabel>{t('beskeder.v3.recent')}</GroupLabel>}
          {idle && recentRows.map((r, i) => renderRow(r, favoriteRows.length + i))}
          {idle && rows.length === 0 && directoryState !== 'error' && (
            <div className="px-2.5 py-2 text-base text-muted-foreground">{t('beskeder.v3.typeToSearch')}</div>
          )}
          {!idle && directoryState === 'ready' && results.length === 0 && (
            <div className="px-2.5 py-2 text-base text-muted-foreground">{t('beskeder.v3.noRecipientResults', { query: query.trim() })}</div>
          )}
          {!idle && results.map((r, i) => renderRow(r, i))}
        </div>
      )}
    </div>
  );
}

function GroupLabel({ children }: { children: preact.ComponentChildren }) {
  return <div className="px-2.5 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{children}</div>;
}
