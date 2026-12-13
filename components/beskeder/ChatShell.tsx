import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { cn } from '@/lib/utils';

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
 * collapsed or expanded sidebar is accounted for.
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
          <aside data-bl-preflight className="hidden w-[208px] shrink-0 flex-col border-r border-border bg-muted/35 @min-[1120px]:flex">
            {rail}
          </aside>
        )}
        <section
          data-bl-preflight
          className={cn(
            'min-h-0 min-w-0 flex-col border-border @min-[760px]:w-[340px] @min-[760px]:shrink-0 @min-[760px]:border-r @min-[1320px]:w-[372px]',
            mode === 'list' ? 'flex flex-1 @min-[760px]:flex-none' : 'hidden @min-[760px]:flex',
          )}
        >
          {list}
        </section>
        <section
          className={cn(
            'relative min-h-0 min-w-0 flex-1 flex-col',
            mode === 'list' ? 'hidden @min-[760px]:flex' : 'flex',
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
      setVisible((shell?.clientWidth ?? window.innerWidth) >= 760);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return visible;
}
