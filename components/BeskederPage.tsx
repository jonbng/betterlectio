import { useState, useRef, useEffect, useCallback } from 'preact/hooks';
import {
  parseBeskederFromDOM,
  openThread,
  toggleFlag as toggleFlagNative,
  toggleRead as toggleReadNative,
  deleteThread as deleteThreadNative,
  markAllRead as markAllReadNative,
  executeSearch as executeSearchNative,
  executeBulkAction as executeBulkActionNative,
  toggleThreadCheckbox,
  parseFormTokens,
  type BeskederPageData,
  type BeskedThread,
  type BeskedFolder,
} from '@/lib/beskeder-parser';
import {
  toggleFlagViaIframe,
  toggleReadViaIframe,
  deleteThreadViaIframe,
  selectFolderViaIframe,
  refreshThreadListViaIframe,
  executeSearchViaIframe,
  executeBulkActionViaIframe,
  markAllReadViaIframe,
  type FormState,
  type SubmitError,
} from '@/lib/beskeder-submit';
import { goToFolder, startNewMessage, trackFolderSwitch } from '@/lib/beskeder-compose-nav';
import { getUnreadCount, getCachedUnreadCount, broadcastUnreadCount } from '@/lib/unread-messages';
import { useSchoolStudents } from '@/lib/supabase/student-lookup';
import { useTranslation } from '@/lib/i18n';
import { ChatShell } from '@/components/beskeder/ChatShell';
import { FolderRail } from '@/components/beskeder/FolderNav';
import { EmptyConversation, ThreadListPane } from '@/components/beskeder/ThreadList';
import { rememberThreadList } from '@/components/beskeder/snapshot';

function formatActionError(error: SubmitError, t: ReturnType<typeof useTranslation>['t']): string {
  if (error.kind === 'session_expired') return t('beskeder.errors.sessionExpired');
  if (error.kind === 'timeout') return t('beskeder.errors.actionTimeout');
  return t('beskeder.errors.actionFailed');
}

/** After this long the list page stops waiting for the no-reload folder switch. */
const FOLDER_SWITCH_FALLBACK_MS = 15_000;

interface BeskederPageProps {
  data: BeskederPageData;
  schoolId: string;
}

/**
 * Beskeder list page: folders, the live thread list and an empty conversation
 * pane. Every action keeps its existing no-reload iframe postback.
 */
export function BeskederPage({ data, schoolId }: BeskederPageProps) {
  const { t } = useTranslation();
  const [threads, setThreads] = useState<BeskedThread[]>(data.threads);
  const [folders, setFolders] = useState<BeskedFolder[]>(data.folders);
  const [currentFolderName, setCurrentFolderName] = useState(data.currentFolderName);
  const [selectedThreads, setSelectedThreads] = useState<Set<string>>(new Set());
  const [formState, setFormState] = useState<FormState>(() => {
    const { tokens, action } = parseFormTokens();
    return { tokens, action };
  });
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { studentsMap } = useSchoolStudents(schoolId);
  const pollTimeoutRef = useRef<number | null>(null);

  // The thread and compose pages show this list from the per-tab snapshot.
  useEffect(() => {
    rememberThreadList(schoolId, { threads, folders, currentFolderName });
  }, [schoolId, threads, folders, currentFolderName]);

  // Auto-open first thread when redirected from compose after sending
  useEffect(() => {
    const flag = sessionStorage.getItem('bl-autoopen-thread');
    if (flag === 'first' && data.threads.length > 0) {
      sessionStorage.removeItem('bl-autoopen-thread');
      // Delay to ensure ASP.NET form is in the DOM after content script moves it
      setTimeout(() => {
        openThread(data.threads[0].threadId);
      }, 100);
    }
  }, []);

  const [globalUnreadCount, setGlobalUnreadCount] = useState<number | null>(() => getCachedUnreadCount(schoolId));

  const setSyncedGlobalUnreadCount = useCallback((next: number | ((current: number) => number)) => {
    setGlobalUnreadCount((current) => {
      const resolved = typeof next === 'function' ? (next as (value: number) => number)(current ?? 0) : next;
      const normalized = Math.max(0, resolved);
      broadcastUnreadCount(schoolId, normalized);
      return normalized;
    });
  }, [schoolId]);

  // Fetch global unread count (from forside "N ulæste")
  useEffect(() => {
    let cancelled = false;
    getUnreadCount(schoolId).then((count) => {
      if (!cancelled) setSyncedGlobalUnreadCount(count);
    });
    return () => { cancelled = true; };
  }, [schoolId, setSyncedGlobalUnreadCount]);

  useEffect(() => {
    let cancelled = false;

    const clearPollTimeout = () => {
      if (pollTimeoutRef.current !== null) {
        window.clearTimeout(pollTimeoutRef.current);
        pollTimeoutRef.current = null;
      }
    };

    const scheduleNextPoll = () => {
      if (cancelled) return;
      const nextDelayMs = 30000 + Math.floor(Math.random() * 30000);
      pollTimeoutRef.current = window.setTimeout(() => {
        if (cancelled) return;
        if (document.visibilityState !== 'visible' || actionLoading) {
          scheduleNextPoll();
          return;
        }

        refreshThreadListViaIframe(formState).then((result) => {
          if (cancelled) return;
          if (result.success) {
            setFormState(result.formState);
            setThreads(result.data.threads);
            setFolders(result.data.folders);
            setCurrentFolderName(result.data.currentFolderName);
            setSelectedThreads((prev) => {
              const available = new Set(result.data.threads.map((thread) => thread.threadId));
              const next = new Set<string>();
              prev.forEach((id) => {
                if (available.has(id)) next.add(id);
              });
              return next;
            });
          } else if (result.error.kind === 'session_expired') {
            // Let native page/session flow handle expiration.
            return;
          }
          scheduleNextPoll();
        });
      }, nextDelayMs);
    };

    scheduleNextPoll();
    return () => {
      cancelled = true;
      clearPollTimeout();
    };
  }, [formState, actionLoading]);

  const handleSelectFolder = useCallback((commandArgument: string) => {
    setActionLoading('folder');
    setError(null);

    // The no-reload switch waits behind the request queue. If it fails or
    // takes longer than 15 s, show the folder with a plain GET instead of an
    // error: a GET of ?mappeid= is Lectio's own folder link.
    let settled = false;
    const fallback = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      trackFolderSwitch('iframe', false);
      goToFolder(schoolId, commandArgument);
    }, FOLDER_SWITCH_FALLBACK_MS);

    selectFolderViaIframe(formState, commandArgument).then((result) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(fallback);
      if (result.success) {
        trackFolderSwitch('iframe', true);
        setActionLoading(null);
        setFormState(result.formState);
        setThreads(result.data.threads);
        setFolders(result.data.folders);
        setCurrentFolderName(result.data.currentFolderName);
        setSelectedThreads(new Set());
      } else {
        console.warn('[BetterLectio] Folder switch iframe failed, loading the folder instead:', result.error);
        trackFolderSwitch('iframe', false);
        goToFolder(schoolId, commandArgument);
      }
    });
  }, [formState, schoolId]);

  const handleMarkAllRead = useCallback(() => {
    const unreadInView = threads.filter((thread) => thread.isUnread).length;
    setActionLoading('markAllRead');
    setError(null);

    markAllReadViaIframe(formState).then((result) => {
      setActionLoading(null);
      if (result.success) {
        setFormState(result.formState);
        setThreads(result.data.threads);
        if (unreadInView > 0) {
          setSyncedGlobalUnreadCount((count) => count - unreadInView);
        }
      } else {
        console.warn('[BetterLectio] Mark all read iframe failed:', result.error);
        if (result.error.kind === 'session_expired') markAllReadNative();
        else setError(formatActionError(result.error, t));
      }
    });
  }, [formState, threads, setSyncedGlobalUnreadCount, t]);

  const handleToggleSelect = useCallback((thread: BeskedThread) => {
    setSelectedThreads((prev) => {
      const next = new Set(prev);
      const checked = !next.has(thread.threadId);
      if (checked) next.add(thread.threadId);
      else next.delete(thread.threadId);
      toggleThreadCheckbox(thread.ctlIndex, checked);
      return next;
    });
  }, []);

  const handleSelectAll = useCallback(() => {
    if (selectedThreads.size === threads.length) {
      for (const thread of threads) toggleThreadCheckbox(thread.ctlIndex, false);
      setSelectedThreads(new Set());
    } else {
      const all = new Set<string>();
      for (const thread of threads) {
        all.add(thread.threadId);
        toggleThreadCheckbox(thread.ctlIndex, true);
      }
      setSelectedThreads(all);
    }
  }, [selectedThreads, threads]);

  const handleFlag = useCallback((threadId: string) => {
    const currentlyFlagged = threads.find((thread) => thread.threadId === threadId)?.isFlagged ?? false;

    // Optimistic update
    setThreads((prev) => prev.map((thread) =>
      thread.threadId === threadId ? { ...thread, isFlagged: !thread.isFlagged } : thread,
    ));
    setActionLoading(`flag-${threadId}`);
    setError(null);

    toggleFlagViaIframe(formState, threadId, currentlyFlagged).then((result) => {
      setActionLoading(null);
      if (result.success) {
        setFormState(result.formState);
        // Confirm or correct optimistic update
        setThreads((prev) => prev.map((thread) =>
          thread.threadId === threadId ? { ...thread, isFlagged: result.data.isFlagged } : thread,
        ));
      } else {
        console.warn('[BetterLectio] Flag iframe failed:', result.error);
        if (result.error.kind === 'session_expired') toggleFlagNative(threadId, currentlyFlagged);
        else setError(formatActionError(result.error, t));
        setThreads((prev) => prev.map((thread) =>
          thread.threadId === threadId ? { ...thread, isFlagged: !thread.isFlagged } : thread,
        ));
      }
    });
  }, [formState, threads, t]);

  const handleRead = useCallback((threadId: string, currentlyRead: boolean) => {
    const delta = currentlyRead ? 1 : -1;
    // Optimistic update
    setThreads((prev) => prev.map((thread) =>
      thread.threadId === threadId ? { ...thread, isRead: !currentlyRead, isUnread: currentlyRead } : thread,
    ));
    setSyncedGlobalUnreadCount((count) => count + delta);
    setActionLoading(`read-${threadId}`);
    setError(null);

    toggleReadViaIframe(formState, threadId, currentlyRead).then((result) => {
      setActionLoading(null);
      if (result.success) {
        setFormState(result.formState);
      } else {
        console.warn('[BetterLectio] Read/unread iframe failed:', result.error);
        if (result.error.kind === 'session_expired') toggleReadNative(threadId, currentlyRead);
        else setError(formatActionError(result.error, t));
        setThreads((prev) => prev.map((thread) =>
          thread.threadId === threadId ? { ...thread, isRead: currentlyRead, isUnread: !currentlyRead } : thread,
        ));
        setSyncedGlobalUnreadCount((count) => count - delta);
      }
    });
  }, [formState, setSyncedGlobalUnreadCount, t]);

  const handleOpenThread = useCallback((thread: BeskedThread) => {
    if (thread.isUnread) {
      setThreads((prev) => prev.map((item) =>
        item.threadId === thread.threadId ? { ...item, isRead: true, isUnread: false } : item,
      ));
      setSyncedGlobalUnreadCount((count) => count - 1);
    }
    openThread(thread.threadId);
  }, [setSyncedGlobalUnreadCount]);

  const handleDelete = useCallback((threadId: string, isDeleted: boolean) => {
    const thread = threads.find((item) => item.threadId === threadId);
    const unreadDelta = thread?.isUnread ? (isDeleted ? 1 : -1) : 0;

    setActionLoading(`delete-${threadId}`);
    setError(null);
    if (unreadDelta !== 0) {
      setSyncedGlobalUnreadCount((count) => count + unreadDelta);
    }

    deleteThreadViaIframe(formState, threadId, isDeleted).then((result) => {
      setActionLoading(null);
      if (result.success) {
        setFormState(result.formState);
        if (isDeleted) {
          // Restored — toggle isDeleted off
          setThreads((prev) => prev.map((item) =>
            item.threadId === threadId ? { ...item, isDeleted: false } : item,
          ));
        } else {
          // Deleted — remove from list
          setThreads((prev) => prev.filter((item) => item.threadId !== threadId));
        }
      } else {
        console.warn('[BetterLectio] Delete iframe failed:', result.error);
        if (result.error.kind === 'session_expired') deleteThreadNative(threadId, isDeleted);
        else setError(formatActionError(result.error, t));
        if (unreadDelta !== 0) {
          setSyncedGlobalUnreadCount((count) => count - unreadDelta);
        }
      }
    });
  }, [formState, threads, setSyncedGlobalUnreadCount, t]);

  const handleSearch = useCallback((query: string) => {
    setActionLoading('search');
    setError(null);

    executeSearchViaIframe(formState, query).then((result) => {
      setActionLoading(null);
      if (result.success) {
        setFormState(result.formState);
        setThreads(result.data.threads);
      } else {
        console.warn('[BetterLectio] Search iframe failed, falling back:', result.error);
        if (result.error.kind === 'session_expired') executeSearchNative(query);
        else setError(formatActionError(result.error, t));
      }
    });
  }, [formState, t]);

  const handleBulkAction = useCallback((action: string) => {
    setActionLoading('bulk');
    setError(null);

    executeBulkActionViaIframe(formState, action).then((result) => {
      setActionLoading(null);
      if (result.success) {
        setFormState(result.formState);
        setThreads(result.data.threads);
        setSelectedThreads(new Set());
      } else {
        console.warn('[BetterLectio] Bulk action iframe failed:', result.error);
        if (result.error.kind === 'session_expired') executeBulkActionNative(action);
        else setError(formatActionError(result.error, t));
      }
    });
  }, [formState, t]);

  const compose = useCallback(() => startNewMessage(schoolId, 'list'), [schoolId]);
  const composeFromRail = useCallback(() => startNewMessage(schoolId, 'rail'), [schoolId]);
  const listBusy = actionLoading === 'folder' || actionLoading === 'search' || actionLoading === 'bulk' || actionLoading === 'markAllRead';

  return (
    <ChatShell
      mode="list"
      rail={<FolderRail folders={folders} onSelect={handleSelectFolder} onCompose={composeFromRail} disabled={listBusy} />}
      list={(
        <ThreadListPane
          schoolId={schoolId}
          threads={threads}
          studentsMap={studentsMap}
          folders={folders}
          currentFolderName={currentFolderName}
          onSelectFolder={handleSelectFolder}
          onCompose={compose}
          unreadTotal={globalUnreadCount}
          folderBusy={listBusy}
          live={{
            selected: selectedThreads,
            onToggleSelect: handleToggleSelect,
            onSelectAll: handleSelectAll,
            onOpen: handleOpenThread,
            onFlag: handleFlag,
            onRead: handleRead,
            onDelete: handleDelete,
            bulkActions: data.toolbar.bulkActions,
            onBulk: handleBulkAction,
            onMarkAllRead: handleMarkAllRead,
            onServerSearch: handleSearch,
            initialQuery: data.toolbar.searchText,
            actionLoading,
            error,
          }}
        />
      )}
      main={<EmptyConversation onCompose={compose} />}
    />
  );
}

export { parseBeskederFromDOM };
