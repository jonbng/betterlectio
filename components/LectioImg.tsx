import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import { useLectioImageSrc } from '@/lib/use-lectio-image';

type LectioImgProps = Omit<JSX.IntrinsicElements['img'], 'src'> & {
  src?: string | null;
  /** Tried once when `src` fails to load (e.g. the Lectio portrait behind a custom picture). */
  fallbackSrc?: string | null;
};

/**
 * Drop-in `<img>` for images that may be Lectio-hosted: the source goes
 * through the session-safe image gate (lib/use-lectio-image.ts). Non-Lectio
 * URLs pass straight through. Never set `.src` on it imperatively: that
 * would bypass the gate.
 */
export function LectioImg({ src, fallbackSrc, onError, ...props }: LectioImgProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const useFallback = !!fallbackSrc && !!src && failedSrc === src;
  const effective = useFallback ? fallbackSrc : src;
  const gated = useLectioImageSrc(effective);
  return (
    <img
      {...props}
      src={gated}
      onError={(event) => {
        if (fallbackSrc && src && !useFallback && fallbackSrc !== src) {
          setFailedSrc(src);
          return;
        }
        onError?.(event);
      }}
    />
  );
}
