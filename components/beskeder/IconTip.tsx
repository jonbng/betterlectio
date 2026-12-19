import type { ComponentChildren } from 'preact';
import { cn } from '@/lib/utils';

/**
 * Visible name for an icon-only button: a small label above it on hover and
 * on keyboard focus. The button carries the same text as its aria-label, so
 * the label is aria-hidden. Plain CSS instead of the Radix tooltip, which
 * closes right after opening in this preact/compat build (see AppSidebar's
 * RailTooltip), and instead of `title`, which shows late and never on focus.
 * Start-aligned so it is not clipped by a rounded `overflow-hidden` composer.
 */
export function IconTip({ label, align = 'start', className, tipClassName, children }: {
  label: string;
  align?: 'start' | 'end';
  className?: string;
  /** E.g. hide the tip while the button shows its text label. */
  tipClassName?: string;
  children: ComponentChildren;
}) {
  return (
    <span className={cn('group/tip relative inline-flex', className)}>
      {children}
      <span
        aria-hidden="true"
        data-bl-icon-tip
        className={cn(
          'pointer-events-none absolute bottom-[calc(100%+6px)] z-50 whitespace-nowrap rounded-md bg-foreground px-2.5 py-1 text-sm font-medium text-background opacity-0 shadow-md transition-opacity duration-100',
          'group-hover/tip:opacity-100 group-has-[:focus-visible]/tip:opacity-100 group-has-[:disabled]/tip:hidden motion-reduce:transition-none',
          align === 'start' ? 'left-0' : 'right-0',
          tipClassName,
        )}
      >
        {label}
      </span>
    </span>
  );
}
