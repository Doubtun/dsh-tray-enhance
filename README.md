# Tray menu enhancement

[中文文档](./README.zh.md)

Richer Windows tray menu for [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) (DSH) desktop: per-item icons, a restart entry, an update check, and a light/dark theme submenu.

## Install

The recommended way is from inside the DSH desktop client:

1. Open **Plugins** (插件) in the sidebar.
2. Click **Add plugin** (添加插件).
3. Enter the package name `dsh-tray-enhance` (or the repository URL `https://github.com/Doubtun/dsh-tray-enhance`).
4. Confirm the install, then restart DSH once so the tray code loads.

Alternatively, from a terminal:

```shell
dsh plugin add dsh-tray-enhance
```

## Menu

Right-clicking the DeepSeek Harness tray icon shows:

| Entry | What it does |
| --- | --- |
| Open | Shows and focuses the main window. |
| Restart | Relaunches the application, honoring the same quit checks as Exit. |
| Check for Updates | Opens the application's own update prompt. |
| Theme ▸ | Switches the application between light, dark, and follow system, mirroring the in-app appearance control. |
| Exit | Quits, keeping the existing confirmation for running and scheduled tasks. |

Every entry has its own icon. The icon palette follows the system light/dark state automatically.

## Settings

The bundle's settings page holds one choice and applies it without a restart:

| Setting | Values | Effect |
| --- | --- | --- |
| `language` | `auto`, `zh`, `en` | Menu labels. `auto` follows the application language; anything that is not Chinese falls back to English. |

The icon palette always follows the system light/dark state and is not user-configurable.

The page is a single-field form rendered on the bundle's own page in **Plugins**: open
**插件 (Plugins)**, find **托盘菜单增强 (Tray menu enhancement)**, and the configuration
block sits between the description and the row list. The value is mirrored to
`resources/tray-enhance/menu.json`; the tray watches that file and rebinds the native
context menu automatically, so a change shows up without a restart.

## Why a bundle has to touch the shell

The tray lives in the desktop shell's Electron main process, which the Host that loads
plugins runs separately from, so no Host Service or IPC message can reach it. This bundle
patches the shell's tray code instead, keeping the archive's byte layout intact because
`app.asar` records a SHA-256 for every file and the shell refuses to start on a mismatch.

The patched region is a short loader stub; the menu itself is written to
`resources/tray-enhance/tray.cjs` together with the icon PNGs. The first application saves
the original in `resources/tray-enhance/backup/main.js.orig`.

## How the appearance item reaches the application

The theme is a Host setting (`ui-theme`), and the shell process cannot write it. Clicking
Dark Mode switches `nativeTheme` for immediate effect on the window chrome and records the
request in `resources/tray-enhance/theme-request.json`; this bundle's Host half picks it up
and applies it through the settings Service, the same path the in-app appearance control
uses. The request left by a previous run is ignored, so a restart never re-applies an old
choice.

## Compatibility

The package declares **no** `engines.dsh` and **no** `@deepseek-ai/dsh-*` peer dependency,
so DSH never rejects it on a version basis. Its runtime uses only long-standing Electron
APIs (`Tray.setContextMenu`, `Menu.buildFromTemplate`, `nativeImage`, `nativeTheme`), and the
shell patch is applied only when the installed `lib/main.js` matches the expected tray region.

| DSH version | Status |
| --- | --- |
| `0.2.2-rc.3` – `0.2.2-rc.5`, `0.3.0-rc.5` | Verified — patch applies, native menu works |
| `0.4.0-rc.1` | Verified — adapted to the new `createDesktopTray` shell layout (1.0.3) |
| Other Windows desktop versions | Safe degradation: if the shell's tray region changes and no longer matches, the bundle logs a warning and leaves `app.asar` untouched (DSH's stock tray stays functional) |

Because the menu is bound natively with `tray.setContextMenu`, it works on Electron 44
(DSH `0.3.0-rc.5` and `0.4.0-rc.1`), where the older `right-click` + `popUpContextMenu`
approach no longer reliably showed the menu. The shell patch anchors on the `DesktopTray`
class declaration and a tabs-tolerant closing-brace pattern, so the old bare call site and
the 0.4 `createDesktopTray` closure are both recognized.

## Requirements and limits

- Windows desktop app only; the web build has no tray and is left untouched.
- Takes effect on the next DSH start, because the shell loads its tray code at launch.
- Re-applied automatically after an application update. A shell version this bundle does
  not recognize is reported and left unmodified rather than patched blindly.
- Removing the bundle restores the saved original shell code.

## Command line

The same logic is available while DSH is closed:

```shell
node tools/apply.mjs check
node tools/apply.mjs patch
node tools/apply.mjs restore
```

## Development

Maintainer guide — architecture, patch engine internals, local testing, release/mirror workflow, known pitfalls and a
chronological development log — is in
[docs/DEVELOPMENT.md](https://github.com/Doubtun/dsh-tray-enhance/blob/main/docs/DEVELOPMENT.md)
([中文](https://github.com/Doubtun/dsh-tray-enhance/blob/main/docs/DEVELOPMENT.zh.md)). Release history:
[CHANGELOG.md](https://github.com/Doubtun/dsh-tray-enhance/blob/main/CHANGELOG.md).

## License

[MIT](./LICENSE)
