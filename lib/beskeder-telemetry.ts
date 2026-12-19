import { capture, getContentDistinctId } from './posthog';

// Beskeder health telemetry: outcome enums and static selector names only.
// Never subjects, bodies, names or ids.

export type SendKind = 'new' | 'reply';
export type SendResultOutcome = 'ok' | 'validation' | 'unknown' | 'verified_landed' | 'verified_missing';

function send(event: string, props: Record<string, unknown>): void {
  try {
    const id = getContentDistinctId();
    if (id) capture(event, id, props);
  } catch {
    // Telemetry never blocks a write.
  }
}

/** `beskeder_send_result {kind, outcome}` */
export function trackSendResult(kind: SendKind, outcome: SendResultOutcome): void {
  send('beskeder_send_result', { kind, outcome });
}

/** `beskeder_form_unexpected {flow, missing:[selector names]}` */
export function trackFormUnexpected(flow: 'compose' | 'reply' | 'recipient' | 'attach', missing: readonly string[]): void {
  send('beskeder_form_unexpected', { flow, missing: missing.filter((m) => /^[A-Za-z_]{1,40}$/.test(m)).slice(0, 12) });
}
