// ── Beskeder pages that must stay native Lectio on load ─────────────────
//
// When the redesign could only show its own "do it in Lectio" fallback for a
// page (send/reply killed remotely, or Lectio's form fails the sanity check),
// mounting it would trap the student: native Lectio's add-recipient and
// "Besvar" are full-page postbacks, so their answer would land in the
// redesign again, and its fallback button GETs a fresh form without the
// recipients. Those pages stay native instead, on every postback answer.

import { checkComposeForm, checkReplyForm, writingRows } from './beskeder-form';

export type BeskederPageState = 'list' | 'thread' | 'compose';

export type BeskederNativeDecision =
  /** A Beskeder kill-switch key is on for what this page is for. */
  | { kind: 'killed'; key: 'beskeder-send' | 'beskeder-reply' }
  /** Lectio's form is not what we can write to (static reason for telemetry). */
  | { kind: 'form'; reason: string };

/**
 * Null = mount the redesign. Compose always needs its form; a thread only
 * when Lectio already shows an open writing row (the answer to a native
 * "Besvar"), since a closed thread is still worth reading in the redesign.
 */
export function beskederNativeDecision(
  doc: Document,
  docUrl: string,
  schoolId: string,
  state: BeskederPageState,
  isKilled: (key: string) => boolean,
): BeskederNativeDecision | null {
  const killed = (key: 'beskeder-send' | 'beskeder-reply') => {
    try {
      return isKilled(key);
    } catch {
      return false;
    }
  };
  if (state === 'compose') {
    if (killed('beskeder-send')) return { kind: 'killed', key: 'beskeder-send' };
    const check = checkComposeForm(doc, docUrl, schoolId);
    return check.ok ? null : { kind: 'form', reason: `form_check_compose:${check.missing.join('-')}` };
  }
  if (state === 'thread' && writingRows(doc).length > 0) {
    if (killed('beskeder-reply')) return { kind: 'killed', key: 'beskeder-reply' };
    const check = checkReplyForm(doc, docUrl, schoolId);
    return check.ok ? null : { kind: 'form', reason: `form_check_reply:${check.missing.join('-')}` };
  }
  return null;
}
