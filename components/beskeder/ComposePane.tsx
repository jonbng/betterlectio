import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ExternalLink, FileText, Loader2, PenSquare, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import { WysiwygEditor } from '@/components/WysiwygEditor';
import { MOD } from '@/components/BBCodeToolbar';
import { DraftRestoredNotice } from '@/components/DraftRestoredNotice';
import { TemplatesMenu, focusEditableEnd } from '@/components/beskeder/TemplatesMenu';
import { insertTemplateBody, type MessageTemplate } from '@/lib/message-templates-schema';
import { useComposeDraft } from '@/lib/use-message-drafts';
import { shouldSkipSignature } from '@/lib/beskeder-thread-parser';
import { BETTERLECTIO_SIGNATURE, isEmptyMessageBody } from '@/lib/beskeder-submit';
import { fetchBeskederRecipientItems } from '@/lib/beskeder-recipients-cache';
import { addRecentRecipient, getRecentRecipients } from '@/lib/beskeder-compose-recents';
import { buildRecipientDirectory, foldDanish, isGroupKind, recipientKindOf, type RecipientOption } from '@/lib/beskeder-recipient-search';
import {
  deleteKladde,
  favoritesKey,
  getFavorites,
  kladderKey,
  newKladdeId,
  saveKladde,
  toggleFavorite,
  type Kladde,
  type SavedRecipient,
} from '@/lib/beskeder-local';
import { checkComposeForm, isComposeDoc } from '@/lib/beskeder-form';
import { readComposeView, type AttachmentView } from '@/lib/beskeder-views';
import { tabSendGate } from '@/lib/beskeder-outbox';
import {
  addRecipient,
  attachFile,
  recheckPending,
  removeAttachment,
  removeRecipient,
  sendNewMessage,
  type ComposeDraftFields,
  type RecipientRef,
  type WriteContext,
} from '@/lib/beskeder-writes';
import { trackFormUnexpected } from '@/lib/beskeder-telemetry';
import type { LoadedDoc } from '@/lib/beskeder-session';
import type { BeskederKills } from '@/lib/beskeder-killswitch';
import { useSchoolStudents } from '@/lib/supabase/student-lookup';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { BackToListBar } from './ChatShell';
import { PaneNotice, ConfirmDialog, LoadErrorState, SessionLostState, type NoticeAction } from './PaneNotice';
import { RecipientField, type RecipientChip } from './RecipientField';
import { AttachButton, AttachmentTray, DropOverlay, useAttachmentQueue, useFileDrop, type UploadOutcome } from './AttachmentTray';

/**
 * Compose footer in a narrow pane: Skabeloner and Vedhæft show only their
 * icon (with a hover/focus label) so Gem kladde and Send stay on one row.
 * The footer itself is the (named) container: a container on the pane root
 * would also answer the pane's unnamed `@min-[…]` queries.
 */
const NARROW_LABEL = 'hidden @min-[600px]/compose:inline';
const NARROW_TIP = '@min-[600px]/compose:hidden';

/** More resolved people than this (or any Hold/Gruppe) asks before sending. */
const LARGE_AUDIENCE = 30;

export interface ComposePaneProps {
  schoolId: string;
  studentId: string | null;
  loaded: LoadedDoc | null;
  loading: boolean;
  error: 'load' | 'session' | null;
  ctx: WriteContext;
  kills: BeskederKills;
  /** Opened from Kladder: recipients are re-added once the fresh compose page is here. */
  kladde: Kladde | null;
  folderName: string;
  onBack: () => void;
  onSent: (outcome: 'sent' | 'already_sent') => void;
  onRetry: () => void;
  /** "Log ind igen" after Lectio answered with its login page. */
  onLogIn?: () => void;
  onOpenInLectio: () => void;
}

export function ComposePane(props: ComposePaneProps) {
  const { t } = useTranslation();
  const { loaded, loading, error, onBack, onRetry, onOpenInLectio, onLogIn, folderName } = props;
  if (!loaded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <BackToListBar folderName={folderName} onBack={onBack} backLabel={t('beskeder.v3.back')} composeLabel={t('beskeder.page.newMessage')} />
        <ComposeHeader title={props.kladde ? t('beskeder.v3.kladdeTitle') : t('beskeder.compose.title')} onClose={onBack} />
        {loading || !error ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-lg text-muted-foreground" aria-busy="true">
            <Loader2 size={18} className="animate-spin" /> {t('beskeder.v3.loading')}
          </div>
        ) : error === 'session' ? (
          // Compose never loaded, so nothing was typed: no "din tekst er gemt".
          <SessionLostState body={t('beskeder.v3.loggedOutComposeBody')} onLogIn={onLogIn} onOpenInLectio={onOpenInLectio} openLabel={t('beskeder.v3.writeInLectio')} />
        ) : (
          <LoadErrorState title={t('beskeder.v3.composeErrorTitle')} body={t('beskeder.v3.listErrorBody')} onRetry={onRetry} onOpenInLectio={onOpenInLectio} openLabel={t('beskeder.v3.writeInLectio')} />
        )}
      </div>
    );
  }
  return <ComposeView {...props} loaded={loaded} />;
}

function ComposeHeader({ title, onClose }: { title: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <header className="flex h-16 shrink-0 items-center gap-3 border-b border-border px-3 @min-[640px]:px-4">
      <span className="inline-flex size-9 items-center justify-center rounded-full bg-primary/12 text-primary"><PenSquare size={17} /></span>
      <h1 className="min-w-0 flex-1 truncate text-xl font-semibold tracking-[-0.01em] text-foreground">{title}</h1>
      <button type="button" onClick={onClose} aria-label={t('beskeder.v3.close')} title={t('beskeder.v3.close')} className="inline-flex size-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground">
        <X size={18} />
      </button>
    </header>
  );
}

type ComposeNotice =
  | { kind: 'error'; text: string }
  | { kind: 'info'; text: string }
  | { kind: 'not_sure' }
  | { kind: 'unexpected' }
  | { kind: 'session' };

type Missing = 'recipient' | 'subject' | 'body' | null;

function ComposeView({
  schoolId, studentId, loaded, ctx, kills, kladde, folderName, onBack, onSent, onOpenInLectio, onLogIn,
}: ComposePaneProps & { loaded: LoadedDoc }) {
  const { t } = useTranslation();
  const { studentsMap } = useSchoolStudents(schoolId);
  const [doc, setDocState] = useState(loaded);
  const docRef = useRef(doc);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const setDoc = useCallback((next: LoadedDoc) => { docRef.current = next; setDocState(next); }, []);
  const runWrite = useCallback(<T,>(fn: (current: LoadedDoc) => Promise<T>): Promise<T> => {
    const run = chain.current.then(() => fn(docRef.current));
    chain.current = run.catch(() => undefined);
    return run;
  }, []);

  const initialView = useMemo(() => readComposeView(loaded.doc), [loaded]);
  const view = useMemo(() => readComposeView(doc.doc), [doc]);
  const formCheck = useMemo(() => checkComposeForm(loaded.doc, loaded.url, schoolId), [loaded, schoolId]);
  useEffect(() => { if (!formCheck.ok) trackFormUnexpected('compose', formCheck.missing); }, [formCheck]);

  const [subject, setSubject] = useState(kladde?.subject ?? initialView.subject);
  const [body, setBody] = useState(kladde?.body ?? initialView.body);
  const [noReply, setNoReply] = useState(initialView.noReply?.checked ?? false);
  const [editorKey, setEditorKey] = useState(0);
  const [notice, setNotice] = useState<ComposeNotice | null>(
    formCheck.ok ? (kladde?.hadAttachments ? { kind: 'info', text: t('beskeder.v3.reattachFiles') } : null) : { kind: 'unexpected' },
  );
  const [missing, setMissing] = useState<Missing>(null);
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [sendAnywayArmed, setSendAnywayArmed] = useState(false);
  const [confirmAudience, setConfirmAudience] = useState<string | null>(null);
  const [pending, setPending] = useState<SavedRecipient[]>([]);
  /** Rows with a removal queued or in flight (several can be queued; each is resolved by identity at run time). */
  const [removing, setRemoving] = useState<ReadonlySet<string>>(() => new Set());
  const [removingFiles, setRemovingFiles] = useState<ReadonlySet<string>>(() => new Set());
  const removingRef = useRef(new Set<string>());
  const removingFilesRef = useRef(new Set<string>());
  const [kladdeId] = useState(() => kladde?.id ?? newKladdeId());
  const subjectRef = useRef(subject);
  subjectRef.current = subject;
  const noReplyRef = useRef(noReply);
  noReplyRef.current = noReply;
  const editorSyncRef = useRef<(() => string) | null>(null);
  const recipientInputRef = useRef<HTMLInputElement>(null);
  const subjectInputRef = useRef<HTMLInputElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef(body);
  bodyRef.current = body;
  const currentBody = useCallback(() => editorSyncRef.current?.() ?? bodyRef.current, []);
  /** What the user typed, kept in every compose postback (refs: never stale in queued writes). */
  const draftFields = useCallback((): ComposeDraftFields => ({ subject: subjectRef.current, body: currentBody(), noReply: noReplyRef.current }), [currentBody]);

  const composeDraft = useComposeDraft({
    initialTitle: initialView.subject,
    initialBody: initialView.body,
    title: subject,
    body,
    onRestore: (nextTitle, nextBody) => {
      if (kladde) return; // a kladde the user opened wins over the autosave
      setSubject(nextTitle);
      setBody(nextBody);
      setEditorKey((k) => k + 1);
    },
  });
  const { clear: clearComposeDraft, markComposeMaybeSent } = composeDraft;

  // ── Recipient directory, favourites, recents ─────────────────────────
  const [directory, setDirectory] = useState<RecipientOption[]>([]);
  const [directoryState, setDirectoryState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    let cancelled = false;
    fetchBeskederRecipientItems(loaded.doc)
      .then((items) => {
        if (cancelled) return;
        setDirectory(buildRecipientDirectory(items));
        setDirectoryState(items.length ? 'ready' : 'error');
      })
      .catch(() => { if (!cancelled) setDirectoryState('error'); });
    return () => { cancelled = true; };
  }, [loaded]);
  const favKey = favoritesKey(schoolId, studentId);
  const [favorites, setFavorites] = useState(() => getFavorites(favKey));
  const recents = useMemo<SavedRecipient[]>(
    () => getRecentRecipients(schoolId).map((r) => ({ key: r.id, title: r.name, kind: recipientKindOf(r.id) })),
    [schoolId, doc],
  );

  const byFoldedName = useMemo(() => {
    const map = new Map<string, RecipientOption>();
    for (const option of directory) {
      const key = foldDanish(option.title.replace(/\s*\([^)]*\)\s*$/, ''));
      if (!map.has(key)) map.set(key, option);
      const full = foldDanish(option.title);
      if (!map.has(full)) map.set(full, option);
    }
    return map;
  }, [directory]);

  const chips: RecipientChip[] = useMemo(() => {
    const out: RecipientChip[] = view.recipients.map((r, index) => {
      const option = r.contextId ? null : byFoldedName.get(foldDanish(r.name)) ?? byFoldedName.get(foldDanish(r.name.replace(/\s*\([^)]*\)\s*$/, '')));
      const contextId = r.contextId || option?.key || null;
      const kind = contextId ? recipientKindOf(contextId) : /^(holdet|hold)\b/i.test(r.name) ? 'hold' : /^(gruppen|gruppe)\b/i.test(r.name) ? 'group' : 'other';
      return {
        key: contextId || `${r.name}-${index}`,
        name: r.name,
        kind,
        contextId,
        removing: removing.has(r.contextId || r.name),
        onRemove: r.remove ? () => onRemoveRecipient({ name: r.name, contextId: r.contextId }) : undefined,
      };
    });
    for (const p of pending) out.push({ key: `pending-${p.key}`, name: p.title, kind: p.kind, contextId: p.key, pending: true });
    return out;
    // onRemoveRecipient is stable enough (uses refs); recomputed with the doc.
  }, [view.recipients, byFoldedName, pending, removing]);

  const onAddRecipient = useCallback((recipient: SavedRecipient) => {
    if (!formCheck.ok) { setNotice({ kind: 'unexpected' }); return Promise.resolve(false); }
    if (chips.some((c) => c.contextId === recipient.key)) return Promise.resolve(true);
    setMissing(null);
    setPending((list) => [...list, recipient]);
    return runWrite(async (current) => {
      const res = await addRecipient(ctx, current, { title: recipient.title, key: recipient.key }, draftFields());
      setPending((list) => list.filter((p) => p.key !== recipient.key));
      if (res.kind === 'ok') {
        setDoc(res.doc);
        addRecentRecipient(schoolId, { id: recipient.key, name: recipient.title, type: recipient.key.replace(/[0-9].*$/, '') });
        return true;
      }
      if (res.kind === 'unexpected') setNotice({ kind: 'unexpected' });
      else if (res.kind === 'session_lost') setNotice({ kind: 'session' });
      else setNotice({ kind: 'error', text: t('beskeder.v3.recipientFailed', { name: recipient.title.replace(/\s*\([^)]*\)\s*$/, '') }) });
      return false;
    });
  }, [formCheck.ok, chips, runWrite, ctx, draftFields, setDoc, schoolId, t]);

  function onRemoveRecipient(who: RecipientRef) {
    const key = who.contextId || who.name;
    if (removingRef.current.has(key)) return;
    removingRef.current.add(key);
    setRemoving(new Set(removingRef.current));
    void runWrite(async (current) => {
      // Resolved against `current`, not the doc on screen when ✕ was clicked:
      // Lectio's DEL$<row> points at a row number, and earlier writes shift rows.
      const res = await removeRecipient(ctx, current, who, draftFields());
      removingRef.current.delete(key);
      setRemoving(new Set(removingRef.current));
      if (res.kind === 'ok') { setDoc(res.doc); return; }
      // Show what Lectio actually holds now (the list may differ from what we expected).
      if (res.kind === 'failed' && res.doc && isComposeDoc(res.doc.doc)) setDoc(res.doc);
      if (res.kind === 'session_lost') setNotice({ kind: 'session' });
      else setNotice({ kind: 'error', text: t('beskeder.v3.removeFailed', { name: who.name }) });
    });
  }

  // Opened from Kladder: re-add the saved recipients one postback at a time
  // (only now, after the user clicked the kladde).
  const kladdeStarted = useRef(false);
  useEffect(() => {
    if (!kladde || kladdeStarted.current || !formCheck.ok) return;
    kladdeStarted.current = true;
    void (async () => {
      for (const recipient of kladde.recipients) {
        if (readComposeView(docRef.current.doc).recipients.some((r) => r.contextId === recipient.key)) continue;
        const ok = await onAddRecipient(recipient);
        if (!ok) break;
      }
    })();
  }, [kladde, formCheck.ok, onAddRecipient]);

  // ── Attachments ──────────────────────────────────────────────────────
  const attachOne = useCallback((file: File): Promise<UploadOutcome> => runWrite(async (current): Promise<UploadOutcome> => {
    const res = await attachFile(ctx, current, file, draftFields());
    if (res.kind === 'ok') { setDoc(res.doc); return { kind: 'ok' }; }
    if (res.kind === 'session_lost') setNotice({ kind: 'session' });
    if (res.kind === 'unexpected') setNotice({ kind: 'unexpected' });
    return { kind: res.kind === 'too_large' ? 'too_large' : 'failed' };
  }), [runWrite, ctx, draftFields, setDoc]);
  const queue = useAttachmentQueue(attachOne);
  const attachKilled = kills['beskeder-attach'];
  const canAttach = view.canAttach && !attachKilled && formCheck.ok;
  const dragging = useFileDrop(paneRef, queue.add, canAttach);
  const removeAttached = useCallback((file: AttachmentView) => {
    if (!file.remove) return;
    const name = file.name;
    if (removingFilesRef.current.has(name)) return;
    removingFilesRef.current.add(name);
    setRemovingFiles(new Set(removingFilesRef.current));
    void runWrite(async (current) => {
      // By file name against `current` (DEL$<row> shifts when an earlier removal lands).
      const res = await removeAttachment(ctx, current, name, draftFields());
      removingFilesRef.current.delete(name);
      setRemovingFiles(new Set(removingFilesRef.current));
      if (res.kind === 'ok') setDoc(res.doc);
      else {
        if (res.kind === 'failed' && res.doc && isComposeDoc(res.doc.doc)) setDoc(res.doc);
        setNotice({ kind: 'error', text: t('beskeder.errors.removeAttachment') });
      }
    });
  }, [runWrite, ctx, draftFields, setDoc, t]);

  // ── Templates, kladde ────────────────────────────────────────────────
  const insertTemplate = useCallback((template: MessageTemplate) => {
    setBody(insertTemplateBody(currentBody(), template));
    if (template.subject) setSubject((current) => (current.trim() ? current : template.subject!));
    setEditorKey((key) => key + 1);
    requestAnimationFrame(() => focusEditableEnd(paneRef.current?.querySelector('[data-bl-compose-editor]') ?? null));
  }, [currentBody]);

  const saveAsKladde = useCallback(() => {
    saveKladde(kladderKey(schoolId, studentId), {
      id: kladdeId,
      recipients: chips.filter((c) => !c.pending && c.contextId).map((c) => ({ key: c.contextId!, title: c.name, kind: c.kind })),
      subject: subjectRef.current,
      body: currentBody(),
      at: Date.now(),
      hadAttachments: view.attachments.length > 0 || queue.queue.length > 0,
    });
    toast(t('beskeder.v3.kladdeSaved'));
  }, [schoolId, studentId, kladdeId, chips, currentBody, view.attachments.length, queue.queue.length, t]);

  // ── Send ─────────────────────────────────────────────────────────────
  const maxSubject = view.subjectMaxLength ?? 100;
  const subjectLeft = maxSubject - subject.length;
  const hasRecipients = view.recipients.length > 0;
  const bodyFilled = !isEmptyMessageBody(body);
  const sendKilled = kills['beskeder-send'];
  const ready = hasRecipients && !!subject.trim() && bodyFilled && pending.length === 0 && !queue.busy;

  const focusMissing = useCallback((which: Missing) => {
    setMissing(which);
    if (which === 'recipient') recipientInputRef.current?.focus();
    else if (which === 'subject') subjectInputRef.current?.focus();
    else if (which === 'body') focusEditableEnd(paneRef.current?.querySelector('[data-bl-compose-editor]') ?? null);
  }, []);

  const doSend = useCallback(async (force: boolean) => {
    const release = tabSendGate.tryAcquire();
    if (!release) return;
    setSending(true);
    setNotice(null);
    setSendAnywayArmed(false);
    const finalBody = currentBody();
    const startedAt = new Date();
    try {
      const contextIds = chips.filter((c) => !c.pending).map((c) => c.contextId);
      const signature = shouldSkipSignature(docRef.current.doc, contextIds) ? '' : BETTERLECTIO_SIGNATURE;
      const result = await runWrite((current) => sendNewMessage(ctx, current, {
        subject: subjectRef.current, body: finalBody, noReply: noReplyRef.current, signature, force,
      }));
      if (result.kind === 'sent' || result.kind === 'already_sent') {
        void clearComposeDraft();
        if (kladde) deleteKladde(kladderKey(schoolId, studentId), kladde.id);
        queue.clear();
        onSent(result.kind === 'sent' ? 'sent' : 'already_sent');
        return;
      }
      if (result.kind === 'validation') {
        setDoc(result.doc);
        setNotice({ kind: 'error', text: t('beskeder.v3.validation', { message: result.messages.join(' ') }) });
      } else if (result.kind === 'not_sure') {
        markComposeMaybeSent(startedAt);
        setNotice({ kind: 'not_sure' });
      } else if (result.kind === 'unexpected') {
        setNotice({ kind: 'unexpected' });
      } else if (result.kind === 'session_lost') {
        setNotice({ kind: 'session' });
      } else {
        setNotice({ kind: 'error', text: t('beskeder.v3.actionFailed') });
      }
    } finally {
      release();
      setSending(false);
    }
  }, [currentBody, chips, runWrite, ctx, noReply, clearComposeDraft, kladde, schoolId, studentId, queue, onSent, setDoc, markComposeMaybeSent, t]);

  const handleSend = useCallback(() => {
    if (sending || tabSendGate.locked) return;
    if (sendKilled) return;
    if (!formCheck.ok) { setNotice({ kind: 'unexpected' }); return; }
    if (!hasRecipients) { focusMissing('recipient'); return; }
    if (!subjectRef.current.trim()) { focusMissing('subject'); return; }
    if (isEmptyMessageBody(currentBody())) { focusMissing('body'); return; }
    if (queue.busy || pending.length) { setNotice({ kind: 'info', text: t('beskeder.v3.filesBusy') }); return; }
    if (queue.failed) { setNotice({ kind: 'error', text: t('beskeder.v3.fileRejectedStop', { name: queue.failed.file.name }) }); return; }
    setMissing(null);
    // Large audiences ask first: any Hold/Gruppe, or more than 30 people.
    const groups = chips.filter((c) => isGroupKind(c.kind));
    const people = chips.filter((c) => c.kind === 'student' || c.kind === 'teacher');
    if (groups.length > 0) {
      setConfirmAudience(t('beskeder.v3.largeAudienceGroup', { name: groups[0].name }));
      return;
    }
    if (people.length > LARGE_AUDIENCE) {
      setConfirmAudience(t('beskeder.v3.largeAudience', { count: people.length, name: people[0].name }));
      return;
    }
    void doSend(false);
  }, [sending, sendKilled, formCheck.ok, hasRecipients, currentBody, queue.busy, queue.failed, pending.length, chips, focusMissing, doSend, t]);

  const checkAgain = useCallback(async () => {
    setChecking(true);
    const outcome = await recheckPending(ctx, { kind: 'new', subject: subjectRef.current, body: currentBody() });
    setChecking(false);
    if (outcome === 'already_sent') {
      void clearComposeDraft();
      if (kladde) deleteKladde(kladderKey(schoolId, studentId), kladde.id);
      onSent('already_sent');
    } else if (outcome === 'clear') {
      setNotice(null);
    }
  }, [ctx, currentBody, clearComposeDraft, kladde, schoolId, studentId, onSent]);

  const sendAnyway = useCallback(() => {
    if (!sendAnywayArmed) { setSendAnywayArmed(true); return; }
    void doSend(true);
  }, [sendAnywayArmed, doSend]);

  // Ctrl/⌘+Enter anywhere in the compose pane sends (Enter in the editor is a new line).
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        handleSend();
      }
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, [handleSend]);

  const noticeActions: NoticeAction[] = !notice ? [] : notice.kind === 'not_sure'
    ? [
      { label: checking ? t('beskeder.v3.checking') : t('beskeder.v3.checkAgain'), onClick: () => { void checkAgain(); }, busy: checking, primary: true },
      { label: sendAnywayArmed ? t('beskeder.v3.sendAnywayConfirm') : t('beskeder.v3.sendAnyway'), onClick: sendAnyway },
    ]
    : notice.kind === 'unexpected' || notice.kind === 'error'
      ? [{ label: t('beskeder.v3.writeInLectio'), onClick: onOpenInLectio, external: true, primary: notice.kind === 'unexpected' }]
      : notice.kind === 'session' && onLogIn
        ? [{ label: t('beskeder.v3.logInAgain'), onClick: onLogIn, primary: true }]
        : [];

  const missingText = missing === 'recipient' ? t('beskeder.v3.missingRecipient')
    : missing === 'subject' ? t('beskeder.v3.missingSubject')
      : missing === 'body' ? t('beskeder.v3.missingBody') : null;

  return (
    <div ref={paneRef} className="relative flex min-h-0 flex-1 flex-col" data-bl-compose-pane>
      <BackToListBar folderName={folderName} onBack={onBack} backLabel={t('beskeder.v3.back')} composeLabel={t('beskeder.page.newMessage')} />
      <ComposeHeader title={kladde ? t('beskeder.v3.kladdeTitle') : t('beskeder.compose.title')} onClose={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 @min-[640px]:px-6 @min-[640px]:py-5">
        <div className="mx-auto max-w-[860px] space-y-4" data-bl-compose-form>
          {notice && (
            <PaneNotice
              tone={notice.kind === 'info' ? 'info' : notice.kind === 'not_sure' ? 'warning' : 'error'}
              actions={noticeActions}
            >
              {notice.kind === 'error' || notice.kind === 'info' ? notice.text
                : notice.kind === 'not_sure' ? t('beskeder.v3.notSure')
                  : notice.kind === 'unexpected' ? t('beskeder.v3.formUnexpected')
                    : (subject.trim() || bodyFilled) ? t('beskeder.v3.sessionLost') : t('beskeder.v3.loggedOut')}
            </PaneNotice>
          )}
          {kladde && pending.length > 0 && (
            <p className="flex items-center gap-2 text-base text-muted-foreground"><Loader2 size={14} className="animate-spin" /> {t('beskeder.v3.kladdeAddingRecipients')}</p>
          )}

          <div className="space-y-1.5">
            <label className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{t('beskeder.compose.recipientsLabel')}</label>
            <RecipientField
              chips={chips}
              directory={directory}
              directoryState={directoryState}
              favorites={favorites}
              recents={recents}
              onAdd={(r) => { void onAddRecipient(r); }}
              onToggleFavorite={(r) => setFavorites(toggleFavorite(favKey, r))}
              disabled={sending || !formCheck.ok}
              inputRef={recipientInputRef}
              invalid={missing === 'recipient'}
              schoolId={schoolId}
              studentsMap={studentsMap}
            />
            {missing === 'recipient' && <p className="text-base text-destructive">{missingText}</p>}
          </div>

          {view.noReply && (
            <label className="inline-flex items-center gap-2 text-base text-foreground">
              <input type="checkbox" className="size-4" checked={noReply} onChange={(e) => setNoReply((e.target as HTMLInputElement).checked)} />
              {view.noReply.label}
            </label>
          )}

          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor="bl-compose-subject" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{t('beskeder.compose.subjectLabel')}</label>
              {subjectLeft <= 20 && (
                <span className={cn('text-sm tabular-nums', subjectLeft <= 5 ? 'text-destructive' : 'text-muted-foreground')}>
                  {t('beskeder.v3.subjectCounter', { count: Math.max(0, subjectLeft) })}
                </span>
              )}
            </div>
            <input
              id="bl-compose-subject"
              ref={subjectInputRef}
              type="text"
              className={cn(
                'h-12 w-full rounded-lg border bg-background px-3.5 text-lg text-foreground outline-none transition focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25',
                missing === 'subject' ? 'border-destructive/60' : 'border-border',
              )}
              value={subject}
              maxLength={maxSubject}
              onInput={(e) => { setSubject((e.target as HTMLInputElement).value); if (missing === 'subject') setMissing(null); }}
              placeholder={t('beskeder.compose.titlePlaceholder')}
            />
            {missing === 'subject' && <p className="text-base text-destructive">{missingText}</p>}
          </div>

          <div
            data-bl-compose-editor
            className="[&_[contenteditable]]:min-h-60 [&_[contenteditable]]:max-h-[28rem] [&_[contenteditable]]:px-4 [&_[contenteditable]]:py-3.5 [&_[contenteditable]]:text-lg"
          >
            <DraftRestoredNotice draft={composeDraft} className="mb-2" />
            <WysiwygEditor
              key={editorKey}
              initialBBCode={body}
              onBBCodeChange={(value) => { setBody(value); if (missing === 'body') setMissing(null); }}
              placeholder={t('beskeder.compose.bodyPlaceholder')}
              onSubmit={handleSend}
              syncRef={editorSyncRef}
              onPasteFiles={canAttach ? queue.add : undefined}
              className={missing === 'body' ? 'border-destructive/60' : undefined}
            />
            {missing === 'body' && <p className="mt-1.5 text-base text-destructive">{missingText}</p>}
          </div>

          <AttachmentTray attached={view.attachments} queue={queue} onRemoveAttached={removeAttached} removingNames={removingFiles} />

          <div className="@container/compose flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4" data-bl-compose-footer>
            <div className="inline-flex items-center gap-2">
              <TemplatesMenu
                placement="up"
                getBody={currentBody}
                hasBody={bodyFilled}
                getSubject={() => subjectRef.current}
                onInsert={insertTemplate}
                disabled={sending}
                variant="labeled"
                labelClassName={NARROW_LABEL}
                tipClassName={NARROW_TIP}
              />
              {canAttach && <AttachButton onFiles={queue.add} disabled={sending} labelClassName={NARROW_LABEL} tipClassName={NARROW_TIP} />}
            </div>
            <div className="inline-flex items-center gap-2">
              <button
                type="button"
                onClick={saveAsKladde}
                title={t('beskeder.v3.kladderHint')}
                className="inline-flex h-11 items-center gap-2 rounded-md border border-input bg-background px-4 text-base font-medium text-foreground transition-colors hover:bg-accent"
              >
                <FileText size={16} /> {t('beskeder.v3.saveDraft')}
              </button>
              {sendKilled ? (
                <button type="button" onClick={onOpenInLectio} title={t('beskeder.v3.sendKilled')} className="inline-flex h-11 items-center gap-2 rounded-md bg-primary-solid px-4 text-base font-medium text-primary-foreground hover:opacity-90">
                  {t('beskeder.v3.writeInLectio')} <ExternalLink size={16} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSend}
                  disabled={sending || !formCheck.ok}
                  aria-disabled={!ready}
                  title={t('beskeder.v3.sendShortcut', { mod: MOD })}
                  data-bl-send
                  className={cn(
                    'inline-flex h-11 items-center gap-2 rounded-md border-0 bg-primary-solid px-4 text-base font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50',
                    !ready && 'opacity-60',
                  )}
                >
                  {sending ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />}
                  <span>{sending ? t('beskeder.compose.sending') : t('beskeder.compose.send')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      <DropOverlay visible={dragging} />
      <ConfirmDialog
        open={!!confirmAudience}
        message={confirmAudience ?? ''}
        confirmLabel={t('beskeder.v3.confirmSend')}
        cancelLabel={t('beskeder.v3.cancel')}
        onConfirm={() => { setConfirmAudience(null); void doSend(false); }}
        onCancel={() => setConfirmAudience(null)}
      />
    </div>
  );
}
