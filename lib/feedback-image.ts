/**
 * Make a feedback attachment fit the `feedback-attachments` bucket
 * (JPEG/PNG/WebP, 2 MB). Phone photos, large PNG screenshots and HEIC files
 * used to make the whole submit fail before the message was even sent
 * (feedback 9005e0b7). Anything too big or in another format is re-encoded
 * as a downscaled JPEG; if that is impossible the caller sends the text
 * without the image.
 */

export const FEEDBACK_IMAGE_MAX_BYTES = 1_500_000;
export const FEEDBACK_IMAGE_MAX_EDGE = 2000;
const BUCKET_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export function needsReencode(type: string, size: number): boolean {
  const normalized = type === 'image/jpg' ? 'image/jpeg' : type;
  return !BUCKET_TYPES.has(normalized) || size > FEEDBACK_IMAGE_MAX_BYTES;
}

export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= maxEdge || long <= 0) return { width, height };
  const scale = maxEdge / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/** Returns a bucket-compatible file, or throws when the image cannot be decoded/shrunk. */
export async function prepareFeedbackImage(file: File): Promise<File> {
  if (!needsReencode(file.type, file.size)) return file;

  const bitmap = await createImageBitmap(file);
  try {
    let { width, height } = fitWithin(bitmap.width, bitmap.height, FEEDBACK_IMAGE_MAX_EDGE);
    for (let attempt = 0; attempt < 5; attempt++) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('canvas_unavailable');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      for (const quality of [0.85, 0.7, 0.55]) {
        const blob = await canvasToBlob(canvas, quality);
        if (blob && blob.size <= FEEDBACK_IMAGE_MAX_BYTES) {
          const base = file.name.replace(/\.[^.]+$/, '') || 'billede';
          return new File([blob], `${base}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
        }
      }
      ({ width, height } = fitWithin(width, height, Math.round(Math.max(width, height) * 0.7)));
    }
  } finally {
    bitmap.close();
  }
  throw new Error('image_too_large');
}

/** At most this many images per feedback message (one attachment row each). */
export const FEEDBACK_MAX_IMAGE_COUNT = 3;

/**
 * Which of `incoming` (picked, pasted, dropped or captured) can be added to a
 * message that already has `currentCount` images: images only, never more
 * than `max` in total. Flags say why something was left out.
 */
export function takeFeedbackImages<T extends { type: string }>(
  currentCount: number,
  incoming: readonly T[],
  max = FEEDBACK_MAX_IMAGE_COUNT,
): { accepted: T[]; rejectedType: boolean; overLimit: boolean } {
  const images = incoming.filter((file) => file.type.startsWith('image/'));
  const room = Math.max(0, max - currentCount);
  return {
    accepted: images.slice(0, room),
    rejectedType: images.length < incoming.length,
    overLimit: images.length > room,
  };
}
