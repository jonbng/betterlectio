// Message-specific wrappers around `useDraft` so message UIs (current
// BeskederThreadView/BeskederCompose and the chat redesign) need only a few
// lines each. They encode the write-safety re-check data in the draft marker:
// a restored "may have been sent" draft re-arms the component's pending check,
// so the next Send looks in Lectio first instead of posting a duplicate.

import { useCallback, useRef } from 'preact/hooks';
import { draftContext, hashString } from '@/lib/drafts';
import { useDraft, type DraftHandle } from '@/lib/use-draft';
import { replyLanded } from '@/lib/write-verify';

const EMPTY_REPLY = { body: '' };

/** Lectio canonicalizes open threads to `?type=visbesked&id=<threadId>`. */
export function threadDraftContext(threadSubject: string, search: string = window.location.search): string {
  const id = new URLSearchParams(search).get('id');
  return id ? draftContext('thread', id) : draftContext('thread-subject', threadSubject);
}

export interface PendingReplyCheck {
  body: string;
  /** Number of thread messages seen before the uncertain send. */
  beforeCount: number;
}

function parseCount(marker: string | undefined): number | null {
  if (marker === undefined || !/^\d{1,6}$/.test(marker)) return null;
  return Number(marker);
}

export function useReplyDraft(options: {
  context: string | null;
  body: string;
  enabled: boolean;
  messages: ReadonlyArray<{ content: string }>;
  /** Put the text back (and remount the editor); re-arm the pending check if given. */
  onRestore: (body: string, pending: PendingReplyCheck | null) => void;
}): DraftHandle & { markReplyMaybeSent: (beforeCount: number) => void } {
  const messagesRef = useRef(options.messages);
  messagesRef.current = options.messages;
  const draft = useDraft({
    context: options.context,
    fields: { body: options.body },
    baseline: EMPTY_REPLY,
    enabled: options.enabled,
    onRestore: (fields, stored) => {
      const count = stored?.maybeSent ? parseCount(stored.marker) : null;
      options.onRestore(fields.body ?? '', count === null ? null : { body: fields.body ?? '', beforeCount: count });
    },
    isAlreadySent: (stored) => {
      const count = parseCount(stored.marker);
      const messages = messagesRef.current;
      if (count === null || count > messages.length) return false;
      return replyLanded(messages.slice(0, count), messages, stored.fields.body ?? '');
    },
  });
  const { markMaybeSent } = draft;
  const markReplyMaybeSent = useCallback(
    (beforeCount: number) => markMaybeSent(String(beforeCount)),
    [markMaybeSent],
  );
  return { ...draft, markReplyMaybeSent };
}

export interface PendingComposeCheck {
  subject: string;
  startedAt: Date;
}

/** New message: one draft per prefilled form (forward etc.) or `compose:new`. */
export function composeDraftContext(initialTitle: string, initialBody: string): string {
  const prefilled = initialTitle.trim() || initialBody.trim();
  return draftContext('compose', prefilled ? `p${hashString(`${initialTitle}\n${initialBody}`)}` : 'new');
}

export function useComposeDraft(options: {
  initialTitle: string;
  initialBody: string;
  title: string;
  body: string;
  onRestore: (title: string, body: string, pending: PendingComposeCheck | null) => void;
}): DraftHandle & { markComposeMaybeSent: (startedAt: Date) => void } {
  const baselineRef = useRef({ title: options.initialTitle, body: options.initialBody });
  const draft = useDraft({
    context: composeDraftContext(options.initialTitle, options.initialBody),
    fields: { title: options.title, body: options.body },
    baseline: baselineRef.current,
    onRestore: (fields, stored) => {
      const startedAt = stored?.maybeSent && stored.marker ? new Date(stored.marker) : null;
      options.onRestore(
        fields.title ?? '',
        fields.body ?? '',
        startedAt && !Number.isNaN(startedAt.getTime()) ? { subject: fields.title ?? '', startedAt } : null,
      );
    },
  });
  const { markMaybeSent } = draft;
  const markComposeMaybeSent = useCallback(
    (startedAt: Date) => markMaybeSent(startedAt.toISOString()),
    [markMaybeSent],
  );
  return { ...draft, markComposeMaybeSent };
}
