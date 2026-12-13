import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Eye, EyeOff, RotateCcw } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  canMove,
  cardPosition,
  type ForsideCardLayout,
  type ForsideColumn,
  type MoveDirection,
} from '@/lib/forside-layout';

export interface CustomizeCard {
  id: string;
  name: string;
  icon: any;
}

interface Props {
  layout: ForsideCardLayout;
  /** Cards present on this page (others keep their place but aren't listed). */
  cards: CustomizeCard[];
  /** Hidden ids incl. aktuelInfo when its setting is off. */
  hiddenIds: string[];
  onMove(id: string, direction: MoveDirection): void;
  onToggleHidden(id: string, hidden: boolean): void;
  onReset(): void;
  onDone(): void;
}

const ACTIONS: { dir: MoveDirection; icon: any; key: 'moveUp' | 'moveDown' | 'moveLeft' | 'moveRight' }[] = [
  { dir: 'up', icon: ArrowUp, key: 'moveUp' },
  { dir: 'down', icon: ArrowDown, key: 'moveDown' },
  { dir: 'left', icon: ArrowLeft, key: 'moveLeft' },
  { dir: 'right', icon: ArrowRight, key: 'moveRight' },
];

/**
 * "Tilpas" mode for the forside: per column a list of cards with
 * up/down/other-column buttons and an eye toggle. Plain buttons, so it is
 * fully keyboard accessible; focus follows the moved card and every change
 * is announced in a polite live region.
 */
export function ForsideCustomize({ layout, cards, hiddenIds, onMove, onToggleHidden, onReset, onDone }: Props) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const [announcement, setAnnouncement] = useState('');
  const pendingFocus = useRef<{ id: string; action: string } | null>(null);
  const available = cards.map((c) => c.id);
  const byId = new Map(cards.map((c) => [c.id, c]));

  useEffect(() => {
    rootRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  }, []);

  // Layout effect: move focus in the same frame as the reorder.
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    pendingFocus.current = null;
    const row = rootRef.current?.querySelector<HTMLElement>(`[data-card-row="${CSS.escape(pending.id)}"]`);
    if (!row) return;
    // Moved to the other column: its "move back" button sits where focus was.
    const opposite: Record<string, string> = { up: 'down', down: 'up', left: 'right', right: 'left' };
    const pick = (action?: string) => action ? row.querySelector<HTMLButtonElement>(`[data-action="${action}"]:not([disabled])`) : null;
    (pick(pending.action) ?? pick(opposite[pending.action]) ?? row.querySelector<HTMLButtonElement>('button:not([disabled])'))?.focus();
  });

  const columnLabel = (column: ForsideColumn) => (column === 'left' ? t('forside.customize.leftColumn') : t('forside.customize.rightColumn'));

  const move = (id: string, dir: MoveDirection) => {
    onMove(id, dir);
    pendingFocus.current = { id, action: dir };
  };

  // Announce after the parent re-rendered with the new layout.
  const lastMove = useRef<string | null>(null);
  useLayoutEffect(() => {
    const id = lastMove.current;
    if (!id) return;
    lastMove.current = null;
    const pos = cardPosition(layout, id, available);
    const card = byId.get(id);
    if (pos && card) {
      setAnnouncement(t('forside.customize.announcePosition', {
        name: card.name,
        position: String(pos.position),
        total: String(pos.total),
        column: columnLabel(pos.column).toLowerCase(),
      }));
    }
  }, [layout]);

  const renderColumn = (column: ForsideColumn) => {
    const ids = layout[column].filter((id) => byId.has(id));
    return (
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{columnLabel(column)}</h3>
        <ol className="flex flex-col gap-2" aria-label={columnLabel(column)}>
          {ids.map((id) => {
            const card = byId.get(id)!;
            const Icon = card.icon;
            const hidden = hiddenIds.includes(id);
            return (
              <li
                key={id}
                data-card-row={id}
                className={cn(
                  'flex items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2 shadow-sm transition-opacity',
                  hidden && 'border-dashed opacity-60',
                )}
              >
                <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
                  <Icon size={15} strokeWidth={2} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{card.name}</span>
                  {hidden && <span className="block text-xs text-muted-foreground">{t('forside.customize.hidden')}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-0.5">
                  {ACTIONS.map(({ dir, icon: ActionIcon, key }) => {
                    if ((dir === 'left' && column === 'left') || (dir === 'right' && column === 'right')) return null;
                    const enabled = canMove(layout, id, dir, available);
                    return (
                      <button
                        key={dir}
                        type="button"
                        data-action={dir}
                        disabled={!enabled}
                        onClick={() => { lastMove.current = id; move(id, dir); }}
                        aria-label={t(`forside.customize.${key}`, { name: card.name })}
                        title={t(`forside.customize.${key}`, { name: card.name })}
                        className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-30"
                      >
                        <ActionIcon size={15} aria-hidden="true" />
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    data-action="toggle"
                    aria-pressed={!hidden}
                    onClick={() => {
                      onToggleHidden(id, !hidden);
                      pendingFocus.current = { id, action: 'toggle' };
                      setAnnouncement(t(hidden ? 'forside.customize.announceShown' : 'forside.customize.announceHidden', { name: card.name }));
                    }}
                    aria-label={t(hidden ? 'forside.customize.show' : 'forside.customize.hide', { name: card.name })}
                    title={t(hidden ? 'forside.customize.show' : 'forside.customize.hide', { name: card.name })}
                    className="ml-1 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
                  >
                    {hidden ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                  </button>
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    );
  };

  return (
    <section
      ref={rootRef}
      aria-labelledby="bl-forside-customize-title"
      className="flex flex-col gap-4 rounded-xl border border-primary/30 bg-primary/[0.03] p-4 animate-[bl-fade-in_200ms_var(--ease-out)_both]"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onDone();
        }
      }}
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="bl-forside-customize-title" className="text-base font-semibold text-foreground">{t('forside.customize.title')}</h2>
          <p className="text-sm text-muted-foreground">{t('forside.customize.hint')}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              onReset();
              setAnnouncement(t('forside.customize.announceReset'));
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <RotateCcw size={14} aria-hidden="true" />
            {t('forside.customize.reset')}
          </button>
          <button
            type="button"
            data-autofocus
            onClick={onDone}
            className="inline-flex items-center rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {t('forside.customize.done')}
          </button>
        </div>
      </div>
      <div className="il-forside-dashboard-grid grid grid-cols-1 gap-4">
        {renderColumn('left')}
        {renderColumn('right')}
      </div>
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
    </section>
  );
}
