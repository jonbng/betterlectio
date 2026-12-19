// ── Which pastes are file pastes ────────────────────────────────────────
//
// Office apps (Excel, OneNote, PowerPoint, Word on macOS) put a picture of
// the copied text on the clipboard next to the text itself, and browsers show
// that picture in clipboardData.files. Treating those pastes as files would
// lose the text and upload an "image.png" nobody asked for. So the clipboard
// counts as a file paste only when it carries no text at all, like a
// screenshot or an image copied on its own.

export interface ClipboardLike {
  files?: ArrayLike<File> | null;
  getData(type: string): string;
}

function htmlHasText(html: string): boolean {
  if (!html) return false;
  // Drop markup, comments and the bits that never render as text (Office
  // wraps a fragment in <style>/<xml> blocks), then look for any letter.
  const text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(style|script|xml|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ');
  return text.trim().length > 0;
}

/** The files to attach for this paste, or null when it should paste as text/HTML. */
export function pastedFilesToAttach(data: ClipboardLike | null | undefined): File[] | null {
  if (!data) return null;
  const files = Array.from(data.files ?? []);
  if (files.length === 0) return null;
  const text = data.getData('text/plain') ?? '';
  if (text.trim().length > 0) return null;
  if (htmlHasText(data.getData('text/html') ?? '')) return null;
  return files;
}
