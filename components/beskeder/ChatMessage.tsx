import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import {
  Check, Download, File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo,
  Loader2, MessageSquareShare, Pencil, SmilePlus,
} from 'lucide-react';
import { WysiwygEditor } from '@/components/WysiwygEditor';
import type { LightboxItem } from '@/components/Lightbox';
import { stripSignatures, type ThreadMessage } from '@/lib/beskeder-thread-parser';
import { sanitizeHtml } from '@/lib/sanitize-html';
import { formatMessageDate } from '@/lib/beskeder-helpers';
import { formatEditedTime } from '@/lib/message-edit-audit';
import { quietBodyText, titleAddsInfo, type RunPosition } from '@/lib/beskeder-chat';
import {
  REACTION_EMOJIS,
  sortReactionEmojis,
  type MessageLocator,
  type ParsedReactionCarrier,
  type ReactionEmoji,
  type ReactionGroup,
} from '@/lib/message-reactions';
import { useTranslation } from '@/lib/i18n';
import { keyEventRoot } from '@/lib/key-events';
import { cn } from '@/lib/utils';
import { LectioImg } from '@/components/LectioImg';

// ── Attachments ────────────────────────────────────────────────────────

type AttachmentKind = 'image' | 'document' | 'spreadsheet' | 'archive' | 'code' | 'audio' | 'video' | 'file';

const KIND_BY_EXTENSION: Record<string, AttachmentKind> = {};
const register = (kind: AttachmentKind, exts: string) => exts.split(' ').forEach((ext) => { KIND_BY_EXTENSION[ext] = kind; });
register('image', 'png jpg jpeg gif webp avif heic heif bmp tif tiff svg');
register('document', 'pdf doc docx odt rtf txt md pages ppt pptx odp key');
register('spreadsheet', 'xls xlsx ods csv tsv numbers');
register('archive', 'zip rar 7z tar gz tgz bz2 xz zst');
register('audio', 'mp3 wav ogg m4a aac flac opus wma');
register('video', 'mp4 mov webm mkv avi m4v wmv');
register('code', 'js jsx ts tsx html css scss less json xml yml yaml py java c cc cpp cxx cs go rs php sh bash sql');

export function attachmentExtension(name: string, url: string): string {
  const source = (name.trim() || url).split('?')[0].split('#')[0];
  return source.match(/\.([a-zA-Z0-9]{1,10})$/)?.[1].toLowerCase() ?? '';
}

const KIND_ICON: Record<AttachmentKind, typeof File> = {
  image: FileImage,
  document: FileText,
  spreadsheet: FileSpreadsheet,
  archive: FileArchive,
  code: FileCode,
  audio: FileAudio,
  video: FileVideo,
  file: File,
};

const KIND_TINT: Record<AttachmentKind, string> = {
  image: 'text-[oklch(0.55_0.12_215)] bg-[oklch(0.93_0.035_215)] dark:text-[oklch(0.78_0.1_215)] dark:bg-[oklch(0.3_0.05_215)]',
  document: 'text-[oklch(0.52_0.15_265)] bg-[oklch(0.93_0.035_265)] dark:text-[oklch(0.78_0.11_265)] dark:bg-[oklch(0.3_0.05_265)]',
  spreadsheet: 'text-[oklch(0.52_0.12_150)] bg-[oklch(0.93_0.035_150)] dark:text-[oklch(0.78_0.1_150)] dark:bg-[oklch(0.3_0.05_150)]',
  archive: 'text-[oklch(0.55_0.1_75)] bg-[oklch(0.94_0.035_75)] dark:text-[oklch(0.8_0.09_75)] dark:bg-[oklch(0.3_0.04_75)]',
  code: 'text-[oklch(0.55_0.11_245)] bg-[oklch(0.93_0.035_245)] dark:text-[oklch(0.78_0.1_245)] dark:bg-[oklch(0.3_0.05_245)]',
  audio: 'text-[oklch(0.56_0.12_330)] bg-[oklch(0.93_0.035_330)] dark:text-[oklch(0.8_0.1_330)] dark:bg-[oklch(0.3_0.05_330)]',
  video: 'text-[oklch(0.55_0.14_20)] bg-[oklch(0.93_0.035_20)] dark:text-[oklch(0.8_0.1_20)] dark:bg-[oklch(0.3_0.05_20)]',
  file: 'text-muted-foreground bg-muted',
};

function Attachment({ att, onOpen }: { att: ThreadMessage['attachments'][number]; onOpen: (item: LightboxItem) => void }) {
  const { t } = useTranslation();
  const ext = attachmentExtension(att.name, att.url);
  const kind = KIND_BY_EXTENSION[ext] || 'file';
  const Icon = KIND_ICON[kind];
  const meta = att.sizeLabel || (ext ? ext.toUpperCase() : t('beskeder.thread.fileLabel'));

  if (kind === 'image') {
    return (
      <button
        type="button"
        onClick={() => onOpen({ url: att.url, name: att.name, sizeLabel: att.sizeLabel, ext, kind: 'image' })}
        className="group/att block max-w-[280px] overflow-hidden rounded-2xl border border-border bg-muted text-left"
        title={att.name}
      >
        <LectioImg src={att.url} alt={att.name} loading="lazy" className="block max-h-64 w-full cursor-zoom-in object-cover transition-opacity group-hover/att:opacity-90" />
        <span className="flex items-center gap-1.5 px-2.5 py-1.5 text-base text-muted-foreground">
          <FileImage size={13} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{att.name}</span>
        </span>
      </button>
    );
  }

  const inner = (
    <>
      <span className={cn('inline-flex size-10 shrink-0 items-center justify-center rounded-xl', KIND_TINT[kind])}>
        <Icon size={17} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-lg font-medium text-foreground">{att.name}</span>
        <span className="block text-sm font-medium uppercase tracking-wide text-muted-foreground">{meta}</span>
      </span>
      <Download size={15} className="shrink-0 text-muted-foreground" />
    </>
  );
  const className = 'flex w-[260px] max-w-full items-center gap-2.5 rounded-2xl border border-border bg-card px-2.5 py-2 text-left no-underline transition-[border-color,background-color] hover:border-primary/40 hover:bg-muted/60';

  if (ext === 'pdf') {
    return (
      <button type="button" className={className} title={att.name} onClick={() => onOpen({ url: att.url, name: att.name, sizeLabel: att.sizeLabel, ext, kind: 'pdf' })}>
        {inner}
      </button>
    );
  }
  return (
    <a href={att.url} target="_blank" rel="noopener noreferrer" className={className} title={att.name}>
      {inner}
    </a>
  );
}

// ── Bubble ─────────────────────────────────────────────────────────────

export interface EditState {
  loading: boolean;
  saving: boolean;
  title: string;
  body: string;
  signature: string;
  originalTitle: string;
  originalBody: string;
}

const RICH_TEXT = cn(
  'wrap-anywhere text-xl leading-[1.45]',
  '[&_p]:my-1.5 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0',
  '[&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5',
  '[&_blockquote]:my-1.5 [&_blockquote]:border-l-2 [&_blockquote]:border-current/30 [&_blockquote]:pl-3 [&_blockquote]:opacity-85',
  '[&_img]:my-1 [&_img]:max-h-80 [&_img]:max-w-full [&_img]:rounded-lg',
  '[&_a]:underline [&_a]:underline-offset-2 [&_a]:decoration-1 hover:[&_a]:decoration-2',
);

function bubbleCorners(own: boolean, position: RunPosition): string {
  if (position === 'single') return '';
  if (own) {
    if (position === 'first') return 'rounded-br-md';
    if (position === 'middle') return 'rounded-r-md';
    return 'rounded-tr-md';
  }
  if (position === 'first') return 'rounded-bl-md';
  if (position === 'middle') return 'rounded-l-md';
  return 'rounded-tl-md';
}

/** Has something to show inside a bubble (text or an inline image). */
export function hasVisibleContent(html: string): boolean {
  if (/<img\b/i.test(html)) return true;
  return html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim().length > 0;
}

interface MessageBubbleProps {
  message: ThreadMessage;
  own: boolean;
  position: RunPosition;
  threadSubject: string;
  now: Date;
  onOpenAttachment: (item: LightboxItem) => void;
  locator: MessageLocator | null;
  reactionGroups: ReactionGroup[];
  ownReaction: ReactionEmoji | null;
  ownCarrier: ParsedReactionCarrier<ThreadMessage> | null;
  canReact: boolean;
  reactionPending: boolean;
  pendingEmoji: ReactionEmoji | null | undefined;
  onReact: (
    locator: MessageLocator,
    emoji: ReactionEmoji,
    ownReaction: ReactionEmoji | null,
    ownCarrier: ParsedReactionCarrier<ThreadMessage> | null,
  ) => void;
  editState: EditState | null;
  editingDisabled: boolean;
  editError: string | null;
  onBeginEdit: (message: ThreadMessage) => void;
  onEditChange: (change: { title?: string; body?: string }) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  /** Other people's messages: "Skriv privat til <fornavn>". */
  onWritePrivately?: () => void;
  writePrivatelyLabel?: string;
}

export function MessageBubble(props: MessageBubbleProps) {
  const {
    message, own, position, threadSubject, now, onOpenAttachment, locator, reactionGroups, ownReaction, ownCarrier,
    canReact, reactionPending, pendingEmoji, onReact, editState, editingDisabled, editError, onBeginEdit,
    onWritePrivately, writePrivatelyLabel,
  } = props;
  const { t, locale } = useTranslation();
  const [pickerOpen, setPickerOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

  const html = useMemo(() => sanitizeHtml(stripSignatures(message.content)), [message.content]);
  const showTitle = titleAddsInfo(message.title, threadSubject);
  const hasText = hasVisibleContent(html);
  // Nothing left once the signature is stripped (and nothing else to show):
  // show the signature itself in quiet text, or "(tom besked)", never an empty gap.
  const quietText = !hasText && !showTitle && message.attachments.length === 0
    ? (quietBodyText(message.content) || t('beskeder.v3.emptyMessage'))
    : null;
  const fullTime = formatMessageDate(message.date, message.timestamp);
  const edited = message.editedAt ? formatEditedTime(message.editedAt, now, locale) : null;
  const editedLabel = edited?.kind === 'justNow'
    ? t('beskeder.thread.editedJustNow')
    : edited ? t('beskeder.thread.editedAt', { time: edited.value }) : null;

  useEffect(() => {
    if (!pickerOpen) return;
    const close = (e: PointerEvent) => { if (!rowRef.current?.contains(e.target as Node)) setPickerOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setPickerOpen(false); };
    document.addEventListener('pointerdown', close);
    keyEventRoot().addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', close);
      keyEventRoot().removeEventListener('keydown', esc);
    };
  }, [pickerOpen]);

  useEffect(() => { if (!canReact) setPickerOpen(false); }, [canReact]);

  const groups = useMemo(() => {
    if (pendingEmoji === undefined) return reactionGroups;
    const byEmoji = new Map<ReactionEmoji, ReactionGroup>();
    for (const group of reactionGroups) {
      const reactors = group.reactors.filter((reactor) => !reactor.isOwn);
      if (reactors.length) byEmoji.set(group.emoji, { ...group, reactors });
    }
    if (pendingEmoji !== null) {
      const group = byEmoji.get(pendingEmoji) ?? { emoji: pendingEmoji, reactors: [] };
      byEmoji.set(pendingEmoji, { ...group, reactors: [...group.reactors, { key: 'pending-own', name: t('beskeder.thread.you'), isOwn: true }] });
    }
    return sortReactionEmojis(byEmoji.keys()).map((emoji) => byEmoji.get(emoji)!);
  }, [reactionGroups, pendingEmoji, t]);

  const react = (emoji: ReactionEmoji) => {
    if (!locator || !canReact) return;
    setPickerOpen(false);
    onReact(locator, emoji, ownReaction, ownCarrier);
  };

  const canEdit = own && !!message.editPostbackTarget && !editState;

  if (editState) {
    return <EditCard {...props} editState={editState} editError={editError} />;
  }

  return (
    <div className={cn('group/msg flex w-full flex-col', own ? 'items-end' : 'items-start')}>
      <div ref={rowRef} className={cn('relative flex max-w-[min(78%,640px)] items-center gap-1.5 @max-[520px]:max-w-[90%]', own && 'flex-row-reverse')}>
        {(hasText || showTitle) ? (
          <div
            title={fullTime}
            data-bl-own-bubble={own ? '' : undefined}
            className={cn(
              'min-w-0 rounded-[18px] px-3.5 py-2',
              own ? 'bg-primary-solid text-primary-foreground [&_a]:text-primary-foreground' : 'bg-muted text-foreground [&_a]:text-primary',
              bubbleCorners(own, position),
            )}
          >
            {showTitle && <div className="mb-0.5 text-xl font-semibold leading-snug">{message.title}</div>}
            {hasText && <div className={RICH_TEXT} dangerouslySetInnerHTML={{ __html: html }} />}
          </div>
        ) : quietText ? (
          <div
            title={fullTime}
            data-bl-quiet-bubble
            className={cn('min-w-0 rounded-[18px] border border-dashed border-border px-3.5 py-1.5 text-base italic text-muted-foreground', bubbleCorners(own, position))}
          >
            {quietText}
          </div>
        ) : (
          <span className="sr-only">{fullTime}</span>
        )}

        {(locator || canEdit || onWritePrivately) && (
          <div
            className={cn(
              'flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/msg:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100',
              (pickerOpen || reactionPending) && 'opacity-100',
            )}
            role="toolbar"
            aria-label={t('beskeder.chat.messageActions')}
          >
            {locator && (
              <BarButton
                label={canReact ? t('beskeder.thread.addReaction') : t('beskeder.thread.reactionUnavailable')}
                disabled={!canReact}
                expanded={pickerOpen}
                onClick={() => setPickerOpen((v) => !v)}
              >
                {reactionPending ? <Loader2 size={15} className="animate-spin" /> : <SmilePlus size={16} />}
              </BarButton>
            )}
            {canEdit && (
              <BarButton label={t('beskeder.thread.edit')} disabled={editingDisabled} onClick={() => onBeginEdit(message)}>
                <Pencil size={15} />
              </BarButton>
            )}
            {!own && onWritePrivately && (
              <BarButton label={writePrivatelyLabel || ''} onClick={onWritePrivately}>
                <MessageSquareShare size={15} />
              </BarButton>
            )}
          </div>
        )}
        {pickerOpen && locator && canReact && (
          <div
            role="menu"
            aria-label={t('beskeder.thread.reactionPicker')}
            className={cn(
              'absolute bottom-[calc(100%+4px)] z-30 flex items-center gap-0.5 rounded-full border border-border bg-popover p-1 shadow-[0_12px_32px_-12px_oklch(0_0_0/0.4)] animate-[thread-msg-in_0.14s_ease-out_both] motion-reduce:animate-none',
              own ? 'right-0' : 'left-0',
            )}
          >
            {REACTION_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                role="menuitem"
                onClick={() => react(emoji)}
                aria-label={t('beskeder.thread.reactWith', { emoji })}
                className={cn(
                  'inline-flex size-10 items-center justify-center rounded-full text-2xl transition-transform duration-150 hover:scale-110 hover:bg-muted active:scale-95',
                  ownReaction === emoji && 'bg-primary/12 ring-1 ring-primary/30',
                )}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>

      {message.attachments.length > 0 && (
        <div className={cn('mt-1 flex max-w-[min(78%,640px)] flex-wrap gap-1.5', own && 'justify-end')}>
          {message.attachments.map((att, i) => <Attachment key={`${att.url}-${i}`} att={att} onOpen={onOpenAttachment} />)}
        </div>
      )}

      {groups.length > 0 && (
        <div className={cn('relative z-[1] -mt-1.5 flex flex-wrap gap-1', own ? 'mr-2 justify-end' : 'ml-2')}>
          {groups.map((group) => {
            const mine = group.reactors.some((reactor) => reactor.isOwn);
            const names = group.reactors.map((reactor) => reactor.name).join(', ');
            return (
              <button
                key={group.emoji}
                type="button"
                onClick={() => react(group.emoji)}
                disabled={!canReact}
                title={names}
                aria-label={t('beskeder.thread.reactionSummary', { emoji: group.emoji, count: group.reactors.length, names })}
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-full border px-2 text-base font-semibold ring-2 ring-card transition-[background-color,border-color,transform] active:scale-95 disabled:cursor-default',
                  mine ? 'border-primary/40 bg-primary/12 text-primary' : 'border-border bg-card text-foreground hover:bg-muted',
                )}
              >
                <span className="text-lg leading-none">{group.emoji}</span>
                {group.reactors.length > 1 && <span className="tabular-nums">{group.reactors.length}</span>}
                {reactionPending && mine && <Loader2 size={11} className="animate-spin" />}
              </button>
            );
          })}
        </div>
      )}

      {editedLabel && (
        <span className={cn('mt-0.5 px-2 text-sm text-muted-foreground', own && 'text-right')}>{editedLabel}</span>
      )}
    </div>
  );
}

function BarButton({ label, disabled, expanded, onClick, children }: {
  label: string; disabled?: boolean; expanded?: boolean; onClick: () => void; children: ComponentChildren;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground transition-[background-color,color] hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-ring/60"
    >
      {children}
    </button>
  );
}

function EditCard({ message, editState, editError, onEditChange, onSaveEdit, onCancelEdit }: MessageBubbleProps & { editState: EditState }) {
  const { t } = useTranslation();
  const length = editState.body.length + editState.signature.length;
  const unchanged = editState.title === editState.originalTitle && editState.body === editState.originalBody;
  return (
    <div className="flex w-full justify-end">
      <div className="w-full max-w-[min(90%,640px)] overflow-hidden rounded-2xl border border-primary/30 bg-card shadow-[0_12px_36px_-24px_oklch(0.45_0.18_265)]">
        <div className="border-b border-border/70 px-3 py-2">
          <input
            value={editState.title}
            maxLength={100}
            disabled={editState.loading || editState.saving}
            onInput={(event) => onEditChange({ title: event.currentTarget.value })}
            className="w-full bg-transparent text-lg font-semibold text-foreground outline-none placeholder:text-muted-foreground"
            placeholder={t('beskeder.thread.titlePlaceholder')}
          />
        </div>
        {editState.loading ? (
          <div className="flex min-h-28 items-center justify-center gap-2 text-lg text-muted-foreground">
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
          <div className="mx-3 mb-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-base text-destructive" role="alert">
            {editError}
          </div>
        )}
        <div className="flex items-center justify-between border-t border-border/70 px-3 py-2">
          <span className="text-base tabular-nums text-muted-foreground">{length.toLocaleString()} / 100.000</span>
          <div className="flex gap-2">
            <button type="button" className="rounded-lg px-3 py-1.5 text-lg font-medium text-foreground hover:bg-muted" disabled={editState.saving} onClick={onCancelEdit}>
              {t('beskeder.thread.cancel')}
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary-solid px-3 py-1.5 text-lg font-medium text-primary-foreground disabled:opacity-45"
              disabled={editState.loading || editState.saving || length > 100000 || unchanged}
              onClick={onSaveEdit}
            >
              {editState.saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
              {editState.saving ? t('beskeder.thread.saving') : t('beskeder.thread.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The reply being sent, shown faded until Lectio's answer contains it. */
export function PendingBubble({ html }: { html: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex w-full flex-col items-end" aria-live="polite">
      <div className="max-w-[min(78%,640px)] rounded-[18px] bg-primary-solid px-3.5 py-2 text-primary-foreground opacity-60 [&_a]:text-primary-foreground">
        <div className={RICH_TEXT} dangerouslySetInnerHTML={{ __html: html }} />
      </div>
      <span className="mt-0.5 inline-flex items-center gap-1 px-2 text-sm text-muted-foreground">
        <Loader2 size={11} className="animate-spin" /> {t('beskeder.chat.pending')}
      </span>
    </div>
  );
}
