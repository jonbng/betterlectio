import { useEffect, useRef, useState } from 'preact/hooks';
import {
  fetchPictureUrl,
  getCachedPictureUrl,
  isPictureCacheStale,
} from '@/lib/findskema-storage';
import { getInitials, nameToHue } from '@/lib/beskeder-helpers';
import { getPictureUrlFromLookupId, type StudentsMap } from '@/lib/supabase/student-lookup';
import { cn } from '@/lib/utils';
import { LectioImg } from '@/components/LectioImg';

interface ChatAvatarProps {
  name: string;
  contextCardId?: string | null;
  schoolId: string;
  studentsMap: StudentsMap | null;
  /** Pixel size; the initials scale with it. */
  size?: number;
  className?: string;
  /** The name Lectio itself rendered (name protection for custom pictures). */
  lectioName?: string;
  /**
   * List rows: fetch the Lectio picture only once the row is on screen, on
   * the background lane, and only while the list's budget lasts.
   */
  lazy?: AvatarBudget;
}

/** Context-card fetches one list render may start (spec: max 6). */
export interface AvatarBudget {
  left: number;
}

export function createAvatarBudget(max = 6): AvatarBudget {
  return { left: max };
}

/**
 * One avatar for the whole Beskeder view: approved custom picture (Supabase),
 * then the authenticated Lectio picture (cached), then coloured initials.
 */
export function ChatAvatar({ name, contextCardId, schoolId, studentsMap, size = 36, className, lectioName, lazy }: ChatAvatarProps) {
  const id = contextCardId || '';
  const preferred = id ? getPictureUrlFromLookupId(studentsMap, id, null, lectioName) : null;
  const [pictureUrl, setPictureUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const fetchedRef = useRef<string | null>(null);
  const placeholderRef = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(!lazy);

  useEffect(() => {
    if (!lazy || visible) return;
    const el = placeholderRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [lazy, visible]);

  useEffect(() => {
    if (preferred) {
      setFailed(false);
      setPictureUrl(preferred);
      fetchedRef.current = null;
      return;
    }
    if (!id) {
      setPictureUrl(null);
      return;
    }
    const key = `${schoolId}:${id}`;
    if (fetchedRef.current === key) return;
    fetchedRef.current = key;
    setFailed(false);
    setPictureUrl(null);

    const cached = getCachedPictureUrl(id, { allowStale: true });
    if (cached !== undefined) {
      if (cached) setPictureUrl(cached);
      if (!isPictureCacheStale(id)) return;
    }
    if (lazy) {
      // Off screen, or this list render already started its share of fetches.
      if (!visible) { fetchedRef.current = null; return; }
      if (lazy.left <= 0) return;
      lazy.left -= 1;
    }
    let cancelled = false;
    fetchPictureUrl(id, schoolId, { lane: lazy ? 'background' : 'page' }).then((url) => {
      if (!cancelled && url) setPictureUrl(url);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [id, preferred, schoolId, visible]);

  const style = { width: size, height: size } as const;

  if (pictureUrl && !failed) {
    return (
      <LectioImg
        src={pictureUrl}
        alt=""
        title={name}
        loading="lazy"
        className={cn('shrink-0 rounded-full bg-muted object-cover object-top', className)}
        style={style}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <span
      ref={placeholderRef}
      aria-hidden="true"
      title={name}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold tracking-[0.02em]',
        '[background:oklch(0.92_0.035_var(--avatar-hue))] text-[oklch(0.38_0.09_var(--avatar-hue))]',
        'dark:[background:oklch(0.3_0.045_var(--avatar-hue))] dark:text-[oklch(0.82_0.07_var(--avatar-hue))]',
        className,
      )}
      style={{ ...style, fontSize: Math.max(9, Math.round(size * 0.36)), '--avatar-hue': nameToHue(name) } as any}
    >
      {getInitials(name)}
    </span>
  );
}

/**
 * Up to three overlapping faces, newest participant last. The overlap stays
 * small (6 px of a 28-30 px face) so centred initials are never covered.
 */
export function AvatarStack({
  people,
  schoolId,
  studentsMap,
  size = 28,
}: {
  people: Array<{ name: string; contextCardId?: string | null }>;
  schoolId: string;
  studentsMap: StudentsMap | null;
  size?: number;
}) {
  const faces = people.slice(0, 3);
  if (faces.length === 1) {
    return <ChatAvatar {...faces[0]} schoolId={schoolId} studentsMap={studentsMap} size={Math.round(size * 1.25)} />;
  }
  return (
    <span className="flex shrink-0 -space-x-1.5" data-bl-avatar-stack>
      {faces.map((p, i) => (
        <ChatAvatar
          key={`${p.contextCardId || p.name}-${i}`}
          {...p}
          schoolId={schoolId}
          studentsMap={studentsMap}
          size={size}
          className="ring-2 ring-card"
        />
      ))}
    </span>
  );
}
