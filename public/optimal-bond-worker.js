// optimal-bond-worker.js
// 组队最优化：礼装组合 DFS 枚举 + Cost 桶背包 DP + 按形态计算收益 + 15 绊/全队 provider 计数
//
// 设计要点（docs/calculator-design.md）：
// 1. 从者按形态（再临/灵衣）计算特性，不再把不同形态的特性取并集；
// 2. 评分统一走 teamBondScore 的羁绊点数；
// 3. 礼装组合只 DFS 枚举一次（支配链剪枝），选人由 dp[人数][Cost] 桶背包求出；
// 4. 15 绊 provider 用最便宜前缀 + DP 计数，全队型活动 provider 用子集枚举。
import { matchesBondCETrait, getCEBonusValue, getUniversalCEBonusValue, getTraitCEBonusRate, getCEDirectValue } from './modules/bondBonusRules.js';
import { getExclusiveGroup } from './modules/servantExclusion.js';
import { getServantForms, getPillarForcedFormKey } from './modules/servantForms.js';
import { canPlanBond, excludedByPillarBond, calculateTeamBondGain, isServantAllowedInMode, isCEAllowedInMode } from './modules/bondMath.js';
import { RADIATION_PERCENT_PER_PROVIDER } from './modules/teamBondScore.js';
import { classKeyOf, buildAllowedClassKeys, matchGrandClassFor } from './modules/classConstraint.js';
import { MASH_SERVANT_ID, MASH_PILLAR_MAIN_STORY_PERCENT } from './modules/constants.js';


const OPTIMIZE_LIMIT = 5;
const MAX_PARTY_STATES = 16;

// 每次 calculate 的上下文
let CONTEXT = null;
// 批次 Worker 的常驻会话缓存：同一 prepared base 跨批次复用上界预计算与 DP 缓冲
const solveSetupCache = new WeakMap();
const solveBufferCache = new WeakMap();

// ==================== 通用工具 ====================
function ceIdentityKey(ce) {
    if (!ce) return '-';
    if (ce.id) return String(ce.id);
    return (ce.type || '?') + ':' + (ce.trait || ce.universalType || ce.name || '?') + ':' + (ce.cost || 0);
}

// 礼装约束用的稳定键：同类型礼装（如 4 张 5% 礼装）视为同一个 key
function ceConstraintKey(ce) {
    if (!ce) return null;
    if (ce.type === 'universal' && ce.universalType) return `universal:${ce.universalType}`;
    if (ce.type === 'trait' && ce.trait) return `trait:${ce.trait}`;
    return null;
}

// 必选礼装 -> key 出现次数要求（同一张礼装要求多张时累加）
function buildRequiredCECounts(list) {
    const counts = new Map();
    for (const ce of list || []) {
        const key = ceConstraintKey(ce);
        if (!key) continue;
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
}

function comboMeetsRequiredCEs(combo, requiredCounts) {
    if (!requiredCounts || requiredCounts.size === 0) return true;
    for (const [key, need] of requiredCounts) {
        let have = 0;
        for (const ce of combo) {
            if (ceConstraintKey(ce) === key) have++;
        }
        if (have < need) return false;
    }
    return true;
}

// 礼装池里每种 key 的可用张数（用于检查「必选数量是否超过持有量」）
function countCEPoolByKey(pool) {
    const counts = new Map();
    for (const ce of pool || []) {
        const key = ceConstraintKey(ce);
        if (!key) continue;
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
}

// 把必选礼装按「需要的张数」提到同 Cost 桶的最前面，多余的同款副本保持原位；
// 剩余礼装仍按加成降序，前缀支配不会因此把更优的通用礼装挤掉
function buildCEDominance(ces, entries, traitIndex, requiredKeys, isSupport) {
    const pool = (ces || []).filter(ce => ce && ce.type !== 'none');
    if (pool.length === 0 || entries.length === 0) return null;

    const allMask = (1n << BigInt(entries.length)) - 1n;
    const coverCache = new Map();
    const coverOf = (ce) => {
        if (ce.type === 'universal') return allMask;
        if (ce.type !== 'trait') return 0n;
        if (coverCache.has(ce.trait)) return coverCache.get(ce.trait);
        const idx = traitIndex.get(ce.trait);
        let mask = 0n;
        if (idx !== undefined) {
            for (let i = 0; i < entries.length; i++) {
                if (entries[i].mask & (1 << idx)) mask |= (1n << BigInt(i));
            }
        }
        coverCache.set(ce.trait, mask);
        return mask;
    };

    const poolCounts = new Map();
    const unique = new Map();
    for (const ce of pool) {
        const key = ceConstraintKey(ce);
        poolCounts.set(key, (poolCounts.get(key) || 0) + 1);
        if (unique.has(key)) continue;
        unique.set(key, {
            key,
            type: ce.type,
            cost: ce.cost || 12,
            bonus: getCEBonusValue(ce, !!isSupport) * 100,
            direct: getCEDirectValue(ce),
            cover: coverOf(ce)
        });
    }

    const dominators = new Map();
    const list = [...unique.values()];
    for (const a of list) {
        for (const b of list) {
            if (a.key === b.key) continue;
            // 己方通用礼装已在池级按「更高加成的副本能否填满礼装位」整体剪枝，
            // 这里不再逐组合做通用→通用支配，避免大组合表上的额外扫描开销；
            // 助战礼装位固定 0 Cost 且数量少，逐组合比较通用礼装反而能剪掉
            // 池级无法覆盖的「午茶 + 低档通用」等剩余支配关系。
            if (a.type === 'universal' && b.type === 'universal' && !isSupport) continue;
            // 己方只做同 Cost 交换，避免改变礼装 Cost 配置；助战位不占 Cost，跨 Cost 也可交换
            if (!isSupport && a.cost !== b.cost) continue;
            if (a.bonus < b.bonus) continue;
            // 固定点数（英灵肖像 +50）不受百分比加成影响，必须在支配比较中单独满足
            if (a.direct < b.direct) continue;
            if (b.cover !== 0n && (b.cover & ~a.cover) !== 0n) continue;
            const strict = a.bonus > b.bonus || a.direct > b.direct || a.cover !== b.cover;
            if (!strict) continue;
            if (!dominators.has(b.key)) dominators.set(b.key, new Set());
            dominators.get(b.key).add(a.key);
        }
    }

    const required = new Set();
    if (requiredKeys) {
        for (const key of requiredKeys) required.add(key);
    }
    // 没有任何支配关系时返回 null，调用方完全跳过过滤，避免空转
    if (dominators.size === 0) return null;
    return {dominators, poolCounts, requiredKeys: required};
}

// 组合里每张被支配的礼装，只要它的某个支配者还没用满（含 0 张），这个组合就是被支配的
function comboIsDominated(combo, dominance) {
    if (!dominance || dominance.dominators.size === 0) return false;
    const counts = new Map();
    for (const ce of combo) {
        const key = ceConstraintKey(ce);
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    for (const ce of combo) {
        const key = ceConstraintKey(ce);
        if (dominance.requiredKeys.has(key)) continue;
        const dominators = dominance.dominators.get(key);
        if (!dominators) continue;
        for (const dominatorKey of dominators) {
            const used = counts.get(dominatorKey) || 0;
            const available = dominance.poolCounts.get(dominatorKey) || 0;
            if (used < available) return true;
        }
    }
    return false;
}

// 通用礼装池级剪枝：如果同 Cost 下「加成更高的通用礼装副本数」已经 >= 礼装位数量，
// 低加成通用礼装（如 2.5%、助战 5%）不可能进入最优组合，直接从池里移除。
function pruneDominatedUniversalPool(ces, slots, requiredCounts, isSupport = false) {
    const universals = (ces || []).filter(ce => ce && ce.type === 'universal' && getCEDirectValue(ce) === 0);
    if (universals.length < 2 || slots <= 0) return ces;

    const counts = new Map();
    for (const ce of universals) {
        const key = ceConstraintKey(ce);
        counts.set(key, (counts.get(key) || 0) + 1);
    }

    const dominatedKeys = new Set();
    for (const ce of universals) {
        const key = ceConstraintKey(ce);
        if (dominatedKeys.has(key) || (requiredCounts && requiredCounts.has(key))) continue;
        const bonus = getCEBonusValue(ce, isSupport);
        let betterCopies = 0;
        for (const other of universals) {
            // 助战礼装位不占 Cost，跨 Cost 也按加成比较；己方仍需同 Cost 才能安全互换
            if (other === ce || (!isSupport && other.cost !== ce.cost)) continue;
            if (getCEBonusValue(other, isSupport) <= bonus) continue;
            betterCopies += counts.get(ceConstraintKey(other)) || 0;
        }
        if (betterCopies >= slots) dominatedKeys.add(key);
    }

    if (dominatedKeys.size === 0) return ces;
    return ces.filter(ce => !dominatedKeys.has(ceConstraintKey(ce)));
}

// 助战礼装里只能带 1 张的类型（特性礼装、午餐、午茶、英灵肖像）
function isSingleCopySupportCE(ce) {
    return ce.type === 'trait' || ce.universalType === 'chaldea_lunchtime'
        || ce.universalType === 'chaldea_teatime' || ce.universalType === 'hero_portrait';
}

// 助战礼装组合枚举：只保留无法再补牌的「填满可用礼装位」组合
function expandSupportCECombos(pool, slotCount) {
    const usable = (pool || []).filter(ce => ce && ce.type !== 'none');
    if (slotCount <= 0 || usable.length === 0) return [[]];
    // 助战礼装位不占 Cost、效果均非负：只要还能再塞一张礼装，少带的组合就被支配。
    // 这里按实际池子副本数（单副本类型最多 1 张）判断组合是否还能继续补牌。
    const poolKeyCounts = new Map();
    for (const ce of usable) {
        const key = ceConstraintKey(ce);
        poolKeyCounts.set(key, (poolKeyCounts.get(key) || 0) + 1);
    }
    const capacityOf = ce => isSingleCopySupportCE(ce)
        ? 1
        : (poolKeyCounts.get(ceConstraintKey(ce)) || 0);
    const canExtend = (combo) => {
        if (combo.length >= slotCount) return false;
        const used = new Map();
        for (const ce of combo) {
            const key = ceConstraintKey(ce);
            used.set(key, (used.get(key) || 0) + 1);
        }
        for (const ce of usable) {
            const key = ceConstraintKey(ce);
            if ((used.get(key) || 0) < capacityOf(ce)) return true;
        }
        return false;
    };

    const combos = [];
    const picked = [];
    const dfs = (start) => {
        if (picked.length > 0) combos.push([...picked]);
        if (picked.length >= slotCount) return;
        for (let i = start; i < usable.length; i++) {
            picked.push(usable[i]);
            dfs(i + 1);
            picked.pop();
        }
    };
    dfs(0);
    return combos.filter(combo => !canExtend(combo));
}

// 位置级精确选人：在给定 Cost 桶候选下，选出 totalSlots 人并指定 frontSlots 人吃前排倍率，
// 返回预算内的最大加权点数。用于槽位锁定后的精确搜索。
function solveExactPositionAssignment(buckets, totalSlots, frontSlots, budget, frontMultiplier, backMultiplier) {
    const NEG = -Infinity;
    let dp = Array.from({length: totalSlots + 1}, () =>
        Array.from({length: frontSlots + 1}, () => new Float64Array(budget + 1).fill(NEG)));
    dp[0][0][0] = 0;

    for (const bucket of buckets) {
        const cost = Number(bucket.cost) || 0;
        const points = [...(bucket.points || [])].sort((a, b) => b - a);
        const prefix = [0];
        for (const point of points) prefix.push(prefix[prefix.length - 1] + point);

        const next = Array.from({length: totalSlots + 1}, () =>
            Array.from({length: frontSlots + 1}, () => new Float64Array(budget + 1).fill(NEG)));
        for (let used = 0; used <= totalSlots; used++) {
            for (let front = 0; front <= frontSlots; front++) {
                for (let spent = 0; spent <= budget; spent++) {
                    const value = dp[used][front][spent];
                    if (value === NEG) continue;
                    const maxTake = Math.min(points.length, totalSlots - used);
                    for (let take = 0; take <= maxTake; take++) {
                        const newCost = spent + take * cost;
                        if (newCost > budget) break;
                        const maxFront = Math.min(take, frontSlots - front);
                        for (let addFront = 0; addFront <= maxFront; addFront++) {
                            const frontSum = prefix[addFront];
                            const backSum = prefix[take] - frontSum;
                            const newValue = value + frontSum * frontMultiplier + backSum * backMultiplier;
                            if (newValue > next[used + take][front + addFront][newCost]) {
                                next[used + take][front + addFront][newCost] = newValue;
                            }
                        }
                    }
                }
            }
        }
        dp = next;
    }

    let best = NEG;
    for (let spent = 0; spent <= budget; spent++) {
        if (dp[totalSlots][frontSlots][spent] > best) best = dp[totalSlots][frontSlots][spent];
    }
    return best;
}

function isTruthyFlag(value) {
    return value === true || value === 'true' || value === 1 || value === '1';
}

// 职阶约束的键归一化、allowed 集合与戴冠战职阶匹配统一放在 modules/classConstraint.js，
// 页面与 Worker 共用一份实现（此处原有一份副本，已删除）。

/**
 * 构建形态级候选（每个从者 × 每个形态一条）
 * constraints: {requiredServantIds, excludedServantIds, formOverrides, allowedClassKeys}
 *   - 排除从者 / 职阶不在允许集合内的从者直接不进候选；
 *   - 必选从者打上 required 标记，评估时优先占位（保证一定在队伍里）；
 *   - formOverrides[id] 指定形态时只保留该形态。
 */
function buildEntries(servantPool, userOptions, constraints = {}, mode = 'normal') {
    const servantFilter = userOptions && userOptions.servantFilter;
    const allowUnowned = servantFilter === 'all'
        || (!servantFilter && userOptions && userOptions.servantOwned === false);
    const excluded = constraints.excludedServantIds instanceof Set
        ? constraints.excludedServantIds
        : new Set((constraints.excludedServantIds || []).map(String));
    const required = constraints.requiredServantIds instanceof Set
        ? constraints.requiredServantIds
        : new Set((constraints.requiredServantIds || []).map(String));
    const formOverrides = constraints.formOverrides || {};
    const allowedClassKeys = constraints.allowedClassKeys instanceof Set ? constraints.allowedClassKeys : null;
    const entries = [];
    for (const svt of servantPool) {
        const svtId = String(svt.id);
        if (excluded.has(svtId)) continue;
        if (mode === 'pillar' && excludedByPillarBond(svt, userOptions)) continue;
        if (allowedClassKeys && !allowedClassKeys.has(classKeyOf(svt))) continue;
        // 终章柱子战：玛修形态被系统强制固定为圣骑士（帕拉丁），忽略外部形态指定
        const forms = getServantForms(svt, mode);
        const requestedForm = getPillarForcedFormKey(svtId, mode) || formOverrides[svtId];
        const overrideForm = requestedForm && forms.some(form => form.k === requestedForm) ? requestedForm : null;
        const upgradable = canPlanBond(svt, userOptions, mode) || (allowUnowned && svt.status !== '2');
        // 达到 15 绊即获得 +25% 辐射被动（15 或未来 16 绊上限都成立）
        const is15 = Number(svt.friendshipRank) >= 15;
        const isGrand = isTruthyFlag(svt.isGrandSvt);
        const exclusiveGroup = getExclusiveGroup(svt.id);
        for (const form of forms) {
            if (overrideForm && form.k !== overrideForm) continue;
            entries.push({
                svt,
                svtKey: svtId,
                form,
                cost: Number(form.c) || 0,
                upgradable,
                is15,
                isGrand,
                required: required.has(svtId),
                // 同人物互斥组（岸波白野 男/女）：同一组只能进一个
                exclusiveGroup: exclusiveGroup ? exclusiveGroup.name : null,
                mask: 0
            });
        }
    }
    return entries;
}

/**
 * 礼装池里的特性 → 索引与加成率（百分点）
 */
function buildTraitIndex(ownCEs, supportCEs) {
    const traitIndex = new Map();
    const rates = [];
    for (const ce of [...ownCEs, ...supportCEs]) {
        if (!ce || ce.type !== 'trait' || !ce.trait) continue;
        if (!traitIndex.has(ce.trait)) {
            traitIndex.set(ce.trait, traitIndex.size);
            rates.push(getTraitCEBonusRate(ce.trait) * 100);
        }
    }
    return {traitIndex, rates};
}

function applyEntryMasks(entries, traitIndex, rates) {
    for (const entry of entries) {
        let mask = 0;
        let maxRate = 0;
        const traitIdxList = [];
        for (const [trait, index] of traitIndex) {
            if (matchesBondCETrait(trait, entry.form.t, entry.svt.className, entry.svt.id)) {
                mask |= (1 << index);
                maxRate += rates[index];
                traitIdxList.push(index);
            }
        }
        entry.mask = mask;
        entry.maxRate = maxRate;
        // 预先记录命中的特性下标（升序），上界计算与 entryPercentPoints 直接遍历列表，
        // 避免每个上下文重复移位扫描掩码的稀疏位
        entry.traitIdxList = traitIdxList;
    }
}

function buildEventSelfBonus(events, activeIds) {
    const bonusById = new Map();
    for (const evt of events || []) {
        if (!activeIds.has(String(evt.id)) || !Array.isArray(evt.campaigns)) continue;
        for (const camp of evt.campaigns) {
            const isFriendship = camp.target === 'questFriendship' || camp.target === 'friendship';
            if (!isFriendship || !Array.isArray(camp.targetIds) || camp.targetIds.length === 0) continue;
            const value = camp.value
                ? (camp.calcType === 'multiplication' ? (camp.value / 1000 - 1) * 100 : camp.value)
                : 0;
            if (value === 0) continue;
            for (const svtId of camp.targetIds) {
                const key = String(svtId);
                bonusById.set(key, (bonusById.get(key) || 0) + value);
            }
        }
    }
    return bonusById;
}

/**
 * 单个形态在当前礼装组合下的百分比（百分点，含活动自身/全队，不含 15 绊辐射）
 */
function entryPercentPoints(entry, rateVector, universalPercent, eventSelfPercent) {
    let percent = universalPercent + eventSelfPercent;
    const traitIdxList = entry.traitIdxList;
    if (traitIdxList) {
        for (let i = 0; i < traitIdxList.length; i++) percent += rateVector[traitIdxList[i]];
    } else {
        let mask = entry.mask;
        let index = 0;
        while (mask) {
            if (mask & 1) percent += rateVector[index];
            mask >>= 1;
            index++;
        }
    }
    // 与页面侧同一口径：先把浮点百分比归一到 1e-6，避免 44.999999… 被 floor 成 449
    return Math.round(percent * 1e6) / 1e6;
}

// 真实计分口径下（rowMult=1）的未加权点数：百分比与 15 绊辐射同桶、只 floor 一次。
// 注意不是分开 floor 百分比和辐射后再相加：baseBond 不能整除 4 时二者会差 1。
function exactUnweightedPoints(baseBond, percent, totalProviders) {
    return Math.floor(baseBond * (1 + (percent + RADIATION_PERCENT_PER_PROVIDER * totalProviders) / 100) + 1e-9);
}

// 单个成员在指定位次倍率下的真实点数（含 direct）；与 teamBondScore.computeServantPoints 同口径。
function exactSlotPoints(baseBond, percent, totalProviders, rowMultiplier, direct) {
    const withRow = Math.floor(baseBond * rowMultiplier + 1e-9);
    return Math.floor(withRow * (1 + (percent + RADIATION_PERCENT_PER_PROVIDER * totalProviders) / 100) + 1e-9)
        + Math.floor(direct + 1e-9);
}

/**
 * 在指定的 Cost 骨架下求最优选人
 * @returns {{total:number, team:Array, usedEntries:Array}|null}
 */
function planSignature(entry) {
    const members = [];
    const ownCards = [];
    (entry.team || []).forEach(member => {
        if (!member || !member.servant || member.isSupport) return;
        members.push(String(member.servant.id));
        if (member.ce) ownCards.push(ceIdentityKey(member.ce));
        if (member.extraCE) ownCards.push(ceIdentityKey(member.extraCE));
    });
    members.sort();
    ownCards.sort();
    const support = (entry.supportCEs || []).map(ceIdentityKey).sort();
    return members.join(',') + '|' + ownCards.join(',') + '||' + support.join('+');
}

function insertTopResult(topResults, entry) {
    if (topResults.length >= OPTIMIZE_LIMIT && entry.totalScore <= topResults[OPTIMIZE_LIMIT - 1].totalScore) return 'out';
    const sig = planSignature(entry);
    for (let i = 0; i < topResults.length; i++) {
        if (topResults[i].sig !== sig) continue;
        if (entry.totalScore <= topResults[i].totalScore + 1e-9) return 'dup';
        topResults.splice(i, 1);
        break;
    }
    let i = 0;
    while (i < topResults.length && topResults[i].totalScore >= entry.totalScore) i++;
    entry.sig = sig;
    topResults.splice(i, 0, entry);
    if (topResults.length > OPTIMIZE_LIMIT) topResults.length = OPTIMIZE_LIMIT;
    return 'in';
}

// ==================== 上下文松弛上界（P0 上界剪枝） ====================
// 用廉价乐观上界在「建桶 + 跑 DP」之前剪掉不可能进入本分片 top5 的整个上下文。
// 上界必须始终 >= 该上下文可能产生的任何精确分：
// - 位次倍率按实际可用前后排槽位放宽（前排名额有限，按分值从高到低分配前排倍率）；
// - direct、15 绊辐射、活动自身/全队加成、柱子战玛修 +20%、免费礼装位都计入；
// - 百分比按 1e-4 个百分点放大，覆盖页面侧 round 到 1e-6 的取整误差；
// - 预算只按「最乐观免费礼装前缀 + 忽略 providerCost」放宽，不会低估可用 Cost。
const UB_TOP_LIMIT = 8; // 己方从者位最多 6；再多留余量
const UB_PERCENT_EPS = 1e-4;
const ubTopPct = new Float64Array(UB_TOP_LIMIT);
const ubTopCost0Pct = new Float64Array(UB_TOP_LIMIT);
const ubMandatoryPct = new Float64Array(UB_TOP_LIMIT);
const ubCombinedPct = new Float64Array(UB_TOP_LIMIT);
const UB_MAX_Q = 8; // 己方从者位最多 6；provider 数 q = 0..6
const ubSlotsByQ = new Int32Array(UB_MAX_Q);
const ubRadByQ = new Int32Array(UB_MAX_Q);
const ubDensityByQ = new Float64Array(UB_MAX_Q);
const UB_EMPTY_ARRAY = [];
const UB_EMPTY_SET = new Set();

// 维护降序 top-limit 数组（小数组插入排序，避免每个上下文分配/排序）
function topInsertDesc(arr, len, limit, value) {
    if (limit <= 0) return 0;
    if (len >= limit && value <= arr[limit - 1]) return len;
    let i = len < limit ? len : limit - 1;
    while (i > 0 && arr[i - 1] < value) {
        arr[i] = arr[i - 1];
        i--;
    }
    arr[i] = value;
    return len < limit ? len + 1 : len;
}

// k-best DP 的目标状态插入：在同一 (mask, rUsed, g, usedSlots, cost) 上保留 S 最大的 K 条路径。
// values 降序排列，-1 表示空位；choices 保存「take | (来源 rank << 3)」回溯链。
function insertTopKValue(values, choices, base, value, choiceCode, k) {
    let pos = 0;
    while (pos < k && values[base + pos] >= value) pos++;
    if (pos >= k) return;
    for (let r = k - 1; r > pos; r--) {
        values[base + r] = values[base + r - 1];
        choices[base + r] = choices[base + r - 1];
    }
    values[base + pos] = value;
    choices[base + pos] = choiceCode;
}

// 形态掩码对应的特性礼装加成百分点之和（与 entryPercentPoints 的位循环口径一致）
function maskRatePercent(mask, rateVector) {
    let percent = 0;
    let index = 0;
    while (mask) {
        if (mask & 1) percent += rateVector[index];
        mask >>= 1;
        index++;
    }
    return percent;
}

/**
 * 计算一个 DP 上下文的精确分上界（松弛）。返回 -Infinity 表示该上下文必然无可行方案。
 *
 * @param {Array} candidates 可作为收益者的形态（groups 展平；combo 级上界可传全部 entries）
 * @param {Array} mandatory 当前上下文的必选形态
 * @param {Set} mandatoryIds 必选形态的 svtKey
 * @param {Set} mandatoryGroups 必选形态占用的互斥组
 * @param {Set} excludedIds 当前 partyState 排除的 svtKey
 * @param {Float64Array} rateVector 当前上下文各特性加成百分点
 * @param {number} basePercent 与具体形态无关的百分比（通用加成 + party 上界 + 支持位重复余量）
 * @param {number} directMax 固定值上界（所有可能的礼装 direct 之和）
 * @param {number} mandatoryRadiators 必选成员里的 15 绊人数
 * @param {number} availableProviderRadiators 可选的 15 绊非收益 provider 数（按从者去重）
 * @param {number} availableEarnerRadiators 可选的 15 绊可升级收益者数（按从者去重）
 * @param {number} maxBudget 净 Cost 预算上界（最乐观免费礼装位、忽略 providerCost）
 * @param {number} remSlots 剩余可选的己方从者位数
 * @param {Array} positionMeta 每个可计分助战位对应的槽位倍率信息
 * @param {number} wMaxAny 所有可用位次里最大的 floor(base×倍率)
 */
function computeContextUpperBound(candidates, mandatory, mandatoryIds, mandatoryGroups, excludedIds,
    rateVector, basePercent, directMax, mandatoryRadiators, availableProviderRadiators,
    availableEarnerRadiators, maxBudget, remSlots, positionMeta, wMaxAny, useSupportMax = false) {
    if (positionMeta.length === 0) return -Infinity;
    if (maxBudget < 0) return -Infinity;
    const slotsMax = Math.min(remSlots, UB_TOP_LIMIT);
    // 容量感知的辐射上界：非收益 15 绊 provider 需要占据从者位，每多 q 个 provider 就少 q 个收益位。
    // 旧实现把「P 个 provider 的 +25%×P 辐射」与「满额收益位」同时放宽，15 绊 provider 存在时
    // 上界会被显著抬高（辐射被低估的成本维度反过来让剪枝失效）。
    const qMax = Math.min(remSlots, availableProviderRadiators);
    const qCount = qMax + 1;
    for (let q = 0; q < qCount; q++) {
        const slotsForQ = remSlots - q;
        ubSlotsByQ[q] = slotsForQ;
        const radiatingEarners = Math.min(slotsForQ, availableEarnerRadiators);
        ubRadByQ[q] = 25 * (mandatoryRadiators + q + radiatingEarners);
        ubDensityByQ[q] = 0;
    }
    let mandatoryCount = 0;
    for (let i = 0; i < mandatory.length; i++) {
        const entry = mandatory[i];
        if (!entry.upgradable) continue;
        let traitRate = 0;
        const traitIdxList = entry.traitIdxList;
        if (traitIdxList) {
            for (let t = 0; t < traitIdxList.length; t++) traitRate += rateVector[traitIdxList[t]];
        } else {
            traitRate = maskRatePercent(entry.mask, rateVector);
        }
        const pct = basePercent + (entry.eventSelfBonus || 0)
            + (useSupportMax ? (entry.supportMaxPercent || 0) : 0)
            + traitRate + UB_PERCENT_EPS;
        ubMandatoryPct[mandatoryCount++] = pct;
    }

    let topPctLen = 0;
    let topCost0Len = 0;
    if (slotsMax > 0) {
        for (let ci = 0; ci < candidates.length; ci++) {
            const entry = candidates[ci];
            if (!entry.upgradable) continue;
            const key = entry.svtKey;
            if (mandatoryIds.has(key) || excludedIds.has(key)) continue;
            if (entry.exclusiveGroup && mandatoryGroups.has(entry.exclusiveGroup)) continue;
            let traitRate = 0;
            const traitIdxList = entry.traitIdxList;
            if (traitIdxList) {
                for (let t = 0; t < traitIdxList.length; t++) traitRate += rateVector[traitIdxList[t]];
            } else {
                traitRate = maskRatePercent(entry.mask, rateVector);
            }
            const pct = basePercent + (entry.eventSelfBonus || 0)
                + (useSupportMax ? (entry.supportMaxPercent || 0) : 0)
                + traitRate + UB_PERCENT_EPS;
            topPctLen = topInsertDesc(ubTopPct, topPctLen, slotsMax, pct);
            const cost = entry.cost || 0;
            if (cost > 0) {
                // 上界点数是 pct 的单调函数：top 值可直接由 top pct 重算，无需单独维护 val 数组
                const invCost = 1 / cost;
                for (let q = 0; q < qCount; q++) {
                    const valMax = Math.floor(wMaxAny * (1 + (pct + ubRadByQ[q]) / 100) + 1e-9) + directMax;
                    const density = valMax * invCost;
                    if (density > ubDensityByQ[q]) ubDensityByQ[q] = density;
                }
            } else {
                topCost0Len = topInsertDesc(ubTopCost0Pct, topCost0Len, slotsMax, pct);
            }
        }
    }

    let bestOverall = -Infinity;
    for (let q = 0; q < qCount; q++) {
        const slotsForQ = ubSlotsByQ[q];
        const radPercent = ubRadByQ[q];
        // 预算松弛上界：忽略 Cost 取前 slotsForQ 名 vs「Cost=0 的 top + 预算 × 最大性价比」
        let mandatorySumMax = 0;
        for (let i = 0; i < mandatoryCount; i++) {
            mandatorySumMax += Math.floor(wMaxAny * (1 + (ubMandatoryPct[i] + radPercent) / 100) + 1e-9) + directMax;
        }
        const candidateSlots = Math.min(slotsForQ, topPctLen);
        let topMaxSum = 0;
        for (let i = 0; i < candidateSlots; i++) {
            topMaxSum += Math.floor(wMaxAny * (1 + (ubTopPct[i] + radPercent) / 100) + 1e-9) + directMax;
        }
        const cost0Slots = Math.min(slotsForQ, topCost0Len);
        let cost0Sum = 0;
        for (let i = 0; i < cost0Slots; i++) {
            cost0Sum += Math.floor(wMaxAny * (1 + (ubTopCost0Pct[i] + radPercent) / 100) + 1e-9) + directMax;
        }
        const budgetBound = mandatorySumMax + Math.min(topMaxSum, cost0Sum + ubDensityByQ[q] * maxBudget);

        // 位次倍率松弛：必选收益者 + 候选 top 按百分比降序，前排名额给分值最高的几名
        let combinedLen = 0;
        for (let i = 0; i < mandatoryCount; i++) {
            combinedLen = topInsertDesc(ubCombinedPct, combinedLen, UB_TOP_LIMIT, ubMandatoryPct[i]);
        }
        for (let i = 0; i < candidateSlots; i++) {
            combinedLen = topInsertDesc(ubCombinedPct, combinedLen, UB_TOP_LIMIT, ubTopPct[i]);
        }
        let bestRank = -Infinity;
        for (let p = 0; p < positionMeta.length; p++) {
            const meta = positionMeta[p];
            let total = 0;
            for (let i = 0; i < combinedLen; i++) {
                const w = i < meta.frontCount ? meta.wFront : meta.wBack;
                total += Math.floor(w * (1 + (ubCombinedPct[i] + radPercent) / 100) + 1e-9) + directMax;
            }
            if (total > bestRank) bestRank = total;
        }
        const boundQ = Math.min(bestRank, budgetBound);
        if (boundQ > bestOverall) bestOverall = boundQ;
    }
    return bestOverall;
}

/**
 * 上界剪枝的「与 shardCombos 无关」预计算。solvePrepared 与准备 Worker 的组合排序共用。
 * 注意：会在 pruneEnabled 时为 entries 写入 supportMaxPercent（同一次准备内幂等）。
 */
function buildUpperBoundSetup(prepared, pruneEnabled) {
    const {
        modeCtx, baseBond, activePositions, supportScoringPositions, disableFriendSupport,
        ceSlotLocks, supportCombos, traitIndex, rates, entries, groups,
        partyProvidersForScoring, exactScoreOptions, currentEvents, partyStates
    } = prepared;

    // groups 展平为收益者候选。上界用它与 DP 实际可选集合一致（静态截断后），
    // 再按上下文放宽：忽略 candidateLimit、同从者/互斥组去重，只利用必选与排除集合。
    const boundCandidates = [];
    for (const list of groups.values()) {
        for (const entry of list) boundCandidates.push(entry);
    }
    const capFree = modeCtx.ownExtraCESlots;
    // 每个可计分助战位对应的槽位倍率信息：上界假设前排名额可以给到分值最高的几名成员
    const positionMeta = [];
    let maxMultAny = 1.0;
    for (const supportPos of supportScoringPositions) {
        const isFrontSupport = !disableFriendSupport && supportPos !== null && supportPos !== undefined && supportPos < 3;
        const teamBonus = isFrontSupport ? 0.04 : 0;
        const ownSlots = supportPos === null || supportPos === undefined
            ? activePositions
            : activePositions.filter(pos => pos !== supportPos);
        let frontCount = 0;
        for (let i = 0; i < ownSlots.length; i++) if (ownSlots[i] < 3) frontCount++;
        const frontMult = 1.2 + teamBonus;
        const backMult = 1.0 + teamBonus;
        positionMeta.push({
            frontCount,
            backCount: ownSlots.length - frontCount,
            frontMult,
            backMult,
            wFront: Math.floor(baseBond * frontMult + 1e-9),
            wBack: Math.floor(baseBond * backMult + 1e-9)
        });
        const posMaxMult = frontCount > 0 ? frontMult : (ownSlots.length > 0 ? backMult : 1.0);
        if (posMaxMult > maxMultAny) maxMultAny = posMaxMult;
    }
    const wMaxAny = Math.floor(baseBond * maxMultAny + 1e-9);

    // 助战槽锁若把同一张礼装同时锁到主礼装位与额外礼装位，buildTeamPlan 会把同一对象计入两次，
    // 而助战组合里可能只有一张：上界需要补出这张被重复计入的礼装贡献
    const supportPosSet = new Set();
    for (const pos of supportScoringPositions) {
        if (pos !== null && pos !== undefined) supportPosSet.add(pos);
    }
    const supportLockDupKeys = new Set();
    const supportLockExtraKeys = new Set();
    for (const [slotKey, lock] of Object.entries(ceSlotLocks || {})) {
        const slot = Number(slotKey);
        if (!supportPosSet.has(slot) || !lock) continue;
        const extra = lock.extra;
        if (!extra || extra.kind !== 'bond' || !extra.key) continue;
        if (lock.kind === 'bond') {
            if (lock.key === extra.key) supportLockDupKeys.add(extra.key);
        } else if (!lock.kind) {
            supportLockExtraKeys.add(extra.key);
        }
    }
    // 每个助战组合的乐观贡献：通用百分比、特性加成下标、direct、同卡复用余量
    const supportMeta = supportCombos.map(supportCEs => {
        let uniPercent = 0;
        let direct = 0;
        let dupPercentAny = 0;
        let dupDirect = 0;
        const traits = [];
        let dupKey = null;
        for (const ce of supportCEs) {
            if (!ce) continue;
            const key = ceConstraintKey(ce);
            if (ce.type === 'trait' && ce.trait) {
                const idx = traitIndex.get(ce.trait);
                if (idx !== undefined) traits.push(idx);
                if (key && supportLockDupKeys.has(key) && dupKey === null) dupKey = key;
            } else if (ce.type === 'universal') {
                uniPercent += getUniversalCEBonusValue(ce, true) * 100;
                direct += getCEDirectValue(ce);
                if (key && supportLockDupKeys.has(key) && dupKey === null) dupKey = key;
            }
        }
        if (dupKey === null && supportCEs.length > 0) {
            const firstKey = ceConstraintKey(supportCEs[0]);
            if (firstKey && supportLockExtraKeys.has(firstKey)) dupKey = firstKey;
        }
        if (dupKey !== null) {
            for (const ce of supportCEs) {
                if (ceConstraintKey(ce) !== dupKey) continue;
                if (ce.type === 'trait' && ce.trait) {
                    const idx = traitIndex.get(ce.trait);
                    const rate = idx !== undefined ? rates[idx] : 0;
                    if (rate > dupPercentAny) dupPercentAny = rate;
                } else if (ce.type === 'universal') {
                    const rate = getUniversalCEBonusValue(ce, true) * 100;
                    if (rate > dupPercentAny) dupPercentAny = rate;
                }
                const d = getCEDirectValue(ce);
                if (d > dupDirect) dupDirect = d;
                break;
            }
        }
        return {uniPercent, direct, traits, dupPercentAny, dupDirect};
    });
    let maxSupportDirect = 0;
    for (const meta of supportMeta) {
        const d = meta.direct + meta.dupDirect;
        if (d > maxSupportDirect) maxSupportDirect = d;
    }
    // 每形态的「最乐观助战贡献百分比」，供礼装组合级上界使用
    if (pruneEnabled) {
        for (const entry of entries) {
            let best = 0;
            for (let m = 0; m < supportMeta.length; m++) {
                const meta = supportMeta[m];
                let pct = meta.uniPercent + meta.dupPercentAny;
                for (let t = 0; t < meta.traits.length; t++) {
                    const idx = meta.traits[t];
                    if (entry.mask & (1 << idx)) pct += rates[idx];
                }
                if (pct > best) best = pct;
            }
            entry.supportMaxPercent = best;
        }
    }
    // 助战组合的启发式顺序：高潜力组合先跑，尽快建立本分片 top5 阈值（种子基线）
    const supportOrder = supportCombos.map((_, i) => i);
    const supportHeuristic = supportMeta.map(meta => {
        let maxTrait = 0;
        for (let t = 0; t < meta.traits.length; t++) {
            const rate = rates[meta.traits[t]];
            if (rate > maxTrait) maxTrait = rate;
        }
        return meta.uniPercent + meta.dupPercentAny + meta.direct + meta.dupDirect + maxTrait;
    });
    if (pruneEnabled) {
        supportOrder.sort((a, b) => (supportHeuristic[b] - supportHeuristic[a]) || (a - b));
    }

    // 15 绊辐射提供者候选（按从者去重）
    const radiatorBySvt = new Map();
    for (const entry of entries) {
        if (!entry.is15) continue;
        if (!radiatorBySvt.has(entry.svtKey)) {
            radiatorBySvt.set(entry.svtKey, {
                exclusiveGroup: entry.exclusiveGroup || null,
                upgradable: !!entry.upgradable
            });
        }
    }
    const radiatorList = [];
    let globalAvailableProviderRadiators = 0;
    let globalAvailableEarnerRadiators = 0;
    for (const [svtKey, info] of radiatorBySvt) {
        radiatorList.push({svtKey, exclusiveGroup: info.exclusiveGroup, upgradable: info.upgradable});
        if (info.upgradable) globalAvailableEarnerRadiators++;
        else globalAvailableProviderRadiators++;
    }

    // 精确计分里的全队型活动加成：可能因「未建模的 provider（例如不可升级形态）」被精确计分额外计入，
    // 上界按「该 state 排除集合之外的所有 provider 百分比之和 + 玛修主线加成」放宽
    const partyProviderPercent = new Map();
    {
        let providerItems = partyProvidersForScoring;
        if (providerItems == null) {
            providerItems = [];
            const activeIds = new Set(Array.from((exactScoreOptions && exactScoreOptions.activeEventIds) || []).map(String));
            for (const evt of currentEvents || []) {
                if (!activeIds.has(String(evt.id)) || !Array.isArray(evt.partyBonus)) continue;
                for (const item of evt.partyBonus) {
                    if (item && item.svtId !== undefined && item.svtId !== null) {
                        providerItems.push({svtId: item.svtId, percent: Number(item.value) || 0});
                    }
                }
            }
        }
        for (const item of providerItems || []) {
            if (!item) continue;
            const id = String(item.svtId);
            const pct = Number(item.percent ?? item.value) || 0;
            partyProviderPercent.set(id, (partyProviderPercent.get(id) || 0) + pct);
        }
    }
    // 每个 partyState：排除集合之外的 provider 百分比之和 + 玛修主线加成。
    // excluded 里的 id 默认不会出现在候选桶，但必选/冠位/party 自身仍可能把它带进队伍
    // （重复 provider id 等边界），上下文级上界会用 mandatoryIds 把这些 id 的百分比补回来。
    const partyStateBase = [];
    const partyStateExcludedItems = [];
    let globalMaxMashBonus = 0;
    let totalProviderPercent = 0;
    for (const [, pct] of partyProviderPercent) totalProviderPercent += pct;
    for (const state of partyStates) {
        const excluded = state.excluded || null;
        let allowed = 0;
        const excludedItems = [];
        for (const [id, pct] of partyProviderPercent) {
            if (excluded && excluded.has(id)) excludedItems.push([id, pct]);
            else allowed += pct;
        }
        const mashBonus = Number(state.mashBonus) || 0;
        if (mashBonus > globalMaxMashBonus) globalMaxMashBonus = mashBonus;
        partyStateBase.push(allowed + mashBonus);
        partyStateExcludedItems.push(excludedItems);
    }
    // 组合级上界忽略具体 partyState：允许所有 provider 百分比 + 最大玛修加成同时生效
    const globalMaxPartyUpper = totalProviderPercent + globalMaxMashBonus;
    const partyStateOrder = partyStates.map((_, i) => i);
    if (pruneEnabled) {
        partyStateOrder.sort((a, b) => (partyStateBase[b] - partyStateBase[a]) || (a - b));
    }

    // 己方 CE 对象元数据缓存：同一个 CE 对象被大量组合复用，类型/特性下标/通用加成只解析一次
    const comboCeInfoCache = new Map();
    const getComboCeInfo = (ce) => {
        let info = comboCeInfoCache.get(ce);
        if (info !== undefined) return info;
        let traitIdx = -1;
        let rate = 0;
        let universalOwn = 0;
        let directVal = 0;
        let isUniversal = false;
        if (ce) {
            if (ce.type === 'trait' && ce.trait) {
                const idx = traitIndex.get(ce.trait);
                if (idx !== undefined) {
                    traitIdx = idx;
                    rate = rates[idx];
                }
            } else if (ce.type === 'universal') {
                isUniversal = true;
                universalOwn = getUniversalCEBonusValue(ce, false) * 100;
                directVal = getCEDirectValue(ce);
            }
        }
        info = {traitIdx, rate, universalOwn, directVal, isUniversal};
        comboCeInfoCache.set(ce, info);
        return info;
    };

    return {
        capFree, boundCandidates, positionMeta, wMaxAny, supportMeta, maxSupportDirect,
        supportOrder, radiatorList, globalAvailableProviderRadiators, globalAvailableEarnerRadiators,
        partyStateBase, partyStateExcludedItems, partyStateOrder, globalMaxPartyUpper, getComboCeInfo
    };
}

// 供准备 Worker 在批次模式下按组合级上界全局排序（高潜力组合先派发，全局阈值更早收紧）
function sortPreparedCombosByBound(prepared) {
    if (!prepared || prepared.constraintError || prepared.earlyResult) return;
    const setup = buildUpperBoundSetup(prepared, true);
    const {
        capFree, boundCandidates, positionMeta, wMaxAny, maxSupportDirect,
        globalAvailableProviderRadiators, globalAvailableEarnerRadiators,
        globalMaxPartyUpper, getComboCeInfo
    } = setup;
    const entries = prepared.entries;
    const requiredAssignments = prepared.requiredAssignments;
    const partyStates = prepared.partyStates;
    const modeCtx = prepared.modeCtx;
    const activeOwnSlotCount = prepared.activeOwnSlotCount;
    const costLimit = prepared.costLimit;
    // 组合级上界候选集与 solvePrepared 保持一致（groups ∪ 必选/party/冠位形态）
    const candidateSet = new Set(boundCandidates);
    for (const assignment of requiredAssignments) {
        for (const entry of assignment) candidateSet.add(entry);
    }
    for (const state of partyStates) {
        for (const entry of state.entries || []) candidateSet.add(entry);
    }
    if (modeCtx.requireGrandMandatory) {
        for (const entry of entries) {
            if (entry.isGrand) candidateSet.add(entry);
        }
    }
    const comboBoundCandidates = [...candidateSet];
    let comboMaxMandatoryRadiators = 0;
    {
        let maxAssign = 0;
        for (const assignment of requiredAssignments) {
            let c = 0;
            for (const entry of assignment) if (entry.is15) c++;
            if (c > maxAssign) maxAssign = c;
        }
        let maxParty = 0;
        for (const state of partyStates) {
            let c = 0;
            for (const entry of state.entries || []) if (entry.is15) c++;
            if (c > maxParty) maxParty = c;
        }
        let maxGrand = 0;
        if (modeCtx.requireGrandMandatory) {
            for (const entry of entries) {
                if (entry.isGrand && entry.is15) { maxGrand = 1; break; }
            }
        }
        comboMaxMandatoryRadiators = Math.min(activeOwnSlotCount, maxAssign + maxParty + maxGrand);
    }
    const combos = prepared.combos || [];
    const bounds = new Float64Array(combos.length);
    const ownRate = new Float64Array(prepared.rates.length);
    for (let i = 0; i < combos.length; i++) {
        const {ces, ceCost, freePrefix} = combos[i];
        ownRate.fill(0);
        let ownUniversal = 0;
        let ownDirect = 0;
        for (let j = 0; j < ces.length; j++) {
            const ce = ces[j];
            if (!ce) continue;
            const info = getComboCeInfo(ce);
            if (info.traitIdx >= 0) ownRate[info.traitIdx] += info.rate;
            else if (info.isUniversal) {
                ownUniversal += info.universalOwn;
                ownDirect += info.directVal;
            }
        }
        const freeIdx = Math.min(capFree, freePrefix.length - 1);
        const maxBudget = costLimit - (ceCost - freePrefix[freeIdx]);
        bounds[i] = computeContextUpperBound(
            comboBoundCandidates, UB_EMPTY_ARRAY, UB_EMPTY_SET, UB_EMPTY_SET, UB_EMPTY_SET,
            ownRate, ownUniversal + globalMaxPartyUpper, ownDirect + maxSupportDirect,
            comboMaxMandatoryRadiators, globalAvailableProviderRadiators,
            globalAvailableEarnerRadiators, maxBudget, activeOwnSlotCount, positionMeta, wMaxAny, true
        );
    }
    const order = combos.map((_, i) => i).sort((a, b) => (bounds[b] - bounds[a]) || (a - b));
    prepared.combos = order.map(i => combos[i]);
    const sortedBounds = new Float64Array(order.length);
    for (let i = 0; i < order.length; i++) sortedBounds[i] = bounds[order[i]];
    prepared.comboBounds = sortedBounds;
}

// ==================== 主流程 ====================
function buildTeamPlan(result, ownCEs, supportCEs, supportPos, grandEntry, modeCtx) {
    const team = new Array(6).fill(null);
    if (!CONTEXT.disableFriendSupport) team[supportPos] = {
        servant: {
            id: 'support',
            name: '助战从者',
            cost: 0,
            className: grandEntry ? grandEntry.svt.className : 'unknown',
            isGrandSvt: !!modeCtx.supportIsGrand
        },
        ce: supportCEs[0] && supportCEs[0].type !== 'none' ? supportCEs[0] : null,
        extraCE: supportCEs[1] && supportCEs[1].type !== 'none' ? supportCEs[1] : null,
        isSupport: true,
        formKey: null,
        formName: '助战从者',
        formCost: 0,
        alternatives: []
    };

    const availableSlots = [0, 1, 2, 3, 4, 5].filter(i => i !== supportPos && !(CONTEXT.inactiveSlots && CONTEXT.inactiveSlots.has(i)));
    const usedSlots = new Set();
    const bucketByCost = new Map((result.buckets || []).map(bucket => [bucket.cost, bucket]));

    // 已入选的从者（含冠位/必选/15 绊 provider），同加成可选里必须排除它们
    const chosenIds = new Set();
    for (const item of result.best.chosen) chosenIds.add(String(item.entry.svt.id));
    for (const entry of result.best.providerEntries) chosenIds.add(String(entry.svt.id));
    for (const entry of result.reserved) chosenIds.add(String(entry.svt.id));

    // 同人物互斥组：替补候选里也不能出现会与已入选从者冲突的版本
    const chosenExclusiveGroups = new Set();
    for (const item of result.best.chosen) if (item.entry.exclusiveGroup) chosenExclusiveGroups.add(item.entry.exclusiveGroup);
    for (const entry of result.best.providerEntries) if (entry.exclusiveGroup) chosenExclusiveGroups.add(entry.exclusiveGroup);
    for (const entry of result.reserved) if (entry.exclusiveGroup) chosenExclusiveGroups.add(entry.exclusiveGroup);

    let slotIndex = 0;
    const placedEntries = new Set();

    const place = (entry, points, formMatters = false) => {
        if (!entry || placedEntries.has(entry)) return;
        placedEntries.add(entry);
        const lockedSlot = Number(CONTEXT.servantSlotLocks?.[String(entry.svt.id)]);
        let slot;
        if (Number.isInteger(lockedSlot) && availableSlots.includes(lockedSlot) && !usedSlots.has(lockedSlot)) {
            slot = lockedSlot;
        } else {
            slot = availableSlots.find(candidate => !usedSlots.has(candidate));
        }
        if (slot === undefined) return;
        usedSlots.add(slot);

        // 同加成可选：同 Cost 桶内、扣除 15 绊辐射后点数相同的其他从者
        // 必选从者是硬约束，不能换成同加成的其他人，所以不给替代名单
        const bucket = entry.required ? null : bucketByCost.get(entry.cost);
        const seenAltIds = new Set();
        const alternatives = bucket
            ? bucket.candidates
                .filter(candidate => {
                    const candidateId = String(candidate.entry.svt.id);
                    if (exactUnweightedPoints(CONTEXT.baseBond, candidate.percent, result.best.P || 0) !== points) return false;
                    if (chosenIds.has(candidateId)) return false;
                    if (candidate.entry.exclusiveGroup && chosenExclusiveGroups.has(candidate.entry.exclusiveGroup)) return false;
                    if (seenAltIds.has(candidateId)) return false;
                    seenAltIds.add(candidateId);
                    return true;
                })
                .map(candidate => candidate.entry.svt.name)
            : [];
        team[slot] = {
            servant: entry.svt,
            formKey: entry.form.k,
            formName: entry.form.n,
            formImg: entry.form.img || null,
            formRemoteImg: entry.form.remoteImg || null,
            formMatters: !!formMatters,
            formCost: entry.cost,
            ce: null,
            extraCE: null,
            isSupport: false,
            alternatives
        };
    };

    // 按点数降序落位，保证前排拿到高收益成员；DP 回溯顺序不一定按点数
    const placements = [];
    for (const item of result.best.chosen) {
        placements.push({entry: item.entry, points: item.points, formMatters: item.formMatters, reserved: false});
    }
    for (const entry of result.reserved || []) {
        placements.push({entry, points: result.reservedPoints?.get(entry) ?? -Infinity, formMatters: false, reserved: true});
    }
    for (const entry of result.best.providerEntries) {
        placements.push({entry, points: -Infinity, formMatters: false, reserved: true});
    }
    // 同分时必选/冠位优先落前排，保证页面重算的站位与 Worker 的倍率分配一致
    placements.sort((a, b) => {
        const lockA = CONTEXT.servantSlotLocks?.[String(a.entry.svt.id)] !== undefined ? 0 : 1;
        const lockB = CONTEXT.servantSlotLocks?.[String(b.entry.svt.id)] !== undefined ? 0 : 1;
        return (lockA - lockB) || (b.points - a.points) || (Number(b.reserved) - Number(a.reserved));
    });
    for (const item of placements) place(item.entry, item.points, item.formMatters);

    // 没有收益但仍要占位的从者（必选但已满绊/待开放、冠位/活动 provider 等）


    // 礼装按顺序发放（只影响展示，不影响分数）
    const ownSlots = availableSlots.filter(slot => team[slot]);
    const ownCEPool = [...ownCEs];
    const ceLocks = CONTEXT.ceSlotLocks || {};
    const lockedCESlots = new Set();

    // 先处理指定礼装，再给其他位置发剩余礼装
    for (const [slotKey, lock] of Object.entries(ceLocks)) {
        const slot = Number(slotKey);
        if (!Number.isInteger(slot)) continue;
        if (slot === supportPos) {
            if (!team[slot]) continue;
            if (lock.kind === 'custom') {
                team[slot].ce = {name: '自定义礼装', cost: Number(lock.cost) || 0, custom: true};
                lockedCESlots.add(slot);
            } else if (lock.kind === 'bond') {
                const idx = supportCEs.findIndex(ce => ceConstraintKey(ce) === lock.key);
                if (idx >= 0) {
                    const previousMain = team[slot].ce;
                    team[slot].ce = supportCEs[idx];
                    if (team[slot].extraCE === team[slot].ce) {
                        team[slot].extraCE = previousMain && previousMain !== team[slot].ce ? previousMain : null;
                    }
                    lockedCESlots.add(slot);
                }
            }
            if (lock.extra) {
                if (lock.extra.kind === 'custom') {
                    team[slot].extraCE = {name: '自定义礼装', cost: Number(lock.extra.cost) || 0, custom: true};
                } else if (lock.extra.kind === 'bond') {
                    const extraIdx = supportCEs.findIndex(ce => ceConstraintKey(ce) === lock.extra.key);
                    if (extraIdx >= 0) team[slot].extraCE = supportCEs[extraIdx];
                }
                lockedCESlots.add(slot);
            }
            if (team[slot].ce && team[slot].extraCE && ceConstraintKey(team[slot].ce) === ceConstraintKey(team[slot].extraCE)) {
                const singleCopy = team[slot].ce.type === 'trait' || team[slot].ce.universalType === 'chaldea_lunchtime' || team[slot].ce.universalType === 'chaldea_teatime' || team[slot].ce.universalType === 'hero_portrait';
                if (singleCopy) team[slot].extraCE = null;
            }
            continue;
        }
        if (!team[slot] || team[slot].isSupport) continue;
        if (lock.kind === 'custom') {
            team[slot].ce = {name: '自定义礼装', cost: Number(lock.cost) || 0, custom: true};
            team[slot].extraCE = null;
            lockedCESlots.add(slot);
        } else if (lock.kind === 'bond') {
            const idx = ownCEPool.findIndex(ce => ceConstraintKey(ce) === lock.key);
            if (idx >= 0) {
                team[slot].ce = ownCEPool.splice(idx, 1)[0];
                team[slot].extraCE = null;
                lockedCESlots.add(slot);
            }
        }
        if (lock.extra) {
            if (lock.extra.kind === 'custom') {
                team[slot].extraCE = {name: '自定义礼装', cost: Number(lock.extra.cost) || 0, custom: true};
                lockedCESlots.add(slot);
            } else if (lock.extra.kind === 'bond') {
                const extraIdx = ownCEPool.findIndex(ce => ceConstraintKey(ce) === lock.extra.key);
                if (extraIdx >= 0) {
                    team[slot].extraCE = ownCEPool.splice(extraIdx, 1)[0];
                    lockedCESlots.add(slot);
                }
            }
        }
    }

    // 额外礼装槽按初始条件上限 ownExtraCESlots 发放：
    // 戴冠战上限 1——即使 ExtraⅠ/Ⅱ 分组的 2 名冠位同队，也只有必选（循环候选）那位拿额外槽；
    // 柱子战没有必选冠位，按队伍里的冠位从者逐个发直到上限（ownExtraCESlots > 1 时生效）
    if (modeCtx.ownExtraCESlots > 0 && ownCEPool.length > 0) {
        const candidateSlots = [];
        if (grandEntry) {
            const slot = ownSlots.find(s => String(team[s].servant.id) === String(grandEntry.svt.id));
            if (slot !== undefined) candidateSlots.push(slot);
        }
        for (const slot of ownSlots) {
            if (candidateSlots.includes(slot)) continue;
            const member = team[slot];
            if (member && isTruthyFlag(member.servant.isGrandSvt)) candidateSlots.push(slot);
        }
        let issued = 0;
        for (const slot of candidateSlots) {
            if (issued >= modeCtx.ownExtraCESlots) break;
            if (team[slot].extraCE) {
                // 该位的额外槽已被锁定礼装占用，计入上限
                issued++;
                continue;
            }
            let bestIdx = 0;
            for (let idx = 1; idx < ownCEPool.length; idx++) {
                if ((ownCEPool[idx].cost || 12) > (ownCEPool[bestIdx].cost || 12)) bestIdx = idx;
            }
            team[slot].extraCE = ownCEPool.splice(bestIdx, 1)[0];
            issued++;
        }
    }

    for (const slot of ownSlots) {
        if (lockedCESlots.has(slot)) continue;
        if (ownCEPool.length === 0) break;
        team[slot].ce = ownCEPool.shift();
    }

    return team;
}

/**
 * 全队型活动 provider：枚举「哪些 provider 入队」的子集
 * @param {Array<{svtId:string|number, percent:number}>} providers
 * @param {Array<Object>} entries
 */
function buildPartyStates(providers, entries) {
    const configs = [];
    for (const provider of providers || []) {
        const id = String(provider.svtId);
        // provider 自身不需要赚羁绊：满绊/待开放等不可升级形态也可以入队提供全队加成。
        const forms = entries.filter(entry => String(entry.svt.id) === id);
        if (forms.length === 0) continue;
        // 同一从者只保留 (Cost, 特性集合) 不同的形态：这些形态的计分/花费可能不同，需要逐个枚举；
        // 仅立绘/名称不同但 Cost 与特性相同的形态在计分上完全等价，去重避免状态膨胀。
        const byForm = new Map();
        for (const entry of forms) {
            const key = `${entry.cost}|${(entry.form.t || []).slice().sort().join(',')}`;
            if (!byForm.has(key)) byForm.set(key, entry);
        }
        const distinctForms = [...byForm.values()].sort((a, b) => b.maxRate - a.maxRate || a.cost - b.cost);
        configs.push({svtId: id, forms: distinctForms, percent: Number(provider.percent) || 0});
    }

    if (configs.length === 0) return [{entries: [], percent: 0, excluded: new Set()}];

    configs.sort((a, b) => b.percent - a.percent);
    const limited = configs.slice(0, 4);
    const others = configs.slice(4);
    const states = [];
    for (let mask = 0; mask < (1 << limited.length) && mask < MAX_PARTY_STATES; mask++) {
        let percent = 0;
        const excluded = new Set();
        const selectedForms = [];
        for (let i = 0; i < limited.length; i++) {
            if (mask & (1 << i)) {
                percent += limited[i].percent;
                selectedForms.push(limited[i].forms);
            } else {
                excluded.add(String(limited[i].svtId));
            }
        }
        for (const other of others) excluded.add(String(other.svtId));
        // provider 形态枚举：对已选 provider 的每个具体形态做笛卡尔积
        let combos = [[]];
        for (const options of selectedForms) {
            const next = [];
            for (const combo of combos) {
                for (const entry of options) next.push([...combo, entry]);
            }
            combos = next;
        }
        for (const entriesForState of combos) {
            states.push({entries: entriesForState, percent, excluded});
        }
    }
    return states;
}

/**
 * 终章柱子战：玛修算作第二部主线，「占星的旅途」给己方全队 +20% 羁绊。
 * 把「队里有没有玛修」并入 partyStates：有玛修的状态把玛修作为 mandatory 入队并 +20%，
 * 没有玛修的状态把玛修排除出候选，保证 DP 不会只算一半效果。
 */
function applyPillarMashBonusStates(states, entries, required = false) {
    const mashEntries = entries.filter(entry => String(entry.svt.id) === MASH_SERVANT_ID);
    if (mashEntries.length === 0) return states;
    const mashEntry = mashEntries[0];
    const out = [];
    for (const state of states) {
        const hasMash = (state.entries || []).some(entry => String(entry.svt.id) === MASH_SERVANT_ID);
        const baseMashBonus = Number(state.mashBonus) || 0;
        if (!required && !hasMash) {
            const excluded = new Set(state.excluded || []);
            excluded.add(MASH_SERVANT_ID);
            out.push({...state, excluded, mashBonus: baseMashBonus});
        }
        const excludedOn = new Set(state.excluded || []);
        excludedOn.delete(MASH_SERVANT_ID);
        out.push({
            ...state,
            percent: (Number(state.percent) || 0) + MASH_PILLAR_MAIN_STORY_PERCENT,
            // 记录玛修 +20% 独立于活动 provider 百分比：上界剪枝需要把两者分开（provider 可能被精确计分额外计入）
            mashBonus: baseMashBonus + MASH_PILLAR_MAIN_STORY_PERCENT,
            entries: hasMash ? [...state.entries] : [...(state.entries || []), mashEntry],
            excluded: excludedOn
        });
    }
    return out;
}

// ==================== 准备阶段：与分片、DP 无关的共享预处理 ====================
// 由「准备 Worker」计算一次，结果（含组合）发给各 DP Worker；直接调用 optimize(payload) 时
// 也会走这里（保持测试/单线程调用方式不变）。
function prepareOptimization(payload) {
    const {
        costLimit,
        ceSlotLimit,
        supportCEPool,
        servantPool,
        cePool,
        mode = 'normal',
        selectedClass = '',
        grandServants = [],
        currentEvents = [],
        supportSlot = null,
        inactiveSlots = [],
        disableFriendSupport = false,
        servantSlotLocks = {},
        ceSlotLocks = {},
        userOptions = {}
    } = payload || {};

    const baseBond = Math.max(1, Number((payload && payload.baseBond) ?? userOptions.baseBond) || 1000);
    const activeIds = new Set(Array.from(userOptions.activeEventIds || []).map(String));
    const inactiveSet = new Set((inactiveSlots || []).map(Number).filter(i => i >= 0 && i < 6));
    const activePositions = [0, 1, 2, 3, 4, 5].filter(i => !inactiveSet.has(i));
    // 被己方从者槽位锁定的槽位不能作为助战位
    const lockedOwnSlots = new Set();
    for (const [slot, lock] of Object.entries(servantSlotLocks || {})) {
        if (lock && lock.svtId !== undefined) {
            const lockSlot = Number(slot);
            if (Number.isInteger(lockSlot)) lockedOwnSlots.add(lockSlot);
        }
    }
    const fixedSupportSlot = !disableFriendSupport
        && Number.isInteger(supportSlot) && supportSlot >= 0 && supportSlot < 6
        && activePositions.includes(supportSlot) && !lockedOwnSlots.has(supportSlot)
        ? supportSlot
        : null;
    // 未固定从者但锁了第二张礼装：该位置必须能同时装备两张礼装，只能由冠位从者占据。
    // 这类槽位不能作为助战位，并且不能把第二礼装锁落到普通从者身上。
    const extraOwnSlots = [];
    if (mode === 'grand' || mode === 'pillar') {
        for (const [slotKey, lock] of Object.entries(ceSlotLocks || {})) {
            const slot = Number(slotKey);
            if (!Number.isInteger(slot) || !activePositions.includes(slot)) continue;
            if (!lock || !lock.extra) continue;
            if (slot === fixedSupportSlot) continue;
            if (lockedOwnSlots.has(slot)) continue;
            extraOwnSlots.push(slot);
        }
        extraOwnSlots.sort((a, b) => a - b);
        for (const slot of extraOwnSlots) lockedOwnSlots.add(slot);
    }
    let possibleSupportPositions = [];
    if (!disableFriendSupport) {
        if (Number.isInteger(supportSlot) && supportSlot >= 0 && supportSlot < 6) {
            // 固定助战位：只允许该位，且必须可用、未被己方从者锁定
            possibleSupportPositions = [supportSlot].filter(pos => activePositions.includes(pos) && !lockedOwnSlots.has(pos));
        } else {
            // 未固定助战位：原来默认前3后1（slot2/slot3）；当禁用/系统位或槽位锁占用时，
            // 在当前空闲可用槽里为前排、后排各保留一个候选（优先原位置2/3，否则取该排最靠近的可用槽）。
            // 只有某排被占满才去掉该排候选；全排占满时候选为空。
            const freeSupportSlots = activePositions.filter(pos => !lockedOwnSlots.has(pos));
            const freeFront = freeSupportSlots.filter(pos => pos < 3);
            const freeBack = freeSupportSlots.filter(pos => pos >= 3);
            if (freeFront.length > 0) possibleSupportPositions.push(freeFront.includes(2) ? 2 : freeFront[freeFront.length - 1]);
            if (freeBack.length > 0) possibleSupportPositions.push(freeBack.includes(3) ? 3 : freeBack[0]);
        }
    }
    if (activePositions.length === 0) {
        return {earlyResult: {topResults: [{totalScore: 0, team: new Array(6).fill(null), supportCEs: [], supportPos: 0}], evaluationCount: 1, dupSkipped: 0, cePruned: 0}};
    }
    // 己方可用从者位 = 可用位 − 好友助战位（禁用好友助战时为 0）
    const supportSlotCount = disableFriendSupport ? 0 : 1;
    const ownServantSlots = Math.max(0, activePositions.length - supportSlotCount);
    // 计分用的助战位：禁用好友助战时用 null 表示「没有助战位」，
    // 这样 buildTeamPlan 的 availableSlots 不会白扣一个位置，位次倍率也会给满 6 个
    const supportScoringPositions = disableFriendSupport ? [null] : possibleSupportPositions;

    // ==================== 搜索约束 ====================
    const constraints = payload.constraints || {};
    const requiredSvtIds = new Set((constraints.requiredServantIds || []).map(String));
    const excludedSvtIds = new Set((constraints.excludedServantIds || []).map(String));
    const formOverrides = constraints.formOverrides || {};
    const ownCEConstraint = constraints.ownCE || {};
    const supportCEConstraint = constraints.supportCE || {};

    const requiredOwnCECounts = buildRequiredCECounts(ownCEConstraint.required);
    const excludedOwnCEKeys = new Set((ownCEConstraint.excluded || []).map(ceConstraintKey).filter(Boolean));
    for (const key of requiredOwnCECounts.keys()) excludedOwnCEKeys.delete(key);
    const requiredSupportCECounts = buildRequiredCECounts(supportCEConstraint.required);
    const excludedSupportCEKeys = new Set((supportCEConstraint.excluded || []).map(ceConstraintKey).filter(Boolean));
    for (const key of requiredSupportCECounts.keys()) excludedSupportCEKeys.delete(key);

    const reject = (reason) => ({constraintError: reason});
    if (mode === 'grand' && extraOwnSlots.length > 1) {
        return reject('戴冠战只能固定一个位置的第二张礼装');
    }
    if (mode === 'pillar' && extraOwnSlots.length > 1) {
        return reject('柱子战未固定从者时最多只能为一个位置保留第二张礼装，请固定其余位置的冠位从者');
    }
    // ==================== 初始条件参数 ====================
    // mode 只在这里换算成一组初始条件，下游一律使用这些参数——
    // 普通 / 戴冠 / 柱子战的差异都只是这组初始条件取值的不同，不再散落 mode 分支：
    // - grandClassFilter:      从者池按所选职阶过滤（戴冠战限定职阶，普通/柱子战为空）
    // - requireGrandMandatory: 必选恰好 1 名职阶内冠位从者（按候选×形态循环求解）
    // - ownExtraCESlots:       队内额外礼装位**上限**（戴冠战固定 1：ExtraⅠ/Ⅱ 分组即使 2 名冠位
    //                           同队也只有 1 个额外槽生效；柱子战随场上冠位数、以己方位数封顶）
    // - supportExtraCESlots:   助战多出的礼装位数；supportIsGrand: 助战按冠位处理
    const modeCtx = {
        grandClassFilter: mode === 'grand' ? (selectedClass || '') : '',
        requireGrandMandatory: mode === 'grand',
        // 柱子战：每个上场冠位从者各多 1 个礼装位 → 队内额外礼装位上限 = 己方从者位数（全员冠位时即 12 槽）
        ownExtraCESlots: mode === 'grand' ? 1 : (mode === 'pillar' ? ownServantSlots : 0),
        supportExtraCESlots: mode === 'grand' || mode === 'pillar' ? 1 : 0,
        supportIsGrand: mode === 'grand' || mode === 'pillar',
        // 柱子战的额外礼装位数随「队伍里有几个冠位」变化（0..己方位数），g 状态维与
        // 桶候选的冠位保底只在该模式激活；普通/戴冠免费额度恒定，不受影响
        variableExtraSlots: mode === 'pillar'
    };
    // 每个己方冠位从者额外多一个礼装槽（页面侧 ceSlotLimit 按同一规则同步）
    const grandOwnCount = modeCtx.ownExtraCESlots;
    // 精确计分的统一入参：页面结算函数需要与 Worker 相同的 baseBond（payload 级）与全队型活动加成
    // 占星茶壶对所有收益者的最终点数统一 ×2，不会改变任何方案的相对排序；
    // Worker 内部保持原来的未翻倍口径，以便所有上界、阈值与批次剪枝继续一致。
    // 页面最终展示时会重新按真实口径结算（含茶壶）。
    const exactScoreOptions = {...userOptions, baseBond, mode, useTeaPot: false};
    const partyProvidersForScoring = payload.partyProviders;
    const ownCESlotLimit = Number.isInteger(ceSlotLimit)
        ? Math.max(0, Math.min(ownServantSlots + grandOwnCount, ceSlotLimit))
        : (ownServantSlots + grandOwnCount);
    if (requiredSvtIds.size > ownServantSlots) return reject('必选从者超过可用己方位置数，无法组队');

    // 第二部终章柱子战系统限制：从者只到所罗门（按 collectionNo）；缺少序号的测试数据不拦。
    const servantPoolForMode = mode === 'pillar'
        ? (servantPool || []).filter(svt => isServantAllowedInMode(svt, mode))
        : (servantPool || []);

    // 礼装池先剔除「排除」项；必选/排除同时勾选时以必选为准（页面侧也会互斥）
    const rawOwnCEPool = (cePool || []).filter(ce => !ce.custom && !excludedOwnCEKeys.has(ceConstraintKey(ce))
        && isCEAllowedInMode(ce, mode));
    const rawSupportPool = supportCEPool && supportCEPool.length > 0 ? supportCEPool : [{
        type: 'none', name: '无礼装', bonusRate: 0, cost: 0
    }];
    const customSupportLock = Object.entries(ceSlotLocks).some(([slot, lock]) => Number(slot) === supportSlot && lock.kind === 'custom');
    const finalSupportCEPool = (disableFriendSupport || customSupportLock)
        ? [{type: 'none', name: '无礼装', bonusRate: 0, cost: 0}]
        : rawSupportPool.filter(ce => ce.type === 'none'
            || (!excludedSupportCEKeys.has(ceConstraintKey(ce)) && isCEAllowedInMode(ce, mode)));

    // 必选礼装必须真的在池子里、且数量够（否则约束永远无法满足，直接给出原因）
    const ownPoolCounts = countCEPoolByKey(rawOwnCEPool);
    let requiredOwnTotal = 0;
    for (const [key, need] of requiredOwnCECounts) {
        requiredOwnTotal += need;
        if ((ownPoolCounts.get(key) || 0) < need) {
            return reject(`必选己方礼装不在当前礼装池中：${key}`);
        }
    }
    if (requiredOwnTotal > ownCESlotLimit) return reject('必选己方礼装数量超过礼装位上限');

    // 助战按冠位处理时多 1 个礼装位（戴冠战/柱子战），禁用好友助战则没有助战礼装位
    const supportSlots = disableFriendSupport ? 0 : 1 + modeCtx.supportExtraCESlots;
    const supportPoolCounts = countCEPoolByKey(finalSupportCEPool);
    let requiredSupportTotal = 0;
    for (const [key, need] of requiredSupportCECounts) {
        requiredSupportTotal += need;
        if ((supportPoolCounts.get(key) || 0) < need) {
            return reject(`必选助战礼装不在当前礼装池中：${key}`);
        }
    }
    if (requiredSupportTotal > supportSlots) return reject('必选助战礼装数量超过助战礼装位');

    // 职阶约束：必选职阶 = 只允许这些；排除职阶 = 从允许集合里去掉
    const classConstraints = constraints.classConstraints || {};
    const allowedClassKeys = buildAllowedClassKeys(classConstraints);
    if (allowedClassKeys.size === 0) return reject('职阶约束排除了所有职阶');
    for (const id of requiredSvtIds) {
        const svt = servantPoolForMode.find(item => String(item.id) === id);
        if (svt && !allowedClassKeys.has(classKeyOf(svt))) {
            return reject(`必选从者 ${svt.name || id} 的职阶被职阶约束排除`);
        }
    }

    let entries = buildEntries(servantPoolForMode, userOptions, {
        requiredServantIds: requiredSvtIds,
        excludedServantIds: excludedSvtIds,
        formOverrides,
        allowedClassKeys
    }, mode);
    // 职阶限定兜底：页面已按所选职阶过滤过池子，但 payload 是外部输入，
    // 这里按同一套 matchGrandClassFor 再校验一次（初始条件没带职阶限定时不改变行为）
    if (modeCtx.grandClassFilter) {
        const grandFiltered = entries.filter(entry => matchGrandClassFor(entry.svt.className, modeCtx.grandClassFilter));
        if (grandFiltered.length === 0) return reject(`当前从者池中没有符合戴冠战职阶「${modeCtx.grandClassFilter}」的从者`);
        entries = grandFiltered;
    }
    const {traitIndex, rates} = buildTraitIndex(rawOwnCEPool, finalSupportCEPool);
    applyEntryMasks(entries, traitIndex, rates);

    // 必选从者 -> 它的所有可用形态；指定形态后这里只剩一个
    const requiredBySvt = new Map();
    for (const entry of entries) {
        if (!entry.required) continue;
        const key = String(entry.svt.id);
        if (!requiredBySvt.has(key)) requiredBySvt.set(key, []);
        requiredBySvt.get(key).push(entry);
    }
    for (const id of requiredSvtIds) {
        if (!requiredBySvt.has(id)) return reject(`必选从者不在当前可选的从者池中（ID ${id}）`);
    }

    // 池内没有任何形态能吃到某张特性礼装时，它对分数的贡献恒为 0，只会白占礼装位和 Cost；
    // 直接从候选里删掉（必选礼装保留），可以省掉大量无效的礼装组合枚举。
    const usedTraitMask = entries.reduce((mask, entry) => mask | entry.mask, 0);
    const isDeadTraitCE = (ce) => {
        if (!ce || ce.type !== 'trait') return false;
        const idx = traitIndex.get(ce.trait);
        if (idx === undefined) return false;
        return (usedTraitMask & (1 << idx)) === 0;
    };
    const ownCEPoolSource = rawOwnCEPool.filter(ce => !isDeadTraitCE(ce) || requiredOwnCECounts.has(ceConstraintKey(ce)));
    const supportCEPoolSource = finalSupportCEPool.filter(ce => ce.type === 'none' || !isDeadTraitCE(ce) || requiredSupportCECounts.has(ceConstraintKey(ce)));

    // 英灵肖像（固定 +50）对每个从者是同一个常数，不改变骨架内的选人排序：
    // 不放进礼装组合枚举（否则每种组合都要多翻一倍），而是在每个「还塞得下」的配置上
    // 单独加一条 +50 分支，并把这张礼装补进队伍方案里，保证页面结算与 Worker 一致。
    // 但被用户「必选」时必须留在枚举里参与组合过滤，不能走这条分支。
    const portraitCE = ownCEPoolSource.find(ce => ce && ce.universalType === 'hero_portrait') || null;
    const portraitRequired = !!portraitCE && requiredOwnCECounts.has(ceConstraintKey(portraitCE));
    const portraitBranchEnabled = !!portraitCE && !portraitRequired;
    const ownCEPoolBase = portraitBranchEnabled ? ownCEPoolSource.filter(ce => ce !== portraitCE) : ownCEPoolSource;
    const useCEDominance = payload.cedominance !== false;
    let cePruned = 0;

    // 礼装池级剪枝：2.5% 会被 5%/午餐/午茶完全替代，助战 5%/2.5% 同理
    let ownCEPool = ownCEPoolBase;
    let supportCEPoolPruned = supportCEPoolSource;
    if (useCEDominance) {
        const ownBefore = ownCEPool.length;
        ownCEPool = pruneDominatedUniversalPool(ownCEPool, ownCESlotLimit, requiredOwnCECounts, false);
        cePruned += ownBefore - ownCEPool.length;
        const supportBefore = supportCEPoolPruned.length;
        supportCEPoolPruned = pruneDominatedUniversalPool(supportCEPoolPruned, supportSlots, requiredSupportCECounts, true);
        cePruned += supportBefore - supportCEPoolPruned.length;
    }

    // 礼装支配链：同 Cost 内「覆盖集合包含且加成不低」的礼装可以互相替换
    const ownCEDominance = useCEDominance ? buildCEDominance(ownCEPool, entries, traitIndex, requiredOwnCECounts.keys(), false) : null;
    const supportCEDominance = useCEDominance ? buildCEDominance(supportCEPoolPruned, entries, traitIndex, requiredSupportCECounts.keys(), true) : null;

    const supportCombosRaw = expandSupportCECombos(supportCEPoolPruned, supportSlots);
    let supportCombos = requiredSupportCECounts.size > 0
        ? supportCombosRaw.filter(combo => comboMeetsRequiredCEs(combo, requiredSupportCECounts))
        : supportCombosRaw;
    if (supportCEDominance) {
        const before = supportCombos.length;
        supportCombos = supportCombos.filter(combo => !comboIsDominated(combo, supportCEDominance));
        cePruned += before - supportCombos.length;
    }
    supportCombos = supportCombos.filter(combo => {
        const seen = new Set();
        for (const ce of combo) {
            const singleCopy = isSingleCopySupportCE(ce);
            if (!singleCopy) continue;
            const key = ceConstraintKey(ce);
            if (seen.has(key)) return false;
            seen.add(key);
        }
        return true;
    });
    // A3：基础羁绊 > 500 时，助战组合里的英灵肖像（固定 +50）必定不优于换成午餐(+10%)/午茶(+15%)。
    // 每名正收益成员的百分比增益 floor(baseBond·10/100) ≥ 50，且百分比乘在行倍率(≥1.0)之前，
    // 固定 +50 加在倍率之外，因此替换后逐成员点数不降（最坏持平）。零收益成员与辐射提供者
    // 在计分时被跳过、不计 direct，也不吃百分比，故整队分数同样不降。
    // 只在池里还有「未被本组合占用」的午餐/午茶、且肖像非必选时才剪：这保证替换组合一定能
    // 通过必选/单副本过滤进入最终列表（若它被通用支配剪掉，其支配链末端也逐成员不劣）。
    if (baseBond > 500) {
        const portraitKeys = new Set();
        for (const ce of supportCEPoolPruned) {
            if (ce && ce.universalType === 'hero_portrait') portraitKeys.add(ceConstraintKey(ce));
        }
        const portraitRequired = [...portraitKeys].some(key => requiredSupportCECounts.has(key));
        if (portraitKeys.size > 0 && !portraitRequired) {
            const twinKeys = new Set();
            for (const ce of supportCEPoolPruned) {
                if (ce && (ce.universalType === 'chaldea_lunchtime' || ce.universalType === 'chaldea_teatime')) {
                    twinKeys.add(ceConstraintKey(ce));
                }
            }
            if (twinKeys.size > 0) {
                const before = supportCombos.length;
                supportCombos = supportCombos.filter(combo => {
                    if (!combo.some(ce => ce && ce.universalType === 'hero_portrait')) return true;
                    const usedKeys = new Set(combo.map(ce => ceConstraintKey(ce)));
                    // 替换 = 去肖像 + 加一张池里未被本组合占用的午餐/午茶；占满则无合法替换，保留
                    return ![...twinKeys].some(key => !usedKeys.has(key));
                });
                cePruned += before - supportCombos.length;
            }
        }
    }
    if (supportCombos.length === 0) return reject('助战礼装约束下没有可用组合');

    // 交叉剪枝（B）预处理：对每个助战组合记录「可被己方换入的特性礼装 A」候选。
    // 剪枝成立需要三个守恒条件，缺一不可，全部在此逐组合卡死：
    //  1) 组合外还有空闲的午餐/午茶 —— 覆盖人数偏少时「A→午餐」是等价更优的替代；
    //     没有它，「A 至少覆盖一半从者位」的前提不成立，低覆盖队伍会被误剪。
    //  2) A 也在己方礼装池里 —— 换入 A 得到的己方组合才存在，才能当替代方案。
    //  3) A 不是助战必选 —— 否则替换组合过不了必选过滤，进不了最终列表。
    // cost 取己方池里 A 的价格，用于匹配「同 Cost 的通用礼装 B」。
    const ownTraitPoolCosts = new Map();
    for (const ce of ownCEPool) {
        if (ce && ce.type === 'trait' && ce.trait) ownTraitPoolCosts.set(ceConstraintKey(ce), ce.cost || 12);
    }
    const supportTwinPoolKeys = new Set();
    for (const ce of supportCEPoolPruned) {
        if (ce && (ce.universalType === 'chaldea_lunchtime' || ce.universalType === 'chaldea_teatime')) {
            supportTwinPoolKeys.add(ceConstraintKey(ce));
        }
    }
    // 取整安全下界：floor 的逐成员误差 <1 点、全队合计 <N 点，名义增益必须 ≥ N 才保证不丢最优。
    // 最紧的是「A→午餐」替代表分支，其名义增益 = baseBond×(N−2k)/10 ≥ baseBond/10，
    // 需 ≥ N，故 baseBond ≥ 10×己方从者位数时才启用交叉剪枝（实际羁绊值远高于此）。
    const ownSlotBound = Math.max(1, activePositions.length - supportSlotCount);
    const crossBaseSafe = baseBond / 10 >= ownSlotBound;
    const supportCrossMeta = !crossBaseSafe ? supportCombos.map(() => []) : supportCombos.map(combo => {
        const usedKeys = new Set(combo.map(ce => ceConstraintKey(ce)));
        if (![...supportTwinPoolKeys].some(key => !usedKeys.has(key))) return [];
        const list = [];
        for (const ce of combo) {
            if (!ce || ce.type !== 'trait' || !ce.trait) continue;
            const key = ceConstraintKey(ce);
            const cost = ownTraitPoolCosts.get(key);
            if (cost === undefined || requiredSupportCECounts.has(key)) continue;
            list.push({key, cost});
        }
        return list;
    });

    const formsBySvt = new Map();
    for (const entry of entries) {
        const key = String(entry.svt.id);
        if (!formsBySvt.has(key)) formsBySvt.set(key, []);
        formsBySvt.get(key).push(entry);
    }

    const groups = new Map();
    for (const entry of entries) {
        if (!groups.has(entry.cost)) groups.set(entry.cost, []);
        groups.get(entry.cost).push(entry);
    }
    // 活动自身加成与特性礼装加成同属该形态的理论加成，参与评分与上界计算。
    const eventSelfBonus = buildEventSelfBonus(currentEvents, activeIds);
    // 上界剪枝要按形态取活动自身加成；直接挂在形态上，避免每个上下文重复查 Map
    for (const entry of entries) {
        entry.eventSelfBonus = eventSelfBonus.get(entry.svtKey) || 0;
    }
    // DP 身份冲突位：只标记「同一从者有多个 Cost 形态（可能被不同 Cost 桶各选一次）」和
    // 「互斥组跨多个 Cost 桶」。同一 Cost 桶内的互斥已由 groupPicks / candidateMap 按 svtKey 处理；
    // 同 Cost 的互斥组也由 groupPicks 保证只留一个候选，不需要 DP 状态位。
    // 普通/戴冠不截断后这类冲突形态都可能出现，提前在 DP 状态里规避，避免回溯后才发现冲突丢弃最优解。
    const conflictKeys = [];
    {
        const costsBySvt = new Map();
        const costsByGroup = new Map();
        for (const [cost, list] of groups) {
            for (const entry of list) {
                let svtCosts = costsBySvt.get(entry.svtKey);
                if (!svtCosts) { svtCosts = new Set(); costsBySvt.set(entry.svtKey, svtCosts); }
                svtCosts.add(cost);
                if (entry.exclusiveGroup) {
                    let groupCosts = costsByGroup.get(entry.exclusiveGroup);
                    if (!groupCosts) { groupCosts = new Set(); costsByGroup.set(entry.exclusiveGroup, groupCosts); }
                    groupCosts.add(cost);
                }
            }
        }
        for (const [svtKey, costs] of costsBySvt) {
            if (costs.size > 1) conflictKeys.push('svt:' + svtKey);
        }
        for (const [group, costs] of costsByGroup) {
            if (costs.size > 1) conflictKeys.push('group:' + group);
        }
        if (conflictKeys.length > 0) {
            const bitByKey = new Map(conflictKeys.map((key, i) => [key, 1 << i]));
            for (const entry of entries) {
                let mask = 0;
                const svtBit = bitByKey.get('svt:' + entry.svtKey);
                if (svtBit) mask |= svtBit;
                if (entry.exclusiveGroup) {
                    const groupBit = bitByKey.get('group:' + entry.exclusiveGroup);
                    if (groupBit) mask |= groupBit;
                }
                entry.dpConflictMask = mask;
            }
        }
    }
    const dpConflictKeyCount = conflictKeys.length;

    // 池内冠位从者（按从者去重）：柱子战免费额外礼装位的上界与 DP g 状态维上界都由它决定
    const grandPoolIds = new Set();
    for (const entry of entries) {
        if (entry.isGrand) grandPoolIds.add(entry.svtKey);
    }


    // 冠位候选：七骑单职阶按游戏设定只有 1 名冠位（数据保证）；ExtraⅠ/Ⅱ 分组可能 2 名同组
    // 冠位同时上场，所以不排除第二名——额外礼装位由 buildTeamPlan 按 ownExtraCESlots 上限只发 1 个
    const grandCandidates = modeCtx.requireGrandMandatory
        ? (grandServants || []).filter(svt => svt && (!modeCtx.grandClassFilter || matchGrandClassFor(svt.className, modeCtx.grandClassFilter)))
        : [];

    let partyStates = buildPartyStates(payload.partyProviders || [], entries);
    if (mode === 'pillar') {
        const mashRequired = requiredSvtIds.has(MASH_SERVANT_ID)
            || Object.values(servantSlotLocks || {}).some(lock => lock && String(lock.svtId) === MASH_SERVANT_ID);
        partyStates = applyPillarMashBonusStates(partyStates, entries, mashRequired);
    }

    // ==================== 共享预处理：与分片无关，单 Worker 内只做一次 ====================
    // 礼装组合只枚举一次，选人交给桶背包 DP；分片只决定后面每个 Worker 处理哪些组合
    const activeOwnSlotCount = Math.max(0, activePositions.length - supportSlotCount);
    const dpPool = [...ownCEPool];
    if (portraitBranchEnabled) dpPool.push(portraitCE);
    dpPool.sort((a, b) => getCEBonusValue(b, false) - getCEBonusValue(a, false));
    // 最坏情况的免费额外礼装位数：戴冠战固定 1（必选冠位恒在队）；柱子战 = min(上限, 己方位, 池内冠位)；普通 0
    const maxFreeSlots = modeCtx.requireGrandMandatory
        ? Math.min(1, modeCtx.ownExtraCESlots)
        : Math.min(modeCtx.ownExtraCESlots, activeOwnSlotCount, grandPoolIds.size);
    const maxCEPrice = dpPool.reduce((max, ce) => Math.max(max, ce.cost || 12), 0);
    // 组合张数上限 = 己方从者位 + 实际可能的额外礼装位（柱子战按池内冠位数收紧，防组合爆炸）
    const comboSizeLimit = Math.min(ownCESlotLimit, activeOwnSlotCount + maxFreeSlots);
    // 按「礼装类型 × 张数」枚举：与旧的按条目子集枚举产生完全相同的组合集合
    //（组合键本来就是类型多重集），但跳过同类型副本的重复排列——礼装位上限升到 12 后
    // 条目级子集枚举会组合爆炸
    const dpTypes = [];
    {
        const byId = new Map();
        for (const ce of dpPool) {
            const idKey = ceIdentityKey(ce);
            const found = byId.get(idKey);
            if (found) found.count++;
            else byId.set(idKey, {ce, count: 1});
        }
        dpTypes.push(...byId.values());
    }
    // 礼装组合枚举：按「礼装类型 × 张数」DFS，每个多重集恰好生成一次（不需要再去重）。
    // 支配剪枝提前到 DFS 层：把被支配类型排在支配者之后（支配关系是严格偏序、无环），
    // 选到被支配类型时若还有支配者副本没用上，包含它的任何组合都能被替换成更优组合 → 跳过该分支。
    // 旧做法是在每个节点都调用 comboIsDominated + 字符串 key 去重（柱子战场景 65k 节点里 98% 被过滤）。
    const allCombos = [];
    {
        const typeKeys = dpTypes.map(type => ceConstraintKey(type.ce));
        const keyIdOf = new Map();
        const keyIdList = [];
        for (const key of typeKeys) {
            if (!keyIdOf.has(key)) {
                keyIdOf.set(key, keyIdList.length);
                keyIdList.push(key);
            }
        }
        let typeKeyId = typeKeys.map(key => keyIdOf.get(key));
        let keyPoolCounts = new Array(keyIdList.length).fill(0);
        for (let i = 0; i < dpTypes.length; i++) keyPoolCounts[typeKeyId[i]] += dpTypes[i].count;

        // 支配关系：dominators[bKey] = Set(aKey)。建立 a(支配者) → b(被支配者) 的边，
        // 拓扑排序保证所有支配者都排在它支配的类型之前，这样选到被支配类型时支配者用量已经定死。
        let dominanceComplete = !!ownCEDominance;
        if (ownCEDominance) {
            const edges = Array.from({length: dpTypes.length}, () => []);
            const edgeSeen = Array.from({length: dpTypes.length}, () => new Set());
            const indegree = new Array(dpTypes.length).fill(0);
            for (const [bKey, dominatorKeys] of ownCEDominance.dominators) {
                const bKeyId = keyIdOf.get(bKey);
                if (bKeyId === undefined) continue;
                for (const aKey of dominatorKeys) {
                    const aKeyId = keyIdOf.get(aKey);
                    if (aKeyId === undefined) {
                        // 支配者不在当前礼装类型集合里（理论上不该发生）：保守地放弃 DFS 层剪枝，
                        // 回落到每个组合的 comboIsDominated 检查
                        dominanceComplete = false;
                        continue;
                    }
                    for (let bIdx = 0; bIdx < dpTypes.length; bIdx++) {
                        if (typeKeyId[bIdx] !== bKeyId) continue;
                        for (let aIdx = 0; aIdx < dpTypes.length; aIdx++) {
                            if (typeKeyId[aIdx] !== aKeyId || aIdx === bIdx) continue;
                            if (edgeSeen[aIdx].has(bIdx)) continue;
                            edgeSeen[aIdx].add(bIdx);
                            edges[aIdx].push(bIdx);
                            indegree[bIdx]++;
                        }
                    }
                }
            }
            if (dominanceComplete) {
                const done = new Array(dpTypes.length).fill(false);
                const order = [];
                let remaining = dpTypes.length;
                while (remaining > 0) {
                    let next = -1;
                    for (let i = 0; i < dpTypes.length; i++) {
                        if (!done[i] && indegree[i] === 0) { next = i; break; }
                    }
                    if (next < 0) { dominanceComplete = false; break; }
                    done[next] = true;
                    remaining--;
                    order.push(next);
                    for (const b of edges[next]) indegree[b]--;
                }
                if (dominanceComplete) {
                    const reordered = order.map(idx => dpTypes[idx]);
                    for (let i = 0; i < reordered.length; i++) dpTypes[i] = reordered[i];
                }
            }
        }
        // 重排后重建类型到 key id 的映射，并算出每个类型是否可以在 DFS 中被跳过
        typeKeyId = dpTypes.map(type => keyIdOf.get(ceConstraintKey(type.ce)));
        keyPoolCounts = new Array(keyIdList.length).fill(0);
        for (let i = 0; i < dpTypes.length; i++) keyPoolCounts[typeKeyId[i]] += dpTypes[i].count;
        const dominatorKeyIds = dpTypes.map(type => {
            if (!dominanceComplete || !ownCEDominance) return null;
            const key = ceConstraintKey(type.ce);
            if (ownCEDominance.requiredKeys.has(key)) return null;
            const dominatorKeys = ownCEDominance.dominators.get(key);
            if (!dominatorKeys || dominatorKeys.size === 0) return null;
            const ids = [];
            for (const dominatorKey of dominatorKeys) {
                const id = keyIdOf.get(dominatorKey);
                if (id !== undefined) ids.push(id);
            }
            return ids.length > 0 ? ids : null;
        });

        // 低加成通用礼装剪枝（有免 Cost 礼装位的模式：柱子战 / 戴冠战）：
        // 组合里加成 ≤2.5% 的纯百分比通用礼装（非必选）超过己方从者位数 m 时，任意分配下
        // 从者位最多放 m 张，必有超出部分落在免 Cost 礼装位上；而净价按「最贵 n 张免费」计
        // （n ≤ maxFreeSlots），被换走的那张必然在最贵 n 张里，换成池中加成更高的午餐/5% 后
        // 原价与免费前缀同增、净价不升，且每名成员百分比严格更高 → 该组合必不优于替换组合。
        const isLowBonusUniversal = (ce) => !!ce && ce.type === 'universal'
            && getCEDirectValue(ce) === 0 && getCEBonusValue(ce, false) <= 0.025 + 1e-9;
        const betterUniversalKeys = new Set();
        if (maxFreeSlots > 0) {
            for (const type of dpTypes) {
                const ce = type.ce;
                if (!ce || ce.type !== 'universal' || getCEDirectValue(ce) !== 0) continue;
                if (getCEBonusValue(ce, false) < 0.05 - 1e-9) continue;
                betterUniversalKeys.add(ceConstraintKey(ce));
            }
        }

        const addCombo = (ces) => {
            const prices = ces.map(ce => ce.cost || 12);
            const rawSum = prices.reduce((sum, p) => sum + p, 0);
            // freePrefix[g] = 组合里最贵 g 张的价格之和（g 超出组合长度时取全长，净价 0）
            const sortedDesc = [...prices].sort((a, b) => b - a);
            const freePrefix = [0];
            for (const price of sortedDesc) freePrefix.push(freePrefix[freePrefix.length - 1] + price);
            // 最多 maxFreeSlots 个额外礼装位全按免费算，净价仍超 Cost 才剪枝
            if (rawSum - freePrefix[Math.min(maxFreeSlots, freePrefix.length - 1)] > costLimit) return;
            if (requiredOwnCECounts.size > 0 && !comboMeetsRequiredCEs(ces, requiredOwnCECounts)) return;
            // 正常情况下支配剪枝已在 DFS 层完成；只有保守回落的场景才需要逐组合检查
            if (ownCEDominance && !dominanceComplete && comboIsDominated(ces, ownCEDominance)) return;
            // 低加成通用礼装超过从者位数 → 至少一张在免 Cost 位上，可换成池里更高的午餐/5%
            if (betterUniversalKeys.size > 0) {
                let lowCount = 0;
                for (const ce of ces) {
                    if (isLowBonusUniversal(ce) && !requiredOwnCECounts.has(ceConstraintKey(ce))) lowCount++;
                }
                if (lowCount > activeOwnSlotCount) {
                    const keyCount = new Map();
                    for (const ce of ces) {
                        const key = ceConstraintKey(ce);
                        if (key) keyCount.set(key, (keyCount.get(key) || 0) + 1);
                    }
                    for (const key of betterUniversalKeys) {
                        if ((keyCount.get(key) || 0) < (keyPoolCounts[keyIdOf.get(key)] || 0)) return;
                    }
                }
            }
            allCombos.push({ces, ceCost: rawSum, freePrefix});
        };
        const usedCounts = new Int32Array(keyIdList.length);
        const picked = [];
        const dfsCombos = (start, cost) => {
            addCombo([...picked]);
            if (picked.length >= comboSizeLimit) return;
            for (let i = start; i < dpTypes.length; i++) {
                const {ce, count} = dpTypes[i];
                // 被支配类型：若还有任一支配者副本没用上，包含该类型的组合都不是最优，直接跳过整个分支
                const domIds = dominatorKeyIds[i];
                if (domIds) {
                    let pruned = false;
                    for (const domId of domIds) {
                        if (usedCounts[domId] < keyPoolCounts[domId]) { pruned = true; break; }
                    }
                    if (pruned) continue;
                }
                const price = ce.cost || 12;
                const maxN = Math.min(count, comboSizeLimit - picked.length);
                for (let n = 1; n <= maxN; n++) {
                    const newCost = cost + price * n;
                    // 前缀净价乐观下界：即使把最贵的 G 张全算免费仍超限才剪
                    //（普通模式 G=0，与旧的原价剪枝完全一致）
                    if (newCost - maxFreeSlots * maxCEPrice > costLimit) break;
                    for (let k = 0; k < n; k++) picked.push(ce);
                    usedCounts[typeKeyId[i]] += n;
                    dfsCombos(i + 1, newCost);
                    usedCounts[typeKeyId[i]] -= n;
                    for (let k = 0; k < n; k++) picked.pop();
                }
            }
        };
        dfsCombos(0, 0);
    }

    // 必选从者 / 活动 provider 作为 mandatory 的 DP 路径（约束场景，结构更直接）
    const requiredLists = [...requiredBySvt.values()];
    const requiredAssignments = [];
    const buildRequiredAssignments = (index, chosen) => {
        if (index === requiredLists.length) {
            requiredAssignments.push([...chosen]);
            return;
        }
        for (const entry of requiredLists[index]) {
            if (chosen.some(item => item.svtKey === entry.svtKey)) continue;
            if (entry.exclusiveGroup && chosen.some(item => item.exclusiveGroup === entry.exclusiveGroup)) continue;
            chosen.push(entry);
            buildRequiredAssignments(index + 1, chosen);
            chosen.pop();
        }
    };
    buildRequiredAssignments(0, []);
    return {
        modeCtx,
        costLimit,
        baseBond,
        activePositions,
        supportSlotCount,
        ownServantSlots,
        supportScoringPositions,
        activeOwnSlotCount,
        inactiveSlots: [...inactiveSet],
        ceSlotLocks,
        extraOwnSlots,
        disableFriendSupport: !!disableFriendSupport,
        servantSlotLocks,
        exactScoreOptions,
        partyProvidersForScoring,
        currentEvents,
        entries,
        formsBySvt,
        traitIndex,
        rates,
        supportCombos,
        groups,
        grandPoolIds,
        eventSelfBonus,
        grandCandidates,
        partyStates,
        requiredAssignments,
        dpConflictKeyCount,
        supportCrossMeta,
        requiredOwnCECounts,
        combos: allCombos,
        cePruned,
        // 上界剪枝开关（默认开启；测试/对照可传 prune:false 关闭）
        prune: payload.prune !== false,
        // 每个 DP 状态保留的未加权前 K 名路径数（默认 2；1 为旧版单最优）
        kbest: Number.isInteger(payload.kbest) ? Math.min(4, Math.max(1, payload.kbest)) : 2,
        // 默认按真实 T（前后排倍率 + direct）精确 DP；可显式传 objective:'unweighted' 回退 k-best
        objective: payload.objective === 'unweighted' ? 'unweighted' : 'exactT',
        // DP 可达 Cost 位图开关（默认开启；测试/对照可传 costBitmap:false 回退稠密遍历）
        costBitmap: payload.costBitmap !== false,
        // Cost 桶构建有界缓存开关与容量（默认关闭：默认数据命中率仅 5%~9%，实测净收益为负；
        // 需要时显式传 bucketCache:true 开启，FIFO 淘汰一批）
        bucketCache: payload.bucketCache === true,
        bucketCacheMax: Number.isInteger(payload.bucketCacheMax) && payload.bucketCacheMax >= 0
            ? payload.bucketCacheMax
            : 4096
    };
}

/**
 * 准备 Worker → DP Worker 的传输格式（压缩序列化）：
 * - 组合不传 CE 对象引用，只传 CE 去重池 + 平铺下标；freePrefix / ceCost 由 DP Worker 按 CE.cost 重算
 * - 组合按 ordinal % shardCount 预先切好，各 DP Worker 只收自己那一份
 * - 大对象池（servantPool/cePool/constraints 等）不再发给 DP Worker
 */
function encodePreparedForTransfer(prepared, shardCount) {
    const cePool = [];
    const ceIndex = new Map();
    const indexOf = (ce) => {
        let idx = ceIndex.get(ce);
        if (idx === undefined) {
            idx = cePool.length;
            ceIndex.set(ce, idx);
            cePool.push(ce);
        }
        return idx;
    };
    const perShardIdx = Array.from({length: shardCount}, () => []);
    const perShardOffsets = Array.from({length: shardCount}, () => [0]);
    for (let ordinal = 0; ordinal < prepared.combos.length; ordinal++) {
        const shard = ordinal % shardCount;
        for (const ce of prepared.combos[ordinal].ces) perShardIdx[shard].push(indexOf(ce));
        perShardOffsets[shard].push(perShardIdx[shard].length);
    }
    const comboShards = perShardIdx.map((idxList, shard) => ({
        ceIdx: Uint32Array.from(idxList),
        offsets: Uint32Array.from(perShardOffsets[shard])
    }));
    const {combos, ...base} = prepared;
    return {base: {...base, comboCePool: cePool}, comboShards};
}

/**
 * 准备 Worker → 页面协调器 → DP Worker 的批次传输格式：
 * 与分片编码共用 CE 去重池，但按连续 batchSize 个组合切成批次，
 * 页面可动态领取批次并把全局 top5 阈值下发给后续批次。
 */
function encodePreparedForBatches(prepared, batchSize) {
    const size = Math.max(1, Math.floor(Number(batchSize)) || 256);
    const cePool = [];
    const ceIndex = new Map();
    const indexOf = (ce) => {
        let idx = ceIndex.get(ce);
        if (idx === undefined) {
            idx = cePool.length;
            ceIndex.set(ce, idx);
            cePool.push(ce);
        }
        return idx;
    };
    const sourceBounds = prepared.comboBounds && prepared.comboBounds.length === prepared.combos.length
        ? prepared.comboBounds
        : null;
    const batches = [];
    for (let start = 0; start < prepared.combos.length; start += size) {
        const end = Math.min(prepared.combos.length, start + size);
        const ceIdx = [];
        const offsets = [0];
        for (let c = start; c < end; c++) {
            for (const ce of prepared.combos[c].ces) ceIdx.push(indexOf(ce));
            offsets.push(ceIdx.length);
        }
        const batch = {ceIdx: Uint32Array.from(ceIdx), offsets: Uint32Array.from(offsets)};
        if (sourceBounds) batch.comboBounds = Float64Array.from(sourceBounds.subarray(start, end));
        batches.push(batch);
    }
    if (batches.length === 0) {
        batches.push({ceIdx: new Uint32Array(0), offsets: Uint32Array.from([0])});
    }
    const {combos, comboBounds, ...base} = prepared;
    const workEstimate = prepared.combos.length
        * Math.max(1, prepared.supportCombos ? prepared.supportCombos.length : 1)
        * Math.max(1, prepared.partyStates ? prepared.partyStates.length : 1)
        * Math.max(1, prepared.requiredAssignments ? prepared.requiredAssignments.length : 1);
    return {
        base: {...base, comboCePool: cePool, comboCount: prepared.combos.length, workEstimate},
        batches
    };
}

function decodeComboShard(shardData, cePool) {
    const {ceIdx, offsets} = shardData;
    const count = offsets.length - 1;
    const combos = new Array(count);
    for (let c = 0; c < count; c++) {
        const ces = [];
        for (let j = offsets[c]; j < offsets[c + 1]; j++) ces.push(cePool[ceIdx[j]]);
        let ceCost = 0;
        for (const ce of ces) ceCost += (ce.cost || 12);
        const sortedDesc = ces.map(ce => ce.cost || 12).sort((a, b) => b - a);
        const freePrefix = [0];
        for (const price of sortedDesc) freePrefix.push(freePrefix[freePrefix.length - 1] + price);
        combos[c] = {ces, ceCost, freePrefix};
    }
    return combos;
}

function optimize(payload, onProgress) {
    if (payload && payload.prepared) {
        return solvePrepared(payload.prepared, onProgress, null);
    }
    const prepared = prepareOptimization(payload || {});
    return solvePrepared(prepared, onProgress, (payload && payload.shard) || null);
}

function solvePrepared(prepared, onProgress, directShard = null) {
    // 交叉剪枝计数：与礼装支配剪枝分开统计，便于在页面日志里单独观察
    let crossPruned = 0;
    if (!prepared) {
        return {topResults: [], evaluationCount: 0, dupSkipped: 0, crossPruned: 0, contextPruned: 0, comboPruned: 0, bucketCacheHits: 0, bucketCacheMisses: 0, bucketCacheEvicted: 0, constraintError: '缺少预处理数据'};
    }
    if (prepared.constraintError) {
        return {topResults: [], evaluationCount: 0, dupSkipped: 0, crossPruned: 0, contextPruned: 0, comboPruned: 0, bucketCacheHits: 0, bucketCacheMisses: 0, bucketCacheEvicted: 0, constraintError: prepared.constraintError};
    }
    if (prepared.earlyResult) return {...prepared.earlyResult, crossPruned: 0, contextPruned: 0, comboPruned: 0, bucketCacheHits: 0, bucketCacheMisses: 0, bucketCacheEvicted: 0};
    const pruneEnabled = prepared.prune !== false;
    const useCostBitmap = prepared.costBitmap !== false;
    // 页面协调器下发的全局 top5 阈值：批次 Worker 即使本地还没有 5 个方案，
    // 也可以用全局第 5 名分数剪枝；本地找到更好结果后会继续抬高阈值。
    const rawInitialThreshold = prepared.initialThreshold;
    const initialThreshold = typeof rawInitialThreshold === 'number' && Number.isFinite(rawInitialThreshold)
        ? rawInitialThreshold
        : -Infinity;
    const {
        modeCtx, costLimit, baseBond, activePositions, supportSlotCount,
        supportScoringPositions: preparedSupportScoringPositions, activeOwnSlotCount, inactiveSlots, ceSlotLocks,
        disableFriendSupport, servantSlotLocks, exactScoreOptions, partyProvidersForScoring,
        currentEvents, entries, traitIndex, rates, supportCombos, groups,
        grandPoolIds, eventSelfBonus, grandCandidates, partyStates, requiredAssignments,
        dpConflictKeyCount = 0, cePruned,
        supportCrossMeta = null, requiredOwnCECounts = null, extraOwnSlots = []
    } = prepared;

    if (typeof window === 'undefined') globalThis.window = {};
    globalThis.window.currentEvents = currentEvents || [];
    CONTEXT = {baseBond, inactiveSlots: new Set(inactiveSlots || []), ceSlotLocks: ceSlotLocks || {}, disableFriendSupport: !!disableFriendSupport};
    CONTEXT.servantSlotLocks = {};
    for (const [slot, lock] of Object.entries(servantSlotLocks || {})) {
        if (lock && lock.svtId !== undefined) {
            CONTEXT.servantSlotLocks[String(lock.svtId)] = Number(slot);
        }
    }
    const forcedGrandSlot = extraOwnSlots.length === 1
        ? extraOwnSlots[0]
        : null;
    const runWithTemporaryServantSlotLock = (svtId, slot, fn) => {
        if (!Number.isInteger(slot)) return fn();
        const key = String(svtId);
        const had = Object.prototype.hasOwnProperty.call(CONTEXT.servantSlotLocks, key);
        const prev = CONTEXT.servantSlotLocks[key];
        CONTEXT.servantSlotLocks[key] = slot;
        try {
            return fn();
        } finally {
            if (had) CONTEXT.servantSlotLocks[key] = prev;
            else delete CONTEXT.servantSlotLocks[key];
        }
    };
    const supportScoringPositions = preparedSupportScoringPositions || [];
    // 精确前后排 DP 开关；frontStateDim 固定按最多 3 个前排位 + 1 分配；
    // 非精确模式为 1，状态布局与旧版完全一致。
    // 页面侧槽位锁定的从者会被加入 requiredServantIds，因此必选/provider 槽锁在 DP 内处理；
    // 未加入必选的纯可选槽锁不在当前原型支持范围内。
    const exactObjective = prepared.objective === 'exactT';
    const frontStateDim = exactObjective ? 4 : 1;
    const usedSlotsRows = 7 * frontStateDim;

    // 进度上报：每次评估计一次，每满 1024 次检查一次时间，≥250ms 才回调，
    // 避免高频 postMessage 刷爆页面（按钮显示「计算中 (N)」）
    let progressTicks = 0;
    let lastProgressMs = 0;
    const tickProgress = () => {
        if (typeof onProgress !== 'function') return;
        progressTicks++;
        if ((progressTicks & 1023) !== 0) return;
        const now = Date.now();
        if (now - lastProgressMs < 250) return;
        lastProgressMs = now;
        onProgress(progressTicks);
    };

    // 允许少人队：空槽用 0 收益、0 Cost 的占位候选补满，出队时再剔除
    const dummyCandidates = Array.from({length: 6}, (_, index) => ({
        dummy: true,
        base: 0,
        entry: {
            dummy: true,
            svtKey: `__dummy${index}`,
            cost: 0,
            upgradable: false,
            is15: false,
            required: false,
            exclusiveGroup: null,
            mask: 0,
            svt: {id: `__dummy${index}`, name: '', className: '', cost: 0},
            form: {k: 'dummy', n: '', c: 0, t: []}
        }
    }));
    const makeDummyBucket = () => ({
        cost: 0,
        providers: [],
        items: [],
        dummy: true,
        candidates: dummyCandidates
    });

    // 组合来源：准备 Worker 发来的紧凑分片（shardCombos 已切好），或直接调用时的全量 combos + shard
    let shardCombos;
    let shardComboBounds = null;
    if (prepared.shardCombos) {
        shardCombos = decodeComboShard(prepared.shardCombos, prepared.comboCePool || []);
        if (prepared.shardCombos.comboBounds && prepared.shardCombos.comboBounds.length === shardCombos.length) {
            shardComboBounds = prepared.shardCombos.comboBounds;
        }
    } else {
        shardCombos = [];
        const dpShard = directShard || prepared.shard || null;
        let ordinal = 0;
        for (const combo of prepared.combos || []) {
            if (!dpShard || dpShard.count <= 1 || (ordinal % dpShard.count) === dpShard.index) {
                shardCombos.push(combo);
            }
            ordinal++;
        }
    }
    let formsBySvt = prepared.formsBySvt;
    if (!formsBySvt) {
        formsBySvt = new Map();
        for (const entry of entries) {
            const key = String(entry.svt.id);
            if (!formsBySvt.has(key)) formsBySvt.set(key, []);
            formsBySvt.get(key).push(entry);
        }
    }

    // 批次 Worker 的常驻会话 base（同一会话的多个批次复用预计算/缓冲）
    const sessionBase = prepared._sessionBase || null;
    // DP 表在整个 DP 路径内复用；批次 Worker 同一会话的多个批次也复用同一套缓冲（按维度校验）
    const dpStride = costLimit + 1;
    // 柱子战的免费额度随「队内冠位数」变化 → 每个 g 状态一层（usedSlotsRows 行 × stride）；
    // 普通/戴冠免费额度恒定，gAlloc=1，布局与旧版完全一致、零额外开销
    const gAlloc = modeCtx.ownExtraCESlots > 0
        ? Math.min(activeOwnSlotCount, grandPoolIds.size) + 1
        : 1;
    // DP 状态增加冲突身份位：只对有「跨 Cost 桶身份冲突」的形态生效；无冲突时 maskCount=1，零额外开销
    const dpMaskCount = 1 << Math.max(0, dpConflictKeyCount || 0);
    const gStateStride = gAlloc * usedSlotsRows * dpStride;
    // 16 绊上限下的 15 绊可升级从者既赚羁绊又提供辐射：
    // 只有存在这种候选时才增加「已选辐射收益者人数」维度，当前 CN 数据下 rStateDim=1、零额外开销。
    let hasRadiatingCandidates = false;
    for (const list of groups.values()) {
        for (const entry of list) {
            if (entry.is15 && entry.upgradable) { hasRadiatingCandidates = true; break; }
        }
        if (hasRadiatingCandidates) break;
    }
    const rStateDim = hasRadiatingCandidates ? Math.max(1, activeOwnSlotCount + 1) : 1;
    const dpStateCount = gStateStride * rStateDim * dpMaskCount;
    // 冲突身份候选会被拆成单候选桶（DP 需要能跳过与已选冲突的高分候选），因此桶数上界要额外加上它们
    let conflictEntryCount = 0;
    for (const list of groups.values()) {
        for (const entry of list) if (entry.dpConflictMask) conflictEntryCount++;
    }
    const choiceCount = groups.size * 2 + 1 + conflictEntryCount;
    // 柱子战的桶候选最多补到「最大收益位数 + 冠位保底数」，前缀缓冲按同一上限分配
    const bucketCandidateCap = activeOwnSlotCount * 2 + 1;
    const prefixAuxSize = Math.max(bucketCandidateCap + 1, 7);
    // DP 可达 Cost 位图：每行 (mask, rUsed, g, usedSlots, frontUsed) 用若干 31 位字表示可达 Cost。
    // JS 位运算按 32 位有符号处理，按 31 位/字避免符号位问题。
    const BIT_WORD_BITS = 31;
    const bitmapWordsPerRow = Math.ceil((costLimit + 1) / BIT_WORD_BITS);
    const dpRowsPerR = gAlloc * usedSlotsRows;
    const dpRowsPerMask = rStateDim * dpRowsPerR;
    const dpTotalRows = dpMaskCount * dpRowsPerMask;
    // 每个 DP 状态保留 S 前 K 名路径（K=1 退化为旧版单最优）；页面最终仍按精确 T 计分
    const kBestSize = exactObjective ? 1
        : Math.min(4, Math.max(1, Number.isInteger(prepared.kbest) ? prepared.kbest : 2));
    const dpValueCount = dpStateCount * kBestSize;
    const bufferKey = `${dpStateCount}|${dpValueCount}|${kBestSize}|${choiceCount}|${prefixAuxSize}|${frontStateDim}|${dpTotalRows}|${bitmapWordsPerRow}|${costLimit}`;
    let dpBuffers = sessionBase ? solveBufferCache.get(sessionBase) : null;
    if (!dpBuffers || dpBuffers.key !== bufferKey) {
        const dpBuf = new Int32Array(dpValueCount);
        const nextBuf = new Int32Array(dpValueCount);
        const choiceBufs = Array.from({length: choiceCount}, () => new Int8Array(dpValueCount));
        const prefixBuf = new Int32Array(prefixAuxSize);
        const prefixGrandBuf = new Int32Array(prefixAuxSize);
        const prefixRadiatingBuf = new Int32Array(prefixAuxSize);
        const prefixMaskBuf = new Int32Array(prefixAuxSize);
        const prefixMaskValidBuf = new Uint8Array(prefixAuxSize);
        const prefixExactBackBuf = new Int32Array(prefixAuxSize);
        const prefixExactGainBuf = new Int32Array(prefixAuxSize * frontStateDim);
        const prefixExactPositiveBuf = new Uint8Array(prefixAuxSize);
        const reachBitsA = new Int32Array(dpTotalRows * bitmapWordsPerRow);
        const reachBitsB = new Int32Array(dpTotalRows * bitmapWordsPerRow);
        const bitRowBase = new Int32Array(dpTotalRows);
        for (let r = 0; r < dpTotalRows; r++) bitRowBase[r] = r * bitmapWordsPerRow;
        const costWordIndex = new Int32Array(costLimit + 1);
        const costBitMask = new Int32Array(costLimit + 1);
        for (let c = 0; c <= costLimit; c++) {
            const w = Math.floor(c / BIT_WORD_BITS);
            costWordIndex[c] = w;
            costBitMask[c] = 1 << (c - w * BIT_WORD_BITS);
        }
        dpBuffers = {
            key: bufferKey, dpBuf, nextBuf, choiceBufs,
            prefixBuf, prefixGrandBuf, prefixRadiatingBuf, prefixMaskBuf, prefixMaskValidBuf,
            prefixExactBackBuf, prefixExactGainBuf, prefixExactPositiveBuf,
            reachBitsA, reachBitsB, bitRowBase, costWordIndex, costBitMask
        };
        if (sessionBase) solveBufferCache.set(sessionBase, dpBuffers);
    }
    const {
        dpBuf, nextBuf, choiceBufs,
        prefixBuf, prefixGrandBuf, prefixRadiatingBuf, prefixMaskBuf, prefixMaskValidBuf,
        prefixExactBackBuf, prefixExactGainBuf, prefixExactPositiveBuf,
        reachBitsA, reachBitsB, bitRowBase, costWordIndex, costBitMask
    } = dpBuffers;

    // Cost 桶构建有界缓存：以「礼装效果（特性速率 + 通用百分比）+ party 百分比 +
    // partyState/必选指派/冠位候选身份」为键，跨助战组合/上下文复用已排序切片的桶；
    // 超上限按插入顺序 FIFO 淘汰一批，避免无界增长。指标随结果返回便于观察命中率。
    const bucketCacheEnabled = prepared.bucketCache === true;
    const bucketCacheMax = Number.isInteger(prepared.bucketCacheMax) && prepared.bucketCacheMax >= 0
        ? prepared.bucketCacheMax
        : 4096;
    const bucketCache = (bucketCacheEnabled && bucketCacheMax > 0) ? new Map() : null;
    let bucketCacheHits = 0;
    let bucketCacheMisses = 0;
    let bucketCacheEvicted = 0;

    // ==================== 上界剪枝预计算（不随上下文变化） ====================
    let boundSetup = sessionBase ? solveSetupCache.get(sessionBase) : null;
    if (!boundSetup || boundSetup.pruneEnabled !== pruneEnabled) {
        boundSetup = buildUpperBoundSetup(prepared, pruneEnabled);
        boundSetup.pruneEnabled = pruneEnabled;
        if (sessionBase) solveSetupCache.set(sessionBase, boundSetup);
    }
    const {
        capFree, boundCandidates, positionMeta, wMaxAny, supportMeta, maxSupportDirect,
        supportOrder, radiatorList, globalAvailableProviderRadiators, globalAvailableEarnerRadiators,
        partyStateBase, partyStateExcludedItems, partyStateOrder, globalMaxPartyUpper, getComboCeInfo
    } = boundSetup;

    // 礼装组合级乐观上界：忽略必选/party/具体助战组合（全部取最乐观），
    // 用于组合排序（种子基线）与 combo 级整段剪枝
    let comboBounds;
    let comboOrder;
    if (shardComboBounds) {
        // 准备 Worker 已按组合级上界全局排序并随批次下发上界，无需每个批次重复计算/排序
        comboBounds = shardComboBounds;
        comboOrder = shardCombos.map((_, i) => i);
    } else {
        comboBounds = new Float64Array(shardCombos.length);
        comboOrder = shardCombos.map((_, i) => i);
    if (pruneEnabled) {
        // 组合级上界与上下文级共用「可能入选的形态」集合：groups 展平（普通/戴冠已不截断）
        // 再并上可能成为必选的形态（必选指派/活动 provider/戴冠冠位）。柱子战静态截断后
        // 这样只需扫描 ~47 个形态而不是全部 ~196 个形态，仍是所有可达成员的保守超集。
        const comboBoundCandidateSet = new Set(boundCandidates);
        for (const assignment of requiredAssignments) {
            for (const entry of assignment) comboBoundCandidateSet.add(entry);
        }
        for (const state of partyStates) {
            for (const entry of state.entries || []) comboBoundCandidateSet.add(entry);
        }
        if (modeCtx.requireGrandMandatory) {
            for (const entry of entries) {
                if (entry.isGrand) comboBoundCandidateSet.add(entry);
            }
        }
        const comboBoundCandidates = [...comboBoundCandidateSet];
        // 组合级上界忽略必选/party 维度，但 15 绊辐射必须计入这些必选成员的乐观上界
        let comboMaxMandatoryRadiators = 0;
        {
            let maxAssign = 0;
            for (const assignment of requiredAssignments) {
                let c = 0;
                for (const entry of assignment) if (entry.is15) c++;
                if (c > maxAssign) maxAssign = c;
            }
            let maxParty = 0;
            for (const state of partyStates) {
                let c = 0;
                for (const entry of state.entries || []) if (entry.is15) c++;
                if (c > maxParty) maxParty = c;
            }
            let maxGrand = 0;
            if (modeCtx.requireGrandMandatory) {
                for (const entry of entries) {
                    if (entry.isGrand && entry.is15) { maxGrand = 1; break; }
                }
            }
            comboMaxMandatoryRadiators = Math.min(activeOwnSlotCount, maxAssign + maxParty + maxGrand);
        }
        const comboOwnRateScratch = new Float64Array(rates.length);
        for (let i = 0; i < shardCombos.length; i++) {
            const {ces, ceCost, freePrefix} = shardCombos[i];
            const ownRate = comboOwnRateScratch;
            ownRate.fill(0);
            let ownUniversal = 0;
            let ownDirect = 0;
            for (let j = 0; j < ces.length; j++) {
                const ce = ces[j];
                if (!ce) continue;
                const info = getComboCeInfo(ce);
                if (info.traitIdx >= 0) ownRate[info.traitIdx] += info.rate;
                else if (info.isUniversal) {
                    ownUniversal += info.universalOwn;
                    ownDirect += info.directVal;
                }
            }
            const freeIdx = Math.min(capFree, freePrefix.length - 1);
            const maxBudget = costLimit - (ceCost - freePrefix[freeIdx]);
            comboBounds[i] = computeContextUpperBound(
                comboBoundCandidates, UB_EMPTY_ARRAY, UB_EMPTY_SET, UB_EMPTY_SET, UB_EMPTY_SET,
                ownRate, ownUniversal + globalMaxPartyUpper, ownDirect + maxSupportDirect,
                comboMaxMandatoryRadiators, globalAvailableProviderRadiators,
                globalAvailableEarnerRadiators, maxBudget, activeOwnSlotCount, positionMeta, wMaxAny, true
            );
        }
        comboOrder.sort((a, b) => (comboBounds[b] - comboBounds[a]) || (a - b));
    }
    }

    // 精确 T 的槽位布局：必选/provider 的槽位锁按锁定槽作为常数项，
    // 剩余收益者填入未被锁定的空闲槽。
    const buildExactSupportLayout = (supportPos, mandatoryMembers, providers) => {
        const teamBonus = !CONTEXT.disableFriendSupport && supportPos !== null && supportPos < 3 ? 0.04 : 0;
        const ownSlots = supportPos === null ? activePositions.slice() : activePositions.filter(pos => pos !== supportPos);
        const lockSlotBySvt = new Map();
        const lockedSlots = new Set();
        const tryLock = (entry) => {
            if (!entry) return;
            const id = String(entry.svt.id);
            if (lockSlotBySvt.has(id)) return;
            const raw = CONTEXT.servantSlotLocks?.[id];
            if (raw === undefined) return;
            const slot = Number(raw);
            if (!Number.isInteger(slot) || !ownSlots.includes(slot) || lockedSlots.has(slot)) return;
            lockedSlots.add(slot);
            lockSlotBySvt.set(id, slot);
        };
        for (const entry of mandatoryMembers) tryLock(entry);
        for (const entry of providers) tryLock(entry);
        const freeSlots = ownSlots.filter(pos => !lockedSlots.has(pos));
        const frontCount = freeSlots.reduce((count, pos) => count + (pos < 3 ? 1 : 0), 0);
        return {
            teamBonus, ownSlots, freeSlots, frontCount,
            lockSlotBySvt, lockedSlots,
            slotMultiplierAt: (slot) => (slot < 3 ? 1.2 : 1.0) + teamBonus,
            frontMult: 1.2 + teamBonus,
            backMult: 1.0 + teamBonus
        };
    };

    const runDPOptimize = (dpGrandEntry = null) => {
        const useDummySlots = true;
        const grandKey = dpGrandEntry ? `${dpGrandEntry.svtKey}:${dpGrandEntry.form.k}` : '';
        // 每个组合/助战组合复用同一份速率向量缓冲，避免为 64k×46 个助战上下文中反复分配 TypedArray
        const ownRateScratch = new Float64Array(rates.length);
        const supportRateScratch = new Float64Array(rates.length);
        const topResults = [];
        // 每个上下文/目标状态保留 S 前 K 名路径的最终候选（回溯后统一按精确 T 计分）
        const finalCandidateValues = new Int32Array(kBestSize);
        const finalCandidateCosts = new Int32Array(kBestSize);
        const finalCandidateGs = new Int32Array(kBestSize);
        const finalCandidateMasks = new Int32Array(kBestSize);
        const finalCandidateRanks = new Int32Array(kBestSize);
        const finalCandidateFronts = new Int32Array(kBestSize);
        const exactTopGains = new Int32Array(frontStateDim);
        let finalCandidateCount = 0;
        const insertFinalCandidate = (value, cost, g, mask, rank, front) => {
            let pos = 0;
            while (pos < finalCandidateCount && finalCandidateValues[pos] > value) pos++;
            if (finalCandidateCount < kBestSize) {
                for (let i = finalCandidateCount; i > pos; i--) {
                    finalCandidateValues[i] = finalCandidateValues[i - 1];
                    finalCandidateCosts[i] = finalCandidateCosts[i - 1];
                    finalCandidateGs[i] = finalCandidateGs[i - 1];
                    finalCandidateMasks[i] = finalCandidateMasks[i - 1];
                    finalCandidateRanks[i] = finalCandidateRanks[i - 1];
                    finalCandidateFronts[i] = finalCandidateFronts[i - 1];
                }
                finalCandidateCount++;
            } else {
                if (pos >= kBestSize) return;
                for (let i = kBestSize - 1; i > pos; i--) {
                    finalCandidateValues[i] = finalCandidateValues[i - 1];
                    finalCandidateCosts[i] = finalCandidateCosts[i - 1];
                    finalCandidateGs[i] = finalCandidateGs[i - 1];
                    finalCandidateMasks[i] = finalCandidateMasks[i - 1];
                    finalCandidateRanks[i] = finalCandidateRanks[i - 1];
                    finalCandidateFronts[i] = finalCandidateFronts[i - 1];
                }
            }
            finalCandidateValues[pos] = value;
            finalCandidateCosts[pos] = cost;
            finalCandidateGs[pos] = g;
            finalCandidateMasks[pos] = mask;
            finalCandidateRanks[pos] = rank;
            finalCandidateFronts[pos] = front;
        };
        let evaluationCount = 0;
        let dupSkipped = 0;
        let contextPruned = 0;
        let comboPruned = 0;
        // 戴冠战会按「冠位候选 × 形态」重复跑同一份 shardCombos，而交叉剪枝只取决于
        // 己方/助战组合本身，与冠位无关：每轮重置，避免同一对组合被重复计数
        crossPruned = 0;
        const stride = dpStride;
        const gStride = usedSlotsRows * stride;
        const gStateStrideLocal = gStateStride;
        const maskStride = gStateStrideLocal * rStateDim;
        const capFree = modeCtx.ownExtraCESlots;
        const activeOwnSlots = Math.max(0, activePositions.length - supportSlotCount);

        // 槽位倍率（只在真正可用的己方槽上取，排除禁用/系统位与助战位）
        const slotMultiplierAt = (slot, teamBonus) => (slot < 3 ? 1.2 : 1.0) + teamBonus;
        // 统一按页面精确口径给一个扫描到的方案计分：
        // - 被槽位锁定的从者（必选/冠位/活动 provider/已选）当作常数项，按锁定槽位倍率计分；
        // - 其余收益者按真实公式的「前排增量」填入剩余可用槽位（前排倍率优先）；
        // - 固定值礼装 direct 对每名正收益成员各计一次（与页面一致）。
        const scoreTeamForSupportPos = (supportPos, mandatoryMembers, mandatoryEarners, mandatoryPercents, chosen, providers, contextDirect, totalProviders) => {
            const teamBonus = !CONTEXT.disableFriendSupport && supportPos !== null && supportPos < 3 ? 0.04 : 0;
            const ownSlots = supportPos === null ? activePositions.slice() : activePositions.filter(pos => pos !== supportPos);
            const lockSlotBySvt = new Map();
            const lockedSlots = new Set();
            const tryLock = (entry) => {
                if (!entry) return;
                const id = String(entry.svt.id);
                if (lockSlotBySvt.has(id)) return;
                const raw = CONTEXT.servantSlotLocks?.[id];
                if (raw === undefined) return;
                const slot = Number(raw);
                if (!Number.isInteger(slot) || !ownSlots.includes(slot) || lockedSlots.has(slot)) return;
                lockedSlots.add(slot);
                lockSlotBySvt.set(id, slot);
            };
            for (const entry of mandatoryMembers) tryLock(entry);
            for (const item of chosen) tryLock(item.entry);
            for (const entry of providers) tryLock(entry);

            const freeMultipliers = ownSlots
                .filter(pos => !lockedSlots.has(pos))
                .map(pos => slotMultiplierAt(pos, teamBonus))
                .sort((a, b) => b - a);
            const backMult = 1.0 + teamBonus;
            const frontMult = 1.2 + teamBonus;
            const frontSlotCount = freeMultipliers.reduce((count, mult) => count + (mult > backMult + 1e-9 ? 1 : 0), 0);
            const directValue = Math.floor(contextDirect + 1e-9);
            const exactAt = (percent, mult) => Math.floor(
                Math.floor(CONTEXT.baseBond * mult + 1e-9)
                * (1 + (percent + RADIATION_PERCENT_PER_PROVIDER * totalProviders) / 100) + 1e-9
            ) + directValue;
            let total = 0;
            const freePercents = [];
            for (let i = 0; i < mandatoryEarners.length; i++) {
                const entry = mandatoryEarners[i];
                const lockedSlot = lockSlotBySvt.get(String(entry.svt.id));
                if (lockedSlot !== undefined) total += exactAt(mandatoryPercents[i], slotMultiplierAt(lockedSlot, teamBonus));
                else freePercents.push(mandatoryPercents[i]);
            }
            for (const item of chosen) {
                if (item.zero) continue;
                const lockedSlot = lockSlotBySvt.get(String(item.entry.svt.id));
                if (lockedSlot !== undefined) total += exactAt(item.percent, slotMultiplierAt(lockedSlot, teamBonus));
                else freePercents.push(item.percent);
            }
            // 前后排只有一个乘区差异：把「前排 - 后排」增量最大的成员排到前排即是最优分配。
            // 先按百分比预筛排序，再精确比较真实公式下的增量，避免 floor 误差影响排位。
            freePercents.sort((a, b) => b - a);
            const frontCount = Math.min(frontSlotCount, freePercents.length);
            const frontGains = freePercents.map(percent => exactAt(percent, frontMult) - exactAt(percent, backMult));
            const frontIndexes = frontGains.map((gain, index) => ({gain, index}))
                .sort((a, b) => (b.gain - a.gain) || (a.index - b.index))
                .slice(0, frontCount);
            const frontSet = new Set(frontIndexes.map(item => item.index));
            for (let i = 0; i < freePercents.length; i++) {
                total += exactAt(freePercents[i], frontSet.has(i) ? frontMult : backMult);
            }
            return total;
        };

        // 交叉剪枝（B）：是否存在「助战里出现、己方池也有」的特性礼装候选
        const hasCrossMeta = !!(supportCrossMeta && supportCrossMeta.some(meta => meta && meta.length > 0));

        // 本己方组合的两个前置量：已持有的特性集合、以及「移除一张后仍满足必选」的同 Cost 通用位。
        // 只要助战组合里有一个候选 A 满足「本组合没有 A + 有可移除的同 Cost 通用 B」，
        // 换入 A 对任何队伍都不更差，该助战组合即可跳过。
        // 每个 CE 对象只解析一次约束键/可移除通用位（combo 内 CE 对象会跨组合复用）
        const crossCeMetaCache = new Map();
        const getCrossCeMeta = (ce) => {
            let meta = crossCeMetaCache.get(ce);
            if (meta !== undefined) return meta;
            const key = ceConstraintKey(ce);
            let removableCost = 0;
            if (ce && ce.type === 'universal' && getCEDirectValue(ce) === 0) {
                // B 必须是纯百分比通用礼装且加成不超过午餐档（10%），固定值礼装不参与
                const rPct = getCEBonusValue(ce, false) * 100;
                // k=N/2 边界的取整余量：rB 恰为 10% 时「B→A + 助战A→午餐」双替换与原组合
                // 逐点相等，无需余量；否则该分支名义增益 = baseBond×(10−rB)/100 必须 ≥ 1
                // 才盖得住逐成员 <1 点的 floor 误差
                if (rPct <= 10 + 1e-9 && !(rPct < 10 - 1e-9 && baseBond * (10 - rPct) / 100 < 1)) {
                    removableCost = ce.cost || 12;
                }
            }
            meta = {key, trait: ce && ce.type === 'trait' && !!key, removableCost};
            crossCeMetaCache.set(ce, meta);
            return meta;
        };
        const hasRequiredOwnCE = !!(requiredOwnCECounts && requiredOwnCECounts.size > 0);
        // 复用 scratch 数组避免每个组合都分配 Set/Map/对象
        const crossTraitKeys = new Array(32);
        const crossRemovableCosts = new Array(32);
        let crossTraitLen = 0;
        let crossRemovableLen = 0;
        let crossKeyCounts = null;
        const buildCrossSkip = (ces) => {
            crossTraitLen = 0;
            crossRemovableLen = 0;
            if (!hasCrossMeta) return false;
            if (hasRequiredOwnCE) {
                if (crossKeyCounts === null) crossKeyCounts = new Map();
                else crossKeyCounts.clear();
            }
            for (let i = 0; i < ces.length; i++) {
                const ce = ces[i];
                if (!ce) continue;
                const meta = getCrossCeMeta(ce);
                if (meta.trait) crossTraitKeys[crossTraitLen++] = meta.key;
                if (hasRequiredOwnCE && meta.key) {
                    crossKeyCounts.set(meta.key, (crossKeyCounts.get(meta.key) || 0) + 1);
                }
            }
            for (let i = 0; i < ces.length; i++) {
                const ce = ces[i];
                if (!ce) continue;
                const meta = getCrossCeMeta(ce);
                if (!meta.removableCost) continue;
                if (hasRequiredOwnCE) {
                    const need = requiredOwnCECounts.get(meta.key) || 0;
                    if ((crossKeyCounts.get(meta.key) || 0) <= need) continue;
                }
                crossRemovableCosts[crossRemovableLen++] = meta.removableCost;
            }
            return crossRemovableLen > 0;
        };
        const isSupportCrossPruned = (hasCross, supportIdx) => {
            if (!hasCross) return false;
            const meta = supportCrossMeta[supportIdx];
            if (!meta) return false;
            for (let i = 0; i < meta.length; i++) {
                const item = meta[i];
                let costMatches = false;
                for (let j = 0; j < crossRemovableLen; j++) {
                    if (crossRemovableCosts[j] === item.cost) {
                        costMatches = true;
                        break;
                    }
                }
                if (!costMatches) continue;
                let traitPresent = false;
                for (let j = 0; j < crossTraitLen; j++) {
                    if (crossTraitKeys[j] === item.key) {
                        traitPresent = true;
                        break;
                    }
                }
                if (!traitPresent) return true;
            }
            return false;
        };
        // 当前 top5 阈值：本地第 5 名与页面下发的全局阈值取较大者；均为 -Infinity 时不剪枝
        const currentThreshold = () => {
            const local = topResults.length >= OPTIMIZE_LIMIT
                ? topResults[OPTIMIZE_LIMIT - 1].totalScore
                : -Infinity;
            return local > initialThreshold ? local : initialThreshold;
        };

        // Cost 桶构建：给定当前礼装效果（特性速率 + 通用百分比）、全队活动百分比、
        // 必选/排除集合与候选上限，生成 DP 使用的桶。纯函数式读取上下文，结果可缓存。
        const buildBucketsForPlan = (rateVector, contextUniversalPct, partyPct,
            mandatoryIds, excludedIds, mandatoryGroups, candidateLimit) => {
            const buckets = [];
            for (const [cost, list] of groups) {
                const candidateMap = new Map();
                const groupPicks = new Map();
                const providers = [];
                const conflictCandidates = [];
                const capCandidates = (sortedCandidates) => sortedCandidates.slice(0, candidateLimit);
                for (const entry of list) {
                    if (mandatoryIds.has(entry.svtKey) || excludedIds.has(entry.svtKey)) continue;
                    if (entry.exclusiveGroup && mandatoryGroups.has(entry.exclusiveGroup)) continue;
                    if (entry.is15 && !entry.upgradable) {
                        providers.push(entry);
                        continue;
                    }
                    // 关闭「只选牵绊可升级」后，未满 15 的满级从者也可以入队，但自身收益为 0
                    const zeroEarner = !entry.upgradable;
                    const extra = partyPct + (eventSelfBonus.get(entry.svtKey) || 0);
                    const percent = zeroEarner ? 0 : entryPercentPoints(entry, rateVector, contextUniversalPct, extra);
                    const base = zeroEarner ? 0 : CONTEXT.baseBond + Math.floor(CONTEXT.baseBond * percent / 100);
                    // 带身份冲突位的候选拆成独立单候选桶：DP 才能跳过与已选冲突的高分候选，
                    // 正常同 Cost 候选仍用前缀取 top-t（无冲突、同 Cost，取前缀最优）。
                    if (entry.dpConflictMask) {
                        conflictCandidates.push({entry, base, percent, zero: zeroEarner});
                        continue;
                    }
                    const key = entry.svtKey;
                    if (entry.exclusiveGroup) {
                        const previousKey = groupPicks.get(entry.exclusiveGroup);
                        if (previousKey !== undefined) {
                            const previous = candidateMap.get(previousKey);
                            if (previous.base > base || (previous.base === base && previous.percent >= percent)) continue;
                            candidateMap.delete(previousKey);
                        }
                        groupPicks.set(entry.exclusiveGroup, key);
                    }
                    const previousCandidate = candidateMap.get(key);
                    if (!previousCandidate || base > previousCandidate.base
                        || (base === previousCandidate.base && percent > previousCandidate.percent)) {
                        candidateMap.set(key, {entry, base, percent, zero: zeroEarner});
                    }
                }
                const sortedCandidates = [...candidateMap.values()]
                    .sort((a, b) => (b.base - a.base) || (b.percent - a.percent)
                        || (Number(b.entry.isGrand) - Number(a.entry.isGrand)));
                if (modeCtx.variableExtraSlots) {
                    // 柱子战：冠位候选单独成桶。dp 对同桶候选只取前缀，若把没进前排的
                    // 冠位追加在普通候选后面，收益位一满就永远取不到它；且「放弃一个高分
                    // 非冠位、改选一个低分冠位来多解锁免费礼装位」也无法用单一前缀表示。
                    // 拆桶后 dp 可以独立选择普通前缀和冠位前缀（g 状态维随冠位前缀计数）。
                    const normalCandidates = [];
                    const grandCandidatesForBucket = [];
                    for (const candidate of sortedCandidates) {
                        if (candidate.entry.isGrand) grandCandidatesForBucket.push(candidate);
                        else normalCandidates.push(candidate);
                    }
                    buckets.push({cost, candidates: capCandidates(normalCandidates), providers, items: []});
                    if (grandCandidatesForBucket.length > 0) {
                        buckets.push({cost, candidates: capCandidates(grandCandidatesForBucket), providers: [], items: []});
                    }
                } else {
                    buckets.push({cost, candidates: capCandidates(sortedCandidates), providers, items: []});
                }
                for (const candidate of conflictCandidates) {
                    buckets.push({cost, candidates: [candidate], providers: [], items: []});
                }
            }
            if (useDummySlots) buckets.push(makeDummyBucket());
            return buckets;
        };

        for (let orderPos = 0; orderPos < comboOrder.length; orderPos++) {
            const comboIdx = comboOrder[orderPos];
            const {ces, ceCost, freePrefix} = shardCombos[comboIdx];
            if (pruneEnabled) {
                const threshold = currentThreshold();
                if (threshold !== -Infinity && comboBounds[comboIdx] < threshold - 1e-9) {
                    // 组合级跳过：交叉剪枝计数仍按原口径补齐，便于与关闭剪枝时对照
                    const crossSkipForCount = buildCrossSkip(ces);
                    if (crossSkipForCount) {
                        for (let s = 0; s < supportCombos.length; s++) {
                            if (isSupportCrossPruned(crossSkipForCount, s)) crossPruned++;
                        }
                    }
                    comboPruned++;
                    continue;
                }
            }
            const rateVector = ownRateScratch;
            rateVector.fill(0);
            let universal = 0;
            let direct = 0;
            for (const ce of ces) {
                if (!ce) continue;
                const info = getComboCeInfo(ce);
                if (info.traitIdx >= 0) rateVector[info.traitIdx] += info.rate;
                else if (info.isUniversal) {
                    universal += info.universalOwn;
                    direct += info.directVal;
                }
            }

            const crossSkip = buildCrossSkip(ces);
            for (let supportOrderPos = 0; supportOrderPos < supportOrder.length; supportOrderPos++) {
                const supportIdx = supportOrder[supportOrderPos];
                const supportCEs = supportCombos[supportIdx];
                if (isSupportCrossPruned(crossSkip, supportIdx)) {
                    crossPruned++;
                    continue;
                }
                const rateVectorBuffer = supportRateScratch;
                rateVectorBuffer.set(rateVector);
                const sm = supportMeta[supportIdx];
                for (let t = 0; t < sm.traits.length; t++) {
                    const idx = sm.traits[t];
                    rateVectorBuffer[idx] += rates[idx];
                }
                const contextUniversal = universal + sm.uniPercent;
                const contextDirect = direct + sm.direct;

                // 礼装效果签名（特性速率 + 通用百分比）按助战上下文懒计算；桶缓存键再拼 party/必选维度
                let bucketEffectKey = null;
                // 初始条件统一入口：partyStates × requiredAssignments × 戴冠冠位必选。
                // 无额外约束时自然退化为唯一空上下文（partyPercent=0、mandatory=[]），
                // 其余 DP 步骤（桶、provider、g 状态、回溯、计分）与有约束时完全同一套代码。
                for (let stateOrderPos = 0; stateOrderPos < partyStateOrder.length; stateOrderPos++) {
                    const partyStateIdx = partyStateOrder[stateOrderPos];
                    const partyState = partyStates[partyStateIdx];
                    for (let assignmentIdx = 0; assignmentIdx < requiredAssignments.length; assignmentIdx++) {
                        const assignment = requiredAssignments[assignmentIdx];
                        const partyPercent = partyState.percent || 0;
                        const excludedIds = partyState.excluded || new Set();
                        const mandatory = [];
                        const mandatoryIds = new Set();
                        const mandatoryGroups = new Set();
                        let invalid = false;
                        const addMandatory = (entry) => {
                            if (!entry || invalid) return;
                            if (mandatoryIds.has(entry.svtKey)) return;
                            if (entry.exclusiveGroup && mandatoryGroups.has(entry.exclusiveGroup)) {
                                invalid = true;
                                return;
                            }
                            mandatory.push(entry);
                            mandatoryIds.add(entry.svtKey);
                            if (entry.exclusiveGroup) mandatoryGroups.add(entry.exclusiveGroup);
                        };
                        for (const entry of assignment) addMandatory(entry);
                        if (dpGrandEntry) addMandatory(dpGrandEntry);
                        for (const entry of partyState.entries) addMandatory(entry);
                        if (invalid) continue;

                        const mandatoryCost = mandatory.reduce((sum, entry) => sum + entry.cost, 0);
                        // 辐射提供者：所有达到 15 绊的必选成员（15 绊可升级者既赚羁绊又提供辐射；待开放/16 绊 MAX 只提供辐射）
                        const mandatoryRadiators = mandatory.filter(entry => entry.is15).length;
                        const mandatoryEarners = mandatory.filter(entry => entry.upgradable);
                        // 每 Cost 桶参与动态打分的候选数 = 当前上下文最大收益位数（己方从者位 − 必选数）。
                        // 超过这个数量的同桶候选不可能同时被选；柱子战冠位保底另外再加，前缀缓冲已按同一上限分配。
                        const candidateLimit = Math.max(1, activeOwnSlots - mandatory.length);
                        // 必选从者里的冠位（去重）：柱子战必选中的冠位同样占一个免费额外礼装位
                        const grandMandIds = new Set();
                        for (const entry of mandatory) {
                            if (entry.isGrand) grandMandIds.add(entry.svtKey);
                        }
                        // 该 partyState 的乐观全队加成：排除集合之外的 provider 之和 + 玛修加成；
                        // 若被排除的 provider id 出现在 mandatory（必选/冠位/重复 provider 等），补回其百分比
                        let partyUpper = partyStateBase[partyStateIdx];
                        {
                            const excludedItems = partyStateExcludedItems[partyStateIdx];
                            for (let e = 0; e < excludedItems.length; e++) {
                                if (mandatoryIds.has(excludedItems[e][0])) partyUpper += excludedItems[e][1];
                            }
                        }

                        // P0 上界剪枝：在真正建桶/跑 DP 前，用松弛上界与本分片当前 top5 阈值比较。
                        // 严格小于才剪（等于阈值保留，避免丢并列）；上界覆盖 floor 取整误差。
                        if (pruneEnabled) {
                            const threshold = currentThreshold();
                            if (threshold !== -Infinity) {
                                const remSlots = Math.max(0, activeOwnSlots - mandatory.length);
                                // 最乐观免费礼装前缀：任意非必选成员都可以是冠位，且忽略 providerCost
                                const freeIdx = Math.min(
                                    freePrefix.length - 1,
                                    grandMandIds.size + remSlots,
                                    capFree
                                );
                                const maxBudgetForBound = costLimit - (ceCost - freePrefix[freeIdx]) - mandatoryCost;
                                let availableProviderRadiators = 0;
                                let availableEarnerRadiators = 0;
                                for (let r = 0; r < radiatorList.length; r++) {
                                    const rad = radiatorList[r];
                                    if (mandatoryIds.has(rad.svtKey) || excludedIds.has(rad.svtKey)) continue;
                                    if (rad.exclusiveGroup && mandatoryGroups.has(rad.exclusiveGroup)) continue;
                                    if (rad.upgradable) availableEarnerRadiators++;
                                    else availableProviderRadiators++;
                                }
                                const supportMetaForContext = supportMeta[supportIdx];
                                const basePercent = contextUniversal + partyUpper
                                    + supportMetaForContext.dupPercentAny;
                                const directMax = contextDirect + supportMetaForContext.dupDirect;
                                const bound = computeContextUpperBound(
                                    boundCandidates, mandatory, mandatoryIds, mandatoryGroups, excludedIds,
                                    rateVectorBuffer, basePercent, directMax, mandatoryRadiators,
                                    availableProviderRadiators, availableEarnerRadiators,
                                    maxBudgetForBound, remSlots, positionMeta, wMaxAny
                                );
                                if (bound < threshold - 1e-9) {
                                    contextPruned++;
                                    continue;
                                }
                            }
                        }

                        let bucketsForPlan;
                        if (bucketCache) {
                            if (bucketEffectKey === null) {
                                bucketEffectKey = `${contextUniversal}|${rateVectorBuffer.join(',')}`;
                            }
                            // 缓存键必须覆盖所有影响 entryPercentPoints/候选过滤/切片上限的输入：
                            // 礼装效果、通用百分比、party 百分比、partyState（percent/excluded/entries）、
                            // 必选指派、冠位候选；eventSelfBonus/groups/baseBond 在单次准备内固定。
                            const cacheKey = `${bucketEffectKey}|${partyPercent}|${partyStateIdx}|${assignmentIdx}|${grandKey}`;
                            const cached = bucketCache.get(cacheKey);
                            if (cached !== undefined) {
                                bucketsForPlan = cached;
                                bucketCacheHits++;
                            } else {
                                bucketsForPlan = buildBucketsForPlan(rateVectorBuffer, contextUniversal, partyPercent,
                                    mandatoryIds, excludedIds, mandatoryGroups, candidateLimit);
                                bucketCacheMisses++;
                                bucketCache.set(cacheKey, bucketsForPlan);
                                if (bucketCache.size > bucketCacheMax) {
                                    const drop = Math.max(1, Math.ceil(bucketCacheMax / 8));
                                    let removed = 0;
                                    for (const evictKey of bucketCache.keys()) {
                                        bucketCache.delete(evictKey);
                                        removed++;
                                        if (removed >= drop) break;
                                    }
                                    bucketCacheEvicted += removed;
                                }
                            }
                        } else {
                            bucketsForPlan = buildBucketsForPlan(rateVectorBuffer, contextUniversal, partyPercent,
                                mandatoryIds, excludedIds, mandatoryGroups, candidateLimit);
                        }
                        let totalRadiatingCandidates = 0;
                        if (hasRadiatingCandidates) {
                            for (const bucket of bucketsForPlan) {
                                for (const candidate of bucket.candidates) {
                                    if (candidate.entry && candidate.entry.is15) totalRadiatingCandidates++;
                                }
                            }
                        }
                        // 15 绊 provider：同一从者只取最便宜的形态（provider 自身不赚羁绊，
                        // Cost 更低者对任何上下文都不劣；冠位/互斥组/从者 id 各形态相同）
                        const providerBySvt = new Map();
                        for (const bucket of bucketsForPlan) {
                            for (const entry of bucket.providers) {
                                const previous = providerBySvt.get(entry.svtKey);
                                if (!previous || entry.cost < previous.cost) providerBySvt.set(entry.svtKey, entry);
                            }
                        }
                        const uniqueProviders = [...providerBySvt.values()].sort((a, b) => a.cost - b.cost);

                        // provider 通常很少：不再只取「最便宜的前 q 个」，而是按
                        // (数量 q, 冠位数, 互斥组集合) 求最小 Cost 的可行 provider 子集。
                        // 这样能考虑冠位 provider 解锁柱子战免费礼装位、provider 间互斥与与已选从者的互斥。
                        const providerOptions = [];
                        {
                            const options = new Map();
                            const putOption = (key, option) => {
                                const prev = options.get(key);
                                if (!prev || option.cost < prev.cost) options.set(key, option);
                            };
                            putOption('0|0|', {cost: 0, providers: [], groups: [], grand: 0});
                            for (const entry of uniqueProviders) {
                                const group = entry.exclusiveGroup ? String(entry.exclusiveGroup) : '';
                                for (const option of [...options.values()]) {
                                    if (option.providers.length >= activeOwnSlots) continue;
                                    if (group && option.groups.includes(group)) continue;
                                    const nextProviders = [...option.providers, entry];
                                    const nextGroups = group ? [...option.groups, group].sort() : option.groups;
                                    const nextGrand = option.grand + (entry.isGrand ? 1 : 0);
                                    const key = `${nextProviders.length}|${nextGrand}|${nextGroups.join(',')}`;
                                    putOption(key, {
                                        cost: option.cost + entry.cost,
                                        providers: nextProviders,
                                        groups: nextGroups,
                                        grand: nextGrand
                                    });
                                }
                            }
                            providerOptions.push(...options.values());
                        }

                        const bestByPos = new Map();
                        for (const providerOption of providerOptions) {
                            const providers = providerOption.providers;
                            const q = providers.length;
                            if (mandatory.length + q > activeOwnSlots) continue;
                            const providerCost = providerOption.cost;
                            const earnerSlots = activeOwnSlots - mandatory.length - q;
                            if (earnerSlots < 0) continue;
                            const usedProviderIds = new Set(providers.map(entry => entry.svtKey));
                            const providerGroups = new Set(providerOption.groups);
                            const grandProvCount = providerOption.grand;
                            // 队内已有冠位 gBase = 必选冠位 + provider 冠位；
                            // 免费额度 = min(ownExtraCESlots 上限, gBase + 队内挣分从者里的冠位数)
                            const gBase = grandMandIds.size + grandProvCount;
                            // g 状态维只在「上限>0 且还没用满」时激活：
                            // 普通(上限0)/戴冠(必选冠位已占满 1)恒折叠为单层
                            const gActive = capFree > 0 && gBase < capFree;
                            const grandPoolRemaining = Math.max(0, grandPoolIds.size - grandMandIds.size - grandProvCount);
                            const gStateMax = gActive ? Math.min(earnerSlots, grandPoolRemaining) : 0;
                            // 每个 g 层的净 Cost 上限（g 越大免费额度越多，单调不减）
                            const budgetByG = new Int32Array(gStateMax + 1);
                            for (let g = 0; g <= gStateMax; g++) {
                                const freeIdx = Math.min(Math.min(capFree, gBase + g), freePrefix.length - 1);
                                budgetByG[g] = costLimit - (ceCost - freePrefix[freeIdx]) - mandatoryCost - providerCost;
                            }
                            if (budgetByG[0] < 0) continue;
                            const maxRadiatingTarget = hasRadiatingCandidates
                                ? Math.min(earnerSlots, totalRadiatingCandidates)
                                : 0;
                            for (let targetR = 0; targetR <= maxRadiatingTarget; targetR++) {
                                // 辐射提供者总数 = 必选 15+ 成员 + 入选 15 绊 provider + DP 选中的 15 绊可升级收益者
                                const totalProviders = mandatoryRadiators + q + targetR;
                                const maxBudget = budgetByG[gStateMax];
                                const mandatoryPercents = mandatoryEarners.map(entry => {
                                    const extra = partyPercent + (eventSelfBonus.get(entry.svtKey) || 0);
                                    return entryPercentPoints(entry, rateVectorBuffer, contextUniversal, extra);
                                });
                                const mandatoryPoints = mandatoryPercents.map(percent =>
                                    exactUnweightedPoints(CONTEXT.baseBond, percent, totalProviders));

                                // 精确原型按 supportPos 各跑一次 DP；非精确模式用 null 占位，
                                // 保持原来的单次 DP + 回溯时按 supportPos 计分。
                                const supportVariants = exactObjective ? supportScoringPositions : [null];
                                for (const supportVariant of supportVariants) {
                                    const exactLayout = exactObjective
                                        ? buildExactSupportLayout(supportVariant, mandatory, providers)
                                        : null;
                                    const frontUsedLimit = exactLayout ? exactLayout.frontCount : 0;
                                    const currentSupportPositions = exactObjective ? [supportVariant] : supportScoringPositions;
                                    let exactInitialValues = null;
                                    let exactInitialFrontMax = 0;
                                    if (exactObjective) {
                                        let lockedConstant = 0;
                                        let backSum = 0;
                                        const gains = [];
                                        for (let i = 0; i < mandatoryPercents.length; i++) {
                                            const percent = mandatoryPercents[i];
                                            const entry = mandatoryEarners[i];
                                            const lockedSlot = exactLayout.lockSlotBySvt.get(String(entry.svt.id));
                                            if (lockedSlot !== undefined) {
                                                lockedConstant += exactSlotPoints(CONTEXT.baseBond, percent, totalProviders,
                                                    exactLayout.slotMultiplierAt(lockedSlot), contextDirect);
                                                continue;
                                            }
                                            const backValue = exactSlotPoints(CONTEXT.baseBond, percent, totalProviders,
                                                exactLayout.backMult, contextDirect);
                                            const frontValue = exactSlotPoints(CONTEXT.baseBond, percent, totalProviders,
                                                exactLayout.frontMult, contextDirect);
                                            backSum += backValue;
                                            gains.push(frontValue - backValue);
                                        }
                                        gains.sort((a, b) => b - a);
                                        exactInitialFrontMax = Math.min(gains.length, frontUsedLimit);
                                        exactInitialValues = new Int32Array(exactInitialFrontMax + 1);
                                        let gainSum = 0;
                                        for (let f = 0; f <= exactInitialFrontMax; f++) {
                                            if (f > 0) gainSum += gains[f - 1];
                                            exactInitialValues[f] = lockedConstant + backSum + gainSum;
                                        }
                                    }

                                // 统一 DP 表：冲突身份位 × 已选辐射收益者人数 × g 层 × usedSlotsRows 行 × 净 Cost；-1 表示不可达
                                // 位图模式：每行 (mask, rUsed, g, usedSlots) 维护可达 Cost 位图，转移只遍历置位 Cost；
                                // next/choice 由目标位图「首次写入」初始化，不再整表 fill。costBitmap:false 时为稠密对照路径。
                                if (useCostBitmap) {
                                    reachBitsA.fill(0);
                                    if (exactObjective) {
                                        for (let f = 0; f <= exactInitialFrontMax; f++) {
                                            const rowId = f; // usedSlots=0, frontUsed=f, g=0
                                            reachBitsA[bitRowBase[rowId]] |= 1;
                                            const start = (rowId * stride) * kBestSize;
                                            dpBuf[start] = exactInitialValues[f];
                                            for (let rank = 1; rank < kBestSize; rank++) dpBuf[start + rank] = -1;
                                        }
                                    } else {
                                        reachBitsA[0] = 1; // 初始状态 row 0, cost 0
                                        dpBuf[0] = 0;
                                        for (let rank = 1; rank < kBestSize; rank++) dpBuf[rank] = -1;
                                    }
                                } else {
                                    for (let mask = 0; mask < dpMaskCount; mask++) {
                                        for (let rUsed = 0; rUsed <= targetR; rUsed++) {
                                            const stateOff = mask * maskStride + rUsed * gStateStrideLocal;
                                            for (let g = 0; g <= gStateMax; g++) {
                                                const gOff = stateOff + g * gStride;
                                                for (let s = 0; s <= earnerSlots; s++) {
                                                    const maxReachableFront = exactObjective
                                                        ? Math.min(frontUsedLimit, exactInitialFrontMax + s)
                                                        : 0;
                                                    for (let front = 0; front <= maxReachableFront; front++) {
                                                        const start = (gOff + (s * frontStateDim + front) * stride) * kBestSize;
                                                        dpBuf.fill(-1, start, start + (budgetByG[g] + 1) * kBestSize);
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    if (exactObjective) {
                                        for (let f = 0; f <= exactInitialFrontMax; f++) {
                                            dpBuf[(f * stride) * kBestSize] = exactInitialValues[f];
                                        }
                                    } else {
                                        dpBuf[0] = 0;
                                    }
                                }
                                let current = dpBuf;
                                let next = nextBuf;
                                let curBits = reachBitsA;
                                let nextBits = reachBitsB;
                                for (let b = 0; b < bucketsForPlan.length; b++) {
                                    const bucket = bucketsForPlan[b];
                                    const items = bucket.items;
                                    items.length = 0;
                                    for (const candidate of bucket.candidates) {
                                        if (usedProviderIds.has(candidate.entry.svtKey)) continue;
                                        if (candidate.entry.exclusiveGroup && providerGroups.has(candidate.entry.exclusiveGroup)) continue;
                                        items.push(candidate);
                                    }
                                    if (!exactObjective) {
                                        prefixBuf[0] = 0;
                                        for (let i = 0; i < items.length; i++) {
                                            const item = items[i];
                                            prefixBuf[i + 1] = prefixBuf[i] + (item.dummy || item.zero ? 0
                                                : exactUnweightedPoints(CONTEXT.baseBond, item.percent, totalProviders));
                                        }
                                    }
                                    const prefix = prefixBuf;
                                    // 每桶按当前顺序的前缀冠位数：take 件中有几个冠位 = g 状态转移量
                                    const prefixGrand = prefixGrandBuf;
                                    const prefixRadiating = prefixRadiatingBuf;
                                    prefixGrand[0] = 0;
                                    prefixRadiating[0] = 0;
                                    for (let i = 0; i < items.length; i++) {
                                        prefixGrand[i + 1] = prefixGrand[i] + (items[i].dummy || !items[i].entry.isGrand ? 0 : 1);
                                        prefixRadiating[i + 1] = prefixRadiating[i] + (items[i].dummy || !items[i].entry.is15 ? 0 : 1);
                                    }
                                    // 前缀身份冲突位（同桶内已由 candidateMap/groupPicks 去重，这里仍做一次安全校验）
                                    const prefixMask = prefixMaskBuf;
                                    const prefixMaskValid = prefixMaskValidBuf;
                                    prefixMask[0] = 0;
                                    prefixMaskValid[0] = 1;
                                    for (let i = 0; i < items.length; i++) {
                                        const itemMask = items[i].dummy ? 0 : (items[i].entry.dpConflictMask || 0);
                                        const previousMask = prefixMask[i];
                                        prefixMask[i + 1] = previousMask | itemMask;
                                        prefixMaskValid[i + 1] = (prefixMaskValid[i] && (previousMask & itemMask) === 0) ? 1 : 0;
                                    }
                                    if (exactObjective) {
                                        const exactBack = prefixExactBackBuf;
                                        const exactGain = prefixExactGainBuf;
                                        const exactPositive = prefixExactPositiveBuf;
                                        exactBack[0] = 0;
                                        exactPositive[0] = 0;
                                        for (let f = 0; f < frontStateDim; f++) {
                                            exactGain[f] = 0;
                                            exactTopGains[f] = 0;
                                        }
                                        for (let i = 0; i < items.length; i++) {
                                            const item = items[i];
                                            const nextIdx = i + 1;
                                            if (item.dummy || item.zero) {
                                                exactBack[nextIdx] = exactBack[i];
                                                exactPositive[nextIdx] = exactPositive[i];
                                                for (let f = 0; f < frontStateDim; f++) {
                                                    exactGain[nextIdx * frontStateDim + f] = exactGain[i * frontStateDim + f];
                                                }
                                                continue;
                                            }
                                            const backValue = exactSlotPoints(CONTEXT.baseBond, item.percent, totalProviders,
                                                exactLayout.backMult, contextDirect);
                                            const frontValue = exactSlotPoints(CONTEXT.baseBond, item.percent, totalProviders,
                                                exactLayout.frontMult, contextDirect);
                                            exactBack[nextIdx] = exactBack[i] + backValue;
                                            exactPositive[nextIdx] = exactPositive[i] + 1;
                                            const gain = frontValue - backValue;
                                            let pos = 0;
                                            while (pos < frontStateDim && exactTopGains[pos] >= gain) pos++;
                                            if (pos < frontStateDim) {
                                                for (let r = frontStateDim - 1; r > pos; r--) {
                                                    exactTopGains[r] = exactTopGains[r - 1];
                                                }
                                                exactTopGains[pos] = gain;
                                            }
                                            let gainSum = 0;
                                            for (let f = 0; f < frontStateDim; f++) {
                                                gainSum += exactTopGains[f];
                                                exactGain[nextIdx * frontStateDim + f] = gainSum;
                                            }
                                        }
                                    }
                                    if (useCostBitmap) {
                                        nextBits.fill(0);
                                    } else {
                                        for (let mask = 0; mask < dpMaskCount; mask++) {
                                            for (let rUsed = 0; rUsed <= targetR; rUsed++) {
                                                const stateOff = mask * maskStride + rUsed * gStateStrideLocal;
                                                for (let g = 0; g <= gStateMax; g++) {
                                                    const gOff = stateOff + g * gStride;
                                                    for (let s = 0; s <= earnerSlots; s++) {
                                                        const maxReachableFront = exactObjective
                                                            ? Math.min(frontUsedLimit, exactInitialFrontMax + s)
                                                            : 0;
                                                        for (let front = 0; front <= maxReachableFront; front++) {
                                                            const start = (gOff + (s * frontStateDim + front) * stride) * kBestSize;
                                                            next.fill(-1, start, start + (budgetByG[g] + 1) * kBestSize);
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        choiceBufs[b].fill(-1);
                                    }
                                    const choiceBuf = choiceBufs[b];
                                    // 单独提取单行 DP 转移，避免巨型函数反复 OSR 优化/反优化。
                                    const evolveRow = (mask, rUsed, g, usedSlots, frontUsed, row, bitsBase, budget, maxTake) => {
                                                        let wordIndex = 0;
                                                        let bits = 0;
                                                        let denseCost = 0;
                                                        for (;;) {
                                                        let cost;
                                                        if (useCostBitmap) {
                                                            while (bits === 0) {
                                                                if (wordIndex >= bitmapWordsPerRow) break;
                                                                bits = curBits[bitsBase + wordIndex];
                                                                wordIndex++;
                                                            }
                                                            if (bits === 0) break;
                                                            const low = bits & -bits;
                                                            cost = (wordIndex - 1) * BIT_WORD_BITS + (31 - Math.clz32(low));
                                                            bits &= bits - 1;
                                                            if (cost > budget) continue;
                                                        } else {
                                                            if (denseCost > budget) break;
                                                            cost = denseCost++;
                                                        }
                                                        const sourceBase = (row + cost) * kBestSize;
                                                        if (current[sourceBase] < 0) continue;
                                                        for (let take = 0; take <= maxTake; take++) {
                                                            if (!prefixMaskValid[take]) break;
                                                            const addMask = prefixMask[take];
                                                            if ((mask & addMask) !== 0) continue;
                                                            const r2 = rUsed + prefixRadiating[take];
                                                            if (r2 > targetR) continue;
                                                            const newCost = cost + take * bucket.cost;
                                                            if (newCost > maxBudget) break;
                                                            const g2 = gActive ? g + prefixGrand[take] : 0;
                                                            if (g2 > gStateMax || newCost > budgetByG[g2]) continue;
                                                            const newMask = mask | addMask;
                                                            const positiveCount = exactObjective ? prefixExactPositiveBuf[take] : 0;
                                                            const maxAddFront = exactObjective
                                                                ? Math.min(positiveCount, frontUsedLimit - frontUsed)
                                                                : 0;
                                                            const baseNewRowId = newMask * dpRowsPerMask + r2 * dpRowsPerR
                                                                + g2 * usedSlotsRows + (usedSlots + take) * frontStateDim;
                                                            for (let addFront = 0; addFront <= maxAddFront; addFront++) {
                                                                const valueAdd = exactObjective
                                                                    ? prefixExactBackBuf[take]
                                                                        + prefixExactGainBuf[take * frontStateDim + addFront]
                                                                    : prefix[take];
                                                                const newRowId = baseNewRowId + (exactObjective ? frontUsed + addFront : 0);
                                                                const idx = newRowId * stride + newCost;
                                                                const targetBase = idx * kBestSize;
                                                                if (useCostBitmap) {
                                                                    const bitBase = bitRowBase[newRowId];
                                                                    const word = costWordIndex[newCost];
                                                                    const bitMask = costBitMask[newCost];
                                                                    const bitWordIndex = bitBase + word;
                                                                    const wordVal = nextBits[bitWordIndex];
                                                                    if ((wordVal & bitMask) === 0) {
                                                                        nextBits[bitWordIndex] = wordVal | bitMask;
                                                                        let initialized = false;
                                                                        for (let rank = 0; rank < kBestSize; rank++) {
                                                                            const value = current[sourceBase + rank];
                                                                            if (value < 0) break;
                                                                            const newValue = value + valueAdd;
                                                                            const choiceCode = exactObjective
                                                                                ? (take | (addFront << 3))
                                                                                : (take | (rank << 3));
                                                                            if (!initialized) {
                                                                                for (let r = 1; r < kBestSize; r++) {
                                                                                    next[targetBase + r] = -1;
                                                                                }
                                                                                next[targetBase] = newValue;
                                                                                choiceBuf[targetBase] = choiceCode;
                                                                                initialized = true;
                                                                            } else {
                                                                                insertTopKValue(next, choiceBuf, targetBase,
                                                                                    newValue, choiceCode, kBestSize);
                                                                            }
                                                                        }
                                                                    } else {
                                                                        for (let rank = 0; rank < kBestSize; rank++) {
                                                                            const value = current[sourceBase + rank];
                                                                            if (value < 0) break;
                                                                            insertTopKValue(next, choiceBuf, targetBase,
                                                                                value + valueAdd,
                                                                                exactObjective ? (take | (addFront << 3)) : (take | (rank << 3)),
                                                                                kBestSize);
                                                                        }
                                                                    }
                                                                } else {
                                                                    for (let rank = 0; rank < kBestSize; rank++) {
                                                                        const value = current[sourceBase + rank];
                                                                        if (value < 0) break;
                                                                        insertTopKValue(next, choiceBuf, targetBase,
                                                                            value + valueAdd,
                                                                            exactObjective ? (take | (addFront << 3)) : (take | (rank << 3)),
                                                                            kBestSize);
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    }
                                    };
                                    for (let mask = 0; mask < dpMaskCount; mask++) {
                                        const maskRowBase = mask * dpRowsPerMask;
                                        for (let rUsed = 0; rUsed <= targetR; rUsed++) {
                                            const rRowBase = maskRowBase + rUsed * dpRowsPerR;
                                            for (let g = 0; g <= gStateMax; g++) {
                                                const gRowBase = rRowBase + g * usedSlotsRows;
                                                const budget = budgetByG[g];
                                                for (let usedSlots = 0; usedSlots <= earnerSlots; usedSlots++) {
                                                const maxTake = Math.min(items.length, earnerSlots - usedSlots);
                                                    const maxReachableFront = exactObjective
                                                        ? Math.min(frontUsedLimit, exactInitialFrontMax + usedSlots)
                                                        : 0;
                                                    for (let frontUsed = 0; frontUsed <= maxReachableFront; frontUsed++) {
                                                        const rowId = gRowBase + usedSlots * frontStateDim + frontUsed;
                                                        const row = rowId * stride;
                                                        const bitsBase = bitRowBase[rowId];
                                                        evolveRow(mask, rUsed, g, usedSlots, frontUsed, row, bitsBase, budget, maxTake);
                                                }
                                            }
                                        }
                                    }
                                    }
                                    const swap = current;
                                    current = next;
                                    next = swap;
                                    if (useCostBitmap) {
                                        const bitSwap = curBits;
                                        curBits = nextBits;
                                        nextBits = bitSwap;
                                    }
                                }

                                finalCandidateCount = 0;
                                if (useCostBitmap) {
                                    for (let mask = 0; mask < dpMaskCount; mask++) {
                                        const maskRowBase = mask * dpRowsPerMask + targetR * dpRowsPerR;
                                        for (let g = 0; g <= gStateMax; g++) {
                                            const budget = budgetByG[g];
                                            for (let frontUsed = 0; frontUsed <= frontUsedLimit; frontUsed++) {
                                                const rowId = maskRowBase + g * usedSlotsRows
                                                    + earnerSlots * frontStateDim + frontUsed;
                                                const row = rowId * stride;
                                                const bitsBase = bitRowBase[rowId];
                                                for (let w = 0; w < bitmapWordsPerRow; w++) {
                                                    let bits = curBits[bitsBase + w];
                                                    while (bits) {
                                                        const low = bits & -bits;
                                                        const bitPos = 31 - Math.clz32(low);
                                                        bits &= bits - 1;
                                                        const cost = w * BIT_WORD_BITS + bitPos;
                                                        if (cost > budget) continue;
                                                        const stateBase = (row + cost) * kBestSize;
                                                        for (let rank = 0; rank < kBestSize; rank++) {
                                                            const value = current[stateBase + rank];
                                                            if (value < 0) break;
                                                            insertFinalCandidate(value, cost, g, mask, rank, frontUsed);
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                } else {
                                    for (let mask = 0; mask < dpMaskCount; mask++) {
                                        const stateOff = mask * maskStride + targetR * gStateStrideLocal;
                                        for (let g = 0; g <= gStateMax; g++) {
                                            for (let cost = 0; cost <= budgetByG[g]; cost++) {
                                                for (let frontUsed = 0; frontUsed <= frontUsedLimit; frontUsed++) {
                                                    const stateBase = (stateOff + g * gStride
                                                        + (earnerSlots * frontStateDim + frontUsed) * stride + cost) * kBestSize;
                                                    for (let rank = 0; rank < kBestSize; rank++) {
                                                        const value = current[stateBase + rank];
                                                        if (value < 0) break;
                                                        insertFinalCandidate(value, cost, g, mask, rank, frontUsed);
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                if (finalCandidateCount === 0) continue;

                                for (let candidateIndex = 0; candidateIndex < finalCandidateCount; candidateIndex++) {
                                    let remainingSlots = earnerSlots;
                                    let remainingCost = finalCandidateCosts[candidateIndex];
                                    let remainingG = finalCandidateGs[candidateIndex];
                                    let remainingMask = finalCandidateMasks[candidateIndex];
                                    let remainingR = targetR;
                                    let remainingRank = finalCandidateRanks[candidateIndex];
                                    let remainingFront = finalCandidateFronts[candidateIndex];
                                    const chosen = [];
                                    const seenIds = new Set();
                                    let duplicate = false;
                                    for (let b = bucketsForPlan.length - 1; b >= 0; b--) {
                                        const bucket = bucketsForPlan[b];
                                        const items = bucket.items;
                                        const stateBase = (remainingMask * maskStride + remainingR * gStateStrideLocal
                                            + remainingG * gStride
                                            + (remainingSlots * frontStateDim + remainingFront) * stride
                                            + remainingCost) * kBestSize;
                                        const takeCode = choiceBufs[b][stateBase + remainingRank];
                                        if (takeCode < 0) {
                                            duplicate = true;
                                            break;
                                        }
                                        const take = takeCode & 7;
                                        const addFront = exactObjective ? ((takeCode >> 3) & 3) : 0;
                                        const previousRank = exactObjective ? 0 : (takeCode >> 3);
                                        let consumedMask = 0;
                                        let consumedRadiating = 0;
                                        for (let i = 0; i < take; i++) {
                                            const item = items[i];
                                            if (item.dummy) continue;
                                            consumedMask |= (item.entry.dpConflictMask || 0);
                                            if (item.entry.is15) consumedRadiating++;
                                            const id = item.entry.svtKey;
                                            if (usedProviderIds.has(id) || seenIds.has(id)) {
                                                duplicate = true;
                                                break;
                                            }
                                            seenIds.add(id);
                                            const points = item.zero ? 0
                                                : exactUnweightedPoints(CONTEXT.baseBond, item.percent, totalProviders);
                                            const forms = formsBySvt.get(id) || [item.entry];
                                            const formMatters = !item.zero && forms.some(other => other.form.k !== item.entry.form.k
                                                && (other.cost !== item.entry.cost
                                                    || exactUnweightedPoints(CONTEXT.baseBond,
                                                        entryPercentPoints(other, rateVectorBuffer, contextUniversal,
                                                            partyPercent + (eventSelfBonus.get(id) || 0)),
                                                        totalProviders) !== points));
                                            chosen.push({
                                                entry: item.entry,
                                                points,
                                                percent: item.percent,
                                                formMatters,
                                                zero: !!item.zero
                                            });
                                        }
                                        if (duplicate) break;
                                        remainingMask &= ~consumedMask;
                                        remainingR -= consumedRadiating;
                                        if (gActive) {
                                            let gAdd = 0;
                                            for (let i = 0; i < take; i++) {
                                                if (!items[i].dummy && items[i].entry.isGrand) gAdd++;
                                            }
                                            remainingG -= gAdd;
                                        }
                                        remainingSlots -= take;
                                        remainingCost -= take * bucket.cost;
                                        remainingFront -= addFront;
                                        remainingRank = previousRank;
                                    }
                                    if (duplicate || remainingSlots !== 0 || remainingCost !== 0 || remainingMask !== 0
                                        || remainingR !== 0 || remainingRank !== 0
                                        || (exactObjective ? remainingFront > exactInitialFrontMax : remainingFront !== 0)) continue;

                                    // 同人物互斥：岸波白野 男/女 这类不能同时进队（chosen 之间 + chosen/provider）
                                    const chosenGroups = new Set();
                                    let groupConflict = false;
                                    for (const item of chosen) {
                                        if (!item.entry.exclusiveGroup) continue;
                                        if (chosenGroups.has(item.entry.exclusiveGroup)) {
                                            groupConflict = true;
                                            break;
                                        }
                                        chosenGroups.add(item.entry.exclusiveGroup);
                                    }
                                    if (!groupConflict) {
                                        for (const provider of providers) {
                                            if (!provider.exclusiveGroup) continue;
                                            if (chosenGroups.has(provider.exclusiveGroup)) {
                                                groupConflict = true;
                                                break;
                                            }
                                        }
                                    }
                                    if (groupConflict) continue;

                                    // 必选收益者（required/grand/party）的固定点数 + DP 选出的收益者，
                                    // 按实际可用槽位/锁定槽位精确计分（锁定从者作为常数项，直接可用槽位移除了禁用/系统位）。
                                    chosen.sort((a, b) => b.points - a.points);
                                    for (const supportPos of currentSupportPositions) {
                                        const total = scoreTeamForSupportPos(supportPos, mandatory, mandatoryEarners,
                                            mandatoryPercents, chosen, providers, contextDirect, totalProviders);
                                        const prev = bestByPos.get(supportPos);
                                        if (!prev || total > prev.total) {
                                            bestByPos.set(supportPos, {
                                                total,
                                                P: totalProviders,
                                                chosen,
                                                providers: [...providers],
                                                mandatory: [...mandatory],
                                                mandatoryPointsById: new Map(mandatoryEarners.map((entry, index) => [entry, mandatoryPoints[index]]))
                                            });
                                        }
                                    }
                                }
                            }
                        }
                        }

                        for (const [supportPos, best] of bestByPos) {
                            const result = {
                                total: best.total,
                                best: {
                                    total: best.total,
                                    P: best.P,
                                    chosen: best.chosen,
                                    providerEntries: best.providers
                                },
                                buckets: bucketsForPlan.filter(bucket => !bucket.dummy),
                                reserved: best.mandatory,
                                reservedPoints: best.mandatoryPointsById
                            };
                            const team = buildTeamPlan(result, ces, supportCEs, supportPos,
                                dpGrandEntry, modeCtx);
                            // 计分口径统一精确计算（页面结算函数），不再区分普通/戴冠
                            const exactScore = calculateTeamBondGain(team, exactScoreOptions, partyProvidersForScoring).totalPoints;
                            const inserted = insertTopResult(topResults, {
                                totalScore: exactScore,
                                team,
                                supportCEs,
                                supportPos
                            });
                            if (inserted === 'dup') dupSkipped++;
                        }
                        evaluationCount++;
                        tickProgress();
                    }
                }
            }
        }

        return {topResults, evaluationCount, dupSkipped, cePruned, contextPruned, comboPruned};
    };

        // 必选冠位（戴冠战初始条件）：按「候选从者 × 全部可用形态」逐个求解后合并——
        // 与普通必选从者走同一套形态枚举语义，不再对冠位做「只取首个形态」的特殊处理
        if (modeCtx.requireGrandMandatory) {
            const grandEntriesBySvt = new Map();
            for (const grand of grandCandidates) {
                const forms = entries.filter(item => String(item.svt.id) === String(grand.id));
                if (forms.length === 0) {
                    return {
                        topResults: [],
                        evaluationCount: 0,
                        dupSkipped: 0,
                        crossPruned,
                        contextPruned: 0,
                        comboPruned: 0,
                        bucketCacheHits: 0,
                        bucketCacheMisses: 0,
                        bucketCacheEvicted: 0,
                        cePruned: 0,
                        constraintError: `冠位从者 ${grand.name || grand.id} 在当前池中没有可用形态`
                    };
                }
                grandEntriesBySvt.set(String(grand.id), forms);
            }
            const merged = [];
            let evaluationCount = 0;
            let dupSkipped = 0;
            let cePruned = 0;
            let contextPruned = 0;
            let comboPruned = 0;
            for (const grand of grandCandidates) {
                const grandId = String(grand.id);
                const runGrand = () => {
                    for (const grandEntry of grandEntriesBySvt.get(grandId)) {
                        const result = runDPOptimize(grandEntry);
                        evaluationCount += result.evaluationCount;
                        dupSkipped += result.dupSkipped;
                        cePruned += result.cePruned || 0;
                        contextPruned += result.contextPruned || 0;
                        comboPruned += result.comboPruned || 0;
                        for (const item of result.topResults) {
                            insertTopResult(merged, item);
                        }
                    }
                };
                if (forcedGrandSlot !== null) runWithTemporaryServantSlotLock(grandId, forcedGrandSlot, runGrand);
                else runGrand();
            }
            return {
                topResults: merged,
                evaluationCount,
                dupSkipped,
                crossPruned,
                contextPruned,
                comboPruned,
                bucketCacheHits,
                bucketCacheMisses,
                bucketCacheEvicted,
                cePruned,
                ...(merged.length === 0 ? {
                    constraintError: '当前约束下没有可行方案（检查必选从者/礼装的 Cost、礼装位与职阶限制）'
                } : {})
            };
        }
        if (!modeCtx.requireGrandMandatory && forcedGrandSlot !== null) {
            const grandEntries = entries.filter(entry => entry.isGrand);
            if (grandEntries.length === 0) {
                return {
                    topResults: [],
                    evaluationCount: 0,
                    dupSkipped: 0,
                    crossPruned,
                    contextPruned: 0,
                    comboPruned: 0,
                    bucketCacheHits: 0,
                    bucketCacheMisses: 0,
                    bucketCacheEvicted: 0,
                    cePruned: 0,
                    constraintError: '锁定的第二张礼装要求该位置为冠位从者，但当前没有可用的冠位从者'
                };
            }
            const merged = [];
            let evaluationCount = 0;
            let dupSkipped = 0;
            let cePruned = 0;
            let contextPruned = 0;
            let comboPruned = 0;
            for (const grandEntry of grandEntries) {
                const runGrand = () => {
                    const result = runDPOptimize(grandEntry);
                    evaluationCount += result.evaluationCount;
                    dupSkipped += result.dupSkipped;
                    cePruned += result.cePruned || 0;
                    contextPruned += result.contextPruned || 0;
                    comboPruned += result.comboPruned || 0;
                    for (const item of result.topResults) {
                        insertTopResult(merged, item);
                    }
                };
                runWithTemporaryServantSlotLock(String(grandEntry.svt.id), forcedGrandSlot, runGrand);
            }
            return {
                topResults: merged,
                evaluationCount,
                dupSkipped,
                crossPruned,
                contextPruned,
                comboPruned,
                bucketCacheHits,
                bucketCacheMisses,
                bucketCacheEvicted,
                cePruned,
                ...(merged.length === 0 ? {
                    constraintError: '当前约束下没有可行方案（检查必选从者/礼装的 Cost、礼装位与职阶限制）'
                } : {})
            };
        }
        const result = runDPOptimize();
        if (result.topResults.length === 0) {
            result.constraintError = '当前约束下没有可行方案（检查必选从者/礼装的 Cost、礼装位与职阶限制）';
        }
        return {...result, crossPruned, bucketCacheHits, bucketCacheMisses, bucketCacheEvicted};
}

// 批次模式下 DP Worker 常驻会话：init 发一次 prepared base，后续只接收批次组合与全局阈值
let workerSessionBase = null;

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    self.onmessage = function (e) {
        const {action, payload, shardCount, batchSize, batchId} = e.data || {};
        try {
            if (action === 'init') {
                workerSessionBase = payload && payload.prepared ? payload.prepared : null;
                self.postMessage({status: 'initialized', batchId});
                return;
            }
            if (action === 'prepare') {
                // 准备 Worker：只做共享预处理 + 压缩编码（不含 DP）
                const prepared = prepareOptimization(payload || {});
                if (prepared.constraintError) {
                    self.postMessage({status: 'prepared', data: {constraintError: prepared.constraintError}});
                } else if (prepared.earlyResult) {
                    self.postMessage({status: 'prepared', data: {earlyResult: prepared.earlyResult}});
                } else if (Number(batchSize) > 0) {
                    const workEstimate = prepared.combos.length
                        * Math.max(1, prepared.supportCombos.length)
                        * Math.max(1, prepared.partyStates.length)
                        * Math.max(1, prepared.requiredAssignments.length);
                    // 小任务整批一次交给单个 Worker（减少重复固定开销）；大任务按批次动态协调
                    const effectiveBatchSize = workEstimate < 80000
                        ? Math.max(1, prepared.combos.length)
                        : batchSize;
                    // 小任务不需要共享阈值，保持原 DFS 顺序由 Worker 内部排序即可；
                    // 大任务在准备阶段按组合级上界全局排序，让高潜力组合优先派发。
                    if (workEstimate >= 80000 && prepared.prune !== false) {
                        sortPreparedCombosByBound(prepared);
                    }
                    self.postMessage({status: 'prepared', data: encodePreparedForBatches(prepared, effectiveBatchSize)});
                } else {
                    self.postMessage({status: 'prepared', data: encodePreparedForTransfer(prepared, Math.max(1, shardCount || 1))});
                }
                return;
            }
            if (action === 'calculateBatch') {
                if (!workerSessionBase) throw new Error('DP Worker 会话尚未初始化');
                const prepared = {
                    ...workerSessionBase,
                    shardCombos: payload && payload.shardCombos,
                    initialThreshold: payload && payload.initialThreshold,
                    _sessionBase: workerSessionBase
                };
                const result = optimize({prepared}, count => {
                    self.postMessage({status: 'progress', data: {count, batchId}});
                });
                self.postMessage({status: 'done', data: result, batchId});
                return;
            }
            if (action !== 'calculate') return;
            const result = optimize(payload, count => {
                self.postMessage({status: 'progress', data: {count}});
            });
            self.postMessage({status: 'done', data: result, batchId});
        } catch (err) {
            self.postMessage({status: 'error', error: err.message, stack: err.stack});
        }
    };
}

export {optimize, prepareOptimization, encodePreparedForTransfer, encodePreparedForBatches, sortPreparedCombosByBound, buildEntries, buildCEDominance, comboIsDominated, solveExactPositionAssignment};
