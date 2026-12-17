# 优化器性能优化借鉴（FGOBondApp / fgo-calc / Chaldea）

> 调研时间：2026-12-17
> 参考项目位于同级目录：`../FGOBondApp`、`../fgo-calc`、`../chaldea`
> 本文只记录可落地的算法/工程优化手段，不包含跨项目公式口径（公式已按游戏实测统一，见 `TODO.md`）

## 0. 我们当前的性能瓶颈

性能几乎完全由「DP 上下文数 × 单上下文 DP 状态规模」决定，按 `TODO.md` 的现状量级：

- 默认普通：己方礼装组合 4,458、助战 10，DP 上下文 44,580，交叉剪枝后实际评估 27,390
- 默认戴冠：组合 39,380，实际评估 16,457
- 默认柱子战：组合 64,212（2 的 5 次方量级）、助战 46，DP 上下文 2,953,752，实际评估 1,062,006，g 最多 6 层
- 单上下文内当前对 `mask × rUsed × g × usedSlots × Cost(0..budgetByG[g])` 全表扫描，开销随 Cost 上限近似线性
- 每个上下文（`己方礼装组合 × 助战组合 × partyState × 必选指派`）都会重新构建 Cost 桶：计算全部候选 `entryBasePoints`、排序、切片

对应代码位置：

- 礼装组合枚举：`public/optimal-bond-worker.js` 的 `allCombos` / `addCombo` / `dfsCombos`（约 1200-1340 行）
- 上下文循环：`for (const {ces, ceCost, freePrefix} of shardCombos)`（约 1674 行起）
- Cost 桶构建：`bucketsForPlan` / `sortedCandidates`（约 1776-1825 行）
- DP 主循环：`for (let cost = 0; cost <= budgetByG[g]; cost++)`（约 1995/2034 行）
- 当前目标：精确 top5，不能接受「抽样截断/不证明」的近似

## 1. 优先级总览

| 优先级 | 可借鉴技术 | 来源 | 主要作用点 | 预期收益 |
|---|---|---|---|---|
| P0 | 基于当前 top5 阈值的松弛上界剪枝 + 种子解 | FGOBondApp、Chaldea | 跳过整个 DP 上下文 / 整段搜索 | 最高，直接砍外层上下文数 |
| P0/P1 | DP 可达 Cost 位图（稀疏状态遍历） | Chaldea | 单上下文 DP 主循环与表清理 | 高，柱子战 budget=117、g 多层时明显 |
| P1 | 有界缓存（桶构建 / 上下文结果） | FGOBondApp、Chaldea | 重复率高的上下文、柱子战多 partyState | 中，需控制容量避免内存爆炸 |
| P1 | 礼装组合流式枚举 + 早剪枝 | Chaldea | 64k 级己方礼装组合的生成与编码 | 中，降内存并可提前剪枝 |
| P1 | Cost 组前缀最优 / 前缀计数 | fgo-calc | 桶内截断、提取阶段反复扫 budget | 中低，收尾扫描优化 |
| P2 | 效果等价类合并、容量感知上界 | Chaldea | 礼装组合枚举前压缩候选类型 | 池子越大越明显 |
| P2 | 动态批量任务调度 | fgo-calc | 多 Worker 负载均衡 | 低，改善墙钟时间波动 |

## 2. 上界剪枝 + 种子解（最优先）

### 参考实现

- FGOBondApp 的 `engine-ts/src/search.ts`：
  - `fractionalCraftBound` / `relaxedScoreUpperBound`（约 644-770 行）计算礼装部分的松弛上界；
  - 主循环在扫从者前用上界和当前第 N 名分数比较，不够直接返回（约 2034-2047、2250-2260 行）；
  - 先用静态分候选/抽样建立 Top 基线，让剪枝阈值尽早生效（约 2323、2697 行）；
  - `engine-ts/src/relaxed.ts` 保证上界包含所有加成项（包括活动、15 绊、玛修主线等），上界偏低会误剪真队。
- Chaldea 的 `lib/app/modules/bond/solver/search.dart`：
  - 按位置/COST 预计算松弛上界 DP：`_dp[p][budget]`（约 437-482 行）；
  - DFS 中计算 `upper = _assignedUpper(p) + _dp[p][budgetIndex]`，与当前最优/候选阈值比较剪枝（约 679-682 行）；
  - `_capacitySourceBound` / `_upperSlot` 进一步收紧容量相关上界（约 608-655、752-780 行）；
  - 先用启发式种子跑出可行解（约 281-339 行，有节点上限，避免种子本身耗时）。

### 落到我们代码

1. 在 `runDPOptimize` 外增加「当前 5 名分数阈值」的快速判断：
   - 先做一遍小型种子搜索：选少量高潜力的己方/助战礼装组合（例如按简单上界排序取前若干，或当前 dfsCombos 顺序先跑前几个分片）建立 top5 初始阈值；
   - 对每个 `(己方礼装组合, 助战组合, partyState, requiredAssignment)` 上下文，在真正建桶/跑 DP 前，用廉价乐观上界估计该上下文可能得到的最高分；
   - 若上界严格低于当前第 5 名分数，直接跳过整个上下文；等于阈值时保留（避免丢并列）。
2. 廉价上界的组成必须覆盖：
   - 各 Cost 桶最高若干候选的未加权 `base + radiation`（或直接按新公式在 rowMultiplier=1 下的值）；
   - 最大位次倍率（前排 1.2、助战前排 +0.04，取 1.24/1.04 中可达成者）；
   - `direct`（英灵肖像 +50，位次倍率外）；
   - 15 绊辐射（25×P 与百分比同桶）；
   - 柱子战玛修主线 +20%（有/无玛修两种 partyState 各自的乐观值）；
   - 柱子战额外免费礼装位（g 层）能带来的最大礼装加分；
   - floor 取整误差按最乐观方向放大（上界必须是真实最优的 ≥）。
3. 上界可以进一步前置到礼装组合 DFS：若某礼装组合在最强助战/最乐观队伍下仍达不到阈值，可直接剪掉整个组合分支，不再生成/编码每个组合。

### 注意事项

- 我们要求精确 top5，不能搬 FGOBondApp/Chaldea 的 top-N 采样截断、`noPrune`、时间/节点上限作为默认行为；
- 上界必须按我们的新公式重新推导（`floor(floor(base×位次倍率)×(1+(百分比+25×P)/100))+direct`），不能直接套它们的 floor 表达式；
- 当前每个 Worker 分片独立算 top5，分片内用自己的第 5 名做剪枝是安全的：被剪掉的队不会进入该分片前 5，就不可能是全局前 5（平分时需要保留或按稳定规则处理）；
- 注意「玛修有/无」「额外礼装位」「活动 provider」这些上下文维度，上界要按当前上下文参数计算。

## 3. DP 可达 Cost 位图 / 稀疏状态

### 参考实现

Chaldea 的 `lib/app/modules/bond/solver/ce_assignment.dart`（约 24-68 行）：

- DP 状态是 `(mask, COST)` 稠密表，但额外维护每个 mask 的**可达 COST 位图**；
- JS 位运算有符号，按 `wordBits = 31` 分字；
- 只遍历位图中置位的 COST，`while (bits) { offset = ...; bits &= bits - 1; ... }`；
- 处理下一个物品前复制 `sourceReachable`，避免零 Cost 物品在同阶段自喂新状态；
- 只有状态首次出现时才写入新的可达位。

### 落到我们代码

我们的 DP 表维度更大：`(mask, rUsed, g, usedSlots, cost)`，目前每桶对 `cost=0..budgetByG[g]` 全扫并在 `value<0` 时 continue（`optimal-bond-worker.js` 约 1995/2034 行）；`dpBuf.fill` / `next.fill` 也按 budget 范围整段清零。

可改成：

1. 为每个 `(mask, rUsed, g, usedSlots)` 行维护一个可达 Cost 位图（31 位一字，或按当前预算用整数数组）；
2. 桶转移时只迭代置位 cost，跳过空区间；
3. `next` 表只为被写入的行/区间清零，或用 generation 标记避免每次全表 fill；
4. 处理每桶前保存 `sourceReachable` 快照，避免同阶段零 Cost 桶（dummy/0 Cost 情况）重复入队；
5. 如果实现位图成本偏高，退化方案是每行记录可达 Cost 的 `min/max` 或维护可达 cost 列表，至少跳过明显空区间。

### 注意事项

- JS `<<`/`&` 为 32 位有符号，按 Chaldea 的做法用 31 位/字；
- 我们当前 `budgetByG[g]` 随 g 变化，位图宽度取 `costLimit + 1` 或当前 max budget；
- 位图只影响遍历方式，不改变状态语义和取整/floors 逻辑。

## 4. 有界缓存

### 参考实现

- FGOBondApp `engine-ts/src/cacheWindow.ts`（约 9-27 行）：`setBounded(cache, key, value, cap, drop)`，超上限按插入顺序一次淘汰一批（避免 Map 无限增长）；`search.ts` 约 548-580 行有 DP 礼装缓存，注释实测 7KB/条、极端 63.6 万条约 4GB，因此设 `DP_CACHE_MAX = 30000` 且 key 只放变化字段。
- Chaldea `ce_assignment.dart`（约 95-118 行）：`BondAssignmentCache` 容量 512，key 为 `budget/ce1Count/rates/values` 的紧凑字符串。

### 落到我们代码

适合缓存两类东西（都必须有容量上限）：

1. **Cost 桶构建结果**：以 `(rateVector, universalPercent, eventSelfBonus, partyPercent)` 为 key，缓存每个 Cost 桶的候选基础值/排序/切片结果；同一 rate 组合在不同助战组合、partyState（包括柱子战有/无玛修两种状态）间可能复用，直接省掉 `entryBasePoints` 和排序。
2. **上下文 DP 结果**：以能影响 DP 的完整字段为 key（rate 向量、contextUniversal、direct、partyPercent、budget/mandatory、gBase、provider/grand 选项、冲突位数量等），缓存选出的 `chosen`/分数；不同礼装组合可能产生相同的有效百分比/预算。
3. 设计要点：
   - key 只包含真正变化的字段，避免把常量/大对象序列化进 key；
   - 容量有上限，超限按 FIFO 丢弃一批（参考 `cacheWindow.ts`），不要无界 Map；
   - value 尽量紧凑（避免存整个 bucket 对象图），必要时只存选中的 svtKey / Cost 路径，回放时再构建。

### 注意事项

- 缓存命中率不高时，key 构造和内存开销可能反噬；先埋点统计命中率和每条成本再决定是否启用；
- 大对象缓存要防止内存膨胀（FGOBondApp 已踩过 4GB 的坑）；
- 缓存键必须包含所有影响结果的 floor 输入，漏字段会导致错误结果而非仅性能问题。

## 5. 礼装组合流式枚举 + Cost 组前缀优化

### 参考实现

- Chaldea `lib/app/modules/bond/solver/ce_stream.dart`：当组合不能一次性物化时提供精确、有界的流式组合；`solver.dart` 里有 `part 'ce_stream.dart'`。组合流可按需处理，避免先存 64k 组合再编码分片。
- fgo-calc `backend/internal/service/calculator.go`：
  - Cost 组插入时按 Bonus 降序，并截断到 `currentSvtLimit`（约 940-965 行）；
  - 每个 Cost 组预处理 `costGroupProviders` 前缀计数（约 980 行附近）；
  - 提取阶段先算 `prefBond`/`prefJ` 的 Cost 前缀最优表（约 1010-1045 行），之后每个 `(k,q,p)` 预算查询 O(1)，不必重复扫 budget。
- fgo-calc 并行：`numWorkers = runtime.GOMAXPROCS(0)`、`BatchSize = 100`、有缓冲的 `ceJobs/resultsChan`、每 Worker 预分配 dp/path 表并回收本地 top5（约 591-595、1128-1158 行）。

### 落到我们代码

1. 将 `allCombos` 的一次性数组（柱子战 64k+）改为流式生成：
   - DFS 节点直接产出组合，处理完即释放；
   - 若采用分片 Worker，可改为按任务批次派发（类似 fgo-calc 的 batch），而不是先编码全部组合；
   - 配合上界剪枝，可以在 DFS 分支上提前剪掉不可能进 top5 的组合。
2. 提取阶段可借用 Cost 前缀最优：
   - 对每个状态层只扫描一遍 Cost 维建立前缀最优/最优 Cost 索引，避免在 supportPos、targetR、provider 选项等循环里重复扫 budget；
   - 保持 floor/辐射/预算口径不变，仅复用扫描结果。
3. 分片调度：
   - 当前按 `ordinal % shardCount` 静态分片，部分上下文（带额外 g 层、候选更多）更重，容易负载不均；
   - 可以改为「固定批次 + 动态领取」或让 Worker 回传完成批次后再派发，减少长尾；
   - 保留当前每 Worker 复用 DP 缓冲区的做法，避免重复分配。

## 6. 效果等价类合并与容量感知上界

### 参考实现

- Chaldea 在搜索前合并效果等价的礼装/effect class、做支配剪枝；`BondCeSourceBound`（`ce_source.dart`）在放宽身份和联合 Cost 的前提下给出容量上界；
- FGOBondApp 有礼装支配剪枝、互斥/身份约束把候选拆成单候选桶；这些思路与我们现有的礼装支配链剪枝、按类型合并副本方向一致。

### 落到我们代码

- 当前 `dpTypes` 已按 `ceIdentityKey` 合并同类型副本；可进一步在 DFS 前把「同 Cost、同特性覆盖掩码、同通用加成、同 direct、同匹配模式」的不同礼装合并成带副本数的效果类，减少组合枚举节点；
- 为每个效果类预计算可覆盖的从者掩码/加成向量，避免每个上下文重复计算；
- 可借鉴 `BondCeSourceBound` 的放宽思路，在上界里忽略身份互斥、忽略部分 Cost 共享，只保证上界不低于真实最优。

## 7. 不建议借鉴或需谨慎的部分

1. **不要借用近似搜索作为默认行为**：FGOBondApp/Chaldea 默认面向 top-N 的大搜索，含种子采样、节点数/时间上限、`noPrune` 等；我们默认必须精确 top5。可以借「种子降低计算量但最终仍证明/保留完整搜索」的结构，不能直接截断候选。
2. **公式不能混用**：
   - 游戏实测口径已是 `floor(floor(base×位次倍率) × (1 + (百分比+25×P)/100)) + direct`（本项目 `teamBondScore.js` 已统一）；
   - FGOBondApp/Chaldea 的两层 floor 与我们现在一致，但它们固定值/teapot/容量等细节与我们的 `direct` 处理仍有差异；
   - fgo-calc 仅一层 floor 且没有位次倍率，公式不能参考，只能参考其工程实现。
3. **上界必须覆盖所有新规则**：柱子战玛修 +20% 与圣骑士强制形态（`cos:800190`、Cost 16）、有/无玛修两种 partyState、柱子战 g 层额外免费礼装位、15 绊辐射并入同一百分比桶、活动 provider、互斥组与身份位都必须进入上界计算，否则会误剪真实最优解。
4. **性能收益要按模式分别验证**：柱子战上下文数和 g 层最大，收益最明显；普通/戴冠组合数较小，上界计算本身的成本也要控制，避免固定开销反超节省。

## 8. 建议落地顺序与验收

1. **(P0) 上界剪枝 + 种子基线**：先在柱子战启用，记录 `evaluationCount`、墙钟时间、top5 与旧结果 diff；增加人工小规模暴力测试验证剪枝不会丢 top5（尤其是平分）。
2. **(P0/P1) 可达 Cost 位图**：先在单上下文 DP 内实现可切换开关，对比 DP 耗时与结果完全一致（状态值/选中路径不变）。
3. **(P1) 有界缓存**：先只缓存 Cost 桶构建（命中率和内存都有数据后再考虑缓存 DP 结果）；设置容量上限与指标；
4. **(P1) 流式组合**：替换 `allCombos` 数组和编码分片，保持输出 `topResults` 与旧实现一致；
5. **(P2) 效果类合并 / 动态分片**：池子扩大或 Worker 较多时再上。

验收基线建议：

- 全量 `node --test` 通过；
- 小规模随机用例与新暴力枚举（精确新公式）对照 top5 一致；
- 三模式默认配置的评估数、耗时、top5 分数集合与旧版对比；
- 柱子战含玛修/不含玛修、带活动 provider、带 15 绊 provider 的回归用例。

## 9. 实施记录（2026-12-17）：P0 上界剪枝 + 种子阈值

### 9.1 实现要点

- 代码位置：`public/optimal-bond-worker.js`
  - `computeContextUpperBound(...)`：给定上下文（礼装组合 × 助战组合 × partyState × 必选指派）的松弛上界。候选形态取 `groups` 展平（静态截断后），必选收益者单独计入；上界取「位次倍率松弛」与「预算松弛」的较小值。
  - 位次倍率松弛：按实际可用前后排槽位，只允许前排名额给到分值最高的若干成员（不再给所有成员乘最大倍率）。
  - 预算松弛：忽略 Cost 取前 S 名，与「Cost=0 的 top + 预算 × 最大性价比」取较小值；免费礼装位按「任意非必选成员都是冠位、忽略 providerCost」放宽。
  - 覆盖项：固定值 direct、15 绊辐射（必选 15 绊 + 可入队的 15 绊从者数上界）、活动自身加成、全队型活动 provider（含精确计分回退读取 `currentEvents.partyBonus` 与不可升级 provider 被精确计分的边界）、柱子战玛修 +20%、柱子战/戴冠战免费礼装位、floor 取整误差（百分比统一放大 1e-4 个百分点）、助战槽锁把同一张礼装同时写入主/额外位导致的重复计入。
  - 礼装组合级上界 `comboBounds`：忽略必选/具体助战/具体 partyState，只按组合自身礼装取最乐观值，用于组合排序与整段跳过。
  - 种子阈值：组合按 `comboBounds` 降序处理、助战组合按启发式贡献降序、partyState 按上界降序；前几个上下文即建立本分片 top5 阈值。剪枝条件为 `bound < 第 5 名分数 - 1e-9`，等于阈值保留（避免丢并列）；不足 5 个结果时不剪枝。
  - 分片语义：每个 DP Worker 用本分片的 top5 阈值独立剪枝；被剪掉的队伍不可能进入本分片前 5，也就不可能是全局前 5。
  - 开关与指标：`prune: false` 关闭剪枝（用于对照/回归）；返回新增 `contextPruned`（按上下文跳过数）、`comboPruned`（按礼装组合整段跳过数）；页面日志同步输出。关闭剪枝时分片 `evaluationCount` 之和仍与不分片一致（相关测试已改为在该模式下验证评估次数切分一致性）。
- 基准脚本：`test/bench-optimizer.mjs`（直接读取 `data/` 本地数据，支持 `--mode`、`--combos`、`--offset`、`--shards`、`--parallel`、`--prune on|off`），`test/bench-worker.mjs` 为并行分片 Worker。

### 9.2 默认三模式验证结果

数据：仓库本地 `data/`（从者池普通/柱子战 168 名、戴冠 Saber 19 名，`costMax=117`，默认礼装勾选与空约束）。耗时均为 4 分片并行计算阶段（`calcMs`，不含准备 Worker）。

| 模式 | 评估数（关剪枝 → 开剪枝） | 耗时（关 → 开） | top5 分数（关/开一致） |
|---|---|---|---|
| 普通 | 27,390 → 243 | 3.56s → 0.58s | 10490, 10490, 10440, 10440, 10352 |
| 戴冠 Saber | 16,457 → 300 | 1.85s → 0.23s | 10080, 10050, 10048, 10018, 9994 |
| 柱子战 | 1,062,006 → 43,443 | 120.5s → 7.7s | 11922, 11920, 11890, 11890, 11846 |

- 柱子战单分片全量：评估 1,062,006 → 32,783，`comboPruned=53,360 / 64,212`、`contextPruned=134,224`，单分片耗时约 20.1s；4 分片合并 top5 与单分片一致。
- 其他抽样（柱子战多个偏移段、普通/戴冠全量）开/关剪枝的 top5 分数集合一致；小规模随机配置 300 组开关对照无差异。
- 测试：`node --test "test/**/*.test.mjs"` 当时共 108 项全部通过（后续加入位图用例后为 109 项）；新增用例覆盖中等配置确实剪枝、平分阈值、15 绊辐射/活动 provider/肖像 direct、戴冠/柱子战（含玛修/免费礼装位）、助战槽锁同卡复用、随机配置开关对照。

## 10. 实施记录（2026-12-17）：DP 可达 Cost 位图 / 稀疏遍历

### 10.1 实现要点

- 代码位置：`public/optimal-bond-worker.js` 的 `solvePrepared`/`runDPOptimize`。
- 行划分：每行 `(mask, rUsed, g, usedSlots)` 维护可达 Cost 位图，按每字 31 位（避免 JS 32 位有符号位问题）拆分；行号与扁平 DP 表 `rowId * stride + cost` 的布局一一对应。
- 桶转移：遍历置位 Cost（从低位到高位，保持与稠密 `cost` 升序完全一致的源状态顺序），未可达 Cost 直接跳过；写入目标状态时用目标位图判断是否首次写入，首次写入直接写入值/`choice` 并置位，之后按严格大于更新，语义与旧的「`next` 清 -1 后比较」一致。
- 表清理：位图开启时不再对 `dpBuf`/`nextBuf`/`choiceBufs` 做整段 `fill`；只在每个目标辐射人数层初始化 `reachBitsA` 的初始位（row 0 / Cost 0），每个桶清空目标位图。零 Cost 桶的阶段内自喂问题由「源位图与目标位图分离 + 目标位图首次写入」自然避免（等价于快照源可达集合）。
- 结局扫描：只扫描可达位图中的置位 Cost，仍按 `mask` 升序 → `g` 升序 → Cost 升序，并保留 `value >= bestValue` 的高 Cost 优先并列规则，保证选中路径与旧实现一致。
- 开关：`payload.costBitmap`/`prepared.costBitmap`（默认 `true`）；`costBitmap:false` 走原稠密遍历与整表清理路径，用于结果/耗时对照。

### 10.2 验证

- 新增测试「DP 可达 Cost 位图：开关切换后 top5 方案与评估计数完全一致」：覆盖多形态跨 Cost（`dpMaskCount>1`）、15 绊可升级者（`rStateDim>1`）、15 绊 provider、活动 party 状态、柱子战多层 `g` 与免费礼装位；断言 top5 方案签名、`evaluationCount`、`dupSkipped`、`contextPruned`、`comboPruned` 完全一致。
- 临时对照（不留在仓库）：用改动前 worker 副本与位图/稠密开关逐项比较默认普通/戴冠全量、柱子战前 300 个礼装组合以及 120 组随机小配置，top5 签名/分数、评估数、去重数全部一致。
- `node --test "test/**/*.test.mjs"`：109 项全部通过。

### 10.3 默认数据性能（4 分片并行，剪枝开启）

| 模式 | 位图关 | 位图开 | 评估数 / top5 |
|---|---|---|---|
| 普通 | 292ms | 296ms | 相同（DP 在剪枝后占比很小） |
| 戴冠 Saber | 210ms | 206ms | 相同 |
| 柱子战 | 11.0s（两次 10.95–11.03s） | 4.2–4.8s（两次 4.18s / 4.75s，另一次 5.24s） | 均为 43,443；top5 均为 11922, 11920, 11890, 11890, 11846 |

- 关闭上界剪枝的 DP 主导场景：戴冠 2.07s→1.38s（约 1.5x）；普通 2.92s→2.80s（基本持平，Cost 状态较密）。
- 柱子战单分片剪枝开启：位图路径约 5.9s（上界剪枝刚完成时同口径单分片为 20.1s）。
- 注：普通/戴冠在小规模或剪枝后 DP 工作量已很小，Worker 启动与固定开销占主导，位图收益主要集中在柱子战的多维/高预算状态空间。

## 11. 实施记录（2026-12-17）：Cost 桶构建有界缓存（实测低命中，默认关闭）

### 11.1 实现要点

- 代码位置：`public/optimal-bond-worker.js`（`solvePrepared`/`runDPOptimize`）。
- 缓存对象：`buildBucketsForPlan(...)` 的结果 `bucketsForPlan`（含每 Cost 桶的候选 `{entry, base, zero}`、`providers`、冠位拆桶、身份冲突单候选桶与占位桶）。把桶构建从上下文内联抽成纯读取函数，便于缓存与复用。
- 缓存键：
  ```text
  effectKey = contextUniversal + "|" + rateVector.join(",")
  key = effectKey + "|" + partyPercent + "|" + partyStateIndex + "|" + assignmentIndex + "|" + grandKey
  ```
  - `effectKey` 按助战上下文懒计算并复用（同一助战组合下的多个 partyState/必选指派共享）。
  - `partyStateIndex` / `assignmentIndex` / `grandKey` 唯一确定 `mandatoryIds`、`mandatoryGroups`、`excludedIds` 与 `candidateLimit`，同时保证必选/排除/party 维度不会串缓存。
  - `direct`/`contextDirect` 不进入键：它不参与 `entryBasePoints` 与桶排序，只在 DP 回溯后计分使用。
  - 缓存值不保存 `items` 的可变引用问题：每个桶的 `items` 在每次 DP 使用前清空重建；候选/提供者数组只读。
- 容量控制：`bucketCacheMax` 默认 4096；`Map` 按插入顺序 FIFO，超过上限一次淘汰 `ceil(max/8)` 条；`bucketCacheMax:0` 或 `bucketCache:false` 关闭。
- 指标：`bucketCacheHits` / `bucketCacheMisses` / `bucketCacheEvicted` 随结果返回，页面完成日志同步打印。

### 11.2 实测结果（默认本地数据，4 分片并行，剪枝与位图开启）

| 模式 | 缓存关闭 | 缓存开启（上限 4096） | 命中 / 未命中 / 淘汰（4 分片合计） |
|---|---|---|---|
| 普通 | 371ms | 390ms | 12 / 231 / 0（命中率 4.9%） |
| 戴冠 Saber | 189ms | 207ms | 21 / 279 / 0（7.0%） |
| 柱子战 | 3.83s / 4.45s（两次） | 4.93s / 5.00s（两次） | 3,825 / 39,618 / 23,552（8.8%） |

- 提高容量到 16,384 或 65,536 后命中数不再明显增加（柱子战 3,829 次），但常驻对象图变多、GC/内存开销上升，耗时仍在 4.77–5.05s，未优于关闭。
- 原因分析：
  1. 默认配置下不同礼装组合/助战组合产生的合并效果签名（特性速率向量 + 通用百分比）大部分不同，跨上下文可复用的桶很少。
  2. 剪枝 + 位图之后，实际建桶的上下文只有几万次，`buildBucketsForPlan` 在 CPU profile 中占比约 5%–6%，即使命中率提升到 9% 也覆盖不了键构造、Map 查询与常驻对象图的内存/GC 成本。
  3. 上界剪枝/交叉剪枝已经把大部分上下文挡在建桶之前，缓存优化的对象本身已不再是主要瓶颈。
- 结合文档「缓存命中率不高时，key 构造和内存开销可能反噬；先埋点统计命中率和每条成本再决定是否启用」的注意事项，**默认关闭**（`bucketCache:false`），保留显式开启与容量参数、指标供未来约束更重（多 partyState/必选指派/等价效果礼装更多）的场景验证后启用。

### 11.3 测试

- 新增测试「Cost 桶缓存：开启/关闭结果一致，命中与容量淘汰不改变方案」：构造 `5%` 通用礼装与 `2.5%×2` 总百分比相同、Cost 不同的组合触发命中；验证开/关的 top5 签名、评估数、去重数一致；验证容量 1 的 FIFO 淘汰路径；并覆盖必选从者 + party provider 的约束组合不串缓存。
- 全量 `node --test "test/**/*.test.mjs"`：110 项通过。
- 说明：下一步按文档顺序为「礼装组合流式枚举 + 早剪枝」；若继续优先做实际收益，CPU profile 中上界计算/交叉剪枝检查的固定开销（约 30%）比桶构建缓存更值得优化。

## 12. 实施记录（2026-12-17）：固定开销优化（上界计算 / 交叉剪枝 / 组合级上界收紧）

### 12.1 背景

CPU profile（单分片柱子战，剪枝+位图开启）显示：位图把 DP 主循环成本降下来后，固定开销成为新的主项：上界计算相关（`computeContextUpperBound`、`maskRatePercent`、`upperPointsFromW`、`topInsertDesc`）约 24%，交叉剪枝相关（`buildCrossSkip`、`isSupportCrossPruned`）约 9%，`buildBucketsForPlan` 仅约 5%–6%（也解释了 §11 的 Cost 桶缓存为何低命中低收益）。本轮按这些热点做针对性优化。

### 12.2 实现要点

- **形态特性下标预存**：`applyEntryMasks` 额外写入 `entry.traitIdxList`（升序命中下标数组）；`entryBasePoints` 与 `computeContextUpperBound` 直接遍历列表，不再每个上下文重复移位扫描掩码位。
- **上界计算减负**：
  - 上界点数是百分比上界的单调函数，`topPct` 已足够：去掉单独的 `topMaxVal` / `topCost0Val` 数组和每候选一次的 `upperPointsFromW` 调用，改为在收尾时由 top pct 直接重算；`cost=0` 只维护 topCost0Pct。
  - 内联 `Math.floor(w * (1 + (pct + 25*pMax)/100)+1e-9) + directMax`，`radPercent = 25*pMax` 提到循环外。
  - 上下文级上界的候选数仍是 `groups` 展平（柱子战标准截断后 47 个）。
- **组合级上界收紧（正确性不变的剪枝增强）**：组合级 `comboBounds` 的候选集从「全部 `entries`」收紧为「`groups` 展平 ∪ 必选指派形态 ∪ partyState provider 形态 ∪（戴冠战）冠位形态」。不在 groups 里的形态只有作为 mandatory 才能入队，因此仍是所有可达成员的保守超集；柱子战从每组合扫 ~196 个形态降到 ~47 个，同时上界更紧，剪掉更多弱组合。
- **交叉剪枝去分配**：
  - 每个 CE 对象用局部 Map 缓存 `{key, trait, removableCost}`（`ceConstraintKey`、`getCEBonusValue`、`getCEDirectValue` 只解析一次）；`removableCost` 的取整余量依赖 `baseBond`，缓存生命周期限定在单次 `solvePrepared` 内。
  - `buildCrossSkip` 不再为每个组合分配 `Set`/`Map`/对象：用复用的 scratch 数组保存特性 key 与可移除 Cost，`isSupportCrossPruned` 做小数组线性扫描；仅当存在 `requiredOwnCECounts` 时启用 key 计数 Map。
- **缓冲复用**：
  - 礼装组合级上界循环与主循环复用 `Float64Array` 速率向量缓冲（`comboOwnRateScratch`、`ownRateScratch`、`supportRateScratch`），去掉 64k 组合 + 助战上下文的 TypedArray 分配；
  - `prefixGrand` / `prefixRadiating` / `prefixMask` / `prefixMaskValid` 改为预分配的 `Int32Array` / `Uint8Array`（与 `prefixBuf` 同尺寸，至少 7 槽以容纳占位桶的 6 个候选），不再每桶分配 4 个小数组；
  - 己方 CE 元数据（特性下标/速率、通用加成、direct）用 `comboCeInfoCache` 每次准备内缓存；主循环的礼装组合与助战贡献复用 `supportMeta`（`uniPercent` / `direct` / `traits`），不再逐助战组合重新解析 supportCEs。

### 12.3 验证与结果

- 新增测试「上界剪枝：柱子战静态截断外的必选从者与 party provider 不被误剪」：构造同 Cost 15 个形态（静态截断保留 12 个），断言必选形态确实被截出 groups 后剪枝开/关 top5 签名一致、必选仍在最优队，并覆盖仅作为 party provider 的场景。
- 全量 `node --test "test/**/*.test.mjs"`：111 项全部通过。
- 默认数据单分片（剪枝+位图开启，`calcMs`，多点测量）：

| 模式 | 本轮前 | 本轮后 | 评估数（本轮前→后） |
|---|---|---|---|
| 普通 | 约 256ms | 约 217–224ms（首次冷启动 613ms） | 107 → 107 |
| 戴冠 Saber | 约 107ms | 约 61–78ms | 165 → 165 |
| 柱子战 | 约 3.84–4.07s（profile 两次） | 约 3.05–3.38s（三次 3,203 / 3,375 / 3,244ms） | 32,783 → 30,542 |

- 柱子战 4 分片：评估数 43,443 → 40,251；`comboPruned` 54,815/64,212，`contextPruned` 107,803；top5 仍为 11922, 11920, 11890, 11890, 11846。
- 关闭剪枝的全量柱子战（4 分片并行，仅验证基线）：评估数 1,062,006 不变，top5 仍为 11922, 11920, 11890, 11890, 11846；耗时 38.5s（此数字包含此前位图优化收益，上界剪枝优化前的未剪枝基线为 120.5s）。
- 说明：4 分片墙钟时间受分片负载不均/机器波动影响较大，单分片 `calcMs` 更能反映本轮固定开销与评估数下降的收益；动态批量调度可作为后续进一步压缩长尾的方向。

## 13. 剩余优化项评估（2026-12-17，页面 60 秒超时已取消）

### 13.1 当前基线

- 默认数据单分片剪枝开启（`calcMs`，多次测量）：普通约 220ms、戴冠约 70ms、柱子战约 3.1–3.4s。
- 默认数据 4 分片并行（Node worker_threads，4 核测试机）：普通约 0.5–0.7s、戴冠约 0.15–0.2s、柱子战约 4.5–5.0s；分片后各 Worker 各自维护 top5 阈值，柱子战总评估数 40,251（单分片 30,542），4 分片启动与独立阈值使墙钟反而可能慢于单分片。
- 页面已取消 60 秒计算超时限制（`teamBondPlanner.js` 中的 `calcTimer` 已移除），因此剩余优化不再以“避免页面超时”为硬指标，主要价值是降低移动端/低配设备等待与多核墙钟时间。

### 13.2 未进行项逐项评估

| 借鉴项 | 状态 | 预期收益 | 成本/风险 | 必要性 | 建议 |
|---|---|---|---|---|---|
| 礼装组合流式枚举 + DFS 早剪枝 | 未做 | 准备阶段组合枚举/编码内存下降；理论上可在枚举阶段剪弱组合。当前准备阶段约 0.2–0.3s（柱子战 64k 组合），并非主瓶颈 | 需要把“阈值”送入准备阶段或重做分片协议；组合枚举本身带静态去重/支配剪枝，早剪阈值与 DP Worker 独立 top5 语义耦合，改动大 | 低 | 暂不做；只有礼装池/组合数大幅增长或准备内存成为问题时再做 |
| Cost 组前缀最优 / 提取阶段反复扫 budget | 未做 | 我们 DP 内 take 已用前缀和，最优状态扫描已由可达位图稀疏化；fgo-calc 的重复预算扫描在本架构中基本不存在 | — | 极低（基本不适用） | 不单独实施 |
| 有界缓存：上下文 DP 结果 | 未做（桶缓存已做但低命中默认关闭） | 原始分组命中率仅 5%–9%；DP 结果键还需包含预算/ceCost/freePrefix/必选等，碰撞更低 | 键构造与内存/GC 成本已证明会反噬 | 极低 | 不建议做；保留现有桶缓存为可选调试能力即可 |
| 效果等价类合并 | 未做 | `dpTypes` 已按 `ceIdentityKey` 合并同类型副本；默认池中不同礼装效果基本互异，合并空间小 | 需保留展示/必选/排除/身份约束，等价类枚举易引入正确性风险 | 低 | 暂不做；若未来出现大量同效果不同 ID 的礼装再考虑 |
| 容量感知上界（Chaldea `_capacitySourceBound` / `_upperSlot`） | 未做 | 可进一步收紧上界、减少剩余上下文/评估；当前柱子战单分片仍有约 9.3 万上下文被上界剪、3 万实际评估，理论可再减一部分 | 需严格证明覆盖 Cost/槽位/约束/取整边界，回归成本高 | 低–中 | 仅在需要继续压低大配置评估数时做；优先用现有测试做安全网 |
| 动态批量任务调度 | 未做 | 可缓解 4 分片切分不均的长尾；但当前更关键的是各分片独立 top5 阈值导致总评估数上升、以及小任务 Worker 启动开销 | 需要改准备/DP Worker 协议与批次回传；动态调度本身不能解决阈值不共享问题 | 低–中 | 若继续做并行优化，优先评估“共享全局 top5 阈值 / 自适应分片数（小任务少开 Worker）”而非先做调度 |

### 13.3 结论

- 在当前无 60 秒超时约束、默认配置已降至 0.2–3.4s（单分片）/约 5s（4 分片柱子战）的情况下，文档中剩余的 P1/P2 性能项整体必要性下降，且收益最大的一项（动态分片/共享阈值）属于架构改动而非算法微调。
- 若以“正确性与用户可感收益”排序，下一步更值得关注的是 [TODO.md](TODO.md) 中尚未完成的 P0 正确性/近似项（DP 目标与位次乘区不一致、活动 provider 限制、柱子战静态桶预筛），而不是继续做微小的性能优化。
- 本轮已移除页面 60 秒计算超时并同步了文档中相关过期描述。

## 14. 取消「只选牵绊可升级」场景：容量感知的 15 绊辐射上界（2026-12-17）

### 14.1 问题定位

以柱子战默认约束 + 取消勾选「只选择牵绊可升级从者」为基准：

- 池子变为 333 名（396 形态），静态截断后 groups 62 项（此前 47）；池内有 3 名非可升级 15 绊从者（美游、伊阿宋、C.I.E.L），柱子战下还出现玛修 +20% 的 2 个 partyState。
- 旧上界取 `pMax = mandatoryRadiators + min(remSlots, availableRadiators)`，把「3 个 15 绊 provider 的 +75% 辐射」与「5 个满额收益位」**同时**放宽；组合级上界同理，导致 `comboBounds` 普遍高于 top5 阈值、`comboPruned = 0`，几乎全部 2.1M 上下文都要建桶/跑 DP，且每个上下文还要枚举 providerOptions（3 个 provider → q=0..3）与 2 个 partyState。
- 实测该场景修复前单分片 247.1s、评估数 1,964,646、comboPruned=0、contextPruned=159,366；top5 为 `11922, 11920, 11890, 11890, 11846`。

### 14.2 修复方案

- 15 绊来自三类成员：必选成员（`mandatoryRadiators`）、可选的非收益 provider（`availableProviderRadiators`，按从者去重）、可选的 15 绊可升级收益者（`availableEarnerRadiators`）。
- 对 provider 数量 `q = 0..min(remSlots, availableProviderRadiators)` 枚举：
  - 收益位 `slots(q) = remSlots - q`（provider 占位必须扣掉收益位）；
  - 辐射提供者数上界 `P(q) = mandatoryRadiators + q + min(slots(q), availableEarnerRadiators)`；
  - 该 q 的位次倍率松弛与预算松弛都用 `P(q)` 计算，最终上界取所有 q 的最大值。
- 预算松弛中的「Cost=0 top + 预算 × 最大性价比」需要按每个 q 的 `P(q)` 分别维护最大性价比（候选扫描时对每个 q 更新 `ubDensityByQ[q]`）；候选 top 百分比独立于 q/P，仍只需一次 top 维护。
- 组合级上界：`availableProviderRadiators` / `availableEarnerRadiators` 用全池（按从者去重）的保守计数；`mandatoryRadiators` 取必选指派/party provider/戴冠冠位可能出现的 15 绊人数上界（求和并封顶己方从者位）。
- 上界的安全性：对真实队伍实际使用的 q，`slots(q) ≥ 实际收益位`、`P(q) ≥ 实际 15 绊人数`，且预算/倍率/固定值等仍全部放宽，因此新上界仍严格 ≥ 该上下文任何可行方案的精确分；剪枝条件仍为严格小于阈值、等于保留。

### 14.3 修复后结果

- 默认柱子战 + 取消「只选可升级」（333 从者）单分片：计算 247.1s → **11.9s**（约 20.7x），评估 1,964,646 → **33,269**，`comboPruned` 0 → 20,819，`contextPruned` 159,366 → 1,313,549，top5 不变。
- 同场景 4 分片并行：**7.7s**（评估 44,783，4 个分片各约 7.4–7.5s）。
- 新增回归测试「上界剪枝：15 绊 provider 占位容量与柱子战玛修状态不误剪」：3 个非可升级 15 绊 provider（含玛修）+ 可升级收益者 + 柱子战 2 个 partyState，断言剪枝开/关 top5 签名一致且实际触发剪枝。全量测试 **112 项**通过。
- 重新评估（该场景下）剩余未进行优化项：
  - **容量感知上界**：已实施，且是本次 >60 秒问题的根因；不再是待办。
  - **共享全局 top5 阈值 / 自适应分片 / 动态批量调度**：修复后 4 分片 7.7s 已远低于 60 秒；分片各自阈值仍带来额外评估（44,783 vs 单分片 33,269），若要继续压缩多核墙钟时间，这是下一个有价值的项，但不是当前必需。
  - **礼装组合流式枚举 + 早剪枝**：准备阶段仍约 0.2–0.3s，组合数仍 64,212，非瓶颈；低必要性。
  - **Cost 组前缀最优 / 提取扫预算**：DP 已用前缀和 + 位图稀疏扫描，不适用；可忽略。
  - **上下文 DP 结果缓存**：桶缓存命中率仅 4.9%–8.8% 且净负收益；DP 结果键维度更多，不建议。
  - **效果等价类合并**：默认池 CE 效果基本互异，低必要性。

## 15. 实施记录（2026-12-17）：共享全局 top5 阈值 + 自适应分片

### 15.1 实现要点

- **批次编码**：新增 `encodePreparedForBatches(prepared, batchSize)`：与分片编码共用 CE 去重池，按批次切分组合，并携带 `comboCount`/`workEstimate` 与每批 `comboBounds`（若准备阶段已排序）。小任务（`workEstimate < 80,000`，估算量 = 组合数 × 助战组合数 × partyState 数 × 必选指派数）自动合并成单批。
- **准备阶段全局排序**：任务较大且开启剪枝时，准备 Worker 调用 `sortPreparedCombosByBound`（复用 `buildUpperBoundSetup` 与 `computeContextUpperBound`）一次性计算全部组合的乐观上界，按上界降序排列并写入 `comboBounds`；批次按此顺序派发，高潜力组合优先执行，全局阈值更快收紧。Worker 端收到预计算上界后跳过重复的组合级上界计算与排序。
- **页面协调器**（`teamBondPlanner.js`）：
  - 准备 Worker 返回 `{base, batches}`；页面只创建 `desiredWorkers` 个常驻 DP Worker（自适应：`workEstimate < 80,000` 用 1 个；`< 200,000` 最多 2 个；更大用 `hardwareConcurrency`，且不超过批次数）。
  - 每个 DP Worker 只 `init` 一次（保存 `base`），页面按空闲槽位派发下一批 `{action:'calculateBatch', shardCombos, initialThreshold}`。
  - 页面维护全局 top5（按 Worker 精确分 `totalScore`、按 `signature` 去重），每批完成合并指标与结果、更新全局阈值并派发给后续批次；全局不足 5 个不同方案时不下发阈值。
  - 最终仍按 signature 合并；只对 Worker 分数最高的 20 个候选做页面精确分重算再取 top5，避免批次多时重复重算过多队伍。
- **Worker 会话**：`self.onmessage` 新增 `init` 与 `calculateBatch`；`calculateBatch` 把 `initialThreshold` 与批次 `shardCombos` 合并进常驻 base（`_sessionBase`），同一会话内复用 `buildUpperBoundSetup` 结果与 DP 缓冲（`solveSetupCache` / `solveBufferCache` WeakMap，按维度校验）。`solvePrepared` 的 `currentThreshold()` 取「本地 top5 第 5 名」与「页面下发全局阈值」较大者；剪枝条件仍严格小于、等于保留。
- **正确性**：页面下发的阈值来自已找到的真实方案，任何时刻都不高于最终全局第 5 名，因此被剪掉的上下文不可能进入最终 top5；批次间阈值更新不影响已返回结果。

### 15.2 验证与结果

- 新增测试：
  1. 「批次编码与共享全局阈值：逐批协调结果与单次求解一致」——验证批次编码覆盖全部组合，逐批模拟页面阈值协调后的 top5 与单次求解、关闭剪枝求解完全一致。
  2. `test/workerProtocol.test.mjs`——通过 Node Worker + 模拟 `self` 验证真实 Worker 的 `prepare(batchSize) → init → calculateBatch` 协议、`batchId` 回传、结果与直接调用一致，以及下发超高阈值时全部剪掉且 `evaluationCount=0`。
  3. 浏览器实测普通模式：完成 5 个方案，`__scoreMismatch=null`，日志显示「1 个 Worker / 1 批」、评估 107 次，与单分片基准一致。
- 全量 `node --test "test/**/*.test.mjs"`：**114 项**全部通过。
- 基准（Node worker_threads，4 核测试机；`calcMs` 包含准备排序/批次调度，计时存在波动）：

| 场景 | 旧静态 4 分片 | 新批次协调（自适应） | 评估数变化 |
|---|---|---|---|
| 普通默认 | 约 0.6–0.7s，评估 243 | 1 Worker / 1 批，约 0.3–0.45s，评估 107 | 243 → 107 |
| 戴冠默认 | 约 0.18–0.2s，评估 300 | 1 Worker / 1 批，约 0.12s，评估 165 | 300 → 165 |
| 柱子战默认（单分片基准 30,542） | 约 4.5–6.1s，评估 40,251 | 4 Worker，批次 512，约 4.2–4.8s（含排序约 0.2–0.5s），评估约 33.8k–35.6k | 降约 12%–16% |
| 柱子战 + 取消只选可升级（单分片基准 33,269） | 约 8.1–8.5s，评估 44,783 | 4 Worker，批次 512，约 7.7–8.5s（含排序约 0.3s），评估约 38.3k | 降约 15% |

说明：共享阈值把各分批/分片的评估数明显拉近单分片上限，但墙钟收益受准备阶段全局排序（0.2–0.5s 串行）与批次协调开销影响，实测为小幅改善；自适应分片在普通/戴冠等小任务上避免了多 Worker 启动与重复固定开销，收益更直接。top5 三模式与旧结果一致。
