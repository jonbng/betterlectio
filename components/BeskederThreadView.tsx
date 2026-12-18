import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from 'preact/hooks';
import { ArrowDown, ChevronDown, Loader2, Paperclip, Pin, PinOff, RefreshCw, SendHorizontal, X } from 'lucide-react';
import { WysiwygEditor } from '@/components/WysiwygEditor';
import { DraftRestoredNotice } from '@/components/DraftRestoredNotice';
import { Lightbox, type LightboxItem } from '@/components/Lightbox';
import { threadDraftContext, useReplyDraft } from '@/lib/use-message-drafts';
import {
  type BeskederThreadData,
  type ThreadMessage,
  shouldSkipSignature,
} from '@/lib/beskeder-thread-parser';
import {
  sendReplyViaIframe,
  refreshThreadViaIframe,
  uploadFileToLectio,
  attachFileViaIframe,
  removeAttachmentViaIframe,
  editReactionViaIframe,
  beginMessageEditViaIframe,
  saveMessageEditViaIframe,
  type MessageEditSession,
  type FormState,
  type SubmitError,
  type AttachedFile,
  type ReplyFormTargets,
} from '@/lib/beskeder-submit';
import { replyLanded, type WriteOutcome } from '@/lib/write-verify';
import {
  buildReactionBody,
  messageLocatorKey,
  resolveThreadReactions,
  type MessageLocator,
  type ParsedReactionCarrier,
  type ReactionEmoji,
} from '@/lib/message-reactions';
import { ensureNameIdCache, getPersonScheduleUrlFromMessage } from '@/lib/findskema-storage';
import { bbcodeToHtml } from '@/lib/bbcode-convert';
import { parseFoldersFromDOM } from '@/lib/beskeder-parser';
import {
  clockTime,
  dayLabelKind,
  groupChatMessages,
  runPosition,
  summarizeNames,
  threadIdFromUrl,
} from '@/lib/beskeder-chat';
import { goToFolder, startNewMessage } from '@/lib/beskeder-compose-nav';
import { LectioUploadError } from '@/lib/lectio-file-upload';
import { fetchUnreadCount, broadcastUnreadCount } from '@/lib/unread-messages';
import { getCachedProfile, getLoggedInUserId } from '@/lib/profile-cache';
import { pinsKey, togglePin, usePins } from '@/lib/beskeder-pins';
import { insertTemplateBody } from '@/lib/message-templates-schema';
import { TemplatesMenu, focusEditableEnd } from '@/components/beskeder/TemplatesMenu';
import { cn } from '@/lib/utils';
import { getDisplayNameFromLookupId, useSchoolStudents } from '@/lib/supabase/student-lookup';
import { formatMonth, formatWeekdayCapitalized, useTranslation } from '@/lib/i18n';
import { keyEventRoot } from '@/lib/key-events';
import { BackToListBar, ChatShell } from '@/components/beskeder/ChatShell';
import { ChatAvatar, AvatarStack } from '@/components/beskeder/ChatAvatar';
import { FolderRail, findSelected } from '@/components/beskeder/FolderNav';
import { ThreadListPane } from '@/components/beskeder/ThreadList';
import { MessageBubble, PendingBubble } from '@/components/beskeder/ChatMessage';
import { recallThreadList } from '@/components/beskeder/snapshot';

/** Extract short display name: "Anna Marie Testesen(k) (1x 17)" → "Anna Testesen" */
function shortName(fullName: string): string {
  const clean = fullName.replace(/\([^)]*\)/g, '').trim();
  const parts = clean.split(/\s+/);
  if (parts.length <= 2) return clean;
  return `${parts[0]} ${parts[parts.length - 1]}`;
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
    <div className="my-5 flex items-center gap-3 text-base font-medium text-muted-foreground first:mt-1" role="separator">
      <span className="h-px flex-1 bg-border" />
      <span>{label}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/** "Anna, Mikkel og Lene" / "Anna, Mikkel og 4 andre". */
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

interface Participant {
  key: string;
  name: string;
  lectioName: string;
  contextCardId: string;
  own: boolean;
  scheduleUrl: string | null;
}

// ── Main Component ────────────────────────────────────────────────────

interface BeskederThreadViewProps {
  data: BeskederThreadData;
  schoolId: string;
}

function formatSubmitErrorForRetry(err: SubmitError, t: ReturnType<typeof useTranslation>['t']): string {
  if (err.kind === 'session_expired') return t('beskeder.errors.sessionExpired');
  if (err.kind === 'timeout') return t('beskeder.errors.replyTimeout');
  return t('beskeder.errors.replyFailed');
}

const TERMINAL_BETTERLECTIO_SIGNATURE = /(\n\n\[url=https:\/\/betterlectio\.dk\/download\]Sendt med BetterLectio\[\/url\])\s*$/i;

function splitEditableSignature(body: string): { body: string; signature: string } {
  const match = body.match(TERMINAL_BETTERLECTIO_SIGNATURE);
  if (!match || match.index === undefined) return { body, signature: '' };
  return { body: body.slice(0, match.index), signature: match[1] };
}

export function BeskederThreadView({ data, schoolId }: BeskederThreadViewProps) {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<ThreadMessage[]>(data.messages);
  const [recipients, setRecipients] = useState(data.recipients);
  const [replyBody, setReplyBody] = useState('');
  const [replyTitle, setReplyTitle] = useState(data.replyForm?.currentTitle || '');
  const [sending, setSending] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [uploadingFileName, setUploadingFileName] = useState<string | null>(null);
  const [removingIndex, setRemovingIndex] = useState<number | null>(null);
  const [pendingReaction, setPendingReaction] = useState<{
    targetKey: string;
    emoji: ReactionEmoji | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [lightboxItem, setLightboxItem] = useState<LightboxItem | null>(null);
  const [relativeTimeNow, setRelativeTimeNow] = useState(() => new Date());
  const [editing, setEditing] = useState<{
    target: string;
    session: MessageEditSession | null;
    title: string;
    body: string;
    signature: string;
    originalTitle: string;
    originalBody: string;
    loading: boolean;
    saving: boolean;
  } | null>(null);
  const [formState, setFormState] = useState<FormState>({
    tokens: data.formTokens,
    action: data.formAction,
  });
  const { studentsMap } = useSchoolStudents(schoolId);
  // Reply form postback targets — tracked in state because ASP.NET ctl indices
  // shift after each send (new row added to the messages table).
  const [replyTargets, setReplyTargets] = useState<ReplyFormTargets | null>(() => {
    if (!data.replyForm) return null;
    const rf = data.replyForm;
    return {
      sendPostbackTarget: rf.sendPostbackTarget,
      titleFieldName: rf.titleInputId?.replace(/_/g, '$') || '',
      bodyFieldName: rf.bodyTextareaId?.replace(/_/g, '$') || '',
      attachPostbackTarget: rf.attachPostbackTarget,
      attachDocIdFieldName: rf.attachDocumentIdInput?.getAttribute('name') || '',
      currentTitle: rf.currentTitle,
      notifyFieldName: rf.notifyFieldName,
      notifyValue: rf.notifyValue,
    };
  });
  const [refreshing, setRefreshing] = useState(false);
  /**
   * Set when a reply may have been sent (timeout / unconfirmed response) and
   * Lectio could not be re-read. The next Send re-checks the thread first
   * instead of blindly posting a duplicate.
   */
  const pendingReplyCheckRef = useRef<{ body: string; before: ThreadMessage[]; rechecked: boolean } | null>(null);
  // Draft autosave (survives session-expiry reloads); a restored "maybe sent"
  // draft re-arms the pending check above.
  const replyDraft = useReplyDraft({
    context: useMemo(() => threadDraftContext(data.threadSubject), [data.threadSubject]),
    body: replyBody,
    enabled: !!replyTargets,
    messages,
    onRestore: (body, pending) => {
      setReplyBody(body);
      setEditorKey((k) => k + 1);
      pendingReplyCheckRef.current = pending
        ? { body: pending.body, before: messages.slice(0, pending.beforeCount), rechecked: false }
        : null;
    },
  });
  const { clear: clearReplyDraft, markReplyMaybeSent } = replyDraft;
  const scrollToLatestRef = useRef<(smooth?: boolean) => void>(() => {});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const notifyRef = useRef<HTMLDivElement>(null);
  const pollTimeoutRef = useRef<number | null>(null);
  const refreshInFlightRef = useRef(false);
  const resolvedThread = useMemo(() => resolveThreadReactions(messages), [messages]);

  useEffect(() => {
    if (!messages.some((message) => message.editedAt)) return;
    setRelativeTimeNow(new Date());
    const timer = window.setInterval(() => setRelativeTimeNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, [messages]);

  // Move native notify dropdown into our reply footer
  useEffect(() => {
    if (notifyRef.current && data.replyForm?.notifyDropdownEl) {
      notifyRef.current.appendChild(data.replyForm.notifyDropdownEl);
    }
  }, []);

  useEffect(() => {
    const select = notifyRef.current?.querySelector('select');
    if (select && replyTargets?.notifyFieldName) select.name = replyTargets.notifyFieldName;
  }, [replyTargets?.notifyFieldName]);

  useEffect(() => {
    void ensureNameIdCache(schoolId);
  }, [schoolId]);

  useEffect(() => {
    let cancelled = false;

    fetchUnreadCount(schoolId).then((count) => {
      if (!cancelled) broadcastUnreadCount(schoolId, count);
    });

    return () => {
      cancelled = true;
    };
  }, [schoolId]);

  const performRefresh = useCallback(async (opts?: { manual?: boolean }) => {
    if (refreshInFlightRef.current) {
      console.debug('[BetterLectio] refresh skipped — already in flight', { manual: !!opts?.manual });
      return;
    }
    refreshInFlightRef.current = true;
    if (opts?.manual) setRefreshing(true);
    const startedAt = performance.now();
    console.debug('[BetterLectio] refresh start', { manual: !!opts?.manual, currentMessages: messages.length });
    try {
      const result = await refreshThreadViaIframe(formState, data.threadSubject);
      const ms = Math.round(performance.now() - startedAt);
      if (result.success) {
        const before = messages.length;
        const after = result.data.messages.length;
        console.debug('[BetterLectio] refresh ok', {
          ms,
          before,
          after,
          delta: after - before,
        });
        setFormState(result.formState);
        setMessages(result.data.messages);
        setRecipients(result.data.recipients);
        if (result.data.replyFormTargets) {
          const notifyValue = notifyRef.current?.querySelector('select')?.value;
          setReplyTargets({
            ...result.data.replyFormTargets,
            notifyValue: notifyValue || result.data.replyFormTargets.notifyValue,
          });
          setReplyTitle((current) =>
            current.trim() ? current : result.data.replyFormTargets?.currentTitle || current,
          );
        }
      } else {
        console.warn('[BetterLectio] refresh failed', { ms, error: result.error });
      }
    } catch (err) {
      console.error('[BetterLectio] refresh threw', err);
    } finally {
      refreshInFlightRef.current = false;
      if (opts?.manual) setRefreshing(false);
    }
  }, [formState, messages.length]);

  useEffect(() => {
    let cancelled = false;

    const clearPollTimeout = () => {
      if (pollTimeoutRef.current !== null) {
        window.clearTimeout(pollTimeoutRef.current);
        pollTimeoutRef.current = null;
      }
    };

    const isBusyComposing = () =>
      sending
      || !!uploadingFileName
      || removingIndex !== null
      || !!pendingReaction
      || !!editing
      || !!replyBody.trim()
      || attachedFiles.length > 0;

    const scheduleNextPoll = () => {
      if (cancelled) return;
      pollTimeoutRef.current = window.setTimeout(async () => {
        if (cancelled) return;
        if (document.visibilityState !== 'visible' || isBusyComposing()) {
          scheduleNextPoll();
          return;
        }
        await performRefresh();
        if (!cancelled) scheduleNextPoll();
      }, 7500);
    };

    const handleVisibility = () => {
      if (cancelled) return;
      if (document.visibilityState !== 'visible' || isBusyComposing()) return;
      clearPollTimeout();
      void performRefresh().finally(() => {
        if (!cancelled) scheduleNextPoll();
      });
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleVisibility);

    scheduleNextPoll();
    return () => {
      cancelled = true;
      clearPollTimeout();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleVisibility);
    };
  }, [performRefresh, sending, uploadingFileName, removingIndex, pendingReaction, editing, replyBody, attachedFiles.length]);

  const handleFileSelect = useCallback((e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file || pendingReaction) return;
    input.value = '';

    if (!replyTargets?.attachPostbackTarget || !replyTargets?.attachDocIdFieldName) return;

    setUploadingFileName(file.name);
    setError(null);

    // Upload file, then attach via iframe (no reload)
    uploadFileToLectio(file, schoolId)
      .then((serializedId) =>
        attachFileViaIframe(formState, serializedId, replyTargets.attachPostbackTarget, replyTargets.attachDocIdFieldName),
      )
      .then((result) => {
        if (result.success) {
          setFormState(result.formState);
          setAttachedFiles(result.data.attachments);
          setUploadingFileName(null);
        } else {
          throw new Error(result.error.kind);
        }
      })
      .catch((err) => {
        console.error('[BetterLectio] File upload failed:', err);
        setUploadingFileName(null);
        setError(
          err instanceof LectioUploadError && err.code === 'session_expired'
            ? t('beskeder.errors.sessionExpired')
            : t('beskeder.errors.fileUpload'),
        );
      });
  }, [replyTargets, schoolId, formState, pendingReaction, t]);

  const handleRemoveFile = useCallback((file: AttachedFile, index: number) => {
    if (removingIndex !== null || pendingReaction) return;
    setRemovingIndex(index);
    setError(null);

    removeAttachmentViaIframe(formState, file.deleteTarget, file.deleteArgument)
      .then((result) => {
        if (result.success) {
          setFormState(result.formState);
          setAttachedFiles(result.data.attachments);
        } else {
          setError(t('beskeder.errors.removeAttachment'));
        }
        setRemovingIndex(null);
      });
  }, [formState, removingIndex, pendingReaction, t]);

  /**
   * "May have been sent": re-open the thread straight from Lectio and look for
   * the reply. Applies the fresh thread state (and its new ViewState) whenever
   * Lectio could be read, so a resend uses valid tokens.
   */
  const verifyReplyLanded = useCallback(async (
    body: string,
    before: ThreadMessage[],
  ): Promise<{ outcome: WriteOutcome; formState?: FormState; targets?: ReplyFormTargets | null }> => {
    const result = await refreshThreadViaIframe(formState, data.threadSubject);
    if (!result.success) return { outcome: 'unknown' };
    setFormState(result.formState);
    setMessages(result.data.messages);
    setRecipients(result.data.recipients);
    let targets: ReplyFormTargets | null = null;
    if (result.data.replyFormTargets) {
      const notifyValue = notifyRef.current?.querySelector('select')?.value;
      targets = {
        ...result.data.replyFormTargets,
        notifyValue: notifyValue || result.data.replyFormTargets.notifyValue,
      };
      setReplyTargets(targets);
    }
    return {
      outcome: replyLanded(before, result.data.messages, body) ? 'landed' : 'not_landed',
      formState: result.formState,
      targets,
    };
  }, [formState, data.threadSubject]);

  const finishReplySent = useCallback(() => {
    pendingReplyCheckRef.current = null;
    void clearReplyDraft();
    setReplyBody('');
    setAttachedFiles([]);
    setEditorKey(k => k + 1);
    setSending(false);
    requestAnimationFrame(() => scrollToLatestRef.current(true));
  }, [clearReplyDraft]);

  const handleSend = useCallback(async () => {
    if (!replyTargets || !replyBody.trim() || sending || pendingReaction) return;
    setSending(true);
    setError(null);

    const body = replyBody;
    let before = messages;
    let sendState = formState;
    let targets: ReplyFormTargets = replyTargets;

    // A previous attempt may have landed: look before re-sending.
    const pending = pendingReplyCheckRef.current;
    if (pending) {
      const check = await verifyReplyLanded(pending.body, pending.before);
      if (check.outcome === 'landed') {
        finishReplySent();
        return;
      }
      if (check.outcome === 'unknown' && !pending.rechecked) {
        pending.rechecked = true;
        setSending(false);
        setError(t('beskeder.errors.replyMaybeSent'));
        return;
      }
      // Confirmed absent (send with the fresh thread state), or the user
      // insisted twice after Lectio stayed unreachable.
      pendingReplyCheckRef.current = null;
      if (check.formState) sendState = check.formState;
      if (check.targets) targets = check.targets;
      before = pending.before;
    }

    const skipSig = shouldSkipSignature();
    const notifySelect = notifyRef.current?.querySelector('select');
    const notifyFieldName = notifySelect?.name || targets.notifyFieldName;
    const notifyValue = notifySelect?.value || targets.notifyValue;

    const result = await sendReplyViaIframe(
      sendState,
      targets.sendPostbackTarget,
      targets.titleFieldName,
      targets.bodyFieldName,
      replyTitle,
      body,
      skipSig,
      notifyFieldName,
      notifyValue,
    );

    // Lectio answered with a thread page that shows the new reply: confirmed.
    if (result.success && replyLanded(before, result.data.messages, body)) {
      setFormState(result.formState);
      setMessages(result.data.messages);
      // Update reply form targets — ASP.NET ctl indices shift after adding a row
      if (result.data.replyFormTargets) {
        setReplyTargets({
          ...result.data.replyFormTargets,
          notifyValue,
        });
        setReplyTitle(result.data.replyFormTargets.currentTitle);
      }
      finishReplySent();
      return;
    }

    if (!result.success && result.error.kind !== 'timeout') {
      setSending(false);
      setError(formatSubmitErrorForRetry(result.error, t));
      return;
    }

    // Timed out, or Lectio answered without the reply: it may have been sent.
    // Never re-send blindly — re-read the thread and look for it first.
    const { outcome } = await verifyReplyLanded(body, before);
    if (outcome === 'landed') {
      finishReplySent();
      return;
    }
    setSending(false);
    if (outcome === 'not_landed') {
      setError(t('beskeder.errors.replyNotSent'));
    } else {
      pendingReplyCheckRef.current = { body, before, rechecked: false };
      markReplyMaybeSent(before.length);
      setError(t('beskeder.errors.replyMaybeSent'));
    }
  }, [replyTargets, replyBody, replyTitle, sending, pendingReaction, formState, messages, verifyReplyLanded, finishReplySent, markReplyMaybeSent, t]);

  const handleReaction = useCallback(async (
    locator: MessageLocator,
    emoji: ReactionEmoji,
    ownReaction: ReactionEmoji | null,
    ownCarrier: ParsedReactionCarrier<ThreadMessage> | null,
  ) => {
    if (!replyTargets || pendingReaction || sending || uploadingFileName || removingIndex !== null) return;
    if (attachedFiles.length > 0) {
      setError(t('beskeder.errors.reactionAttachments'));
      return;
    }

    const nextEmoji = ownReaction === emoji ? null : emoji;
    const envelope = nextEmoji === null
      ? { v: 1 as const, op: 'clear' as const, emoji: null, target: locator }
      : { v: 1 as const, op: 'set' as const, emoji: nextEmoji, target: locator };
    const body = buildReactionBody(envelope, !shouldSkipSignature());
    const targetKey = messageLocatorKey(locator);
    const notifySelect = notifyRef.current?.querySelector('select');
    const notifyFieldName = notifySelect?.name || replyTargets.notifyFieldName;
    const notifyValue = notifySelect?.value || replyTargets.notifyValue;
    setPendingReaction({ targetKey, emoji: nextEmoji });
    setError(null);

    if (ownCarrier && !ownCarrier.message.editPostbackTarget) {
      setPendingReaction(null);
      setError(t('beskeder.errors.reactionEditUnavailable'));
      return;
    }

    const result = ownCarrier
      ? await editReactionViaIframe(
        formState,
        ownCarrier.message.editPostbackTarget,
        body,
      )
      : await sendReplyViaIframe(
        formState,
        replyTargets.sendPostbackTarget,
        replyTargets.titleFieldName,
        replyTargets.bodyFieldName,
        replyTitle,
        body,
        true,
        notifyFieldName,
        notifyValue,
      );

    if (result.success) {
      setFormState(result.formState);
      setMessages(result.data.messages);
      setRecipients(result.data.recipients);
      if (result.data.replyFormTargets) {
        setReplyTargets({
          ...result.data.replyFormTargets,
          notifyValue,
        });
      }
      setPendingReaction(null);
      return;
    }

    setPendingReaction(null);
    setError(t('beskeder.errors.reactionFailed'));
    // Never resubmit an ambiguous native write. Refresh first so a timed-out
    // initial send can be discovered and later updates edit that carrier.
    void performRefresh();
  }, [
    replyTargets,
    pendingReaction,
    sending,
    uploadingFileName,
    removingIndex,
    attachedFiles.length,
    formState,
    replyTitle,
    performRefresh,
    t,
  ]);

  const handleBeginEdit = useCallback(async (message: ThreadMessage) => {
    if (!message.editPostbackTarget || editing || sending || pendingReaction) return;
    setError(null);
    setEditing({
      target: message.editPostbackTarget,
      session: null,
      title: message.title,
      body: '',
      signature: '',
      originalTitle: message.title,
      originalBody: '',
      loading: true,
      saving: false,
    });
    const result = await beginMessageEditViaIframe(formState, message.editPostbackTarget);
    if (!result.success) {
      setEditing(null);
      setError(t('beskeder.errors.editOpenFailed'));
      return;
    }
    const editable = splitEditableSignature(result.data.currentBody);
    setEditing({
      target: message.editPostbackTarget,
      session: result.data,
      title: result.data.currentTitle,
      body: editable.body,
      signature: editable.signature,
      originalTitle: result.data.currentTitle,
      originalBody: editable.body,
      loading: false,
      saving: false,
    });
  }, [editing, sending, pendingReaction, formState, t]);

  const handleSaveEdit = useCallback(async () => {
    if (!editing?.session || editing.saving || editing.body.length + editing.signature.length > 100000 || editing.title.length > 100) return;
    setEditing((current) => current ? { ...current, saving: true } : current);
    setError(null);
    const result = await saveMessageEditViaIframe(
      editing.session,
      editing.title,
      `${editing.body}${editing.signature}`,
    );
    if (!result.success) {
      setEditing((current) => current ? { ...current, saving: false } : current);
      setError(t('beskeder.errors.editSaveFailed'));
      return;
    }
    setFormState(result.formState);
    setMessages(result.data.messages);
    setRecipients(result.data.recipients);
    if (result.data.replyFormTargets) setReplyTargets(result.data.replyFormTargets);
    setEditing(null);
  }, [editing, t]);

  const handleCancelEdit = useCallback(() => {
    if (!editing) return;
    const dirty = editing.title !== editing.originalTitle || editing.body !== editing.originalBody;
    if (dirty && !window.confirm(t('beskeder.thread.discardEdit'))) return;
    setEditing(null);
    void performRefresh();
  }, [editing, performRefresh, t]);


  // ── Participants ─────────────────────────────────────────────────────
  const participants = useMemo<Participant[]>(() => {
    const seen = new Map<string, Participant>();
    const add = (lectioName: string, contextCardId: string, own: boolean) => {
      const key = contextCardId || lectioName.replace(/\s*\([^)]*\)/g, '').trim().toLowerCase();
      if (!key || seen.has(key)) return;
      const name = getDisplayNameFromLookupId(studentsMap, contextCardId, lectioName);
      seen.set(key, {
        key,
        name,
        lectioName,
        contextCardId,
        own,
        scheduleUrl: getPersonScheduleUrlFromMessage(contextCardId, name, schoolId),
      });
    };
    for (const m of messages) add(m.senderName, m.senderContextCardId, m.isOwnMessage);
    for (const r of recipients) add(r.name, r.contextCardId, isOwnPerson(r.name, r.contextCardId));
    return Array.from(seen.values());
  }, [messages, recipients, studentsMap, schoolId]);
  const others = participants.filter((p) => !p.own);
  const multiParty = others.length > 1;
  const nameList = useNameList();
  const toNames = recipients
    .filter((r) => !isOwnPerson(r.name, r.contextCardId))
    .map((r) => shortName(getDisplayNameFromLookupId(studentsMap, r.contextCardId, r.name)));
  const [participantsOpen, setParticipantsOpen] = useState(false);
  const participantsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!participantsOpen) return;
    const close = (e: PointerEvent) => { if (!participantsRef.current?.contains(e.target as Node)) setParticipantsOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setParticipantsOpen(false); };
    document.addEventListener('pointerdown', close);
    keyEventRoot().addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', close);
      keyEventRoot().removeEventListener('keydown', esc);
    };
  }, [participantsOpen]);

  // ── Log: grouping, pinned scrolling, "new messages" pill ─────────────
  const items = useMemo(() => groupChatMessages(resolvedThread.messages, (entry) => ({
    date: entry.message.date,
    senderKey: entry.message.senderContextCardId || entry.message.senderName,
    own: entry.message.isOwnMessage,
  })), [resolvedThread]);

  const logRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const lastCountRef = useRef(resolvedThread.messages.length);
  const [newCount, setNewCount] = useState(0);
  const [showJump, setShowJump] = useState(false);

  const scrollToLatest = useCallback((smooth = false) => {
    const el = logRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    pinnedRef.current = true;
    setNewCount(0);
    setShowJump(false);
  }, []);
  scrollToLatestRef.current = scrollToLatest;

  useLayoutEffect(() => {
    const el = logRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const keepPinned = () => { if (pinnedRef.current) el.scrollTop = el.scrollHeight; };
    el.addEventListener('load', keepPinned, true);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(keepPinned) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener('load', keepPinned, true);
      ro?.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const el = logRef.current;
    const count = resolvedThread.messages.length;
    const delta = count - lastCountRef.current;
    lastCountRef.current = count;
    if (!el) return;
    if (pinnedRef.current) el.scrollTop = el.scrollHeight;
    else if (delta > 0) setNewCount((n) => n + delta);
  }, [resolvedThread.messages.length, sending]);

  const onLogScroll = () => {
    const el = logRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
    pinnedRef.current = nearBottom;
    setShowJump(!nearBottom);
    if (nearBottom) setNewCount(0);
  };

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

  // ── List pane (snapshot of the last list this tab showed) ────────────
  const [activeThreadId] = useState(() => threadIdFromUrl(window.location.href));
  const [snapshot] = useState(() => recallThreadList(schoolId, activeThreadId));
  const [pageFolders] = useState(() => parseFoldersFromDOM());
  const folders = pageFolders.length ? pageFolders : snapshot?.folders ?? [];
  const backFolderId = findSelected(snapshot?.folders ?? [])?.id || '-70';
  const compose = useCallback(() => startNewMessage(schoolId, 'thread'), [schoolId]);
  const composeFromRail = useCallback(() => startNewMessage(schoolId, 'rail'), [schoolId]);
  // This page's form posts back to the thread itself: switch folders with a GET.
  const selectFolder = useCallback((folderId: string) => goToFolder(schoolId, folderId), [schoolId]);
  const pinKey = useMemo(() => pinsKey(schoolId, getLoggedInUserId() || getCachedProfile()?.studentId), [schoolId]);
  const pins = usePins(pinKey);
  const isPinned = !!activeThreadId && pins.some((pin) => pin.id === activeThreadId);
  const replyBodyRef = useRef(replyBody);
  replyBodyRef.current = replyBody;
  const insertTemplate = useCallback((template: { body: string }) => {
    setReplyBody((current) => insertTemplateBody(current, template));
    setEditorKey((key) => key + 1);
    requestAnimationFrame(() => focusEditableEnd(composerRef.current));
  }, []);

  const pendingHtml = useMemo(() => (sending && replyBody.trim() ? bbcodeToHtml(replyBody) : ''), [sending, replyBody]);
  const canSend = !!replyBody.trim() && !sending && !uploadingFileName && removingIndex === null && !pendingReaction;
  const header = (
    <header className="flex h-16 shrink-0 items-center gap-3 border-b border-border px-3 @min-[640px]:px-4">
      <AvatarStack
        people={(others.length ? others : participants).map((p) => ({ name: p.name, lectioName: p.lectioName, contextCardId: p.contextCardId }))}
        schoolId={schoolId}
        studentsMap={studentsMap}
        size={30}
      />
      <div className="relative min-w-0 flex-1" ref={participantsRef}>
        <h2 className="truncate text-xl font-semibold leading-tight tracking-[-0.01em] text-foreground">{data.threadSubject}</h2>
        <button
          type="button"
          aria-expanded={participantsOpen}
          onClick={() => setParticipantsOpen((v) => !v)}
          title={t('beskeder.chat.showParticipants')}
          className="flex max-w-full items-center gap-1 text-base text-muted-foreground transition-colors hover:text-foreground"
        >
          <span className="truncate">
            {toNames.length ? t('beskeder.chat.to', { names: nameList(toNames) }) : t('beskeder.chat.onlyYou')}
          </span>
          <ChevronDown size={13} className={cn('shrink-0 transition-transform', participantsOpen && 'rotate-180')} />
        </button>
        {participantsOpen && (
          <div className="absolute left-0 top-[calc(100%+8px)] z-40 max-h-80 w-72 overflow-y-auto rounded-xl border border-border bg-popover p-1.5 shadow-[0_10px_32px_oklch(0_0_0/0.14)]">
            <div className="px-2.5 pb-1 pt-1.5 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
              {t('beskeder.chat.participants')} · {participants.length}
            </div>
            {participants.map((p) => {
              const content = (
                <>
                  <ChatAvatar name={p.name} lectioName={p.lectioName} contextCardId={p.contextCardId} schoolId={schoolId} studentsMap={studentsMap} size={28} />
                  <span className="min-w-0 flex-1 truncate">{shortName(p.name)}</span>
                  {p.own && <span className="text-base text-muted-foreground">{t('beskeder.thread.you')}</span>}
                </>
              );
              return p.scheduleUrl ? (
                <a key={p.key} href={p.scheduleUrl} title={t('beskeder.thread.viewSchedule', { name: shortName(p.name) })} className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-lg text-foreground no-underline hover:bg-muted">
                  {content}
                </a>
              ) : (
                <div key={p.key} className="flex items-center gap-2.5 px-2.5 py-1.5 text-lg text-foreground">{content}</div>
              );
            })}
          </div>
        )}
      </div>
      <span className="hidden text-base tabular-nums text-muted-foreground @min-[900px]:inline">
        {resolvedThread.messages.length} {resolvedThread.messages.length === 1 ? t('beskeder.thread.message') : t('beskeder.thread.messages')}
      </span>
      {activeThreadId && (
        <button
          type="button"
          onClick={() => togglePin(pinKey, { id: activeThreadId, subject: data.threadSubject })}
          aria-pressed={isPinned}
          title={isPinned ? t('beskeder.pins.unpin') : t('beskeder.pins.pin')}
          aria-label={isPinned ? t('beskeder.pins.unpin') : t('beskeder.pins.pin')}
          className={cn(
            'inline-flex size-10 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-muted',
            isPinned ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {isPinned ? <PinOff size={16} /> : <Pin size={16} />}
        </button>
      )}
      <button
        type="button"
        onClick={() => { void performRefresh({ manual: true }); }}
        disabled={refreshing || !!pendingReaction}
        title={t('beskeder.thread.refreshTitle')}
        aria-label={t('beskeder.thread.refreshTitle')}
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
      >
        <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
      </button>
    </header>
  );

  const log = (
    <div className="relative min-h-0 flex-1">
      <div
        ref={logRef}
        onScroll={onLogScroll}
        className="h-full overflow-y-auto px-3 pb-4 pt-2 @min-[640px]:px-5"
        role="log"
        aria-live="polite"
      >
        <div className="mx-auto flex max-w-[860px] flex-col">
          {items.map((item) => {
            if (item.type === 'day') return <DaySeparator key={item.key} date={item.date} />;
            const first = item.messages[0].message;
            const senderName = getDisplayNameFromLookupId(studentsMap, first.senderContextCardId, first.senderName);
            const scheduleUrl = item.own ? null : getPersonScheduleUrlFromMessage(first.senderContextCardId, senderName, schoolId);
            const bubbles = item.messages.map((entry, i) => (
              <MessageBubble
                key={`${entry.message.timestamp}-${entry.message.senderContextCardId}-${entry.locatorKey ?? i}`}
                message={entry.message}
                own={item.own}
                position={runPosition(i, item.messages.length)}
                threadSubject={data.threadSubject}
                now={relativeTimeNow}
                onOpenAttachment={setLightboxItem}
                locator={entry.locator}
                reactionGroups={entry.reactions}
                ownReaction={entry.ownEmoji}
                ownCarrier={entry.ownCarrier}
                canReact={!!replyTargets
                  && !!entry.locator
                  && !pendingReaction
                  && !sending
                  && !uploadingFileName
                  && removingIndex === null
                  && attachedFiles.length === 0}
                reactionPending={pendingReaction?.targetKey === entry.locatorKey}
                pendingEmoji={pendingReaction?.targetKey === entry.locatorKey ? pendingReaction.emoji : undefined}
                onReact={handleReaction}
                editState={editing?.target === entry.message.editPostbackTarget ? editing : null}
                editingDisabled={!!editing || !!pendingReaction || sending || !!uploadingFileName || removingIndex !== null}
                editError={editing?.target === entry.message.editPostbackTarget ? error : null}
                onBeginEdit={handleBeginEdit}
                onEditChange={(change) => setEditing((current) => current ? { ...current, ...change } : current)}
                onSaveEdit={handleSaveEdit}
                onCancelEdit={handleCancelEdit}
              />
            ));
            const time = item.date ? clockTime(item.date) : first.timestamp;
            if (item.own) {
              return (
                <div key={item.key} className="mt-3 flex flex-col items-end gap-[3px]">
                  <span className="px-2 text-sm tabular-nums text-muted-foreground">{time}</span>
                  {bubbles}
                </div>
              );
            }
            return (
              <div key={item.key} className="mt-3 flex items-end gap-2">
                <div className="mb-0.5 w-8 shrink-0">
                  <ChatAvatar name={senderName} lectioName={first.senderName} contextCardId={first.senderContextCardId} schoolId={schoolId} studentsMap={studentsMap} size={30} />
                </div>
                <div className="flex min-w-0 flex-1 flex-col items-start gap-[3px]">
                  <span className="flex items-baseline gap-1.5 px-2 text-sm text-muted-foreground">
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
          className="absolute bottom-3 left-1/2 z-20 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-card px-3.5 py-1.5 text-base font-semibold text-foreground shadow-[0_6px_20px_oklch(0_0_0/0.14)] transition-transform hover:-translate-y-px animate-[thread-msg-in_0.18s_ease-out_both]"
        >
          <ArrowDown size={14} />
          {newCount > 0
            ? (newCount === 1 ? t('beskeder.chat.newMessagesOne') : t('beskeder.chat.newMessagesMany', { count: newCount }))
            : t('beskeder.chat.jumpLatest')}
        </button>
      )}
    </div>
  );

  const composer = replyTargets ? (
    <div ref={composerRef} className="shrink-0 border-t border-border bg-card px-3 pb-3 pt-2.5 @min-[640px]:px-5">
      <div className="mx-auto max-w-[860px]">
        {editing && (
          <div className="mb-2 rounded-lg bg-muted px-3 py-2 text-base text-muted-foreground">{t('beskeder.chat.editingNotice')}</div>
        )}
        <div className={cn(editing && 'hidden')}>
          <DraftRestoredNotice draft={replyDraft} className="mb-2" />
          {error && (
            <div className="mb-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-base text-destructive" role="alert">{error}</div>
          )}
          {attachedFiles.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {attachedFiles.map((file, i) => (
                <span key={`${file.deleteArgument}-${i}`} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 py-1 pl-2.5 pr-1 text-base text-foreground">
                  {removingIndex === i ? <Loader2 size={12} className="animate-spin" /> : <Paperclip size={12} />}
                  <span className="max-w-56 truncate">{file.name}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveFile(file, i)}
                    disabled={removingIndex !== null}
                    title={t('beskeder.thread.removeAttachmentTitle')}
                    aria-label={t('beskeder.thread.removeAttachmentTitle')}
                    className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-card hover:text-foreground"
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div
            className={cn(
              'overflow-hidden rounded-2xl border border-border bg-background transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20',
              sending && 'pointer-events-none',
            )}
            aria-busy={sending}
          >
            <WysiwygEditor
              key={pendingHtml ? 'sending' : editorKey}
              initialBBCode={pendingHtml ? '' : replyBody}
              placeholder={t('beskeder.thread.replyPlaceholder')}
              onBBCodeChange={(bbcode) => setReplyBody(bbcode)}
              onSubmit={handleSend}
              className="rounded-none border-0 bg-transparent shadow-none focus-within:border-0 focus-within:ring-0"
              editableClassName="min-h-11 max-h-[min(40vh,18rem)] px-3.5 py-2.5 text-xl"
            />
            <div className="flex items-center gap-1.5 px-2 pb-2">
              <TemplatesMenu
                placement="up"
                getBody={() => replyBodyRef.current}
                hasBody={!!replyBody.trim()}
                onInsert={insertTemplate}
                disabled={!!pendingReaction || sending || !!editing}
              />
              {replyTargets.attachPostbackTarget && (
                <>
                  <input ref={fileInputRef} type="file" className="sr-only" onChange={handleFileSelect} tabIndex={-1} />
                  {uploadingFileName ? (
                    <span className="inline-flex min-w-0 items-center gap-1.5 px-1.5 text-base text-muted-foreground">
                      <Loader2 size={14} className="shrink-0 animate-spin" />
                      <span className="truncate">{t('beskeder.thread.uploading', { fileName: uploadingFileName })}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      title={t('beskeder.thread.attachFile')}
                      aria-label={t('beskeder.thread.attachFile')}
                      disabled={!!pendingReaction || sending || removingIndex !== null}
                      className="inline-flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                    >
                      <Paperclip size={17} />
                    </button>
                  )}
                </>
              )}
              <div
                ref={notifyRef}
                className="min-w-0 empty:hidden [&_select]:h-8 [&_select]:max-w-48 [&_select]:rounded-full [&_select]:border [&_select]:border-border [&_select]:bg-card [&_select]:px-2.5 [&_select]:text-base [&_select]:text-muted-foreground [&_select]:outline-none [&_select]:focus:border-ring"
              />
              <span className="ml-auto hidden text-sm text-muted-foreground @min-[640px]:inline [@media(hover:none)]:hidden">
                {t('beskeder.thread.keyboardHint')}
              </span>
              <button
                type="button"
                onClick={handleSend}
                disabled={!canSend}
                title={t('beskeder.chat.sendShortcut')}
                aria-label={t('beskeder.thread.send')}
                className={cn(
                  'ml-auto inline-flex size-9 shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 active:scale-95 @min-[640px]:ml-1',
                  canSend ? 'bg-primary text-primary-foreground hover:opacity-90' : 'bg-muted text-muted-foreground',
                )}
              >
                {sending ? <Loader2 size={16} className="animate-spin" /> : <SendHorizontal size={16} />}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  ) : (
    <div className="shrink-0 border-t border-border px-4 py-3 text-center text-base text-muted-foreground">
      {error || t('beskeder.chat.repliesDisabled')}
    </div>
  );

  return (
    <>
      <ChatShell
        mode="thread"
        rail={<FolderRail folders={folders} onSelect={selectFolder} onCompose={composeFromRail} />}
        list={(
          <ThreadListPane
            schoolId={schoolId}
            threads={snapshot?.threads ?? []}
            studentsMap={studentsMap}
            folders={folders}
            currentFolderName={snapshot?.currentFolderName || t('beskeder.page.title')}
            onSelectFolder={selectFolder}
            onCompose={compose}
            activeThreadId={activeThreadId}
            snapshotMissing={!snapshot}
          />
        )}
        main={(
          <div className="flex min-h-0 flex-1 flex-col">
            <BackToListBar
              folderName={snapshot?.currentFolderName || ''}
              onBack={() => goToFolder(schoolId, backFolderId)}
              onCompose={compose}
              backLabel={t('beskeder.page.title')}
              composeLabel={t('beskeder.page.newMessage')}
            />
            {header}
            {log}
            {composer}
          </div>
        )}
      />
      <Lightbox item={lightboxItem} onClose={() => setLightboxItem(null)} />
    </>
  );
}
