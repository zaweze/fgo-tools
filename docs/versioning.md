# 版本与发布约定

## 版本号（SemVer）

- 唯一真源：`package.json` 的 `version`。
- `MAJOR`：数据格式（`schemaVersion`）、本地存储、API 或运行方式出现不兼容变更。
- `MINOR`：向后兼容的新功能（例如新增打包方式、版本展示）。
- `PATCH`：bug 修复、规则修正、文案与样式调整。
- 预发布版本：`1.3.0-beta.1` 这样的 SemVer 预发布标识。

发版时用 `npm version patch|minor|major`（或手动同步 `package.json` 与 `package-lock.json`）修改版本，并提交 `CHANGELOG.md`。

## 四种版本标记

| 概念 | 来源 | 用途 |
|---|---|---|
| 应用版本 `version` | `package.json`（打包时编译进代码） | 展示、Git tag、Release、文件属性 |
| 构建信息 `commit` / `buildTime` / `dirty` | git 短 commit + 构建时间；打包后回退到 `public/build-info.json` | 报 bug 定位，页面显示 `v1.1.0 (abc1234)` |
| 资源缓存键 `assetVersion` | `<version>-<前端内容哈希8位>`，运行时读取前端文件计算 | 注入 `?v=`，替代手改 `config.js` 的 `assetVersion` |
| 数据版本 `dataRevision` | 数据文件大小与 mtime 汇总哈希 | `/api/data-status` 返回，页面展示数据更新时间 |

`public/build-info.json` 由 `npm run build-info`（`scripts/build-info.mjs`）生成，构建与发布前必须执行；开发环境直接运行时由 `server/buildInfo.js` 即时计算。

前端入口脚本由 `index.html` 的 `{{v}}` 注入版本，入口与子模块的相对 `import` 由服务端在返回 JS 时统一追加 `?v=<assetVersion>`，保证页面、Worker 与其依赖使用同一缓存键。

## 数据 schema

`server/dataSchema.js` 集中维护：

- `bond_ces.json`：`schemaVersion` + `generatedAt`；读取时发现缺失或过旧会从 `nice_equip*.json` 自动重建。
- `consolidated_servants.json` / `consolidated_servants_jp.json`：`{ schemaVersion, generatedAt, label, count, servants }`；读取端兼容旧数组格式并在重建时升级。

升级 schema 时递增 `server/dataSchema.js` 中的对应版本号，并确保重建路径可从原始数据恢复。

## Git 标签与发布

本地打包、验证与 CI 发布的具体操作步骤见 [build-and-release.md](build-and-release.md)。

1. 更新版本号与 `CHANGELOG.md`，提交。
2. `git tag vX.Y.Z` 并推送标签（需要发布时）。
3. `.github/workflows/release.yml` 校验 tag 与 `package.json` 一致，运行测试，生成 `build-info`，打包便携包与 SEA 单 exe（默认同时生成 7z 与 zip），创建 GitHub Release。
4. 产物命名：压缩包文件名为 `fgo-tools-vX.Y.Z-win-x64.7z` / `.zip`（SEA 单 exe）、`fgo-tools-vX.Y.Z-win-x64-portable.7z` / `.zip`（Node 便携包），解压后的目录为 `fgo-tools-win-x64` / `fgo-tools-win-x64-portable`（目录不带版本号）；只需 7z 时可加 `--no-zip`。

## 本地构建命令

| 命令 | 作用 |
|---|---|
| `npm run build-info` | 生成 `public/build-info.json` |
| `npm run build:portable` | 构建 Windows x64 便携包到 `dist/`，默认同时输出 `.7z` 与 `.zip`（`--no-zip` 只保留 `.7z`） |
| `npm run build:sea` | 构建 Node SEA 单 exe 到 `dist/`，写入文件版本资源/图标，默认同时输出 `.7z` 与 `.zip`（`--no-zip` 只保留 `.7z`） |
| `npm test` | 运行全部测试 |
