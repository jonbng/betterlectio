import { useState } from 'preact/hooks';
import { Button } from '@/components/ui/button';
import { FeatureToggle } from '@/components/settings/FeatureToggle';
import { SettingsSection } from '@/components/settings/SettingsSection';
import { useNotifyUiState } from '@/components/NotificationCenter';
import { useTranslation } from '@/lib/i18n';
import { setPromptState, updateSettings } from '@/lib/notifications/storage';
import {
  requestWebNotificationPermission,
  showDesktopNotification,
  webNotificationPermission,
} from '@/lib/notifications/tab-driver';
import { NOTIFY_CATEGORIES, type NotifyCategory } from '@/lib/notifications/types';
import { schoolYearLabel } from '@/lib/school-year';

const CATEGORY_KEYS = {
  cancelled: ['settings.notifications.cancelledLabel', 'settings.notifications.cancelledDescription'],
  reinstated: ['settings.notifications.reinstatedLabel', 'settings.notifications.reinstatedDescription'],
  changed: ['settings.notifications.changedLabel', 'settings.notifications.changedDescription'],
  room: ['settings.notifications.roomLabel', 'settings.notifications.roomDescription'],
  homework: ['settings.notifications.homeworkLabel', 'settings.notifications.homeworkDescription'],
  messages: ['settings.notifications.messagesLabel', 'settings.notifications.messagesDescription'],
  assignments: ['settings.notifications.assignmentsLabel', 'settings.notifications.assignmentsDescription'],
  deadlines: ['settings.notifications.deadlinesLabel', 'settings.notifications.deadlinesDescription'],
  answered: ['settings.notifications.answeredLabel', 'settings.notifications.answeredDescription'],
  grades: ['settings.notifications.gradesLabel', 'settings.notifications.gradesDescription'],
  absence: ['settings.notifications.absenceLabel', 'settings.notifications.absenceDescription'],
} as const satisfies Record<NotifyCategory, readonly [string, string]>;

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

function HourSelect({ id, label, value, onChange }: { id: string; label: string; value: number; onChange: (hour: number) => void }) {
  return (
    <label htmlFor={id} className="flex items-center gap-2 text-sm text-muted-foreground">
      {label}
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(Number((event.target as HTMLSelectElement).value))}
        className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {HOURS.map((hour) => (
          <option key={hour} value={hour}>{`${String(hour).padStart(2, '0')}:00`}</option>
        ))}
      </select>
    </label>
  );
}

export function NotificationSettings() {
  const { t } = useTranslation();
  const ui = useNotifyUiState();
  const [permission, setPermission] = useState(webNotificationPermission());
  if (!ui) return null;
  const { settings, state } = ui;

  const statusText = (() => {
    if (!settings.enabled) return t('settings.notifications.statusOff');
    switch (state.status) {
      case 'ok':
        return t('settings.notifications.statusOk', {
          time: state.lastOkAt ? new Date(state.lastOkAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '–',
        });
      case 'waiting-for-lectio':
        return t('settings.notifications.statusWaiting');
      case 'error':
        return t('settings.notifications.statusError', { error: state.lastError ?? '?' });
      case 'paused-school-year':
        return t('settings.notifications.statusSchoolYear', {
          year: state.schoolYearPause ? schoolYearLabel(state.schoolYearPause.selected) : '?',
          current: state.schoolYearPause ? schoolYearLabel(state.schoolYearPause.current) : '?',
        });
      default:
        return t('settings.notifications.statusIdle');
    }
  })();

  const toggleDesktop = async (enabled: boolean) => {
    if (!enabled) {
      await updateSettings({ desktop: false });
      return;
    }
    // Asked only here, on an explicit click — never automatically.
    const result = await requestWebNotificationPermission();
    setPermission(result);
    await updateSettings({ desktop: result === 'granted' });
  };

  const desktopReason = permission === 'unsupported'
    ? t('settings.notifications.desktopUnsupported')
    : permission === 'denied'
      ? t('settings.notifications.desktopDenied')
      : undefined;

  return (
    <div className="space-y-6">
      <SettingsSection title={t('settings.notifications.title')} description={t('settings.notifications.description')}>
        <FeatureToggle
          id="bl-notify-enabled"
          label={t('settings.notifications.enabledLabel')}
          description={t('settings.notifications.enabledDescription')}
          enabled={settings.enabled}
          onChange={(enabled) => {
            void updateSettings({ enabled });
            if (enabled) void setPromptState({ answer: 'accepted' });
          }}
        />
        <div className="px-4 py-3 text-sm text-muted-foreground" role="status">{statusText}</div>
      </SettingsSection>

      {settings.enabled && (
        <>
          <SettingsSection title={t('settings.notifications.typesTitle')}>
            {NOTIFY_CATEGORIES.map((category) => (
              <FeatureToggle
                key={category}
                id={`bl-notify-category-${category}`}
                label={t(CATEGORY_KEYS[category][0])}
                description={t(CATEGORY_KEYS[category][1])}
                enabled={settings.categories[category]}
                onChange={(enabled) => void updateSettings({ categories: { [category]: enabled } })}
              />
            ))}
          </SettingsSection>

          <SettingsSection title={t('settings.notifications.quietTitle')}>
            <FeatureToggle
              id="bl-notify-quiet"
              label={t('settings.notifications.quietLabel')}
              description={t('settings.notifications.quietDescription')}
              enabled={settings.quietHours.enabled}
              onChange={(enabled) => void updateSettings({ quietHours: { enabled } })}
            />
            {settings.quietHours.enabled && (
              <div className="flex flex-wrap items-center gap-4 px-4 pb-3">
                <HourSelect
                  id="bl-notify-quiet-start"
                  label={t('settings.notifications.quietFrom')}
                  value={settings.quietHours.start}
                  onChange={(start) => void updateSettings({ quietHours: { start } })}
                />
                <HourSelect
                  id="bl-notify-quiet-end"
                  label={t('settings.notifications.quietTo')}
                  value={settings.quietHours.end}
                  onChange={(end) => void updateSettings({ quietHours: { end } })}
                />
              </div>
            )}
          </SettingsSection>

          <SettingsSection title={t('settings.notifications.desktopTitle')}>
            <FeatureToggle
              id="bl-notify-desktop"
              label={t('settings.notifications.desktopLabel')}
              description={t('settings.notifications.desktopDescription')}
              enabled={settings.desktop && permission === 'granted'}
              onChange={(enabled) => void toggleDesktop(enabled)}
              disabled={!!desktopReason}
              disabledReason={desktopReason}
            />
            {settings.desktop && permission === 'granted' && (
              <div className="px-4 py-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => showDesktopNotification({
                    id: `bl-notify-test-${Date.now()}`,
                    title: t('settings.notifications.testTitle'),
                    message: t('settings.notifications.testBody'),
                    url: window.location.href,
                  })}
                >
                  {t('settings.notifications.testButton')}
                </Button>
              </div>
            )}
          </SettingsSection>
        </>
      )}

      <p className="text-xs text-muted-foreground">{t('settings.notifications.privacyNote')}</p>
    </div>
  );
}
