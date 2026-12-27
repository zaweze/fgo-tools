# 更新日志

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [1.4.0] - 2026-12-28

### Added

- 新增「概念礼装图鉴」：浏览全部 CN/JP 礼装，支持筛选、搜索、排序与详情弹窗；列表按物品栏、保管室、总计展示满破、Lv、数量。
- 新增 `/api/ces` 与礼装目录生成：按物品栏/保管室实例判定持有状态，支持礼装头像缓存及 CN/JP 数据切换；礼装分类与 Wiki 对齐。
- 概念礼装大图在详情页按需缓存：未缓存时先用 Atlas 地址显示并在后台下载，完成后切换为本地地址；已缓存时直接使用本地地址，全量更新不批量下载大图。

### Changed

- 从者图鉴与概念礼装图鉴头像放大至 70×70，分页在结果列表上下都显示。
- 持有状态分为持有、已开图鉴、未获得，新增所在位置筛选；满破/满级等重点色改为蓝色系，「已满破」改为「满破」。

### Fixed

- 修复 `/api/ces` 缓存未随持有数据更新、礼装效果 `[servantName ID]` 占位符显示及 CN 独占礼装图片下载问题。

## [1.3.1] - 2026-12-26

### Fixed

- 修复普通模式在刷新页面或新建 Worker 后首次计算可能长时间卡顿的问题：将 DP 单行状态转移提取为独立函数，消除巨型闭包触发的 V8 OSR 反复反优化；带 15 绊 provider 的账号场景首次计算从 34–60 秒以上降至约 1–1.5 秒。
- 修复刷新页面后槽位固定礼装被当作普通必选礼装重复约束的问题：槽位礼装只保留在槽位状态中，恢复旧版规划器状态时忽略与槽位锁重复的必选礼装条目。

## [1.3.0] - 2026-12-25

### Added

- 新增顶部「个人数据规划」标签页与「从者币规划」子页面：汇总每位已持有从者的已用/当前/满绊新增从者币，按 120 级 + 5 个追加技能（900 币）估算满配缺口，展示预计等级上限与预计解锁追加技能数；已用从者币按已开放追加技能与当前等级上限倒推。
- 从者币规划支持目标联动的规划优先级：「追求追加技能解锁数量」（5→1）与「追求开放等级上限」（120→102），先满足目标所需从者币，剩余再投入另一方向；提供默认勾选的「预设满羁绊」与「应用图鉴筛选条件」，后者复用图鉴页的筛选与排序结果。
- 页面顶部「处理建议」区新增两个标签页：
  - 「巡灵之叶补足建议」：按「已用 + 当前 + 满绊新增」与 900 币比对，仅列出仍有缺口且巡灵之叶商店有剩余从者币的从者；按每次兑换包数向上取整并受商店库存限制，显示缺口、建议兑换数量、兑换次数、叶子消耗，以及当前叶子、总消耗、兑换后剩余/不足。
  - 「新开追加技能建议」：先保留升至 120 级所需从者币，再列出剩余从者币可安全解锁的追加技能数、当前解锁数与升到 120 级后剩余从者币。
- 新增 `/api/servant-coins?server=CN|JP` 从者币数据接口与 `server/servantCoins.js` 规则/状态汇总；`/api/servants` 主数据增加 `coin`，从者 `profile` 增加 `coins`、`limitCount`、`exceedCount`。
- 全量数据更新同步 CN/JP 巡灵之叶商店（`data/revival_shops.json`、`data/revival_shops_jp.json`），并在 `config.js` 中加入对应 Atlas 端点。
- 新增从者币规则与数据结构文档 `docs/servant-coins.md`，补充从者币规则、从者档案、规划计算与商店补足建议测试。

### Changed

- 图鉴牵绊表头合并为「牵绊等级」，下一级所需值增加 `NEXT:` 前缀；支持按牵绊等级、待开放状态及下一级所需值排序。
- 右侧「进行中的活动」折叠按钮高度改为随图标与文字自适应，并保持在顶部 header 下方。
- 打包脚本与 GitHub Release 工作流默认同时生成并上传 `.7z` 与 `.zip`；只需 7z 时可传 `--no-zip`。
- 从者币计算使用游戏内实际羁绊等级，不采用本地「标记升满 / 按场次增加羁绊 / 羁绊突破」标记；README 补充从者币功能、数据接口与文档说明。

## [1.2.0] - 2026-12-23

### Added

- 组队牵绊规划新增羁绊进度卡片、个人场次预测与「按场次增加羁绊」：可批量预览并累计己方从者的本地羁绊进度，不超过已开放上限；支持撤销本地标记。
- 从者图鉴支持本地「羁绊突破」：10～14 绊待开放从者可开放下一级，不增加点数、不消耗游戏道具；已突破从者显示标记并可撤销。
- 第二部终章柱子战新增羁绊筛选：排除 9 绊、排除 10 绊及以上、纳入 10～14 绊已满从者（排除 15 绊）；后两者按开放下一级预估收益，不改动实际羁绊上限。
- 组队规划新增「使用占星茶壶」：勾选后每名己方从者的最终羁绊点数统一 ×2，队伍合计、公式显示、场次预测与按场次增加羁绊同步生效；不改变中间计算步骤。
- 页面改为「FGO从者图鉴」与「组队牵绊规划」两个顶部大标签页；本地配置、导入用户数据、用户数据抓包与 CN/JP 切换统一整合到顶部操作区。

### Changed

- 页面标题由「FGO从者列表」更名为「FGO从者图鉴」，并移除顶部重复标题。
- 组队牵绊规划由右侧滑出面板改为标签页内页面，规划器服务器切换合并到页面右上角。
- 更新筛选/规划相关提示文案、间距与 README/TODO 说明。

### Fixed

- 修复柱子战羁绊筛选等问号提示框过窄、问号与选项间距不当及悬停区域不完整的问题。
- 修复本地羁绊突破后页面无可见标记、无法与账号实际开放上限区分的问题；仅本地突破的从者也可撤销。

## [1.1.0] - 2026-12-19

### Added

- 版本标记管理：`package.json` 作为唯一版本真源，新增 `scripts/build-info.mjs` 生成 `public/build-info.json`（version / commit / buildTime / assetVersion）。
- 新增 `GET /api/version`，`/api/data-status` 返回 `appVersion`、`dataRevision` 与 `dataUpdatedAt`。
- 页面与加载页显示应用版本、构建 commit 与数据更新时间。
- 服务端按资源版本重写前端 ES 模块相对 import 的 `?v=`，页面与 Web Worker 共享同一缓存键，不再手改 `config.js` 的 `assetVersion`。
- 数据 schema 版本：`bond_ces.json`、`consolidated_servants*.json` 写入 `schemaVersion` 与 `generatedAt`，旧数据自动检测并重建/兼容升级。
- `SKIP_DATA_UPDATE=1` 可跳过启动数据下载，便于离线或测试运行。
- 可执行版本构建：APP_ROOT 路径解析、便携包（Node + 启动器）、Node SEA 单 exe；压缩包默认使用 7z（`--with-zip` 可选额外生成 zip）。
- 文件版本资源与多尺寸图标：`fgo-tools.exe` 写入 `ProductName`、`FileDescription`、`FileVersion`、`LegalCopyright`、`Comments`（版本/commit/构建时间）与图标；图标由 `assets/fgo-tools.png` 生成，`public/favicon.ico` 同步更新。
- `fgo-tools.exe --version` / `node server/server.js --version` 输出应用版本与 commit。

### Changed

- `config.js` 的计算路径统一由 `server/appPaths.js` 解析，支持打包后的可写数据目录。
- 打包版默认只监听 `127.0.0.1`。
- Windows 打包不包含代码签名逻辑（产物未签名）。

### Fixed

- 修复干净机器首次启动时 `data/` 目录不存在导致数据下载全部失败的问题；启动与后台更新都会自建目录。
- 修复尚未导入账号数据时访问 `/api/user` 因读取不存在的 `toplogin.json` 导致服务进程崩溃的问题，改为返回 `null`。
- 首次启动全量数据未就绪时跳过窄幅/形态立绘下载，由后台全量数据更新完成后补下，避免大量假失败。
- 首页加载页等待从者合并数据与礼装目录就绪后再跳转，避免首次启动直接进入报错页面。
- 发布包默认改用 7z；可选的 zip 打包使用 `tar.exe`，避免 PowerShell `Compress-Archive` 静默遗漏超过 100MB 的 SEA exe。

[1.1.0]: https://github.com/zaweze/fgo-tools/releases/tag/v1.1.0
[1.2.0]: https://github.com/zaweze/fgo-tools/releases/tag/v1.2.0
[1.3.0]: https://github.com/zaweze/fgo-tools/releases/tag/v1.3.0
[1.3.1]: https://github.com/zaweze/fgo-tools/releases/tag/v1.3.1
[1.4.0]: https://github.com/zaweze/fgo-tools/releases/tag/v1.4.0
