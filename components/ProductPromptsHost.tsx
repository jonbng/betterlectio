import { useEffect, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { WhatsNewDialog } from '@/components/WhatsNewDialog';
import { RatingPrompt } from '@/components/RatingPrompt';
import type { ChangelogEntry } from '@/lib/changelog';
import { getCachedProfile } from '@/lib/profile-cache';
import { capture, getDistinctId } from '@/lib/posthog';
import { safeGetManifest } from '@/lib/safe-runtime';
import { syncVersionInfo } from '@/lib/version-info';
import { OPEN_WHATS_NEW_EVENT, latestEntries, parseVersion, readLastSeenVersion, selectWhatsNew, writeLastSeenVersion } from '@/lib/whats-new';
import { getInviteSnoozeAt } from '@/lib/mobile-app';
import { readTourState } from '@/lib/onboarding-tour';
import {
  getStoreListing,
  isAnnouncementVisible,
  isRatingEligible,
  isSameLocalDay,
  localPromptShownToday,
  markLocalPromptShown,
  readRating,
  recordActiveDay,
  setLocalPromptShownOnThisPage,
  writeRating,
  type StoreListing,
} from '@/lib/product-prompts';

const WELCOME_KEYS = ['bl-welcome-popup-seen-v1', 'il-welcome-popup-seen-v1'];
const FIRST_CHECK_MS = 2500;
const RETRY_MS = 5000;
const MAX_ATTEMPTS = 8;

function storage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

function busy(): boolean {
  if (document.visibilityState !== 'visible') return true;
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return true; // onboarding, settings, sheets
  if (isAnnouncementVisible()) return true;
  const active = document.activeElement;
  return active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement
    || (active instanceof HTMLElement && active.isContentEditable);
}

function quietHours(now = new Date()) {
  const hour = now.getHours();
  return hour >= 2 && hour < 9;
}

function distinctId(): string | null {
  const studentId = getCachedProfile()?.studentId;
  return studentId ? getDistinctId(studentId) : null;
}

/**
 * Owns BetterLectio's local, once-only prompts: "Hvad er nyt" after an update
 * and the store rating ask after about two weeks of use. At most one per page
 * and the rating never on the same day as another prompt. Both wait while a
 * server announcement, a modal (onboarding, settings) or the first-run tour
 * is on screen; announcements in turn wait for the next page once one of
 * these was shown (AnnouncementHost checks `wasLocalPromptShownOnThisPage`).
 */
export function ProductPromptsHost() {
  const [whatsNew, setWhatsNew] = useState<ChangelogEntry[] | null>(null);
  const [rating, setRating] = useState<StoreListing | null>(null);

  useEffect(() => {
    const store = storage();
    const now = new Date();
    const activity = recordActiveDay(store, now);
    const version = safeGetManifest()?.version ?? '';
    const info = syncVersionInfo(version, store, now);
    let cancelled = false;
    let timer: number | undefined;

    const decide = (attempt: number) => {
      if (cancelled) return;
      const tourActive = readTourState(store)?.status === 'active';
      if (busy() || tourActive) {
        if (attempt < MAX_ATTEMPTS) timer = window.setTimeout(() => decide(attempt + 1), RETRY_MS);
        return;
      }

      // 1. Hvad er nyt.
      const lastSeen = readLastSeenVersion(store);
      const existingUser = WELCOME_KEYS.some((key) => {
        try { return store?.getItem(key) === 'true'; } catch { return false; }
      });
      const entries = selectWhatsNew({ currentVersion: version, lastSeenVersion: lastSeen, previousVersion: info.previousVersion ?? null, existingUser });
      if (entries.length > 0) {
        writeLastSeenVersion(store, version);
        markLocalPromptShown(store);
        setLocalPromptShownOnThisPage();
        setWhatsNew(entries);
        const id = distinctId();
        if (id) capture('whats_new_shown', id, { version, entries: entries.length, previous_version: lastSeen ?? info.previousVersion ?? null });
        return;
      }
      if (parseVersion(version) && lastSeen !== version) writeLastSeenVersion(store, version);

      // 2. Store rating, once ever.
      const listing = (() => {
        try { return getStoreListing(browser.runtime.id); } catch { return null; }
      })();
      if (!listing || quietHours()) return;
      if (!isRatingEligible(activity, readRating(store), new Date())) return;
      if (localPromptShownToday(store)) return;
      const studentId = getCachedProfile()?.studentId;
      if (studentId && isSameLocalDay(getInviteSnoozeAt(studentId))) return; // the app invite was shown today
      writeRating(store, 'shown');
      markLocalPromptShown(store);
      setLocalPromptShownOnThisPage();
      setRating(listing);
    };

    timer = window.setTimeout(() => decide(0), FIRST_CHECK_MS);

    const openManually = () => {
      setWhatsNew(latestEntries(version, 3));
    };
    window.addEventListener(OPEN_WHATS_NEW_EVENT, openManually);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener(OPEN_WHATS_NEW_EVENT, openManually);
    };
  }, []);

  return (
    <>
      {whatsNew && whatsNew.length > 0 && <WhatsNewDialog entries={whatsNew} onClose={() => setWhatsNew(null)} />}
      {rating && (
        <RatingPrompt
          listing={rating}
          onAnswer={(answer) => {
            writeRating(storage(), answer === 'rate' ? 'rated' : 'dismissed');
            const id = distinctId();
            if (id) capture('rating_prompt_answered', id, { answer, store: rating.store });
            setRating(null);
          }}
        />
      )}
    </>
  );
}
