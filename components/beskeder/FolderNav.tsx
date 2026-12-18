import { useEffect, useRef, useState } from 'preact/hooks';
import {
  ChevronDown, ChevronRight, Clock, FolderOpen, Flag, Inbox, MailWarning, PenSquare, Send, Trash2, Users,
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

function containsSelected(folder: BeskedFolder): boolean {
  return folder.children.some((child) => child.isSelected || containsSelected(child));
}

function FolderItem({
  folder,
  depth,
  onSelect,
  disabled,
}: {
  folder: BeskedFolder;
  depth: number;
  onSelect: (commandArgument: string) => void;
  disabled?: boolean;
}) {
  const hasChildren = folder.isExpandable && folder.children.length > 0;
  const [open, setOpen] = useState(() => containsSelected(folder));
  return (
    <li>
      <button
        type="button"
        disabled={disabled}
        aria-current={folder.isSelected ? 'page' : undefined}
        aria-expanded={hasChildren ? open : undefined}
        onClick={() => (hasChildren ? setOpen((v) => !v) : onSelect(folder.commandArgument))}
        className={cn(
          'group flex w-full items-center gap-2.5 rounded-lg py-2 pr-2 text-left text-lg transition-[background-color,color] duration-150 disabled:opacity-60',
          folder.isSelected
            ? 'bg-card font-semibold text-foreground shadow-[inset_0_0_0_1px_var(--border)]'
            : 'text-muted-foreground hover:bg-card/70 hover:text-foreground',
        )}
        style={{ paddingLeft: `${10 + depth * 14}px` }}
      >
        <span className={cn('shrink-0', folder.isSelected ? 'text-primary' : 'text-muted-foreground/80')}>
          {depth === 0 ? <FolderIcon id={folder.id} /> : <FolderOpen size={14} />}
        </span>
        <span className="min-w-0 flex-1 truncate">{folder.name}</span>
        {hasChildren && (
          <span className="shrink-0 opacity-60 group-hover:opacity-100">
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
        )}
      </button>
      {hasChildren && open && (
        <ul className="mt-0.5 space-y-0.5">
          {folder.children.map((child) => (
            <FolderItem key={child.id} folder={child} depth={depth + 1} onSelect={onSelect} disabled={disabled} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** Vertical folder column (wide containers). */
export function FolderRail({
  folders,
  onSelect,
  onCompose,
  disabled,
}: {
  folders: BeskedFolder[];
  onSelect: (commandArgument: string) => void;
  onCompose: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="p-3">
        <button
          type="button"
          onClick={onCompose}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2.5 text-lg font-semibold text-primary-foreground shadow-[0_1px_2px_oklch(0_0_0/0.12)] transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.98]"
        >
          <PenSquare size={16} />
          {t('beskeder.page.newMessage')}
        </button>
      </div>
      <div className="px-4 pb-1.5 pt-1 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        {t('beskeder.chat.folders')}
      </div>
      <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 [scrollbar-gutter:stable]">
        <ul className="space-y-0.5">
          {sortFolders(folders).map((folder) => (
            <FolderItem key={folder.id} folder={folder} depth={0} onSelect={onSelect} disabled={disabled} />
          ))}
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
}: {
  folders: BeskedFolder[];
  currentFolderName: string;
  onSelect: (commandArgument: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const selected = findSelected(folders);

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
        <span className="truncate">{selected?.name || currentFolderName}</span>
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
                onSelect={(cmd) => { setOpen(false); onSelect(cmd); }}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
