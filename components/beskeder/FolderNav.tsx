import { useEffect, useRef, useState } from 'preact/hooks';
import {
  ChevronDown, ChevronRight, Clock, FileText, FolderOpen, Flag, Inbox, MailWarning, PenSquare, Send, Trash2, Users,
} from 'lucide-react';
import type { BeskedFolder } from '@/lib/beskeder-parser';
import { useTranslation } from '@/lib/i18n';
import { keyEventRoot } from '@/lib/key-events';
import { cn } from '@/lib/utils';

const FOLDER_ORDER: Record<string, number> = {
  '-70': 1, '-40': 2, '-50': 3, '-10': 4, '-80': 5, '-60': 6, '-20': 7, '-30': 8, '-35': 9,
};

export function sortFolders(folders: BeskedFolder[]): BeskedFolder[] {
  return [...folders].sort((a, b) => (FOLDER_ORDER[a.id] ?? 100) - (FOLDER_ORDER[b.id] ?? 100));
}

export function FolderIcon({ id, size = 16 }: { id: string; size?: number }) {
  switch (id) {
    case '-70': return <Clock size={size} />;
    case '-40': return <MailWarning size={size} />;
    case '-50': return <Flag size={size} />;
    case '-60': return <Trash2 size={size} />;
    case '-10': return <Inbox size={size} />;
    case '-80': return <Send size={size} />;
    case '-20':
    case '-30': return <Users size={size} />;
    default: return <FolderOpen size={size} />;
  }
}

export function findSelected(folders: BeskedFolder[]): BeskedFolder | null {
  for (const folder of folders) {
    if (folder.isSelected) return folder;
    const child = findSelected(folder.children);
    if (child) return child;
  }
  return null;
}

export function findById(folders: BeskedFolder[], id: string | null | undefined): BeskedFolder | null {
  if (!id) return null;
  for (const folder of folders) {
    if (folder.id === id) return folder;
    const child = findById(folder.children, id);
    if (child) return child;
  }
  return null;
}

function containsSelected(folder: BeskedFolder): boolean {
  return folder.children.some((child) => child.isSelected || containsSelected(child));
}

function FolderItem({
  folder,
  depth,
  onSelect,
  disabled,
  selectedId,
}: {
  folder: BeskedFolder;
  depth: number;
  onSelect: (commandArgument: string) => void;
  disabled?: boolean;
  selectedId?: string | null;
}) {
  const { t } = useTranslation();
  const hasChildren = folder.isExpandable && folder.children.length > 0;
  const isSelected = selectedId !== undefined ? selectedId === folder.id : folder.isSelected;
  const [open, setOpen] = useState(() => containsSelected(folder) || (!!selectedId && containsId(folder, selectedId)));
  // Parent folders (Hold, Indbyggede grupper, Egne grupper) are folders too:
  // the label selects them, the chevron only expands/collapses.
  return (
    <li>
      <div
        className={cn(
          'group flex w-full items-center rounded-lg text-lg transition-[background-color,color] duration-150',
          isSelected
            ? 'bg-card font-semibold text-foreground shadow-[inset_0_0_0_1px_var(--border)]'
            : 'text-muted-foreground hover:bg-card/70 hover:text-foreground',
        )}
      >
        <button
          type="button"
          disabled={disabled}
          aria-current={isSelected ? 'page' : undefined}
          data-bl-folder={folder.id}
          title={folder.name}
          onClick={() => onSelect(folder.commandArgument)}
          className="flex min-w-0 flex-1 items-center gap-2 py-2 pr-0.5 text-left disabled:opacity-60"
          style={{ paddingLeft: `${8 + depth * 14}px` }}
        >
          <span className={cn('shrink-0', isSelected ? 'text-primary' : 'text-muted-foreground/80')}>
            {depth === 0 ? <FolderIcon id={folder.id} /> : <FolderOpen size={14} />}
          </span>
          {/* One line: the rail is wide enough for "Indbyggede grupper"; longer custom names truncate (full name in the title). */}
          <span data-bl-folder-name className="min-w-0 flex-1 truncate">{folder.name}</span>
        </button>
        {hasChildren && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? t('beskeder.v3.collapseFolder', { name: folder.name }) : t('beskeder.v3.expandFolder', { name: folder.name })}
            onClick={() => setOpen((v) => !v)}
            className="mr-px inline-flex size-7 shrink-0 items-center justify-center rounded-md opacity-70 transition-[background-color,opacity] hover:bg-muted hover:opacity-100"
          >
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        )}
      </div>
      {hasChildren && open && (
        <ul className="mt-0.5 space-y-0.5">
          {folder.children.map((child) => (
            <FolderItem key={child.id} folder={child} depth={depth + 1} onSelect={onSelect} disabled={disabled} selectedId={selectedId} />
          ))}
        </ul>
      )}
    </li>
  );
}

function containsId(folder: BeskedFolder, id: string): boolean {
  return folder.children.some((child) => child.id === id || containsId(child, id));
}

/** Local "Kladder" entry (drafts saved in this browser), always last. */
function KladderItem({ count, active, onOpen }: { count: number; active?: boolean; onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'page' : undefined}
        title={t('beskeder.v3.kladderHint')}
        data-bl-folder="kladder"
        className={cn(
          'flex w-full items-center gap-2 rounded-lg py-2 pl-2 pr-2 text-left text-lg transition-[background-color,color] duration-150',
          active
            ? 'bg-card font-semibold text-foreground shadow-[inset_0_0_0_1px_var(--border)]'
            : 'text-muted-foreground hover:bg-card/70 hover:text-foreground',
        )}
      >
        <span className={cn('shrink-0', active ? 'text-primary' : 'text-muted-foreground/80')}><FileText size={16} /></span>
        <span data-bl-folder-name className="min-w-0 flex-1 truncate">{t('beskeder.v3.kladder')}</span>
        {count > 0 && <span className="shrink-0 rounded-full bg-muted px-1.5 text-sm tabular-nums text-muted-foreground">{count}</span>}
      </button>
    </li>
  );
}

export interface KladderEntryProps {
  kladderCount?: number;
  kladderActive?: boolean;
  onOpenKladder?: () => void;
}

/** Vertical folder column (wide containers). */
export function FolderRail({
  folders,
  onSelect,
  onCompose,
  disabled,
  selectedId,
  kladderCount = 0,
  kladderActive,
  onOpenKladder,
}: {
  folders: BeskedFolder[];
  onSelect: (commandArgument: string) => void;
  onCompose: () => void;
  disabled?: boolean;
  /** The folder shown now (overrides the doc's selection; null = none, e.g. Kladder). */
  selectedId?: string | null;
} & KladderEntryProps) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="p-3">
        <button
          type="button"
          onClick={onCompose}
          data-bl-new-message
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary-solid px-3 py-2.5 text-lg font-semibold text-primary-foreground shadow-[0_1px_2px_oklch(0_0_0/0.12)] transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.98]"
        >
          <PenSquare size={16} />
          {t('beskeder.page.newMessage')}
        </button>
      </div>
      <div className="px-3.5 pb-1.5 pt-1 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        {t('beskeder.chat.folders')}
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3 [scrollbar-width:thin]">
        <ul className="space-y-0.5">
          {sortFolders(folders).map((folder) => (
            <FolderItem key={folder.id} folder={folder} depth={0} onSelect={onSelect} disabled={disabled} selectedId={selectedId} />
          ))}
          {onOpenKladder && <KladderItem count={kladderCount} active={kladderActive} onOpen={onOpenKladder} />}
        </ul>
      </nav>
    </div>
  );
}

/** Folder switcher in the list header when the rail is hidden. */
export function FolderMenu({
  folders,
  currentFolderName,
  onSelect,
  disabled,
  selectedId,
  kladderCount = 0,
  kladderActive,
  onOpenKladder,
}: {
  folders: BeskedFolder[];
  currentFolderName: string;
  onSelect: (commandArgument: string) => void;
  disabled?: boolean;
  selectedId?: string | null;
} & KladderEntryProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const selected = selectedId !== undefined ? findById(folders, selectedId) : findSelected(folders);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    keyEventRoot().addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      keyEventRoot().removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative min-w-0" ref={ref}>
      <button
        type="button"
        disabled={disabled || folders.length === 0}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="-ml-1.5 inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-2xl font-bold tracking-[-0.01em] text-foreground transition-colors hover:bg-muted disabled:hover:bg-transparent"
      >
        <span className="truncate">{kladderActive ? currentFolderName : selected?.name || currentFolderName}</span>
        {folders.length > 0 && <ChevronDown size={16} className={cn('shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />}
      </button>
      {open && (
        <div className="absolute left-0 top-[calc(100%+6px)] z-40 max-h-[60vh] w-64 overflow-y-auto rounded-xl border border-border bg-popover p-1.5 shadow-[0_10px_32px_oklch(0_0_0/0.14)]">
          <ul className="space-y-0.5">
            {sortFolders(folders).map((folder) => (
              <FolderItem
                key={folder.id}
                folder={folder}
                depth={0}
                disabled={disabled}
                selectedId={selectedId}
                onSelect={(cmd) => { setOpen(false); onSelect(cmd); }}
              />
            ))}
            {onOpenKladder && (
              <KladderItem count={kladderCount} active={kladderActive} onOpen={() => { setOpen(false); onOpenKladder(); }} />
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
