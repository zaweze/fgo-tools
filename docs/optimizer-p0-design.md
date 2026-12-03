# 最优牵绊计算：P0 + P2-9 设计

> 状态：已实施（P0 + P2-9）。实施记录与偏差见文末「13. 实施记录」
> 范围：P0-1 形态分离、P0-2 选人精确化、P0-3 baseBond/Direct、P0-4 活动加成三类、P2-9 效果矩阵预计算
> 参考：同类羁绊计算工具（仅借鉴思路，不拷贝代码；本项目为 MIT）

## 0. 决策摘要

| 编号 | 决策 | 理由 |
|---|---|---|
| D1 | 形态（再临/灵衣）由**服务端生成**并写入 `consolidated_servants.json` 的 `forms` 字段，前端只读 | 形态需要 `overwriteCost` 与 basic 数据的 `costume.id` 映射，前端拿不到完整信息 |
| D2 | 计算统一改为**羁绊点数**（`baseBond` + 取整），页面与 Worker 共用 `modules/teamBondScore.js` | 现状是"无量纲乘数"，无法表达 +50 固定值；两套公式已经出现漂移风险 |
| D3 | **不重写为背包 DP**；在现有 Cost 骨架枚举上做精确化（桶内 provider 计数 DP + 多形态/多 Cost 处理 + 动态 Cost 档） | 固定骨架后从者之间只通过"15 绊人数"和"全队活动 provider"耦合，这两项可精确枚举；改造量约为重写的 1/5，性能风险更低（论证见 §6.3） |
| D4 | Worker 启动时构建 **trait CE × 形态** 的 percent/direct 矩阵，评估阶段只做加法 | 当前每次评估都跑字符串 `includes`，是 90 秒耗时的主因 |
| D5 | 活动加成拆 `self / party / multiplier` 三类；party 用事件级 provider 子集枚举 | 当前只建模了 self；CN 数据实测每个活动恰好 1 个 party provider，状态数很小 |
| D6 | 抽出纯函数 `modules/optimizerCore.js`（Worker 只做消息桥接），补黄金用例与暴力对照测试 | 优化器目前零测试，无法验证"改完还最优" |

## 1. 目标与非目标

**目标**

1. 优化器按"形态"计算特性，不再把再临/灵衣特性取并集（消除系统性高估）。
2. 支持固定值羁绊（如英灵肖像 +50），评分口径页面与 Worker 完全一致。
3. 活动加成支持自身型、全队型、`calcType=multiplication` 三类，全部按加算百分点进同一乘区（见 §4.3）。
4. 单次默认配置求解耗时显著下降（目标 ≤ 1.5s，见 §9）。
5. 优化器有可回归的测试（暴力对照 + 不变量检查 + 性能预算）。

**非目标（本轮不做）**

- 必选/排除从者与礼装、数量上限、CN/JP 切换（P1）。
- 16 绊"未满" provider（日服）——数据结构预留 `isFull`，CN 下恒为 true。
- 前排/助战加成的关卡化配置（P3-12，仅把现有常量收成注入参数）。
- 礼装表补齐（P1-6）。

## 2. 现状与差距（定位）

| 现状 | 位置 | 差距 |
|---|---|---|
| 特性并集：`traits + traitAdd + costume + ascension` 全量合并 | `public/modules/utils.js:46-139` | 只在某形态生效的特性被当成永久特性，加成虚高 |
| 每次评估调用 `matchesBondCETrait` 做字符串匹配 | `public/optimal-bond-worker.js:303-313` | 百万次评估 × 十几次 `includes`，是主要热点 |
| 评分是无量纲乘数 `(1 + CE + 0.25×15绊 + 活动) × 位次` | `worker:521-589`、`bondMath.js:691-760` | 无法表达固定值；两处公式各写一遍 |
| 15 绊用"换入工具人"单步爬山 | `worker:421-465` | 局部最优，缺少"provider 数量"这一维的精确比较 |
| 活动加成只看 `campaign.targetIds.includes(自身)` | `worker:318-343` | 全队型（`funcTargetType=ptFull`）与独立乘区缺失 |
| Cost 骨架只建 4、5 人两档，Cost 档硬编码 | `worker:164-167, 197-214` | 数据里还有 0/3/4/7/12/16 与形态 Cost，未来新增档位会漏解 |
| `servantCostGroupCache` 按"从者基础 Cost"分组 | `bondMath.js:262-280` | 形态 Cost 不同（玛修）时无法表达 |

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

### 3.4 实测规模（当前 CN 数据）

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
P15       = 队内已满 15 绊人数（仅提供加成，自身不计收益）

points_base_s = base + floor(base × percent_s / 100) + floor(base × 25 × P15 / 100)
points_s      = points_base_s × rowMult(该从者所在位置) + direct_s
total         = Σ points_s
```

- 固定值 `direct_s`（英灵肖像 +50）在**位次倍率之后**结算，不会被前排 `1.2` / 助战 `+0.04` 放大（游戏实测口径）；15 绊项仍属于百分比乘区，先并入 `points_base_s` 再乘倍率，且单独取整，不并入 `percent_s`。
- `rowMult`：沿用现有模型，前排 `1.2`、后排 `1.0`，助战在前排时全队 `+0.04`。作为**注入参数** `rowBonus` 传入，默认值取 `constants.js` 现有常量，便于 P3-12 改成关卡预设。
- 助战与 15 绊 provider 不产生 `points`。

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
- 必选从者：评估每个 Cost 骨架时先占位（选当前礼装组合下点数最高的可用形态），`remaining` 里没有对应 Cost 槽位则该骨架无解。必选从者即使满绊/待开放也必须占位（不产生收益），面板结算与 Worker 口径一致。
- 必选/排除礼装：排除项先出池；必选通用礼装排在桶首，保证「取前 u 张」的前缀一定包含它；组合生成后再按 key 过滤。助战必选时关闭「午餐被午茶支配」剪枝。
- 约束无法满足时返回 `constraintError`，面板弹出具体原因。

## 5. 效果矩阵预计算（P2-9）

### 5.1 结构

```js
// Worker 内，每次 calculate 消息构建一次
// 仅覆盖 trait CE；通用礼装（午餐/午茶/5%/2.5%）按数量解析式求和
matrix = {
  ceIndex: Map<ceKey, number>,          // ceKey = type + ':' + trait/universalType
  percent: Float32Array(nForms * nTraitCEs),
  direct:  Int32Array(nForms * nTraitCEs)
}
// 索引：formGlobalIdx * nTraitCEs + ceIdx
```

- `nForms` = 选中从者池的形态总数（默认全池 ≈ 562，筛选后更少）。
- `nTraitCEs` = 本次礼装池里的 trait CE 数（当前 10）。
- 内存：562 × 10 × 8B ≈ 45KB，可忽略。

### 5.2 构建

```js
for (form of allForms)
  for (ce of traitCEs)
    if (matchesBondCETrait(ce.trait, form.traits, form.className))
       percent[..] = ce.bonusRate * 100; direct[..] = ce.direct ?? 0;
```

- 构建成本 ≈ 562 × 10 次 `includes`（每次 ~17 个特性）≈ 1 万次比较，**<5ms**。
- 通用礼装的 percent 与从者无关：`ownLunch=10、ownBond5=5×张数、ownTea=5、supportTea=15、supportLunch=10`，在组合评估时直接相加，不进矩阵。
- 固定值通用礼装（英灵肖像 +50，Cost 5，最多 1 张）同样与从者无关：`direct` 作为组合级常量累加，排序时按 `direct / baseBond` 折算成等效百分比，避免被礼装前缀支配误剪。

### 5.3 使用

固定一个礼装组合后，对每个 (从者, 形态)：

```text
traitPercent = Σ matrix.percent[form][ce]      // 组合内 trait CE，≤5 次加法
traitDirect  = Σ matrix.direct[form][ce]
```

替代原来的 `getServantExtraBonus`（字符串匹配），评估阶段只剩数组读数与加法。

## 6. 求解器改造（P0-2）

### 6.1 输入契约

`optimize` 消息 `payload` 调整为：

```js
{
  costLimit, cePool, supportCEPool,
  servantPool,          // 扁平数组：每个从者带 forms；替代 servantCostGroupCacheArray
  mode, selectedClass, grandServants, currentEvents, userOptions,
  baseBond,             // 新增，默认 1000
  rowBonus,             // 新增 {front, back, supportFrontTeam}，默认 1.2/1.0/0.04
  partyProviderIds      // 可选：由页面按选中活动从 currentEvents 派生
}
```

- 移除页面侧 `buildServantCostGroupCache` 与 `servant.isUpgradable` 的副作用；`isUpgradable` 在 Worker 内用 `bondMath.isServantUpgradable` 计算（无 DOM 依赖）。
- `servantPool` 只传一次，不再按 Cost 桶重复从者对象。

### 6.2 候选与分组（Worker 内）

```text
byCost: Map<cost, Candidate[]>
Candidate = { svtId, formIdx, cost, upgradable, isProvider15 }

for each servant in servantPool:
  for each form:
    key = cost
    push { svtId, formIdx, cost }
```

- 同一从者在同一 Cost 下可能有多个形态（特性不同）：只保留"当前礼装组合下 points 最高"的形态（评估时按组合现算）。
- 同 Cost 桶内按 points 降序取前 `maxSlots+1` 个候选即可（最多选 5 人，超出部分不可能被选中），把桶大小从几百压到 ≤6。
- `servantPool` 中 `isUpgradable === false && friendshipRank === 15` 的从者只作为 provider 候选，不进收益候选。

### 6.3 为什么不需要重写为背包 DP（等价性论证）

固定以下四项后：**Cost 骨架**（每个己方槽位的 Cost 多重集）、**己方/助战礼装组合**、**助战位次**、**全局计数**（15 绊 provider 数 `P`、party provider 子集）：

1. 每个槽位的 Cost 已定，槽位之间对从者的选择**互不影响**；同一 Cost 桶内选谁都只影响该槽位收益。
2. 位次加成只有两档（前/后），且与从者无关；选定集合后按 points 降序分配前排即可（重排不等式，单调最优）。
3. 唯一的跨槽耦合是"全局计数"：`P` 决定每人的 `floor(base×25P/100)`，party 子集决定全局百分点。这两项在评估时被**枚举固定**。

因此在该固定条件下，**每桶取最高 points 的从者即为该骨架下的最优解**；外层再穷举所有骨架、礼装组合、位次、全局计数，得到的仍是全局最优。这与背包 DP 的解空间一致，但实现只需在现有 `evaluateFixedSetup` 内替换选人段（约 80 行），不必重写主循环与 DP 表。

> 何时才需要真正的 DP：P1 引入"必选/排除从者、任意 Cost、16 绊未满 provider"后，约束不再能用"Cost 多重集 + 桶"表达，届时应切到参考项目的 `dp[人数][Cost][provider状态]`。设计上把 `optimizerCore` 抽成纯模块，正是为这次切换留接口。

### 6.4 15 绊 provider（精确化）

现状：先按桶贪心选人，再"换入满级工具人"做单步爬山，可能停在局部最优。

新做法（固定骨架/礼装/位次后）：

```text
for P in 0..maxProviderSlots:
    # 每桶的槽数由骨架决定：bucketCount[c]
    # 桶内选项：用 k 个 provider（0..min(bucketCount[c], providerCount[c])），其余槽填收益者
    dpBucket[usedProviders] = 最大收益   # usedProviders 0..P
    对每个 Cost 桶做一次小 DP（桶数 ≤6，P ≤5）
    候选要求 Σused = P
    total = Σ 收益者 (points_base × 对应位次倍率 + direct)（provider 无收益）
    其中 points 已含 floor(base×25P/100)
```

- 桶内"填收益者"= 取该桶 points 最高的 `bucketCount[c]-k` 个（候选已按 points 排序）。
- provider 在同 Cost 下彼此等价，只需计数；不同 Cost 的 provider 通过桶 DP 分配。
- 复杂度：6 桶 × 6 状态 × 6 选项 ≈ 216 次比较/评估，可接受。

### 6.5 多 Cost 形态（目前仅玛修）

- 从者若在同一礼装组合下拥有多个不同 Cost 的形态（玛修：0 与 16），把它从普通桶中移除，枚举其选择：`跳过 / 形态A / 形态B …`（当前只有 3 种选择），与骨架的槽位匹配后作为强制项处理。
- 数据中只有 1 个这样的从者，组合数 ≤3；未来若增多，乘积上限设为 16，超出则退化为"只取收益最高的形态"。

### 6.6 全队活动 provider

- 页面从选中活动派生 provider 列表（`partyBonus` 非空的从者）。
- 在 Worker 外层枚举 provider 子集（`2^k`，`k` = 池内 provider 数；CN 实测每活动 1 人，通常 ≤4）：
  - 选中的 provider 作为"必选"从者，先从 `costLimit`/槽位数中扣除，再跑骨架枚举；
  - 其 party 百分比加进全局 `percent`，对全体收益者生效。
- 状态数 > 16 时打日志并只保留"加成最高 + 成本最低"的 4 个 provider 参与枚举（近似，UI 提示）。

### 6.7 动态 Cost 档与人数档

- `SERVANT_COST_LADDER` 改为从 `servantPool` 的形态 Cost 派生（去重升序），不再硬编码；0 档仅在池内存在 0 Cost 形态时加入。
- 人数档从 4–5 扩到 1–5（骨架缓存按需构建）；1–3 人通常在 Cost 56 下被支配，但保留以覆盖低 Cost 特殊配置。

### 6.8 主循环结构（改造后）

```text
buildEffectMatrix()
for partyState in providerSubsets:                 # 1..16
  adjust costLimit/slots (mandatory providers)
  for skeleton in costConfigs:                     # 人数 × Cost 多重集 × 礼装张数/分布
    for ownCEs in expandOwnCECombos(skeleton):
      for supportCEs in supportCombos:
        for supportPos in [front, back]:
          score = evaluateFixedSetup(...)          # 桶内 provider DP + 位次分配
          insertTopResult(score)
```

与现状的差异只在 `evaluateFixedSetup` 内部与两处枚举范围，主循环形状不变。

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

- 请求：见 §6.1。
- 响应：`team[i]` 增加 `formKey`、`points`；`totalScore` 改为点数；保留 `config`/`supportPos` 便于回显。

### 7.4 `event-detail` 增补（P0-4）

- `api.js` 在加载 nice 数据时构建 `eventPartyBonusIndex: eventId → {svtId: percent}`（复用 `extraPassive` 扫描逻辑，按 `funcTargetType === "ptFull"` 分流）。
- `/api/event-detail/:id` 返回新增字段 `partyBonus: [{svtId, value}]`。
- 前端把 `partyBonus` 存进 `window.currentEvents[i]`，组队面板的活动列表显示"全队 +X%"。

## 8. 测试与验收

### 8.1 单元测试

- `test/servantForms.test.mjs`
  - 只有基础特性 → 单形态。
  - 108 个有灵衣特性的从者 → 形态数 >1，且特性集合正确。
  - 玛修：形态 800190 带 `attributeHuman`、Cost 16；800130 无该属性覆盖。
  - ascension key `"4"` 被忽略；重复形态被 dedupe。
- `test/teamBondScore.test.mjs`
  - `points_base = base + floor(base×p/100) + floor(base×25P/100)`、`points = points_base × rowMult + direct` 的边界（p=0、P=0、direct=0、取整）。
  - `rowMult` 应用与助战前排 +0.04。
  - 活动三类换算（1300 → 30 百分点；RateCount 200 → 20）。
- `test/optimizerCore.test.mjs`
  - 小规模暴力对照：5 从者、3 礼装、Cost 20，枚举所有合法队伍（含形态）与核心结果比较。
  - 不变量：总 Cost ≤ 上限；队伍内从者不重复；分数与 `teamBondScore` 重算一致。

### 8.2 性能基准

- 固定 458 从者 + 10 张礼装的真实数据快照，默认配置（全特性、普通模式、Cost 56）：
  - 目标：单状态 ≤ 1.5s；provider 状态 4 个时 ≤ 6s。
  - 记录 `evaluationCount` 与耗时到 console，作为回归基线。
- 超过预算时先启用桶内候选裁剪（top 6）与礼装支配链，再考虑多 Worker。

### 8.3 验收清单

1. 形态：同一礼装组合下，带灵衣特性的从者只在对应形态获得加成；`window.__scoreMismatch` 为空。
2. 固定值：设置 baseBond=1000 时，+50 礼装每人生效 50 点；baseBond 变化时最优队伍可能变化（符合预期）。
3. 活动：全队型 provider 入队才生效；未入队时总分下降。
4. 性能达标。
5. 测试全绿（`npm test`）。

## 9. 复杂度与性能预算

| 阶段 | 现状 | 改造后估算 |
|---|---|---|
| 效果匹配 | 1.24M 评估 × ~5 从者 × ~10 CE 字符串匹配 ≈ 6200 万次 `includes` | 矩阵读数，约 1/10 以下 |
| 15 绊 | 每评估一次局部爬山（最多 5 轮） | 每评估 216 次比较（桶内 DP） |
| 活动 provider | 无 | 外层 ×2^k（典型 1–4） |
| 预计耗时 | ~90s（TODO.md 自述） | 单状态 ~1–1.5s，4 状态 ~4–6s |

> 若实测不达标，按顺序降级：① 桶内候选 top 6 → top 3；② 礼装支配链剪枝（参考项目 `BuildDominateMap`）；③ 多 Worker 分片；④ 迁移到 Node 后端（Go 参考项目的最慢用例 5.2s）。

## 10. 实施顺序（4 个可独立回滚的提交）

| # | 内容 | 涉及文件 | 验收 |
|---|---|---|---|
| 1 | 数据层：`forms` 生成 + 前端 `getServantForms` + 单测 | `server/downloadServantData.js`、`public/modules/servantForms.js`、`test/servantForms.test.mjs` | 旧数据可回退；形态数据正确 |
| 2 | 评分层：`teamBondScore.js` + `bondMath` 委托 + 页面显示/输入 | `public/modules/teamBondScore.js`、`bondMath.js`、`app.js`、`teamBondPlanner.js`、`index.html`、`constants.js` | 页面与 Worker 分数一致；单测覆盖公式 |
| 3 | 求解器：效果矩阵 + 形态化候选 + provider 计数 DP + 动态 Cost/人数档 | `optimal-bond-worker.js`（拆出 `optimizerCore.js`） | 暴力对照通过；性能达标 |
| 4 | 活动：party 索引 + API 字段 + Worker provider 枚举 | `server/routes/api.js`、`teamBondPlanner.js`、`optimizerCore.js` | provider 入队才生效；状态数上限保护 |

提交 1、2 不改变现有最优解（只改建模），便于独立验证；提交 3 才替换选人算法，可用"提交 2 的结果"做对照。

## 11. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| `forms` 让 `/api/servants` 变大（+~177KB） | 首屏稍慢 | 实测 gzip 后 ~20KB；必要时只对组队面板请求 forms |
| 评分从乘数改点数 | 显示数值变化，用户困惑 | 保留"加成倍率"主显示，点数作为辅助；默认 baseBond 固定，纯百分比场景排序不变 |
| 桶内 DP 实现错误 | 结果不再最优 | 暴力对照测试 + 与提交 2 的旧结果对照（差异需能解释） |
| provider 状态数爆炸 | 耗时不可控 | 上限 16，超出降级并提示；CN 实测每活动 1 人 |
| 形态 Cost 未来新增档位 | 骨架漏解 | 阶梯从数据派生，不再硬编码 |

## 12. 开放问题

1. `baseBond` 默认值用 1000 是否合适？是否需要按关卡预设（白纸化地球/活动 Free 本）？
2. 前排/助战加成是否要保留为默认模型？（参考项目认为随关卡变化而忽略；本轮保留为可注入参数）
3. 形态展示：槽位是否显示灵衣名？还是只在 tooltip 展示？
4. 全队型活动 provider 在 CN 当前只有 1 人/活动，是否需要支持"同一活动多 provider"的完整枚举（预留状态上限即可）？


## 13. 实施记录（与设计的偏差）

- **形态**：服务端生成，458 从者 / 559 形态；玛修灵衣 Cost 16 与 ttributeHuman 覆盖已验证。
- **评分**：	eamBondScore 落地；真实数据上 Worker 分数与页面 calculateTeamBondGain 完全一致（9680 vs 9680）。
- **求解器**：效果矩阵实现为「形态掩码 + 礼装组合速率向量」，替代逐次字符串匹配；默认配置实测约 90s → 约 5.4s（Node）。
- **provider**：15 绊用桶内计数枚举；全队型活动 provider 用子集枚举（最多 4 个 provider / 16 个状态）。
- **性能目标未达成**：设计目标 1.5s，实测约 5.4s。继续优化路径：多 Worker 分片、礼装支配链剪枝、进一步收紧桶内候选。
- **已知近似**：每个 Cost 桶按理论上限静态预筛 12 个形态、打分取前 7；provider 超过 4 个时只取前 4。
