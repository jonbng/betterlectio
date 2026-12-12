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
import { NOTIFY_TYPES, type NotifyType } from '@/lib/notifications/types';
import { schoolYearLabel } from '@/lib/school-year';

const TYPE_KEYS = {
  schedule: ['settings.notifications.scheduleLabel', 'settings.notifications.scheduleDescription'],
  messages: ['settings.notifications.messagesLabel', 'settings.notifications.messagesDescription'],
  assignments: ['settings.notifications.assignmentsLabel', 'settings.notifications.assignmentsDescription'],
  grades: ['settings.notifications.gradesLabel', 'settings.notifications.gradesDescription'],
} as const satisfies Record<NotifyType, readonly [string, string]>;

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
            {NOTIFY_TYPES.map((type) => (
              <FeatureToggle
                key={type}
                id={`bl-notify-type-${type}`}
                label={t(TYPE_KEYS[type][0])}
                description={t(TYPE_KEYS[type][1])}
                enabled={settings.types[type]}
                onChange={(enabled) => void updateSettings({ types: { [type]: enabled } })}
              />
            ))}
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
