# Changelog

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
