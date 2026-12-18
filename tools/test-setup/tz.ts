// Preloaded by bunfig.toml for every `bun test` run in this repository.
//
// Lectio is Danish and most date logic (next school day, tonight's deadlines,
// lesson day spans) is written for Europe/Copenhagen wall time. Pinning the
// zone here makes the suite give the same answer on a developer laptop, in
// CI (UTC) and on a machine in any other zone. Bun applies a runtime change
// of process.env.TZ to Date and Intl.
//
// BL_TEST_TZ overrides the pin on purpose: CI runs the corpus and parser
// tests a second time under an extreme zone (Pacific/Kiritimati, UTC+14) to
// prove the parsers do not depend on the host zone at all.
const zone = process.env.BL_TEST_TZ?.trim() || 'Europe/Copenhagen';
process.env.TZ = zone;

const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
if (resolved !== zone) {
  throw new Error(`tools/test-setup/tz.ts: wanted time zone ${zone}, runtime reports ${resolved}`);
}

export {};
