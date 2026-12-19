import { sendRpc, sendStorageUpload } from '../client';
import { getDistinctId } from '@/lib/posthog';
import { safeGetManifest } from '@/lib/safe-runtime';
import { FEEDBACK_MAX_IMAGE_COUNT } from '@/lib/feedback-image';

export type FeedbackCategory = 'bug' | 'idea' | 'other';

export type FeedbackSubmitInput = {
  studentId: string;
  schoolId: number;
  category: FeedbackCategory;
  message: string;
  browserInfo?: string;
  lectioVersion?: string;
  /** Single image (older callers). Merged in front of `images`. */
  screenshot?: FeedbackImageUpload | null;
  /** Up to FEEDBACK_MAX_IMAGES images; each becomes its own feedback_attachments row. */
  images?: FeedbackImageUpload[];
};

export type FeedbackImageUpload = {
  /** Base64 without data: prefix */
  base64: string;
  mimeType: string;
  byteSize: number;
  width?: number;
  height?: number;
};

/** Images per ticket from the extension (the database caps a ticket at 5 rows). */
export const FEEDBACK_MAX_IMAGES = FEEDBACK_MAX_IMAGE_COUNT;

export type FeedbackSubmitResult =
  | {
      ok: true;
      feedbackId: string;
      /** First failure, when at least one image did not attach. */
      attachmentError?: string;
      attachedCount?: number;
      failedCount?: number;
    }
  | { ok: false; error: string };

export type MyFeedbackItem = {
  id: string;
  created_at: string;
  last_public_activity_at: string;
  category: FeedbackCategory;
  status: string;
  conversation_state: 'awaiting_staff' | 'awaiting_user' | 'resolved';
  title: string | null;
  message: string;
  platform: string;
  is_unread: boolean;
  last_reply: string | null;
};

export type FeedbackThread = {
  item: MyFeedbackItem;
  comments: Array<{
    id: string;
    created_at: string;
    updated_at: string;
    author_kind: 'user' | 'admin';
    body: string;
  }>;
  status_events: Array<{
    id: string;
    created_at: string;
    from_status: string | null;
    to_status: string;
    note: string | null;
  }>;
};

export async function listMyFeedback(): Promise<MyFeedbackItem[]> {
  const response = await sendRpc('list_my_feedback', {});
  if (!response.ok)
    throw new Error(response.error ?? 'Kunne ikke hente feedback');
  return (response.data ?? []) as MyFeedbackItem[];
}

export async function getMyFeedbackThread(id: string): Promise<FeedbackThread> {
  const response = await sendRpc('get_my_feedback_thread', {
    p_feedback_id: id,
  });
  if (!response.ok)
    throw new Error(response.error ?? 'Kunne ikke hente beskeden');
  if (!response.data) throw new Error('Kunne ikke hente beskeden');
  return response.data as FeedbackThread;
}

export async function replyToFeedback(id: string, body: string): Promise<void> {
  const message = body.trim();
  if (!message) throw new Error('Skriv en besked først');
  const response = await sendRpc('reply_to_feedback', {
    p_feedback_id: id,
    p_body: message.slice(0, 4000),
  });
  if (!response.ok)
    throw new Error(response.error ?? 'Kunne ikke sende svaret');
}

/**
 * Submit private feedback via submit_feedback RPC (+ optional Storage screenshot).
 */
export async function submitFeedback(
  input: FeedbackSubmitInput,
): Promise<FeedbackSubmitResult> {
  const message = input.message.trim();
  if (!message) return { ok: false, error: 'Message required' };
  if (!input.studentId || !Number.isFinite(input.schoolId)) {
    return { ok: false, error: 'Not signed in' };
  }

  const version = safeGetManifest()?.version;
  const context: Record<string, unknown> = {
    app_version: version,
    browser_info: input.browserInfo ?? null,
    lectio_version: input.lectioVersion ?? null,
    locale: typeof navigator !== 'undefined' ? navigator.language : null,
    posthog_distinct_id: getDistinctId(input.studentId),
  };

  const resp = await sendRpc('submit_feedback', {
    p_student_id: input.studentId,
    p_school_id: input.schoolId,
    p_category: input.category,
    p_message: message.slice(0, 4000),
    p_platform: 'extension',
    p_context: context,
  });

  if (!resp.ok) {
    return { ok: false, error: resp.error ?? 'Submit failed' };
  }

  const feedbackId =
    typeof resp.data === 'string' ? resp.data : String(resp.data ?? '');
  if (!feedbackId) {
    return { ok: false, error: 'No feedback id returned' };
  }

  const images = [input.screenshot, ...(input.images ?? [])]
    .filter((image): image is FeedbackImageUpload => Boolean(image?.base64));
  if (images.length === 0) return { ok: true, feedbackId };

  const attached = await attachFeedbackImages(
    { schoolId: input.schoolId, studentId: input.studentId, feedbackId },
    images,
  );
  return attached.failedCount
    ? { ok: true, feedbackId, attachmentError: attached.firstError, attachedCount: attached.attachedCount, failedCount: attached.failedCount }
    : { ok: true, feedbackId, attachedCount: attached.attachedCount, failedCount: 0 };
}

export type FeedbackAttachDeps = {
  upload: typeof sendStorageUpload;
  rpc: typeof sendRpc;
  newId: () => string;
};

const defaultAttachDeps: FeedbackAttachDeps = {
  upload: sendStorageUpload,
  rpc: sendRpc,
  newId: () => crypto.randomUUID(),
};

/**
 * Upload each image and register it as its own `feedback_attachments` row
 * (`register_feedback_attachment`, which already allows several rows per
 * ticket), one after the other, at most FEEDBACK_MAX_IMAGES. A failed image
 * never undoes the ticket or the other images.
 */
export async function attachFeedbackImages(
  target: { schoolId: number; studentId: string; feedbackId: string },
  images: readonly FeedbackImageUpload[],
  deps: FeedbackAttachDeps = defaultAttachDeps,
): Promise<{ attachedCount: number; failedCount: number; firstError?: string }> {
  let attachedCount = 0;
  let firstError: string | undefined;
  const list = images.filter((image) => Boolean(image?.base64)).slice(0, FEEDBACK_MAX_IMAGES);
  for (const image of list) {
    const error = await attachOne(target, image, deps);
    if (error) firstError ??= error;
    else attachedCount += 1;
  }
  return { attachedCount, failedCount: list.length - attachedCount, firstError };
}

/** Upload one image and register it; returns an error message or null. */
async function attachOne(
  target: { schoolId: number; studentId: string; feedbackId: string },
  shot: FeedbackImageUpload,
  deps: FeedbackAttachDeps,
): Promise<string | null> {
  const mime = shot.mimeType || 'image/jpeg';
  const ext = mime.includes('png')
    ? 'png'
    : mime.includes('webp')
      ? 'webp'
      : 'jpg';
  // Normalize content-type — some browsers report image/jpg
  const contentType =
    mime === 'image/jpg' || (!mime.startsWith('image/') && ext === 'jpg')
      ? 'image/jpeg'
      : mime;
  // The RPC requires the {school}/{student}/{feedback}/ prefix.
  const path = `${target.schoolId}/${target.studentId}/${target.feedbackId}/${deps.newId()}.${ext}`;
  const upload = await deps.upload({
    bucket: 'feedback-attachments',
    path,
    dataBase64: shot.base64,
    contentType,
  });
  if (!upload.ok) {
    console.warn('[feedback] screenshot upload failed:', upload.error);
    return upload.error || 'Screenshot upload failed';
  }

  const reg = await deps.rpc('register_feedback_attachment', {
    p_feedback_id: target.feedbackId,
    p_kind: 'screenshot',
    p_storage_path: path,
    p_mime_type: contentType,
    p_byte_size: shot.byteSize,
    p_width: shot.width ?? null,
    p_height: shot.height ?? null,
  });
  if (!reg.ok) {
    console.warn('[feedback] register_feedback_attachment failed:', reg.error);
    return reg.error || 'Could not register screenshot';
  }
  return null;
}
