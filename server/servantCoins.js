// 从者币规则与用户数据组装（纯函数，供 API / 后续页面共用）
// 规则来源：FGO 官方公告、从者主数据（nice_servants_full）、chaldea 的从者币逻辑；
// 用户数据来源：toplogin.cache.replaced（userSvt / userSvtCoin / userSvtCollection /
// userSvtAppendPassiveSkill / userShop / userItem）。
//
// 注意：抽取重复从者时每宝发放的从者币以主数据 coin.summonNum 为准（受稀有度、限定/常驻、
// 活动赠送等影响），不要只用稀有度表推算。

const {buildServantProfiles} = require('./servantProfiles');

const APPEND_UNLOCK_COIN_COST = 120;
const GRAIL_COIN_COST = 30;
const GRAIL_COIN_MIN_LEVEL = 100;
const MASH_SVT_ID = '800100';
const MASH_MISSION_COINS = 300;
const LEAF_ITEM_ID = '48';
const REVIVAL_SHOP_TYPE = 'revivalItem';

// 当前（九周年后）1~15 羁绊每级获得的从者币
const BOND_COIN_REWARDS = [5, 5, 5, 5, 5, 5, 20, 20, 20, 40, 50, 60, 60, 60, 60];
// 玛修专用（九周年后）；另可通过玛修任务获得 300 枚
const BOND_COIN_REWARDS_MASH = [10, 10, 20, 20, 30, 30, 40, 40, 40, 60, 60, 60, 60, 60, 60];
// 九周年前（2024-08-28 改修前）普通从者，仅作历史参考
const BOND_COIN_REWARDS_LEGACY = [5, 5, 5, 5, 5, 5, 10, 10, 10, 20, 20, 20, 20, 20, 20];

// 抽到一宝时的从者币（官方表；实际值以从者主数据 coin.summonNum 为准）
const SUMMON_COIN_TABLE = {
    limited: {5: 90, 4: 50, 3: 30},
    story: {5: 90, 4: 50, 3: 30},
    permanent: {5: 90, 4: 30, 3: 15},
    friendPoint: {4: 30, 3: 15, 2: 6, 1: 2}
};

const RULES = {
    summonCoins: SUMMON_COIN_TABLE,
    bondCoins: {
        standard: BOND_COIN_REWARDS,
        mash: BOND_COIN_REWARDS_MASH,
        legacyStandard: BOND_COIN_REWARDS_LEGACY
    },
    mashMissionCoins: MASH_MISSION_COINS,
    mashSvtId: MASH_SVT_ID,
    maxBondLevel: 15,
    maxAppendSkills: 5,
    maxLevelCap: 120,
    appendUnlockCoinCost: APPEND_UNLOCK_COIN_COST,
    grailCoinCost: GRAIL_COIN_COST,
    grailCoinMinLevel: GRAIL_COIN_MIN_LEVEL,
    leafItemId: LEAF_ITEM_ID,
    revivalShopType: REVIVAL_SHOP_TYPE
};

function toInt(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function isMashSvtId(svtId) {
    return String(svtId) === MASH_SVT_ID;
}

function getBondCoinRewards(svtId) {
    return (isMashSvtId(svtId) ? BOND_COIN_REWARDS_MASH : BOND_COIN_REWARDS).slice();
}

/**
 * 某从者达到指定羁绊等级时，从羁绊获得的从者币累计值（不包含玛修任务奖励）。
 * @param {string|number} svtId 从者 ID
 * @param {number|string} bondRank 当前羁绊等级（0~15）
 */
function getBondCoinTotal(svtId, bondRank) {
    const rank = Math.max(0, Math.min(15, toInt(bondRank) ?? 0));
    return getBondCoinRewards(svtId).slice(0, rank).reduce((sum, value) => sum + value, 0);
}

/** 已解锁 n 个追加技能消耗的从者币（每个 120） */
function getAppendCoinCost(unlockedCount) {
    return Math.max(0, toInt(unlockedCount) ?? 0) * APPEND_UNLOCK_COIN_COST;
}

/** 已用于 100 级后圣杯转临的从者币（每提升 2 级上限消耗 30） */
function getGrailCoinSpent(levelCap) {
    const cap = toInt(levelCap) ?? 0;
    if (cap <= GRAIL_COIN_MIN_LEVEL) return 0;
    return Math.floor((cap - GRAIL_COIN_MIN_LEVEL) / 2) * GRAIL_COIN_COST;
}

function normalizeServantList(servants) {
    if (servants instanceof Map) return [...servants.values()];
    if (Array.isArray(servants)) return servants;
    return Object.values(servants || {});
}

function buildCoinItemIndex(servants) {
    const map = new Map();
    for (const servant of normalizeServantList(servants)) {
        const coinItemId = servant?.coin?.itemId ?? servant?.coin?.item?.id;
        if (coinItemId != null) map.set(String(coinItemId), servant);
    }
    return map;
}

function buildOwnedSet(userSvtCollection) {
    const set = new Set();
    for (const rec of userSvtCollection || []) {
        if (String(rec.status ?? '') === '2') set.add(String(rec.svtId));
    }
    return set;
}

function buildShopPurchaseMap(userShop) {
    const map = new Map();
    if (userShop instanceof Map) {
        for (const [shopId, num] of userShop) map.set(String(shopId), toInt(num) ?? 0);
        return map;
    }
    for (const rec of Array.isArray(userShop) ? userShop : []) {
        map.set(String(rec.shopId), toInt(rec.num) ?? 0);
    }
    return map;
}

function areShopReleaseConditionsMet(shop, ownedSet) {
    for (const cond of shop.releaseConditions || []) {
        if (cond.condType === 'svtGet') {
            const values = (cond.condValues || []).map(String);
            if (values.length > 0 && !values.some(id => ownedSet.has(id))) return false;
        }
        // 其他条件当前数据中不存在；未建模前不阻挡兑换
    }
    return true;
}

function isShopOpenNow(shop, nowSeconds) {
    const openedAt = toInt(shop.openedAt) ?? 0;
    const closedAt = toInt(shop.closedAt) ?? 0;
    if (openedAt && openedAt > nowSeconds) return false;
    if (closedAt && nowSeconds >= closedAt) return false;
    return true;
}

function calculateAffordableShopCoins(entries, leafBalance) {
    let leaves = Math.max(0, toInt(leafBalance) ?? 0);
    let coins = 0;
    let leafCost = 0;
    // 每次兑换消耗的叶子 / 获得币，优先换最划算的
    const candidates = entries
        .filter(entry => entry.exchangeable && entry.remainingPurchases > 0 &&
            entry.setNum > 0 && entry.costPerPurchase > 0)
        .sort((a, b) => (a.costPerPurchase / a.setNum) - (b.costPerPurchase / b.setNum) ||
            a.costPerPurchase - b.costPerPurchase);
    for (const entry of candidates) {
        const count = Math.min(entry.remainingPurchases, Math.floor(leaves / entry.costPerPurchase));
        if (count <= 0) continue;
        const cost = count * entry.costPerPurchase;
        leaves -= cost;
        leafCost += cost;
        coins += count * entry.setNum;
    }
    return {coins, leafCost, leafRemaining: leaves};
}

/**
 * 巡灵之叶商店中“从者币”条目的当前状态：
 * 库存（limitNum × setNum）、已买次数、剩余可换币数、解锁/开放状态，以及按当前叶子余额最多能换多少币。
 *
 * @param {object} options
 * @param {Array} options.shops shop/search?type=revivalItem 的原始条目
 * @param {Array|Map} options.servants consolidated 从者数据（需带 coin.itemId）
 * @param {Array} options.userShop toplogin.userShop
 * @param {Set|Array} options.ownedSvtIds 已正式加入的从者 ID（status=2）
 * @param {number} options.leafBalance 持有的巡灵之叶数量（itemId=48）
 * @param {number} [options.now] 测试用当前时间（秒）
 */
function buildRevivalShopState({shops, servants, userShop, ownedSvtIds, leafBalance, now}) {
    const coinItemToServant = buildCoinItemIndex(servants);
    const ownedSet = ownedSvtIds instanceof Set ? ownedSvtIds : new Set((ownedSvtIds || []).map(String));
    const purchaseMap = buildShopPurchaseMap(userShop);
    const nowSeconds = toInt(now) ?? Math.floor(Date.now() / 1000);
    const entries = [];

    for (const shop of Array.isArray(shops) ? shops : []) {
        if (shop.shopType && shop.shopType !== REVIVAL_SHOP_TYPE) continue;
        const targetIds = (shop.targetIds || []).map(String);
        if (targetIds.length !== 1) continue;
        const servant = coinItemToServant.get(targetIds[0]);
        if (!servant) continue;

        const limitNum = Math.max(0, toInt(shop.limitNum) ?? 0);
        const setNum = Math.max(0, toInt(shop.setNum) ?? 0);
        const purchasedNum = Math.max(0, purchaseMap.get(String(shop.id)) ?? 0);
        const remainingPurchases = Math.max(0, limitNum - purchasedNum);
        const costPerPurchase = Math.max(0, toInt(shop.cost?.amount) ?? 0);
        const unlocked = areShopReleaseConditionsMet(shop, ownedSet);
        const isOpen = isShopOpenNow(shop, nowSeconds);

        entries.push({
            shopId: shop.id,
            svtId: String(servant.id),
            svtName: servant.name,
            rarity: servant.rarity,
            coinItemId: targetIds[0],
            name: shop.name,
            detail: shop.detail,
            costItemId: shop.cost?.item?.id ?? null,
            costItemName: shop.cost?.item?.name ?? null,
            costPerPurchase,
            setNum,
            limitNum,
            purchasedNum,
            remainingPurchases,
            remainingCoins: remainingPurchases * setNum,
            remainingLeafCost: remainingPurchases * costPerPurchase,
            unlocked,
            isOpen,
            exchangeable: unlocked && isOpen,
            releaseConditions: shop.releaseConditions || [],
            openedAt: shop.openedAt,
            closedAt: shop.closedAt
        });
    }

    entries.sort((a, b) => Number(a.shopId) - Number(b.shopId));

    const exchangeableEntries = entries.filter(entry => entry.exchangeable);
    const sumBy = (list, key) => list.reduce((sum, entry) => sum + entry[key], 0);
    const affordable = calculateAffordableShopCoins(entries, leafBalance);

    const bySvt = {};
    for (const entry of entries) {
        const group = bySvt[entry.svtId] || (bySvt[entry.svtId] = {
            svtId: entry.svtId,
            svtName: entry.svtName,
            rarity: entry.rarity,
            remainingCoins: 0,
            remainingLeafCost: 0,
            entries: []
        });
        group.entries.push(entry);
        if (entry.exchangeable) {
            group.remainingCoins += entry.remainingCoins;
            group.remainingLeafCost += entry.remainingLeafCost;
        }
    }

    return {
        entries,
        bySvt,
        totals: {
            entries: entries.length,
            unlockedEntries: entries.filter(entry => entry.unlocked).length,
            exchangeableEntries: exchangeableEntries.length,
            remainingCoins: sumBy(exchangeableEntries, 'remainingCoins'),
            remainingLeafCost: sumBy(exchangeableEntries, 'remainingLeafCost'),
            allRemainingCoins: sumBy(entries, 'remainingCoins'),
            allRemainingLeafCost: sumBy(entries, 'remainingLeafCost'),
            leafBalance: Math.max(0, toInt(leafBalance) ?? 0),
            affordableCoins: affordable.coins,
            affordableLeafCost: affordable.leafCost,
            leafRemainingAfterAffordable: affordable.leafRemaining
        }
    };
}

/**
 * 汇总用户从者币状态，供 /api/servant-coins 与后续页面使用：
 * - rules：各获取/消耗规则
 * - user.coinBalances：所有 userSvtCoin 余额（svtId → 数量）
 * - user.servants：逐个从者的等级/宝具/羁绊/追加/从者币等数据
 * - user.revivalShop：巡灵之叶商店从者币兑换状态
 */
function buildCoinState({replaced, servants, revivalShops, now} = {}) {
    const replacedData = replaced?.cache?.replaced || replaced?.replaced || replaced || {};
    const servantList = normalizeServantList(servants);
    const metaMap = new Map(servantList.map(servant => [String(servant.id), servant]));
    const profiles = buildServantProfiles(replacedData, metaMap);
    const collections = new Map((replacedData.userSvtCollection || []).map(rec => [String(rec.svtId), rec]));
    const ownedSet = buildOwnedSet(replacedData.userSvtCollection);
    const appendUnlocks = new Map();
    for (const rec of replacedData.userSvtAppendPassiveSkill || []) {
        appendUnlocks.set(String(rec.svtId), [...new Set((rec.unlockNums || []).map(Number))]);
    }

    const coinBalances = {};
    let totalCoins = 0;
    for (const rec of replacedData.userSvtCoin || []) {
        const svtId = String(rec.svtId);
        const num = toInt(rec.num) ?? 0;
        coinBalances[svtId] = (coinBalances[svtId] ?? 0) + num;
        totalCoins += num;
    }

    const leafBalance = (replacedData.userItem || [])
        .filter(item => String(item.itemId) === LEAF_ITEM_ID)
        .reduce((sum, item) => sum + (toInt(item.num) ?? 0), 0);
    const revivalShop = buildRevivalShopState({
        shops: revivalShops,
        servants: servantList,
        userShop: replacedData.userShop,
        ownedSvtIds: ownedSet,
        leafBalance,
        now
    });

    const servantStates = {};
    for (const servant of servantList) {
        const svtId = String(servant.id);
        const profile = profiles.get(svtId) || null;
        const collection = collections.get(svtId) || null;
        const owned = ownedSet.has(svtId);
        // 只取游戏内实际羁绊等级；marked_friendship.json 的本地标记不参与从者币计算。
        const bondRank = collection ? (toInt(collection.friendshipRank) ?? 0) : 0;
        const appendNums = appendUnlocks.get(svtId) || [];
        const appendUnlocked = appendNums.length;
        const coinItemId = servant.coin?.itemId ?? servant.coin?.item?.id ?? null;
        const summonNum = toInt(servant.coin?.summonNum);

        servantStates[svtId] = {
            svtId,
            name: servant.name,
            rarity: servant.rarity,
            owned,
            coinItemId,
            summonNum,
            coinBalance: coinBalances[svtId] ?? profile?.coins ?? 0,
            level: profile?.level ?? null,
            levelCap: profile?.levelCap ?? null,
            np: profile?.np ?? null,
            limitCount: profile?.limitCount ?? null,
            exceedCount: profile?.exceedCount ?? null,
            bondRank,
            bondCoinsEarned: owned ? getBondCoinTotal(svtId, bondRank) : 0,
            appendUnlocked,
            appendUnlockedNums: [...appendNums].sort((a, b) => a - b),
            appendCoinSpent: getAppendCoinCost(appendUnlocked),
            grailCoinSpent: getGrailCoinSpent(profile?.levelCap),
            mashMissionCoins: isMashSvtId(svtId) ? MASH_MISSION_COINS : 0,
            revivalShop: revivalShop.bySvt[svtId] || null
        };
    }

    return {
        rules: RULES,
        user: {
            leafBalance,
            totalCoins,
            coinBalances,
            servants: servantStates,
            revivalShop
        }
    };
}

module.exports = {
    RULES,
    SUMMON_COIN_TABLE,
    BOND_COIN_REWARDS,
    BOND_COIN_REWARDS_MASH,
    BOND_COIN_REWARDS_LEGACY,
    APPEND_UNLOCK_COIN_COST,
    GRAIL_COIN_COST,
    GRAIL_COIN_MIN_LEVEL,
    MASH_MISSION_COINS,
    LEAF_ITEM_ID,
    REVIVAL_SHOP_TYPE,
    getBondCoinRewards,
    getBondCoinTotal,
    getAppendCoinCost,
    getGrailCoinSpent,
    buildRevivalShopState,
    buildCoinState
};
