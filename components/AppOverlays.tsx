import { useCallback, useEffect, useRef, useState } from 'react';
import { getCachedProfile } from '@/lib/profile-cache';
import { getSettings, updateSetting } from '@/lib/settings-storage';
import { SettingsModal } from './SettingsModal';
import { ActivityDetailOverlay } from './ActivityDetailOverlay';
import { PrivatAftaleDialog } from './PrivatAftaleDialog';
import { OpgaveDetailSheet } from './OpgaveDetailSheet';
import type { OpgaveEntry } from './OpgaverPage';
import { OnboardingWizard } from './OnboardingWizard';
import { ElevfeedbackEditorOverlay } from './ElevfeedbackEditorOverlay';
import { FravaerEditSheet } from './FravaerEditSheet';
import { CommandPalette } from './CommandPalette';
import type { FravaerRecord } from '@/lib/fravaer-parse';
import { OPEN_ABSENCE_EDIT_EVENT, fetchAndCacheScheduleAbsence } from '@/lib/schedule-absence';
import { OnboardingTour } from './OnboardingTour';
import { readTourState, startTour, writeTourState } from '@/lib/onboarding-tour';
import { safeGetManifest } from '@/lib/safe-runtime';
import { syncVersionInfo } from '@/lib/version-info';
import { markSeenAfterOnboarding } from '@/lib/whats-new';
import { installPopupBridge, startScheduleMirror } from '@/lib/popup/page-bridge';

const WELCOME_STORAGE_KEY = 'bl-welcome-popup-seen-v1';
const LEGACY_WELCOME_STORAGE_KEY = 'il-welcome-popup-seen-v1';

/** Globally mounted dialogs/sheets used by schedule bricks and page islands. */
export function AppOverlays() {
  const settings = getSettings();
  const profile = getCachedProfile();
  const schoolId = profile?.schoolId ?? window.location.pathname.match(/\/lectio\/(\d+)\//)?.[1] ?? '94';
  const portalTarget = document.getElementById('il-root') || document.body;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<string>();
  const [settingsSetting, setSettingsSetting] = useState<string>();
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  // True when the wizard opened by itself (first run), not from Settings.
  const welcomeFirstRunRef = useRef(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [activityUrl, setActivityUrl] = useState<string | null>(null);
  const [activityViewMode, setActivityViewMode] = useState<'modal' | 'sheet'>(
    () => settings.behavior?.activityViewMode ?? 'modal',
  );
  const [privateOpen, setPrivateOpen] = useState(false);
  const [privateUrl, setPrivateUrl] = useState<string | null>(null);
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const [assignment, setAssignment] = useState<OpgaveEntry | null>(null);
  const [assignmentViewMode, setAssignmentViewMode] = useState<'modal' | 'sheet'>(
    () => settings.behavior?.opgaveViewMode ?? 'sheet',
  );
  const [elevfeedbackOpen, setElevfeedbackOpen] = useState(false);
  const [elevfeedbackUrl, setElevfeedbackUrl] = useState<string | null>(null);
  const [absenceOpen, setAbsenceOpen] = useState(false);
  const [absence, setAbsence] = useState<{ record: FravaerRecord; schoolId: string; studentId: string } | null>(null);

  useEffect(() => {
    const openSettings = (event: Event) => {
      const detail = (event as CustomEvent<{ section?: string; setting?: string }>).detail;
      setSettingsSection(detail?.section);
      setSettingsSetting(detail?.setting);
      setSettingsOpen(true);
    };
    const openActivity = (event: Event) => {
      const url = (event as CustomEvent<{ url?: string }>).detail?.url;
      if (!url) return;
      setActivityUrl(url);
      setActivityOpen(true);
    };
    const openPrivate = (event: Event) => {
      const url = (event as CustomEvent<{ url?: string }>).detail?.url;
      if (!url) return;
      setPrivateUrl(url);
      setPrivateOpen(true);
    };
    const openAssignment = (event: Event) => {
      const entry = (event as CustomEvent<{ entry?: OpgaveEntry }>).detail?.entry;
      if (!entry) return;
      setAssignment(entry);
      setAssignmentOpen(true);
    };
    const openElevfeedback = (event: Event) => {
      const nextUrl = (event as CustomEvent<{ url?: string }>).detail?.url;
      if (!nextUrl) return;
      setElevfeedbackUrl(nextUrl);
      setElevfeedbackOpen(true);
    };

    const openAbsence = (event: Event) => {
      const detail = (event as CustomEvent<{ record?: FravaerRecord; schoolId?: string; studentId?: string }>).detail;
      if (!detail?.record?.editUrl || !detail.schoolId || !detail.studentId) return;
      setAbsence({ record: detail.record, schoolId: detail.schoolId, studentId: detail.studentId });
      setAbsenceOpen(true);
    };

    window.addEventListener('betterlectio:openSettings', openSettings);
    window.addEventListener(OPEN_ABSENCE_EDIT_EVENT, openAbsence as EventListener);
    window.addEventListener('betterlectio:openActivityModal', openActivity as EventListener);
    window.addEventListener('betterlectio:openPrivatAftale', openPrivate as EventListener);
    window.addEventListener('betterlectio:openOpgaveDetail', openAssignment as EventListener);
    window.addEventListener('betterlectio:openElevfeedbackEditor', openElevfeedback as EventListener);
    return () => {
      window.removeEventListener('betterlectio:openSettings', openSettings);
      window.removeEventListener(OPEN_ABSENCE_EDIT_EVENT, openAbsence as EventListener);
      window.removeEventListener('betterlectio:openActivityModal', openActivity as EventListener);
      window.removeEventListener('betterlectio:openPrivatAftale', openPrivate as EventListener);
      window.removeEventListener('betterlectio:openOpgaveDetail', openAssignment as EventListener);
      window.removeEventListener('betterlectio:openElevfeedbackEditor', openElevfeedback as EventListener);
    };
  }, []);

  // Toolbar popup (Chrome/Edge only): answer its "reuse this tab" ping and keep
  // its copy of today's schedule fresh. Reads local caches only.
  useEffect(() => {
    if (import.meta.env.BROWSER !== 'chrome') return;
    installPopupBridge();
    if (!profile?.schoolId) return;
    return startScheduleMirror(String(profile.schoolId), profile.studentId ?? null);
  }, [profile?.schoolId, profile?.studentId]);

  useEffect(() => {
    try {
      const seen = (localStorage.getItem(WELCOME_STORAGE_KEY) ?? localStorage.getItem(LEGACY_WELCOME_STORAGE_KEY)) === 'true';
      if (!localStorage.getItem(WELCOME_STORAGE_KEY) && seen) localStorage.setItem(WELCOME_STORAGE_KEY, 'true');
      if (!seen) {
        welcomeFirstRunRef.current = true;
        setWelcomeOpen(true);
      }
    } catch {
      welcomeFirstRunRef.current = true;
      setWelcomeOpen(true);
    }

    const syncWelcome = (event: StorageEvent) => {
      if (event.key === WELCOME_STORAGE_KEY && event.newValue === 'true') setWelcomeOpen(false);
    };
    const reveal = () => {
      try {
        if (localStorage.getItem(WELCOME_STORAGE_KEY) === 'true') setWelcomeOpen(false);
      } catch { /* non-critical */ }
    };
    window.addEventListener('storage', syncWelcome);
    document.addEventListener('prerenderingchange', reveal);
    return () => {
      window.removeEventListener('storage', syncWelcome);
      document.removeEventListener('prerenderingchange', reveal);
    };
  }, []);

  const closeWelcome = (startFirstRunTour = false) => {
    setWelcomeOpen(false);
    try { localStorage.setItem(WELCOME_STORAGE_KEY, 'true'); } catch { /* non-critical */ }
    // A fresh install should not get "Hvad er nyt" straight after setup.
    // Written before the wizard may reload the page (layout change).
    if (welcomeFirstRunRef.current) {
      try {
        const version = safeGetManifest()?.version;
        if (version) markSeenAfterOnboarding(localStorage, version, syncVersionInfo(version, localStorage).previousVersion);
      } catch { /* non-critical */ }
    }
    // After the first-run wizard, the "try it" tour takes over. Written before
    // the wizard may reload the page (layout change), so it resumes after.
    if (startFirstRunTour && welcomeFirstRunRef.current) {
      try {
        if (!readTourState(localStorage)) writeTourState(localStorage, startTour());
      } catch { /* non-critical */ }
    }
    welcomeFirstRunRef.current = false;
  };

  const closeActivity = useCallback((open: boolean) => {
    setActivityOpen(open);
    if (!open) setActivityUrl(null);
  }, []);

  const swapActivityView = () => {
    const next = activityViewMode === 'modal' ? 'sheet' : 'modal';
    setActivityViewMode(next);
    updateSetting('behavior', 'activityViewMode', next);
  };
  const swapAssignmentView = () => {
    const next = assignmentViewMode === 'modal' ? 'sheet' : 'modal';
    setAssignmentViewMode(next);
    updateSetting('behavior', 'opgaveViewMode', next);
  };

  return (
    <>
      <SettingsModal
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open) {
            setSettingsSection(undefined);
            setSettingsSetting(undefined);
          }
        }}
        onShowOnboarding={() => { welcomeFirstRunRef.current = false; setWelcomeOpen(true); }}
        initialSection={settingsSection}
        initialSetting={settingsSetting}
      />
      <OnboardingTour settingsOpen={settingsOpen} />
      <OnboardingWizard
        open={welcomeOpen}
        onClose={() => closeWelcome(true)}
        schoolId={schoolId}
        studentId={profile?.studentId ?? null}
        portalTarget={portalTarget}
        onOpenSettings={() => { closeWelcome(); setSettingsOpen(true); }}
      />
      <ActivityDetailOverlay
        open={activityOpen}
        url={activityUrl}
        mode={activityViewMode}
        onOpenChange={closeActivity}
        onSwapViewMode={swapActivityView}
      />
      {privateUrl && (
        <PrivatAftaleDialog
          open={privateOpen}
          onOpenChange={(open) => { setPrivateOpen(open); if (!open) setPrivateUrl(null); }}
          formUrl={privateUrl}
        />
      )}
      <OpgaveDetailSheet
        open={assignmentOpen}
        onOpenChange={(open) => { setAssignmentOpen(open); if (!open) setAssignment(null); }}
        entry={assignment}
        schoolId={schoolId}
        viewMode={assignmentViewMode}
        onSwapViewMode={swapAssignmentView}
      />
      <ElevfeedbackEditorOverlay
        open={elevfeedbackOpen}
        url={elevfeedbackUrl}
        onOpenChange={(open) => { setElevfeedbackOpen(open); if (!open) setElevfeedbackUrl(null); }}
      />
      <CommandPalette />
      <FravaerEditSheet
        open={absenceOpen}
        record={absence?.record ?? null}
        onOpenChange={setAbsenceOpen}
        onSaved={() => {
          // One forced re-read of Fraværsårsager so the schedule chip shows
          // the saved reason (also on "maybe saved": it shows the real state).
          if (absence) void fetchAndCacheScheduleAbsence(absence.schoolId, absence.studentId, { force: true });
        }}
      />
    </>
  );
}
