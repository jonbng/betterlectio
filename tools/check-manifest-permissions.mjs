#!/usr/bin/env node
// Guard against accidental permission / match-pattern changes in the
// generated manifests.
//
// Why: adding a permission (or widening host access) makes Chrome and Edge
// disable the extension for every existing user until they accept the new
// warning, and stores may hold the update for extra review. Narrowing
// content-script matches silently turns features off. Any such change must be
// deliberate, so CI compares the build output with a committed snapshot.
//
// Usage:
//   node tools/check-manifest-permissions.mjs                 check all outputs
//   node tools/check-manifest-permissions.mjs chrome-mv3      check some outputs
//   node tools/check-manifest-permissions.mjs --skip-hosts    ignore host access
//       (fork PRs build without VITE_SUPABASE_URL, which changes the host list)
//   node tools/check-manifest-permissions.mjs --update        rewrite snapshot
//       (only for an intentional, owner-approved permission change)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = join(ROOT, 'manifest-permissions.snapshot.json');
const ALL_TARGETS = ['chrome-mv3', 'firefox-mv2', 'safari-mv3'];

const args = process.argv.slice(2);
const update = args.includes('--update');
const skipHosts = args.includes('--skip-hosts');
const targets = args.filter((a) => !a.startsWith('--'));
const selected = targets.length ? targets : ALL_TARGETS;

const sorted = (list) => [...new Set(list ?? [])].sort();
const isHostPattern = (value) => value.includes('://') || value === '<all_urls>';

function extract(manifest) {
  return {
    manifest_version: manifest.manifest_version,
    permissions: sorted(manifest.permissions),
    host_permissions: sorted(manifest.host_permissions),
    optional_permissions: sorted(manifest.optional_permissions),
    optional_host_permissions: sorted(manifest.optional_host_permissions),
    content_scripts: (manifest.content_scripts ?? [])
      .map((cs) => ({
        matches: sorted(cs.matches),
        exclude_matches: sorted(cs.exclude_matches),
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    // Which pages may load extension assets. MV2 lists bare resource paths.
    web_accessible_resources: (manifest.web_accessible_resources ?? [])
      .map((war) =>
        typeof war === 'string'
          ? war
          : { resources: sorted(war.resources), matches: sorted(war.matches) },
      )
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    // Changing the Gecko ID publishes a different add-on: existing Firefox
    // users would stop receiving updates.
    gecko_id: manifest.browser_specific_settings?.gecko?.id ?? null,
    // Toolbar popup page. Not a permission: Chromium decides "disable until the
    // user re-approves" only from permission warnings
    // (ChromeExtensionRegistrarDelegate::CheckPermissionsIncrease ->
    // PermissionMessageProvider::IsPrivilegeIncrease), and Firefox prompts only
    // for new permissions/origins/data collection (AddonManager
    // updatePromptHandler -> Extension.comparePermissions). Chromium verified
    // with a packed-CRX update test; see docs/toolbar-popup-update-safety.md.
    // Tracked so Firefox (not yet tested) and Safari (undocumented) stay
    // without a popup and any popup change is deliberate.
    action_popup: (manifest.action ?? manifest.browser_action)?.default_popup ?? null,
    // Firefox asks users to consent again when required data collection grows.
    gecko_data_collection_permissions:
      manifest.browser_specific_settings?.gecko?.data_collection_permissions ?? null,
  };
}

function withoutHosts(entry) {
  return {
    ...entry,
    permissions: entry.permissions.filter((p) => !isHostPattern(p)),
    host_permissions: '(skipped)',
    optional_host_permissions: '(skipped)',
  };
}

const actual = {};
const missing = [];
for (const target of selected) {
  const file = join(ROOT, '.output', target, 'manifest.json');
  if (!existsSync(file)) {
    missing.push(file);
    continue;
  }
  actual[target] = extract(JSON.parse(readFileSync(file, 'utf8')));
}
if (missing.length) {
  console.error(`::error::Missing build output: ${missing.join(', ')}`);
  process.exit(1);
}

if (update) {
  if (skipHosts) {
    console.error('::error::Refusing to --update with --skip-hosts.');
    process.exit(1);
  }
  const previous = existsSync(SNAPSHOT) ? JSON.parse(readFileSync(SNAPSHOT, 'utf8')) : {};
  const next = { ...previous, ...actual };
  for (const [target, entry] of Object.entries(next)) {
    if (entry.host_permissions.some?.((h) => h.split('://')[1]?.split('/')[0]?.includes('*'))) {
      console.error(`::error::${target} has a wildcard host permission; build with VITE_SUPABASE_URL set before updating the snapshot.`);
      process.exit(1);
    }
  }
  writeFileSync(SNAPSHOT, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`Updated ${SNAPSHOT} for: ${Object.keys(actual).join(', ')}`);
  process.exit(0);
}

if (!existsSync(SNAPSHOT)) {
  console.error(`::error::${SNAPSHOT} is missing.`);
  process.exit(1);
}
const expected = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));

let failed = false;
for (const [target, got] of Object.entries(actual)) {
  if (!expected[target]) {
    console.error(`::error::No snapshot entry for ${target}.`);
    failed = true;
    continue;
  }
  const want = skipHosts ? withoutHosts(expected[target]) : expected[target];
  const have = skipHosts ? withoutHosts(got) : got;
  for (const key of Object.keys({ ...want, ...have })) {
    const a = JSON.stringify(want[key]);
    const b = JSON.stringify(have[key]);
    if (a !== b) {
      failed = true;
      console.error(`::error::${target} manifest ${key} changed.\n  snapshot: ${a}\n  build:    ${b}`);
    }
  }
  if (!failed) console.log(`${target}: permissions and match patterns match the snapshot${skipHosts ? ' (hosts skipped)' : ''}.`);
}

if (failed) {
  console.error(
    '\nManifest permissions or match patterns differ from manifest-permissions.snapshot.json.\n' +
      'A new permission or wider host access disables the extension for existing Chrome/Edge users\n' +
      'until they approve it. Revert the change, or (only with explicit owner approval) run\n' +
      '`node tools/check-manifest-permissions.mjs --update` after a full build and commit the snapshot.',
  );
  process.exit(1);
}
