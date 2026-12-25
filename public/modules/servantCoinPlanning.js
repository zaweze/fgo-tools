// 从者币规划：根据当前已用/持有/未来羁绊可得从者币，预估最终等级上限与追加技能开放数量。
// 输入结构来自 /api/servant-coins 的 rules + user.servants[svtId]。

function toNumber(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

function toOptionalNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

export function isMashServant(servant, rules) {
    const mashId = String(rules?.mashSvtId ?? '800100');
    return String(servant?.svtId) === mashId || Number(servant?.mashMissionCoins) > 0;
}

export function getBondCoinRewardsForServant(servant, rules) {
    const bondRules = rules?.bondCoins || {};
    return (isMashServant(servant, rules) ? bondRules.mash : bondRules.standard) || [];
}

/** 当前羁绊等级到最高羁绊（15 级）还能获得的从者币，不含玛修任务奖励 */
export function getBondCoinsToMax(servant, rules) {
    const rewards = getBondCoinRewardsForServant(servant, rules);
    const rank = Math.max(0, Math.min(rewards.length, Math.floor(toNumber(servant?.bondRank))));
    return rewards.slice(rank).reduce((sum, value) => sum + toNumber(value), 0);
}

/** 满配（120 级 + 5 个追加技能）总共需要的从者币（当前规则为 900） */
export function getFullBuildCoinCost(rules) {
    const appendCost = Math.max(1, toNumber(rules?.appendUnlockCoinCost, 120));
    const grailCost = Math.max(1, toNumber(rules?.grailCoinCost, 30));
    const grailCoinMinLevel = toNumber(rules?.grailCoinMinLevel, 100);
    const maxLevelCap = Math.max(0, toNumber(rules?.maxLevelCap, 120));
    const maxAppend = Math.max(0, toNumber(rules?.maxAppendSkills, 5));
    const capSteps = Math.max(0, Math.floor((maxLevelCap - grailCoinMinLevel) / 2));
    return maxAppend * appendCost + capSteps * grailCost;
}

/**
 * @param {object} servant /api/servant-coins 中 user.servants 的单个对象
 * @param {object} rules /api/servant-coins 返回的 rules
 * @param {{priority?: 'append'|'level', appendTarget?: number, levelTarget?: number, assumeMaxBond?: boolean}} [options]
 *   priority=追求追加技能解锁数量 / 追求开放等级上限；appendTarget 为 1~5 的目标数量，
 *   levelTarget 为 102~120 的目标等级上限；assumeMaxBond=false 时不计满绊新增。
 * @returns {object|null} 未拥有从者返回 null
 */
export function calculateCoinPlanning(servant, rules, options = {}) {
    if (!servant || !servant.owned) return null;

    const priority = options.priority === 'level' ? 'level' : 'append';
    const assumeMaxBond = options.assumeMaxBond !== false;
    const appendCost = Math.max(1, toNumber(rules?.appendUnlockCoinCost, 120));
    const grailCost = Math.max(1, toNumber(rules?.grailCoinCost, 30));
    const grailCoinMinLevel = toNumber(rules?.grailCoinMinLevel, 100);
    const maxAppend = Math.max(0, toNumber(rules?.maxAppendSkills, 5));
    const maxLevelCap = Math.max(0, toNumber(rules?.maxLevelCap, 120));
    const appendTarget = Math.max(0, Math.min(maxAppend,
        Math.floor(toNumber(options.appendTarget, maxAppend))));
    const levelTarget = Math.max(grailCoinMinLevel, Math.min(maxLevelCap,
        Math.floor(toNumber(options.levelTarget, maxLevelCap))));

    const appendUnlocked = Math.max(0, Math.min(maxAppend, Math.floor(toNumber(servant.appendUnlocked))));
    const currentLevelCap = toNumber(servant.levelCap);
    const baseCap = Math.min(maxLevelCap, Math.max(grailCoinMinLevel, currentLevelCap));
    const capStepsLeft = Math.max(0, Math.floor((maxLevelCap - baseCap) / 2));
    const appendSlotsLeft = Math.max(0, maxAppend - appendUnlocked);
    const appendTargetTotal = Math.max(appendUnlocked, appendTarget);
    const appendTargetSlots = Math.min(appendSlotsLeft, appendTargetTotal - appendUnlocked);
    const capStepsToTarget = Math.max(0,
        Math.min(capStepsLeft, Math.ceil((levelTarget - baseCap) / 2)));
    const futureBondCoins = assumeMaxBond ? getBondCoinsToMax(servant, rules) : 0;
    const currentCoins = Math.max(0, toNumber(servant.coinBalance));

    // 已用从者币：追加技能解锁 + 100 级后圣杯转临
    const knownAppendSpent = toOptionalNumber(servant.appendCoinSpent);
    const knownGrailSpent = toOptionalNumber(servant.grailCoinSpent);
    const appendCoinSpent = knownAppendSpent ?? appendUnlocked * appendCost;
    const grailCoinSpent = knownGrailSpent ??
        Math.max(0, Math.floor((currentLevelCap - grailCoinMinLevel) / 2)) * grailCost;
    const usedCoins = appendCoinSpent + grailCoinSpent;

    let budget = currentCoins + futureBondCoins;
    let finalAppendUnlocked = appendUnlocked;
    let finalLevelCap = baseCap;
    let capStepsAdded = 0;

    const addCapSteps = (maxSteps) => {
        const steps = Math.min(Math.max(0, maxSteps), Math.floor(budget / grailCost));
        if (steps > 0) {
            capStepsAdded += steps;
            finalLevelCap = baseCap + capStepsAdded * 2;
            budget -= steps * grailCost;
        }
    };
    const addAppendSlots = (maxSlots) => {
        const slots = Math.min(Math.max(0, maxSlots), Math.floor(budget / appendCost));
        if (slots > 0) {
            finalAppendUnlocked += slots;
            budget -= slots * appendCost;
        }
    };

    if (priority === 'level') {
        addCapSteps(capStepsToTarget);
        addAppendSlots(Math.max(0, maxAppend - finalAppendUnlocked));
    } else {
        addAppendSlots(appendTargetSlots);
        addCapSteps(Math.max(0, capStepsLeft - capStepsAdded));
    }

    const fullBuildCoinCost = getFullBuildCoinCost(rules);
    const totalCoinsForMax = usedCoins + currentCoins + futureBondCoins;

    return {
        priority,
        appendTarget: appendTargetTotal,
        levelTarget,
        appendUnlocked,
        usedCoins,
        appendCoinSpent,
        grailCoinSpent,
        currentCoins,
        futureBondCoins,
        availableCoins: currentCoins + futureBondCoins,
        finalLevelCap: Math.min(maxLevelCap, finalLevelCap),
        finalAppendUnlocked: Math.min(maxAppend, finalAppendUnlocked),
        remainingCoins: Math.max(0, budget),
        fullBuildCoinCost,
        totalCoinsForMax,
        coinShortfall: Math.max(0, fullBuildCoinCost - totalCoinsForMax)
    };
}

/**
 * 对比「已用 + 当前 + 满绊新增」与满配所需币数；不足时按巡灵之叶商店剩余库存给出补足建议。
 * 不按当前巡灵之叶余额截断；余额是否足够由页面汇总判断。
 */
export function calculateShopCoinSuggestion(servant, rules, planning = null, options = {}) {
    const plan = planning || calculateCoinPlanning(servant, rules, options);
    if (!plan || plan.coinShortfall <= 0) return null;

    const entries = (servant.revivalShop?.entries || [])
        .filter(entry => entry.exchangeable !== false &&
            toNumber(entry.remainingPurchases) > 0 &&
            toNumber(entry.setNum) > 0 &&
            toNumber(entry.costPerPurchase) > 0)
        .map(entry => ({
            remainingPurchases: Math.floor(toNumber(entry.remainingPurchases)),
            setNum: toNumber(entry.setNum),
            costPerPurchase: toNumber(entry.costPerPurchase)
        }))
        .sort((a, b) => (a.costPerPurchase / a.setNum) - (b.costPerPurchase / b.setNum) ||
            a.costPerPurchase - b.costPerPurchase);

    if (entries.length === 0) return null;

    let remainingShortfall = plan.coinShortfall;
    let suggestedCoins = 0;
    let suggestedLeafCost = 0;
    let purchases = 0;
    for (const entry of entries) {
        if (remainingShortfall <= 0) break;
        const neededPurchases = Math.ceil(remainingShortfall / entry.setNum);
        const boughtPurchases = Math.min(neededPurchases, entry.remainingPurchases);
        if (boughtPurchases <= 0) continue;
        purchases += boughtPurchases;
        suggestedCoins += boughtPurchases * entry.setNum;
        suggestedLeafCost += boughtPurchases * entry.costPerPurchase;
        remainingShortfall -= boughtPurchases * entry.setNum;
    }
    if (purchases <= 0) return null;

    return {
        shortfall: plan.coinShortfall,
        suggestedCoins,
        suggestedLeafCost,
        purchases,
        remainingShortfall: Math.max(0, remainingShortfall),
        coversAll: remainingShortfall <= 0
    };
}

/**
 * 满绊假设下，先提升至 120 级后剩余从者币可支持的追加技能。
 * 100 级及以前的圣杯转临不消耗从者币（假设可补足所需圣杯）。
 */
export function calculateAfterLevel120(servant, rules, options = {}) {
    if (!servant || !servant.owned) return null;

    const assumeMaxBond = options.assumeMaxBond !== false;
    const appendCost = Math.max(1, toNumber(rules?.appendUnlockCoinCost, 120));
    const grailCost = Math.max(1, toNumber(rules?.grailCoinCost, 30));
    const grailCoinMinLevel = toNumber(rules?.grailCoinMinLevel, 100);
    const maxLevelCap = Math.max(0, toNumber(rules?.maxLevelCap, 120));
    const maxAppend = Math.max(0, toNumber(rules?.maxAppendSkills, 5));

    const appendUnlocked = Math.max(0, Math.min(maxAppend, Math.floor(toNumber(servant.appendUnlocked))));
    const currentLevelCap = toNumber(servant.levelCap);
    const baseCap = Math.min(maxLevelCap, Math.max(grailCoinMinLevel, currentLevelCap));
    const capSteps = Math.max(0, Math.ceil((maxLevelCap - baseCap) / 2));
    const coinCostTo120 = capSteps * grailCost;
    const futureBondCoins = assumeMaxBond ? getBondCoinsToMax(servant, rules) : 0;
    const currentCoins = Math.max(0, toNumber(servant.coinBalance));
    const remainingAfter120 = currentCoins + futureBondCoins - coinCostTo120;
    const appendSlotsLeft = Math.max(0, maxAppend - appendUnlocked);
    const newAppendSlots = remainingAfter120 >= 0
        ? Math.min(appendSlotsLeft, Math.floor(remainingAfter120 / appendCost))
        : 0;

    return {
        currentAppend: appendUnlocked,
        futureBondCoins,
        currentCoins,
        coinCostTo120,
        remainingAfter120,
        newAppendSlots,
        finalAppendUnlocked: appendUnlocked + newAppendSlots,
        canReach120: remainingAfter120 >= 0
    };
}
