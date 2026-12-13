import { useEffect, useState } from 'preact/hooks';
import { AlarmClock, Bell, BookOpen, Calendar, CalendarCheck, CalendarX, Check, ClipboardList, DoorOpen, GraduationCap, MessageSquare, MessageSquareReply, Settings, UserX } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { markFeedRead, onNotifyStorageChange, readUiState, type NotifyUiState } from '@/lib/notifications/storage';
import type { FeedEntry, NotifyCategory, NotifyType } from '@/lib/notifications/types';

/** Live notification state from extension storage, shared across tabs. */
export function useNotifyUiState(): NotifyUiState | null {
  const [state, setState] = useState<NotifyUiState | null>(null);
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      readUiState().then((next) => alive && setState(next)).catch(() => {});
    };
    refresh();
    const unsubscribe = onNotifyStorageChange(refresh);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  return state;
}

const TYPE_ICONS: Record<NotifyType, typeof Calendar> = {
  schedule: Calendar,
  messages: MessageSquare,
  assignments: ClipboardList,
  grades: GraduationCap,
  absence: UserX,
};

const CATEGORY_ICONS: Record<NotifyCategory, typeof Calendar> = {
  cancelled: CalendarX,
  reinstated: CalendarCheck,
  changed: Calendar,
  room: DoorOpen,
  homework: BookOpen,
  messages: MessageSquare,
  assignments: ClipboardList,
  deadlines: AlarmClock,
  answered: MessageSquareReply,
  grades: GraduationCap,
  absence: UserX,
};

function useRelativeTime() {
  const { t } = useTranslation();
  return (at: number) => {
    const minutes = Math.round((Date.now() - at) / 60_000);
    if (minutes < 1) return t('notifications.justNow');
    if (minutes < 60) return t('notifications.minutesAgo', { n: minutes });
    const hours = Math.round(minutes / 60);
    if (hours < 24) return t('notifications.hoursAgo', { n: hours });
    return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  };
}

function FeedRow({ entry, relative }: { entry: FeedEntry; relative: (at: number) => string }) {
  const { t } = useTranslation();
  const Icon = (entry.category && CATEGORY_ICONS[entry.category]) || TYPE_ICONS[entry.type] || BookOpen;
  const rows = entry.rows ?? [];
  return (
    <div className="group relative">
      <a
        href={entry.url}
        onClick={() => void markFeedRead([entry.id]).catch(() => {})}
        className={cn(
          'flex gap-3 rounded-md px-2.5 py-2 no-underline transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none',
          !entry.read && 'bg-primary/5 pr-9',
        )}
      >
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Icon className="size-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-sm font-medium text-foreground">{entry.title}</span>
            {!entry.read && <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />}
          </span>
          {rows.length > 0 ? (
            <span className="mt-0.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-sm">
              {rows.map((row) => (
                <span key={row.label} className="contents">
                  <span className="text-muted-foreground">{row.label}</span>
                  <span className="min-w-0 truncate tabular-nums text-foreground">
                    <span className="text-muted-foreground line-through decoration-muted-foreground/50">{row.before}</span>
                    <span className="px-1 text-muted-foreground" aria-hidden="true">→</span>
                    <span className="sr-only"> → </span>
                    <span className="font-medium">{row.after}</span>
                  </span>
                </span>
              ))}
            </span>
          ) : (
            <span className="block whitespace-pre-line text-sm text-muted-foreground line-clamp-3">{entry.message}</span>
          )}
          <span className="block text-xs text-muted-foreground">{relative(entry.at)}</span>
        </span>
      </a>
      {!entry.read && (
        <button
          type="button"
          onClick={() => void markFeedRead([entry.id]).catch(() => {})}
          className="absolute top-2 right-2 flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground opacity-0 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 [@media(hover:none)]:opacity-100"
          aria-label={t('notifications.markRead')}
          title={t('notifications.markRead')}
        >
          <Check className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/**
 * Bell with an unread badge and a dropdown of recent Lectio changes. Renders
 * nothing while the feature is off, so users who never opt in see no change.
 */
export function NotificationCenter({
  triggerClassName,
  iconClassName = 'size-[1.1rem]',
  side = 'top',
  align = 'start',
}: {
  triggerClassName?: string;
  iconClassName?: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
}) {
  const { t } = useTranslation();
  const state = useNotifyUiState();
  const relative = useRelativeTime();
  if (!state?.settings.enabled) return null;

  const feed = state.feed.slice(0, 20);
  const unread = state.feed.filter((entry) => !entry.read).length;
  const label = unread > 0 ? `${t('notifications.bellLabel')} (${unread})` : t('notifications.bellLabel');

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={cn('relative', triggerClassName)} aria-label={label} title={label}>
          <Bell className={iconClassName} />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[0.625rem] font-semibold leading-none text-primary-foreground tabular-nums">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side} align={align} sideOffset={8} className="w-88 max-w-[calc(100vw-2rem)] p-0">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2.5">
          <span className="text-sm font-semibold text-foreground">{t('notifications.centerTitle')}</span>
          <span className="flex items-center gap-1">
            {unread > 0 && (
              <button
                type="button"
                onClick={() => void markFeedRead().catch(() => {})}
                className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-primary hover:bg-accent"
              >
                {t('notifications.markAllRead')}
              </button>
            )}
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('betterlectio:openSettings', { detail: { section: 'notifications' } }))}
              className="flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label={t('settings.nav.notifications')}
              title={t('settings.nav.notifications')}
            >
              <Settings className="size-3.5" />
            </button>
          </span>
        </div>
        <div className="max-h-[min(28rem,70vh)] overflow-y-auto p-1.5">
          {feed.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">{t('notifications.empty')}</p>
          ) : (
            feed.map((entry) => <FeedRow key={entry.id} entry={entry} relative={relative} />)
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
