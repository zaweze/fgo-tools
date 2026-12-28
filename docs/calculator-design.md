# FGO 牵绊计算器设计文档

> 本文描述当前实现：数据模型、羁绊评分、组队最优化求解器、页面接口与测试。
> 待办与已知近似见 [TODO.md](TODO.md)；性能优化记录与基准见 [optimizer-performance.md](optimizer-performance.md)。

## 1. 目标与范围

- **图鉴**：浏览从者数据，按职阶、稀有度、性别、属性、特性、拥有状态、牵绊可升级等筛选，展示牵绊等级/上限与活动加成，支持标记升满。
- **概念礼装图鉴**：独立顶部标签页，浏览全部 CN/JP 概念礼装；按稀有度、类别、持有状态（持有 / 已开图鉴 / 未获得）、满破状态、所在位置（物品栏 / 保管室）与是否羁绊加成筛选，支持编号/名称/稀有度/Cost/等级上限/ATK/HP 及持有分列排序、关键字搜索与详情弹窗（立绘、完整效果组、持有信息）。
- **组队牵绊规划**：支持通常组队、冠位戴冠战、第二部终章柱子战三种模式，在 6 槽队伍中求当前约束下牵绊收益最高的前 5 套方案。
- **约束**：必选/排除从者、指定从者形态、必选/排除己方与助战礼装、禁用/系统/锁定槽位、固定助战位、戴冠职阶、活动加成、第二部主线玛修 +20% 规则（当前仅柱子战模式生效）等。
- **口径统一**：页面与 Worker 共用纯逻辑模块；统一以「羁绊点数」计分，支持固定值礼装、15 绊辐射与活动加成。
- **性能**：计算全部在浏览器 Web Worker 中完成，不设 60 秒超时；准备阶段一次预处理，之后自适应并行、按批次动态调度。

## 2. 数据模型

### 2.1 从者与形态（forms）

- 服务端生成 `consolidated_servants.json` 的 `forms`：
  ```jsonc
  { "k": "asc0", "n": "第一阶段", "c": 12, "t": ["genderFemale", "classLancer", "..."] }
  ```
  `k` 为形态键（`asc<代表状态>` 或 `cos:<collectionId>`），`n` 为展示名，`c` 为 Cost，`t` 为该形态完整特性（基础特性 + 常驻 `traitAdd` + `ascension`/`costume` 特性，并应用 `attribute` 覆盖）。
- 战斗形象只分三套：状态 `0`、`1&2`、`3&4`（`key4` 等同 `key3`）；每套取组内代表状态。灵衣单独成形态。Cost 与特性完全相同的形态会去重（再临优先）。
- 关键规则：`overwriteCost.costume` 的键是 `costume.id`，需经 basic 数据映射；玛修灵衣 `cos:800190` 的 Cost 16 与 `attributeHuman` 覆盖已验证。
- 前端通过 `getServantForms()` 读取 `forms`；旧数据缺失时回退为单形态。

### 2.2 礼装、活动与账号数据

- **礼装**：己方礼装池与助战礼装池，包含通用百分比礼装（午餐/午茶/5%/2.5%/2% 等）、特性礼装、固定值礼装（英灵肖像 +50）。加成判定集中在 [bondBonusRules.js](../public/modules/bondBonusRules.js)。
- **活动加成**分三类：
  - 自身型：直接加入该从者的百分比；
  - 全队型：从者 `extraPassive` 的全队牵绊加成（活动 provider），按 provider 子集枚举；当前 CN/JP 数据中活动限定 provider 仅玛修（部分活动 +5%）；
  - 乘区型：`calcType=multiplication` 换算为百分点后与礼装同乘区加算。
  服务端在 `/api/event-detail/:id` 返回 `partyBonus`，前端存入 `window.currentEvents` 并带入关卡事件勾选与 planner 的 `partyProviders`。即使活动没有自身型羁绊名单、仅有 `partyBonus`，活动卡片也会显示「全队羁绊」并出现在规划器活动勾选列表中；勾选后 provider 入队时才给全队加成。
- **牵绊规则**：支持 10 级初始上限、上限突破、15 绊（满绊/待开放）与 16 绊上限建模；达到当前上限的成员不赚自身牵绊，15 绊成员为队友提供 +25% 辐射。
- **第二部主线玛修加成**：玛修「占星的旅途」+20% 为第二部主线（含终章柱子战）特有机制；当前仅第二部终章柱子战模式建模并生效——系统强制 `cos:800190`（Cost 16），己方编成含玛修时全队 +20%（借来的不算）；通常组队与冠位戴冠战暂不生效。
- **柱子战序号限制**：从者 `collectionNo ≤ 459`（到所罗门）；概念礼装 `collectionNo ≤ 2532`（到英灵极点2%系列最后一张；混沌且七骑士为 2509）。概念礼装目录每条记录带 `collectionNo`，同效果类型带按卡对齐的 `collectionNos` 列表；页面选礼装池与 Worker 入池前按该阈值过滤，缺失序号的旧/测试数据放行。
- **账号数据**：`data/toplogin.json` 提供持有从者、Cost 上限、牵绊等级等；支持页面导入 JSON/Base64 与 Android 抓包写入。账号数据目录、ADB 路径等本机相关配置保存在根目录 `config.local.json`（默认为空），通过页面「本地配置」弹窗选择；首次使用自动弹出，缺少配置时相关功能会提示。
- **CN/JP 数据**：礼装目录 `data/bond_ces.json`（含 `collectionNo` / `collectionNos`）、从者/活动的基础与全量数据均分 CN/JP 两套下载与缓存；页面/API 支持 `?server=CN|JP` 无刷新切换，日服从者/礼装名称在同 ID 国服条目存在时复用国服译名。
- **概念礼装图鉴数据**：`server/equipCatalog.js` 从 CN/JP `nice_equip` 数据生成 `data/equip_catalog.json`，字段包含基础信息、`effects`（按 `priority` 成对分组的 `group` 与 `num`，base/max 文本）、图片地址与本地路径、`flags` 分类与 `bondBonus`；`/api/ces?server=CN|JP` 按 `userSvt` + `userSvtStorage` 实际实例判定持有状态，无实例但存在 `userSvtCollection` 记录归为「已开图鉴」，日服同 ID 礼装复用国服译名与持有状态；效果中的 `[servantName ID]` 占位符按从者名解析；礼装大图由 `/api/ces/:id/chara-graph` 按需下载缓存，不进入全量批量下载。

## 3. 羁绊评分规范

唯一实现：[teamBondScore.js](../public/modules/teamBondScore.js)、[bondMath.js](../public/modules/bondMath.js)、[bondBonusRules.js](../public/modules/bondBonusRules.js)。

对队伍中每名可计分己方从者：

```text
percent_s = Σ礼装百分比 + 活动自身 + 活动全队 + 活动乘区换算   # 单位：百分点
direct_s  = Σ礼装固定值                                      # 羁绊点
withRow   = floor(base × rowMult(位置) + 1e-9)
withPct   = floor(withRow × (1 + (percent_s + 25 × P15) / 100) + 1e-9)
points_s  = withPct + floor(direct_s + 1e-9)
total     = Σ points_s
```

- 内部百分比统一用「百分点」（20 表示 +20%）；`base` 默认 `1000`，页面可改，仅影响固定值与取整。
- 位次倍率先对 `base × rowMult` 取整；普通百分比与 15 绊辐射（每名 15 绊成员 +25%）在同一个加法桶内一起再取整；固定值 `direct` 最后相加，不被位次倍率放大。
- `rowMult`：前排 `1.2`、后排 `1.0`；助战位于前排时全队 `+0.04`。目前是固定模型，关卡化配置列为 TODO P3。
- 助战不产生自身分数；达到上限的成员只作 provider；16 绊开放后 15 绊可升级成员既赚羁绊也享受自己的 +25%。
- 页面显示「加成倍率」、预计羁绊点数与每槽明细（`ceilPercent`、`direct`、`radiation`、`rowMult`、`points`）。

## 4. 求解器

### 4.1 流程：准备 Worker → 批次协调 → 常驻 DP Worker

1. **准备 Worker**（`action:'prepare'`）：`prepareOptimization(payload)` 只做一次共享预处理——约束解析、从者形态条目/特性掩码、礼装池过滤、礼装支配链与肖像替换剪枝、助战礼装组合、礼装类型×张数 DFS 枚举、Cost 桶、partyState、必选指派、戴冠候选等。
2. **批次编码**：`encodePreparedForBatches` 按 CE 去重池压缩组合，切成批次；大任务先按组合级上界全局排序并随批携带 `comboBounds`，高潜力组合优先执行；小任务（`workEstimate < 80,000`）自动合并单批。
3. **页面协调**：按工作量自适应 Worker 数（小任务 1 个；中等最多 2 个；大任务 `hardwareConcurrency`，且不超过批次数）。每个 DP Worker 只 `init` 一次 prepared base，之后只收批次与 `initialThreshold`。
4. **共享全局阈值**：页面合并每批 top5（`signature` 去重），把全局第 5 名分数作为后续批次的 `initialThreshold`；Worker 取本地第 5 名与全局阈值较大者，严格小于才剪、等于保留。
5. **DP Worker**：`action:'calculateBatch'` 把批次与阈值合并进常驻会话，调用 `solvePrepared` → `runDPOptimize`；同一会话复用上界预计算、DP 缓冲、速率向量等。
   页面会跨多次计算复用最多 2 个 Worker（按 Worker URL 池化）；计算完成后将空闲 Worker 放回池中，取消/切换模式时终止仍在运行的 Worker。
6. **合并**：页面按 `planSignature` 去重，对 Worker 分数最高的 20 个候选做页面站位优化与精确复算，取前 5 返回；日志输出评估数、剪枝数与缓存指标。

### 4.2 候选与 Cost 桶

- 所有模式都不做静态桶截断，保留全部形态候选；柱子战同样完整参与 DP。此前每 Cost 保留 12 个形态的预筛已被移除，避免剪掉最优解。
- 每个上下文（礼装组合 × 助战组合 × partyState × 必选形态指派 × 冠位候选）按当前上下文计算形态 `base`，同 Cost 取前「当前最大收益位数 = 可用己方位 − 必选数」个候选。
- 15 绊不可升级从者只作 provider；15 绊可升级者同时是收益候选与辐射 provider；同一从者只保留最便宜的 provider 形态；互斥组/同从者跨 Cost 冲突由 `groupPicks` 与 DP 身份位处理。

### 4.3 统一 DP

默认 DP 直接最大化真实 `T`（`exactT`），位次倍率、双层 floor 与 `direct` 都进入转移；状态为 `(g, 已用收益位, 净 Cost, 冲突身份位, 已用前排位)`。也可显式传 `objective:'unweighted'` 回退未加权 k-best：

- `g`：柱子战按队内冠位数解锁的免费额外礼装位；普通/戴冠折叠为单层。
- **可达 Cost 位图**：每行 `(mask, 已选辐射人数, g, usedSlots)` 维护 31 位/字位图，转移只遍历置位 Cost；`costBitmap:false` 可回退稠密遍历。
- **默认 exactT（精确前后排 DP）**：按每个 `supportPos` 跑一次 DP，状态增加 `frontUsed`（最多 3 个前排位 + 1）；每桶前缀保存后排值与前 `f` 大位次增量，转移时枚举 `take` 件中分配到前排的成员；必选/provider 槽锁作为常数项；必选收益者按 `frontUsed` 建多组初始状态。可达前排只遍历 `frontUsed <= 必选前排数 + 已选收益位`。
- **可选 k-best DP（性能回退）**：`objective:'unweighted'` 时状态回到 `(g, usedSlots, cost, mask)`，最大化未加权和 `S`，每个状态保留 `kbest` 条路径（默认 2，可配 1~4），回溯后按真实 `T` 计分；不再是默认，不能声称数学保证。
- 必选从者多形态指派、戴冠冠位候选、活动 provider 进入 `mandatory` 常数项，占用 Cost/槽位；无约束时退化为唯一空上下文。
- provider：15 绊按 `(数量, 冠位数, 互斥组)` 枚举可行子集；活动 provider 枚举不同 `(Cost, 特性集合)` 形态；当前 CN/JP 数据中活动限定 provider 仅玛修，其他从者未见（见 TODO 已知近似）。
- 槽位与倍率：按每个 `supportPos` 计算可用己方槽；锁定从者按锁定槽倍率作为常数项，其余收益者按真实公式的「前排增量」填入空闲槽；未固定助战位时优先保留前/后排候选。回溯后用 `scoreTeamForSupportPos` 做精确计分。

### 4.4 剪枝与性能要点

- **上下文/组合级上界剪枝**：准备阶段与上下文中计算乐观上界，低于当前 top5 阈值才剪；上界包含位次倍率、direct、15 绊辐射、活动加成、柱子战玛修 +20% 与免费礼装位、助战槽锁同卡复用、floor 误差。
- **种子阈值与顺序**：助战组合、partyState 按启发式排序；组合按上界排序，尽早建立阈值。
- **固定开销优化**：预存特性下标列表、复用速率向量/前缀缓冲/CE 元数据；`buildCrossSkip` 使用 CE 元数据缓存。
- **Cost 桶缓存**：已实现但默认关闭（默认数据命中率仅 4.9%–8.8%）；`bucketCache:true` 可开启。
- **页面 Worker 数**：exactT 状态表更大、内存带宽争用明显；页面在 exactT 模式下最多使用 2 个 DP Worker（柱子战实测 2 个明显快于 4 个）。
- 性能数据、优化项与基准脚本见 [optimizer-performance.md](optimizer-performance.md)；当前 `evaluationCount` 与浏览器 `__lastCalcMs` 作为回归基线。

### 4.5 输出与已知近似

- Worker 返回 `{topResults, evaluationCount, dupSkipped, cePruned, crossPruned, contextPruned, comboPruned, bucketCacheHits/Misses/Evicted}` 或 `constraintError`。
- 每个结果含队伍槽位、从者/礼装形态、礼装分配、助战位置与精确点数。
- 已知近似（详见 TODO）：默认 exactT 的约束范围内精确；活动全队型 provider 当前仅玛修（CN/JP 部分活动 +5%）；纯 API 传入且未设为必选的可选从者槽锁、以及 CE 锁不在 Worker 内层 DP 状态中（页面从者槽锁会进入必选）。

## 5. 页面与接口

- 页面：[index.html](../public/index.html)、[app.js](../public/app.js)（从者图鉴与个人数据规划）、[ceCodex.js](../public/ceCodex.js)（概念礼装图鉴）、[teamBondPlanner.js](../public/teamBondPlanner.js)（组队面板与 Worker 调度）；概念礼装的筛选/排序纯逻辑在 [modules/ceCodex.js](../public/modules/ceCodex.js)。
- 模式：通常 / 冠位戴冠战 / 第二部终章柱子战；支持 6 槽拖动交换、槽位锁定、职业/活动/从者/礼装筛选。从者筛选为四项递进下拉单选：全部（含未拥有）、仅已拥有（含满级/待开放）、已拥有且(可升级或15绊+)、已拥有且可升级。柱子战模式在从者约束旁显示序号限制问号；活动加成旁显示玛修第二部主线 +20% 说明。
- 配置区块：全局约束、搜索约束、活动加成选择、关卡设置与戴冠战出战职阶设定均可折叠展开；前3个默认折叠，关卡设置与戴冠战职阶默认展开。从者筛选位于搜索约束第一行，关卡设置中的基础羁绊与玩家助战开关同一行。
- 组队面板礼装槽：午餐、午茶和单张卡特性礼装显示 `EquipFaces` 横条小图，hover 显示礼装名称；FSN 从者加成（同效果多张卡）、通用5%/2.5%/英灵极点、英灵肖像仍显示文字名称。
- 本地配置：页面「本地配置」按钮与首次使用自动弹窗通过 `/api/local-config` 读写 `config.local.json`（账号数据目录、ADB 路径、Atlas 下载代理地址，默认为空）；路径通过 `/api/local-config/pick` 在服务端弹出系统文件/目录选择窗口获取绝对路径；代理地址支持 HTTP/HTTPS 代理，用于服务端访问 Atlas，保存后对后续下载请求生效；抓包缺少 ADB 配置时返回 `CONFIG_MISSING` 并引导到配置弹窗。
- 图片：从者头像 `public/images/servants/f_<id>.png`、竖幅/形态立绘 `nf_<id>[_<形态>].png` 与礼装横条图 `public/images/ces/ef_<id>.png` 优先本地显示，未下载完成时回退 Atlas 远程图片；礼装槽按 `EquipFaces` 150:68 比例显示横条图。
- Worker 消息：
  - 准备：`{action:'prepare', payload, batchSize}` → `{status:'prepared', data:{base, batches}}`（或 `constraintError` / `earlyResult`）；
  - 会话：`{action:'init', payload:{prepared: base}}`、`{action:'calculateBatch', batchId, payload:{shardCombos, initialThreshold}}`；
  - 响应：`{status:'done', batchId, data: result}`，错误为 `{status:'error', error}`。
- `teamBondPlanner.js` 中 `calculateOptimalBond`、`finalizeCalc` 负责调度、结果合并与页面复算；`window.__topResults`、`window.__lastCalcMs`、`window.__scoreMismatch` 供调试与回归。

## 6. 测试与验收

- `npm test`（`node --test "test/**/*.test.mjs"`）当前 233 项测试。覆盖：评分/礼装规则/形态/筛选/排除、暴力枚举对照（含低 baseBond 与 k-best 精确分）、分片与准备编码、优化器开关对照（上界剪枝、位图、桶缓存）、戴冠/柱子战、柱子战从者/礼装序号限制、四项从者筛选范围、provider/锁位/身份位、16 绊上限、批次编码与共享阈值协调、Worker 会话协议、本地配置持久化/归一化、路径选择器命令、概念礼装目录提取/持有状态汇总/筛选排序。
- 性能基准：`node test/bench-optimizer.mjs`（支持 `--mode normal|grand|pillar|all`、`--combos`、`--prune`、`--costbitmap`、`--bucketcache`、`--shards`、`--parallel`、`--batched`、`--batchsize`、`--upgradable`、`--prepare-only`）。
- 验收要点：三模式 top5 正确；剪枝开启/关闭 top5 一致；Worker 与页面精确分一致（`__scoreMismatch` 为空）；约束不可满足时返回 `constraintError`。
