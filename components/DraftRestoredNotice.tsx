import { FileClock, X } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { DraftHandle } from '@/lib/use-draft';

/** Small "Kladde gendannet" line shown after `useDraft` restored a draft. */
export function DraftRestoredNotice({ draft, className }: { draft: DraftHandle; className?: string }) {
  const { t } = useTranslation();
  if (!draft.notice) return null;
  const maybeSent = draft.notice.maybeSent;
  return (
    <div
      role="status"
      className={cn(
        'flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs',
        maybeSent
          ? 'border-[oklch(0.75_0.12_80/0.5)] bg-[oklch(0.75_0.12_80/0.12)] text-foreground'
          : 'border-border bg-muted/50 text-muted-foreground',
        className,
      )}
    >
      <FileClock size={14} className="shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">{maybeSent ? t('drafts.restoredMaybeSent') : t('drafts.restored')}</span>
      <button
        type="button"
        onClick={draft.discard}
        className="shrink-0 rounded px-1.5 py-0.5 font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
      >
        {t('drafts.discard')}
      </button>
      <button
        type="button"
        onClick={draft.dismissNotice}
        aria-label={t('drafts.dismiss')}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <X size={12} />
      </button>
    </div>
  );
}
