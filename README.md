# ✨ FGO 牵绊计算器 (FGO Bond Calculator)

一个面向 Fate/Grand Order 玩家的牵绊收益与从者币规划工具：浏览/筛选从者图鉴与概念礼装图鉴，在当前持有从者、礼装与约束下自动计算羁绊收益最高的 6 人组队方案，并可在「个人数据规划 → 从者币规划」中估算等级上限、追加技能解锁数量与巡灵之叶补足建议。

## ✨ 功能亮点

- **从者图鉴**
  - 按职阶、稀有度、性别、属性、特性、拥有状态、牵绊可升级等条件快速筛选。
  - 查看牵绊等级/上限、活动加成、灵衣与形态；支持标记升满。
  - 10～14 绊待开放的从者可在「下一级所需羁绊」列点击「羁绊突破」，本地开放下一级，不增加点数、不消耗游戏道具。15 绊不能突破。
- **概念礼装图鉴**
  - 浏览全部概念礼装（CN/JP 随服务器切换），按稀有度、类别、持有状态（持有 / 已开图鉴 / 未获得）、满破状态、所在位置（物品栏 / 保管室）与「是否有羁绊加成」筛选。
  - 支持按编号、名称、稀有度、Cost、等级上限、ATK、HP 以及物品栏 / 保管室 / 总计的满破、等级、数量分列排序，也支持按 ID/序号/名称/效果关键字搜索。
  - 列表展示 70×70 头像、基础与满破效果、类别和按物品栏 / 保管室 / 总计拆分的持有列；点击任意行打开详情弹窗，查看立绘大图、完整效果组（活动/其他效果折叠）与羁绊加成说明。
  - 持有状态按物品栏与灵基保管室中的实际礼装实例判定，无实例但已开图鉴的记录归入「已开图鉴」；礼装效果中的 `[servantName ID]` 占位符按当前服务器从者名转换显示；日服同 ID 礼装复用国服账号持有状态与译名。
- **组队牵绊规划**
  - 支持 **通常组队 / 冠位戴冠战 / 第二部终章柱子战** 三种模式。
  - 自动计算当前持有从者和礼装下的最优 6 人队伍，给出前 5 套方案。
  - 支持必选/排除从者、指定从者形态、必选/排除礼装、戴冠职阶、活动加成等条件。
  - 从者筛选提供四项递进下拉单选：全部（含未拥有）、仅已拥有（含满级/待开放）、已拥有且(可升级或15绊+)、已拥有且可升级。
  - 第二部终章柱子战可单独排除 9 绊。还可二选一或均不选：排除 10 绊及以上，或纳入已满的 10～14 绊并排除 15 绊。后者按已开放下一级估算收益，不改变实际结算上限。
  - 可勾选「使用占星茶壶」：每名己方从者的最终羁绊点数统一 ×2，不改变中间计算过程；队伍合计、公式显示、场次预测与按场次增加羁绊同步生效。
  - 队伍下方按个人单场收益预测场次：9 绊以下直达 9 绊，10～14 绊预测下一级。
  - 支持拖动交换、槽位锁定、禁用/系统位与固定助战位。
- **个人数据规划 · 从者币规划**
  - 汇总每位已持有从者的已用 / 当前 / 满绊新增从者币，并按 120 级 + 5 个追加技能（900 币）估算满配缺口。
  - 规划优先级支持联动目标选择：「追求追加技能解锁数量」（目标 5→1）与「追求开放等级上限」（目标 120→102）；先满足目标所需从者币，剩余再投入另一方向。
  - 页面顶部建议区提供两个标签页：
    - **巡灵之叶补足建议**：按「已用 + 当前 + 满绊新增」与 900 币比对，仅列出仍有缺口且巡灵之叶商店有剩余从者币的从者；按每次兑换包数向上取整并受商店库存限制，显示缺口、建议兑换数量、兑换次数与叶子消耗，以及当前叶子、总消耗、兑换后剩余/不足。建议不按当前叶子余额截断，余额不足会标红提示。
    - **新开追加技能建议**：先保留升至 120 级所需的从者币，列出当前解锁数、升到 120 级后剩余从者币、最终可新开追加技能数与建议当前开放追加技能数；「最终可新开」沿用顶部「预设满羁绊」设置，「建议当前开放」按当前从者币数量除以单个追加技能解锁所需数量（120）计算且不超过最终可新开数，列表仅显示建议当前开放数大于 0 的从者；可勾选「应用图鉴排序」按图鉴当前排序条件排列建议列表。
  - 已用从者币按已开放追加技能与当前等级上限倒推；从者币计算使用游戏内实际羁绊等级，不采用本地「标记升满 / 按场次增加羁绊 / 羁绊突破」标记。
- **结果清晰**
  - 每套方案给出预计羁绊点数、加成倍率与每槽收益明细。
  - 队伍卡片下方展示各槽位从者的羁绊等级、累计点数与升级差额，助战位显示「助战从者无羁绊」。选中方案后点「按场次增加羁绊」，输入场次预览并确认；仅累计己方已持有从者的收益，不超过已开放上限。「撤销」会清除该从者的全部本地标记，恢复到导入数据。
  - 支持查看同加成候选，方便按实际持有情况调整编队。
- **规则贴合游戏**
  - 再临/灵衣按战斗形态分别计算特性；支持通用、特性与固定值礼装。
  - 支持活动羁绊加成、10/15/16 绊上限、15 绊辐射、第二部主线玛修 +20%（当前仅终章柱子战模式生效）等规则。
  - 关卡设置提供预设关卡下拉：白纸本 90★★（3,797）、冠位戴冠战 Lv.100★★★（4,748）、第二部终章柱子战 Lv.120★★★（5,436），选择后自动填入基础羁绊；切换通常/冠位/柱子战模式时自动同步对应预设。
  - 第二部终章柱子战按序号限制：从者只到所罗门（collectionNo ≤ 459），概念礼装只到英灵极点（2%）（collectionNo ≤ 2532，含混沌且七骑士 2509）；缺失序号的旧/测试数据放行。
- **数据与账号**
  - 首次启动自动下载并持续更新从者/活动/巡灵之叶商店数据。
  - 支持 CN/JP 服务器无刷新切换；日服从者/礼装/活动名称优先复用国服同 ID 译名，日服新增特性礼装按特性名显示并参与规划。
  - 支持导入账号数据（JSON/Base64）或通过 Android 抓包同步。
- **界面**
  - 响应式布局、从者头像/立绘预览与常用筛选控件。
  - 使用 localStorage 持久化「只显示牵绊加成活动」、从者图鉴与概念礼装图鉴的筛选组合/排序/搜索词、组队约束/活动选择/折叠状态，以及已锁定从者和礼装；已结束的活动勾选在恢复时自动取消。

## 🚀 快速开始

环境要求：Node.js **>= 18**。

```bash
npm install
npm start
```

启动后会自动检查并下载最新数据、在数据就绪后打开浏览器；默认访问地址为 [http://localhost:3001](http://localhost:3001)。首次启动需要网络连接，期间会显示加载页。也可手动执行数据同步：

```bash
node server/downloadServantData.js
```

运行测试：

```bash
npm test
```

常用环境变量：

| 变量 | 说明 |
|---|---|
| `PORT` | 服务端口，默认 `3001` |
| `BIND_HOST` | 监听地址，开发环境默认 `0.0.0.0`，打包版默认 `127.0.0.1`；需要局域网访问时显式设为 `0.0.0.0` |
| `OPEN_BROWSER` | 启动后是否自动打开浏览器；`0` 关闭、`1` 强制开启，`npm run dev`（nodemon）默认不打开 |
| `CAPTURE_PROXY_PORT` | 抓包代理端口，默认 `8899` |
| `SKIP_DATA_UPDATE` | 设为 `1` 时跳过启动时的数据下载与后台更新，直接使用本地已有数据 |
| `FGO_DATA_DIR` | 自定义可写数据根目录（存放 `data/`、`public/images/`、`config.local.json`） |
| `APP_ROOT` | 打包/便携运行时程序根目录（含 `public/`）；开发环境无需设置 |
| `SINGLE_INSTANCE` | 开发环境设为 `1` 可启用单实例锁；打包版默认启用 |

> 服务默认监听所有网卡，供局域网访问；没有鉴权，写接口（标记升满、导入/抓包）请只在可信网络内暴露。

首次打开页面会自动弹出「本地配置」弹窗，也可随时点击页面上的「本地配置」按钮修改：

- **账号数据目录**（可选）：点击「选择目录」通过系统窗口选择包含 `topLogin` JSON 的本地或共享目录，用于同步账号数据。
- **ADB 路径**（可选）：点击「选择文件」通过系统窗口选择抓包使用的 `adb.exe`，用于检测设备与安装证书。
- **代理地址**（可选）：填写 HTTP/HTTPS 代理地址，用于服务端从 Atlas 下载数据与图片；留空直连，不支持 SOCKS，保存后对后续下载生效。

配置保存在项目根目录的 `config.local.json`；默认为空，不要求必须配置，相关功能缺少配置时会提示。路径选择窗口会打开在运行本服务的电脑上。

## 📦 可执行版本

无需安装 Node 的版本通过构建脚本生成到 `dist/`：

```bash
npm install
npm run build:sea        # Node SEA 单 exe：默认产出 .7z 与 .zip（fgo-tools-vX.Y.Z-win-x64.*）
npm run build:portable   # Node 便携包：默认产出 .7z 与 .zip（fgo-tools-vX.Y.Z-win-x64-portable.*）
```

- **默认同时生成 7z 与 zip**：需要安装 7-Zip（可用 `SEVEN_ZIP` 环境变量指定 `7z.exe` 路径）；zip 在 Windows 使用系统自带 `tar.exe` 生成。只需 7z 时可加 `--no-zip`，例如 `npm run build:sea -- --no-zip`；旧参数 `--with-zip` 仍兼容。
- **数据与图片不打进可执行文件**：`public/images` 与 `data/` 首次启动时联网下载。可执行文件旁的 `public/` 目录包含页面脚本、样式与启动页。
- **便携包**：解压后双击 `fgo-tools.cmd`。包含 `node.exe` + 后端单文件 bundle，首次启动同样自动下载数据。
- **SEA 单 exe**：解压后双击 `fgo-tools.exe`（需与 `public/` 保持同级目录）。
- **文件版本资源与图标**：`fgo-tools.exe` 带 `FGO Bond Calculator` 产品版本资源与多尺寸图标（`assets/fgo-tools.ico`），可用 `fgo-tools.exe --version` 打印版本与 commit。
- **未做代码签名**：产物是未签名 exe，Windows 可能提示“未知发布者 / 打开文件安全警告”（尤其从下载的压缩包解压出的 exe）；请从可信来源下载并核对 SHA256。
- **数据目录**：程序目录可写时使用程序目录（便携）；不可写时（如安装在 Program Files）自动回退到 `%LOCALAPPDATA%\fgo-tools`；也可用 `FGO_DATA_DIR` 指定。
- **单实例与端口冲突**：打包版默认单实例，重复启动会直接打开已有实例页面；端口被其他程序占用时会给出提示。
- 应用版本、构建信息、资源缓存键与数据版本规则见 [docs/versioning.md](docs/versioning.md)。
- 打包、验证与发布步骤见 [docs/build-and-release.md](docs/build-and-release.md)。

版本展示：页面左上角显示 `vX.Y.Z (commit)` 与数据更新时间，也可通过 `GET /api/version` 查询。

## 🔧 实现细节

### 最优化求解器

- 计算在浏览器 Web Worker 中执行：准备 Worker 只做一次共享预处理（约束、形态条目、礼装组合、活动状态、必选指派等），之后由常驻 DP Worker 分批求解。
- 页面协调器按工作量自适应 1～多个 Worker，动态派发批次，并把已找到的全局 top5 第 5 名分数共享给后续批次剪枝；同一 Worker 会话复用上界预计算与 DP 缓冲，跨多次计算复用常驻 Worker 池以保持已编译代码热起来，避免普通模式偶发秒级耗时抖动。
- 求解核心为统一 Cost 桶背包 DP，默认按真实羁绊分 `T` 做精确前后排 DP（状态含 `(g, 已用收益位, 净 Cost, 冲突身份位, 已用前排位)`），统一处理无约束、必选、多形态指派、冠位、活动 provider 与必选槽锁；可传 `objective:'unweighted'` 回退 k-best 近似。
- 性能优化包括礼装支配链/肖像替换/交叉剪枝、上下文与组合级上界剪枝、31 位/字可达 Cost 位图、固定开销复用；Cost 桶缓存可选，默认关闭。页面不设 60 秒计算超时。
- 当前已知近似（活动全队型 provider 目前仅玛修在部分活动提供 +5%；纯 API 未设为必选的可选从者槽锁与 CE 锁不在 Worker 内层 DP 状态中）记录在 [TODO.md](docs/TODO.md)。

### 规则与口径

- 页面与 Worker 共用 `public/modules/` 下的 [bondBonusRules.js](public/modules/bondBonusRules.js)、[teamBondScore.js](public/modules/teamBondScore.js)、[bondMath.js](public/modules/bondMath.js)、[servantForms.js](public/modules/servantForms.js) 等，评分只有一套实现。
- 从者 `forms` 由服务端生成（三套战斗形象 + 灵衣，含形态 Cost、特性与属性覆盖）。
- 活动加成拆为自身型/全队型/乘区型；10/15/16 绊、15 绊辐射与第二部主线玛修 +20% 规则在准备阶段统一建模。玛修 +20% 属于第二部主线（含终章柱子战）特有机制，当前仅终章柱子战模式生效，通常组队与冠位戴冠战暂不生效。
- 从者币规则覆盖 1～15 羁绊奖励（玛修专用表另加 300 任务币）、追加技能每槽 120、100 级后圣杯转临每 2 级 30、满配（120 级 + 5 追加技能）900 币；详见 [从者币数据与规则](docs/servant-coins.md)。
- 从者币规划按游戏内实际羁绊等级计算，不采用本地「标记升满 / 按场次增加羁绊 / 羁绊突破」的模拟进度；这些标记只影响图鉴显示与组队规划。

### 数据与接口

- 启动时同步 Atlas Academy CN 基础数据（从者/活动/礼装）及 JP 基础从者/活动数据；全量 CN/JP 从者/活动、礼装与巡灵之叶商店数据由后台定时更新；写入原子化，并带条件请求与下载缓存。
- 生成 CN/JP 羁绊加成礼装目录 `data/bond_ces.json` 与概念礼装图鉴目录 `data/equip_catalog.json`（后者包含全部礼装、效果组与图片地址）；从者/活动/礼装 API 支持 `?server=CN|JP`，页面右上角可无刷新切换服务器。日服从者/礼装的名称在国服存在同 ID 条目时复用国服译名；同 ID 从者沿用国服账号的持有/牵绊/冠位状态，日服独占从者没有账号数据，按未拥有处理；同 ID 礼装沿用国服账号的持有状态。日服新增的羁绊特性礼装会从当前服务器的礼装目录动态加入礼装筛选项与规划器候选。
- CN/JP 从者头像/竖幅立绘/形态立绘与礼装横条图/头像分别下载到 `public/images/servants`、`public/images/ces`；页面优先使用本地文件，本地尚未下载完成时才回退到 Atlas 远程图片。
- `/api/event-detail/:id` 返回活动全队加成 `partyBonus`；账号数据支持 JSON/Base64 导入与 adb + MITM 代理抓包写入。
- `/api/servant-coins?server=CN|JP` 返回从者币规则与账号从者币状态（逐从者等级/羁绊/追加技能/从者币，以及巡灵之叶商店库存）；`/api/servants` 的主数据增加 `coin`，`profile` 增加 `coins / limitCount / exceedCount`。
- `/api/ces?server=CN|JP` 返回概念礼装图鉴全量数据（含基础信息、效果组、图片地址、羁绊加成标记、持有分列与大图缓存状态）；`/api/ces/:id/chara-graph` 按需下载并缓存礼装大图；支持 ETag 条件请求。
- 巡灵之叶商店数据来自 Atlas `shop/search?type=revivalItem`，写入 `data/revival_shops.json` 与 `data/revival_shops_jp.json`；从者币规则、字段与接口说明见 [从者币数据与规则](docs/servant-coins.md)。
- Worker 协议、批次编码与模块职责见 [计算器设计文档](docs/calculator-design.md)。

### 测试与基准

- `npm test`（`node:test`）当前 233 项测试，覆盖评分、礼装规则、形态、暴力枚举对照、分片/批次协调、Worker 会话协议、本地配置归一化/持久化、路径选择器命令、戴冠/柱子战与剪枝开关一致性、从者币规则/从者档案/从者币规划/巡灵之叶补足建议、概念礼装目录提取/持有状态汇总/筛选排序。
- `test/bench-optimizer.mjs` 等脚本可复现性能基线；优化记录见 [优化器性能记录](docs/optimizer-performance.md)。

## 📁 项目结构

```text
├── public/
│   ├── index.html / loading.html
│   ├── app.js                     # 图鉴与个人数据规划：筛选/排序/牵绊展示/从者币规划
│   ├── ceCodex.js                 # 概念礼装图鉴：加载/筛选/排序/详情弹窗
│   ├── teamBondPlanner.js         # 组队面板、约束配置与 Worker 调度
│   ├── optimal-bond-worker.js     # 最优化求解器（prepare/批次/DP）
│   ├── styles.css
│   └── modules/                   # 页面与 Worker 共用的纯逻辑
│       ├── constants.js
│       ├── bondBonusRules.js      # 礼装加成判定
│       ├── bondMath.js            # Cost/队伍合法性/羁绊结算
│       ├── teamBondScore.js       # 统一评分公式
│       ├── classConstraint.js     # 戴冠职阶约束
│       ├── servantForms.js        # 从者形态读取
│       ├── servantExclusion.js    # 从者排除/筛选
│       ├── servantCoinPlanning.js # 从者币规划与巡灵之叶补足建议
│       ├── ceCodex.js             # 概念礼装筛选/排序/展示辅助
│       ├── pagination.js           # 从者图鉴与概念礼装图鉴共用分页组件
│       ├── utils.js
│       └── friendshipApi.js
├── server/
│   ├── server.js                  # Express 服务入口
│   ├── routes/api.js              # 数据接口
│   ├── downloadServantData.js     # Atlas 数据同步
│   ├── bondCEs.js                 # 礼装目录生成
│   ├── equipCatalog.js            # 概念礼装图鉴目录提取与持有状态
│   ├── servantCoins.js            # 从者币规则与账号状态汇总
│   ├── servantProfiles.js         # 从者档案（等级/宝具/技能/从者币）
│   ├── capture.js                 # Android 抓包
│   ├── openBrowser.js
│   └── toploginTime.js
├── data/                          # 本地数据
├── test/                          # node:test 单元测试与性能基准
├── docs/
│   ├── calculator-design.md       # 计算器设计文档
│   ├── optimizer-performance.md
│   ├── versioning.md              # 版本与发布约定
│   ├── build-and-release.md       # 打包与发布步骤说明
│   ├── servant-coins.md           # 从者币规则、数据结构与接口字段
│   └── TODO.md
├── config.js                      # 进程级配置
├── config.local.json              # 本机配置（首次使用页面弹窗生成）
└── package.json
```

## 🛠️ 技术栈

- **Runtime**：Node.js (>=18)
- **Backend**：Express、compression
- **Frontend**：Vanilla JavaScript (ES Modules)、CSS3
- **Optimizer**：Web Worker（module worker）、Cost 桶背包 DP、多 Worker 批次调度
- **Data**：Atlas Academy API；Android 抓包（http-mitm-proxy、node-forge）
- **Tests**：`node --test`，另有 `test/bench-optimizer.mjs` 等基准脚本

## 📚 文档

- [计算器设计文档](docs/calculator-design.md)：数据模型、评分规范、求解器与接口。
- [从者币数据与规则](docs/servant-coins.md)：从者币获取/消耗规则、数据结构与接口字段。
- [优化器性能记录](docs/optimizer-performance.md)：优化项、当前基线与评估结论。
- [TODO.md](docs/TODO.md)：后续计划、已知近似与假设。
- [版本与发布约定](docs/versioning.md)：SemVer、四种版本标记、数据 schema 与标签约定。
- [打包与发布步骤说明](docs/build-and-release.md)：本地打包、7z 产物、验证清单与 GitHub Release 流程。

## 📌 数据来源与参考

- **游戏数据**：[Atlas Academy](https://atlasacademy.io/)（Atlas Academy API）。
- **页面设计参考**：[fgowiki (Mooncell)](https://fgo.wiki/)。
- **性能优化参考**：[fgo-calc](https://github.com/pikaball/fgo-calc)、[Chaldea](https://github.com/chaldea-center/chaldea)、[FGOBondApp](https://github.com/NOBU1999/FGOBondApp)。[详见优化器性能记录](docs/optimizer-performance.md)。

## ⚖️ 版权与使用声明

- 游戏素材、文本与角色数据版权归 TYPE-MOON / FGO Project 等相关权利方所有。
- 本项目仅用于非商业的学习与交流。

## 📄 许可证

本项目采用 [GNU Affero General Public License v3.0 或更新版本](LICENSE)（AGPL-3.0-or-later）许可。
Copyright (C) 2026 zaweze.
