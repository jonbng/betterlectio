import { useEffect, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { ExternalLink, Star, X } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import type { StoreListing } from '@/lib/product-prompts';
import { keyEventRoot } from '@/lib/key-events';

const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';

/**
 * A small, non-blocking card asking for a store review. Shown once ever
 * (ProductPromptsHost decides when); both buttons and the close button end it.
 */
export function RatingPrompt({ listing, onAnswer }: { listing: StoreListing; onAnswer: (answer: 'rate' | 'dismiss') => void }) {
  const { t } = useTranslation();
  const [entered, setEntered] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(media.matches);
    requestAnimationFrame(() => requestAnimationFrame(() => setEntered(true)));
  }, []);

  const finish = (answer: 'rate' | 'dismiss') => {
    if (exiting) return;
    if (answer === 'rate') window.open(listing.url, '_blank', 'noopener,noreferrer');
    setExiting(true);
    window.setTimeout(() => onAnswer(answer), reduced ? 0 : 160);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') finish('dismiss'); };
    keyEventRoot().addEventListener('keydown', onKey);
    return () => keyEventRoot().removeEventListener('keydown', onKey);
  });

  const visible = entered && !exiting;
  const card = (
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-[250] flex justify-center sm:inset-x-auto sm:right-5">
      <section
        role="dialog"
        aria-modal="false"
        aria-labelledby="bl-rating-title"
        aria-describedby="bl-rating-body"
        className="pointer-events-auto w-[min(380px,calc(100vw-2rem))] rounded-2xl border bg-background p-4 text-foreground shadow-[0_2px_8px_oklch(0_0_0/0.08),0_24px_72px_oklch(0_0_0/0.2)]"
        style={{
          opacity: visible ? 1 : 0,
          transform: reduced || visible ? 'translateY(0)' : 'translateY(8px)',
          transition: reduced ? 'opacity 120ms ease' : `opacity 200ms ${EASE_OUT}, transform 220ms ${EASE_OUT}`,
        }}
      >
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[oklch(0.95_0.06_85)] text-[oklch(0.55_0.14_75)] dark:bg-[oklch(0.3_0.05_80)] dark:text-[oklch(0.85_0.13_85)]">
            <Star className="size-4 fill-current" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="bl-rating-title" className="m-0 text-base font-semibold">{t('ratingPrompt.title')}</h2>
            <p id="bl-rating-body" className="m-0 mt-1 text-sm text-muted-foreground text-pretty">
              {t('ratingPrompt.body', { store: listing.name })}
            </p>
          </div>
          <button
            type="button"
            onClick={() => finish('dismiss')}
            aria-label={t('ratingPrompt.close')}
            className="-mr-1 -mt-1 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-[background-color,color] duration-150 hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-3 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => finish('dismiss')}
            className="inline-flex h-9 cursor-pointer items-center rounded-lg px-3 text-sm font-medium text-muted-foreground transition-[background-color,color] duration-150 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {t('ratingPrompt.later')}
          </button>
          <button
            type="button"
            onClick={() => finish('rate')}
            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground transition-[opacity,transform] duration-150 hover:opacity-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.98]"
          >
            {t('ratingPrompt.rate')}
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </section>
    </div>
  );
  return createPortal(card, document.getElementById('il-root') || document.body);
}
