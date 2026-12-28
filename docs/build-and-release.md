# 打包与发布步骤说明

本文说明 `fgo-tools` 的 Windows 可执行版本如何构造、验证并发布。版本号、构建信息、资源缓存键和数据版本的规则见 [versioning.md](versioning.md)。

## 1. 产物与前置条件

构建会生成两种 Windows 发行形态，数据与图片都不打进包内，首次启动时联网下载：

| 形态 | 主要文件 | 说明 |
|---|---|---|
| SEA 单 exe | `fgo-tools-win-x64/fgo-tools.exe` + `public/` | 单个 exe 内嵌后端与 Node 运行时，`public/` 外置；写入文件版本资源与图标 |
| Node 便携包 | `fgo-tools-win-x64-portable/` | 包含 `node.exe`、`server.cjs`、`public/` 与 `fgo-tools.cmd` 启动器 |

本地构建需要：

- Windows（SEA 单 exe 与版本资源写入目前按 Windows 构建）
- Node.js 26（`node --build-sea` 需要 Node ≥ 25.5；本项目在 Node 26.15 验证）
- `npm install` 安装的依赖（`esbuild` 用于后端打包，`rcedit` 用于写入 PE 版本资源与图标）
- 7-Zip（生成 7z 包）；脚本会依次查找 `SEVEN_ZIP` 环境变量、PATH 和 `Program Files\7-Zip\7z.exe`

当前构建**不包含代码签名**，产物是未签名 exe。Windows 可能提示“未知发布者 / 打开文件安全警告”，这属于当前分发形态的预期行为；如后续需要消除提示，应另行接入签名或 Microsoft Store 分发。

## 2. 版本号与变更记录

1. 修改 [package.json](../package.json) 的 `version`（或 `npm version patch|minor|major`），同时更新 [CHANGELOG.md](../CHANGELOG.md)。
2. 版本号规则：`MAJOR` 用于数据格式/本地存储/API 不兼容变更；`MINOR` 用于兼容的新功能；`PATCH` 用于 bug 修复与规则修正；预发布用 `1.3.0-beta.1`。
3. 构建前会执行 [scripts/build-info.mjs](../scripts/build-info.mjs) 生成 `public/build-info.json`，记录：
   - `version`：应用版本
   - `commit` / `dirty`：git 短 commit 与工作区状态
   - `buildTime`：构建时间
   - `assetVersion`：由前端文件内容哈希生成的资源缓存键
4. 页面、加载页和 `GET /api/version` 会显示同一份构建信息；`--version` 输出 `fgo-tools vX.Y.Z (commit)`。

## 3. 本地打包

```powershell
npm install
npm test
npm run build:sea        # 构建 SEA 单 exe，默认同时输出 dist/fgo-tools-vX.Y.Z-win-x64.7z 与 .zip
npm run build:portable   # 构建便携包，默认同时输出 dist/fgo-tools-vX.Y.Z-win-x64-portable.7z 与 .zip
```

默认同时生成 7z 与 zip；只需 7z 时可加 `--no-zip`（旧参数 `--with-zip` 仍兼容）：

```powershell
npm run build:sea -- --no-zip
npm run build:portable -- --no-zip
```

### SEA 单 exe 构建流程（`scripts/build-sea.mjs`）

1. 生成 `public/build-info.json`。
2. `scripts/build-server.mjs` 用 esbuild 把 `server/server.js` 及依赖打成单个 CJS 文件 `build/server.cjs`。
3. 写入 `build/sea-config.json`，执行 `node --build-sea` 生成 `build/fgo-tools-sea.exe`。
4. 复制到 `dist/fgo-tools-win-x64/fgo-tools.exe`，由 `scripts/win-resources.mjs` 调用 `rcedit` 写入：
   - 图标：默认 `assets/fgo-tools.ico`（可用 `APP_ICON` 指定其他 `.ico`）
   - 版本信息：`ProductName=FGO Bond Calculator`、`FileDescription=FGO 羁绊计算器`、`CompanyName=fgo-tools contributors`、`OriginalFilename=fgo-tools.exe`、`Comments`（版本、commit、构建时间）；`FileVersion/ProductVersion` 由 `package.json` 的 SemVer 转为四位数字（如 `1.1.0` → `1.1.0.0`）
5. 复制 `public/`（不含 `images/`）、`package.json`、`LICENSE`、`README.md`。
6. 默认用 7-Zip 压缩为 `dist/fgo-tools-vX.Y.Z-win-x64.7z`，并额外生成同名 `.zip`；加 `--no-zip` 时只保留 `.7z`。

### 便携包构建流程（`scripts/build-portable.mjs`）

1. 生成 build-info，并用 esbuild 打包 `build/server.cjs`。
2. 复制 `public/`（不含 `images/`）、`package.json`、`LICENSE`、`README.md`。
3. 复制当前 Node 的 `node.exe`，写入 `fgo-tools.cmd` 启动器（自动设置 `APP_ROOT`，打包版默认 `BIND_HOST=127.0.0.1`）。
4. 默认生成 `dist/fgo-tools-vX.Y.Z-win-x64-portable.7z`，并额外生成同名 `.zip`；加 `--no-zip` 时只保留 `.7z`。

### 打包相关行为

- 产物目录 `dist/fgo-tools-win-x64` / `dist/fgo-tools-win-x64-portable` 如果正被运行中的应用占用，会改用 `build/` 下的临时暂存目录构建并只更新压缩包，不会让构建失败。
- `data/`、`public/images/`、`config.local.json`、`toplogin.json` 不会进入压缩包；不要把它们手动打进发布包。
- 图标 `assets/fgo-tools.ico` 的每个尺寸 PNG 条目不能超过 65535 字节：`rcedit` 写入图标组时会把条目大小按 16 位截断，超过会导致 Windows 大图标/缩略图视图加载失败而显示旧图标。构建脚本（`scripts/win-resources.mjs`）会在写入前校验并报错，重新生成图标时请保持各尺寸压缩后小于该上限（当前 256px 条目已优化压缩）。
- 资源目录解析、程序目录不可写时的 `%LOCALAPPDATA%\fgo-tools` 回退、`FGO_DATA_DIR`/`APP_ROOT` 等运行环境说明见 README 的“可执行版本”与“常用环境变量”。
- `zip` 默认与 `7z` 一起生成；Windows 上使用系统自带 `tar.exe` 生成，避免 PowerShell `Compress-Archive` 静默跳过超过 100MB 的单个文件。

## 4. 发布前检查

建议按以下顺序检查和验证：

```powershell
npm test
npm run build:sea
npm run build:portable

$exe = "dist/fgo-tools-win-x64/fgo-tools.exe"
& $exe --version
(Get-Item $exe).VersionInfo | Format-List *

# 检查 7z 内容包含目标目录、exe、public 和 build-info.json
& "C:\Program Files\7-Zip\7z.exe" l "dist/fgo-tools-v1.1.0-win-x64.7z"
```

功能验收建议在干净的测试目录中解压后执行：

1. 双击/命令行启动 exe，确认进入加载页，首次启动自动下载数据与图片；`/api/version`、`/api/data-status` 正常。
2. 验证 CN/JP 从者与活动、`/api/bond-ces`、账号导入、ADB 抓包与本地配置。
3. 验证重复启动的单实例检测、端口冲突提示；退出后无残留进程。
4. 验证便携包 `fgo-tools.cmd` 使用包内 `node.exe` 运行。
5. 测试不联网启动时可设置 `SKIP_DATA_UPDATE=1`，并配合 `FGO_DATA_DIR` 指向已有数据目录。

## 5. GitHub 发布流程

发布由 [.github/workflows/release.yml](../.github/workflows/release.yml) 驱动：

1. 触发条件：推送 `vX.Y.Z` 标签，或手动执行 `workflow_dispatch` 并填写 `tag`。
2. `test` 任务在 Ubuntu 上执行 `npm ci` 与 `npm test`。
3. `build-windows` 任务在 `windows-latest` 上：
   - 校验标签与 `package.json` 版本严格一致（`vX.Y.Z == v + version`）
   - `npm run build-info`
   - `npm run build:sea`、`npm run build:portable`
   - 校验 exe 的 `ProductName`、`FileVersion`、`OriginalFilename` 与 `--version` 输出
   - 启动 SEA 单 exe 做 `/api/version` 冒烟测试
   - 从 `CHANGELOG.md` 提取当前版本的条目生成 Release 说明，并作为 Release 正文上传（不再使用 GitHub 自动生成的 Full Changelog）
    - 通过 `softprops/action-gh-release` 创建 GitHub Release，上传：
      - `dist/fgo-tools-vX.Y.Z-win-x64.7z`
      - `dist/fgo-tools-vX.Y.Z-win-x64.zip`
      - `dist/fgo-tools-vX.Y.Z-win-x64-portable.7z`
      - `dist/fgo-tools-vX.Y.Z-win-x64-portable.zip`

本地发版：

```powershell
# 1. 确认工作区干净、版本号与 CHANGELOG 已更新
git status
npm test

# 2. 提交并打标签（推送标签才会触发 CI 发布）
git add -A
git commit -m "发布 vX.Y.Z"
git tag vX.Y.Z
git push origin main
git push origin vX.Y.Z
```

> 如果只想手动触发，可在 GitHub Actions 中运行 Release 工作流并填写 `tag`；标签写错或与 `package.json` 不一致时构建会失败。

## 6. 常见问题

- **找不到 7-Zip**：构建在 `archiveDirectory7z` 阶段报错。安装 7-Zip，或设置 `SEVEN_ZIP=C:\Program Files\7-Zip\7z.exe` 后重试。
- **暂存目录被占用**：应用正在运行时 `dist` 下目录可能无法重建；脚本会自动回退到 `build/` 下构建并更新压缩包。能关闭应用时建议先关闭，确保 `dist` 目录也为最新。
- **未签名提示**：从下载的压缩包解压后运行未签名 exe，可能触发“未知发布者/安全警告”；这是系统标记（Mark-of-the-Web）与未签名共同作用的结果，不影响程序功能。请从可信来源下载并核对发布清单中的 SHA256。
- **Node 版本**：SEA 构建使用当前运行的 Node 版本与官方 `--build-sea`，请使用 Node 26；更换 Node 版本后应重新回归启动、抓包与资源写入。
- **构建后页面版本不一致**：确认先执行了 `build-info` / 构建脚本，并且浏览器缓存已刷新；服务端会按 `assetVersion` 重写前端模块的相对 import。
