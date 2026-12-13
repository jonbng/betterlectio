// Session-safe sources for Lectio-hosted images (profile pictures, QR codes,
// attachments, document previews). See `imageSrc` in lib/lectio-fetch.ts:
// while the Lectio session may have idled out, a plain <img> load would
// present the single-use autologin key in parallel with our queued requests
// and trip Lectio's reuse detector, so such images wait for the queue.
//
// The common case (fresh session, or a non-Lectio URL) is synchronous: the
// first render already gets the URL, exactly like a plain `src`.

import { useEffect, useRef, useState } from 'preact/hooks';
import { lectioImageSrc, lectioImageSrcNow } from './lectio-fetch';

/** Gated `src` for an `<img>`; `undefined` while it must wait (render a placeholder). */
export function useLectioImageSrc(url: string | null | undefined): string | undefined {
  const [, setVersion] = useState(0);
  // Once an element got a source it keeps it: an image already on screen
  // must not blank out (and refetch) when the session later goes stale.
  const latched = useRef<{ url: string; src: string } | null>(null);

  let src: string | null = null;
  if (url) {
    if (latched.current?.url === url) src = latched.current.src;
    else {
      src = lectioImageSrcNow(url);
      latched.current = src === null ? null : { url, src };
    }
  } else {
    latched.current = null;
  }

  const waiting = !!url && src === null;
  useEffect(() => {
    if (!url || !waiting) return;
    let cancelled = false;
    void lectioImageSrc(url).then((resolved) => {
      if (cancelled || !resolved) return;
      latched.current = { url, src: resolved };
      setVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [url, waiting]);

  return src ?? undefined;
}
