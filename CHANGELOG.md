# Changelog

## 1.0.4

- Documentation privacy: removed machine-specific paths and usernames from `docs/DEVELOPMENT.md` / `docs/DEVELOPMENT.zh.md` (environment variables and placeholders are used instead).
- Development docs are no longer included in the npm tarball; npm ships only the plugin detail assets (`docs/DETAIL*.md`, `docs/preview.svg`). README development links now point to GitHub.
- Added `.npmrc*` / `*.tgz` to `.gitignore`.

## 1.0.3

- Adapt to DSH `0.4.0-rc.1`: the shell moved `DesktopTray` under a `Desktop system tray` comment and into a `createDesktopTray` closure with a platform-specific `iconPath`. The patch engine now anchors on `var DesktopTray = class {` and matches the call-site closing brace with a tabs-tolerant pattern, so both the old (0.2.2–0.3.0) and new (0.4.0) shells patch cleanly.
- Patch marker is now `// tray-enhance v4`; shells carrying an older v3 patch are classified `stale` and re-patched. A restoration from a backup that does not match the current shell size/kind is refused (`stale-backup-mismatch`) instead of writing foreign bytes.
- Document tested DSH `0.4.0-rc.1` (Electron 44.11.5) compatibility.

## 1.0.2

- Fix the tray menu not appearing on DSH 0.3.0-rc.5 (Electron 44 / Windows): bind the native context menu with `tray.setContextMenu(menu)` instead of relying on `right-click` + `popUpContextMenu`, and rebuild it when settings or theme state change.
- Relax the shell patch anchors so the patch survives DSH's tray region changes between releases, producing byte-identical output on 0.2.2-rc.3 and 0.3.0-rc.5.
- Document tested DSH versions and safe degradation on newer shells in both READMEs.
- Add maintainer guide and development log in `docs/DEVELOPMENT.md` / `docs/DEVELOPMENT.zh.md`.

## 1.0.1

- Republish so registry mirrors refresh the manifest and expose `dsh.bundle`.

## 1.0.0

- Richer Windows tray menu: Open, Restart, Check for Updates, Theme submenu, and Exit, each with its own icon.
- Per-item icons with light/dark variants that follow the system appearance.
- Theme submenu switches the application between light, dark, and follow system, mirroring the in-app appearance control.
- Settings page chooses the tray menu language (Chinese, English, or follow the application).
- Self-maintaining shell patch: applies once per DSH version, re-applies after an update, and restores the original on uninstall.
