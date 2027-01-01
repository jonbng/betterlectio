import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ArrowDown, Bell, BellOff, ChevronDown, ExternalLink, Flag, FlagOff, Loader2, MailWarning, MoreHorizontal,
  Pin, PinOff, Printer, RefreshCw, SendHorizontal, Trash2, Users,
} from 'lucide-react';
import { WysiwygEditor } from '@/components/WysiwygEditor';
import { MOD } from '@/components/BBCodeToolbar';
import { DraftRestoredNotice } from '@/components/DraftRestoredNotice';
import { Lightbox, type LightboxItem } from '@/components/Lightbox';
import { draftContext } from '@/lib/drafts';
import { useReplyDraft } from '@/lib/use-message-drafts';
import { parseThreadFromDOM, shouldSkipSignature, type ThreadMessage } from '@/lib/beskeder-thread-parser';
import { BETTERLECTIO_SIGNATURE } from '@/lib/beskeder-submit';
import {
  buildReactionBody,
  messageLocatorKey,
  normalizeLectioTimestamp,
  resolveThreadReactions,
  type MessageLocator,
  type ParsedReactionCarrier,
  type ReactionEmoji,
} from '@/lib/message-reactions';
import { ensureNameIdCache, getPersonScheduleUrlFromMessage } from '@/lib/findskema-storage';
import { bbcodeToHtml, sanitizeHtml } from '@/lib/bbcode-convert';
import { clockTime, dayLabelKind, groupChatMessages, runPosition, summarizeNames } from '@/lib/beskeder-chat';
import { getCachedProfile, getLoggedInUserId } from '@/lib/profile-cache';
import { pinsKey, togglePin, usePins } from '@/lib/beskeder-pins';
import { insertTemplateBody } from '@/lib/message-templates-schema';
import { readThreadActions, readThreadGroups, readAttachments } from '@/lib/beskeder-views';
import {
  loadSeenStore,
  saveSeenMarker,
  seenKey,
  seenMarkerFor,
  threadOpenAnchor,
  unreadAtOpen,
  type SeenMarker,
  type ThreadScrollAnchor,
} from '@/lib/beskeder-thread-scroll';
import { isThreadDoc, readWritingRow, type Postback } from '@/lib/beskeder-form';
import { tabSendGate } from '@/lib/beskeder-outbox';
import {
  attachFile,
  beginEdit,
  removeAttachment,
  saveEdit,
  sendReactionCarrier,
  sendReply,
  threadAction,
  type EditSession,
  type StepResult,
  type WriteContext,
} from '@/lib/beskeder-writes';
import type { LoadedDoc } from '@/lib/beskeder-session';
import type { BeskederKills } from '@/lib/beskeder-killswitch';
import type { ComposeOpenSource } from '@/lib/beskeder-compose-nav';
import { TemplatesMenu, focusEditableEnd } from '@/components/beskeder/TemplatesMenu';
import { cn } from '@/lib/utils';
import { getDisplayNameFromLookupId, useSchoolStudents } from '@/lib/supabase/student-lookup';
import { formatMonth, formatWeekdayCapitalized, useTranslation } from '@/lib/i18n';
import { keyEventRoot } from '@/lib/key-events';
import { BackToListBar } from '@/components/beskeder/ChatShell';
import { ChatAvatar, AvatarStack } from '@/components/beskeder/ChatAvatar';
import { MessageBubble, PendingBubble } from '@/components/beskeder/ChatMessage';
import { PaneNotice, ConfirmDialog, LoadErrorState, SessionLostState, type NoticeAction } from '@/components/beskeder/PaneNotice';
import { PollBackoff, backoffAfterPollError, browserOnline } from '@/lib/lectio-unreachable-copy';
import { AttachButton, AttachmentTray, DropOverlay, useAttachmentQueue, useFileDrop, type UploadOutcome } from '@/components/beskeder/AttachmentTray';

/** "Anna Marie Testesen(k) (1x 17)" → "Anna Testesen" */
function shortName(fullName: string): string {
  const clean = fullName.replace(/\([^)]*\)/g, '').trim();
  const parts = clean.split(/\s+/);
  if (parts.length <= 2) return clean;
  return `${parts[0]} ${parts[parts.length - 1]}`;
}

function firstName(fullName: string): string {
  return fullName.replace(/\([^)]*\)/g, '').trim().split(/\s+/)[0] || fullName;
}

/**
 * Sender/time line of a message group. Sticky below the day band, so a group
 * cut off at the top of the log still shows who wrote it and when.
 */
const STICKY_HEAD = 'sticky top-[var(--bl-day-h)] z-[4] flex items-baseline gap-1.5 self-stretch bg-card px-2 pb-0.5 text-sm text-muted-foreground';

/**
 * The log's scrollTop for an opening position: the top, or one message with
 * its sender/time line (and its date when it opens the day) in view. Day
 * separators and sender lines are sticky, so positions come from the
 * non-sticky group and bubble boxes, never from a separator that may be stuck.
 */
export function anchorScrollTop(log: HTMLElement, anchor: ThreadScrollAnchor): number {
  if (anchor.kind === 'top') return 0;
  const bottom = Math.max(0, log.scrollHeight - log.clientHeight);
  const bubble = log.querySelector<HTMLElement>(`[data-bl-msg="${anchor.messageId}"]`);
  if (!bubble) return bottom;
  const logTop = log.getBoundingClientRect().top;
  const css = (node: Element, prop: 'marginTop' | 'marginBottom') => parseFloat(getComputedStyle(node)[prop]) || 0;
  const dayBand = log.querySelector<HTMLElement>('[data-bl-day]')?.offsetHeight ?? 0;
  const group = bubble.closest<HTMLElement>('[data-bl-msg-group]');
  let blockTop: number;
  if (group && group.querySelector('[data-bl-msg]') === bubble) {
    const groupTop = group.getBoundingClientRect().top - logTop + log.scrollTop;
    const prev = group.previousElementSibling as HTMLElement | null;
    blockTop = prev?.hasAttribute('data-bl-day')
      // The day line's natural place, just above the group.
      ? groupTop - css(group, 'marginTop') - css(prev, 'marginBottom') - prev.offsetHeight - 4
      // Below the stuck day band of the day it belongs to.
      : groupTop - css(group, 'marginTop') - dayBand;
  } else {
    // Mid-run: the group's sender line sticks above the bubble, under the day band.
    const head = group?.querySelector<HTMLElement>('[data-bl-msg-head]')?.offsetHeight ?? 0;
    blockTop = bubble.getBoundingClientRect().top - logTop + log.scrollTop - dayBand - head - 6;
  }
  return Math.max(0, Math.min(bottom, Math.floor(blockTop)));
}

function DaySeparator({ date }: { date: Date }) {
  const { t } = useTranslation();
  const kind = dayLabelKind(date, new Date());
  const label = kind === 'today'
    ? t('dates.todayCapitalized')
    : kind === 'yesterday'
      ? t('dates.yesterdayCapitalized')
      : kind === 'weekday'
        ? formatWeekdayCapitalized(date)
        : `${date.getDate()}. ${formatMonth(date, 'short')}${kind === 'dateWithYear' ? ` ${date.getFullYear()}` : ''}`;
  return (
    // Sticky: while a day's messages scroll past, its date stays on top of the log.
    <div data-bl-day className="sticky top-0 z-[5] my-5 flex h-[var(--bl-day-h)] items-center gap-3 bg-card text-base font-medium text-muted-foreground first:mt-1" role="separator">
      <span className="h-px flex-1 bg-border" />
      <span>{label}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

function useNameList() {
  const { t } = useTranslation();
  return (names: string[]): string => {
    const { shown, rest } = summarizeNames(names);
    if (rest > 0) return t('beskeder.chat.andOthers', { names: shown.join(', '), count: rest });
    if (shown.length <= 1) return shown.join('');
    return `${shown.slice(0, -1).join(', ')} ${t('beskeder.chat.and')} ${shown[shown.length - 1]}`;
  };
}

function isOwnPerson(name: string, contextCardId: string): boolean {
  const profile = getCachedProfile();
  if (!profile) return false;
  if (profile.studentId && contextCardId === `S${profile.studentId}`) return true;
  const ownName = (profile.fullName || profile.name || '').trim().toLowerCase();
  return !!ownName && name.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase().startsWith(ownName);
}

const TERMINAL_SIGNATURE = /(\n\n\[url=https:\/\/betterlectio\.dk\/download\]Sendt med BetterLectio\[\/url\])\s*$/i;

function splitEditableSignature(body: string): { body: string; signature: string } {
  const match = body.match(TERMINAL_SIGNATURE);
  if (!match || match.index === undefined) return { body, signature: '' };
  return { body: body.slice(0, match.index), signature: match[1] };
}

/** Poll an open thread this often (GET of the thread URL) while nothing is being written. */
const POLL_MS = 10_000;

/** After opening, the start position is re-applied while layout settles (images, fonts) for this long, unless the student scrolls. */
const ANCHOR_SETTLE_MS = 600;
/** A newer doc replacing the cached one within this long after opening re-picks the start position (once). */
const OPEN_REFRESH_MS = 8_000;
/** Counts as "at the bottom" for sticking to new messages. */
const NEAR_BOTTOM_PX = 96;

type ReplyNotice =
  | { kind: 'error'; text: string }
  | { kind: 'not_sure' }
  | { kind: 'info'; text: string }
  | { kind: 'unexpected' }
  | { kind: 'session' };

export interface ThreadPaneProps {
  schoolId: string;
  threadId: string;
  loaded: LoadedDoc | null;
  loading: boolean;
  /** 'offline' shows "Du er offline" and retries once the connection is back. */
  error: 'load' | 'session' | 'offline' | null;
  ctx: WriteContext;
  kills: BeskederKills;
  /** Flag state from the list row, when known (more reliable than the thread's label). */
  listFlagged: boolean | null;
  /** The list row's unread flag when this thread was opened (before marking it read); null = not known. */
  openedUnread?: boolean | null;
  muted: boolean;
  folderName: string;
  onBack: () => void;
  onCompose: (source: ComposeOpenSource, sendIds?: string | null) => void;
  /** A postback answered with a compose page (same recipients / reply in new thread). */
  onComposeDoc: (doc: LoadedDoc) => void;
  /** A newer doc for `threadId` (the thread this pane was opened for, which may no longer be the open one). */
  onThreadDoc: (threadId: string, doc: LoadedDoc) => void;
  onFlagChanged: (flagged: boolean) => void;
  onMarkUnread: () => void;
  onDeleted: () => void;
  onToggleMute: () => void;
  onRetry: () => void;
  /** "Log ind igen" after Lectio answered with its login page. */
  onLogIn?: () => void;
  onOpenInLectio: () => void;
}

export function ThreadPane(props: ThreadPaneProps) {
  const { schoolId, threadId, loaded, loading, error: loadError, folderName, onBack, onCompose, onRetry, onOpenInLectio, onLogIn } = props;
  const { t } = useTranslation();

  if (!loaded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <BackToListBar folderName={folderName} onBack={onBack} onCompose={() => onCompose('thread')} backLabel={t('beskeder.v3.back')} composeLabel={t('beskeder.page.newMessage')} />
        {loading || !loadError ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-lg text-muted-foreground" aria-busy="true">
            <Loader2 size={18} className="animate-spin" /> {t('beskeder.v3.loading')}
          </div>
        ) : loadError === 'session' ? (
          <SessionLostState body={t('beskeder.v3.loggedOutThreadBody')} onLogIn={onLogIn} onOpenInLectio={onOpenInLectio} />
        ) : (
          <LoadErrorState title={t('beskeder.v3.threadErrorTitle')} body={t('beskeder.v3.listErrorBody')} onRetry={onRetry} onOpenInLectio={onOpenInLectio} offline={loadError === 'offline' ? true : undefined} />
        )}
      </div>
    );
  }
  return <ThreadView key={threadId} {...props} loaded={loaded} schoolId={schoolId} />;
}

function ThreadView({
  schoolId, threadId, loaded, ctx, kills, listFlagged, openedUnread = null, muted, folderName, onBack, onCompose, onComposeDoc,
  onThreadDoc, onFlagChanged, onMarkUnread, onDeleted, onToggleMute, onOpenInLectio, onLogIn,
}: ThreadPaneProps & { loaded: LoadedDoc }) {
  const { t } = useTranslation();
  const { studentsMap } = useSchoolStudents(schoolId);
  const [doc, setDocState] = useState<LoadedDoc>(loaded);
  const docRef = useRef(doc);
  const writing = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  /** Always tagged with this pane's own thread: writes can settle after the student switched threads. */
  const setDoc = useCallback((next: LoadedDoc) => {
    onThreadDoc(threadId, next);
    if (!mounted.current) return;
    docRef.current = next;
    setDocState(next);
  }, [onThreadDoc, threadId]);

  // A newer doc from outside (poll in the app, popstate) while we are idle.
  useEffect(() => {
    if (loaded !== docRef.current && writing.current === 0) {
      docRef.current = loaded;
      setDocState(loaded);
    }
  }, [loaded]);

  /** Every write runs after the previous one, against the latest doc. */
  const runWrite = useCallback(<T,>(fn: (current: LoadedDoc) => Promise<T>): Promise<T> => {
    writing.current += 1;
    const run = chain.current.then(() => fn(docRef.current));
    chain.current = run.catch(() => undefined).finally(() => { writing.current -= 1; });
    return run;
  }, []);

  const data = useMemo(() => parseThreadFromDOM(doc.doc), [doc]);
  const actions = useMemo(() => readThreadActions(doc.doc), [doc]);
  const groupsLabels = useMemo(() => readThreadGroups(doc.doc), [doc]);
  const attached = useMemo(() => {
    const row = readWritingRow(doc.doc);
    return row ? readAttachments(row.row) : [];
  }, [doc]);
  const messages = data.messages;
  const resolvedThread = useMemo(() => resolveThreadReactions(messages), [messages]);

  const [replyBody, setReplyBody] = useState('');
  const replyBodyRef = useRef(replyBody);
  replyBodyRef.current = replyBody;
  const [editorKey, setEditorKey] = useState(0);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<ReplyNotice | null>(null);
  const [checking, setChecking] = useState(false);
  const [sendAnywayArmed, setSendAnywayArmed] = useState(false);
  const [notify, setNotify] = useState<string | null>(null);
  const [lightboxItem, setLightboxItem] = useState<LightboxItem | null>(null);
  const [relativeTimeNow, setRelativeTimeNow] = useState(() => new Date());
  const [pendingReaction, setPendingReaction] = useState<{ targetKey: string; emoji: ReactionEmoji | null } | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** Files with a removal queued or in flight. */
  const [removingNames, setRemovingNames] = useState<ReadonlySet<string>>(() => new Set());
  const removingRef = useRef(new Set<string>());
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<{
    target: string;
    session: EditSession | null;
    title: string;
    body: string;
    signature: string;
    originalTitle: string;
    originalBody: string;
    loading: boolean;
    saving: boolean;
  } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const canReplyHere = actions.hasWritingRow || !!actions.replyThread;
  const replyKilled = kills['beskeder-reply'];
  const threadSubject = data.threadSubject;
  const notifyValue = notify ?? actions.notify?.value ?? null;

  const replyDraft = useReplyDraft({
    context: useMemo(() => draftContext('thread', threadId), [threadId]),
    body: replyBody,
    enabled: canReplyHere && !replyKilled,
    messages,
    onRestore: (body) => {
      setReplyBody(body);
      setEditorKey((k) => k + 1);
    },
  });
  const { clear: clearReplyDraft, markReplyMaybeSent } = replyDraft;

  useEffect(() => { void ensureNameIdCache(schoolId); }, [schoolId]);

  useEffect(() => {
    if (!messages.some((message) => message.editedAt)) return;
    setRelativeTimeNow(new Date());
    const timer = window.setInterval(() => setRelativeTimeNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, [messages]);

  // ── Attachments (reply) ──────────────────────────────────────────────
  /** Lectio's attach chooser lives in the writing row: open it first when closed (on this user action only). */
  const ensureWritingRow = useCallback(async (current: LoadedDoc): Promise<LoadedDoc | StepResult> => {
    if (readWritingRow(current.doc)) return current;
    const open = readThreadActions(current.doc).replyThread;
    if (!open) return { kind: 'unexpected', missing: ['ReplyThreadBtn'] };
    const res = await threadAction(ctx, current, open);
    if (res.kind !== 'ok') return res;
    if (!readWritingRow(res.doc.doc)) return { kind: 'failed' };
    return { ...res.doc, url: current.url };
  }, [ctx]);

  const attachOne = useCallback((file: File): Promise<UploadOutcome> => runWrite(async (current): Promise<UploadOutcome> => {
    const ready = await ensureWritingRow(current);
    if (!('fetchedAt' in ready)) {
      if (ready.kind === 'session_lost') setNotice({ kind: 'session' });
      if (ready.kind === 'unexpected') setNotice({ kind: 'unexpected' });
      return { kind: 'failed' };
    }
    if (ready !== current) setDoc(ready);
    const res = await attachFile(ctx, ready, file, null);
    if (res.kind === 'ok') {
      setDoc({ ...res.doc, url: current.url });
      return { kind: 'ok' };
    }
    if (res.kind === 'session_lost') setNotice({ kind: 'session' });
    if (res.kind === 'unexpected') setNotice({ kind: 'unexpected' });
    return { kind: res.kind === 'too_large' ? 'too_large' : 'failed' };
  }), [runWrite, ensureWritingRow, ctx, setDoc]);
  const queue = useAttachmentQueue(attachOne);
  const attachKilled = kills['beskeder-attach'];
  const paneRef = useRef<HTMLDivElement>(null);
  const dragging = useFileDrop(paneRef, queue.add, canReplyHere && !replyKilled && !attachKilled);

  const removeAttached = useCallback((file: { name: string; remove: Postback | null }) => {
    if (!file.remove) return;
    const name = file.name;
    if (removingRef.current.has(name)) return;
    removingRef.current.add(name);
    setRemovingNames(new Set(removingRef.current));
    void runWrite(async (current) => {
      // By file name against `current`: Lectio's DEL$<row> shifts when an earlier removal lands.
      const res = await removeAttachment(ctx, current, name, null);
      removingRef.current.delete(name);
      setRemovingNames(new Set(removingRef.current));
      if (res.kind === 'ok') setDoc({ ...res.doc, url: current.url });
      else {
        if (res.kind === 'failed' && res.doc && isThreadDoc(res.doc.doc)) setDoc({ ...res.doc, url: current.url });
        setNotice({ kind: 'error', text: t('beskeder.errors.removeAttachment') });
      }
    });
  }, [runWrite, ctx, setDoc, t]);

  // ── Poll (GET of the thread) ─────────────────────────────────────────
  const busyRef = useRef(false);
  busyRef.current = sending || !!pendingReaction || !!editing || !!replyBody.trim()
    || queue.queue.length > 0 || attached.length > 0 || !!actionBusy || writing.current > 0;
  // After a timeout or a 5xx the automatic refresh pauses 60 s, 120 s,
  // 240 s, then 300 s. A good answer, a manual refresh or the online event
  // start over; a manual refresh is never held back.
  const pollBackoff = useRef<PollBackoff | null>(null);
  if (!pollBackoff.current) pollBackoff.current = new PollBackoff();
  const refresh = useCallback(async (manual = false) => {
    if (busyRef.current && !manual) return;
    const backoff = pollBackoff.current!;
    if (manual) {
      backoff.reset();
      setRefreshing(true);
    }
    // While this runs the interval skips its ticks (canPoll() is false), and
    // a failure shared with an overlapping refresh counts once (the ticket).
    const ticket = backoff.begin();
    try {
      const fresh = await ctx.session.getThread(threadId, { force: true, lane: manual ? 'user' : 'page' });
      backoff.reset();
      if (writing.current === 0) setDoc(fresh);
    } catch (err) {
      // The next poll tries again (after a pause when Lectio did not
      // answer); a manual refresh just stops spinning.
      backoffAfterPollError(backoff, err, undefined, ticket);
    } finally {
      backoff.end();
      if (manual) setRefreshing(false);
    }
  }, [ctx, threadId, setDoc]);
  useEffect(() => {
    const reset = () => pollBackoff.current?.reset();
    window.addEventListener('online', reset);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || busyRef.current || tabSendGate.locked) return;
      // Offline nothing can answer; no poll until the connection is back.
      // canPoll() is also false while the previous refresh is in flight.
      if (!browserOnline() || !pollBackoff.current!.canPoll()) return;
      void refresh();
    }, POLL_MS);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', reset);
    };
  }, [refresh]);

  // ── Reply ────────────────────────────────────────────────────────────
  const send = useCallback(async (force = false) => {
    const body = replyBodyRef.current;
    if (!body.trim() || sending || pendingReaction || editing) return;
    if (queue.busy) { setNotice({ kind: 'info', text: t('beskeder.v3.filesBusy') }); return; }
    if (queue.failed) { setNotice({ kind: 'error', text: t('beskeder.v3.fileRejectedStop', { name: queue.failed.file.name }) }); return; }
    const release = tabSendGate.tryAcquire();
    if (!release) return;
    setSending(true);
    setNotice(null);
    setSendAnywayArmed(false);
    try {
      const before = messages;
      const result = await runWrite((current) => sendReply(ctx, current, {
        threadId,
        threadSubject,
        body,
        notify: actions.notify && notifyValue !== null ? { name: actions.notify.name, value: notifyValue } : null,
        signature: shouldSkipSignature(current.doc) ? '' : BETTERLECTIO_SIGNATURE,
        before,
        force,
      }));
      if (result.kind === 'sent' || result.kind === 'already_sent') {
        if (result.doc) setDoc({ ...result.doc, url: docRef.current.url });
        if (result.kind === 'already_sent') setNotice({ kind: 'info', text: t('beskeder.v3.alreadySent') });
        void clearReplyDraft();
        setReplyBody('');
        setEditorKey((k) => k + 1);
        queue.clear();
        requestAnimationFrame(() => scrollToLatestRef.current(true));
        if (result.kind === 'sent' && !result.doc) void refresh(true);
        return;
      }
      if (result.kind === 'not_sure') {
        if (result.doc) setDoc(result.doc);
        markReplyMaybeSent(before.length);
        setNotice({ kind: 'not_sure' });
      } else if (result.kind === 'unexpected') {
        setNotice({ kind: 'unexpected' });
      } else if (result.kind === 'row_not_opened') {
        if (result.doc) setDoc(result.doc);
        setNotice({ kind: 'error', text: t('beskeder.v3.replyRowNotOpened') });
      } else if (result.kind === 'cannot_reply') {
        setNotice({ kind: 'error', text: t('beskeder.v3.cannotReply') });
      } else if (result.kind === 'session_lost') {
        setNotice({ kind: 'session' });
      } else {
        setNotice({ kind: 'error', text: t('beskeder.v3.actionFailed') });
      }
    } finally {
      release();
      setSending(false);
    }
  }, [sending, pendingReaction, editing, queue, messages, runWrite, ctx, threadId, threadSubject, actions.notify, notifyValue, setDoc, clearReplyDraft, markReplyMaybeSent, refresh, t]);

  const checkAgain = useCallback(async () => {
    setChecking(true);
    const { recheckPending } = await import('@/lib/beskeder-writes');
    const outcome = await recheckPending(ctx, { kind: 'reply', threadId, subject: threadSubject, body: replyBodyRef.current }, { messages });
    setChecking(false);
    if (outcome === 'already_sent') {
      void clearReplyDraft();
      setReplyBody('');
      setEditorKey((k) => k + 1);
      setNotice({ kind: 'info', text: t('beskeder.v3.alreadySent') });
      void refresh(true);
    } else if (outcome === 'clear') {
      setNotice(null);
    }
  }, [ctx, threadId, threadSubject, messages, clearReplyDraft, refresh, t]);

  const sendAnyway = useCallback(() => {
    if (!sendAnywayArmed) { setSendAnywayArmed(true); return; }
    void send(true);
  }, [sendAnywayArmed, send]);

  // ── Reactions (blr1) ─────────────────────────────────────────────────
  const handleReaction = useCallback(async (
    locator: MessageLocator,
    emoji: ReactionEmoji,
    ownReaction: ReactionEmoji | null,
    ownCarrier: ParsedReactionCarrier<ThreadMessage> | null,
  ) => {
    if (pendingReaction || sending || kills['beskeder-reactions']) return;
    if (queue.queue.length > 0 || attached.length > 0) { setNotice({ kind: 'error', text: t('beskeder.errors.reactionAttachments') }); return; }
    const nextEmoji = ownReaction === emoji ? null : emoji;
    const envelope = nextEmoji === null
      ? { v: 1 as const, op: 'clear' as const, emoji: null, target: locator }
      : { v: 1 as const, op: 'set' as const, emoji: nextEmoji, target: locator };
    const body = buildReactionBody(envelope, !shouldSkipSignature(docRef.current.doc));
    setPendingReaction({ targetKey: messageLocatorKey(locator), emoji: nextEmoji });
    setNotice(null);
    if (ownCarrier && !ownCarrier.message.editPostbackTarget) {
      setPendingReaction(null);
      setNotice({ kind: 'error', text: t('beskeder.errors.reactionEditUnavailable') });
      return;
    }
    const res = await runWrite(async (current) => {
      if (ownCarrier) {
        const opened = await beginEdit(ctx, current, ownCarrier.message.editPostbackTarget);
        if (!('save' in opened)) return opened as StepResult;
        return saveEdit(ctx, opened, opened.currentTitle, body);
      }
      const ready = await ensureWritingRow(current);
      if (!('fetchedAt' in ready)) return ready as StepResult;
      return sendReactionCarrier(ctx, ready, { threadSubject, body, notify: notifyValue !== null ? { value: notifyValue } : null });
    });
    setPendingReaction(null);
    if (res.kind === 'ok') { setDoc(res.doc); return; }
    setNotice({ kind: 'error', text: t('beskeder.errors.reactionFailed') });
    // Never resend an ambiguous write: re-read the thread first.
    void refresh(true);
  }, [pendingReaction, sending, kills, queue.queue.length, attached.length, runWrite, ctx, ensureWritingRow, threadSubject, notifyValue, setDoc, refresh, t]);

  // ── Edit own message ─────────────────────────────────────────────────
  const handleBeginEdit = useCallback(async (message: ThreadMessage) => {
    if (!message.editPostbackTarget || editing || sending || pendingReaction || kills['beskeder-edit']) return;
    setEditError(null);
    setEditing({ target: message.editPostbackTarget, session: null, title: message.title, body: '', signature: '', originalTitle: message.title, originalBody: '', loading: true, saving: false });
    const opened = await runWrite((current) => beginEdit(ctx, current, message.editPostbackTarget));
    if (!('save' in opened)) {
      setEditing(null);
      setNotice({ kind: 'error', text: t('beskeder.errors.editOpenFailed') });
      return;
    }
    const editable = splitEditableSignature(opened.currentBody);
    setEditing({
      target: message.editPostbackTarget, session: opened, title: opened.currentTitle, body: editable.body,
      signature: editable.signature, originalTitle: opened.currentTitle, originalBody: editable.body, loading: false, saving: false,
    });
  }, [editing, sending, pendingReaction, kills, runWrite, ctx, t]);

  const handleSaveEdit = useCallback(async () => {
    if (!editing?.session || editing.saving || editing.body.length + editing.signature.length > 100000 || editing.title.length > 100) return;
    setEditing((current) => current ? { ...current, saving: true } : current);
    setEditError(null);
    const session = editing.session;
    const res = await runWrite(() => saveEdit(ctx, session, editing.title, `${editing.body}${editing.signature}`));
    if (res.kind !== 'ok') {
      setEditing((current) => current ? { ...current, saving: false } : current);
      setEditError(t('beskeder.errors.editSaveFailed'));
      return;
    }
    setDoc(res.doc);
    setEditing(null);
  }, [editing, runWrite, ctx, setDoc, t]);

  const handleCancelEdit = useCallback(() => {
    if (!editing) return;
    const dirty = editing.title !== editing.originalTitle || editing.body !== editing.originalBody;
    if (dirty && !window.confirm(t('beskeder.thread.discardEdit'))) return;
    setEditing(null);
    void refresh(true);
  }, [editing, refresh, t]);

  // ── Header actions ───────────────────────────────────────────────────
  const flagged = listFlagged ?? actions.flagged ?? false;
  const runHeaderAction = useCallback(async (key: string, postback: Postback | null, after: (res: StepResult) => void) => {
    if (!postback || actionBusy) return;
    setActionBusy(key);
    setActionError(null);
    const res = await runWrite((current) => threadAction(ctx, current, postback));
    setActionBusy(null);
    if (res.kind === 'session_lost') { setNotice({ kind: 'session' }); return; }
    after(res);
  }, [actionBusy, runWrite, ctx]);

  const toggleFlag = useCallback(() => {
    void runHeaderAction('flag', actions.flag, (res) => {
      if (res.kind !== 'ok') { setActionError(t('beskeder.v3.actionFailed')); return; }
      setDoc({ ...res.doc, url: docRef.current.url });
      onFlagChanged(!flagged);
    });
  }, [runHeaderAction, actions.flag, flagged, setDoc, onFlagChanged, t]);

  const deleteThread = useCallback(() => {
    setConfirmDelete(false);
    void runHeaderAction('delete', actions.delete, (res) => {
      if (res.kind !== 'ok') { setActionError(t('beskeder.v3.actionFailed')); return; }
      onDeleted();
    });
  }, [runHeaderAction, actions.delete, onDeleted, t]);

  const newThreadSameReceivers = useCallback(() => {
    // Sending is switched off: Lectio's own thread page has the same action and keeps the recipients.
    if (kills['beskeder-send']) { onOpenInLectio(); return; }
    void runHeaderAction('same', actions.sameReceivers, (res) => {
      if (!mounted.current) return; // the student has moved on: don't yank them into compose
      if (res.kind === 'ok' && res.doc.kind === 'compose') onComposeDoc(res.doc);
      else setActionError(t('beskeder.v3.actionFailed'));
    });
  }, [runHeaderAction, actions.sameReceivers, onComposeDoc, kills, onOpenInLectio, t]);

  const writePrivately = useCallback((message: ThreadMessage) => {
    if (kills['beskeder-send']) {
      if (message.senderContextCardId) onCompose('thread', message.senderContextCardId);
      else onOpenInLectio();
    } else if (message.replyInNewThreadTarget) {
      void runHeaderAction(`private-${message.timestamp}`, { target: message.replyInNewThreadTarget, arg: '' }, (res) => {
        if (!mounted.current) return;
        if (res.kind === 'ok' && res.doc.kind === 'compose') onComposeDoc(res.doc);
        else if (message.senderContextCardId) onCompose('thread', message.senderContextCardId);
        else setActionError(t('beskeder.v3.actionFailed'));
      });
    } else if (message.senderContextCardId) {
      onCompose('thread', message.senderContextCardId);
    }
  }, [runHeaderAction, onComposeDoc, onCompose, kills, onOpenInLectio, t]);

  const printThread = useCallback(() => printMessages(threadSubject, messages), [threadSubject, messages]);

  // ── Participants ─────────────────────────────────────────────────────
  const participants = useMemo(() => {
    const seen = new Map<string, { key: string; name: string; lectioName: string; contextCardId: string; own: boolean; scheduleUrl: string | null }>();
    const add = (lectioName: string, contextCardId: string, own: boolean) => {
      const key = contextCardId || lectioName.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
      if (!key || seen.has(key)) return;
      const name = getDisplayNameFromLookupId(studentsMap, contextCardId, lectioName);
      seen.set(key, { key, name, lectioName, contextCardId, own, scheduleUrl: getPersonScheduleUrlFromMessage(contextCardId, name, schoolId) });
    };
    for (const m of messages) add(m.senderName, m.senderContextCardId, m.isOwnMessage);
    for (const r of data.recipients) add(r.name, r.contextCardId, isOwnPerson(r.name, r.contextCardId));
    return Array.from(seen.values());
  }, [messages, data.recipients, studentsMap, schoolId]);
  const others = participants.filter((p) => !p.own);
  const multiParty = others.length > 1;
  const nameList = useNameList();
  const toNames = data.recipients
    .filter((r) => !isOwnPerson(r.name, r.contextCardId))
    .map((r) => shortName(getDisplayNameFromLookupId(studentsMap, r.contextCardId, r.name)));
  const starter = messages[0] ?? null;
  const repliers = useMemo(() => {
    const keys = new Set<string>();
    const out: string[] = [];
    for (const m of messages.slice(1)) {
      const key = m.senderContextCardId || m.senderName;
      if (keys.has(key)) continue;
      keys.add(key);
      out.push(shortName(getDisplayNameFromLookupId(studentsMap, m.senderContextCardId, m.senderName)));
    }
    return out;
  }, [messages, studentsMap]);
  const firstOther = others[0] ?? null;
  const [participantsOpen, setParticipantsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const participantsRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!participantsOpen && !menuOpen) return;
    const close = (e: PointerEvent) => {
      if (!participantsRef.current?.contains(e.target as Node)) setParticipantsOpen(false);
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setParticipantsOpen(false); setMenuOpen(false); } };
    document.addEventListener('pointerdown', close);
    keyEventRoot().addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', close);
      keyEventRoot().removeEventListener('keydown', esc);
    };
  }, [participantsOpen, menuOpen]);

  // ── Log ──────────────────────────────────────────────────────────────
  const items = useMemo(() => groupChatMessages(resolvedThread.messages, (entry) => ({
    date: entry.message.date,
    senderKey: entry.message.senderContextCardId || entry.message.senderName,
    own: entry.message.isOwnMessage,
  })), [resolvedThread]);
  /** Position of each shown message in the thread (the opening position and "Nyeste" address messages by it). */
  const entryIndex = useMemo(() => new Map(resolvedThread.messages.map((entry, i) => [entry, i] as const)), [resolvedThread]);
  const logRef = useRef<HTMLDivElement>(null);
  const logContentRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const visibleCount = resolvedThread.messages.length;
  const visibleCountRef = useRef(visibleCount);
  visibleCountRef.current = visibleCount;
  const lastCountRef = useRef(visibleCount);
  const [newCount, setNewCount] = useState(0);
  const [showJump, setShowJump] = useState(false);

  // ── Where the thread opens ───────────────────────────────────────────
  // First unread message (as of opening, before Lectio marks the thread
  // read), else the top of the last message, a single message at the top.
  const seenStoreKey = useMemo(() => seenKey(schoolId, getLoggedInUserId() || getCachedProfile()?.studentId), [schoolId]);
  const stamps = useMemo(() => resolvedThread.messages.map((entry) => ({
    sentAt: normalizeLectioTimestamp(entry.message.timestamp),
    own: entry.message.isOwnMessage,
  })), [resolvedThread]);
  const openInputs = useRef<{ rowUnread: boolean | null; marker: SeenMarker | null; since: string | null } | null>(null);
  if (!openInputs.current) {
    const store = loadSeenStore(seenStoreKey);
    openInputs.current = { rowUnread: openedUnread, marker: store?.threads[threadId] ?? null, since: store?.since ?? null };
  }
  const pickAnchor = (list: typeof stamps): ThreadScrollAnchor => {
    const unread = unreadAtOpen({ messages: list, ...openInputs.current! });
    return threadOpenAnchor(unread.map((u, i) => ({ id: String(i), unread: u })));
  };
  const anchorRef = useRef<ThreadScrollAnchor | null>(null);
  if (!anchorRef.current) anchorRef.current = pickAnchor(stamps);
  // Everything shown in this pane counts as seen from now on.
  useEffect(() => { saveSeenMarker(seenStoreKey, threadId, seenMarkerFor(stamps)); }, [seenStoreKey, threadId, stamps]);

  const openedAt = useRef(Date.now());
  /** The start position is re-applied until this time (layout settling). */
  const settleUntil = useRef(0);
  /** The student scrolled, sent or jumped: never move the log for them again. */
  const tookOver = useRef(false);
  const reanchored = useRef(false);
  const settling = () => !tookOver.current && Date.now() < settleUntil.current;

  const updateJump = useCallback(() => {
    const el = logRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    pinnedRef.current = nearBottom;
    // "Nyeste" only while the newest message is out of view (not inside a long last message).
    const newest = el.querySelector<HTMLElement>(`[data-bl-msg="${visibleCountRef.current - 1}"]`);
    const newestVisible = !newest || newest.getBoundingClientRect().top < el.getBoundingClientRect().bottom - 24;
    setShowJump(!nearBottom && !newestVisible);
    if (nearBottom) setNewCount(0);
  }, []);

  const applyAnchor = useCallback(() => {
    const el = logRef.current;
    if (!el || !anchorRef.current) return;
    el.scrollTop = anchorScrollTop(el, anchorRef.current);
    updateJump();
  }, [updateJump]);

  const scrollToLatest = useCallback((smooth = false) => {
    const el = logRef.current;
    if (!el) return;
    tookOver.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    pinnedRef.current = true;
    setNewCount(0);
    setShowJump(false);
  }, []);
  const scrollToLatestRef = useRef(scrollToLatest);
  scrollToLatestRef.current = scrollToLatest;

  useLayoutEffect(() => {
    const el = logRef.current;
    if (!el) return;
    settleUntil.current = Date.now() + ANCHOR_SETTLE_MS;
    applyAnchor();
    const relayout = () => {
      if (settling()) applyAnchor();
      else if (pinnedRef.current) el.scrollTop = el.scrollHeight;
    };
    // Only real input counts as the student scrolling (our own scrollTop writes fire scroll events too).
    const takeOver = () => { tookOver.current = true; };
    const onKey = (e: KeyboardEvent) => {
      if (/^(ArrowUp|ArrowDown|PageUp|PageDown|Home|End| )$/.test(e.key)) takeOver();
    };
    el.addEventListener('load', relayout, true);
    el.addEventListener('wheel', takeOver, { passive: true });
    el.addEventListener('touchmove', takeOver, { passive: true });
    el.addEventListener('pointerdown', takeOver);
    el.addEventListener('keydown', onKey);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(relayout) : null;
    ro?.observe(el);
    if (logContentRef.current) ro?.observe(logContentRef.current);
    return () => {
      el.removeEventListener('load', relayout, true);
      el.removeEventListener('wheel', takeOver);
      el.removeEventListener('touchmove', takeOver);
      el.removeEventListener('pointerdown', takeOver);
      el.removeEventListener('keydown', onKey);
      ro?.disconnect();
    };
  }, []);

  // New or more messages (poll, own reply, the fresh doc after a cached one).
  const lastStamp = stamps[stamps.length - 1]?.sentAt ?? '';
  const messagesSig = `${visibleCount}|${lastStamp}`;
  const firstSig = useRef(messagesSig);
  useLayoutEffect(() => {
    if (messagesSig === firstSig.current) return;
    firstSig.current = '';
    const el = logRef.current;
    const delta = visibleCount - lastCountRef.current;
    lastCountRef.current = visibleCount;
    if (!el) return;
    // A cached doc was shown first and Lectio's answer just arrived: pick the start again, once.
    if (!tookOver.current && !reanchored.current && Date.now() - openedAt.current < OPEN_REFRESH_MS) {
      reanchored.current = true;
      anchorRef.current = pickAnchor(stamps);
      settleUntil.current = Date.now() + ANCHOR_SETTLE_MS;
      applyAnchor();
      return;
    }
    settleUntil.current = 0;
    if (pinnedRef.current) el.scrollTop = el.scrollHeight;
    else if (delta > 0) setNewCount((n) => n + delta);
    updateJump();
  }, [messagesSig]);

  // Sending: show the pending bubble, then the sent message.
  const wasSending = useRef(sending);
  useLayoutEffect(() => {
    if (sending === wasSending.current) return;
    wasSending.current = sending;
    const el = logRef.current;
    if (!el) return;
    if (sending) {
      tookOver.current = true;
      pinnedRef.current = true;
    }
    if (sending || pinnedRef.current) el.scrollTop = el.scrollHeight;
    updateJump();
  }, [sending]);

  const onLogScroll = () => updateJump();

  // "r" focuses the reply field.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'r' || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const editable = composerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      if (!editable) return;
      e.preventDefault();
      editable.focus();
    };
    keyEventRoot().addEventListener('keydown', handler);
    return () => keyEventRoot().removeEventListener('keydown', handler);
  }, []);

  const pinKey = useMemo(() => pinsKey(schoolId, getLoggedInUserId() || getCachedProfile()?.studentId), [schoolId]);
  const pins = usePins(pinKey);
  const isPinned = pins.some((pin) => pin.id === threadId);
  const insertTemplate = useCallback((template: { body: string }) => {
    setReplyBody((current) => insertTemplateBody(current, template));
    setEditorKey((key) => key + 1);
    requestAnimationFrame(() => focusEditableEnd(composerRef.current));
  }, []);

  const pendingHtml = useMemo(() => (sending && replyBody.trim() ? bbcodeToHtml(replyBody) : ''), [sending, replyBody]);
  const canSend = !!replyBody.trim() && !sending && !pendingReaction && !editing && !queue.busy;
  const reactionsAllowed = !kills['beskeder-reactions'] && canReplyHere && !replyKilled;

  const header = (
    <header className="flex h-16 shrink-0 items-center gap-2 border-b border-border px-3 @min-[640px]:gap-3 @min-[640px]:px-4">
      <AvatarStack
        people={(others.length ? others : participants).map((p) => ({ name: p.name, lectioName: p.lectioName, contextCardId: p.contextCardId }))}
        schoolId={schoolId}
        studentsMap={studentsMap}
        size={30}
      />
      <div className="relative min-w-0 flex-1" ref={participantsRef}>
        <h2 className="truncate text-xl font-semibold leading-tight tracking-[-0.01em] text-foreground">{threadSubject}</h2>
        <button
          type="button"
          aria-expanded={participantsOpen}
          onClick={() => setParticipantsOpen((v) => !v)}
          title={t('beskeder.chat.showParticipants')}
          className="flex max-w-full items-center gap-1 text-base text-muted-foreground transition-colors hover:text-foreground"
        >
          <span className="truncate">
            {toNames.length || groupsLabels.length
              ? t('beskeder.chat.to', { names: nameList([...groupsLabels, ...toNames]) })
              : t('beskeder.chat.onlyYou')}
          </span>
          <ChevronDown size={13} className={cn('shrink-0 transition-transform', participantsOpen && 'rotate-180')} />
        </button>
        {participantsOpen && (
          <div className="absolute left-0 top-[calc(100%+8px)] z-40 max-h-96 w-80 overflow-y-auto rounded-xl border border-border bg-popover p-1.5 shadow-[0_10px_32px_oklch(0_0_0/0.14)]">
            {starter && (
              <ParticipantSection label={t('beskeder.v3.from')}>
                <PersonRow schoolId={schoolId} studentsMap={studentsMap} name={getDisplayNameFromLookupId(studentsMap, starter.senderContextCardId, starter.senderName)} lectioName={starter.senderName} contextCardId={starter.senderContextCardId} you={starter.isOwnMessage} />
              </ParticipantSection>
            )}
            {data.recipients.length > 0 && (
              <ParticipantSection label={t('beskeder.v3.to')}>
                {data.recipients.map((r) => (
                  <PersonRow key={r.contextCardId || r.name} schoolId={schoolId} studentsMap={studentsMap} name={getDisplayNameFromLookupId(studentsMap, r.contextCardId, r.name)} lectioName={r.name} contextCardId={r.contextCardId} you={isOwnPerson(r.name, r.contextCardId)} />
                ))}
              </ParticipantSection>
            )}
            {groupsLabels.length > 0 && (
              <ParticipantSection label={t('beskeder.v3.groups')}>
                {groupsLabels.map((g) => (
                  <div key={g} className="flex items-center gap-2.5 px-2.5 py-1.5 text-lg text-foreground">
                    <span className="inline-flex size-7 items-center justify-center rounded-full bg-muted text-muted-foreground"><Users size={14} /></span>
                    <span className="min-w-0 truncate">{g}</span>
                  </div>
                ))}
              </ParticipantSection>
            )}
            {repliers.length > 0 && (
              <ParticipantSection label={t('beskeder.v3.repliedBy')}>
                <p className="px-2.5 pb-1.5 text-base text-muted-foreground">{nameList(repliers)}</p>
              </ParticipantSection>
            )}
          </div>
        )}
      </div>
      {actions.flag && (
        <button
          type="button"
          onClick={toggleFlag}
          disabled={!!actionBusy}
          aria-pressed={flagged}
          title={flagged ? t('beskeder.v3.unflag') : t('beskeder.v3.flag')}
          aria-label={flagged ? t('beskeder.v3.unflag') : t('beskeder.v3.flag')}
          className={cn('inline-flex size-10 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-muted disabled:opacity-50', flagged ? 'text-[oklch(0.68_0.17_55)]' : 'text-muted-foreground hover:text-foreground')}
        >
          {actionBusy === 'flag' ? <Loader2 size={16} className="animate-spin" /> : flagged ? <Flag size={16} className="fill-current" /> : <Flag size={16} />}
        </button>
      )}
      <button
        type="button"
        onClick={() => { void refresh(true); }}
        disabled={refreshing || !!pendingReaction}
        title={t('beskeder.thread.refreshTitle')}
        aria-label={t('beskeder.thread.refreshTitle')}
        className="hidden size-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50 @min-[520px]:inline-flex"
      >
        <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
      </button>
      <div className="relative" ref={menuRef}>
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-expanded={menuOpen}
          aria-label={t('beskeder.v3.threadMenu')}
          title={t('beskeder.v3.threadMenu')}
          className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {actionBusy && actionBusy !== 'flag' ? <Loader2 size={16} className="animate-spin" /> : <MoreHorizontal size={18} />}
        </button>
        {menuOpen && (
          <div role="menu" className="absolute right-0 top-[calc(100%+6px)] z-40 min-w-64 rounded-xl border border-border bg-popover p-1.5 text-lg shadow-[0_10px_32px_oklch(0_0_0/0.14)]">
            <MenuItem onClick={() => { setMenuOpen(false); onMarkUnread(); }}><MailWarning size={15} /> {t('beskeder.v3.markUnread')}</MenuItem>
            {actions.sameReceivers && <MenuItem onClick={() => { setMenuOpen(false); newThreadSameReceivers(); }}><Users size={15} /> {t('beskeder.v3.sameReceivers')}</MenuItem>}
            <MenuItem onClick={() => { setMenuOpen(false); togglePin(pinKey, { id: threadId, subject: threadSubject }); }}>
              {isPinned ? <PinOff size={15} /> : <Pin size={15} />} {isPinned ? t('beskeder.v3.unpin') : t('beskeder.v3.pin')}
            </MenuItem>
            <MenuItem onClick={() => { setMenuOpen(false); onToggleMute(); }}>
              {muted ? <Bell size={15} /> : <BellOff size={15} />} {muted ? t('beskeder.v3.unmute') : t('beskeder.v3.mute')}
            </MenuItem>
            <MenuItem onClick={() => { setMenuOpen(false); printThread(); }}><Printer size={15} /> {t('beskeder.v3.print')}</MenuItem>
            <MenuItem onClick={() => { setMenuOpen(false); onOpenInLectio(); }}><ExternalLink size={15} /> {t('beskeder.v3.openInLectio')}</MenuItem>
            {actions.delete && (
              <>
                <div className="my-1 h-px bg-border" />
                <MenuItem danger onClick={() => { setMenuOpen(false); setConfirmDelete(true); }}><Trash2 size={15} /> {t('beskeder.v3.deleteThread')}</MenuItem>
              </>
            )}
          </div>
        )}
      </div>
    </header>
  );

  const log = (
    <div className="relative min-h-0 flex-1">
      <div ref={logRef} onScroll={onLogScroll} className="h-full overflow-y-auto px-3 pb-4 [--bl-day-h:2.25rem] @min-[640px]:px-5" role="log" aria-live="polite" data-bl-thread-log>
        {/* Top padding inside the column, not on the scroller: the sticky day band must reach the very top. */}
        <div ref={logContentRef} className="mx-auto flex max-w-[860px] flex-col pt-2">
          {items.map((item) => {
            if (item.type === 'day') return <DaySeparator key={item.key} date={item.date} />;
            const first = item.messages[0].message;
            const senderName = getDisplayNameFromLookupId(studentsMap, first.senderContextCardId, first.senderName);
            const scheduleUrl = item.own ? null : getPersonScheduleUrlFromMessage(first.senderContextCardId, senderName, schoolId);
            const canWritePrivately = !item.own && (!!first.replyInNewThreadTarget || !!first.senderContextCardId);
            const bubbles = item.messages.map((entry, i) => (
              <div key={`${entry.message.timestamp}-${entry.message.senderContextCardId}-${entry.locatorKey ?? i}`} className="w-full" data-bl-msg={entryIndex.get(entry)}>
              <MessageBubble
                message={entry.message}
                own={item.own}
                position={runPosition(i, item.messages.length)}
                threadSubject={threadSubject}
                now={relativeTimeNow}
                onOpenAttachment={setLightboxItem}
                locator={reactionsAllowed ? entry.locator : null}
                reactionGroups={entry.reactions}
                ownReaction={entry.ownEmoji}
                ownCarrier={entry.ownCarrier}
                canReact={reactionsAllowed && !!entry.locator && !pendingReaction && !sending && queue.queue.length === 0 && attached.length === 0}
                reactionPending={pendingReaction?.targetKey === entry.locatorKey}
                pendingEmoji={pendingReaction?.targetKey === entry.locatorKey ? pendingReaction.emoji : undefined}
                onReact={handleReaction}
                editState={editing?.target === entry.message.editPostbackTarget ? editing : null}
                editingDisabled={kills['beskeder-edit'] || !!editing || !!pendingReaction || sending}
                editError={editing?.target === entry.message.editPostbackTarget ? editError : null}
                onBeginEdit={handleBeginEdit}
                onEditChange={(change) => setEditing((current) => current ? { ...current, ...change } : current)}
                onSaveEdit={handleSaveEdit}
                onCancelEdit={handleCancelEdit}
                onWritePrivately={canWritePrivately && i === item.messages.length - 1 ? () => writePrivately(entry.message) : undefined}
                writePrivatelyLabel={t('beskeder.v3.writePrivately', { name: firstName(senderName) })}
              />
              </div>
            ));
            const time = item.date ? clockTime(item.date) : first.timestamp;
            if (item.own) {
              return (
                <div key={item.key} data-bl-msg-group className="mt-3 flex flex-col items-end gap-[3px]">
                  <span data-bl-msg-head className={cn(STICKY_HEAD, 'justify-end tabular-nums')}>{time}</span>
                  {bubbles}
                </div>
              );
            }
            return (
              <div key={item.key} data-bl-msg-group className="mt-3 flex items-end gap-2">
                <div className="mb-0.5 w-8 shrink-0">
                  <ChatAvatar name={senderName} lectioName={first.senderName} contextCardId={first.senderContextCardId} schoolId={schoolId} studentsMap={studentsMap} size={30} />
                </div>
                <div className="flex min-w-0 flex-1 flex-col items-start gap-[3px]">
                  <span data-bl-msg-head className={STICKY_HEAD}>
                    {multiParty && (scheduleUrl ? (
                      <a href={scheduleUrl} className="font-semibold text-foreground/80 no-underline hover:text-primary" title={t('beskeder.thread.viewSchedule', { name: shortName(senderName) })}>
                        {shortName(senderName)}
                      </a>
                    ) : (
                      <span className="font-semibold text-foreground/80">{shortName(senderName)}</span>
                    ))}
                    <span className="tabular-nums">{time}</span>
                  </span>
                  {bubbles}
                </div>
              </div>
            );
          })}
          {pendingHtml && <div className="mt-3"><PendingBubble html={pendingHtml} /></div>}
        </div>
      </div>
      {showJump && (
        <button
          type="button"
          onClick={() => scrollToLatest(true)}
          data-bl-jump-newest
          className="absolute bottom-3 left-1/2 z-20 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-card px-3.5 py-1.5 text-base font-semibold text-foreground shadow-[0_6px_20px_oklch(0_0_0/0.14)] transition-transform hover:-translate-y-px"
        >
          <ArrowDown size={14} />
          {newCount > 0
            ? (newCount === 1 ? t('beskeder.chat.newMessagesOne') : t('beskeder.chat.newMessagesMany', { count: newCount }))
            : t('beskeder.chat.jumpLatest')}
        </button>
      )}
    </div>
  );

  const noticeView = notice && (
    <PaneNotice
      className="mb-2"
      tone={notice.kind === 'info' ? 'info' : notice.kind === 'not_sure' ? 'warning' : 'error'}
      actions={noticeActions(notice, {
        t,
        checking,
        sendAnywayArmed,
        onCheck: () => { void checkAgain(); },
        onSendAnyway: sendAnyway,
        onOpenInLectio,
        onLogIn,
      })}
    >
      {notice.kind === 'error' || notice.kind === 'info' ? notice.text
        : notice.kind === 'not_sure' ? t('beskeder.v3.notSureReply')
          : notice.kind === 'unexpected' ? t('beskeder.v3.formUnexpected')
            // Only promise the text is kept when there is text (the draft autosave holds it).
            : replyBody.trim() ? t('beskeder.v3.sessionLost') : t('beskeder.v3.loggedOut')}
    </PaneNotice>
  );

  let composer;
  if (replyKilled) {
    composer = (
      <div className="flex shrink-0 items-center justify-center border-t border-border px-4 py-3">
        <button type="button" onClick={onOpenInLectio} className="inline-flex h-10 items-center gap-2 rounded-lg border border-border px-4 text-lg font-medium text-foreground hover:bg-muted">
          {t('beskeder.v3.replyInLectio')} <ExternalLink size={15} />
        </button>
      </div>
    );
  } else if (!canReplyHere) {
    composer = (
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-3 border-t border-border px-4 py-3 text-base text-muted-foreground">
        <span>{t('beskeder.v3.cannotReply')}</span>
        {firstOther?.contextCardId && (
          <button type="button" onClick={() => onCompose('thread', firstOther.contextCardId)} className="inline-flex h-9 items-center rounded-lg border border-border px-3 font-medium text-foreground hover:bg-muted">
            {t('beskeder.v3.writeTo', { name: firstName(firstOther.name) })}
          </button>
        )}
      </div>
    );
  } else {
    composer = (
      <div ref={composerRef} className="shrink-0 border-t border-border bg-card px-3 pb-3 pt-2.5 @min-[640px]:px-5" data-bl-reply-composer>
        <div className="mx-auto max-w-[860px]">
          {editing && <div className="mb-2 rounded-lg bg-muted px-3 py-2 text-base text-muted-foreground">{t('beskeder.chat.editingNotice')}</div>}
          {actionError && <PaneNotice tone="error" className="mb-2" actions={[{ label: t('beskeder.v3.openInLectio'), onClick: onOpenInLectio, external: true }]}>{actionError}</PaneNotice>}
          <div className={cn(editing && 'hidden')}>
            <DraftRestoredNotice draft={replyDraft} className="mb-2" />
            {noticeView}
            <AttachmentTray className="mb-2" attached={attached} queue={queue} onRemoveAttached={removeAttached} removingNames={removingNames} />
            <div
              className={cn('overflow-hidden rounded-2xl border border-border bg-background transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20', sending && 'pointer-events-none')}
              aria-busy={sending}
            >
              <WysiwygEditor
                key={pendingHtml ? 'sending' : editorKey}
                initialBBCode={pendingHtml ? '' : replyBody}
                placeholder={t('beskeder.thread.replyPlaceholder')}
                onBBCodeChange={(bbcode) => setReplyBody(bbcode)}
                onSubmit={() => { void send(); }}
                onPasteFiles={attachKilled ? undefined : queue.add}
                className="rounded-none border-0 bg-transparent shadow-none focus-within:border-0 focus-within:ring-0"
                editableClassName="min-h-11 max-h-[min(40vh,18rem)] px-3.5 py-2.5 text-xl"
              />
              <div className="flex items-center gap-1.5 px-2 pb-2">
                <TemplatesMenu placement="up" getBody={() => replyBodyRef.current} hasBody={!!replyBody.trim()} onInsert={insertTemplate} disabled={!!pendingReaction || sending || !!editing} />
                {!attachKilled && <AttachButton compact onFiles={queue.add} disabled={!!pendingReaction || sending} />}
                {actions.notify && (
                  <select
                    value={notifyValue ?? ''}
                    onChange={(e) => setNotify((e.target as HTMLSelectElement).value)}
                    className="h-8 max-w-48 rounded-full border border-border bg-card px-2.5 text-base text-muted-foreground outline-none focus:border-ring"
                  >
                    {actions.notify.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                )}
                <span className="ml-auto hidden text-sm text-muted-foreground @min-[640px]:inline [@media(hover:none)]:hidden">
                  {t('beskeder.v3.keyboardHint', { mod: MOD })}
                </span>
                <button
                  type="button"
                  onClick={() => { void send(); }}
                  disabled={!canSend}
                  title={t('beskeder.v3.sendShortcut', { mod: MOD })}
                  aria-label={t('beskeder.thread.send')}
                  data-bl-send
                  className={cn(
                    'ml-auto inline-flex size-9 shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 active:scale-95 @min-[640px]:ml-1',
                    canSend ? 'bg-primary-solid text-primary-foreground hover:opacity-90' : 'bg-muted text-muted-foreground',
                  )}
                >
                  {sending ? <Loader2 size={16} className="animate-spin" /> : <SendHorizontal size={16} />}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={paneRef} className="relative flex min-h-0 flex-1 flex-col" data-bl-thread-pane>
      <BackToListBar folderName={folderName} onBack={onBack} onCompose={() => onCompose('thread')} backLabel={t('beskeder.v3.back')} composeLabel={t('beskeder.page.newMessage')} />
      {header}
      {log}
      {composer}
      <DropOverlay visible={dragging} />
      <Lightbox item={lightboxItem} onClose={() => setLightboxItem(null)} />
      <ConfirmDialog
        open={confirmDelete}
        message={t('beskeder.v3.deleteConfirm')}
        confirmLabel={t('beskeder.v3.deleteConfirmButton')}
        cancelLabel={t('beskeder.v3.cancel')}
        danger
        onConfirm={deleteThread}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}

function noticeActions(
  notice: ReplyNotice,
  opts: {
    t: ReturnType<typeof useTranslation>['t'];
    checking: boolean;
    sendAnywayArmed: boolean;
    onCheck: () => void;
    onSendAnyway: () => void;
    onOpenInLectio: () => void;
    onLogIn?: () => void;
  },
): NoticeAction[] {
  const { t } = opts;
  if (notice.kind === 'not_sure') {
    return [
      { label: opts.checking ? t('beskeder.v3.checking') : t('beskeder.v3.checkAgain'), onClick: opts.onCheck, busy: opts.checking, primary: true },
      { label: opts.sendAnywayArmed ? t('beskeder.v3.sendAnywayConfirm') : t('beskeder.v3.sendAnyway'), onClick: opts.onSendAnyway },
    ];
  }
  if (notice.kind === 'unexpected') return [{ label: t('beskeder.v3.replyInLectio'), onClick: opts.onOpenInLectio, primary: true, external: true }];
  if (notice.kind === 'error') return [{ label: t('beskeder.v3.openInLectio'), onClick: opts.onOpenInLectio, external: true }];
  if (notice.kind === 'session' && opts.onLogIn) return [{ label: t('beskeder.v3.logInAgain'), onClick: opts.onLogIn, primary: true }];
  return [];
}

function ParticipantSection({ label, children }: { label: string; children: preact.ComponentChildren }) {
  return (
    <div className="py-0.5">
      <div className="px-2.5 pb-1 pt-1.5 text-sm font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}

function PersonRow({ schoolId, studentsMap, name, lectioName, contextCardId, you }: {
  schoolId: string; studentsMap: ReturnType<typeof useSchoolStudents>['studentsMap']; name: string; lectioName: string; contextCardId: string; you: boolean;
}) {
  const { t } = useTranslation();
  const scheduleUrl = getPersonScheduleUrlFromMessage(contextCardId, name, schoolId);
  const content = (
    <>
      <ChatAvatar name={name} lectioName={lectioName} contextCardId={contextCardId} schoolId={schoolId} studentsMap={studentsMap} size={28} />
      <span className="min-w-0 flex-1 truncate">{shortName(name)}</span>
      {you && <span className="text-base text-muted-foreground">{t('beskeder.thread.you')}</span>}
    </>
  );
  return scheduleUrl ? (
    <a href={scheduleUrl} title={t('beskeder.thread.viewSchedule', { name: shortName(name) })} className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-lg text-foreground no-underline hover:bg-muted">{content}</a>
  ) : (
    <div className="flex items-center gap-2.5 px-2.5 py-1.5 text-lg text-foreground">{content}</div>
  );
}

function MenuItem({ onClick, children, danger }: { onClick: () => void; children: preact.ComponentChildren; danger?: boolean }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-lg transition-colors hover:bg-muted', danger ? 'text-destructive hover:bg-destructive/10' : 'text-foreground')}
    >
      {children}
    </button>
  );
}

/**
 * A clean print view of the thread in a new window (Lectio's print is a script
 * command, not a link). Bodies go through the same allowlist sanitizer as the
 * bubbles: the window shares lectio.dk's origin.
 */
function printMessages(subject: string, messages: ThreadMessage[]): void {
  const win = window.open('', '_blank', 'width=820,height=900');
  if (!win) return;
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  const body = messages.map((m) => `
    <article>
      <header><strong>${esc(m.senderName)}</strong><span>${esc(m.timestamp)}</span></header>
      ${m.title && m.title.replace(/^re:\s*/i, '') !== subject ? `<h3>${esc(m.title)}</h3>` : ''}
      <div>${sanitizeHtml(m.content)}</div>
    </article>`).join('');
  win.document.open();
  win.document.write(`<!doctype html><html lang="da"><head><meta charset="utf-8"><title>${esc(subject)}</title>
    <style>body{font:14px/1.5 system-ui,sans-serif;max-width:720px;margin:32px auto;padding:0 16px;color:oklch(0.2 0 0)}
    h1{font-size:20px;margin:0 0 16px}article{border-top:1px solid oklch(0.88 0 0);padding:12px 0}
    header{display:flex;justify-content:space-between;gap:12px;margin-bottom:4px}header span{color:oklch(0.5 0 0)}
    h3{font-size:14px;margin:4px 0}img{max-width:100%}</style></head>
    <body><h1>${esc(subject)}</h1>${body}</body></html>`);
  win.document.close();
  win.focus();
  win.setTimeout(() => win.print(), 200);
}
