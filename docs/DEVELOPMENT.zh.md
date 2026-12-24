# 开发与维护手册

本文件记录 `dsh-tray-enhance` 的架构、工作原理、本地测试方法、发布流程，以及从项目开始到现在的开发日志。
目标：**即使原对话窗口关闭、上下文清空，只看本仓库也能继续开发、排查和发布。**

> English version: [DEVELOPMENT.md](./DEVELOPMENT.md) · 用户安装说明见 [README.zh.md](../README.zh.md)

---

## 1. 这是什么

Windows 桌面端 DeepSeek Harness（DSH）的托盘增强插件。装好后右键任务栏托盘图标，会显示带图标的五项菜单：

| 菜单项 | 作用 |
| --- | --- |
| 打开（Open） | 显示并聚焦主窗口 |
| 重启（Restart） | 重新启动应用，遵循与退出相同的任务确认逻辑 |
| 检查更新（Check for Updates） | 打开应用自带的更新提示 |
| 主题 ▸（Theme） | 在 浅色 / 深色 / 跟随系统 间切换**DSH 客户端外观**，与客户端自带按钮同步 |
| 退出（Exit） | 退出应用，保留运行中/定时任务确认 |

- 每项有独立图标（16/32px 两套深浅色 PNG），**图标配色始终跟随系统深浅**，不提供设置项。
- 「设置 → 插件 → 托盘菜单增强」里可设置菜单语言 `language`：`auto`（跟随应用语言，非中文回退英文）、`zh`、`en`。
- 插件包名 `dsh-tray-enhance`（patch id / settings ns 是 `tray-enhance`，两者不同，详见下文）。

---

## 2. 仓库结构

```
dsh-tray-enhance/
├── index.js                 Host 半身：导出 Config、apply(ctx, config)，维护设置与主题桥
├── client.js                Client 半身：在插件页渲染语言下拉框（React，无打包步骤）
├── cordis.patch.yml         Bundle patch：insert id=tray-enhance name=dsh-tray-enhance
├── package.json             name/version/exports/files/dsh.bundle/dsh.client/peerDependencies
├── lib/
│   ├── apply.js             编排：写图标与 tray.cjs → 读 asar → 打补丁/还原；备份
│   ├── asar.js              ASAR 读写：定位 lib/main.js、改 SHA-256、校验
│   ├── patch.js             补丁引擎：定位托盘区域、等长替换、丢弃 region 注释补足长度
│   ├── icons.js             纯 JS 图标栅格化 + PNG 编码（zlib）
│   └── tray-runtime.cjs     运行在 Electron 主进程的托盘实现，会被复制为 resources/tray-enhance/tray.cjs
├── tools/apply.mjs          命令行：check / dry / patch / restore [--report 文件]
├── locale/{en,zh}.json      插件元信息（标题/描述/详情路径）
├── docs/
│   ├── DETAIL.md, DETAIL.zh.md   插件详情页（单图）
│   ├── preview.svg               详情页插图
│   ├── DEVELOPMENT.md            本文件（英文）
│   └── DEVELOPMENT.zh.md         本文件
├── README.md, README.zh.md  用户文档（安装、菜单、设置、兼容性）
├── CHANGELOG.md             版本变更
├── LICENSE                  MIT
└── .gitignore
```

---

## 3. 核心难点：托盘在 Electron 主进程里

DSH 插件（包括 Host 半身）运行在独立的 **Host 子进程**中；而 Windows 托盘 `Tray` / `Menu` 只在 **Electron 主进程**（`app.asar/lib/main.js` 的 `DesktopTray` 类）里。没有任何 Host Service 或 IPC 可以触达托盘。

所以插件只能改写已安装的桌面端外壳代码：

1. 读 `resources/app.asar` 里的 `lib/main.js`；
2. 在字节级别做两处**等长**替换（`lib/patch.js`）；
3. 重新计算该文件的 SHA-256 并写回 asar header（`lib/asar.js`）——asar 为每个文件记录了完整性哈希，哈希不匹配时 Electron 会拒绝加载。

### 3.1 ASAR 细节（`lib/asar.js`）

- 头布局：前 8 字节 pickle 前导，`u32[4]` = header size，`u32[12]` = JSON 长度；header JSON 从偏移 16 开始；数据区起点 = `8 + headerSize`。
- `header.files.lib.files['main.js']` 有 `offset` / `size` / `integrity{hash, blocks}`。单块文件的哈希在 header 中出现两次（`hash` 与 `blocks[0]`），两处都要改写。
- **必须**在 `process.noAsar = true` 下用原生 `fs` 同步操作：Electron 自己的 `fs` 会把含 `.asar` 的路径解析进归档且只读；`process.noAsar` 需保存/恢复，避免影响其他插件。
- 只改 `lib/main.js` 的数据区域、其 header 中两处 64 位十六进制哈希；不移动其它文件偏移，文件总大小不变。

### 3.2 补丁两处区域（`lib/patch.js`）

- **区域 A**：从 `var DesktopTray = class {` 到其后的 `\n//#endregion`。原内容（`DesktopTray` 类）被替换为一段很短的加载桩：
  - `createRequire(import.meta.url)(join(process.resourcesPath, "tray-enhance", "tray.cjs"))` 加载真正的运行时；
  - 导出 `DesktopTray = trayEnhanceRuntime.DesktopTray ?? <原生两项菜单 fallback>`；
  - 导出 `requestTheme(preference) => trayEnhanceRuntime.requestTheme?.(preference)`。
  - 起始锚点用类声明本身（不再依赖前置注释文字）：0.2.2–0.3.0 是 `/** Windows system tray:`，0.4.0 改成了 `/** Desktop system tray:`，但 `var DesktopTray = class {` 保持不变。
- **区域 B**：从 `tray = new DesktopTray({` 到正则 `/\n\t+\} catch/` 匹配到的位置（容忍缩进：0.2.2–0.3.0 是一层 tab 的 `\n\t} catch`，0.4.0 在 `createDesktopTray` 闭包里是两层 tab 的 `\n\t\t} catch`）。在原有 `open`/`quit` 回调基础上补充 `restart`、`checkUpdates`、`setTheme`（`nativeTheme.themeSource = preference; requestTheme(preference)`）。`iconPath` 行在 0.4.0 变为按平台选择，替换文本仍写 Windows 用的 `trayIconPath`（插件仅支持 Windows 桌面端）。
- **等长保证**：补丁文本比原区域短时，剩余字节用空格补在区域 A 末尾的注释行（`//` + 空格）；若补丁更长，则从文件其它位置删掉若干 bundler 的 `//#region` / `//#endregion` 注释行补足。最终 `output.length === input.length`，否则抛错不写。
- **区域形状校验**（`EXPECTED`）：区域 A 必须含 `messages.openApplication` 与 `setContextMenu(Menu.buildFromTemplate`；区域 B 必须含 `iconPath:` 与 `app.quit()`；且锚点必须唯一出现。
- **状态机**（`classify`）：
  - `patched`：含 `// tray-enhance v4`；
  - `stale`：含旧标记 `// tray-enhance v`（旧版补丁）；
  - `pristine`：锚点匹配成功、可打补丁；
  - `unsupported`：锚点不匹配（DSH 改了外壳结构）→ **只警告，绝不修改 archive**，DSH 原生托盘保持可用。
- 处理 `stale`：只有当备份 `backup/main.js.orig` 与当前 `lib/main.js` 字节数相同且 `classify` 为 `pristine` 时，才写回备份并重新分类；否则返回 `stale-backup-mismatch`（不写 archive），避免把旧版本外壳的备份误还原到新版本。
- 1.0.2 放宽了 `REGION_A_END`（不再依赖紧随的 region 名称）；1.0.3 进一步改用以 `var DesktopTray = class {` 为起点的锚点 + 容忍缩进的结束匹配，兼容 DSH `0.2.2-rc.3` – `0.3.0-rc.5` 与 `0.4.0-rc.1`（0.4 的托盘调用点移进了 `createDesktopTray` 闭包）。

### 3.3 磁盘文件（运行期，位于 `process.resourcesPath/tray-enhance/`）

| 文件 | 生成者 | 说明 |
| --- | --- | --- |
| `tray.cjs` | Host `apply()` 每次启动从 `lib/tray-runtime.cjs` 复制 | 被主进程 `main.js` 加载；**改动后需重启 DSH** 才生效（主进程启动时加载） |
| `light-*.png` / `dark-*.png` 及 `@2x.png` | Host `apply()` 用 `lib/icons.js` 重新生成 | 5 个动作 × 深浅 × 16/32px，共 20 个 |
| `menu.json` | Host 半身 | 托盘运行时读取：`{"language":"auto","theme":"light"}`（`language` 为用户配置，`theme` 为宿主当前主题偏好） |
| `theme-request.json` | Electron 主进程（点击托盘「主题」子菜单） | `{"preference":"light|dark|system","at":时间戳}`，Host 轮询消费 |
| `theme-error.json` | Host 半身 | 主题写入失败时的诊断（成功时不会写） |
| `backup/main.js.orig` + `meta.json` | Host 首次打补丁时 | 原始 `lib/main.js` 字节与摘要；用于恢复/自愈 |

注意：补丁和资源在 `app.asar` 之外，**应用更新会覆盖 `app.asar`**，但插件下次启动时会检测 `pristine` 并自动重打补丁；`backup/` 保留旧备份，如果检测到 `stale` 会先还原再重打。

---

## 4. 托盘运行时（`lib/tray-runtime.cjs`）

- 用 `new Tray(nativeImage.createFromPath(options.iconPath))` 创建图标；左键 `tray.on('click', () => options.open())`。
- **右键菜单用 `tray.setContextMenu(menu)` 原生绑定**（而不是旧的 `tray.on('right-click', () => tray.popUpContextMenu(menu))`）。
  - 1.0.2 修复：DSH 0.3.0-rc.5 内置 Electron 44.11.5，在 Windows 上 `right-click` + `popUpContextMenu` 不再可靠弹出菜单，表现为"插件 active 但右键只有原生两项或没反应"。
- 菜单构建 `menu()`：读 `menuSettings()`（`menu.json`）；`labels()` 按 `settings.language`（`zh`/`en`，否则 `auto`）决定中英文；图标按 `nativeTheme.shouldUseDarkColors` 选 `dark-`/`light-` 前缀；主题子菜单为 3 个 `type:'radio'`，`checked` 取 `settings.theme`（若有效）否则 `nativeTheme.themeSource`；点击调用 `options.setTheme(preference)`。
- **实时刷新**：构造时 `relabel()` → `refreshMenu()`；`fs.watch(resources/tray-enhance)` 监听 `menu.json` / `theme-request.json` 变化触发 `refreshMenu()`；另有 1 秒 `setInterval` 兜底（`unref()` 不阻止退出）。`refreshMenu()` 用签名 `JSON.stringify([language, theme, shouldUseDarkColors, themeSource])` 去重，只有变化才重绑，避免无谓重建。
- `dispose()`：清定时器、关闭 watcher、销毁 tray。
- 图标读取 `menuIcon(name)`：同时存在 `@2x.png` 时用 `nativeImage.createEmpty()` + `addRepresentation({scaleFactor:1/2, buffer})` 提供高 DPI 版本。
- 主题请求 `requestTheme(preference)`：写 `theme-request.json`，由 Host 应用。

---

## 5. Host 半身（`index.js`）

### 5.1 Config 与 schemastery（踩过的关键坑）

```js
import z from '@deepseek-ai/schemastery'
export const Config = z.object({
  language: field(z.union(['auto', 'zh', 'en'])),  // field(inner) = inner.default('auto').volatile()
})
```

- **必须用静态 ESM `import`**，不能用 `createRequire(...)('@deepseek-ai/schemastery')`：schemastery 的 `.cjs` 入口会 `require('@deepseek-ai/cosmokit')`，而 cosmokit 只发布 ESM，导致 `ERR_REQUIRE_ESM_RACE_CONDITION` → 模块 `Config` 变成 `undefined`。
- loader 用 ESM 解析器从 profile 的 node_modules 解析裸包名，所以 `package.json` 的 `peerDependencies` 写 `"@deepseek-ai/schemastery": "*"`（optional）即可，无需本地 `node_modules`。
- **字段必须 `.volatile()`**：DSH 的 `settings.describe()` 经过 `volatileForm(schema)` 过滤，没有 volatile 字段的条目不暴露。`apply(ctx, config)` 里用 `readField(v)`（有 `.get()` 就调用）读最新值。
- 曾存在过的 `appearance` 字段已按用户要求**移除**（图标配色固定跟随系统）；若在历史配置/描述中看到 appearance 均属旧版。`effective(config)` 只返回 `{language}`。

### 5.2 `apply(ctx, config)` 流程

1. `ensureTrayEnhancement()`（`lib/apply.js`）：写图标 + `tray.cjs` 到 support 目录；读 arch，
   - `stale` → 用 backup 还原再分类（无备份/只读/不支持会返回对应 action，不修改）；
   - `patched` → `already-patched`；
   - `pristine` → `patchMain` → 记录备份 → `writeShell` → `verifyShell`（不一致则回滚原字节）；
   - 返回 `{action, paths, digest, restartRequired...}`。
2. 按 `action` 输出日志（`patched`/`unsupported-shell`/`read-only-archive` 等）。
3. `writeMenuSettings(support, effective(config))` 写 `menu.json`。
4. 仅当 `patched`/`already-patched` 时启动 `watch()`。

### 5.3 主题桥（托盘主题 → DSH 设置）

- 运行时：点击「主题 ▸」→ 主进程设 `nativeTheme.themeSource = preference`（窗口立即变化）→ `requestTheme` 把 `{preference, at}` 写到 `theme-request.json`。
- Host `watch()` 每 900ms 轮询：
  - 每 30 个 tick（约 27s）重新从 `settings.describe()` 读取 `ui-theme` 的 `preference` 作为 `theme`（因为用户也可能在应用内切换外观），并镜像到 `menu.json`；
  - 读到请求且 `request.at > applied` 时，找 `settings.describe()` 中 `ns === 'ui-theme'` 或 `ns.endsWith(':ui-theme')` 的条目，调 `settings.update(entry.ns, { preference })` 落库；成功则更新 `theme` 并写 `menu.json`；失败写 `theme-error.json`。
- 启动时若 `theme-request.json` 比当前时间早超过 60 秒，视为旧会话残留、忽略（避免重启后覆盖用户当前选择）。
- **HMR 坑**：`apply` 的定时器继承了 HMR 的 `AsyncLocalStorage` 上下文，`settings.update` 会抛 `HMR transactions cannot be nested`。`applyTheme()` 先调用 `ctx.get('hmr').executing.exit(() => write())` 清除上下文再写（实测有效）；没有 hmr 时退回 `hmr.runExclusive()` 或直接写。
- `menu.json` 的 `theme` 字段由 Host 维护，供托盘子菜单正确勾选。

---

## 6. Client 半身（`client.js`）

浏览器端无打包步骤，直接：

```js
window.__ModuleLoader__.load({
  id: 'dsh-tray-enhance',            // 必须等于包名
  factory(require) { const React = require('react'); ... return { inject: ['slots','locale','configForms'], apply(ctx){...} } }
})
```

- `package.json` 需声明 `"exports": { "./client": "./client.js" }` 和 `dsh.client: { platform: "web", immediately: true, inject: ["@deepseek-ai/dsh-client-locale","@deepseek-ai/dsh-client-ui-settings","@deepseek-ai/dsh-client-ui-plugin-manager"] }`。
- 注册配置区块到 **`plugins.bundle.config`** 槽：
  ```js
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: 'dsh-tray-enhance',        // 必须等于 package.json name，插件管理器按包名找配置块
    locale: NS, inject: face,
  }, ConfigForm))
  ```
  没有这个 Client 注册，插件页不会出现配置入口（`plugins.row.config` 是另一回事；`plugins.bundle.config` 用于 bundle 级配置）。
- **命名空间**：`const form = ctx.configForms.get('tray-enhance')` —— 这里是 **patch id**（`cordis.patch.yml` 的 `id`，即 `settings.describe()` 的 `ns`），不是包名 `dsh-tray-enhance`。
- `form.getSnapshot()` 返回 `{status: 'ready'|'loading'|..., value:{language}, writable, revision}`；`form.subscribe(listener)`；`form.set(field, value)`。`ConfigForm` 组件用 `useState`/`useEffect` 订阅（**hooks 必须在组件内顶层调用**；早期把 hooks 放在普通辅助函数里导致组件异常、配置改不动）。
- 当前 UI：一个 `<select>`（菜单语言 auto/zh/en），文案走 `ctx.locale.register('tray-enhance', dict)` + `ctx.locale.bind('tray-enhance')`；图标配色选项已移除。样式用一个 `<style>`（`dataset.plugin='dsh-tray-enhance'`）在 `ctx.effect` 中插入/清理。

---

## 7. 版本兼容性

- `package.json` **不声明** `engines.dsh`，也**不声明**任何 `@deepseek-ai/dsh-*` peerDependency（只有可选的 schemastery peer）→ DSH 不会因版本要求拒绝加载。
  - 若以后要声明 `engines.dsh`，必须用包含预发布后缀的 SemVer 区间（如 `^0.2.2-rc.3`），而不是 `^0.2.2`；DSH 安装器/加载器按实跑版本精确匹配。
- 已验证版本：
  - DSH `0.2.2-rc.3`（Electron 内置 Node 24.21，`hostProtocolVersion: 4`）：初版开发与验证；
  - DSH `0.2.2-rc.4` / `0.2.2-rc.5`：补丁锚点兼容（同一 `app.asar` 结构）；
  - DSH `0.3.0-rc.5`（Electron 44.11.5，Node 24.22.3，`hostProtocolVersion: 5`）：1.0.2 修复后目视确认托盘菜单正常；
  - DSH `0.4.0-rc.1`（Electron 44.11.5，Node 24.22.3，`hostProtocolVersion: 5`）：1.0.3 适配新版 `createDesktopTray` 外壳布局。
- 安全降级：未来 DSH 若大幅改写 `main.js` 托盘区域，补丁锚点匹配失败 → `unsupported-shell`，只记日志、不动 `app.asar`，原生托盘仍可用。用户可等插件适配新版本，或用 `tools/apply.mjs restore` 还原（如果之前打过补丁）。
- 补丁自愈：`stale` 旧补丁 → 用备份还原重打；应用更新后 `pristine` 会自动重打。

---

## 8. 本地开发与测试

### 8.1 环境事实（通用说明）

> 公开文档、提交记录与 Release 中不要写入本机的绝对路径、用户名或账号目录。机器专属的环境笔记只保存在本机私有文件，不要提交到仓库（也不在 npm 包里发布）。

- DSH 安装：使用环境变量 `DSH_INSTALL_DIR`（指向 `app.asar` 内的 CLI 包）与 `DSH_NODE_EXECUTABLE`（桌面可执行文件）；运行时资源目录以主进程的 `process.resourcesPath` 为准。2026-12-28 时运行版本为 DSH `0.4.0-rc.1`。
- 用 Electron 以纯 Node 方式跑 ASAR 感知脚本：设置 `ELECTRON_RUN_AS_NODE=1`，执行 `& $env:DSH_NODE_EXECUTABLE <script>`；只有这样才能用 Electron 的 `fs` 读取 `app.asar` 内部文件。
- 受限沙箱下 `.ps1` 里通过重定向 pipe 捕获子进程输出可能失败，可让脚本把结果写入临时文件再 `Get-Content`。
- 插件 profile：环境变量 `DSH_PROFILE_DIR`；安装记录在其 `package.json` 的 `dsh.profile.bundles` 与 `dependencies`。

### 8.2 快速检查

```powershell
# 语法检查（逐步）
& $env:DSH_NODE_EXECUTABLE --check index.js   # 需 ELECTRON_RUN_AS_NODE=1；在仓库根目录执行
# 补丁状态 / 演练 / 应用 / 还原（--report 写报告文件）
node tools/apply.mjs check  --report status.txt
node tools/apply.mjs dry    --report dry.txt     # 只写 main.js.patched + 图标，不动 asar
node tools/apply.mjs patch  --report patch.txt
node tools/apply.mjs restore --report restore.txt
```

### 8.3 建议的自测脚本（mock 主进程 electron，可在 Node 下跑）

1. **补丁引擎**：读 `resources/tray-enhance/backup/main.js.orig` → `classify` 应为 `pristine` → `patchMain` 长度不变 → `classify(patched) === 'patched'`。
2. **asar 完整性**：`process.noAsar = true` 读原始归档，取 header 中 `lib/main.js` 的 `integrity.hash` 与数据区实际 sha256 比较，需相等。
3. **托盘运行时**：拦截 `Module._load`，对 `electron` 返回 mock（Tray/Menu/nativeImage/nativeTheme；Tray 记录 `setContextMenu` 调用）；加载 `tray-runtime.cjs`；断言：
   - 构造后 `setContextMenu` 被调用 1 次；
   - 菜单为 `打开 | 重启 | separator | 检查更新 | 主题(3 个 radio) | separator | 退出`（zh 语言下）；
   - 修改 `menu.json` 后 `refreshMenu()` 再调用 `setContextMenu`，语言/主题 radio 跟随；
   - 无变化时不重复重绑；
   - 用后恢复 `menu.json` 原内容。
4. **配置 schema**：`cordis_inspect_query`（如可用）或直接 `Config.toJSON()` 确认只有 `language` 且 `volatile: true`。
5. **目视**：重启 DSH 后右键托盘图标确认菜单五项与图标（这是最终判据）。

---

## 9. 发布流程（npm + 镜像 + GitHub Release）

### 9.1 发版前

1. 修改 `package.json` 的 `version`；更新 `CHANGELOG.md`；必要时更新 `README*` 兼容性说明。
2. 跑语法检查 + 自测；`npm pack --dry-run` 确认 `files` 包含所有需要文件（20 个左右，约 22–24 KB）。
3. `git add -A && git commit`；推送 GitHub（可能需要 Clash 代理）：
   ```powershell
   git -c http.proxy=http://127.0.0.1:7897 -c https.proxy=http://127.0.0.1:7897 push origin main
   ```
4. 创建 GitHub Release（见 9.4）。

### 9.2 npm 发布（token 安全）

- 使用 npm 账号的 **Automation token**（`npm_` 开头）。普通/Classic token 或 2FA 账户可能触发 `EOTP`（需要 `--otp`），过期 token 会 401（`npm whoami` 401）。
- **不要写进任何持久文件**：用临时 `.npmrc` + 环境变量：
  ```powershell
  $npmrc = './.npmrc.tmp'   # 临时文件，发布后删除；已列入 .gitignore
  Set-Content -LiteralPath $npmrc -Value '//registry.npmjs.org/:_authToken=${NPM_AUTH_TMP}' -Encoding utf8 -NoNewline
  $env:NPM_AUTH_TMP = '<token>'
  npm publish --access public --userconfig $npmrc
  Remove-Item -LiteralPath $npmrc -Force
  $env:NPM_AUTH_TMP = $null
  ```
- 检查登录：`npm whoami --userconfig $npmrc` 应输出 `doubtun`。
- 新包/新版本走 **staged publishing**：`npm publish` 返回成功（`PUT 202`）后，registry 先出现临时占位 `0.0.0-stage`（描述 `Temporary package placeholder for staged publishing`），真实版本与 tarball 通常 1–3 分钟异步上线。轮询：
  ```powershell
  npm view dsh-tray-enhance version --registry=https://registry.npmjs.org/
  Invoke-WebRequest 'https://registry.npmjs.org/dsh-tray-enhance/-/dsh-tray-enhance-<ver>.tgz' -Method Head
  ```
  直到 tarball 返回 200 再继续。

### 9.3 国内镜像 npmmirror 同步（重要）

DSH 客户端会同时询问多个 registry，**第一个返回成功结果的镜像会被采用**；npmmirror 若停在旧的 0.0.0-stage/旧版本，会导致安装时报 `declares no dsh.bundle` 等假错误。新版本发布后需强制同步：

```powershell
# PUT（不是 GET/POST）触发同步
$r = Invoke-WebRequest 'https://registry-direct.npmmirror.com/-/package/dsh-tray-enhance/syncs' -Method Put -UseBasicParsing
# 返回 {"ok":true,"id":"<syncId>",...}
# 查看日志直到出现 "Synced version <ver> success" 与 "Synced 1 tags: [{...,"tag":"latest","version":"<ver>"}]"
Invoke-WebRequest "https://registry-direct.npmmirror.com/-/package/dsh-tray-enhance/syncs/<syncId>/log" -UseBasicParsing
```

- 若上游 tarball 尚为 404，同步日志会显示 `download tarball error ... 404`；等待 tarball 200 后重试 PUT。
- 验证：`npm view dsh-tray-enhance@<ver> version dsh.bundle.patch --registry=https://registry.npmmirror.com/`。

### 9.4 GitHub Release 与标签

仓库目前版本历史：

| 版本 | 提交 | 说明 |
| --- | --- | --- |
| v1.0.0 | `4244c79` | 初版：五图标菜单、重启/检查更新/主题子菜单、语言设置、自维护外壳补丁 |
| v1.0.1 | `f73dec7` | 重新发布以刷新镜像清单、暴露 `dsh.bundle` |
| v1.0.2 | `bce6a54` | 修复 Electron 44 下托盘菜单不显示；原生 `setContextMenu`；实时刷新；锚点跨版本；兼容性文档 |

以后发版用 `gh release create` 为每个版本建 Release（带 notes 文件）。注意 `gh` 在受限网络下可设代理环境变量 `$env:HTTPS_PROXY='http://127.0.0.1:7897'`。

### 9.5 本机升级插件

```powershell
# 通过 plugin_manager：remove_bundle target=dsh-tray-enhance，然后
# install_bundle target='dsh-tray-enhance@<ver>' registry='https://registry.npmmirror.com/'
```

- 安装时**带上精确版本号**：profile 的 `dependencies` 可能是 `^1.0.1`，且 pnpm 有 `minimumReleaseAge` 策略，不带版本会解析到旧版；`install_bundle` 会把版本写进 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`。
- 安装/更新后**必须重启一次 DSH**：主进程在启动时加载 `resources/tray-enhance/tray.cjs`，运行中的进程不会热替换。
- 安装后验证：profile 的 `node_modules/dsh-tray-enhance/package.json` 版本、`resources/tray-enhance/tray.cjs` 与插件源码 `lib/tray-runtime.cjs` 一致。

---

## 10. 已知坑与决策记录

| 主题 | 结论 |
| --- | --- |
| 为什么改外壳 | 托盘在主进程，Host 插件的服务/IPC 都够不着；只能等长改写 `lib/main.js` 并同步 SHA-256 |
| 包名 vs patch id | 包名 `dsh-tray-enhance`（slot key / 插件管理器 bundle 识别）；patch id 与 settings ns 是 `tray-enhance`（`configForms.get('tray-enhance')`） |
| `@local/tray-enhance` | 开发期本地占位名；1.0.0 发布前改为规范名。旧 profile 的 `cordis.patch.yml` 可能残留 `@local/tray-enhance` 覆盖行；如插件列表出现 unaddressable，可清理 |
| 配置入口不显示 | 必须同时：`Config` 可被 `fiber.runtime.Config` 读到且有 volatile 字段；客户端在 `plugins.bundle.config` 注册 key=包名。缺一不可 |
| `createRequire` 读 schema | schemastery CJS 依赖 ESM-only 的 cosmokit → 失败；改用静态 ESM import |
| `HMR transactions cannot be nested` | 定时器继承了 HMR AsyncLocalStorage 上下文；写设置前 `hmr.executing.exit()` |
| 配置表单改不动 | React hooks 误放在普通函数里导致组件异常不更新；必须放组件顶层。语言/配色曾都受影响 |
| 菜单图标配色选项 | 用户反馈难用后**移除**；图标始终跟随系统深浅（`nativeTheme.shouldUseDarkColors`） |
| 主题子菜单语义 | 切的是 **DSH 客户端主题**（`ui-theme`），含 浅色/深色/跟随系统；与设置页 `appearance`（已删）是两回事 |
| 历史残留文件 | `theme-request.json` 旧请求超过 60s 会被忽略；`theme-error.json` 是诊断；测试后清理避免干扰 |
| Electron 44 托盘 | `right-click` + `popUpContextMenu` 失效，改用 `setContextMenu`；设置/主题变化靠 fs.watch + 1s 轮询重建 |
| npm staged | 首次发布出现 `0.0.0-stage` 占位是 npm 的 staged publishing 机制；镜像可能卡在占位包导致 DSH 误判无 `dsh.bundle`，用 npmmirror 强制同步解决 |
| DSH 0.3.0-rc.5 其他插件报错 | 截图中的 `dsh-default-workspace@0.1.0` 是第三方插件 peer 范围过窄（`<0.3.0-0`）不兼容，与本插件无关，用户决定暂不处理 |

---

## 11. 开发日志（时间线）

- **2026-11-18（初版开发）**
  - 从零调查 DSH 0.2.2-rc.3 桌面端：托盘在主进程 `DesktopTray`，插件在 Host 子进程；`app.asar` 21,717 个文件带 SHA-256 完整性校验。
  - 设计等长补丁 + asar 哈希重写；`DesktopTray` 加载桩 + `resources/tray-enhance/tray.cjs` 运行时 + 20 个图标 PNG；`tools/apply.mjs` 支持 check/dry/patch/restore。
  - 加入 Windows `Tray` 增强菜单：Open / Restart / Check for Updates / Theme ▸ / Exit，中英标签，深色/浅色图标随系统。
  - 修复托盘主题子菜单无法写应用设置：`ui-theme` 由 Host 拥有，主进程写 `theme-request.json`，Host 轮询调 `settings.update`；解决 `HMR transactions cannot be nested`（`hmr.executing.exit`）。
- **2026-11-18（设置与客户端半身）**
  - 用 `Config`（schemastery）暴露设置；初版 `appearance` 选项 + `language` 选项。
  - 发现并修复：配置页"配置"区块不出现 → 需客户端半身在 `plugins.bundle.config` 注册；`Config` 由 ESM 静态导入构建（原 `createRequire` 路径失败）。
  - 修复 Client 表单 hooks 误用导致外观设置改不动；后按用户要求**移除** `appearance`，图标配色始终跟随系统，仅保留 `language`。
- **2026-11-18（GitHub 与 npm 分发）**
  - 建仓库 `Doubtun/dsh-tray-enhance`（public + MIT + topics），补 `LICENSE`、中文 README、.gitignore、CHANGELOG；包名从 `@local/tray-enhance` 改为 `dsh-tray-enhance`。
  - README 加中英互链（顶部超链接）。
  - 接入「变更请求与工作树」面板：会话工作目录切到仓库根，forge/worktree 插件为 DSH 内置已启用。
  - npm 发布 1.0.0；遇失败：token EOTP/过期、`0.0.0-stage` 占位包、npmmirror 停在占位导致 DSH 报 `declares no dsh.bundle`；发 1.0.1 并用 `PUT registry-direct.npmmirror.com/.../syncs` 强制同步解决。
- **2026-12-24（DSH 0.3.0-rc.5 / Electron 44 修复，1.0.2）**
  - DSH 升级到 0.3.0-rc.5（Electron 44.11.5，hostProtocolVersion 5）。用户反馈托盘菜单失效；检查发现插件 active、补丁已自动重打且哈希一致，但旧 `right-click`+`popUpContextMenu` 在 Electron 44 不弹菜单。
  - 改为 `tray.setContextMenu(menu)` 原生绑定 + `fs.watch`/1s 轮询重建（1.0.2）；放宽补丁锚点（0.2.2-rc.3 与 0.3.0-rc.5 生成字节一致的补丁）；README 增加兼容性表。
  - 发布 npm 1.0.2（Automation token；旧 token 过期/2FA），等待 staged 后强制同步 npmmirror 到 1.0.2；本机 profile 用精确版本升级到 1.0.2 并重启；用户目视检查通过。
  - 补建 GitHub Releases（v1.0.0 / v1.0.1 / v1.0.2）与本开发文档/日志。
- **2026-12-28（DSH 0.4.0-rc.1 外壳适配，1.0.3）**
  - DSH 更新到 0.4.0-rc.1（`app.asar` 12-27 更新，Electron 44.11.5）。插件启动时发现补丁标记消失、锚点不匹配 → `unsupported-shell` 安全降级，托盘恢复原生两项菜单。
  - 0.4.0 外壳把托盘类注释改为 `/** Desktop system tray:`，并把 `tray = new DesktopTray({...})` 调用点移进 `const createDesktopTray = () => { try { ... } catch }` 闭包，`iconPath` 变为 `process.platform === "linux" ? applicationIconPath : trayIconPath`。
  - 1.0.3：`patch.js` 区域 A 起点改为 `var DesktopTray = class {`，区域 B 结束改为 `/\n\t+\} catch/`，`EXPECTED` 放宽为 `iconPath:` + `app.quit()`；补丁标记升级 `// tray-enhance v4`；`apply.js` 的 stale 还原增加备份大小/类型校验（`stale-backup-mismatch`）。在 0.4.0 原始 `lib/main.js` 上补丁等长（1,108,952 字节）、通过 `--check`、SHA-256 重写正确。
  - 发布 1.0.3 到 npm / npmmirror 与 GitHub Release，更新本机 profile 后重启目视验证。

---

## 12. 后续维护检查清单

- [ ] 改代码后：语法检查（`--check`），补丁引擎/运行时 mock 测试，`tools/apply.mjs dry`。
- [ ] 发版：更新 version + CHANGELOG，提交推送（必要时 Clash 代理），npm 发布（临时 token），等待 staging，强制同步 npmmirror，验证两个 registry。
- [ ] GitHub：`gh release create` 新版本 release，notes 指向 CHANGELOG。
- [ ] 本机：`remove_bundle` + `install_bundle dsh-tray-enhance@<ver>`，重启 DSH，目视右键托盘。
- [ ] 若 DSH 新版外壳改动导致 `unsupported-shell`：读 `lib/main.js` 新 `DesktopTray`/调用处，更新 `lib/patch.js` 锚点与 `REGION_A_CODE`/`REGION_B_CODE`，并在兼容性表补充验证结果。
