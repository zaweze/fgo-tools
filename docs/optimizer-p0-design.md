# 最优牵绊计算：P0 + P2-9 设计

> 状态：P0 + P2-9 已实施；此后求解器已演进为「准备 Worker + 统一 Cost 桶背包 DP」，本文早期的 Cost 骨架/桶内计数方案已由 §6、§13 的当前实现取代。已知近似与待办见 [TODO.md](../TODO.md)。
> 范围：P0-1 形态分离、P0-2 选人精确化、P0-3 baseBond/Direct、P0-4 活动加成三类、P2-9 效果矩阵预计算
> 参考：同类羁绊计算工具（仅借鉴思路，不拷贝代码；本项目为 MIT）

## 0. 决策摘要

| 编号 | 决策 | 理由 |
|---|---|---|
| D1 | 形态（再临/灵衣）由**服务端生成**并写入 `consolidated_servants.json` 的 `forms` 字段，前端只读 | 形态需要 `overwriteCost` 与 basic 数据的 `costume.id` 映射，前端拿不到完整信息 |
| D2 | 计算统一改为**羁绊点数**（`baseBond` + 取整），页面与 Worker 共用 `modules/teamBondScore.js` | 现状是"无量纲乘数"，无法表达 +50 固定值；两套公式已经出现漂移风险 |
| D3 | 选人最终采用**礼装组合枚举 + Cost 桶背包 DP**；后续进一步把约束/无约束路径合并为统一 DP（mandatory 选项集合） | 早期「Cost 骨架 + 桶内计数」难以表达必选/多 Cost 形态等约束；DP 状态 `(g, 已用收益位, 净 Cost, 冲突身份位)` 可统一处理（见 §6） |
| D4 | Worker 启动时构建 **trait CE × 形态** 的 percent/direct 矩阵，评估阶段只做加法 | 当前每次评估都跑字符串 `includes`，是 90 秒耗时的主因 |
| D5 | 活动加成拆 `self / party / multiplier` 三类；party 用事件级 provider 子集枚举 | 当前只建模了 self；CN 数据实测每个活动恰好 1 个 party provider，状态数很小 |
| D6 | 评分收口到 `modules/teamBondScore.js`；Worker 拆出 `prepareOptimization`/`solvePrepared`，回归测试落在 `test/optimizer.test.mjs` 等（未单独拆 `optimizerCore.js`） | 准备与 DP 阶段分离后共享同一份评分函数，并用暴力对照/分片/准备 Worker 编码测试验证 |

## 1. 目标与非目标

**目标**

1. 优化器按"形态"计算特性，不再把再临/灵衣特性取并集（消除系统性高估）。
2. 支持固定值羁绊（如英灵肖像 +50），评分口径页面与 Worker 完全一致。
3. 活动加成支持自身型、全队型、`calcType=multiplication` 三类，全部按加算百分点进同一乘区（见 §4.3）。
4. 单次默认配置求解耗时显著下降（采用多 Worker 分片；早期 1.5s 目标未达成，当前性能备注见 §9）。
5. 优化器有可回归的测试（暴力对照 + 不变量检查 + 性能预算）。

**非目标（本轮不做）**

- CN/JP 服务器切换（P1）。
- 16 绊"未满" provider（日服）——数据结构预留 `isFull`，CN 下恒为 true。
- 前排/助战加成的关卡化配置（P3-12）。

## 2. 改造前差距（历史，已解决）

P0 实施前优化器采用「特性并集 + 无量纲乘数 + Cost 骨架枚举 + 15 绊局部爬山 + 只看自身活动加成」；这些差距已由本设计与后续演化解决，当前实现见 §6 与 §13。早期版本的行号与骨架细节不再维护。

## 3. 数据模型：forms

### 3.1 字段

在 `consolidated_servants.json` 的每个从者上新增：

```jsonc
{
  "id": 306000,
  "cost": 12,
  "forms": [
    { "k": "asc0",       "n": "第一阶段", "c": 12, "t": ["genderFemale", "classLancer", "..."] },
    { "k": "asc3",       "n": "第三阶段", "c": 12, "t": ["genderFemale", "classLancer", "alignmentEvil", "..."] },
    { "k": "cos:301330", "n": "穿刺兔女郎", "c": 12, "t": ["genderFemale", "classLancer", "..."] }
  ]
}
```

- `k` 形态键（`asc<代表状态>`、`cos:<collectionId>`），`n` 展示名（`第一阶段/第二阶段/第三阶段` 或灵衣名），`c` Cost，`t` 该形态的**完整**特性名数组。
- 同一形态的 `t` 已包含基础特性与常驻 `traitAdd`，可直接用于礼装匹配。
- 没有新形态的从者只有一条 `asc0`，`forms` 开销可忽略。

### 3.2 战斗形象分组（为什么只有三段）

游戏里灵基再临可以升 4 次（5★ 等级上限 50→60→70→80→90），但**真正换战斗形象只有 3 套**：状态 `0`、`1&2`、`3&4`。礼装特性跟着战斗形象走，所以按三套形象建形态、而不是按再临次数：

- 数据里 `ascensionAdd.individuality.ascension` 的 `key4` 恒等于 `key3`（309/309），`key1` 与 `key2` 的有效特性也恒相同（0 例外）；
- 名称直接用「第一阶段 / 第二阶段 / 第三阶段」，避免「再临4 其实是第三套形象」的歧义；
- 每套形象以组内第一个有数据的再临状态为代表；当前数据里同组内部特性完全一致，所以代表状态与组内其他状态等价；
- 三套形象若特性/Cost 完全相同（如只有最后一段变化），后面的会被去重掉，只留前面那条。

### 3.3 生成规则（服务端，`generateConsolidatedData` 内）

```text
base   = basic.traits.names
always = full.traitAdd 中 eventId===0 且未过期项的 trait 名
attrMap = {sky:attributeSky, earth:attributeEarth, human:attributeHuman, star:attributeStar, beast:attributeBeast}

for (states, name) in [([0],"第一阶段"), ([1,2],"第二阶段"), ([3,4],"第三阶段")]:
    rep    = 组内第一个在 ascension/attribute/overwriteCost 里有数据的 key，否则取组内第一个 key
    traits = union(base, always, ascension[rep].names)
    cost   = overwriteCost.ascension[rep] ?? full.cost
    traits = applyAttrOverride(traits, attribute.ascension[rep])
    push {k:"asc"+rep, n:name, c:cost, t:traits}

for costumeKey in individuality.costume:
    traits = union(base, always, costume[costumeKey].names)
    costumeId = basic.costume[costumeKey].id       # 关键：只有 basic 数据带 id
    cost   = overwriteCost.costume[costumeId] ?? full.cost
    traits = applyAttrOverride(traits, attribute.costume[costumeKey])
    push {k:"cos:"+costumeKey, n: basic.costume[costumeKey].shortName || "灵衣", c:cost, t:traits}

dedupe by (cost, sorted traits)，保留先出现的（再临优先于灵衣）
```

要点：

- `attribute` 覆盖必须做：玛修灵衣 800190 的特性表仍写着 `attributeEarth`，但 `ascensionAdd.attribute.costume["800190"]="human"`，正确结果是 `attributeHuman`。
- `overwriteCost.costume` 的键是 **costume.id**（玛修是 17/19），必须经 basic 的 `costume[key].id` 映射；nice 数据里没有 `profile.costume`。
- `ascension` 的 key `"4"` 在实测中与 `"3"` 相同，忽略后再 dedupe 即可。
- 过期判断在服务端做（`traitAdd.endedAt < now` 丢弃），数据每 12 小时刷新，时效足够。

### 3.4 实测规模（P0 当时的 CN 数据快照）

| 指标 | 数值 |
|---|---|
| nice 从者 | 461 |
| 形态总数 | 562（平均 1.22/人） |
| 形态 Cost 分布 | 0:9、3:14、4:17、7:56、12:209、16:257 |
| 序列化体积 | ≈ 177KB（未压缩），gzip 后约 20KB |

结论：体积可接受，Cost 档与现有阶梯一致；动态生成阶梯仍然要做（防未来新增）。

### 3.5 兼容与回退

- 前端统一走 `getServantForms(servant)`：有 `forms` 用 `forms`，否则回退为单形态 `{k:"default", c:servant.cost, t:servant._cachedTraits}`。
- 数据未更新时（旧 consolidated）优化器仍可运行，只是退化为当前行为；启动日志提示"forms 缺失，按单形态计算"。

## 4. 评分规范（唯一口径）

新建 `public/modules/teamBondScore.js`，页面与 Worker 都只能通过它算分。

### 4.1 公式

对队伍中每个"能吃羁绊"的己方从者：

```text
percent_s = Σ 礼装百分比 + 活动自身型 + 活动全队型 + 活动乘区换算   # 单位：百分点；活动与礼装同一乘区，全部加算
direct_s  = Σ 礼装固定值                                         # 单位：羁绊点
base      = baseBond                                            # 关卡基础羁绊，整数
P15       = 队内达到 15 绊的己方成员数（每个提供者让每名收益者 +25%，15 绊可升级者自身也享受自己这份）

points_base_s = base + floor(base × percent_s / 100) + floor(base × 25 × P15 / 100)
points_s      = points_base_s × rowMult(该从者所在位置) + direct_s
total         = Σ points_s
```

- 固定值 `direct_s`（英灵肖像 +50）在**位次倍率之后**结算，不会被前排 `1.2` / 助战 `+0.04` 放大（游戏实测口径）；15 绊项仍属于百分比乘区，先并入 `points_base_s` 再乘倍率，且单独取整，不并入 `percent_s`。
- `rowMult`：沿用现有模型，前排 `1.2`、后排 `1.0`，助战在前排时全队 `+0.04`。目前仍直接使用现有常量（尚未做成关卡预设的注入参数，见 TODO P3）。
- 助战不产生 `points`；15 绊待开放/16 绊 MAX 成员不赚羁绊、仅作为 provider；16 绊上限开放后 15 绊可升级成员既赚羁绊也享受自己的 +25%（游戏实测口径），16 绊 MAX 仍只提供辐射。

### 4.2 单位与取整约定

- 所有百分比在内部一律用"百分点"（20 表示 +20%），不再混用 0.2。
- `baseBond` 默认 `DEFAULT_BASE_BOND = 1000`（`constants.js`），UI 可改；纯百分比礼装下排名与取值无关，只有固定值礼装会受影响。
- 取整只在 `points_s` 里做一次；队内汇总用浮点（`rowMult` 是浮点），展示时四舍五入。

### 4.3 活动三类

| 类型 | 数据来源 | 生效方式 |
|---|---|---|
| 自身（self） | `nice_events_full.json` 的 `campaigns[target=questFriendship/friendship]` 且 `targetIds` 命中 | 直接加进该从者的 `percent_s` |
| 全队（party） | 从者 `extraPassive` 中 `funcType=servantFriendshipUp` 且 `funcTargetType=ptFull` | 该从者入队时，给**全体收益者**加 `RateCount/10` 百分点 |
| 乘区（multiplier） | campaign `calcType=multiplication`（CN 实测 value=1300） | 换算成百分点后**加进** `percent_s`，与特性礼装同一乘区：`(value/1000 - 1) × 100`（1300 → +30）。已实测确认是加算：两个 ×1.2 叠加是 +40，不是 ×1.44 |

实测：CN 数据 35 个活动带 party provider，每个活动恰好 1 人。因此 provider 子集枚举规模 = `2^(选中活动数)`，通常 ≤ 4。

### 4.4 显示换算

- 面板仍以"加成倍率 %"为主：`percentShown = (Σ points_base × rowMult / base / ΣrowMult - 1) × 100`（或直接展示 `total` 点数与等效百分比）。
- 固定值礼装（英灵肖像）不进百分比倍率：面板在倍率旁单独显示固定点数、总倍率栏追加 `+N点`，避免误以为没算。
- 新增一行"预计羁绊点数：N"（需 `baseBond`）。

### 4.5 搜索约束

面板可选约束通过 `payload.constraints` 传入 Worker：

```js
{
  requiredServantIds: ['800100'],                  // 必选从者
  excludedServantIds: ['200200'],                  // 排除从者
  formOverrides: {'800100': 'cos:800190'},         // 指定形态（form.k）
  ownCE:     {required: [{type:'universal', universalType:'chaldea_lunchtime'}], excluded: []},
  supportCE: {required: [], excluded: [{type:'universal', universalType:'chaldea_teatime'}]}
}
```

- 排除从者：`buildEntries` 直接不生成候选；指定形态：只保留该 `form.k`。
- 必选从者：进入统一 DP 的 mandatory 选项（支持该从者全部可用形态枚举），占用 Cost/槽位并从桶候选中排除同从者/互斥组；满绊/待开放必选从者仍占位（自身不产生收益）。
- 必选/排除礼装：排除项先出池、必选 key 从排除集合删除；礼装组合枚举时按 required 张数过滤；必选礼装豁免支配剪枝（助战必选时也关闭「午餐被午茶支配」剪枝）。
- 约束无法满足时返回 `constraintError`，面板弹出具体原因。

## 5. 效果预计算（P2-9 的最终实现：形态掩码 + 礼装速率向量）

原设计中的独立 `percent/direct` 矩阵没有直接落地；当前实现是：

- 准备阶段构建 `traitIndex`（本次己方/助战礼装池中特性礼装 trait → 下标）与 `rates`（百分点），并给每个从者形态条目写入 `entry.mask`（匹配的 trait 位图）与 `entry.maxRate`（匹配的 trait 礼装百分点总和）。
- 每个 DP 上下文只需对当前礼装组合算一份 `rateVector`（各 trait 已叠加百分点）、`universalPercent` 与 `direct`；从者基础分通过 `entry.mask` 位循环累加，不再逐次做字符串 `includes`。
- 通用礼装加成与固定值礼装在组合/助战上下文中直接相加；`maxRate` 用于静态排序（现已加入活动自身加成），`mask` 用于评估与筛选。

## 6. 求解器（当前实现）

> 本节已替换早期的「Cost 骨架 + 桶内计数」设计；阶段划分与当前代码一致。

### 6.1 准备 Worker 与 DP Worker

页面 `calculateOptimalBond()` 先启动 1 个准备 Worker：

- `action:'prepare'`：执行 `prepareOptimization(payload)`，只算一次共享预处理——约束解析、从者形态条目/特性掩码、礼装池过滤与支配链、助战礼装组合、礼装类型×张数 DFS 枚举、静态 Cost 桶、活动/party 状态、必选指派等。
- 结果经 `encodePreparedForTransfer(prepared, shardCount)` 压缩：礼装组合只传 CE 去重池 + 每分片 `Uint32Array` 下标/偏移，`ceCost/freePrefix` 由 DP Worker 按 CE Cost 重算；不再向每个 Worker 重复发从者池/礼装池/约束。
- 之后为每个分片启动 DP Worker，`action:'calculate'` 的 payload 只有 `{prepared: {...base, shardCombos: 该分片}}`，执行 `solvePrepared` → `runDPOptimize`。
- 页面合并各分片 top5（`planSignature` 去重）、用 `calculateTeamBondGain` 精确重算并按页面规则优化站位。

### 6.2 候选与分桶（当前）

- 普通/戴冠不做静态桶截断；柱子战每 Cost 桶保留 12 个形态（排序：可升级优先 → 15 绊 → `maxRate + 活动自身加成` → 冠位优先），且所有模式额外保留全部 15 绊从者，柱子战额外补回冠位候选。
- 每个 DP 上下文（礼装组合 × 助战组合 × partyState × 必选形态指派 × 冠位候选）按当前上下文计算每个形态的 `base`，同 Cost 取前 `当前上下文最大收益位数 = 己方从者位 − 必选数` 个候选；柱子战冠位保底另行追加；动态上限不再固定前 8。
- 15 绊不可升级从者只作为 provider 候选，不进收益桶；15 绊可升级者（16 绊上限开放后）作为收益候选并同时计入辐射提供者，自己也享受自己的 +25%；同一从者只取最便宜的 provider 形态。
- 同一从者同 Cost 多形态取当前上下文 `base` 最高者；互斥组在同一 Cost 桶内由 `groupPicks` 只留一个候选。

### 6.3 统一 DP

状态：`(g, 已用收益位, 净 Cost, 冲突身份位)` → 最大未加权点数和 `Σ(base + radiation)`。

- `g`：柱子战按队内冠位从者数量解锁的免费额外礼装位；`gAlloc` 层，普通/戴冠折叠为单层。
- `gStateMax` 受 `grandPoolIds.size` 与必选/provider 冠位占用上界约束；`budgetByG[g] = costLimit − (ceCost − freePrefix[min(ownExtraCESlots, gBase+g)]) − mandatoryCost − providerCost`。
- 必选从者（多形态指派）、戴冠冠位候选、活动 provider 进 `mandatory`，占用 Cost/槽位并作为常数收益者；无约束时退化为唯一空上下文，旧约束/无约束两条路径已合并为这一套。
- 冲突身份位只标记：同一从者存在多个 Cost 形态；互斥组成员跨多个 Cost 桶。带身份位的候选拆成单候选桶，使 DP 能跳过与已选冲突的高分候选；同 Cost 桶内互斥仍由 `groupPicks` 处理。
- **已知近似**：DP 目标仍是未加权和，位次倍率与 `direct` 在回溯后才由 `scoreTeamForSupportPos` 计入（见 TODO.md P0）。

### 6.4 provider

- 15 绊 provider：数量通常很少，按 `(数量 q, 冠位数, 互斥组集合)` 枚举可行子集并取最小 Cost；冠位 provider 会计入柱子战免费礼装位 `gBase`；provider 间互斥与 provider/已选从者互斥均纳入。`radiation = floor(base × 25 × (mandatoryFull + q) / 100)`。
- 活动全队型 provider：枚举 provider 子集（最多 4 个 / 16 状态上限，仍是已知近似），每个 provider 枚举所有不同 `(Cost, 特性集合)` 形态；目前仍只接受可升级形态（已知近似见 TODO.md）。
- 活动自身加成与特性礼装同口径进入 `entryBasePoints`，并纳入静态桶排序。

### 6.5 槽位锁定与倍率

- 每个 `supportPos` 的可用己方槽 = `activePositions` 去掉助战位（禁用/系统位本来不在 `activePositions`）。
- 被槽位锁定的从者按锁定槽位的倍率作为常数项计分，不参与按点数排序分配倍率；其余收益者按点数降序填入剩余可用槽位。
- 未固定助战位时，助战候选位按当前空闲槽灵活选择：优先原 `slot2`（前排）与 `slot3`（后排）；若被锁定/禁用/系统占用，则在对应排选最靠近的可用槽，尽量前后排各保留一个候选；只有某排被占满才去掉该排候选，全占满则没有候选。固定助战位只保留该位（需可用且未被锁定）。

### 6.6 结束与合并

- 戴冠战：按 `grandCandidates × 该从者全部可用形态` 逐个 `runDPOptimize(grandEntry)` 合并 top5；普通/柱子战直接调用一次。
- `runDPOptimize` 内按 `supportPos` 保存当前上下文最优方案，再用 `buildTeamPlan` 生成队伍、`calculateTeamBondGain` 精确计分、`insertTopResult` 保留 top5；Worker 返回 `{topResults, evaluationCount, dupSkipped, cePruned}`（或 `constraintError`）。
- `runDPOptimize` 内按 `supportPos` 保存当前上下文最优方案，再用 `buildTeamPlan` 生成队伍、`calculateTeamBondGain` 精确计分、`insertTopResult` 保留 top5；Worker 返回 `{topResults, evaluationCount, dupSkipped, cePruned, crossPruned}`（或 `constraintError`）。`crossPruned` 是交叉剪枝（助战特性 A × 己方同 Cost 通用 B）跳过的「己方组合 × 助战组合」对数，与礼装支配剪枝分开统计。

## 7. 页面与接口

### 7.1 `baseBond` 输入

- `index.html` 组队面板新增输入框（数字，默认 1000，最小 1）。
- `bondMath.readUserOptions` 增加 `baseBond` 字段；`teamBondPlanner` 传入 payload。
- 该值只影响固定值礼装与取整，纯百分比场景下排序不变。

### 7.2 显示

- `updateTeamStats` 同时显示"加成倍率"和"预计羁绊点数"。
- 每个槽位的明细由 `teamBondScore` 返回：`ceilPercent`、`direct`、`radiation`、`rowMult`、`points`。
- 槽位显示所选形态名（`form.n`），便于用户理解为什么某特性生效。

### 7.3 Worker 消息

- 两阶段请求：页面先发 `{action:'prepare', payload, shardCount}` 给准备 Worker；收到准备结果后各 DP Worker 发 `{action:'calculate', payload:{prepared:{...base, shardCombos: 本分片}}}`。`payload` 字段以 `teamBondPlanner.js` 的 `basePayload` 为准（含 constraints、inactiveSlots、servantSlotLocks、ceSlotLocks、supportSlot、disableFriendSupport、partyProviders 等）。
- 响应：准备 Worker 返回 `{status:'prepared', data:{base, comboShards}}`（或 `constraintError`/`earlyResult`）；DP Worker 返回 `{status:'done', data:{topResults, evaluationCount, dupSkipped, cePruned, crossPruned}}`（或 `constraintError`）；进度为 `{status:'progress', data:{count}}`。
- `team[i]` 含 `formKey`/`formName`/`formCost`/`formMatters`/`ce`/`extraCE` 等，`totalScore` 为点数；顶层保留 `supportCEs`/`supportPos` 便于回显。

### 7.4 `event-detail` 增补（P0-4）

- `api.js` 在加载 nice 数据时构建 `eventPartyBonusIndex: eventId → {svtId: percent}`（复用 `extraPassive` 扫描逻辑，按 `funcTargetType === "ptFull"` 分流）。
- `/api/event-detail/:id` 返回新增字段 `partyBonus: [{svtId, value}]`。
- 前端把 `partyBonus` 存进 `window.currentEvents[i]`，组队面板的活动列表显示"全队 +X%"。

## 8. 测试与验收

### 8.1 单元测试

- 现有测试文件：`test/servantForms.test.mjs`、`test/teamBondScore.test.mjs`、`test/bondBonusRules.test.mjs`、`test/bondCEs.test.mjs`、`test/servantExclusion.test.mjs`、`test/utils.test.mjs`、`test/openBrowser.test.mjs`。
- `test/optimizer.test.mjs` 覆盖：小规模暴力枚举对照、必选/排除/指定形态、活动自身/party provider、15 绊 provider、戴冠战与柱子战、礼装支配剪枝、槽位锁定/禁用位、准备 Worker 编码与分片一致性、provider 形态/冠位选择、DP 身份冲突位等。
- 当前 `node --test "test/**/*.test.mjs"`（或 `npm test`）共 90 项全部通过。

### 8.2 性能基准

- 准备阶段只做一次共享预处理；DP 按礼装组合分片，分片数取 `hardwareConcurrency`（不再封顶 4）。`evaluationCount` 与浏览器 `__lastCalcMs` 作为回归基线。
- 默认数据下：普通约 4,458 个己方组合 × 11 个助战组合，戴冠（Saber）约 1,791 × 29，柱子战默认全特性约 65,398 × 56（该规模可能触发页面 60s 超时，见 TODO.md）。
- 早期「Cost 骨架 + 桶内 top7」的性能数字与验收目标已不适用。

### 8.3 验收清单

1. 形态：同一礼装组合下，带灵衣特性的从者只在对应形态获得加成；`window.__scoreMismatch` 为空。
2. 固定值：设置 baseBond=1000 时，+50 礼装每人生效 50 点；baseBond 变化时最优队伍可能变化（符合预期）。
3. 活动：全队型 provider 入队才生效；未入队时总分下降。
4. 性能以浏览器实测为准，已知性能项见 TODO.md。
5. 测试全绿（`node --test "test/**/*.test.mjs"`）。

## 9. 复杂度与性能备注

- 礼装组合枚举成本由礼装类型/张数上限决定（当前默认数据下柱子战全特性约 65k 组合）；准备 Worker 只承担一次枚举与剪枝。
- DP Worker 的上下文数 = 本分片组合数 × 助战组合数 × partyStates × requiredAssignments × 冠位候选（戴冠）；每个上下文内是 `(g × 收益位 × 净 Cost × 冲突身份位)` 的 Cost 桶背包 DP。
- 早期设计的 90s→5.4s 等数字来自「Cost 骨架」实现，已不代表当前版本；当前以 `evaluationCount`/浏览器耗时日志为准。

## 10. 实施顺序

P0 最初按「数据层 → 评分层 → 求解器 → 活动」四步落地；此后求解器又经历了统一 DP、准备 Worker、静态/动态候选与 provider 选择修正。原分步计划不再作为当前设计依据，历史见 git 记录与 §13。

## 11. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| `forms` 让 `/api/servants` 变大（+~177KB） | 首屏稍慢 | 实测 gzip 后 ~20KB；必要时只对组队面板请求 forms |
| 评分从乘数改点数 | 显示数值变化，用户困惑 | 保留"加成倍率"主显示，点数作为辅助；默认 baseBond 固定，纯百分比场景排序不变 |
| 统一 DP / 冲突身份位实现错误 | 结果不再最优或漏解 | 暴力对照测试、准备 Worker 编码/分片一致性测试、provider/锁位/身份位回归用例 |
| provider 状态数爆炸 | 耗时不可控 | 仍限制 4 个 provider / 16 状态；已知近似记录在 TODO.md |

## 12. 开放问题

1. `baseBond` 默认值用 1000 是否合适？是否需要按关卡预设（白纸化地球/活动 Free 本）？
2. 前排/助战加成是否要保留为默认模型？（参考项目认为随关卡变化而忽略；本轮保留为固定常量）
3. 全队型活动 provider 在 provider 数 >4 或 provider 满绊/不可升级时如何处理（当前仍是已知近似，见 TODO.md）。

## 13. 实施记录（当前状态）

- **形态**：服务端生成 `forms`（当前数据约 459 从者 / 560 形态，随数据更新变化）；玛修灵衣 Cost 16 与 `attributeHuman` 覆盖已验证。
- **评分**：`teamBondScore` 统一页面与 Worker 口径；Worker 精确分与页面 `calculateTeamBondGain` 一致（测试覆盖）。
- **求解器**：效果匹配实现为「形态掩码 + 礼装组合速率向量」；选人最终为礼装组合枚举 + Cost 桶背包 DP，并演进为准备 Worker + 分片 DP Worker、约束/无约束统一 DP。早期「Cost 骨架 + 桶内计数」的耗时数字与设计目标已不适用。
- **provider**：15 绊 provider 按 `(数量, 冠位, 互斥组)` 全子集取最小 Cost；活动 provider 枚举不同 `(Cost, 特性集合)` 形态并做子集状态（最多 4 个 / 16 状态上限与只接受可升级形态仍是已知近似，见 TODO.md）。
- **槽位与倍率**：禁用/系统位与助战位从倍率中排除；锁定从者按固定槽位倍率作为常数项；未固定助战位时在空闲槽中尽量保留前排、后排各一个候选（优先 slot2/slot3，被占则取该排最近空闲槽）。
- **测试**：`node --test "test/**/*.test.mjs"` 当前 90 项全通过（含暴力对照、分片一致性、准备 Worker 编码、戴冠/柱子战、provider/锁位/身份位，以及 16 绊上限/15 绊待开放/16 绊 MAX 用例）。
- **已知近似**：DP 目标仍是未加权 `Σ(base+radiation)`，位次倍率与 `direct` 未进入 DP 转移；活动 provider 仍有 4 个/16 状态与可升级限制；柱子战静态桶仍保留每 Cost 12 个形态（普通/戴冠已取消截断，所有模式保留 15 绊从者，柱子战保留冠位保底）。完整清单与后续方案见 [TODO.md](../TODO.md)。
