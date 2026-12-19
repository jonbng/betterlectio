import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { ArrowLeft, Menu, PenSquare } from 'lucide-react';
import { cn } from '@/lib/utils';
import { LIST_MIN_WIDTH } from '@/lib/beskeder-layout';
import { isAppSidebarOpen, setAppSidebarOpen } from '@/lib/beskeder-sidebar-collapse';
import { useTranslation } from '@/lib/i18n';

export type ChatShellMode = 'list' | 'thread' | 'compose';

/**
 * Keeps an element exactly as tall as the window below its top edge, so only
 * the inner panes scroll (works for the sidebar and the horizontal layout).
 */
function useFillViewport(ref: { current: HTMLElement | null }, minHeight = 480, bottomGap = 0) {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const node = ref.current;
        if (!node) return;
        const scroller = document.getElementById('il-lectio-content');
        const scrollTop = scroller && scroller.scrollHeight > scroller.clientHeight ? scroller.scrollTop : 0;
        const top = node.getBoundingClientRect().top + scrollTop;
        // Leave room for the floating feedback button so it never covers the composer.
        const gap = document.querySelector('[data-bl-feedback-root]') ? Math.max(bottomGap, 68) : bottomGap;
        setHeight(Math.max(minHeight, Math.floor(window.innerHeight - Math.max(0, top) - gap)));
      });
    };
    measure();
    const late = window.setTimeout(measure, 1500);
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && el.parentElement) ro.observe(el.parentElement);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(late);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [minHeight, bottomGap]);
  return height;
}

interface ChatShellProps {
  mode: ChatShellMode;
  /** Folder column, shown on wide containers only. */
  rail?: ComponentChildren;
  list: ComponentChildren;
  main: ComponentChildren;
}

/**
 * Mail-app layout for Beskeder: folders | thread list | conversation.
 * Container queries (not viewport breakpoints) decide how many panes fit, so a
 * collapsed or expanded sidebar is accounted for. Breakpoints: see
 * `lib/beskeder-layout.ts` (rail ≥ 1100 px, list + conversation ≥ 720 px).
 */
export function ChatShell({ mode, rail, list, main }: ChatShellProps) {
  const outerRef = useRef<HTMLDivElement>(null);
  const height = useFillViewport(outerRef, 480, 16);

  return (
    <div ref={outerRef} className="@container px-0 pt-0 sm:px-4 sm:pt-4" data-bl-chat-mode={mode}>
      <div
        className={cn(
          'flex min-h-0 overflow-hidden bg-card text-foreground',
          '@min-[640px]:rounded-xl @min-[640px]:border @min-[640px]:border-border @min-[640px]:shadow-[0_1px_2px_oklch(0_0_0/0.04)]',
        )}
        style={height ? { height } : { height: 'calc(100vh - 2rem)' }}
      >
        {rail && (
          <aside data-bl-preflight data-bl-chat-rail className="hidden w-[240px] shrink-0 flex-col border-r border-border bg-muted/35 @min-[1100px]:flex">
            {rail}
          </aside>
        )}
        <section
          data-bl-preflight
          data-bl-chat-list
          className={cn(
            'min-h-0 min-w-0 flex-col border-border @min-[720px]:w-[300px] @min-[720px]:shrink-0 @min-[720px]:border-r @min-[860px]:w-[330px] @min-[1100px]:w-[380px] @min-[1140px]:w-[420px] @min-[1320px]:w-[440px]',
            mode === 'list' ? 'flex flex-1 @min-[720px]:flex-none' : 'hidden @min-[720px]:flex',
          )}
        >
          {list}
        </section>
        <section
          data-bl-chat-main
          className={cn(
            'relative min-h-0 min-w-0 flex-1 flex-col',
            mode === 'list' ? 'hidden @min-[720px]:flex' : 'flex',
          )}
        >
          {main}
        </section>
      </div>
    </div>
  );
}

/** True when the shell currently shows the list pane next to the main pane. */
export function useListVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof window === 'undefined' || window.innerWidth >= 900);
  useLayoutEffect(() => {
    const update = () => {
      const shell = document.querySelector('[data-bl-chat-mode]') as HTMLElement | null;
      setVisible((shell?.clientWidth ?? window.innerWidth) >= LIST_MIN_WIDTH);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return visible;
}

/**
 * Menu button that brings the collapsed app sidebar back as an overlay. Only
 * displayed on narrow windows with the sidebar layout (CSS in
 * `lib/beskeder-sidebar-collapse.ts`), so it carries no display utility.
 */
export function SidebarToggle() {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-bl-sidebar-toggle
      onClick={() => setAppSidebarOpen(!isAppSidebarOpen())}
      aria-label={t('beskeder.v3.showMenu')}
      title={t('beskeder.v3.showMenu')}
      className="size-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      <Menu size={18} />
    </button>
  );
}

/**
 * Single-pane only (< 720 px shell): a clear way back to the list, with the
 * folder it returns to, plus "Ny besked". Hidden whenever the list is visible.
 */
export function BackToListBar({
  folderName,
  onBack,
  onCompose,
  backLabel,
  composeLabel,
}: {
  folderName: string;
  onBack: () => void;
  onCompose?: () => void;
  backLabel: string;
  composeLabel: string;
}) {
  return (
    <div data-bl-back-to-list className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-2 @min-[720px]:hidden">
      <SidebarToggle />
      <button
        type="button"
        onClick={onBack}
        className="inline-flex h-10 min-w-0 items-center gap-1.5 rounded-lg px-2 text-lg font-semibold text-foreground transition-colors hover:bg-muted"
      >
        <ArrowLeft size={18} className="shrink-0" />
        <span>{backLabel}</span>
        {folderName && <span className="truncate font-normal text-muted-foreground">· {folderName}</span>}
      </button>
      {onCompose && (
        <button
          type="button"
          onClick={onCompose}
          data-bl-new-message
          className="ml-auto inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary-solid px-3 text-base font-semibold text-primary-foreground transition-[opacity,transform] hover:opacity-90 active:scale-[0.97]"
        >
          <PenSquare size={15} />
          {composeLabel}
        </button>
      )}
    </div>
  );
}
