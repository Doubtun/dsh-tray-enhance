# Development & maintenance guide

This document records the architecture, working principles, local testing, release process, and a chronological
development log of `dsh-tray-enhance`. Goal: **even if the original chat is closed and its context is gone,
everything needed to continue developing, debugging and releasing lives in this repository.**

> 中文版: [DEVELOPMENT.zh.md](./DEVELOPMENT.zh.md) · User guide: [README.md](../README.md)

---

## 1. What this is

A Windows desktop plugin for DeepSeek Harness (DSH). Once installed, right-clicking the tray icon shows a five-entry
menu with icons:

| Entry | Action |
| --- | --- |
| Open | Show and focus the main window |
| Restart | Relaunch the app, honoring the same quit checks as Exit |
| Check for Updates | Open the app's own update prompt |
| Theme ▸ | Switch the **DSH client appearance** between Light / Dark / Follow system, mirroring the in-app control |
| Exit | Quit, keeping the confirmation for running/scheduled tasks |

- Each entry has its own icon (16/32px, light/dark PNG pairs); **the icon palette always follows the system light/dark
  state** and is not configurable.
- **Plugins → Tray menu enhancement** has a `language` setting: `auto` (follow app language; non-Chinese falls back to
  English), `zh`, `en`.
- Package name is `dsh-tray-enhance`; the patch id / settings namespace is `tray-enhance` (they differ — see below).

---

## 2. Repository layout

```
dsh-tray-enhance/
├── index.js                 Host half: exports Config and apply(ctx, config); settings + theme bridge
├── client.js                Client half: renders the language select on the plugin page (React, no bundler)
├── cordis.patch.yml         Bundle patch: insert id=tray-enhance name=dsh-tray-enhance
├── package.json             name / version / exports / files / dsh.bundle / dsh.client / peerDependencies
├── lib/
│   ├── apply.js             Orchestration: assets + tray.cjs → asar → patch/restore; backups
│   ├── asar.js              ASAR access: locate lib/main.js, rewrite its SHA-256, verify
│   ├── patch.js             Patch engine: anchors, equal-length replacement, banner trimming
│   ├── icons.js             Pure-JS glyph rasterizer + PNG encoder (zlib)
│   └── tray-runtime.cjs     Electron-main tray implementation; copied to resources/tray-enhance/tray.cjs
├── tools/apply.mjs          CLI: check / dry / patch / restore [--report file]
├── locale/{en,zh}.json      Plugin metadata (title / description / detail path)
├── docs/
│   ├── DETAIL.md, DETAIL.zh.md   Plugin detail pages (single image)
│   ├── preview.svg               Detail illustration
│   ├── DEVELOPMENT.md            This file
│   └── DEVELOPMENT.zh.md         Chinese version
├── README.md, README.zh.md  User docs (install, menu, settings, compatibility)
├── CHANGELOG.md             Release notes
├── LICENSE                  MIT
└── .gitignore
```

---

## 3. Core constraint: the tray lives in Electron's main process

DSH plugins (including the Host half) run in a **separate Host child process**. The Windows tray (`Tray` / `Menu`)
lives in the **Electron main process** (`app.asar/lib/main.js`, class `DesktopTray`). No Host Service or IPC can reach it.

So the plugin rewrites the installed shell:

1. Read `lib/main.js` inside `resources/app.asar`.
2. Make two **equal-length** byte-range replacements (`lib/patch.js`).
3. Recompute that file's SHA-256 and write it back into the asar header (`lib/asar.js`) — the archive records an
   integrity hash for every file and Electron refuses to load a file whose hash mismatches.

### 3.1 ASAR details (`lib/asar.js`)

- Header layout: 8-byte pickle preamble, `u32[4]` = header size, `u32[12]` = JSON length; header JSON starts at
  offset 16; data area starts at `8 + headerSize`.
- `header.files.lib.files['main.js']` has `offset` / `size` / `integrity{hash, blocks}`. For a single-block file the
  hash appears twice (in `hash` and `blocks[0]`); both are rewritten.
- **All** raw operations must run with `process.noAsar = true` and native `fs`: Electron's own `fs` resolves `.asar`
  paths into the read-only archive. Save/restore `process.noAsar` so other plugins are unaffected.
- Only the data bytes of `lib/main.js` and its two hex hashes in the header change; no other offsets move and the file
  size stays identical.

### 3.2 The two patch regions (`lib/patch.js`)

- **Region A**: from `var DesktopTray = class {` to the next `\n//#endregion`. The original `DesktopTray` class is
  replaced with a short loader stub that:
  - loads `createRequire(import.meta.url)(join(process.resourcesPath, "tray-enhance", "tray.cjs"))`;
  - exports `DesktopTray = trayEnhanceRuntime.DesktopTray ?? <stock two-entry fallback>`;
  - exports `requestTheme(preference) => trayEnhanceRuntime.requestTheme?.(preference)`.
  - The start anchor is the class declaration itself, not the comment text: 0.2.2–0.3.0 used
    `/** Windows system tray:` while 0.4.0 renamed it to `/** Desktop system tray:`, but
    `var DesktopTray = class {` is unchanged.
- **Region B**: from `tray = new DesktopTray({` to the regex `/\n\t+\} catch/` (tabs-tolerant: one tab in 0.2.2–0.3.0,
  two tabs inside 0.4.0's `createDesktopTray` closure). On top of the original `open`/`quit` callbacks it
  adds `restart`, `checkUpdates`, and `setTheme` (which sets `nativeTheme.themeSource = preference` and calls
  `requestTheme(preference)`). The `iconPath` line in 0.4.0 is platform-dependent; the replacement still writes
  `iconPath: trayIconPath` (this plugin targets Windows desktop only).
- **Length balancing**: if the replacement text is shorter than the original region, leftover bytes become trailing
  spaces on the comment line at the end of region A (`//` + spaces). If the patch grows, bundler `//#region` /
  `//#endregion` comment lines outside the replaced regions are dropped until the length matches. The result must be
  exactly the same length as the input or `patchMain` throws.
- **Shape checks** (`EXPECTED`): region A must contain `messages.openApplication` and
  `setContextMenu(Menu.buildFromTemplate`; region B must contain `iconPath:` and `app.quit()`; anchors
  must occur exactly once.
- **State machine** (`classify`):
  - `patched`: contains `// tray-enhance v4`;
  - `stale`: contains an older marker `// tray-enhance v`;
  - `pristine`: anchors match, patchable;
  - `unsupported`: anchors don't match (DSH changed the shell) → **warn only, never touch the archive**; DSH's stock
    tray stays functional.
- `stale` is self-healed only when the backup `backup/main.js.orig` has the same byte length as the current
  `lib/main.js` and classifies as `pristine`; otherwise `apply` returns `stale-backup-mismatch` without touching the
  archive, so a backup from an older DSH build can never be written back onto a newer shell.
- 1.0.2 loosened `REGION_A_END` (no longer depends on the following region name); 1.0.3 anchors on the
  `var DesktopTray = class {` declaration and a tabs-tolerant closing brace, covering DSH `0.2.2-rc.3`–`0.3.0-rc.5`
  and `0.4.0-rc.1` (0.4 moved the call site into a `createDesktopTray` closure).

### 3.3 On-disk support files (`process.resourcesPath/tray-enhance/`)

| File | Written by | Notes |
| --- | --- | --- |
| `tray.cjs` | Host `apply()` copies `lib/tray-runtime.cjs` each start | Loaded by the main process; **changing it needs a DSH restart** (main loads it at startup) |
| `light-*.png` / `dark-*.png` (+ `@2x.png`) | Host `apply()` re-renders via `lib/icons.js` | 5 actions × light/dark × 16/32px = 20 files |
| `menu.json` | Host half | Read by the tray runtime: `{"language":"auto","theme":"light"}` (`language` from config, `theme` = current Host theme preference) |
| `theme-request.json` | Electron main process (Theme submenu click) | `{"preference":"light\|dark\|system","at":timestamp}`; consumed by Host polling |
| `theme-error.json` | Host half | Diagnostics when a theme write fails (not written on success) |
| `backup/main.js.orig` + `meta.json` | Host on first patch | Original `lib/main.js` bytes and digest; used for restore/self-heal |

App updates overwrite `app.asar`; on the next start the plugin sees `pristine` and re-patches automatically. `backup/`
keeps the previous original; `stale` is restored from it and re-patched.

---

## 4. Tray runtime (`lib/tray-runtime.cjs`)

- Creates the icon with `new Tray(nativeImage.createFromPath(options.iconPath))`; left click opens the window.
- **Native right-click binding: `tray.setContextMenu(menu)`** — not the old
  `tray.on('right-click', () => tray.popUpContextMenu(menu))`.
  - Fixed in 1.0.2: DSH 0.3.0-rc.5 bundles Electron 44.11.5, where on Windows `right-click` + `popUpContextMenu`
    no longer shows the menu reliably (symptom: plugin active, patch present, but right-click shows the stock menu or
    nothing).
- `menu()`: reads `menuSettings()` (`menu.json`); `labels()` picks zh/en from `settings.language` (otherwise `auto`);
  icon variant is selected by `nativeTheme.shouldUseDarkColors` (`dark-`/`light-` prefix); theme submenu has three
  `type:'radio'` entries; `checked` uses `settings.theme` when valid, else `nativeTheme.themeSource`; click calls
  `options.setTheme(preference)`.
- **Live refresh**: constructor calls `relabel()` → `refreshMenu()`; `fs.watch(resources/tray-enhance)` triggers
  `refreshMenu()` on `menu.json` / `theme-request.json` changes; a 1-second `setInterval` fallback (`unref()`) also
  calls it. `refreshMenu()` deduplicates with a signature `JSON.stringify([language, theme, shouldUseDarkColors,
  themeSource])` and only rebinds when it changes.
- `dispose()`: clear interval, close watcher, destroy tray.
- `menuIcon(name)`: when `@2x.png` exists, builds an image with `nativeImage.createEmpty()` +
  `addRepresentation({scaleFactor:1/2, buffer})` for HiDPI.

---

## 5. Host half (`index.js`)

### 5.1 Config & schemastery (a real pitfall)

```js
import z from '@deepseek-ai/schemastery'
export const Config = z.object({
  language: field(z.union(['auto', 'zh', 'en'])),  // field(inner) = inner.default('auto').volatile()
})
```

- **Use a static ESM `import`**, never `createRequire(...)('@deepseek-ai/schemastery')`: schemastery's `.cjs` entry
  requires `@deepseek-ai/cosmokit`, which is ESM-only → `ERR_REQUIRE_ESM_RACE_CONDITION` → exported `Config` becomes
  `undefined` → `settings.describe()` skips the plugin.
- The loader resolves bare specifiers from the profile's `node_modules` via its ESM resolver; declare
  `peerDependencies: { "@deepseek-ai/schemastery": "*" }` (optional) — no local `node_modules` needed.
- **Fields must be `.volatile()`**: `settings.describe()` filters through `volatileForm(schema)`. In `apply(ctx,
  config)`, read fields with `readField(v)` (calls `.get()` when present).
- An `appearance` field existed earlier and was **removed** at the user's request (icon palette always follows system).
  `effective(config)` only returns `{language}`.

### 5.2 `apply(ctx, config)`

1. `ensureTrayEnhancement()` (`lib/apply.js`): write icons + `tray.cjs` to the support dir; read archive:
   - `stale` → restore from backup, reclassify (returns `stale-without-backup` / `read-only-archive` if it can't);
   - `patched` → `already-patched`;
   - `pristine` → `patchMain` → `recordBackup` → `writeShell` → `verifyShell` (roll back original bytes on mismatch).
2. Log the action (`patched` / `unsupported-shell` / `read-only-archive` / etc.).
3. `writeMenuSettings(support, effective(config))` → `menu.json`.
4. Only when `patched` or `already-patched`: start `watch()`.

### 5.3 Theme bridge (tray theme → DSH setting)

- Runtime: Theme ▸ click → main process sets `nativeTheme.themeSource = preference` (window updates immediately) →
  `requestTheme` writes `{preference, at}` to `theme-request.json`.
- Host `watch()` polls every 900 ms:
  - every 30 ticks (~27 s) re-reads `ui-theme`'s `preference` from `settings.describe()` into `theme` (users can also
    switch appearance in-app) and mirrors it to `menu.json`;
  - when a request has `request.at > applied`, finds the descriptor with `ns === 'ui-theme'` or `ns.endsWith(':ui-theme')`
    and calls `settings.update(entry.ns, { preference })`; on success updates `theme` and writes `menu.json`; on
    failure writes `theme-error.json`.
- At startup, a `theme-request.json` older than 60 s is a leftover from a previous session and is ignored (so a restart
  never overrides the user's current choice).
- **HMR pitfall**: timers created in `apply` inherit HMR's `AsyncLocalStorage` context; `settings.update` then throws
  `HMR transactions cannot be nested`. `applyTheme()` first calls `ctx.get('hmr').executing.exit(() => write())` to
  clear the context (verified); falls back to `hmr.runExclusive()` or a plain write.

---

## 6. Client half (`client.js`)

No bundler; plain browser artifact:

```js
window.__ModuleLoader__.load({
  id: 'dsh-tray-enhance',            // must equal the package name
  factory(require) { const React = require('react'); ... return { inject: ['slots','locale','configForms'], apply(ctx){...} } }
})
```

- `package.json` needs `"exports": { "./client": "./client.js" }` and `dsh.client: { platform: "web", immediately: true,
  inject: ["@deepseek-ai/dsh-client-locale","@deepseek-ai/dsh-client-ui-settings",
  "@deepseek-ai/dsh-client-ui-plugin-manager"] }`.
- Register the config block on the **`plugins.bundle.config`** slot:
  ```js
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: 'dsh-tray-enhance',        // must equal package.json name; Plugin Manager looks up bundle config by package name
    locale: NS, inject: face,
  }, ConfigForm))
  ```
  Without this Client registration the plugin page shows no configuration block. (`plugins.row.config` is for
  per-row config; bundle-level config uses `plugins.bundle.config`.)
- **Namespace**: `ctx.configForms.get('tray-enhance')` uses the **patch id** (`cordis.patch.yml`'s `id`, which is what
  `settings.describe()` returns as `ns`), not the package name.
- `form.getSnapshot()` → `{status, value:{language}, writable, revision}`; `form.subscribe(listener)`;
  `form.set(field, value)`. Hooks (`useState`/`useEffect`) must be called at the top level of the `ConfigForm`
  component (an earlier version put hooks in a plain helper, breaking updates so config edits did not stick).
- UI today: one `<select>` for language (`auto`/`zh`/`en`), text via `ctx.locale.register('tray-enhance', dict)` and
  `ctx.locale.bind('tray-enhance')`; styles inserted in `ctx.effect` via a `<style>` with
  `dataset.plugin='dsh-tray-enhance'` and removed on dispose.

---

## 7. Compatibility

- `package.json` declares **no** `engines.dsh` and **no** `@deepseek-ai/dsh-*` peerDependency (only the optional
  schemastery peer) → DSH never rejects it on version grounds.
  - If `engines.dsh` is ever added, use a range including the prerelease suffix (e.g. `^0.2.2-rc.3`, not `^0.2.2`);
    DSH checks against the running version exactly.
- Tested versions:
  - DSH `0.2.2-rc.3` (Node 24.21, `hostProtocolVersion: 4`): original development and verification;
  - DSH `0.2.2-rc.4` / `0.2.2-rc.5`: anchors compatible (same `app.asar` shape);
  - DSH `0.3.0-rc.5` (Electron 44.11.5, Node 24.22.3, `hostProtocolVersion: 5`): visually confirmed working after 1.0.2;
  - DSH `0.4.0-rc.1` (Electron 44.11.5, Node 24.22.3, `hostProtocolVersion: 5`): adapted to the new
    `createDesktopTray` shell layout in 1.0.3.
- Safe degradation: if a future DSH rewrites the tray area so anchors don't match → `unsupported-shell`: warn, leave
  `app.asar` untouched, the stock tray keeps working. Restore is available via `tools/apply.mjs restore` when a patch
  was applied before.
- Self-heal: `stale` patches are restored from backup and re-applied; after an app update `pristine` is re-patched
  automatically.

---

## 8. Local development & testing

### 8.1 Environment facts (generic)

> Never put absolute local paths, usernames or account directories in public docs, commit messages or Releases.
> Machine-specific environment notes belong in a local private file, not in this repository (and not in the npm package).

- DSH install: use `DSH_INSTALL_DIR` (the CLI package inside `app.asar`) and `DSH_NODE_EXECUTABLE` (the desktop
  executable); the runtime resource directory is the main process's `process.resourcesPath`. As of 2026-12-28 the
  running version is DSH `0.4.0-rc.1`.
- Run ASAR-aware scripts with Electron in plain-Node mode: `ELECTRON_RUN_AS_NODE=1` and
  `& $env:DSH_NODE_EXECUTABLE <script>` — only then does Electron's `fs` see inside `app.asar`.
- In the restricted sandbox, capturing a child process's piped stdout from PowerShell occasionally failed; writing the
  script output to a temp file and reading it worked.
- Plugin profile: `DSH_PROFILE_DIR`; its `package.json` (`dsh.profile.bundles` + `dependencies`) lists installed bundles.

### 8.2 Quick checks

```powershell
# syntax check (use ELECTRON_RUN_AS_NODE=1 or plain node)
node --check index.js
# patch state / dry-run / apply / restore (--report writes the report to a file)
node tools/apply.mjs check   --report status.txt
node tools/apply.mjs dry     --report dry.txt     # writes main.js.patched + icons only; does not touch asar
node tools/apply.mjs patch   --report patch.txt
node tools/apply.mjs restore --report restore.txt
```

### 8.3 Recommended self-tests (mock Electron main, runs under Node)

1. **Patch engine**: read `resources/tray-enhance/backup/main.js.orig` → `classify` is `pristine` → `patchMain` returns
   the same length → `classify(patched) === 'patched'`. On 0.3.0-rc.5 the patched SHA equals the installed archive's
   recorded SHA.
2. **ASAR integrity**: with `process.noAsar = true` read the raw archive, compare the `lib/main.js` header
   `integrity.hash` against the actual SHA-256 of its data — must be equal.
3. **Tray runtime**: intercept `Module._load`, return a mock for `electron` (Tray/Menu/nativeImage/nativeTheme; Tray
   records `setContextMenu` calls); require `tray-runtime.cjs`; assert:
   - constructor calls `setContextMenu` exactly once;
   - zh menu is `打开 | 重启 | separator | 检查更新 | 主题(3 radios) | separator | 退出`;
   - after changing `menu.json`, `refreshMenu()` rebinds and labels/radio follow;
   - no rebind when nothing changed;
   - restore `menu.json` afterwards.
4. **Config schema**: `Config.toJSON()` exposes only `language` with `volatile: true`.
5. **Visual**: restart DSH and right-click the tray icon — five entries with icons are the final acceptance test.

---

## 9. Release process (npm + mirror + GitHub Release)

### 9.1 Before release

1. Bump `package.json` `version`; update `CHANGELOG.md`; update README compatibility if relevant.
2. Run syntax checks + self-tests; `npm pack --dry-run` to verify `files` (≈20 files, 22–24 KB).
3. `git add -A && git commit`; push to GitHub (may need Clash proxy):
   ```powershell
   git -c http.proxy=http://127.0.0.1:7897 -c https.proxy=http://127.0.0.1:7897 push origin main
   ```
4. Create a GitHub Release (see 9.4).

### 9.2 npm publish (token hygiene)

- Use an npm **Automation token** (`npm_`…). Classic/publish tokens on a 2FA account raise `EOTP` (needs `--otp`);
  expired tokens return 401 (`npm whoami`).
- Never persist the token: temporary `.npmrc` + env var:
  ```powershell
  $npmrc = './.npmrc.tmp'   # temporary, delete after publishing; listed in .gitignore
  Set-Content -LiteralPath $npmrc -Value '//registry.npmjs.org/:_authToken=${NPM_AUTH_TMP}' -Encoding utf8 -NoNewline
  $env:NPM_AUTH_TMP = '<token>'
  npm publish --access public --userconfig $npmrc
  Remove-Item -LiteralPath $npmrc -Force
  $env:NPM_AUTH_TMP = $null
  ```
- Verify identity with `npm whoami --userconfig $npmrc` (expects `doubtun`).
- New packages/versions use **staged publishing**: `npm publish` succeeds (`PUT 202`), then the registry shows a
  `0.0.0-stage` placeholder ("Temporary package placeholder for staged publishing") for 1–3 minutes before the real
  version + tarball appear. Poll until the tarball returns HTTP 200:
  ```powershell
  npm view dsh-tray-enhance version --registry=https://registry.npmjs.org/
  Invoke-WebRequest 'https://registry.npmjs.org/dsh-tray-enhance/-/dsh-tray-enhance-<ver>.tgz' -Method Head
  ```

### 9.3 npmmirror sync (important for DSH users in China)

DSH asks several registries and **uses the first one that answers successfully**; if npmmirror is stale (still on
`0.0.0-stage` or an old version), installs fail with misleading errors such as `declares no dsh.bundle`. Force a sync
after each publish:

```powershell
# PUT (not GET/POST) triggers the sync task
$r = Invoke-WebRequest 'https://registry-direct.npmmirror.com/-/package/dsh-tray-enhance/syncs' -Method Put -UseBasicParsing
# -> {"ok":true,"id":"<syncId>",...}
# poll the log until "Synced version <ver> success" and latest tag changed
Invoke-WebRequest "https://registry-direct.npmmirror.com/-/package/dsh-tray-enhance/syncs/<syncId>/log" -UseBasicParsing
```

- If the upstream tarball is still 404, the sync log reports `download tarball error ... 404`; wait until the tarball
  returns 200 and PUT again.
- Verify: `npm view dsh-tray-enhance@<ver> version dsh.bundle.patch --registry=https://registry.npmmirror.com/`.

### 9.4 GitHub Releases and tags

Version history:

| Version | Commit | Summary |
| --- | --- | --- |
| v1.0.0 | `4244c79` | Initial release: five icon entries, restart/update check/theme submenu, language setting, self-maintaining shell patch |
| v1.0.1 | `f73dec7` | Republish so registry mirrors refresh the manifest and expose `dsh.bundle` |
| v1.0.2 | `bce6a54` | Fix tray menu missing on Electron 44: native `setContextMenu`, live refresh, looser anchors, compatibility docs |

Create Releases with `gh release create v<ver> --target <commit> --title ... --notes-file ...`; set
`$env:HTTPS_PROXY='http://127.0.0.1:7897'` if GitHub is unreachable.

### 9.5 Upgrading the local install

```powershell
# via plugin_manager: remove_bundle target=dsh-tray-enhance, then
# install_bundle target='dsh-tray-enhance@<ver>' registry='https://registry.npmmirror.com/'
```

- Always pass the **exact version**: the profile `dependencies` may be `^1.0.1` and pnpm's `minimumReleaseAge` policy
  can keep resolving an older version; `install_bundle` adds the version to `pnpm-workspace.yaml`'s
  `minimumReleaseAgeExclude`.
- **Restart DSH** after install/update: the main process loads `resources/tray-enhance/tray.cjs` at startup.
- Verify: profile `node_modules/dsh-tray-enhance/package.json` version, and `resources/tray-enhance/tray.cjs` equals the
  plugin's `lib/tray-runtime.cjs`.

---

## 10. Known pitfalls & decisions

| Topic | Takeaway |
| --- | --- |
| Why patch the shell | Tray is in the main process; Host services/IPC can't reach it → equal-length rewrite of `lib/main.js` + SHA-256 update |
| Package name vs patch id | Package `dsh-tray-enhance` (slot key / bundle identity); patch id and settings ns are `tray-enhance` (`configForms.get('tray-enhance')`) |
| `@local/tray-enhance` | Old dev name; renamed before 1.0.0. Old profile `cordis.patch.yml` may still contain a `@local/tray-enhance` override row; if the plugin list shows unaddressable, clean it up |
| Config block missing | Needs both: readable `Config` on `fiber.runtime.Config` with volatile fields, AND client registration in `plugins.bundle.config` keyed by package name |
| `createRequire` for schema | schemastery CJS needs ESM-only cosmokit → fails; use static ESM import |
| `HMR transactions cannot be nested` | Timers inherit HMR `AsyncLocalStorage`; call `hmr.executing.exit()` before writing settings |
| Config form not applying | Hooks were inside a plain helper; must be at component top level |
| Icon palette option | Removed at user request; icons always follow system (`nativeTheme.shouldUseDarkColors`) |
| Theme submenu meaning | Switches **DSH client theme** (`ui-theme`) among light/dark/follow-system — unrelated to the removed appearance setting |
| Leftover files | Old `theme-request.json` (>60s) is ignored; `theme-error.json` is diagnostic; clean up after tests |
| Electron 44 tray | `right-click` + `popUpContextMenu` stopped working; use `setContextMenu` + fs.watch/1s polling to rebuild |
| npm staged | New releases show `0.0.0-stage` placeholder initially; mirrors can stick on it causing DSH "no dsh.bundle" errors — force npmmirror sync |
| DSH 0.3.0-rc.5 other plugin error | `dsh-default-workspace@0.1.0` (third-party) has a too-narrow peer range (`<0.3.0-0`); unrelated to this plugin and left alone per user |

---

## 11. Development log (timeline)

- **2026-11-18 — initial build**
  - Investigated DSH 0.2.2-rc.3 desktop: tray is main-process `DesktopTray`; plugins run in a separate Host child;
    `app.asar` holds SHA-256 integrity for 21,717 files.
  - Designed equal-length patch + SHA-256 rewrite; loader stub + `resources/tray-enhance/tray.cjs` runtime + 20 icon
    PNGs; `tools/apply.mjs` (check/dry/patch/restore).
  - Built menu Open / Restart / Check for Updates / Theme ▸ / Exit with zh/en labels and system-following light/dark
    icons.
  - Theme bridge: main process writes `theme-request.json`, Host polls and calls `settings.update`; fixed
    `HMR transactions cannot be nested` via `hmr.executing.exit`.
- **2026-11-18 — settings and client half**
  - Exposed settings via schemastery `Config` (initially both `appearance` and `language`).
  - Found configuration block missing → client half must register on `plugins.bundle.config`; `Config` must be built by
    static ESM import (the earlier `createRequire` path failed).
  - Fixed client form hooks misuse so settings applied; then removed `appearance` per user request — icon palette always
    follows system, only `language` remains.
- **2026-11-18 — GitHub and npm distribution**
  - Created repo `Doubtun/dsh-tray-enhance` (public, MIT, topics), added LICENSE, Chinese README, .gitignore,
    CHANGELOG; renamed package `@local/tray-enhance` → `dsh-tray-enhance`.
  - Added top-of-README cross links between English and Chinese docs.
  - Enabled change-request & worktree tracking by switching the session working directory to the repo root (forge and
    worktree plugins are built into DSH and already enabled).
  - Published npm 1.0.0; hit token EOTP/expiry, `0.0.0-stage` placeholder, and npmmirror stuck on the placeholder
    causing DSH `declares no dsh.bundle`; released 1.0.1 and force-synced npmmirror via
    `PUT registry-direct.npmmirror.com/.../syncs`.
- **2026-12-24 — DSH 0.3.0-rc.5 / Electron 44 fix (1.0.2)**
  - DSH upgraded to 0.3.0-rc.5 (Electron 44.11.5, hostProtocolVersion 5). User reported tray menu not showing; the
    plugin was active and the patch had been re-applied with matching hash, but old `right-click` + `popUpContextMenu`
    doesn't open a menu on Electron 44.
  - Switched to native `tray.setContextMenu(menu)` plus `fs.watch`/1s polling rebuild (1.0.2); loosened patch anchors
    (byte-identical output on 0.2.2-rc.3 and 0.3.0-rc.5); added compatibility table to both READMEs.
  - Published npm 1.0.2 (Automation token; old token expired/2FA), waited for staging, force-synced npmmirror to
    1.0.2; upgraded local profile to the exact 1.0.2 and restarted; user visually confirmed the tray menu works.
  - Added GitHub Releases v1.0.0 / v1.0.1 / v1.0.2 and this development guide + log.
- **2026-12-28 — DSH 0.4.0-rc.1 shell adaptation (1.0.3)**
  - DSH upgraded to 0.4.0-rc.1 (`app.asar` updated 12-27, Electron 44.11.5). On startup the plugin found the patch
    marker gone and anchors mismatched → `unsupported-shell` safe degradation; the tray fell back to the stock
    two-entry menu.
  - 0.4.0 renamed the tray class comment to `/** Desktop system tray:` and moved `tray = new DesktopTray({...})` into a
    `const createDesktopTray = () => { try { ... } catch }` closure, with `iconPath` chosen by platform
    (`process.platform === "linux" ? applicationIconPath : trayIconPath`).
  - 1.0.3: `patch.js` region A starts at `var DesktopTray = class {`; region B ends via `/\n\t+\} catch/`;
    `EXPECTED` loosened to `iconPath:` + `app.quit()`; patch marker bumped to `// tray-enhance v4`; `apply.js` stale
    restore now validates backup size/kind (`stale-backup-mismatch`). On the pristine 0.4.0 `lib/main.js` the patch is
    equal-length (1,108,952 bytes), passes `--check`, and the SHA-256 rewrite is correct.
  - Released 1.0.3 to npm / npmmirror and a GitHub Release; upgraded the local profile and visually verified after a
    restart.

---

## 12. Maintenance checklist

- [ ] After code changes: syntax checks, patch engine + runtime mock tests, `tools/apply.mjs dry`.
- [ ] Release: bump version + CHANGELOG, commit/push (Clash proxy if needed), npm publish (temp token), wait for
      staging, force npmmirror sync, verify both registries.
- [ ] GitHub: `gh release create` for the new version, notes pointing at CHANGELOG.
- [ ] Local: `remove_bundle` + `install_bundle dsh-tray-enhance@<ver>`, restart DSH, visually check the tray menu.
- [ ] If a new DSH shell breaks anchors (`unsupported-shell`): read the new `DesktopTray` and call site in
      `lib/main.js`, update `lib/patch.js` anchors / `REGION_A_CODE` / `REGION_B_CODE`, and record the tested version
      in the compatibility table.
