# 更新日志

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [1.1.0] - 2026-12-19

### Added

- 版本标记管理：`package.json` 作为唯一版本真源，新增 `scripts/build-info.mjs` 生成 `public/build-info.json`（version / commit / buildTime / assetVersion）。
- 新增 `GET /api/version`，`/api/data-status` 返回 `appVersion`、`dataRevision` 与 `dataUpdatedAt`。
- 页面与加载页显示应用版本、构建 commit 与数据更新时间。
- 服务端按资源版本重写前端 ES 模块相对 import 的 `?v=`，页面与 Web Worker 共享同一缓存键，不再手改 `config.js` 的 `assetVersion`。
- 数据 schema 版本：`bond_ces.json`、`consolidated_servants*.json` 写入 `schemaVersion` 与 `generatedAt`，旧数据自动检测并重建/兼容升级。
- `SKIP_DATA_UPDATE=1` 可跳过启动数据下载，便于离线或测试运行。
- 可执行版本构建：APP_ROOT 路径解析、便携包（Node + 启动器）、Node SEA 单 exe。
- 文件版本资源与多尺寸图标：`fgo-tools.exe` 写入 `ProductName`、`FileDescription`、`FileVersion`、`LegalCopyright`、`Comments`（版本/commit/构建时间）与图标；图标由 `assets/fgo-tools.png` 生成，`public/favicon.ico` 同步更新。
- Authenticode 代码签名支持：`scripts/sign-windows.mjs` 通过 `signtool` 使用 `WINDOWS_CERT_PFX` / `WINDOWS_CERT_PFX_BASE64` / `WINDOWS_CERT_THUMBPRINT` 签名，自动加时间戳并在失败时回退；未配置证书时跳过；`--no-sign` 可显式跳过。
- `fgo-tools.exe --version` / `node server/server.js --version` 输出应用版本与 commit。

### Changed

- `config.js` 的计算路径统一由 `server/appPaths.js` 解析，支持打包后的可写数据目录。
- 打包版默认只监听 `127.0.0.1`。

### Fixed

- 修复干净机器首次启动时 `data/` 目录不存在导致数据下载全部失败的问题；启动与后台更新都会自建目录。
- 修复尚未导入账号数据时访问 `/api/user` 因读取不存在的 `toplogin.json` 导致服务进程崩溃的问题，改为返回 `null`。
- 首次启动全量数据未就绪时跳过窄幅/形态立绘下载，由后台全量数据更新完成后补下，避免大量假失败。
- 首页加载页等待从者合并数据与礼装目录就绪后再跳转，避免首次启动直接进入报错页面。
- 修复发布 zip 使用 PowerShell `Compress-Archive` 时静默遗漏超过 100MB 的 SEA exe 的问题，改用 Windows 自带 `tar.exe` 打包。
- 修复 Node 26 `--build-sea` 残留的旧证书表目录导致 `signtool` 报 `0x800700C1` 无法签名的问题（构建脚本清理 Security Directory 并裁掉旧签名 overlay 后再签名）。

[1.1.0]: https://github.com/zaweze/fgo-tools/releases/tag/v1.1.0
