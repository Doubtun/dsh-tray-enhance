'use strict'

/**
 * The enhanced Windows tray menu.
 *
 * This file is written to `resources/tray-enhance/tray.cjs` and loaded by a small
 * stub that the bundle patches into the desktop shell's `lib/main.js`. Keeping the
 * implementation here means the menu can change without touching the archive, and
 * the patched shell stays almost identical to the shipped one.
 *
 * Menu labels follow `menu.json`, which the bundle's Host half writes from its
 * settings page; the icon palette follows the same file. On Windows the native
 * context menu is bound with `tray.setContextMenu(menu)` (the pattern Electron
 * recommends since v30+; relying on `right-click` + `popUpContextMenu` stopped
 * showing the menu in Electron 44). The menu is rebuilt whenever the settings
 * file or the theme state changes, so a settings change needs no restart.
 */

const { Menu, Tray, nativeImage, nativeTheme } = require('electron')
const { existsSync, mkdirSync, readFileSync, watch, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const directory = join(process.resourcesPath, 'tray-enhance')
const settingsPath = join(directory, 'menu.json')
const requestPath = join(directory, 'theme-request.json')

const LABELS = {
  en: {
    open: 'Open',
    restart: 'Restart',
    updates: 'Check for Updates',
    theme: 'Theme',
    light: 'Light',
    dark: 'Dark',
    follow: 'Follow system',
    exit: 'Exit',
  },
  zh: {
    open: '打开',
    restart: '重启',
    updates: '检查更新',
    theme: '主题',
    light: '浅色',
    dark: '深色',
    follow: '跟随系统',
    exit: '退出',
  },
}

/** Settings written by the bundle's Host half; every field falls back to `auto`. */
function menuSettings() {
  try {
    const parsed = JSON.parse(readFileSync(settingsPath, 'utf8'))
    if (parsed !== null && typeof parsed === 'object') {
      return { language: parsed.language, appearance: parsed.appearance, theme: parsed.theme }
    }
  } catch {
    // No settings written yet: both fields follow the running system.
  }
  return {}
}

/**
 * Ask the Host to change the application's appearance.
 *
 * The preference is owned by the Host setting `ui-theme`, so the tray cannot write
 * it directly: it records the request here and the bundle's Host half applies it
 * through the settings Service, which is what the in-app appearance control does.
 * The shell updates `nativeTheme` itself so the change also reaches window chrome
 * immediately.
 */
function requestTheme(preference) {
  try {
    mkdirSync(directory, { recursive: true })
    writeFileSync(requestPath, JSON.stringify({ preference, at: Date.now() }))
  } catch (error) {
    console.warn('desktop tray: could not request an appearance change', error)
  }
}

/** One menu glyph, preferring the high-density artwork when it is installed. */
function menuIcon(name) {
  try {
    const standard = join(directory, `${name}.png`)
    if (!existsSync(standard)) return undefined
    const dense = join(directory, `${name}@2x.png`)
    if (!existsSync(dense)) return nativeImage.createFromPath(standard)
    const image = nativeImage.createEmpty()
    image.addRepresentation({ scaleFactor: 1, buffer: readFileSync(standard) })
    image.addRepresentation({ scaleFactor: 2, buffer: readFileSync(dense) })
    return image.isEmpty() ? undefined : image
  } catch {
    return undefined
  }
}

class DesktopTray {
  /**
   * @param options - Tray icon, locale reader, and the open, restart, update,
   * appearance, and quit actions supplied by the shell.
   */
  constructor(options) {
    this.options = options
    const tray = new Tray(nativeImage.createFromPath(options.iconPath))
    this.tray = tray
    this.signature = ''
    tray.on('click', () => {
      options.open()
    })
    // Bind the native context menu so Windows shows it on right click. Electron 44+
    // does not fire 'right-click' reliably without a bound context menu, so a
    // popUpContextMenu-only approach leaves the stock menu (or no menu) visible.
    this.relabel()

    // Rebind whenever the Host writes menu.json (language / theme preference), and
    // periodically as a fallback for platforms where fs.watch is unreliable.
    try {
      this.watcher = watch(directory, (_event, filename) => {
        if (filename === 'menu.json' || filename === 'theme-request.json') this.refreshMenu()
      })
      this.watcher.on('error', () => {})
    } catch {
      this.watcher = undefined
    }
    this.timer = setInterval(() => this.refreshMenu(), 1000)
    this.timer.unref?.()
  }

  /** Labels for the configured language, following the application when asked to. */
  labels(settings) {
    const preferred = settings.language === 'zh' || settings.language === 'en' ? settings.language : undefined
    const locale = this.options.locale().id
    const language = preferred ?? (typeof locale === 'string' && locale.toLowerCase().startsWith('zh') ? 'zh' : 'en')
    return LABELS[language] ?? LABELS.en
  }

  menu(cachedSettings) {
    if (this.tray === undefined) return undefined
    const settings = cachedSettings ?? menuSettings()
    const labels = this.labels(settings)
    const dark = settings.appearance === 'auto' || settings.appearance === undefined
      ? nativeTheme.shouldUseDarkColors
      : settings.appearance === 'dark'
    const icon = (name) => menuIcon(`${dark ? 'dark' : 'light'}-${name}`)
    const entry = (name, label, click) => {
      const image = icon(name)
      return image === undefined ? { label, click } : { label, icon: image, click }
    }

    // Mirrors the application's own appearance switch, including Follow system. The
    // Host reports the stored preference; the shell's own mirror is the fallback.
    const mirrored = nativeTheme.themeSource
    const stored = settings.theme
    const current = stored === 'light' || stored === 'dark' || stored === 'system' ? stored : mirrored
    const choice = (preference, label) => ({
      label,
      type: 'radio',
      checked: current === preference,
      click: () => this.options.setTheme(preference),
    })
    const themeIcon = icon('theme')
    const theme = {
      label: labels.theme,
      ...(themeIcon === undefined ? {} : { icon: themeIcon }),
      submenu: [
        choice('light', labels.light),
        choice('dark', labels.dark),
        choice('system', labels.follow),
      ],
    }

    return Menu.buildFromTemplate([
      entry('open', labels.open, () => this.options.open()),
      entry('restart', labels.restart, () => this.options.restart()),
      { type: 'separator' },
      entry('updates', labels.updates, () => this.options.checkUpdates()),
      theme,
      { type: 'separator' },
      entry('exit', labels.exit, () => this.options.quit()),
    ])
  }

  /** Rebuild and bind the native context menu when any input changed. */
  refreshMenu() {
    const tray = this.tray
    if (tray === undefined) return
    let settings
    try { settings = menuSettings() } catch { settings = {} }
    // Include the values that affect the menu, not just the file bytes: the theme
    // state can also change in the application's own appearance control.
    const signature = JSON.stringify([
      settings.language,
      settings.theme,
      nativeTheme.shouldUseDarkColors,
      nativeTheme.themeSource,
    ])
    if (signature === this.signature) return
    this.signature = signature
    const menu = this.menu(settings)
    if (menu === undefined) return
    if (typeof tray.setContextMenu === 'function') {
      tray.setContextMenu(menu)
    } else {
      // Defensive fallback for hypothetical runtimes without setContextMenu.
      tray.popUpContextMenu?.(menu)
    }
  }

  /** Refresh the tooltip and the bound context menu. */
  relabel() {
    const tray = this.tray
    if (tray === undefined) return
    tray.setToolTip(this.options.locale().messages.aboutProduct)
    this.signature = ''
    this.refreshMenu()
  }

  /** Remove the icon; called once the quit is confirmed so no dead icon outlives the process. */
  dispose() {
    clearInterval(this.timer)
    try { this.watcher?.close() } catch {}
    this.watcher = undefined
    const tray = this.tray
    this.tray = undefined
    tray?.destroy()
  }
}

module.exports = { DesktopTray, requestTheme }
