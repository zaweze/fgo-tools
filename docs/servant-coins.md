# 从者币数据与规则

> 关联实现：[servantCoins.js](../server/servantCoins.js)、[servantProfiles.js](../server/servantProfiles.js)。
> 规则来源：FGO 官方公告（[日服](https://news.fate-go.jp/info/servant_coin/)、[美服](https://webview.fate-go.us/iframe/2022/0522_servant_coin/)）、
> 从者主数据（`nice_servants_full.json` 的 `coin` / `appendPassive.unlockMaterials`）、
> chaldea 的从者币逻辑；巡灵之叶商店来自 Atlas Academy `/nice/{region}/shop/search?type=revivalItem`。

## 1. 获取规则

### 1.1 召唤获得（每宝 / 每抽到一只）

官方表（圣晶石/剧情/常驻/友情点召唤）：

| 召唤类型 | 5★ | 4★ | 3★ | 2★ | 1★ |
| --- | --- | --- | --- | --- | --- |
| 圣晶石召唤・限定从者 | 90 | 50 | 30 | - | - |
| 剧情召唤从者 | 90 | 50 | 30 | - | - |
| 常驻（石抽） | 90 | 30 | 15 | - | - |
| 友情点召唤（常驻） | - | 30 | 15 | 6 | 2 |

注意：

- 「每获得 1 宝」按**获得一只从者**计算，第一只也发放；累计召唤币 = 获得只数 × 该从者的单只数量。
- 活动赠送、主线物语、稀有魔力棱镜兑换开放权、巡灵之叶等**非召唤**方式加入的限定从者不发放召唤币，主数据可能为 `0`。
- 存在特殊值：0★ 安哥拉曼纽为 50，部分 1★（如织田信胜、玛丽·安宁）为 15。
- **实现以从者主数据 `coin.summonNum` 为准**（已合并到 `consolidated_servants*.json` 的 `coin.summonNum`），不要只用稀有度推算。
- 用户数据只保留当前 NP 等级；NP5 后的额外副本、已售出从者无法从当前数据反推。若需要「已获得的召唤币总额」，可以按当前 NP 估算，但不能保证等于历史全部抽卡所得。

### 1.2 羁绊等级提升（1~15 级）

九周年后当前版本（2024-08-28 改修后）：

| 羁绊等级 | 普通从者 | 玛修 |
| --- | --- | --- |
| 1 | 5 | 10 |
| 2 | 5 | 10 |
| 3 | 5 | 20 |
| 4 | 5 | 20 |
| 5 | 5 | 30 |
| 6 | 5 | 30 |
| 7 | 20 | 40 |
| 8 | 20 | 40 |
| 9 | 20 | 40 |
| 10 | 40 | 60 |
| 11 | 50 | 60 |
| 12 | 60 | 60 |
| 13 | 60 | 60 |
| 14 | 60 | 60 |
| 15 | 60 | 60 |
| **合计** | **420** | **600** |

- 玛修另有玛修任务奖励 **300** 枚从者币（不包含在上表的 600 中）。
- 九周年前旧版普通从者：1~6 级 5/级，7~9 级 10/级，10~15 级 20/级，合计 180。仅作历史参考。
- 当前实现：`getBondCoinRewards(svtId)` / `getBondCoinTotal(svtId, rank)`，玛修 ID 为 `800100`。

### 1.3 追加技能解锁

- 每个追加技能槽（`unlockNums` 100~104，最多 5 个）解锁固定消耗 **120 枚**从者币。
- 5 个槽全部解锁共 600 枚。解锁后提升技能等级消耗的是技能强化素材与 QP，不再消耗从者币。

### 1.4 圣杯转临（100 级以后）

- 等级上限达到 100 后，每再提升 2 级上限（最高 120）消耗：**30 枚从者币 + 1 个圣杯 + QP**。
- 100 级及以前（包括 90→100）不消耗从者币。
- 100→120 共 10 次，合计 300 枚从者币。
- 当前实现：`getGrailCoinSpent(levelCap)`，用当前等级上限换算已花费的从者币：`max(0, floor((levelCap - 100) / 2)) * 30`。

### 1.5 巡灵之叶商店兑换

- 商店类型：`revivalItem`（游戏内「巡灵之叶兑换」），货币为道具 `巡灵之叶`（`itemId = 48`）。
- 当前 CN/JP 数据里从者币条目：每位活动从者 **48 次 × 每次 10 枚 = 480 枚**，每次消耗 50 片巡灵之叶（个别从者如所罗门为 100 片）。
- 解锁条件：`svtGet`，需要该从者已正式加入（`userSvtCollection.status = '2'`）。
- 商店数据由全量数据更新写入 `data/revival_shops.json`（CN）与 `data/revival_shops_jp.json`（JP），接口路径配置在 `config.api.endpoints.revivalShops` / `revivalShopsJp`。

## 2. 用户数据来源

`data/toplogin.json` 的 `cache.replaced`：

| 数据 | 用途 |
| --- | --- |
| `userSvt` / `userSvtStorage` | 当前等级 `lv`、宝具等级 `treasureDeviceLv1`、再临 `limitCount`、圣杯数 `exceedCount` |
| `userSvtCoin` | 每个从者当前持有的从者币 `num`（`svtId` 对应） |
| `userSvtCollection` | 是否持有 `status`（`2`=已持有）、羁绊等级 `friendshipRank` |
| `userSvtAppendPassiveSkill` | 已解锁追加技能 `unlockNums`（100~104） |
| `userShop` | 商店购买次数 `num`（`shopId` 对应） |
| `userItem` | 道具余额；`itemId = 48` 为巡灵之叶 |

> 注意：`marked_friendship.json` 中的「标记升满 / 按场次增加羁绊 / 羁绊突破」是图鉴与组队规划用的本地进度模拟，
> **不参与从者币计算**。`bondRank` 始终取游戏内实际羁绊等级，避免把标记后尚未实际获得的羁绊币错误地排除或重复计入。

## 3. 已保存的数据结构

### 3.1 从者主数据（`data/consolidated_servants*.json`）

每个从者增加 `coin` 对象：

- `coin.itemId`：该从者的专属从者币道具 ID。
- `coin.summonNum`：抽到这只从者时每宝获得的从者币数量（含活动赠送等特殊值）。

### 3.2 从者个人档案（`profile`，`/api/servants` 返回）

在原有 `level / levelCap / np / skills / appends` 基础上增加：

- `coins`：该从者当前持有的从者币数量。
- `limitCount`：再临阶段（0~4）。
- `exceedCount`：已使用圣杯次数（超过等级 100 后用于换算圣杯转临消耗）。

### 3.3 `/api/servant-coins`（`?server=CN|JP`）

返回 `{rules, user}`：

- `rules`：`summonCoins`、`bondCoins`（`standard` / `mash` / `legacyStandard`）、`mashMissionCoins`、`mashSvtId`、`maxBondLevel`、`maxAppendSkills`、`maxLevelCap`、`appendUnlockCoinCost`、`grailCoinCost`、`grailCoinMinLevel`、`leafItemId`、`revivalShopType`。
- `user.leafBalance`：持有的巡灵之叶数量。
- `user.totalCoins`：`userSvtCoin` 中的从者币总数。
- `user.coinBalances`：`svtId -> 当前从者币余额` 映射。
- `user.servants[svtId]`：单个从者的 `owned`、`coinItemId`、`summonNum`、`coinBalance`、`level`、`levelCap`、`np`、`limitCount`、`exceedCount`、`bondRank`、`bondCoinsEarned`、`appendUnlocked`、`appendUnlockedNums`、`appendCoinSpent`、`grailCoinSpent`、`mashMissionCoins`、`revivalShop`。
- `user.revivalShop`：
  - `entries`：每个从者币兑换条目的商店 ID、从者 ID、价格、每次数量、上限、已购次数、剩余次数、剩余币数、解锁/开放/可兑换状态。
  - `bySvt`：按从者汇总的商店条目与剩余币数。
  - `totals`：`entries`、`unlockedEntries`、`exchangeableEntries`、`remainingCoins`、`remainingLeafCost`、`allRemainingCoins`、`allRemainingLeafCost`、`leafBalance`、`affordableCoins`、`affordableLeafCost`、`leafRemainingAfterAffordable`。

## 4. 代码接口（`server/servantCoins.js`）

- 常量：`BOND_COIN_REWARDS`、`BOND_COIN_REWARDS_MASH`、`BOND_COIN_REWARDS_LEGACY`、`APPEND_UNLOCK_COIN_COST`、`GRAIL_COIN_COST`、`MASH_MISSION_COINS`、`LEAF_ITEM_ID`。
- `getBondCoinRewards(svtId)`：返回该从者 1~15 级每级羁绊币数组（玛修自动使用专用表）。
- `getBondCoinTotal(svtId, rank)`：截至当前羁绊等级的累计羁绊币（不含玛修任务奖励）。
- `getAppendCoinCost(unlockedCount)`：已解锁追加技能的从者币消耗。
- `getGrailCoinSpent(levelCap)`：100 级以上圣杯转临已消耗的从者币。
- `buildRevivalShopState({shops, servants, userShop, ownedSvtIds, leafBalance})`：计算巡灵商店剩余从者币、解锁条件、叶子可换数量。
- `buildCoinState({replaced, servants, revivalShops})`：生成 `/api/servant-coins` 的完整结构。
