/**
 * QR decoding for the Supabase auth bootstrap, run in the background so the
 * ~127 KB jsQR decoder is not bundled into (and re-parsed by) the content
 * scripts on every Lectio navigation. The content script still loads the
 * Lectio QR image and reads its pixels (that needs the page's origin and
 * cookies); only the RGBA buffer crosses the message boundary.
 */

export const QR_DECODE_MESSAGE_TYPE = 'bl-qr:decode';

export interface QrDecodeMessage {
  type: typeof QR_DECODE_MESSAGE_TYPE;
  width: number;
  height: number;
  /** Base64 of the raw RGBA bytes (Chrome JSON-serialises messages). */
  rgba: string;
}

export interface QrDecodeResponse {
  ok: boolean;
  data: string | null;
}

/** Upper bound on accepted images (Lectio's QR is a few hundred px wide). */
const MAX_PIXELS = 4096 * 4096;

export function bytesToBase64(bytes: Uint8Array | Uint8ClampedArray): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(
      null,
      bytes.subarray(i, i + chunk) as unknown as number[],
    );
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8ClampedArray {
  const binary = atob(base64);
  const out = new Uint8ClampedArray(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Validate a decode request; returns the pixel buffer or null. */
export function readQrDecodeMessage(message: unknown): { data: Uint8ClampedArray; width: number; height: number } | null {
  const msg = message as Partial<QrDecodeMessage> | null;
  if (!msg || msg.type !== QR_DECODE_MESSAGE_TYPE) return null;
  const { width, height, rgba } = msg;
  if (!Number.isInteger(width) || !Number.isInteger(height) || typeof rgba !== 'string') return null;
  if (width! <= 0 || height! <= 0 || width! * height! > MAX_PIXELS) return null;
  const data = base64ToBytes(rgba);
  if (data.length !== width! * height! * 4) return null;
  return { data, width: width!, height: height! };
}
