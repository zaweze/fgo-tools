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

### Changed

- `config.js` 的计算路径统一由 `server/appPaths.js` 解析，支持打包后的可写数据目录。
- 打包版默认只监听 `127.0.0.1`。

[1.1.0]: https://github.com/zaweze/fgo-tools/releases/tag/v1.1.0
