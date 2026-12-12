import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { readdir, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const isAdminBuild = process.env.BETTERLECTIO_ADMIN_BUILD === 'true';
const isAnonymizedAdminBuild = isAdminBuild && process.env.BETTERLECTIO_ANONYMIZED_BUILD === 'true';
const uploadPostHogSourceMaps = process.env.POSTHOG_UPLOAD_SOURCEMAPS === 'true';
const adminChromePublicKey = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA1jb6R9h8tEiyHAsEzouUaoY8BGMJrqDc7g4jbMKvZzxABDMkx43V46Q7aD6mIO1sBClitguOEgQoLPj9iKMNJJIk+ZUHUQTifCfQH7tOEYHKzono//E2FhlQfLgOY+mQ+T9hF32CQo93ha/w4xenFqQNdnOB4nLDUxmvaYQ+/Iwi/ok6B36/0mqJiUp42+OC6YD+ISiAWao/6PE0FMCywwAOA6ozSuutaG3RkhehhL5rCZey6wcvv03dcjvVdt0rJbClWjN/4YsFoj77fYMVP2zYi37L+iE3FrMgrM/UvdlKj/vYXdCB8HFlEc8bsH37UzE5iOJJ+49IhnTZ4PUf4QIDAQAB';

// Read lazily: WXT loads .env / .env.<mode> into process.env only after this
// file has been imported, so anything taken from .env must be read inside
// the `manifest` function below, never at module top level. Reading it
// eagerly made local builds fall back to the wildcard Supabase host while CI
// (which sets the variables in the job env) produced the pinned one.
function supabaseHostPermission(): string {
  return `${process.env.VITE_SUPABASE_URL || 'https://*.supabase.co'}/*`;
}

function adminHostPermission(): string {
  const adminApiOrigin = process.env.VITE_ADMIN_API_ORIGIN?.replace(/\/$/, '') || 'http://localhost:3000';
  const url = new URL(adminApiOrigin);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') {
    throw new Error('VITE_ADMIN_API_ORIGIN must use HTTPS (except localhost)');
  }
  if (url.origin !== adminApiOrigin) {
    throw new Error('VITE_ADMIN_API_ORIGIN must be an origin without a path');
  }
  return `${url.origin}/*`;
}

async function runCommand(command: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', env: process.env });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with status ${code ?? 'unknown'}`));
    });
  });
}

async function injectAndUploadPostHogSourceMaps(outDir: string, browser: string): Promise<void> {
  if (!process.env.POSTHOG_CLI_API_KEY) {
    throw new Error('POSTHOG_CLI_API_KEY is required for release source-map upload');
  }
  const files = await readdir(outDir, { recursive: true });
  const mapCount = files.filter((file) => file.endsWith('.map')).length;
  if (mapCount === 0) throw new Error(`No source maps were generated in ${outDir}`);

  const packageJson = JSON.parse(await readFile(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string };
  const releaseArgs = [
    '--directory', outDir,
    '--release-name', `betterlectio-extension-${browser}`,
    '--release-version', packageJson.version,
  ];
  const executable = path.resolve(
    __dirname,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'posthog-cli.cmd' : 'posthog-cli',
  );
  await runCommand(executable, ['sourcemap', 'inject', ...releaseArgs]);

  const javascriptFiles = files.filter((file) => file.endsWith('.js'));
  const injected = await Promise.all(javascriptFiles.map(async (file) => {
    const source = await readFile(path.join(outDir, file), 'utf8');
    return source.includes('chunkId=') || source.includes('_posthogReleaseId');
  }));
  if (!injected.some(Boolean)) throw new Error('PostHog did not inject metadata into any extension chunk');

  await runCommand(executable, ['sourcemap', 'upload', ...releaseArgs, '--delete-after']);
  const remainingMaps = (await readdir(outDir, { recursive: true })).filter((file) => file.endsWith('.map'));
  if (remainingMaps.length > 0) throw new Error('Uploaded source maps were not removed before packaging');
}

// See https://wxt.dev/api/config.html
export default defineConfig({
  // Admin builds are intentionally written outside the release workflow's
  // .output directory so they cannot be picked up by a store upload.
  outDir: isAnonymizedAdminBuild ? '.output-admin-anonymized' : isAdminBuild ? '.output-admin' : '.output',
  // A function so it is evaluated after WXT has loaded the .env files (see
  // supabaseHostPermission). Local builds must produce the same manifest as CI.
  manifest: () => ({
    name: isAnonymizedAdminBuild
      ? 'Better Lectio Admin (Anonymized)'
      : isAdminBuild ? 'Better Lectio Admin' : 'Better Lectio',
    ...(isAdminBuild ? { key: adminChromePublicKey, incognito: 'not_allowed' as const } : {}),
    description: 'Gør Lectio suverent bedre. Installér mobil appen også!',
    // No `version` key — WXT falls back to package.json's version, which
    // .github/workflows/release.yml bumps. Keeping it in one place only.
    author: 'Jonathan Bangert' as never,
    homepage_url: 'https://github.com/jonbng/betterlectio',
    action: {
      default_title: isAnonymizedAdminBuild
        ? 'Better Lectio Admin (Anonymized)'
        : isAdminBuild ? 'Better Lectio Admin' : 'Better Lectio',
    },
    permissions: isAdminBuild
      ? ['storage', 'cookies']
      : ['storage'],
    host_permissions: [
      supabaseHostPermission(),
      'https://eu.i.posthog.com/*',
      ...(isAdminBuild
        ? ['https://*.lectio.dk/*', adminHostPermission()]
        : []),
    ],
    web_accessible_resources: [
      {
        resources: ['assets/*'],
        matches: ['*://*.lectio.dk/*'],
      },
    ],
    // Declared on the config (not only the generate hook) so WXT 0.21 sees
    // the Firefox ID / data-collection permissions and skips those warnings.
    // Stripped from Chrome/Safari manifests.
    browser_specific_settings: {
      gecko: {
        id: isAdminBuild
          ? 'betterlectio-admin@jonathanb.dk'
          : '{c3b94c3b-a7d2-4130-9adc-75cc174b0aaa}',
        strict_min_version: isAdminBuild ? '115.0' : '109.0',
        data_collection_permissions: {
          required: ['none'],
        },
      },
    },
  }),
  hooks: {
    // Non-default UI dictionaries ship as JSON under the already
    // web-accessible assets/ folder instead of inside every content script;
    // lib/i18n/dictionaries/index.ts fetches the active one before first render.
    'build:publicAssets': async (_wxt, files) => {
      const { en } = await import('./lib/i18n/dictionaries/en');
      files.push({ relativeDest: 'assets/i18n/en.json', contents: JSON.stringify(en) });
    },
    'zip:start': async (wxt) => {
      if (uploadPostHogSourceMaps) {
        await injectAndUploadPostHogSourceMaps(wxt.config.outDir, wxt.config.browser);
      }
    },
    'entrypoints:found': (_wxt, entrypoints) => {
      // The dashboard handoff bridge is privileged. Remove it before WXT
      // imports or bundles entrypoints for every ordinary/store build.
      if (!isAdminBuild) {
        const bridgeIndex = entrypoints.findIndex((entrypoint) => entrypoint.name === 'admin-handoff');
        if (bridgeIndex >= 0) entrypoints.splice(bridgeIndex, 1);
      }

      // Privacy mode is a development-only admin variant. Keeping its DOM
      // rewriter out of every other artifact makes accidental activation in a
      // normal/store build impossible.
      if (!isAnonymizedAdminBuild) {
        const anonymizerIndex = entrypoints.findIndex((entrypoint) => entrypoint.name === 'admin-anonymize');
        if (anonymizerIndex >= 0) entrypoints.splice(anonymizerIndex, 1);
      }
    },
    // Keep WXT 0.20 compiler options. v0.21's generated tsconfig turns on
    // verbatimModuleSyntax, noUncheckedIndexedAccess, and a DOM lib that
    // clash with this Preact + @types/react setup (~570 tsc errors).
    'prepare:tsconfig': (_wxt, { tsconfig }) => {
      const opts = tsconfig.compilerOptions;
      delete opts.lib;
      opts.module = 'ESNext';
      delete opts.moduleDetection;
      delete opts.allowImportingTsExtensions;
      delete opts.verbatimModuleSyntax;
      opts.esModuleInterop = true;
      opts.forceConsistentCasingInFileNames = true;
      opts.resolveJsonModule = true;
      delete opts.noFallthroughCasesInSwitch;
      delete opts.noUncheckedIndexedAccess;
      delete opts.noImplicitOverride;
    },
    'build:manifestGenerated': (wxt, manifest) => {
      // `key` pins a separate, stable Chromium ID for unpacked admin builds.
      // It is Chromium-only; Firefox uses the separate Gecko ID below.
      if (wxt.config.browser !== 'chrome' && 'key' in manifest) {
        delete manifest.key;
      }
      // gecko lives on config.manifest so WXT's ID / data-collection
      // warnings stay quiet, but it must not ship on Chrome or Safari.
      if (wxt.config.browser !== 'firefox' && manifest.browser_specific_settings) {
        delete (manifest.browser_specific_settings as { gecko?: unknown }).gecko;
        if (Object.keys(manifest.browser_specific_settings).length === 0) {
          delete manifest.browser_specific_settings;
        }
      }
      if (wxt.config.browser === 'safari') {
        // Safari ships as a macOS-only Safari Web Extension (MV3) bundled inside
        // the BetterLectio Mac app. Built via `bun run build:safari` (--mv3) and
        // vendored into the mobile repo by scripts/sync-safari-extension.sh.
        manifest.name = isAdminBuild ? 'BetterLectio Admin' : 'BetterLectio';
        if (manifest.action && typeof manifest.action === 'object') {
          manifest.action.default_title = isAdminBuild ? 'BetterLectio Admin' : 'BetterLectio';
        }

        // `world: "MAIN"` on content_scripts requires Safari 18; MV3 service
        // workers require 16.4. The Mac app targets macOS 15, which ships
        // Safari 18 and can't be downgraded below it — so both are guaranteed
        // and no manifest workarounds are needed.
        manifest.browser_specific_settings = {
          ...(manifest.browser_specific_settings ?? {}),
          safari: { strict_min_version: '18.0' },
        };

        // Safari does NOT apply the host_permissions CORS bypass to a background
        // *service worker* — only to a background page/event page. Every Supabase
        // and PostHog request originates in entrypoints/background.ts, so emit
        // `scripts` alongside `service_worker`; Safari prefers `scripts` unless
        // `preferred_environment` says otherwise, while Chrome-shaped tooling
        // still sees a valid SW key. Safe because defineBackground() is called
        // with no options, so WXT emits a classic (non-module) script.
        // https://github.com/JamiesWhiteShirt/safari-service-worker-background-bug
        const background = manifest.background as
          | { service_worker?: string; scripts?: string[]; persistent?: boolean }
          | undefined;
        if (background?.service_worker) {
          background.scripts = [background.service_worker];
          delete background.persistent; // MV2-only key, meaningless in MV3
        }
      }
    },
  },
  webExt: {
    startUrls: ['https://www.lectio.dk/'],
  },
  zip: {
    // Maps are uploaded from the exact built directory before this archive is
    // created and must never ship inside a browser-store artifact.
    exclude: ['**/*.map'],
    // WXT 0.21: includeSources - excludeSources. Default include is all
    // non-dot files, so an explicit allowlist keeps AMO sources to the
    // files needed to rebuild the extension.
    includeSources: [
      'entrypoints',
      'components',
      'lib',
      'hooks',
      'styles',
      'public',
      'package.json',
      'bun.lock',
      'tsconfig.json',
      'wxt.config.ts',
      'preact-compat.d.ts',
      'database.types.ts',
      'README.md',
      'LICENSE',
      'PRIVACY.md',
      'SOURCE_CODE_REVIEW.md',
    ],
    excludeSources: [
      '**/*.test.ts',
      ...(!isAdminBuild ? ['entrypoints/admin-handoff.content.ts', 'lib/admin-session-handoff.ts'] : []),
      ...(!isAnonymizedAdminBuild ? ['entrypoints/admin-anonymize.content.ts'] : []),
      'styles/globals.before-restore-recovery.css',
    ],
  },
  vite: () => ({
    plugins: tailwindcss(),
    build: uploadPostHogSourceMaps ? { sourcemap: 'hidden' } : undefined,
    resolve: {
      // Use posthog-node's edge build (no Node.js-specific APIs like async_hooks)
      // so it works in browser extension content scripts and service workers.
      conditions: ['edge', 'edge-light', 'workerd', 'browser', 'import', 'module', 'default'],
      alias: {
        '@': path.resolve(__dirname, './'),
        'react': 'preact/compat',
        'react-dom': 'preact/compat',
        'react/jsx-runtime': 'preact/jsx-runtime',
      },
    },
  }),
});
