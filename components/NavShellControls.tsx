import { Search } from 'lucide-react';
import { useTranslation } from '@/lib/i18n';
import { formatShortcut } from '@/lib/platform-keys';
import { cn } from '@/lib/utils';

/** The shell's main content: `#il-lectio-content` in both layouts. */
const MAIN_CONTENT_ID = 'il-lectio-content';

export function openCommandPalette() {
  window.dispatchEvent(new CustomEvent('betterlectio:openCommandPalette'));
}

/**
 * "Spring til indhold": the first focusable element of the shell. Visually
 * hidden until it gets keyboard focus; activating it moves focus into the
 * page content so keyboard and screen-reader users skip the navigation.
 */
export function SkipToContentLink() {
  const { t } = useTranslation();
  return (
    <a
      href={`#${MAIN_CONTENT_ID}`}
      data-bl-skip-link
      onClick={(event) => {
        const target = document.getElementById(MAIN_CONTENT_ID);
        if (!target) return;
        event.preventDefault();
        if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
        // The container itself is not a control; its focus ring would frame
        // the whole page.
        target.style.outline = 'none';
        target.focus({ preventScroll: true });
        target.scrollTop = 0;
      }}
      className={cn(
        'sr-only no-underline',
        'focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[2147483001] focus:rounded-lg focus:bg-primary focus:px-4 focus:py-2.5',
        'focus:text-sm focus:font-semibold focus:text-primary-foreground focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2',
      )}
    >
      {t('navShell.skipToContent')}
    </a>
  );
}

/**
 * Opens the ⌘K / Ctrl+K palette for mouse and touch users. `compact` is an
 * icon-only square (icon rail, narrow top bar) whose name is in aria-label
 * and title.
 */
export function PaletteSearchButton({ compact = false, className }: { compact?: boolean; className?: string }) {
  const { t } = useTranslation();
  const shortcut = formatShortcut(['mod', 'K']);
  return (
    <button
      type="button"
      onClick={openCommandPalette}
      aria-label={t('navShell.searchAria', { shortcut })}
      title={compact ? t('navShell.searchAria', { shortcut }) : t('navShell.searchTooltip')}
      aria-keyshortcuts="Control+K Meta+K"
      data-bl-palette-button
      className={cn(
        'flex cursor-pointer items-center rounded-lg border border-sidebar-border bg-background/70 text-left text-sm text-muted-foreground',
        'transition-[color,background-color,border-color] duration-150 hover:border-primary/30 hover:bg-background hover:text-foreground',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        compact ? 'size-9 justify-center' : 'h-9 w-full gap-2 px-2.5',
        className,
      )}
    >
      <Search className="size-4 shrink-0 opacity-80" aria-hidden="true" />
      {!compact && (
        <>
          <span className="min-w-0 flex-1 truncate">{t('navShell.search')}</span>
          <kbd className="shrink-0 rounded border border-border bg-muted px-1.5 py-px font-sans text-xs text-muted-foreground">
            {shortcut}
          </kbd>
        </>
      )}
    </button>
  );
}
