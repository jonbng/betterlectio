import { useState, useRef, useEffect, useCallback, useMemo } from 'preact/hooks';
import {
  ArrowLeft, Paperclip, Send, Flag, Trash2,
  MoreHorizontal, Reply, Download, Users, X, Loader2, RefreshCw,
  File, FileText, FileImage, FileSpreadsheet, FileArchive, FileCode, FileAudio, FileVideo,
  SmilePlus, Pencil, Check,
} from 'lucide-react';
import { WysiwygEditor } from '@/components/WysiwygEditor';
import { DraftRestoredNotice } from '@/components/DraftRestoredNotice';
import { threadDraftContext, useReplyDraft } from '@/lib/use-message-drafts';
import {
  type BeskederThreadData,
  type ThreadMessage,
  stripSignatures,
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
  REACTION_EMOJIS,
  buildReactionBody,
  messageLocatorKey,
  resolveThreadReactions,
  type MessageLocator,
  type ParsedReactionCarrier,
  type ReactionEmoji,
  type ReactionGroup,
} from '@/lib/message-reactions';
import {
  ensureNameIdCache,
  fetchPictureUrl,
  getCachedPictureUrl,
  isPictureCacheStale,
  getPersonScheduleUrlFromMessage,
} from '@/lib/findskema-storage';
import { sanitizeHtml } from '@/lib/sanitize-html';
import { formatMessageDate, getInitials, nameToHue } from '@/lib/beskeder-helpers';
import { LectioUploadError } from '@/lib/lectio-file-upload';
import { formatEditedTime } from '@/lib/message-edit-audit';
import { fetchUnreadCount, broadcastUnreadCount } from '@/lib/unread-messages';
import { cn } from '@/lib/utils';
import { getDisplayNameFromLookupId, getPictureUrlFromLookupId, useSchoolStudents, type StudentsMap } from '@/lib/supabase/student-lookup';
import { useTranslation } from '@/lib/i18n';
import { keyEventRoot } from '@/lib/key-events';
import { lectioFetch } from '@/lib/lectio-fetch';

/** Extract short display name: "Jonathan Arthur Hojer Bangert(k) (1x 17)" → "Jonathan Bangert" */
function shortName(fullName: string): string {
  const clean = fullName.replace(/\([^)]*\)/g, '').trim();
  const parts = clean.split(/\s+/);
  if (parts.length <= 2) return clean;
  return `${parts[0]} ${parts[parts.length - 1]}`;
}

type AttachmentKind =
  | 'image'
  | 'document'
  | 'spreadsheet'
  | 'archive'
  | 'code'
  | 'audio'
  | 'video'
  | 'file';

const ATTACHMENT_EXTENSION_KIND: Record<string, AttachmentKind> = {
  // Images
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  heic: 'image',
  heif: 'image',
  bmp: 'image',
  tif: 'image',
  tiff: 'image',
  svg: 'image',

  // Documents
  pdf: 'document',
  doc: 'document',
  docx: 'document',
  odt: 'document',
  rtf: 'document',
  txt: 'document',
  md: 'document',
  pages: 'document',

  // Spreadsheets
  xls: 'spreadsheet',
  xlsx: 'spreadsheet',
  ods: 'spreadsheet',
  csv: 'spreadsheet',
  tsv: 'spreadsheet',
  numbers: 'spreadsheet',

  // Presentations as document-type visuals
  ppt: 'document',
  pptx: 'document',
  odp: 'document',
  key: 'document',

  // Archives
  zip: 'archive',
  rar: 'archive',
  '7z': 'archive',
  tar: 'archive',
  gz: 'archive',
  tgz: 'archive',
  bz2: 'archive',
  xz: 'archive',
  zst: 'archive',

  // Audio
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  m4a: 'audio',
  aac: 'audio',
  flac: 'audio',
  opus: 'audio',
  wma: 'audio',

  // Video
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mkv: 'video',
  avi: 'video',
  m4v: 'video',
  wmv: 'video',

  // Code / data
  js: 'code',
  jsx: 'code',
  ts: 'code',
  tsx: 'code',
  html: 'code',
  css: 'code',
  scss: 'code',
  less: 'code',
  json: 'code',
  xml: 'code',
  yml: 'code',
  yaml: 'code',
  py: 'code',
  java: 'code',
  c: 'code',
  cc: 'code',
  cpp: 'code',
  cxx: 'code',
  cs: 'code',
  go: 'code',
  rs: 'code',
  php: 'code',
  sh: 'code',
  bash: 'code',
  sql: 'code',
};

function getAttachmentExtension(name: string, url: string): string {
  const source = name.trim() || url;
  const cleanSource = source.split('?')[0].split('#')[0];
  const extMatch = cleanSource.match(/\.([a-zA-Z0-9]{1,10})$/);
  return extMatch ? extMatch[1].toLowerCase() : '';
}

function getAttachmentKind(name: string, url: string): AttachmentKind {
  const ext = getAttachmentExtension(name, url);
  return ATTACHMENT_EXTENSION_KIND[ext] || 'file';
}

function getAttachmentIcon(kind: AttachmentKind) {
  switch (kind) {
    case 'image':
      return FileImage;
    case 'document':
      return FileText;
    case 'spreadsheet':
      return FileSpreadsheet;
    case 'archive':
      return FileArchive;
    case 'code':
      return FileCode;
    case 'audio':
      return FileAudio;
    case 'video':
      return FileVideo;
    default:
      return File;
  }
}

const ATTACHMENT_ICON_CLASS: Record<AttachmentKind, string> = {
  image: 'text-[oklch(0.59_0.11_215)] bg-[oklch(0.94_0.03_215/0.7)]',
  document: 'text-[oklch(0.54_0.13_265)] bg-[oklch(0.93_0.03_265/0.75)]',
  spreadsheet: 'text-[oklch(0.56_0.11_150)] bg-[oklch(0.93_0.028_150/0.75)]',
  archive: 'text-[oklch(0.56_0.09_75)] bg-[oklch(0.94_0.026_75/0.75)]',
  code: 'text-[oklch(0.58_0.1_245)] bg-[oklch(0.93_0.028_245/0.75)]',
  audio: 'text-[oklch(0.6_0.1_330)] bg-[oklch(0.93_0.026_330/0.75)]',
  video: 'text-[oklch(0.58_0.12_20)] bg-[oklch(0.93_0.028_20/0.75)]',
  file: 'text-muted-foreground bg-muted/80',
};

// ── PDF Preview (fetches blob to bypass Content-Disposition: attachment) ─

function PdfPreview({ url, title }: { url: string; title: string }) {
  const { t } = useTranslation();
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let revoked = false;
    lectioFetch(url, { credentials: 'include', lane: 'user' })
      .then((r) => {
        if (!r.ok) throw new Error('Failed to fetch PDF');
        return r.blob();
      })
      .then((blob) => {
        if (revoked) return;
        setBlobUrl(URL.createObjectURL(blob));
      })
      .catch(() => setError(true));

    return () => {
      revoked = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [url]);

  if (error) {
    return (
      <div className="flex flex-col items-center gap-3 text-center py-8">
        <FileText size={48} className="text-muted-foreground/40" />
        <p className="text-sm text-muted-foreground">{t('beskeder.thread.pdfLoadError')}</p>
        <a
          href={url}
          target="_blank"
          rel="noopener"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 transition-[color,background-color] duration-150"
        >
          <Download size={14} />
          {t('beskeder.thread.downloadInstead')}
        </a>
      </div>
    );
  }

  if (!blobUrl) {
    return (
      <div className="flex items-center justify-center w-full h-full">
        <Loader2 size={24} className="animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <iframe
      src={blobUrl}
      className="w-full h-full rounded-lg border"
      title={title}
    />
  );
}

// ── Avatar Component ────────────────────────────────────────────────────

interface AvatarProps {
  name: string;
  contextCardId: string;
  schoolId: string;
  size?: number;
  studentsMap: StudentsMap | null;
}

function SenderAvatar({ name, contextCardId, schoolId, size = 36, studentsMap }: AvatarProps) {
  const [pictureUrl, setPictureUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const fetchedRef = useRef<string | null>(null);
  const preferredPictureUrl = getPictureUrlFromLookupId(studentsMap, contextCardId);

  useEffect(() => {
    if (preferredPictureUrl) {
      setError(false);
      setPictureUrl(preferredPictureUrl);
      fetchedRef.current = null;
      return;
    }

    if (!contextCardId) return;
    const fetchKey = `${schoolId}:${contextCardId}`;
    if (fetchedRef.current === fetchKey) return;
    fetchedRef.current = fetchKey;
    setError(false);
    setPictureUrl(null);

    // Try cache first
    const cached = getCachedPictureUrl(contextCardId, { allowStale: true });
    if (cached !== undefined) {
      if (cached) setPictureUrl(cached);
      else setError(true);
      if (!isPictureCacheStale(contextCardId)) return;
    }

    fetchPictureUrl(contextCardId, schoolId).then((url) => {
      setPictureUrl(url);
      setError(!url);
    });
  }, [contextCardId, preferredPictureUrl, schoolId]);

  const initials = getInitials(name);
  const hue = nameToHue(name);

  if (pictureUrl && !error) {
    return (
      <img
        src={pictureUrl}
        alt={name}
        className="shrink-0 rounded-full object-cover object-top"
        style={{ width: size, height: size }}
        onError={() => setError(true)}
      />
    );
  }

  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-full font-semibold tracking-[0.02em] select-none [background:oklch(0.92_0.03_var(--avatar-hue))] text-[oklch(0.35_0.08_var(--avatar-hue))] dark:[background:oklch(0.25_0.04_var(--avatar-hue))] dark:text-[oklch(0.75_0.08_var(--avatar-hue))]"
      style={{
        width: size,
        height: size,
        '--avatar-hue': hue,
        fontSize: size * 0.38,
      } as any}
      title={name}
    >
      {initials}
    </div>
  );
}

// ── Message Component ────────────────────────────────────────────────────

interface LightboxItem {
  url: string;
  name: string;
  sizeLabel?: string;
  ext: string;
  kind: 'image' | 'pdf';
}

interface MessageItemProps {
  message: ThreadMessage;
  schoolId: string;
  threadSubject: string;
  index: number;
  onImageClick: (img: LightboxItem) => void;
  studentsMap: StudentsMap | null;
  locator: MessageLocator | null;
  reactionGroups: ReactionGroup[];
  ownReaction: ReactionEmoji | null;
  ownCarrier: ParsedReactionCarrier<ThreadMessage> | null;
  canReact: boolean;
  reactionPending: boolean;
  pendingEmoji: ReactionEmoji | null | undefined;
  now: Date;
  editState: {
    loading: boolean;
    saving: boolean;
    title: string;
    body: string;
    signature: string;
    originalTitle: string;
    originalBody: string;
  } | null;
  editingDisabled: boolean;
  editError: string | null;
  onBeginEdit: (message: ThreadMessage) => void;
  onEditChange: (change: { title?: string; body?: string }) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onReact: (
    locator: MessageLocator,
    emoji: ReactionEmoji,
    ownReaction: ReactionEmoji | null,
    ownCarrier: ParsedReactionCarrier<ThreadMessage> | null,
  ) => void;
}

function MessageItem({
  message,
  schoolId,
  threadSubject,
  index,
  onImageClick,
  studentsMap,
  locator,
  reactionGroups,
  ownReaction,
  ownCarrier,
  canReact,
  reactionPending,
  pendingEmoji,
  now,
  editState,
  editingDisabled,
  editError,
  onBeginEdit,
  onEditChange,
  onSaveEdit,
  onCancelEdit,
  onReact,
}: MessageItemProps) {
  const { t, locale } = useTranslation();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const displaySenderName = getDisplayNameFromLookupId(
    studentsMap,
    message.senderContextCardId,
    message.senderName,
  );
  const strippedContent = stripSignatures(message.content);
  const personScheduleUrl = getPersonScheduleUrlFromMessage(
    message.senderContextCardId,
    displaySenderName,
    schoolId,
  );

  // Check if message title adds info beyond "Re: <subject>"
  const showTitle =
    message.title &&
    message.title !== threadSubject &&
    message.title !== `Re: ${threadSubject}`;

  const dateStr = formatMessageDate(message.date, message.timestamp);
  const editedTime = message.editedAt ? formatEditedTime(message.editedAt, now, locale) : null;
  const editedLabel = editedTime?.kind === 'justNow'
    ? t('beskeder.thread.editedJustNow')
    : editedTime
      ? t('beskeder.thread.editedAt', { time: editedTime.value })
      : null;

  useEffect(() => {
    if (!pickerOpen && !menuOpen) return;
    const close = (event: PointerEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) {
        setPickerOpen(false);
        setMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPickerOpen(false);
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', close);
    keyEventRoot().addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', close);
      keyEventRoot().removeEventListener('keydown', closeOnEscape);
    };
  }, [pickerOpen, menuOpen]);

  useEffect(() => {
    if (!canReact) setPickerOpen(false);
  }, [canReact]);

  const displayedReactionGroups = useMemo(() => {
    if (pendingEmoji === undefined) return reactionGroups;
    const byEmoji = new Map<ReactionEmoji, ReactionGroup>();
    for (const group of reactionGroups) {
      const reactors = group.reactors.filter((reactor) => !reactor.isOwn);
      if (reactors.length) byEmoji.set(group.emoji, { ...group, reactors });
    }
    if (pendingEmoji !== null) {
      const group = byEmoji.get(pendingEmoji) ?? { emoji: pendingEmoji, reactors: [] };
      byEmoji.set(pendingEmoji, {
        ...group,
        reactors: [...group.reactors, { key: 'pending-own', name: t('beskeder.thread.you'), isOwn: true }],
      });
    }
    return REACTION_EMOJIS
      .filter((emoji) => byEmoji.has(emoji))
      .map((emoji) => byEmoji.get(emoji)!);
  }, [reactionGroups, pendingEmoji, t]);

  const selectReaction = (emoji: ReactionEmoji) => {
    if (!locator || !canReact) return;
    setPickerOpen(false);
    onReact(locator, emoji, ownReaction, ownCarrier);
  };

  return (
    <div
      className={cn(
        'group/message animate-[thread-msg-in_0.3s_ease_both] flex gap-3.5 border-b border-border/50 py-4 last:border-b-0',
        message.isOwnMessage && '-mx-4 rounded-lg border-b-transparent bg-primary/6 px-4',
      )}
      style={{ animationDelay: `${index * 40}ms` } as any}
    >
      <div className="shrink-0">
        <SenderAvatar
          name={displaySenderName}
          contextCardId={message.senderContextCardId}
          schoolId={schoolId}
          studentsMap={studentsMap}
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center justify-between gap-2">
          {personScheduleUrl ? (
            <button
              type="button"
              className="truncate text-left text-xl font-semibold tracking-tight text-foreground transition-[color] duration-150 hover:text-primary"
              onClick={() => {
                window.location.href = personScheduleUrl;
              }}
              title={t('beskeder.thread.viewSchedule', { name: shortName(displaySenderName) })}
            >
              {shortName(displaySenderName)}
            </button>
          ) : (
            <span className="truncate text-xl font-semibold tracking-tight text-foreground">
              {shortName(displaySenderName)}
            </span>
          )}
          <div className="relative flex shrink-0 items-center gap-1.5" ref={pickerRef}>
            {!!message.editPostbackTarget && !editState && (
              <button
                type="button"
                className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-35"
                onClick={() => setMenuOpen((open) => !open)}
                disabled={editingDisabled}
                aria-label={t('beskeder.thread.moreActions')}
              >
                <MoreHorizontal size={17} />
              </button>
            )}
            {locator && (
              <button
                type="button"
                className={cn(
                  'inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-[background-color,color,opacity,transform] duration-150 active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-35',
                  'hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring/60',
                  pickerOpen || ownReaction
                    ? 'opacity-100'
                    : 'opacity-100 sm:opacity-0 sm:group-hover/message:opacity-100 sm:group-focus-within/message:opacity-100',
                )}
                onClick={() => setPickerOpen((open) => !open)}
                disabled={!canReact}
                aria-label={t('beskeder.thread.addReaction')}
                aria-expanded={pickerOpen}
                title={canReact ? t('beskeder.thread.addReaction') : t('beskeder.thread.reactionUnavailable')}
              >
                {reactionPending ? <Loader2 size={15} className="animate-spin" /> : <SmilePlus size={16} />}
              </button>
            )}
            <span className="flex flex-col items-end text-muted-foreground">
              <span className="text-base">{dateStr}</span>
              {editedLabel && <span className="text-sm leading-tight">{editedLabel}</span>}
            </span>

            {pickerOpen && locator && canReact && (
              <div
                className="absolute right-0 top-[calc(100%+0.45rem)] z-30 flex animate-[thread-msg-in_0.16s_var(--ease-out)_both] items-center gap-0.5 rounded-full border border-border/80 bg-popover p-1.5 text-popover-foreground shadow-[0_14px_34px_-14px_oklch(0_0_0/0.42)] motion-reduce:animate-none"
                role="menu"
                aria-label={t('beskeder.thread.reactionPicker')}
              >
                {REACTION_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    role="menuitem"
                    className={cn(
                      'inline-flex size-9 items-center justify-center rounded-full text-xl transition-[background-color,transform] duration-150 hover:bg-accent active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-ring/60',
                      ownReaction === emoji && 'bg-primary/12 ring-1 ring-primary/30',
                    )}
                    onClick={() => selectReaction(emoji)}
                    aria-label={t('beskeder.thread.reactWith', { emoji })}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
            {menuOpen && !!message.editPostbackTarget && (
              <div className="absolute right-0 top-[calc(100%+0.4rem)] z-30 min-w-36 rounded-lg border border-border bg-popover p-1 shadow-lg">
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-medium hover:bg-accent"
                  onClick={() => {
                    setMenuOpen(false);
                    onBeginEdit(message);
                  }}
                >
                  <Pencil size={14} />
                  {t('beskeder.thread.edit')}
                </button>
              </div>
            )}
          </div>
        </div>

        {editState ? (
          <div className="mt-3 overflow-hidden rounded-xl border border-primary/25 bg-card shadow-[0_12px_36px_-26px_oklch(0.45_0.18_265)]">
            <div className="border-b border-border/70 px-3 py-2">
              <input
                value={editState.title}
                maxLength={100}
                disabled={editState.loading || editState.saving}
                onInput={(event) => onEditChange({ title: event.currentTarget.value })}
                className="w-full bg-transparent text-base font-semibold outline-none placeholder:text-muted-foreground"
                placeholder={t('beskeder.thread.titlePlaceholder')}
              />
            </div>
            {editState.loading ? (
              <div className="flex min-h-32 items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 size={16} className="animate-spin" /> {t('beskeder.thread.loadingEdit')}
              </div>
            ) : (
              <WysiwygEditor
                key={`${message.editPostbackTarget}-${editState.originalBody}`}
                initialBBCode={editState.body}
                onBBCodeChange={(body) => onEditChange({ body })}
                onSubmit={onSaveEdit}
                placeholder={t('beskeder.thread.bodyPlaceholder')}
                className="rounded-none border-0 shadow-none focus-within:ring-0"
              />
            )}
            {editError && (
              <div className="mx-3 mb-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-sm text-destructive">
                {editError}
              </div>
            )}
            <div className="flex items-center justify-between border-t border-border/70 px-3 py-2">
              <span className="text-xs text-muted-foreground">{(editState.body.length + editState.signature.length).toLocaleString()} / 100.000</span>
              <div className="flex gap-2">
                <button type="button" className="rounded-md px-3 py-1.5 text-sm font-medium hover:bg-accent" disabled={editState.saving} onClick={onCancelEdit}>
                  {t('beskeder.thread.cancel')}
                </button>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-45"
                  disabled={editState.loading || editState.saving || editState.body.length + editState.signature.length > 100000 || (editState.title === editState.originalTitle && editState.body === editState.originalBody)}
                  onClick={onSaveEdit}
                >
                  {editState.saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                  {editState.saving ? t('beskeder.thread.saving') : t('beskeder.thread.save')}
                </button>
              </div>
            </div>
          </div>
        ) : showTitle && (
          <div className="mb-1 mt-1 text-xl font-medium text-muted-foreground">{message.title}</div>
        )}

        {!editState && <div
          className="mt-2 wrap-anywhere text-xl leading-relaxed text-foreground [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2 hover:[&_a]:decoration-2"
          dangerouslySetInnerHTML={{ __html: sanitizeHtml(strippedContent) }}
        />}

        {message.attachments.length > 0 && (
          <div className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2">
            {message.attachments.map((att, i) => {
              const kind = getAttachmentKind(att.name, att.url);
              const ext = getAttachmentExtension(att.name, att.url);
              const Icon = getAttachmentIcon(kind);

              if (kind === 'image') {
                return (
                  <div key={i} className="col-span-full max-w-[420px] overflow-hidden rounded-xl border border-border/90 bg-card/70">
                    <button
                      type="button"
                      className="block w-full cursor-zoom-in bg-muted/30 p-0"
                      onClick={() => onImageClick({ url: att.url, name: att.name, sizeLabel: att.sizeLabel, ext, kind: 'image' })}
                    >
                      <img
                        src={att.url}
                        alt={att.name}
                        className="block max-h-80 w-full object-contain"
                        loading="lazy"
                      />
                    </button>
                    <div className="flex items-center gap-1.5 border-t border-border/60 px-2.5 py-1.5 text-sm">
                      <FileImage size={14} className="shrink-0 text-[oklch(0.59_0.11_215)]" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{att.name}</span>
                      <span className="shrink-0 text-xs font-medium text-muted-foreground">
                        {att.sizeLabel || (ext ? ext.toUpperCase() : '')}
                      </span>
                      <a
                        href={att.url}
                        download={att.name}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-auto inline-flex size-6 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent hover:text-foreground"
                        title="Download"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Download size={13} />
                      </a>
                    </div>
                  </div>
                );
              }

              const isPdf = ext === 'pdf';
              const sharedClassName = "inline-flex max-w-full items-center gap-2 rounded-xl border border-border/90 bg-card/70 px-2.5 py-2 text-foreground no-underline transition-[background-color,border-color] duration-150 hover:border-primary/40 hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring/60 focus-visible:outline-offset-2";
              const inner = (
                <>
                  <span className={cn('inline-flex size-[1.9rem] shrink-0 items-center justify-center rounded-lg', ATTACHMENT_ICON_CLASS[kind])}>
                    <Icon size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{att.name}</span>
                    <span className="block text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      {att.sizeLabel || (ext ? ext.toUpperCase() : t('beskeder.thread.fileLabel'))}
                    </span>
                  </span>
                  <Download size={14} className="shrink-0 text-muted-foreground/80" />
                </>
              );

              if (isPdf) {
                return (
                  <button
                    key={i}
                    type="button"
                    className={cn(sharedClassName, 'cursor-pointer')}
                    title={att.name}
                    onClick={() => onImageClick({ url: att.url, name: att.name, sizeLabel: att.sizeLabel, ext, kind: 'pdf' })}
                  >
                    {inner}
                  </button>
                );
              }

              return (
                <a
                  key={i}
                  href={att.url}
                  className={sharedClassName}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={att.name}
                >
                  {inner}
                </a>
              );
            })}
          </div>
        )}

        {displayedReactionGroups.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {displayedReactionGroups.map((group) => {
              const selected = group.reactors.some((reactor) => reactor.isOwn);
              const names = group.reactors.map((reactor) => reactor.name).join(', ');
              return (
                <button
                  key={group.emoji}
                  type="button"
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-sm font-semibold transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-55',
                    selected
                      ? 'border-primary/35 bg-primary/10 text-primary'
                      : 'border-border/80 bg-card text-foreground hover:border-primary/30 hover:bg-accent/70',
                  )}
                  onClick={() => selectReaction(group.emoji)}
                  disabled={!canReact}
                  title={names}
                  aria-label={t('beskeder.thread.reactionSummary', {
                    emoji: group.emoji,
                    count: group.reactors.length,
                    names,
                  })}
                >
                  <span className="text-base leading-none">{group.emoji}</span>
                  <span>{group.reactors.length}</span>
                  {reactionPending && selected && <Loader2 size={11} className="animate-spin" />}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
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
  const messagesEndRef = useRef<HTMLDivElement>(null);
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

  // Scroll to bottom on mount
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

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

  // Close lightbox on Escape
  useEffect(() => {
    if (!lightboxItem) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxItem(null);
    };
    keyEventRoot().addEventListener('keydown', handleKey);
    return () => keyEventRoot().removeEventListener('keydown', handleKey);
  }, [lightboxItem]);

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
    setTimeout(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, 100);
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

  const handleBack = () => {
    // Navigate back to message list
    const schoolMatch = window.location.pathname.match(/\/lectio\/(\d+)\//);
    const sid = schoolMatch?.[1] || schoolId;
    window.location.href = `${window.location.origin}/lectio/${sid}/beskeder2.aspx?mappeid=-70`;
  };

  const recipientEntries = recipients.map((recipient) => {
    const displayName = getDisplayNameFromLookupId(
      studentsMap,
      recipient.contextCardId,
      recipient.name,
    );
    return {
      ...recipient,
      displayName,
      shortLabel: shortName(displayName),
      scheduleUrl: getPersonScheduleUrlFromMessage(recipient.contextCardId, displayName, schoolId),
    };
  });

  return (
    <div className="mx-auto max-w-7xl space-y-4 px-10 pb-12 pt-8">
      {/* ── Header ─────────────────────────────── */}
      <div className="sticky top-0 z-10 -mx-10 flex items-center gap-3 border-b border-border bg-background/80 px-10 pb-5 pt-5 mb-3 backdrop-blur-md">
        <button
          type="button"
          className="inline-flex size-9 items-center justify-center rounded-lg border border-border bg-background text-foreground transition-[background-color,transform] duration-150 hover:bg-accent active:scale-[0.95]"
          onClick={handleBack}
          title={t('beskeder.thread.backTitle')}
        >
          <ArrowLeft size={18} />
        </button>

        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[1.5rem] font-[800] tracking-[-0.02em] text-foreground">{data.threadSubject}</h1>
          <div className="mt-0.5 inline-flex items-center gap-1.5 text-sm text-muted-foreground">
            <Users size={13} className="text-muted-foreground" />
            <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              {recipientEntries.map((recipient, index) => (
                recipient.scheduleUrl ? (
                  <button
                    key={`${recipient.contextCardId}-${recipient.name}-${index}`}
                    type="button"
                    className="truncate text-left transition-[color] duration-150 hover:text-primary"
                    onClick={() => {
                      window.location.href = recipient.scheduleUrl!;
                    }}
                    title={t('beskeder.thread.viewSchedule', { name: recipient.shortLabel })}
                  >
                    {recipient.shortLabel}
                    {index < recipientEntries.length - 1 ? ',' : ''}
                  </button>
                ) : (
                  <span key={`${recipient.contextCardId}-${recipient.name}-${index}`} className="truncate">
                    {recipient.shortLabel}
                    {index < recipientEntries.length - 1 ? ',' : ''}
                  </span>
                )
              ))}
            </div>
          </div>
        </div>

        <div className="inline-flex items-center gap-3">
          <span className="text-sm text-muted-foreground">
            {resolvedThread.messages.length} {resolvedThread.messages.length === 1 ? t('beskeder.thread.message') : t('beskeder.thread.messages')}
          </span>
          <button
            type="button"
            className="inline-flex size-9 items-center justify-center rounded-lg border border-border bg-background text-foreground transition-[background-color,transform] duration-150 hover:bg-accent active:scale-[0.95] disabled:cursor-not-allowed disabled:opacity-60"
            onClick={() => { void performRefresh({ manual: true }); }}
            disabled={refreshing || !!pendingReaction}
            title={t('beskeder.thread.refreshTitle')}
            aria-label={t('beskeder.thread.refreshTitle')}
          >
            <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* ── Messages ───────────────────────────── */}
      <div className="flex-1 space-y-2 py-3 pb-4">
        {resolvedThread.messages.map((entry, idx) => (
          <MessageItem
            key={`${entry.message.timestamp}-${entry.message.senderContextCardId}-${idx}`}
            message={entry.message}
            schoolId={schoolId}
            threadSubject={data.threadSubject}
            index={idx}
            onImageClick={setLightboxItem}
            studentsMap={studentsMap}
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
            pendingEmoji={pendingReaction?.targetKey === entry.locatorKey
              ? pendingReaction.emoji
              : undefined}
            now={relativeTimeNow}
            editState={editing?.target === entry.message.editPostbackTarget ? editing : null}
            editingDisabled={!!editing || !!pendingReaction || sending || !!uploadingFileName || removingIndex !== null}
            editError={editing?.target === entry.message.editPostbackTarget ? error : null}
            onBeginEdit={handleBeginEdit}
            onEditChange={(change) => setEditing((current) => current ? { ...current, ...change } : current)}
            onSaveEdit={handleSaveEdit}
            onCancelEdit={handleCancelEdit}
            onReact={handleReaction}
          />
        ))}
        <div ref={messagesEndRef} />
      </div>

      {/* ── Reply Area ─────────────────────────── */}
      {replyTargets && !editing && (
        <div className="sticky bottom-0 z-10 pt-4 pb-6">
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-[0_-4px_16px_oklch(0_0_0/0.06)]">
          <div className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <Reply size={13} className="text-muted-foreground/50" />
            <span>{t('beskeder.thread.replyLabel')}</span>
          </div>

          <DraftRestoredNotice draft={replyDraft} className="mx-4 mb-2" />
          <WysiwygEditor
            key={editorKey}
            initialBBCode={replyBody}
            placeholder={t('beskeder.thread.replyPlaceholder')}
            onBBCodeChange={(bbcode) => setReplyBody(bbcode)}
            onSubmit={handleSend}
            className="border-0 rounded-none shadow-none focus-within:ring-0 focus-within:border-0"
          />

          {error && (
            <div className="mx-4 mt-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-sm text-destructive">{error}</div>
          )}

          {/* Attached files list */}
          {attachedFiles.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5 px-4 pt-2">
              {attachedFiles.map((file, i) => (
                <span key={`${file.deleteArgument}-${i}`} className="inline-flex items-center gap-1.5 rounded-md bg-primary/8 px-2 py-1 text-sm text-foreground">
                  {removingIndex === i ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Paperclip size={12} />
                  )}
                  <span>{file.name}</span>
                  <button
                    type="button"
                    className="inline-flex size-5 items-center justify-center rounded border border-border bg-background text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent hover:text-foreground"
                    onClick={() => handleRemoveFile(file, i)}
                    disabled={removingIndex !== null}
                    title={t('beskeder.thread.removeAttachmentTitle')}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border/50 px-4 py-2.5">
            <div className="inline-flex items-center gap-2">
              {replyTargets.attachPostbackTarget && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    className="sr-only"
                    onChange={handleFileSelect}
                  />
                  {uploadingFileName ? (
                    <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                      <Loader2 size={14} className="animate-spin" />
                      <span>{t('beskeder.thread.uploading', { fileName: uploadingFileName })}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm font-medium text-muted-foreground transition-[border-color,color,transform] duration-150 hover:border-foreground hover:text-foreground active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
                      onClick={() => fileInputRef.current?.click()}
                      title={t('beskeder.thread.attachFile')}
                      disabled={!!pendingReaction || sending || removingIndex !== null}
                    >
                      <Paperclip size={14} />
                      <span>{t('beskeder.thread.attachFile')}</span>
                    </button>
                  )}
                </>
              )}
              <div
                ref={notifyRef}
                className="empty:hidden [&_select]:rounded-md [&_select]:border [&_select]:border-border [&_select]:bg-background [&_select]:px-2 [&_select]:py-1.5 [&_select]:text-sm [&_select]:text-foreground [&_select]:outline-none [&_select]:focus:border-primary [&_select]:focus:ring-2 [&_select]:focus:ring-primary/15"
              />
            </div>
            <div className="ml-auto inline-flex items-center gap-2">
              <span className="text-sm text-muted-foreground/60">
                {t('beskeder.thread.keyboardHint')}
              </span>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
                onClick={handleSend}
                disabled={!replyBody.trim() || sending || !!uploadingFileName || removingIndex !== null || !!pendingReaction}
              >
                <Send size={15} />
                <span>{sending ? t('beskeder.thread.sending') : t('beskeder.thread.send')}</span>
              </button>
            </div>
          </div>
        </div>
        </div>
      )}

      {/* ── Lightbox (image + PDF) ───────────────────────── */}
      {lightboxItem && (
        <div
          className="animate-[lightbox-fade-in_0.15s_ease-out] fixed inset-0 z-100 flex cursor-pointer items-center justify-center bg-[oklch(0_0_0/0.6)] backdrop-blur-sm"
          onClick={() => setLightboxItem(null)}
        >
          <div
            className={cn(
              "animate-[lightbox-scale-in_0.2s_ease-out] flex cursor-default flex-col overflow-hidden rounded-xl bg-card shadow-[0_24px_80px_-12px_oklch(0_0_0/0.5),0_0_0_1px_oklch(1_0_0/0.08)]",
              lightboxItem.kind === 'pdf'
                ? 'w-[95vw] max-w-[1200px] h-[92vh]'
                : 'max-h-[85vh] max-w-[min(85vw,900px)]',
            )}
            onClick={(e) => e.stopPropagation()}
          >
            {lightboxItem.kind === 'pdf' ? (
              <div className="flex-1 overflow-auto p-4 flex items-center justify-center min-h-0">
                <PdfPreview url={lightboxItem.url} title={lightboxItem.name} />
              </div>
            ) : (
              <img
                src={lightboxItem.url}
                alt={lightboxItem.name}
                className="block max-h-[calc(85vh-3rem)] max-w-full object-contain bg-[oklch(0.12_0_0)]"
              />
            )}
            <div className="flex min-h-11 items-center gap-2 border-t border-border/50 px-3 py-2">
              {lightboxItem.kind === 'pdf'
                ? <FileText size={15} className="shrink-0 text-[oklch(0.54_0.13_265)]" />
                : <FileImage size={15} className="shrink-0 text-[oklch(0.59_0.11_215)]" />
              }
              <div className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground">{lightboxItem.name}</span>
                {(lightboxItem.sizeLabel || lightboxItem.ext) && (
                  <span className="block text-xs font-medium uppercase tracking-[0.01em] text-muted-foreground">
                    {lightboxItem.sizeLabel || lightboxItem.ext.toUpperCase()}
                  </span>
                )}
              </div>
              <a
                href={lightboxItem.url}
                download={lightboxItem.name}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex size-8 items-center justify-center rounded-lg bg-transparent text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent/60 hover:text-foreground"
                title="Download"
              >
                <Download size={15} />
              </a>
              <button
                type="button"
                className="inline-flex size-8 items-center justify-center rounded-lg bg-transparent text-muted-foreground transition-[background-color,color] duration-150 hover:bg-accent/60 hover:text-foreground"
                onClick={() => setLightboxItem(null)}
                title={t('beskeder.thread.close')}
              >
                <X size={16} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
