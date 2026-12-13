# Toolbar popup: why it cannot disable the extension on update

Owner rule: an update must never make a browser disable BetterLectio or prompt
users. This note is the evidence for adding `action.default_popup` to the
Chrome/Edge (chrome-mv3) build. Firefox and Safari get no popup and no badge;
their toolbar button keeps opening settings.

## Chromium (Chrome, Edge)

On every install/update, `ChromeExtensionRegistrarDelegate::CheckPermissionsIncrease`
([source](https://github.com/chromium/chromium/blob/main/chrome/browser/extensions/chrome_extension_registrar_delegate.cc))
compares the granted permission set with
`extension->permissions_data()->active_permissions()` through
`PermissionMessageProvider::IsPrivilegeIncrease`. Only if that returns true is
`DISABLE_PERMISSIONS_INCREASE` added.

`ChromePermissionMessageProvider::IsPrivilegeIncrease`
([source](https://github.com/chromium/chromium/blob/main/chrome/common/extensions/permissions/chrome_permission_message_provider.cc))
looks at API permissions, manifest permissions (only sockets, bluetooth,
mime-types handler and automation are `ManifestPermission`s) and host
permissions. Even then it disables only if the set of permission *warning
messages* grows. The `action` manifest handler
([source](https://github.com/chromium/chromium/blob/main/extensions/common/manifest_handlers/extension_action_handler.cc))
does not create permissions. A popup page is an extension page and is not a
permission either.

`action.setBadgeText` / `setBadgeBackgroundColor` need no permission (the
`action` key already exists), and `tabs.query` / `tabs.sendMessage` /
`tabs.create` work without the `tabs` permission.

### Update test (Chrome for Testing 156.0.8078.4, headless, offline)

- Throwaway RSA key → stable ID; v1 = the current `main` chrome-mv3 build with
  `key` and a localhost `update_url` added; CRXs packed with `--pack-extension`.
- Installed from a localhost update server via an external-extension JSON
  (`<binary dir>/extensions/<id>.json`, `external_update_url`). The location is
  `kExternalPrefDownload`, which is not a trusted location, so the permission
  check above runs (policy and unpacked installs skip it, so those would prove
  nothing). All other hosts were blocked with `--host-resolver-rules`.
- Update triggered with `chrome.developerPrivate.autoUpdate()`.

| Update | Result |
| --- | --- |
| v1 → v2 (+ trivial `default_popup`) | enabled, `disabledReason: null`, prefs `disable_reasons: []` |
| v1 → this branch's real build | enabled, `disabledReason: null`, prefs `disable_reasons: []` |
| v1 → v3 (+ popup + `"tabs"`) negative control | **disabled**, `disabledReason: "permissions_increase"`, prefs `disable_reasons: [2]` (`DISABLE_PERMISSIONS_INCREASE`) |

The negative control proves the setup detects the problem.

## Firefox

`AddonManager.updatePromptHandler`
([source](https://github.com/mozilla-firefox/firefox/blob/main/toolkit/mozapps/extensions/AddonManager.sys.mjs))
lets an update proceed silently unless `Extension.comparePermissions` finds new
`permissions`, `origins` or required `data_collection`. Those come from
`Extension.getRequiredPermissions()`
([source](https://github.com/mozilla-firefox/firefox/blob/main/toolkit/components/extensions/Extension.sys.mjs)):
`manifest.permissions`, the manifest origins, `devtools` when `devtools_page`
is set, and data collection. `browser_action` is not part of it.

The source says a popup is safe, but this was not tested empirically, so the
owner's "certain" bar is not met yet: the popup and badge are **excluded from
the Firefox build** until an update test like the Chromium one above passes
(manifest guard: `action_popup: null` for `firefox-mv2`).

## Safari

Safari's update handling is closed source and Apple does not document it. The
popup is excluded from the Safari build (`<meta name="manifest.include"
content="['chrome']">` in `entrypoints/popup/index.html`), the badge is
skipped there, and the manifest guard snapshot requires `action_popup: null`
for `safari-mv3`.
