import { useEffect, useState } from 'preact/hooks';
import { CalendarSync, Check, Copy, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FeatureToggle } from '@/components/settings/FeatureToggle';
import { formatLocaleDate, useTranslation } from '@/lib/i18n';
import {
  CalendarFeedUnavailableError,
  calendarFeedUrls,
  createOrRotateCalendarFeed,
  disableCalendarFeed,
  getCalendarFeedStatus,
  getStoredCalendarFeedToken,
  maybeSyncCalendarFeed,
  setCalendarFeedIncludeHomework,
  type CalendarFeedStatus,
} from '@/lib/calendar-feed';

// 'no-connection': we know who the student is (they're on a Lectio page), but
// no BetterLectio session could be made right now — backend unreachable, auth
// backoff or the daily QR cap. Never tell a logged-in student to log in.
type LoadState = 'loading' | 'ready' | 'unavailable' | 'no-connection' | 'error';
type Confirming = null | 'regenerate' | 'disable';

interface CalendarFeedCardProps {
  schoolId: string | null;
  studentId: string | null;
}

function formatTimestamp(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return formatLocaleDate(date, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function CalendarFeedCard({ schoolId, studentId }: CalendarFeedCardProps) {
  const { t } = useTranslation();
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [status, setStatus] = useState<CalendarFeedStatus>({ enabled: false });
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!schoolId || !studentId) return;
    setLoadState('loading');
    Promise.all([
      getCalendarFeedStatus(schoolId, studentId),
      getStoredCalendarFeedToken(schoolId, studentId),
    ])
      .then(([nextStatus, storedToken]) => {
        if (cancelled) return;
        setStatus(nextStatus);
        setToken(nextStatus.enabled ? storedToken : null);
        setLoadState('ready');
      })
      .catch((error) => {
        if (cancelled) return;
        if (error instanceof CalendarFeedUnavailableError) setLoadState('unavailable');
        else if (error instanceof Error && error.message === 'not_authenticated') setLoadState('no-connection');
        else setLoadState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [schoolId, studentId, attempt]);

  // Only when we genuinely don't know the student (no Lectio identity).
  if (!schoolId || !studentId) {
    return <p className="px-4 py-4 text-sm text-muted-foreground">{t('settings.calendar.notSignedIn')}</p>;
  }
  if (loadState === 'no-connection') {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
        <p className="text-sm text-muted-foreground">{t('settings.calendar.noConnection')}</p>
        <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
          <RefreshCw className="size-3.5" />
          {t('settings.calendar.retry')}
        </Button>
      </div>
    );
  }
  if (loadState === 'loading') {
    return (
      <div className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
      </div>
    );
  }
  if (loadState === 'unavailable' || loadState === 'error') {
    return (
      <p className="px-4 py-4 text-sm text-muted-foreground">
        {t(loadState === 'unavailable' ? 'settings.calendar.unavailable' : 'settings.calendar.error')}
      </p>
    );
  }

  const createLink = async (rotating: boolean) => {
    setBusy(true);
    try {
      const nextToken = await createOrRotateCalendarFeed(schoolId, studentId);
      setToken(nextToken);
      setStatus((prev) => ({ ...prev, enabled: true, include_homework: prev.include_homework ?? true, last_fetched_at: null }));
      if (rotating) toast.success(t('settings.calendar.regenerated'));
      // Fill the next weeks right away instead of waiting for the next page load.
      maybeSyncCalendarFeed(schoolId, studentId);
    } catch {
      toast.error(t('settings.calendar.error'));
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  };

  const disable = async () => {
    setBusy(true);
    try {
      await disableCalendarFeed(schoolId, studentId);
      setToken(null);
      setStatus({ enabled: false });
      toast.success(t('settings.calendar.disabled'));
    } catch {
      toast.error(t('settings.calendar.error'));
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  };

  const toggleHomework = async (include: boolean) => {
    const previous = status.include_homework ?? true;
    setStatus((prev) => ({ ...prev, include_homework: include }));
    try {
      await setCalendarFeedIncludeHomework(schoolId, studentId, include);
    } catch {
      setStatus((prev) => ({ ...prev, include_homework: previous }));
      toast.error(t('settings.calendar.error'));
    }
  };

  if (!status.enabled) {
    return (
      <div className="space-y-3 px-4 py-4">
        <p className="text-sm text-muted-foreground">{t('settings.calendar.intro')}</p>
        <p className="text-sm text-muted-foreground">{t('settings.calendar.privacy')}</p>
        <Button onClick={() => void createLink(false)} disabled={busy} className="cursor-pointer">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <CalendarSync className="size-4" />}
          {busy ? t('settings.calendar.enabling') : t('settings.calendar.enable')}
        </Button>
      </div>
    );
  }

  const urls = token ? calendarFeedUrls(token) : null;
  const lastFetched = formatTimestamp(status.last_fetched_at);
  const lastSynced = formatTimestamp(status.last_synced_at);

  const copy = async () => {
    if (!urls) return;
    try {
      await navigator.clipboard.writeText(urls.https);
      setCopied(true);
      toast.success(t('settings.calendar.copied'));
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t('settings.calendar.copyFailed'));
    }
  };

  const confirmRow = confirming && (
    <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted px-3 py-2">
      <p className="mr-auto text-sm">
        {t(confirming === 'regenerate' ? 'settings.calendar.regenerateConfirm' : 'settings.calendar.disableConfirm')}
      </p>
      <Button size="sm" variant="ghost" onClick={() => setConfirming(null)} disabled={busy} className="cursor-pointer">
        {t('settings.calendar.cancel')}
      </Button>
      <Button
        size="sm"
        variant={confirming === 'disable' ? 'destructive' : 'default'}
        onClick={() => void (confirming === 'disable' ? disable() : createLink(true))}
        disabled={busy}
        className="cursor-pointer"
      >
        {busy && <Loader2 className="size-4 animate-spin" />}
        {t('settings.calendar.confirm')}
      </Button>
    </div>
  );

  return (
    <>
      <div className="space-y-3 px-4 py-4">
        {urls ? (
          <>
            <label className="text-sm font-medium" htmlFor="bl-calendar-feed-url">
              {t('settings.calendar.linkLabel')}
            </label>
            <div className="flex gap-2">
              <Input
                id="bl-calendar-feed-url"
                readOnly
                value={urls.https}
                onFocus={(event) => (event.currentTarget as HTMLInputElement).select()}
                className="font-mono text-xs"
              />
              <Button variant="outline" size="icon" onClick={() => void copy()} aria-label={t('settings.calendar.copy')} className="shrink-0 cursor-pointer">
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" className="cursor-pointer">
                <a href={urls.google} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-4" />
                  {t('settings.calendar.addGoogle')}
                </a>
              </Button>
              <Button asChild size="sm" variant="outline" className="cursor-pointer">
                <a href={urls.webcal}>
                  <CalendarSync className="size-4" />
                  {t('settings.calendar.addApple')}
                </a>
              </Button>
              <Button asChild size="sm" variant="outline" className="cursor-pointer">
                <a href={urls.outlook} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-4" />
                  {t('settings.calendar.addOutlook')}
                </a>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t('settings.calendar.googleHint')}</p>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{t('settings.calendar.hiddenLink')}</p>
        )}
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <p>{lastFetched ? t('settings.calendar.lastFetched', { time: lastFetched }) : t('settings.calendar.neverFetched')}</p>
          {lastSynced && <p>{t('settings.calendar.lastSynced', { time: lastSynced })}</p>}
          <p>{t('settings.calendar.syncNote')}</p>
        </div>
      </div>
      <FeatureToggle
        id="bl-calendar-feed-homework"
        label={t('settings.calendar.includeHomework')}
        description={t('settings.calendar.includeHomeworkDescription')}
        enabled={status.include_homework ?? true}
        onChange={(value) => void toggleHomework(value)}
      />
      <div className="space-y-3 px-4 py-4">
        {confirmRow || (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setConfirming('regenerate')} disabled={busy} className="cursor-pointer">
              <RefreshCw className="size-4" />
              {t('settings.calendar.regenerate')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming('disable')} disabled={busy} className="cursor-pointer text-destructive hover:text-destructive">
              {t('settings.calendar.disable')}
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t('settings.calendar.privacy')}</p>
      </div>
    </>
  );
}
