# 可执行化与版本标记管理方案（临时工作稿）

> 日期：2026-12-19  
> 仓库：`F:\DEV\proj-zaweze\fgo-tools-latest`，分支 `main`，HEAD `2e0747e`  
> 本地环境：Node `v26.15.0`；`node --test "test/**/*.test.mjs"` 当前 134 项通过；`config.js` 的 `assetVersion` 为 `123`  
> 状态：**阶段 0–3 已实施**（版本管理、APP_ROOT、便携包、SEA 单 exe、CI 发布）。本文件为实施计划工作稿。

---

## 1. 需求

1. **生成无需 Node 环境的可执行版本**：面向普通玩家（主要 Windows），双击即可运行，保留现有功能（数据下载、图鉴、组队规划、账号导入、ADB 抓包等）。
2. **版本标记管理**：让应用版本、构建标记、静态资源缓存键、数据版本有明确规则，发布可追溯，升级不踩旧缓存/旧数据。

---

## 2. 现状关键事实

### 2.1 Node 在后端承担什么

- 静态托管 + API 聚合：`server/server.js`、`server/routes/api.js`（CN/JP 数据合并、流式解析 `toplogin.json`）。
- 数据同步：`server/downloadServantData.js`（Atlas Academy 下载基础/全量数据、图片），生成 `data/bond_ces.json`。
- 账号数据读写：导入落盘、目录同步、`marked_friendship.json` 标记回写。
- 本地系统能力：系统路径选择（PowerShell/AppleScript/zenity）、ADB + MITM 证书抓包（`server/capture.js`）。

浏览器端已经承担全部计算与优化器（含 Web Worker），无 Node 计算逻辑。

### 2.2 体积与依赖

| 项目 | 大小/情况 |
|---|---|
| Node 可执行文件（本机 v26） | 95.3 MB |
| `node_modules` | 7.2 MB，全部纯 JS，无 `.node` native addon |
| 前端代码（不含图片） | 约 0.7 MB |
| `public/images` | 114 MB（gitignore，运行时下载） |
| `data/` JSON | 260 MB（gitignore，运行时下载；其中 `toplogin.json` 约 9 MB 是个人数据，**不可随包分发**） |

结论：**数据和图片不应打进 exe**，保持首次启动联网下载；可另提供离线数据包。

### 2.3 对打包友好/需改造的点

- 依赖纯 JS；`server/` 下 `require` 全部是字符串字面量（无动态 require）；没有 `process.execPath` 自启动；无 `worker_threads`。
- 外部子进程只有 `adb`、`powershell`/`osascript`/`zenity`、`cmd start` 等，打包后仍可用（需实测）。
- **应用根目录假设**：服务端共 29 处 `__dirname`，打包后需统一改为可配置的 `APP_ROOT`（exe 所在目录或 `%LOCALAPPDATA%`）。分布：
  - `server/server.js` 3
  - `server/localConfig.js` 1
  - `server/capture.js` 1
  - `server/bondCEs.js` 1
  - `server/downloadServantData.js` 6
  - `server/routes/api.js` 17（含 `path.join(__dirname, '../../data/...')`，与 `config.paths.dataDir` 风格不一致）
- 需要可写目录：`data/`、`config.local.json`、`public/images/servants`、`public/images/ces`。若 exe 装在 Program Files 会无写权限，需支持 portable 目录或 `%LOCALAPPDATA%` 数据目录。

### 2.4 版本标记现状与问题

- `config.js` 的 `assetVersion: '123'` 手改递增，只是缓存键，非发布版本；历史有 `114→121`、`97→114`、`89→97`、`71→89` 的批量跳跃，易忘、无法对应代码状态。
- `package.json` 的 `version` 一直是 `1.0.0`；无 git tag、无 `.github` CI、无页面/API 可见版本。
- 缓存击穿不完整：只有 `index.html` 的入口脚本/样式和 Worker URL 带 `?v={{v}}`（`window.__ASSET_VERSION__`）；`app.js`、`teamBondPlanner.js`、`optimal-bond-worker.js` 内部的相对 ES 模块 import（`./modules/*.js`）**没有版本参数**。目前靠 `express.static(maxAge: 0)` + ETag 重验证尚可；若上 CDN/代理或缓存较重，可能入口新、子模块旧。
- `public/images` 使用 `maxAge: '7d', immutable: true` 且路径不带版本，图片替换后最多 7 天不更新。
- 数据版本只有 ETag/mtime，生成文件没有 `schemaVersion`/`generatedAt`。示例：修午茶 bug 时只改提取代码不够，本地旧 `data/bond_ces.json` 仍缺 `supportRate`；打包后用户升级 exe 但保留旧数据时更容易出现。

---

## 3. 可执行方案对比（结论）

| 方案 | 说明 | 结论 |
|---|---|---|
| **A1 便携 Node + 启动器** | zip 内含 `node.exe` + 服务代码 + `public/`，启动器/`.cmd` 启动；数据/图片首启下载 | **第一阶段先做**，改动最小、全功能、风险最低；约 105MB（不含数据/图片） |
| **A2 Node SEA 单 exe** | esbuild 把后端打成单文件，`node --build-sea` 生成 exe；`public/`、`data/` 外置 | **最终形态，推荐**；Node 26.15 已内置 `--build-sea`，不需要 postject；约 95MB |
| Node `pkg`（`@yao-pkg/pkg`） | 经典 pkg 修改 Node 内部 + VFS；原版 `vercel/pkg` 已 2024-01 归档 | **不首选**；若需一条命令交叉出多平台/自动收集 assets 再考虑，必须验证 |
| Electron | 内嵌 Chromium + Node；可做桌面窗口/自动更新 | 仅当需要原生桌面体验时；150–250MB，3–5 天，改造大 |
| Tauri + Node sidecar | WebView2 + 打包 node 侧车；或后端重写 Rust | 仅当想摆脱 Node 或要更小壳时；需 Rust 工具链，收益不如 SEA |
| 纯静态站/静态包 | 预构建 `/api` 数据 JSON，浏览器直接读；账号数据浏览器内导入 | 可选“轻量网页版”；会失去 ADB 抓包、本地目录同步；数据更新靠 CI；`file://` 下 ES 模块/fetch 不可用，需 host；Atlas API 已确认返回 `Access-Control-Allow-Origin: *` |

### SEA vs pkg 要点

- **pkg 原始版 `vercel/pkg` 已归档**；维护中的是 `@yao-pkg/pkg`，支持 Node 22/24/26（当前基础二进制到 26.12.1 左右）。
- **SEA**：Node 官方能力，Stability 1.1 Active development；`--build-sea` 自 Node v25.5.0 起内置；Node 26.9+ 新增 VFS/assets（早期开发，Stability 1.0 Early development），可 `assets` 或 `vfsArchive`（只读 zip）；不启用 VFS 时 `__dirname` 即 exe 目录。注入脚本默认只能加载内置模块，**须先用 esbuild 打包**（除非用 VFS）。跨平台需用目标平台 Node 二进制或 CI 分平台。
- **pkg**：静态分析 require 自动收集 `node_modules`；`pkg.assets`/`pkg.scripts` 配置额外文件；VFS 在 `/snapshot` 只读，`__dirname` 语义不同，写文件必须走真实路径；一条命令可交叉构建多平台；对 Node 大版本更新敏感、依赖第三方基础二进制、打包 exe 更早被杀软误报。
- 本项目选择理由：依赖纯 JS、require 静态、无 native addon、无 Node worker，esbuild 单文件很容易；数据/图片必须外置，**pkg 的 VFS 优势用不上**；SEA 使用官方 Node + 自有 blob，更易审计和长期维护。
- 注意：SEA 仍是实验特性；Windows 未签名 exe 会触发 SmartScreen；`http-mitm-proxy`/adb/powershell 行为需在 SEA 下实测。Node 26 的 VFS 属早期开发，本项目**不必**用 VFS 嵌入 `public/`（外置更简单；图片不能进 exe）。

参考资料：
- Node.js SEA 文档：https://nodejs.org/api/single-executable-applications.html
- yao-pkg/pkg：https://github.com/yao-pkg/pkg （迁移指南说明原版已归档）
- vercel/pkg：https://github.com/vercel/pkg （已归档）

---

## 4. 推荐落地阶段

### 阶段 0：版本标记管理（先做，0.5–1 天）

目标：低风险、独立收益，为打包/发布铺路。

设计四个概念：

| 概念 | 取值 | 用途 |
|---|---|---|
| 应用版本 | SemVer `1.2.0`，来自 `package.json` | 展示、git tag、Release、exe 文件属性 |
| 构建信息 | 短 commit SHA + 构建时间 + dirty | 报 bug 定位，显示 `1.2.0 (abc1234)` |
| 资源缓存键 | 自动生成：`版本-commit` 或前端内容哈希 | 取代手改 `assetVersion`，注入 `?v=` |
| 数据版本 | `schemaVersion` + `generatedAt`（+ ETag/mtime） | 检测本地生成数据过期/不兼容，必要时自动重建 |

落地项：

1. 单一真源：`package.json` 的 `version`；`config.js` 不再手写或由构建脚本生成。
2. 新增构建脚本（建议 `scripts/build-info.mjs`）：生成 `public/build-info.json`（或等价物），含 `version`、`commit`、`buildTime`、`assetVersion`；开发环境读 `package.json` + `git rev-parse --short HEAD`。
3. 注入与展示：
   - `server/server.js` 向 `index.html` 注入 `window.__ASSET_VERSION__`（已有）与 `window.__APP_VERSION__`；
   - 新增 `GET /api/version`；
   - 页面底部/设置显示版本 + 数据时间；
   - 启动日志打印版本；exe 写文件版本资源并支持 `--version`。
4. 自动资源版本 + 完整缓存击穿：
   - 方案 a（彻底）：esbuild/Vite 打包前端输出 hash 文件名；
   - 方案 b：构建脚本把模块 import 重写为 `...js?v=<assetVersion>`，Worker 及其内部 import 同步；
   - 方案 c：import map 统一加版本。
   - `public/images` 若要可替换，改带 hash 文件名或加版本参数。
5. 数据 schema：
   - `bond_ces.json`、`consolidated_servants*.json` 等生成文件加 `schemaVersion`、`generatedAt`；
   - 服务端加载时发现缺少新字段/版本过旧则自动重建（`bond_ces.json` 可从原始礼装数据重建）；
   - `/api/data-status` 返回 `appVersion`、`dataRevision`。
   - `teamBondPlanner.js` 的 localStorage `version: 1` 保持独立，用于状态迁移。
6. Git/发布流程：
   - 用 `npm version patch|minor|major`（或脚本）改版本并生成 `vX.Y.Z` 标签；推送标签后 CI 跑测试、生成 build-info、打包、创建 GitHub Release；
   - SemVer 规则：MAJOR = 数据格式/本地存储/API 不兼容；MINOR = 兼容新功能；PATCH = bug 修复/规则修正；测试版用 `1.3.0-beta.1`；
   - 维护 `CHANGELOG.md`（或由 commit 生成），GitHub Release 附 artifact 与说明。
7. 验收：
   - 改任一前端文件并重新构建后，页面与 Worker 加载到的资源 URL 版本一致；
   - 页面/API 可见版本与 `package.json`、git tag 一致；
   - 旧 `bond_ces.json` 缺 `supportRate` 时能自动检测并重建（或至少明确提示）；
   - 现有 134 项测试继续通过。

### 阶段 1：A1 便携包（0.5–1 天）

- 结构：`fgo-tools/` 下放 `node.exe`、`server/`、`public/`、`config.js`、`package.json`、`node_modules/`（或 esbuild 打成一个 server bundle 去掉 `node_modules`）、`fgo-tools.cmd` 或小启动器 exe。
- 启动器：定位自身目录、设置 `APP_ROOT`、单实例检测、端口占用检测、启动后打开浏览器。
- 数据目录：程序目录（portable）或 `%LOCALAPPDATA%\fgo-tools`；需处理 Program Files 只读。
- 打包版默认 `BIND_HOST=127.0.0.1`（当前服务无鉴权；局域网访问再显式开 `0.0.0.0`）。
- 可选：离线数据包（不含个人 `toplogin.json`）。
- 验收：干净 Windows 机器（无 Node）解压双击可运行；图鉴/规划/导入/抓包/数据更新/图片下载都正常；退出后进程无残留。

### 阶段 2：A2 Node SEA 单 exe（1–2 天）

- esbuild 打包 `server/server.js` 及依赖为单个 CJS 文件（纯 JS 依赖；注意 externals 仅 node 内置模块）。
- `sea-config.json` 示例字段（以实际 Node 26 文档为准）：`main`、`output`、`disableExperimentalSEAWarning`、`execArgv`（如 `--max-old-space-size`）、可选 `assets`/`useCodeCache`；**不使用 VFS**。
- `node --build-sea sea-config.json` 生成 exe（Node 26.15 已确认支持）。
- 根目录改造：`APP_ROOT` 由 exe 目录/环境变量确定；数据、`public/`、`config.local.json`、图片目录统一经 `APP_ROOT` 解析；新增 `server/appPaths.js` 之类的单一入口。
- 外置 `public/` 与 `data/`；首启下载流程沿用 `loading.html`。
- 签名/图标/版本资源（可选，Windows 需证书）。
- 验收：干净机器无 Node 运行；`/api/servants` 流式读取、首启下载、CN/JP 切换、`/api/bond-ces`、导入、抓包、系统路径选择、`/api/local-config`、浏览器自启、版本显示、单实例与端口冲突处理均通过；体积约 95MB + 外部数据/图片。

### 阶段 3：CI 发布（0.5 天）

- `.github/workflows/release.yml`：tag 触发 → 测试 → 生成 build-info → 打包 zip/SEA → GitHub Release。
- 校验 tag 与 `package.json` 版本一致；产物命名 `fgo-tools-vX.Y.Z-win-x64.zip`。
- 可选：每日/每周定时任务构建静态网页版并部署 GitHub Pages（阶段 4 再定）。

### 阶段 4（可选）：纯静态 Web 轻量版

- 预生成 `/api` 返回的 JSON（`consolidated_servants*.json` 约 1.8–2.0MB/服，`bond_ces.json` 89KB，活动/详情按需）；浏览器端解析账号数据；去掉抓包与目录同步，或作为可选本地助手。
- 需要 host（GitHub Pages/CDN）；图片可延迟加载 Atlas 远端（离线能力下降）。
- 这是另一个产品形态，不与 exe 打包混做。

---

## 5. 下一步开工清单（按建议顺序）

1. **版本管理**
   - [x] 设计并新增 `build-info` 生成脚本；确定开发/生产下的版本来源。
   - [x] `config.js` 的 `assetVersion` 改为自动生成（`server/buildInfo.js`，无需手改）。
   - [x] `index.html` 注入 `window.__APP_VERSION__`；页面展示版本/数据时间。
   - [x] 新增 `/api/version`；`/api/data-status` 增加版本与数据修订信息。
   - [x] 处理模块 import 的缓存击穿（服务端按资源版本重写相对 import 的 `?v=`）。
   - [x] `bond_ces.json` 等加 `schemaVersion`/`generatedAt`；加载端做兼容重建。
   - [x] `package.json` 版本号规则、标签/CHANGELOG/CI 约定（`docs/versioning.md`）。
2. **应用根目录改造（打包前置）**
   - [x] 新增 `APP_ROOT` 解析模块；替换 29 处 `__dirname` 中的路径拼装。
   - [x] 统一 `config.paths` 与 `api.js` 中 `../../data` 写法。
   - [x] 验证 dev 启动（`node server/server.js`）与打包后启动的行为一致。
3. **A1 便携包**
   - [x] 打包脚本（复制运行时/依赖/资源、生成启动器、版本文件名）。
   - [x] 单实例/端口冲突/浏览器自启；默认 `BIND_HOST=127.0.0.1`。
   - [ ] 干净机器验收（已在无系统 Node 依赖的产物中验证启动/接口，尚需在干净 Windows 机器完整点验）。
4. **A2 SEA**
   - [x] esbuild 后端 bundle 脚本；处理 node 内置模块 externals。
   - [x] SEA 配置与构建脚本；`disableExperimentalSEAWarning`。
   - [ ] 打包后运行全部功能验收（已 smoke 验证版本/数据接口/静态资源/图片；抓包、ADB、PowerShell 选择器需真实设备复核）。
   - [x] 签名/图标/文件版本：`rcedit` 写入版本资源与多尺寸图标；`signtool` 签名（PFX/base64/指纹 + 时间戳回退），本地自签验证通过，正式分发需配置 CA 证书（见 `docs/windows-build.md`）。
5. **CI**
   - [x] `.github/workflows/release.yml`；本地可复现构建。
6. **测试补充**
   - [x] APP_ROOT 解析、版本注入、数据 schema 重建、build-info 一致性等单元测试；打包 smoke test。

---

## 6. 风险与待确认事项

- **目标平台**：是否只发 Windows？若发 macOS/Linux，需分平台构建、签名/公证或 AppImage 方案。
- **签名**：是否有 Windows 代码签名证书？未签名会触发 SmartScreen/杀软误报。
- **数据目录**：便携目录 vs `%LOCALAPPDATA%`；是否允许用户自定义数据目录。
- **更新方式**：手动下载新 exe/zip 即可，还是需要应用内检查更新/自动更新？
- **离线场景**：是否需要随发布提供离线数据包？Atlas 首次下载约 260MB 数据 + 114MB 图片。
- **SEA 实验性**：Node 26 SEA 仍为 Active development；升级 Node 需回归；pkg 亦需锁定 Node 版本。
- **PowerShell 环境**：本机 `npm.ps1` 被执行策略阻止（`npm -v` 报错）；用 `node` 直接执行测试脚本，或改用 `npm.cmd`/调整执行策略。
- **服务安全**：打包版默认只监听 `127.0.0.1`；现有写接口无鉴权。
- **本地开发服务**：此前 `node server/server.js` 可能仍在 3001 端口运行，新 session 调试前先确认端口/进程。

---

## 7. 用户约定（上个 session 沿用）

- 回复使用中文。
- 默认只 `git commit`，不 `git push`，除非用户明确要求。
- 本会话文件策略 danger-full-access，审批禁用；不要设置 `sandbox_permissions`。
- 修改前先读文件；使用 read/grep/glob 等工具而非 shell 代替。
- 现有项目相关文档：`README.md`、`docs/TODO.md`、`docs/calculator-design.md`、`docs/optimizer-performance.md`。
