import { Fragment } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  AlertCircle, ArchiveRestore, BellOff, Check, CheckCheck, ExternalLink, Eye, Flag, FlagOff, Inbox, Loader2, LogIn, Mail, MailOpen, Minus,
  MoreHorizontal, Paperclip, PenSquare, Pin, PinOff, RefreshCw, Search, SearchX, Users, X,
} from 'lucide-react';
import type { BeskedFolder, BeskedThread, PersonRef } from '@/lib/beskeder-parser';
import { filterThreads, stepIndex, threadUrl, type QuickFilter } from '@/lib/beskeder-chat';
import { formatListDate } from '@/lib/beskeder-helpers';
import { pinsKey, refreshPinSubjects, splitPinned, togglePin, usePins } from '@/lib/beskeder-pins';
import { getCachedProfile, getLoggedInUserId } from '@/lib/profile-cache';
import { ensureNameIdCache, lookupContextCardIdByName } from '@/lib/findskema-storage';
import { useTranslation } from '@/lib/i18n';
import { keyEventRoot } from '@/lib/key-events';
import { getDisplayNameFromLookupId, type StudentsMap } from '@/lib/supabase/student-lookup';
import { getTeacherContextCardId, getTeacherName, loadTeacherNames, type TeacherCache } from '@/lib/teacher-cache';
import { cn } from '@/lib/utils';
import { ChatAvatar, createAvatarBudget, type AvatarBudget } from './ChatAvatar';
import { FolderMenu, type KladderEntryProps } from './FolderNav';
import { SidebarToggle } from './ChatShell';

// ── Name resolution ────────────────────────────────────────────────────

function normalizePersonLabel(value: string): string {
  return value.replace(/\s*\n+\s*/g, ', ').replace(/\s{2,}/g, ' ').trim();
}

export function personLabel(person: PersonRef): string {
  return normalizePersonLabel(person.fullName || person.name || '');
}

function withTeacherName(person: PersonRef, cache: TeacherCache | null): PersonRef {
  if (!cache || person.type !== 'teacher') return person;
  const abbrev = person.name.trim();
  if (!abbrev) return person;
  const fullName = getTeacherName(cache, abbrev);
  const contextCardId = person.contextCardId || getTeacherContextCardId(cache, abbrev) || undefined;
  if ((!fullName || fullName === person.name) && !contextCardId) return person;
  return { ...person, name: fullName || person.name, fullName: fullName || person.fullName, contextCardId };
}

/** Threads with teacher abbreviations resolved; re-renders when the name caches arrive. */
export function useResolvedThreads(threads: BeskedThread[], schoolId: string) {
  const [teacherCache, setTeacherCache] = useState<TeacherCache | null>(null);
  const [nameIdReady, setNameIdReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    loadTeacherNames(schoolId).then((cache) => { if (!cancelled && cache) setTeacherCache(cache); }).catch(() => {});
    ensureNameIdCache(schoolId, () => { if (!cancelled) setNameIdReady(true); }).catch(() => {});
    return () => { cancelled = true; };
  }, [schoolId]);
  const resolved = useMemo(() => threads.map((thread) => ({
    ...thread,
    latestSender: withTeacherName(thread.latestSender, teacherCache),
    firstSender: withTeacherName(thread.firstSender, teacherCache),
    recipients: withTeacherName(thread.recipients, teacherCache),
  })), [threads, teacherCache]);
  return { threads: resolved, nameIdReady };
}

/** The scroller's scrollTop that shows `row` ("nearest": unchanged when already visible). */
export function scrollTopToReveal(scroller: HTMLElement, row: HTMLElement): number {
  const scrollerRect = scroller.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const top = rowRect.top - scrollerRect.top + scroller.scrollTop;
  const bottom = top + rowRect.height;
  if (top < scroller.scrollTop) return Math.max(0, top - 8);
  if (bottom > scroller.scrollTop + scroller.clientHeight) return bottom - scroller.clientHeight + 8;
  return scroller.scrollTop;
}

// ── Row ────────────────────────────────────────────────────────────────

interface LiveActions {
  selected: Set<string>;
  onToggleSelect: (thread: BeskedThread) => void;
  onSelectAll: () => void;
  onOpen: (thread: BeskedThread) => void;
  onFlag: (threadId: string) => void;
  onRead: (threadId: string, isRead: boolean) => void;
  onDelete: (threadId: string, isDeleted: boolean) => void;
  bulkActions: Array<{ value: string; label: string }>;
  onBulk: (value: string) => void;
  onMarkAllRead: () => void;
  onServerSearch: (query: string) => void;
  initialQuery: string;
  actionLoading: string | null;
  error: string | null;
}

interface RowProps {
  thread: BeskedThread;
  schoolId: string;
  studentsMap: StudentsMap | null;
  active: boolean;
  live?: LiveActions;
  selectionMode: boolean;
  pinned: boolean;
  onTogglePin: () => void;
  rowRef: (el: HTMLAnchorElement | null) => void;
  onFocusRow: () => void;
  muted?: boolean;
  avatarBudget?: AvatarBudget;
  /** Sendte beskeder: lead with the recipients, not your own name. */
  sentFolder?: boolean;
}

/**
 * Hover actions and the select checkbox show on pointer hover and on keyboard
 * focus only (focus-visible), never because a click left focus on the row,
 * and stay hidden after a click until the pointer leaves the row: otherwise
 * they sat over the thread that was just opened.
 */
export function rowRevealClasses(suppressed: boolean): { reveal: string; hide: string } {
  if (suppressed) return { reveal: '', hide: '' };
  return {
    reveal: 'group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100',
    hide: 'group-hover/row:opacity-0 group-has-[:focus-visible]/row:opacity-0',
  };
}

/** Sendte rows: a face only for one student/teacher; groups, holds and lists get a group icon. */
function isSinglePerson(contextCardId: string | null | undefined, label: string): boolean {
  return !!contextCardId && /^[ST]\d/.test(contextCardId) && !label.includes(',');
}

function ThreadRow({ thread, schoolId, studentsMap, active, live, selectionMode, pinned, onTogglePin, rowRef, onFocusRow, muted, avatarBudget, sentFolder }: RowProps) {
  const { t } = useTranslation();
  const [suppressed, setSuppressed] = useState(false);
  const sender = thread.latestSender;
  const rawName = personLabel(sender) || sender.name;
  const contextCardId = sender.contextCardId || lookupContextCardIdByName(rawName, schoolId) || undefined;
  const senderName = getDisplayNameFromLookupId(studentsMap, contextCardId, rawName);
  const recipientsLabel = personLabel(thread.recipients);
  const recipientsName = getDisplayNameFromLookupId(studentsMap, thread.recipients.contextCardId, recipientsLabel);
  const selected = !!live?.selected.has(thread.threadId);
  const busy = !!live?.actionLoading?.endsWith(`-${thread.threadId}`);
  const href = threadUrl(window.location.origin, schoolId, thread.threadId);
  const { reveal, hide } = rowRevealClasses(suppressed);
  const leadName = sentFolder ? t('beskeder.page.to', { name: recipientsName }) : senderName;

  const onClick = (e: MouseEvent) => {
    if (!live) return; // snapshot rows are plain links to the canonical thread URL
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setSuppressed(true);
    live.onOpen(thread);
  };

  const stop = (fn: () => void) => (e: Event) => { e.preventDefault(); e.stopPropagation(); if (!busy) fn(); };

  return (
    <li className="group/row relative" onPointerLeave={() => setSuppressed(false)} data-bl-row-suppressed={suppressed ? '' : undefined}>
      <a
        ref={rowRef}
        href={href}
        onClick={onClick}
        onFocus={onFocusRow}
        aria-current={active ? 'true' : undefined}
        className={cn(
          'relative flex items-start gap-3 rounded-lg px-3 py-2.5 text-left no-underline outline-none transition-[background-color] duration-150',
          'hover:bg-muted/70 focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40',
          active && 'bg-primary/[0.08] hover:bg-primary/[0.11] shadow-[inset_3px_0_0_var(--primary)]',
          selected && 'bg-primary/[0.1]',
        )}
      >
        {thread.isUnread && (
          <span className="absolute left-1 top-1/2 size-1.5 -translate-y-1/2 rounded-full bg-primary" aria-hidden="true" />
        )}
        <span data-bl-row-avatar className={cn('mt-0.5 transition-opacity duration-150', live && (selectionMode ? 'opacity-0' : hide))}>
          {sentFolder
            ? (isSinglePerson(thread.recipients.contextCardId, recipientsLabel)
              ? <ChatAvatar name={recipientsName} lectioName={recipientsLabel} contextCardId={thread.recipients.contextCardId || undefined} schoolId={schoolId} studentsMap={studentsMap} size={36} lazy={avatarBudget} />
              : <span className="inline-flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden="true"><Users size={16} /></span>)
            : <ChatAvatar name={senderName} lectioName={rawName} contextCardId={contextCardId} schoolId={schoolId} studentsMap={studentsMap} size={36} lazy={avatarBudget} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span data-bl-row-lead className={cn('min-w-0 flex-1 truncate text-lg text-foreground', thread.isUnread ? 'font-semibold' : 'font-medium')} title={leadName}>
              {leadName}
            </span>
            <span data-bl-row-date className={cn('shrink-0 whitespace-nowrap text-base tabular-nums transition-opacity', thread.isUnread ? 'font-semibold text-primary' : 'text-muted-foreground', live && hide)}>
              {formatListDate(thread.dateText, thread.date)}
            </span>
          </span>
          <span className="mt-0.5 flex items-center gap-1.5">
            <span className={cn('min-w-0 flex-1 truncate text-lg', thread.isUnread ? 'font-semibold text-foreground' : 'text-foreground/80')}>
              {thread.subject}
            </span>
            {thread.hasAttachment && <Paperclip size={13} className="shrink-0 text-muted-foreground" aria-label={t('beskeder.chat.hasAttachment')} />}
            {thread.isFlagged && <Flag size={13} className="shrink-0 fill-current text-[oklch(0.68_0.17_55)]" aria-label={t('beskeder.chat.flagged')} />}
            {pinned && <Pin size={13} className="shrink-0 rotate-45 fill-current text-primary" aria-label={t('beskeder.pins.pinned')} />}
            {muted && <BellOff size={13} className="shrink-0 text-muted-foreground" aria-label={t('beskeder.v3.muted')} />}
          </span>
          {!sentFolder && (
            <span className="mt-0.5 block truncate text-base text-muted-foreground">
              {t('beskeder.page.to', { name: recipientsName })}
            </span>
          )}
        </span>
      </a>

      {live && (
          <label
            className={cn(
              'absolute left-3 top-3 z-10 inline-flex size-9 cursor-pointer items-center justify-center rounded-full transition-opacity duration-150',
              selectionMode ? 'opacity-100' : cn('opacity-0', reveal),
            )}
            data-bl-row-select
            title={t('beskeder.page.selectAll')}
          >
            <input
              type="checkbox"
              className="peer sr-only"
              checked={selected}
              onChange={() => live.onToggleSelect(thread)}
              aria-label={thread.subject}
            />
            <span className="inline-flex size-5 items-center justify-center rounded-md border-[1.5px] border-muted-foreground/50 bg-card peer-checked:border-primary peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring/40">
              {selected && <Check size={13} strokeWidth={3} className="text-primary-foreground" />}
            </span>
          </label>
      )}
      <div
        data-bl-row-actions
        className={cn(
          'pointer-events-none absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-lg border border-border/60 bg-card p-0.5 opacity-0 shadow-[0_2px_8px_oklch(0_0_0/0.08)] transition-opacity duration-150',
          reveal,
          !suppressed && 'group-hover/row:pointer-events-auto group-has-[:focus-visible]/row:pointer-events-auto',
        )}
      >
        <RowAction label={pinned ? t('beskeder.pins.unpin') : t('beskeder.pins.pin')} onClick={(e) => { e.preventDefault(); e.stopPropagation(); onTogglePin(); }}>
          {pinned ? <PinOff size={15} /> : <Pin size={15} />}
        </RowAction>
        {live && (
          <>
            <RowAction label={thread.isFlagged ? t('beskeder.page.removeFlag') : t('beskeder.page.addFlag')} onClick={stop(() => live.onFlag(thread.threadId))} disabled={busy}>
              {thread.isFlagged ? <FlagOff size={15} /> : <Flag size={15} />}
            </RowAction>
            <RowAction label={thread.isRead ? t('beskeder.page.markUnread') : t('beskeder.page.markRead')} onClick={stop(() => live.onRead(thread.threadId, thread.isRead))} disabled={busy}>
              {thread.isRead ? <Mail size={15} /> : <MailOpen size={15} />}
            </RowAction>
            <RowAction
              label={thread.isDeleted ? t('beskeder.page.restoreMessage') : t('beskeder.page.deleteMessage')}
              onClick={stop(() => live.onDelete(thread.threadId, thread.isDeleted))}
              disabled={busy}
              danger={!thread.isDeleted}
            >
              {busy ? <Loader2 size={15} className="animate-spin" /> : thread.isDeleted ? <ArchiveRestore size={15} /> : <X size={15} />}
            </RowAction>
          </>
        )}
      </div>
    </li>
  );
}

function RowAction({ label, onClick, disabled, danger, children }: {
  label: string; onClick: (e: Event) => void; disabled?: boolean; danger?: boolean; children: preact.ComponentChildren;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-[background-color,color] duration-150 hover:bg-muted hover:text-foreground disabled:opacity-50',
        danger && 'hover:bg-destructive/10 hover:text-destructive',
      )}
    >
      {children}
    </button>
  );
}

// ── Pane ───────────────────────────────────────────────────────────────

export type ThreadListPaneProps = {
  schoolId: string;
  threads: BeskedThread[];
  studentsMap: StudentsMap | null;
  folders: BeskedFolder[];
  currentFolderName: string;
  onSelectFolder: (commandArgument: string) => void;
  onCompose: () => void;
  activeThreadId?: string | null;
  /** Present on the list page; absent when the list is a snapshot. */
  live?: LiveActions;
  /** The thread page had no list snapshot to show. */
  snapshotMissing?: boolean;
  /** Global unread count (all folders), when known. */
  unreadTotal?: number | null;
  folderBusy?: boolean;
  /** The folder shown now (null when a pseudo-folder such as Kladder is open). */
  selectedFolderId?: string | null;
  /** Locally muted threads (bell icon). */
  mutedIds?: ReadonlySet<string>;
  /** Text of threads already in the cache, for the local search. */
  bodyText?: (threadId: string) => string;
  /** First load of a folder, or a failed load (with retry / open in Lectio). */
  loadState?: 'loading' | 'error' | 'ready';
  onRetry?: () => void;
  onOpenInLectio?: () => void;
  /** Lectio's server search is shown as a pseudo-folder. */
  searchResult?: { query: string; onClear: () => void } | null;
  /** Lectio's "Vis slettede" (overflow menu). */
  onShowDeleted?: () => void;
  /** Why the last load failed: a login page (session lost) or anything else. */
  loadError?: 'load' | 'session' | null;
  /** "Log ind igen" on the session-lost state. */
  onLogIn?: () => void;
  /** The folder is Sendte beskeder: rows lead with the recipients. */
  sentFolder?: boolean;
} & KladderEntryProps;

/**
 * The one "Ny besked" button of the list header. With the folder rail on
 * screen (≥ 1100 px shell) the rail's button is the entry point, so this one
 * hides; `c` opens a new message everywhere.
 */
export function NewMessageButton({ onClick, label, hideWithRail = true }: { onClick: () => void; label: string; hideWithRail?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      data-bl-new-message
      className={cn(
        'inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-primary-foreground shadow-[0_1px_2px_oklch(0_0_0/0.12)] transition-[opacity,transform] hover:opacity-90 active:scale-[0.96]',
        hideWithRail && '@min-[1100px]:hidden',
      )}
    >
      <PenSquare size={16} />
      <span className="text-base font-semibold @max-[420px]:sr-only">{label}</span>
    </button>
  );
}

export function ThreadListPane({
  schoolId, threads: rawThreads, studentsMap, folders, currentFolderName, onSelectFolder, onCompose,
  activeThreadId, live, snapshotMissing, unreadTotal, folderBusy, selectedFolderId, mutedIds, bodyText,
  loadState = 'ready', onRetry, onOpenInLectio, searchResult, onShowDeleted, kladderCount, kladderActive, onOpenKladder,
  loadError = null, onLogIn, sentFolder,
}: ThreadListPaneProps) {
  const { t } = useTranslation();
  const { threads } = useResolvedThreads(rawThreads, schoolId);
  const [query, setQuery] = useState(live?.initialQuery ?? '');
  const [quick, setQuick] = useState<QuickFilter>('all');
  const [bulkOpen, setBulkOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Array<HTMLAnchorElement | null>>([]);
  const focusIndex = useRef(-1);
  const bulkRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => filterThreads(threads, (thread) => ({
    subject: thread.subject,
    isUnread: thread.isUnread,
    isFlagged: thread.isFlagged,
    people: [
      personLabel(thread.latestSender),
      personLabel(thread.firstSender),
      personLabel(thread.recipients),
      ...(bodyText ? [bodyText(thread.threadId)] : []),
    ],
  }), query, quick), [threads, query, quick, bodyText]);
  // A fresh budget of context-card fetches per list render (folder / search).
  const avatarBudget = useMemo(() => createAvatarBudget(6), [rawThreads]);

  // Pinned threads (local, per student) float to the top in their own section.
  const pinKey = useMemo(() => pinsKey(schoolId, getLoggedInUserId() || getCachedProfile()?.studentId), [schoolId]);
  const pins = usePins(pinKey);
  const { pinned: pinnedRows, rest: otherRows } = useMemo(() => splitPinned(filtered, pins), [filtered, pins]);
  const visible = useMemo(() => [...pinnedRows, ...otherRows], [pinnedRows, otherRows]);
  const pinnedIds = useMemo(() => new Set(pins.map((pin) => pin.id)), [pins]);
  useEffect(() => { refreshPinSubjects(pinKey, rawThreads); }, [pinKey, rawThreads]);

  const unreadInView = threads.filter((thread) => thread.isUnread).length;
  const flaggedInView = threads.filter((thread) => thread.isFlagged).length;
  const selectionMode = !!live && live.selected.size > 0;
  const allSelected = !!live && threads.length > 0 && live.selected.size === threads.length;

  // Keep the open thread in view. Never scrollIntoView: that also scrolls
  // every outer container (the page, the shell); move only the list scroller.
  const scrollerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!activeThreadId) return;
    const index = visible.findIndex((thread) => thread.threadId === activeThreadId);
    const row = rowRefs.current[index];
    const scroller = scrollerRef.current;
    if (row && scroller) scroller.scrollTop = scrollTopToReveal(scroller, row);
  }, [activeThreadId]);

  useEffect(() => {
    if (!bulkOpen) return;
    const onDown = (e: PointerEvent) => { if (!bulkRef.current?.contains(e.target as Node)) setBulkOpen(false); };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [bulkOpen]);

  // Keyboard: "/" search, j/k or arrows between rows, "c" new message.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (typing) return;
      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === 'j' || e.key === 'k' || (e.key === 'ArrowDown' || e.key === 'ArrowUp') && target?.closest('[data-bl-thread-list]')) {
        const delta = e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1;
        const start = focusIndex.current >= 0 ? focusIndex.current : visible.findIndex((thread) => thread.threadId === activeThreadId);
        const next = stepIndex(start, delta, visible.length);
        if (next >= 0) {
          e.preventDefault();
          rowRefs.current[next]?.focus();
        }
      } else if (e.key === 'c') {
        e.preventDefault();
        onCompose();
      }
    };
    keyEventRoot().addEventListener('keydown', handler);
    return () => keyEventRoot().removeEventListener('keydown', handler);
  }, [visible, activeThreadId, onCompose]);

  const runServerSearch = () => {
    if (live) live.onServerSearch(query);
  };

  // Error, loading and empty states have no rows to count or filter.
  const hasRows = threads.length > 0;
  const countParts = hasRows ? [
    unreadInView > 0 ? t(unreadInView === 1 ? 'beskeder.chat.unreadCountOne' : 'beskeder.chat.unreadCount', { count: unreadInView }) : null,
    t(threads.length === 1 ? 'beskeder.chat.threadCountOne' : 'beskeder.chat.threadCount', { count: threads.length }),
    typeof unreadTotal === 'number' && unreadTotal > unreadInView
      ? t(unreadTotal === 1 ? 'beskeder.chat.unreadTotalOne' : 'beskeder.chat.unreadTotal', { count: unreadTotal })
      : null,
  ].filter((part): part is string => !!part) : [];
  const sessionLost = loadState === 'error' && loadError === 'session' && !hasRows;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-bl-thread-list>
      {/* Header */}
      <div className="space-y-3 border-b border-border px-4 pb-3 pt-4">
        <div className="flex items-start gap-2">
          <SidebarToggle />
          <div className="min-w-0 flex-1">
            <div className="@min-[1100px]:hidden">
              <FolderMenu
                folders={folders}
                currentFolderName={currentFolderName}
                onSelect={onSelectFolder}
                selectedId={selectedFolderId}
                kladderCount={kladderCount}
                kladderActive={kladderActive}
                onOpenKladder={onOpenKladder}
              />
            </div>
            <h1 className="hidden truncate text-2xl font-bold tracking-[-0.01em] text-foreground @min-[1100px]:block">
              {currentFolderName || t('beskeder.page.title')}
            </h1>
            {(countParts.length > 0 || folderBusy) && (
              <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-base text-muted-foreground" data-bl-count-line>
                {folderBusy && <Loader2 size={12} className="animate-spin" />}
                {countParts.map((part, i) => (
                  <span key={part} className="whitespace-nowrap">{i > 0 && <span aria-hidden="true">· </span>}{part}</span>
                ))}
              </p>
            )}
          </div>
          <NewMessageButton onClick={onCompose} label={t('beskeder.page.newMessage')} />
          {live && loadState !== 'error' && (
            <div className="relative" ref={bulkRef}>
              <button
                type="button"
                onClick={() => setBulkOpen((v) => !v)}
                title={t('beskeder.page.moreActions')}
                aria-label={t('beskeder.page.moreActions')}
                aria-expanded={bulkOpen}
                className="inline-flex size-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <MoreHorizontal size={18} />
              </button>
              {bulkOpen && (
                <div className="absolute right-0 top-[calc(100%+6px)] z-40 min-w-56 rounded-xl border border-border bg-popover p-1.5 text-lg shadow-[0_10px_32px_oklch(0_0_0/0.14)]">
                  <MenuItem onClick={() => { setBulkOpen(false); live.onSelectAll(); }}>
                    {allSelected ? <Minus size={15} /> : <Check size={15} />}
                    {allSelected ? t('beskeder.chat.deselectAll') : t('beskeder.page.selectAll')}
                  </MenuItem>
                  <MenuItem onClick={() => { setBulkOpen(false); live.onMarkAllRead(); }}>
                    <CheckCheck size={15} /> {t('beskeder.page.markAllRead')}
                  </MenuItem>
                  {onShowDeleted && (
                    <MenuItem onClick={() => { setBulkOpen(false); onShowDeleted(); }}>
                      <Eye size={15} /> {t('beskeder.v3.showDeleted')}
                    </MenuItem>
                  )}
                  {live.selected.size > 0 && live.bulkActions.length > 0 && (
                    <>
                      <div className="my-1 h-px bg-border" />
                      <div className="px-2.5 py-1 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                        {t('beskeder.chat.selectedCount', { count: live.selected.size })}
                      </div>
                      {live.bulkActions.map((action) => (
                        <MenuItem key={action.value} onClick={() => { setBulkOpen(false); live.onBulk(action.value); }}>
                          {action.label}
                        </MenuItem>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {searchResult && (
          <div className="flex items-center gap-2 rounded-lg bg-primary/[0.07] px-3 py-2 text-base text-foreground" data-bl-search-result>
            <Search size={14} className="shrink-0 text-primary" />
            <span className="min-w-0 flex-1 truncate font-medium">{t('beskeder.v3.searchResultFor', { query: searchResult.query })}</span>
            <button
              type="button"
              onClick={searchResult.onClear}
              aria-label={t('beskeder.v3.clearSearchResult')}
              title={t('beskeder.v3.clearSearchResult')}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-card hover:text-foreground"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Search: types filter locally, Enter searches all of Lectio (no <form>: this may sit inside #aspnetForm) */}
        {loadState !== 'error' && (
        <div className="relative">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); runServerSearch(); }
              if (e.key === 'Escape') { setQuery(''); (e.target as HTMLInputElement).blur(); }
            }}
            placeholder={t('beskeder.page.searchPlaceholder')}
            aria-label={t('beskeder.page.searchPlaceholder')}
            className="peer h-10 w-full rounded-lg border border-transparent bg-muted/70 pl-9 pr-9 text-lg text-foreground outline-none transition-[border-color,background-color,box-shadow] placeholder:text-muted-foreground focus:border-ring focus:bg-card focus:ring-2 focus:ring-ring/20 [&::-webkit-search-cancel-button]:hidden"
          />
          {query ? (
            <button
              type="button"
              onClick={() => { setQuery(''); searchRef.current?.focus(); }}
              aria-label={t('beskeder.chat.clearSearch')}
              className="absolute right-1.5 top-1/2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X size={14} />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-border bg-card px-1.5 text-sm text-muted-foreground peer-focus:opacity-0">/</kbd>
          )}
        </div>
        )}

        {hasRows && (
        <div className="flex items-center gap-1.5" role="tablist" aria-label={t('beskeder.chat.filterLabel')} data-bl-filter-chips>
          {([
            ['all', t('beskeder.chat.filterAll'), null],
            ['unread', t('beskeder.chat.filterUnread'), unreadInView],
            ['flagged', t('beskeder.chat.filterFlagged'), flaggedInView],
          ] as Array<[QuickFilter, string, number | null]>).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={quick === key}
              onClick={() => setQuick(key)}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-full px-3 text-base font-medium transition-[background-color,color]',
                quick === key ? 'bg-foreground text-background' : 'bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {label}
              {count ? <span className={cn('tabular-nums', quick === key ? 'opacity-70' : 'text-muted-foreground')}>{count}</span> : null}
            </button>
          ))}
        </div>
        )}
      </div>

      {live?.error && (
        <div className="mx-3 mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-base text-destructive" role="alert">
          {live.error}
        </div>
      )}

      {/* Rows */}
      <div ref={scrollerRef} className={cn('min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5 [scrollbar-gutter:stable]', folderBusy && 'opacity-60')}>
        {loadState === 'loading' && threads.length === 0 ? (
          <ListSkeleton />
        ) : sessionLost ? (
          <EmptyList icon={<LogIn size={28} />} title={t('beskeder.v3.loggedOutTitle')} body={t('beskeder.v3.loggedOutBody')} state="session">
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {onLogIn && (
                <button type="button" onClick={onLogIn} data-bl-log-in className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-lg font-semibold text-primary-foreground transition-opacity hover:opacity-90">
                  <LogIn size={15} /> {t('beskeder.v3.logInAgain')}
                </button>
              )}
              {onOpenInLectio && (
                <button type="button" onClick={onOpenInLectio} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-lg font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
                  <ExternalLink size={14} /> {t('beskeder.v3.openInLectio')}
                </button>
              )}
            </div>
          </EmptyList>
        ) : loadState === 'error' && threads.length === 0 ? (
          <EmptyList icon={<AlertCircle size={28} />} title={t('beskeder.v3.listError')} body={t('beskeder.v3.listErrorBody')} state="error">
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {onRetry && (
                <button type="button" onClick={onRetry} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-lg font-semibold text-primary-foreground transition-opacity hover:opacity-90">
                  <RefreshCw size={14} /> {t('beskeder.v3.retry')}
                </button>
              )}
              {onOpenInLectio && (
                <button type="button" onClick={onOpenInLectio} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-lg font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
                  <ExternalLink size={14} /> {t('beskeder.v3.openInLectio')}
                </button>
              )}
            </div>
          </EmptyList>
        ) : snapshotMissing ? (
          <EmptyList icon={<Inbox size={28} />} title={t('beskeder.chat.snapshotMissingTitle')} body={t('beskeder.chat.snapshotMissing')}>
            <a
              href={`${window.location.origin}/lectio/${schoolId}/beskeder2.aspx?mappeid=-70`}
              className="mt-3 inline-flex items-center rounded-lg border border-border px-3 py-1.5 text-lg font-medium text-foreground no-underline hover:bg-muted"
            >
              {t('beskeder.chat.goToInbox')}
            </a>
          </EmptyList>
        ) : threads.length === 0 ? (
          <EmptyList icon={<Inbox size={28} />} title={searchResult ? t('beskeder.v3.noMatchesFor', { query: searchResult.query }) : t('beskeder.v3.emptyFolder')} state="empty" />
        ) : visible.length === 0 ? (
          <EmptyList icon={<SearchX size={28} />} title={query ? t('beskeder.v3.noMatchesFor', { query }) : t('beskeder.chat.noMatches')} body={query && live ? t('beskeder.chat.searchHint') : ''}>
            {query && live && (
              <button
                type="button"
                onClick={runServerSearch}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-lg font-medium text-foreground hover:bg-muted"
              >
                <Search size={14} /> {t('beskeder.chat.searchAllLectio')}
              </button>
            )}
          </EmptyList>
        ) : (
          <>
            {pinnedRows.length > 0 && <SectionLabel icon={<Pin size={12} className="rotate-45" />}>{t('beskeder.pins.section')}</SectionLabel>}
            <ul className="space-y-px">
              {visible.map((thread, index) => (
                <Fragment key={thread.threadId}>
                  {pinnedRows.length > 0 && index === pinnedRows.length && (
                    <li key="bl-pins-divider" aria-hidden="true"><SectionLabel>{t('beskeder.pins.others')}</SectionLabel></li>
                  )}
                  <ThreadRow
                    thread={thread}
                    schoolId={schoolId}
                    studentsMap={studentsMap}
                    active={thread.threadId === activeThreadId}
                    live={live}
                    selectionMode={selectionMode}
                    pinned={pinnedIds.has(thread.threadId)}
                    onTogglePin={() => { togglePin(pinKey, { id: thread.threadId, subject: thread.subject }); }}
                    rowRef={(el) => { rowRefs.current[index] = el; }}
                    onFocusRow={() => { focusIndex.current = index; }}
                    muted={!!mutedIds?.has(thread.threadId)}
                    avatarBudget={avatarBudget}
                    sentFolder={sentFolder}
                  />
                </Fragment>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

function ListSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="space-y-1 px-1.5 py-1" aria-busy="true" aria-label={t('beskeder.v3.loading')}>
      {Array.from({ length: 7 }, (_, i) => (
        <div key={i} className="flex items-start gap-3 rounded-lg px-3 py-2.5">
          <span className="size-9 shrink-0 animate-pulse rounded-full bg-muted" />
          <span className="min-w-0 flex-1 space-y-2 pt-1">
            <span className="block h-3 w-2/5 animate-pulse rounded bg-muted" />
            <span className="block h-3 w-4/5 animate-pulse rounded bg-muted/70" />
          </span>
        </div>
      ))}
    </div>
  );
}

function SectionLabel({ icon, children }: { icon?: preact.ComponentChildren; children: preact.ComponentChildren }) {
  return (
    <div className="flex items-center gap-1.5 px-3 pb-1 pt-2.5 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
      {icon}
      {children}
    </div>
  );
}

function MenuItem({ onClick, children }: { onClick: () => void; children: preact.ComponentChildren }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-lg text-foreground transition-colors hover:bg-muted"
    >
      {children}
    </button>
  );
}

function EmptyList({ icon, title, body, children, state }: { icon: preact.ComponentChildren; title: string; body?: string; children?: preact.ComponentChildren; state?: string }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center" data-bl-list-state={state}>
      <span className="mb-3 inline-flex size-14 items-center justify-center rounded-full bg-muted text-muted-foreground">{icon}</span>
      <p className="text-lg font-semibold text-foreground">{title}</p>
      {body && <p className="mt-1 max-w-64 text-base text-muted-foreground">{body}</p>}
      {children}
    </div>
  );
}

/**
 * Conversation pane placeholder on the list page. No "Ny besked" button: the
 * rail or the list header already has the one entry point (and `c`).
 */
export function EmptyConversation() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
      <div className="relative mb-5">
        <span className="absolute -left-5 top-2 h-10 w-24 rounded-2xl rounded-bl-md bg-muted" />
        <span className="relative left-6 top-12 block h-10 w-20 rounded-2xl rounded-br-md bg-primary/80" />
        <span className="block h-14" />
      </div>
      <p className="mt-6 text-xl font-semibold text-foreground">{t('beskeder.chat.selectConversation')}</p>
      <p className="mt-1 max-w-80 text-lg text-muted-foreground">{t('beskeder.chat.selectConversationHint')}</p>
    </div>
  );
}
