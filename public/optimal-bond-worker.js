// optimal-bond-worker.js
// 组队最优化：Cost 骨架枚举 + 礼装组合枚举 + 按形态计算收益 + 15 绊/全队 provider 计数
//
// 设计要点（docs/optimizer-p0-design.md）：
// 1. 从者按形态（再临/灵衣）计算特性，不再把不同形态的特性取并集；
// 2. 评分统一走 teamBondScore 的羁绊点数；
// 3. 固定「骨架 + 礼装组合 + 位次 + 全局计数」后，各 Cost 桶的选择互不影响，
//    桶内取最高点数即为该组合下的最优；
// 4. 15 绊 provider 用"桶内计数 DP"精确处理，全队型活动 provider 用子集枚举。
import { matchesBondCETrait, getCEBonusValue, getUniversalCEBonusValue, getTraitCEBonusRate, getCEDirectValue } from './modules/bondBonusRules.js';
import { getExclusiveGroup } from './modules/servantExclusion.js';
import { getServantForms } from './modules/servantForms.js';
import { isServantUpgradable } from './modules/bondMath.js';

const OPTIMIZE_LIMIT = 5;
const MAX_PARTY_STATES = 16;
const MAX_BUCKET_CANDIDATES = 7; // 每个 Cost 桶最多参与打分的候选数（=最多上阵人数+2）
const STATIC_CANDIDATES_PER_COST = 12; // 静态预筛：每桶按理论上限保留的形态数

// 每次 calculate 的上下文
let CONTEXT = null;

// ==================== 通用工具 ====================
function getCombinationsWithRepetition(values, count) {
    const results = [];
    function backtrack(current, start) {
        if (current.length === count) {
            results.push([...current]);
            return;
        }
        for (let i = start; i < values.length; i++) {
            current.push(values[i]);
            backtrack(current, i);
            current.pop();
        }
    }
    backtrack([], 0);
    return results;
}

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
function moveRequiredCEsToFront(universal, requiredCounts) {
    if (!requiredCounts || requiredCounts.size === 0) return universal;
    const needed = new Map(requiredCounts);
    const front = [];
    const rest = [];
    for (const ce of universal) {
        const key = ceConstraintKey(ce);
        const left = needed.get(key) || 0;
        if (left > 0) {
            front.push(ce);
            needed.set(key, left - 1);
        } else {
            rest.push(ce);
        }
    }
    return [...front, ...rest];
}

function groupCEPoolByCost(ces) {
    const buckets = {};
    for (const ce of ces) {
        const cost = ce.cost || 12;
        if (!buckets[cost]) buckets[cost] = {universal: [], trait: []};
        buckets[cost][ce.type === 'universal' ? 'universal' : 'trait'].push(ce);
    }
    return buckets;
}

// ==================== 礼装支配链剪枝 ====================
// 同一 Cost 下，如果 A 的加成不低于 B，且 A 能覆盖 B 覆盖的所有形态，
// 那么「含 B 不含 A」的组合都可以把 B 换成 A 而不变差，可以直接剪掉。
// 多个支配者之间是传递链（A→B→C）：含 C 不含 B 会被剪，含 B 不含 A 也会被剪。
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
            cover: coverOf(ce)
        });
    }

    const dominators = new Map();
    const list = [...unique.values()];
    for (const a of list) {
        for (const b of list) {
            if (a.key === b.key) continue;
            // 通用礼装之间已经由「同 Cost 前缀取加成最高」保证顺序，不需要再做支配过滤
            if (a.type === 'universal' && b.type === 'universal') continue;
            if (a.cost !== b.cost) continue; // 只做同 Cost 交换，避免改变礼装 Cost 配置
            if (a.bonus < b.bonus) continue;
            if (b.cover !== 0n && (b.cover & ~a.cover) !== 0n) continue;
            const strict = a.bonus > b.bonus || a.cover !== b.cover;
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

// 同一 Cost 下通用礼装只取加成最高的前 u 张（前缀支配）
// 必选通用礼装会被排到桶首，保证前缀一定包含它们；最后再按 requiredCounts 过滤组合
function expandOwnCECombos(config, ceBuckets, requiredCounts) {
    let combos = [[]];
    for (const cost in config.ceCostDist) {
        const countNeeded = config.ceCostDist[cost];
        const bucket = ceBuckets[cost] || {universal: [], trait: []};
        const traitCount = bucket.trait.length;

        const nextGeneration = [];
        for (const currentCombo of combos) {
            for (let u = 0; u <= Math.min(countNeeded, bucket.universal.length); u++) {
                const traitNeeded = countNeeded - u;
                if (traitNeeded > traitCount) continue;
                const universalTaken = bucket.universal.slice(0, u);
                getKIndexCombinations(traitCount, traitNeeded).forEach(idxs => {
                    const items = [...currentCombo, ...universalTaken];
                    idxs.forEach(i => items.push(bucket.trait[i]));
                    nextGeneration.push(items);
                });
            }
        }
        combos = nextGeneration;
        if (combos.length === 0) break;
    }
    if (requiredCounts && requiredCounts.size > 0) {
        combos = combos.filter(combo => comboMeetsRequiredCEs(combo, requiredCounts));
    }
    return combos;
}

function getKIndexCombinations(n, k) {
    if (k === 0) return [[]];
    if (k > n) return [];
    const results = [];
    const current = [];
    function backtrack(start) {
        if (current.length === k) {
            results.push([...current]);
            return;
        }
        for (let i = start; i < n; i++) {
            current.push(i);
            backtrack(i + 1);
            current.pop();
        }
    }
    backtrack(0);
    return results;
}

// 助战礼装组合：槽位无序；两槽时午餐被午茶支配
// requiredCounts 非空时关闭支配剪枝（否则必选的午餐可能被当成被支配卡直接删掉）
function expandSupportCECombos(pool, slotCount, options = {}) {
    const respectDominance = options.respectDominance !== false;
    const hasTeatime = respectDominance && pool.some(ce => ce.universalType === 'chaldea_teatime');
    const isDominatedLunch = ce => hasTeatime && ce.universalType === 'chaldea_lunchtime';

    if (slotCount <= 1) {
        const kept = pool.filter(ce => !isDominatedLunch(ce));
        return (kept.length > 0 ? kept : pool).map(ce => [ce]);
    }

    const combos = [];
    for (let i = 0; i < pool.length; i++) {
        for (let j = i + 1; j < pool.length; j++) {
            const a = pool[i];
            const b = pool[j];
            if (isDominatedLunch(a) && b.type === 'trait') continue;
            if (isDominatedLunch(b) && a.type === 'trait') continue;
            combos.push([a, b]);
        }
    }
    return combos.length > 0 ? combos : pool.map(ce => [ce]);
}

// ==================== 候选与评分 ====================
function isTruthyFlag(value) {
    return value === true || value === 'true' || value === 1 || value === '1';
}

// 职阶约束：七骑按各自职阶，其余（Shielder/Ruler/…/Beast 等）归到 extra
const SEVEN_CLASS_KEYS = new Set(['saber', 'archer', 'lancer', 'rider', 'caster', 'assassin', 'berserker']);
const ALL_CLASS_KEYS = ['saber', 'archer', 'lancer', 'rider', 'caster', 'assassin', 'berserker', 'extra'];

function classConstraintKeyOf(svt) {
    const className = String(svt && svt.className || '');
    return SEVEN_CLASS_KEYS.has(className) ? className : 'extra';
}

function buildAllowedClassKeys(classConstraints) {
    const required = new Set(((classConstraints && classConstraints.required) || []).map(String));
    const excluded = new Set(((classConstraints && classConstraints.excluded) || []).map(String));
    const allowed = required.size > 0 ? new Set(required) : new Set(ALL_CLASS_KEYS);
    for (const key of excluded) allowed.delete(key);
    return allowed;
}

/**
 * 构建形态级候选（每个从者 × 每个形态一条）
 * constraints: {requiredServantIds, excludedServantIds, formOverrides, allowedClassKeys}
 *   - 排除从者 / 职阶不在允许集合内的从者直接不进候选；
 *   - 必选从者打上 required 标记，评估时优先占位（保证一定在队伍里）；
 *   - formOverrides[id] 指定形态时只保留该形态。
 */
function buildEntries(servantPool, userOptions, constraints = {}) {
    const allowUnowned = userOptions && userOptions.servantOwned === false;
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
        if (allowedClassKeys && !allowedClassKeys.has(classConstraintKeyOf(svt))) continue;
        const overrideForm = formOverrides[svtId];
        const forms = getServantForms(svt);
        const upgradable = isServantUpgradable(svt) || (allowUnowned && svt.status !== '2');
        const is15 = Number(svt.friendshipRank) === 15;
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
        for (const [trait, index] of traitIndex) {
            if (matchesBondCETrait(trait, entry.form.t, entry.svt.className)) {
                mask |= (1 << index);
                maxRate += rates[index];
            }
        }
        entry.mask = mask;
        entry.maxRate = maxRate;
    }
}

function comboRateVector(ownCEs, supportCEs, traitIndex, rates) {
    const vector = new Float64Array(rates.length);
    for (const ce of [...ownCEs, ...supportCEs]) {
        if (!ce || ce.type !== 'trait' || !ce.trait) continue;
        const index = traitIndex.get(ce.trait);
        if (index !== undefined) vector[index] += rates[index];
    }
    return vector;
}

function universalPercentOf(ownCEs, supportCEs) {
    let percent = 0;
    for (const ce of ownCEs) percent += getUniversalCEBonusValue(ce, false) * 100;
    for (const ce of supportCEs) percent += getUniversalCEBonusValue(ce, true) * 100;
    return percent;
}

/**
 * 当前从者吃到的活动自身加成（百分点），预计算一次
 * calcType=multiplication 的 1200/1300 只是数据写法，游戏里按加算百分点生效、
 * 与特性礼装同一乘区（已实测确认：两个 ×1.2 叠加是 +40，不是 ×1.44）
 */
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
 * 单个形态在当前礼装组合下的基础点数（不含 15 绊辐射与固定值礼装）
 */
function entryBasePoints(entry, rateVector, universalPercent, eventSelfPercent) {
    let percent = universalPercent + eventSelfPercent;
    let mask = entry.mask;
    let index = 0;
    while (mask) {
        if (mask & 1) percent += rateVector[index];
        mask >>= 1;
        index++;
    }
    // 与页面侧同一口径：先把浮点百分比归一到 1e-6，避免 44.999999… 被 floor 成 449
    percent = Math.round(percent * 1e6) / 1e6;
    return CONTEXT.baseBond + Math.floor(CONTEXT.baseBond * percent / 100);
}

/**
 * 在指定的 Cost 骨架下求最优选人
 * @returns {{total:number, team:Array, usedEntries:Array}|null}
 */
function evaluateSkeleton({
    costCombo,
    ownCEs,
    supportCEs,
    groups,
    mode,
    grandEntry,
    requiredEntries,
    partyEntries,
    partyPercent,
    excludedSvtIds,
    formsBySvt,
    rateVector,
    universalPercent,
    direct = 0,
    eventSelfBonus
}) {
    const bucketCounts = new Map();
    for (const cost of costCombo) bucketCounts.set(cost, (bucketCounts.get(cost) || 0) + 1);

    const usedSvtIds = new Set();
    const usedExclusiveGroups = new Set();
    const reserved = [];
    const remaining = new Map(bucketCounts);

    const reserve = (entry) => {
        if (!entry) return false;
        if (usedSvtIds.has(entry.svt.id)) return false;
        // 同人物互斥（岸波白野 男/女）：同一组只能进一个
        if (entry.exclusiveGroup && usedExclusiveGroups.has(entry.exclusiveGroup)) return false;
        const available = remaining.get(entry.cost) || 0;
        if (available <= 0) return false;
        remaining.set(entry.cost, available - 1);
        usedSvtIds.add(entry.svt.id);
        if (entry.exclusiveGroup) usedExclusiveGroups.add(entry.exclusiveGroup);
        reserved.push(entry);
        return true;
    };

    if (grandEntry && !reserve(grandEntry)) return null;

    // 固定值礼装（英灵肖像 +50）在位次倍率之后才加，因此这里不并入 pointsOf：
    // 排序/形态比较只看百分比部分，direct 在汇总时按「收益者人数」直接加到总分上
    const pointsOf = (entry) => entryBasePoints(
        entry,
        rateVector,
        universalPercent,
        (eventSelfBonus.get(String(entry.svt.id)) || 0) + partyPercent
    );

    // 必选从者：先占掉一个 Cost 相等的骨架槽位，再填其余槽位。
    // 形态按当前礼装组合选「点数最高的可用形态」；指定形态时 entries 里只剩那一个形态。
    if (requiredEntries && requiredEntries.size > 0) {
        for (const candidates of requiredEntries.values()) {
            if (!candidates || candidates.length === 0) return null;
            if (candidates.some(entry => usedSvtIds.has(entry.svt.id))) continue;
            let pick = null;
            for (const entry of candidates) {
                if ((remaining.get(entry.cost) || 0) <= 0) continue;
                const score = pointsOf(entry);
                if (!pick || score > pick.score || (score === pick.score && entry.cost < pick.entry.cost)) {
                    pick = {entry, score};
                }
            }
            if (!pick || !reserve(pick.entry)) return null;
        }
    }

    for (const entry of partyEntries || []) {
        // 必选从者可能同时就是活动 provider：此时已经占位，不用重复预定
        if (entry && usedSvtIds.has(entry.svt.id)) continue;
        if (!reserve(entry)) return null;
    }

    // 形态是否影响结果：同一从者的其他形态若有不同 Cost 或不同点数，说明"选哪个形态"有意义
    const formMattersOf = (entry, basePoints) => {
        const forms = (formsBySvt && formsBySvt.get(String(entry.svt.id))) || [entry];
        if (forms.length <= 1) return false;
        return forms.some(other => other.form.k !== entry.form.k
            && (other.cost !== entry.cost || pointsOf(other) !== basePoints));
    };

    // 每个 Cost 桶的候选：可升级 + 未满 15 的形态，按基础点数降序
    const excluded = excludedSvtIds || new Set();
    const isOtherGrand = (entry) => mode === 'grand'
        && entry.isGrand
        && (!grandEntry || String(entry.svt.id) !== String(grandEntry.svt.id));

    const buckets = [];
    for (const [cost, count] of remaining) {
        const all = groups.get(cost) || [];
        const candidates = all
            .filter(entry => entry.upgradable && !entry.is15 && !usedSvtIds.has(entry.svt.id) && !excluded.has(String(entry.svt.id)) && !isOtherGrand(entry))
            .map(entry => ({entry, base: pointsOf(entry)}))
            .sort((a, b) => b.base - a.base)
            .slice(0, MAX_BUCKET_CANDIDATES);
        const providers = all.filter(entry => entry.is15 && !entry.upgradable && !usedSvtIds.has(entry.svt.id) && !excluded.has(String(entry.svt.id)) && !isOtherGrand(entry));
        buckets.push({cost, count, candidates, providers});
    }

    // 助战位次只有 2/3 两种：位次只影响倍率分配，不影响桶内选人，
    // 所以骨架只评估一次，分别算两个位次的总分，各自保留最优 P。
    const multipliersFor = (supportPos) => {
        const teamBonus = supportPos < 3 ? 0.04 : 0;
        const multipliers = [];
        for (let i = 0; i < 6 && multipliers.length < costCombo.length; i++) {
            if (i !== supportPos) multipliers.push((i < 3 ? 1.2 : 1.0) + teamBonus);
        }
        multipliers.sort((a, b) => b - a);
        return multipliers;
    };
    const multiplierSets = new Map([[2, multipliersFor(2)], [3, multipliersFor(3)]]);

    const reserved15Count = reserved.filter(entry => entry.is15 && !entry.upgradable).length;
    const maxProviders = Math.min(
        Math.max(0, 5 - reserved15Count),
        buckets.reduce((sum, bucket) => sum + Math.min(bucket.providers.length, bucket.count), 0)
    );

    const bestByPos = new Map();

    // 枚举 15 绊 provider 的入队数量 P
    for (let P = 0; P <= maxProviders; P++) {
        const totalProviders = P + reserved15Count;
        const radiationAdd = Math.floor(CONTEXT.baseBond * 25 * totalProviders / 100);
        const allocation = allocateProviders(buckets, P);
        if (!allocation) continue;

        const earnerPoints = [];
        const chosen = [];
        const providerEntries = [];
        const used = new Set(usedSvtIds);
        const usedGroups = new Set(usedExclusiveGroups);
        let feasible = true;

        for (let i = 0; i < buckets.length; i++) {
            const bucket = buckets[i];
            const providerTaken = allocation[i];
            const earnerCount = bucket.count - providerTaken;
            let taken = 0;
            for (const candidate of bucket.candidates) {
                if (taken >= earnerCount) break;
                if (used.has(candidate.entry.svt.id)) continue;
                if (candidate.entry.exclusiveGroup && usedGroups.has(candidate.entry.exclusiveGroup)) continue;
                used.add(candidate.entry.svt.id);
                if (candidate.entry.exclusiveGroup) usedGroups.add(candidate.entry.exclusiveGroup);
                const points = candidate.base + radiationAdd;
                earnerPoints.push(points);
                chosen.push({
                    entry: candidate.entry,
                    points,
                    formMatters: formMattersOf(candidate.entry, candidate.base)
                });
                taken++;
            }
            if (taken < earnerCount) {
                feasible = false;
                break;
            }
            for (let k = 0; k < providerTaken; k++) {
                const provider = bucket.providers[k];
                // 同人物互斥：两个 15 绊 provider 也受同一组只能进一个的限制
                if (provider.exclusiveGroup && usedGroups.has(provider.exclusiveGroup)) {
                    feasible = false;
                    break;
                }
                if (provider.exclusiveGroup) usedGroups.add(provider.exclusiveGroup);
                providerEntries.push(provider);
            }
            if (!feasible) break;
        }
        if (!feasible) continue;

        for (const entry of reserved) {
            // 必选/活动 provider 可能是满绊或「待开放」状态：不可升级就没有收益，但仍要占队位
            if (!entry.upgradable) continue;
            const base = pointsOf(entry);
            const points = base + radiationAdd;
            earnerPoints.push(points);
            chosen.push({entry, points, formMatters: formMattersOf(entry, base)});
        }

        const sorted = [...earnerPoints].sort((a, b) => b - a);
        chosen.sort((a, b) => b.points - a.points);
        for (const [pos, multipliers] of multiplierSets) {
            let total = 0;
            for (let i = 0; i < sorted.length; i++) {
                // 位次倍率只作用于百分比部分；direct 是每名收益者的固定加点，放在倍率之后
                total += sorted[i] * (multipliers[i] !== undefined ? multipliers[i] : 1) + direct;
            }
            const prev = bestByPos.get(pos);
            if (!prev || total > prev.total) {
                bestByPos.set(pos, {
                    total,
                    P: totalProviders,
                    chosen,
                    providerEntries: [...providerEntries]
                });
            }
        }
    }

    if (bestByPos.size === 0) return null;
    const results = new Map();
    for (const [pos, best] of bestByPos) {
        results.set(pos, {total: best.total, best, buckets, reserved});
    }
    return results;
}

// 把 P 个 15 绊 provider 分配到各桶（桶数 ≤6，P ≤5）
function allocateProviders(buckets, P) {
    if (P === 0) return buckets.map(() => 0);
    const maxPerBucket = buckets.map(bucket => Math.min(bucket.providers.length, bucket.count));
    const result = new Array(buckets.length).fill(0);

    function dfs(index, left) {
        if (index === buckets.length) return left === 0;
        const maxHere = Math.min(maxPerBucket[index], left);
        for (let take = maxHere; take >= 0; take--) {
            result[index] = take;
            if (dfs(index + 1, left - take)) return true;
        }
        result[index] = 0;
        return false;
    }

    return dfs(0, P) ? [...result] : null;
}

// ==================== 结果收集 ====================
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

// ==================== 主流程 ====================
function buildCostLadder(entries) {
    const costs = new Set();
    for (const entry of entries) costs.add(entry.cost);
    return [...costs].sort((a, b) => b - a);
}

function generateAbstractCostConfigs(costLimit, cePool, mode, ladder, availableCostSlots, grandCost = 0) {
    const configs = [];
    const availableCECosts = Array.from(new Set(cePool.map(ce => ce.cost || 12))).sort((a, b) => b - a);
    const minServantCount = mode === 'grand' ? availableCostSlots : 1;
    const maxServantCount = mode === 'grand' ? availableCostSlots : availableCostSlots;

    for (let servantCount = minServantCount; servantCount <= maxServantCount; servantCount++) {
        const normalCount = mode === 'grand' ? servantCount - 1 : servantCount;
        if (normalCount < 0) continue;
        const servantCombos = getCombinationsWithRepetition(ladder, normalCount);
        for (const combo of servantCombos) {
            const servantCosts = mode === 'grand' ? [grandCost, ...combo] : [...combo];
            const sCostSum = servantCosts.reduce((a, b) => a + b, 0);
            if (sCostSum > costLimit) continue;

            const maxCECount = mode === 'grand' ? servantCount + 1 : servantCount;
            for (let ceCount = 0; ceCount <= maxCECount; ceCount++) {
                const ceCostCounts = {};
                for (const ce of cePool) {
                    const cost = ce.cost || 12;
                    ceCostCounts[cost] = (ceCostCounts[cost] || 0) + 1;
                }

                const distributions = getCECostDistributions(ceCount, 0, availableCECosts, ceCostCounts);
                const minCECost = availableCECosts.length > 0 ? availableCECosts[availableCECosts.length - 1] : 999;
                for (const dist of distributions) {
                    let ceTotalCost = 0;
                    let maxSingleCECost = 0;
                    for (const cost in dist) {
                        const count = dist[cost];
                        const costVal = parseInt(cost);
                        ceTotalCost += costVal * count;
                        if (count > 0 && costVal > maxSingleCECost) maxSingleCECost = costVal;
                    }
                    if (mode === 'grand' && ceCount > 0) ceTotalCost -= maxSingleCECost;

                    const totalCost = sCostSum + ceTotalCost;
                    if (totalCost > costLimit) continue;

                    const remainingCost = costLimit - totalCost;
                    if (mode !== 'grand' && ceCount < servantCount && ceCount < cePool.length && remainingCost >= minCECost) continue;
                    if (mode === 'grand' && ceCount < (servantCount + 1) && ceCount < cePool.length && remainingCost >= minCECost) continue;

                    configs.push({
                        servantCount,
                        servantCosts,
                        ceCount,
                        ceCostDist: dist,
                        totalCost
                    });
                }
            }
        }
    }
    return configs;
}

function getCECostDistributions(remainingCount, costIndex, availableCECosts, ceCostCounts) {
    if (remainingCount === 0) return [{}];
    if (costIndex >= availableCECosts.length) return [];
    const cost = availableCECosts[costIndex];
    const maxAvailable = ceCostCounts[cost] || 0;
    const results = [];
    for (let n = 0; n <= Math.min(remainingCount, maxAvailable); n++) {
        const subDists = getCECostDistributions(remainingCount - n, costIndex + 1, availableCECosts, ceCostCounts);
        subDists.forEach(sub => {
            const dist = {...sub};
            if (n > 0) dist[cost] = n;
            results.push(dist);
        });
    }
    return results;
}

function buildTeamPlan(result, ownCEs, supportCEs, supportPos, grandEntry, mode) {
    const team = new Array(6).fill(null);
    team[supportPos] = {
        servant: {
            id: 'support',
            name: '助战从者',
            cost: 0,
            className: mode === 'grand' && grandEntry ? grandEntry.svt.className : 'unknown',
            isGrandSvt: mode === 'grand'
        },
        ce: supportCEs[0] && supportCEs[0].type !== 'none' ? supportCEs[0] : null,
        extraCE: supportCEs[1] && supportCEs[1].type !== 'none' ? supportCEs[1] : null,
        isSupport: true,
        formKey: null,
        formName: '助战从者',
        formCost: 0,
        alternatives: []
    };

    const availableSlots = [0, 1, 2, 3, 4, 5].filter(i => i !== supportPos);
    const radiation = Math.floor(CONTEXT.baseBond * 25 * (result.best.P || 0) / 100);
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
        const slot = availableSlots[slotIndex];
        if (slot === undefined) return;
        slotIndex++;

        // 同加成可选：同 Cost 桶内、扣除 15 绊辐射后点数相同的其他从者
        // 必选从者是硬约束，不能换成同加成的其他人，所以不给替代名单
        const bucket = entry.required ? null : bucketByCost.get(entry.cost);
        const seenAltIds = new Set();
        const alternatives = bucket
            ? bucket.candidates
                .filter(candidate => {
                    const candidateId = String(candidate.entry.svt.id);
                    if (candidate.base !== points - radiation) return false;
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
            formMatters: !!formMatters,
            formCost: entry.cost,
            ce: null,
            extraCE: null,
            isSupport: false,
            alternatives
        };
    };

    for (const item of result.best.chosen) place(item.entry, item.points, item.formMatters);
    for (const entry of result.best.providerEntries) place(entry, -Infinity);
    // 没有收益但仍要占位的从者（必选但已满绊/待开放、冠位/活动 provider 等）
    for (const entry of result.reserved) place(entry, -Infinity);

    // 礼装按顺序发放（只影响展示，不影响分数）
    const ownSlots = availableSlots.filter(slot => team[slot]);
    const ownCEPool = [...ownCEs];

    if (mode === 'grand' && grandEntry && ownCEPool.length > 0) {
        const grandSlot = ownSlots.find(slot => String(team[slot].servant.id) === String(grandEntry.svt.id));
        if (grandSlot !== undefined) {
            let bestIdx = 0;
            for (let idx = 1; idx < ownCEPool.length; idx++) {
                if ((ownCEPool[idx].cost || 12) > (ownCEPool[bestIdx].cost || 12)) bestIdx = idx;
            }
            team[grandSlot].extraCE = ownCEPool.splice(bestIdx, 1)[0];
        }
    }

    for (const slot of ownSlots) {
        if (ownCEPool.length === 0) break;
        team[slot].ce = ownCEPool.shift();
    }

    return team;
}

/**
 * 全队型活动 provider：枚举"哪些 provider 入队"的子集（上限 16 个状态）
 * @param {Array<{svtId:string|number, percent:number}>} providers
 * @param {Array<Object>} entries
 */
function buildPartyStates(providers, entries) {
    const configs = [];
    for (const provider of providers || []) {
        const id = String(provider.svtId);
        const forms = entries.filter(entry => String(entry.svt.id) === id && entry.upgradable);
        if (forms.length === 0) continue;
        forms.sort((a, b) => b.maxRate - a.maxRate || a.cost - b.cost);
        configs.push({entry: forms[0], percent: Number(provider.percent) || 0});
    }

    if (configs.length === 0) return [{entries: [], percent: 0, excluded: new Set()}];

    configs.sort((a, b) => b.percent - a.percent);
    const limited = configs.slice(0, 4);
    const others = configs.slice(4);
    const states = [];
    for (let mask = 0; mask < (1 << limited.length) && states.length < MAX_PARTY_STATES; mask++) {
        const entriesForState = [];
        let percent = 0;
        const excluded = new Set();
        for (let i = 0; i < limited.length; i++) {
            if (mask & (1 << i)) {
                entriesForState.push(limited[i].entry);
                percent += limited[i].percent;
            } else {
                excluded.add(String(limited[i].entry.svt.id));
            }
        }
        for (const other of others) excluded.add(String(other.entry.svt.id));
        states.push({entries: entriesForState, percent, excluded});
    }
    return states;
}

function optimize(payload, onProgress) {
    const {
        costLimit,
        supportCEPool,
        servantPool,
        cePool,
        mode = 'normal',
        grandServants = [],
        currentEvents = [],
        userOptions = {}
    } = payload;

    const baseBond = Math.max(1, Number(payload.baseBond ?? userOptions.baseBond) || 1000);
    const activeIds = new Set(Array.from(userOptions.activeEventIds || []).map(String));
    CONTEXT = {baseBond};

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

    const reject = (reason) => ({topResults: [], evaluationCount: 0, dupSkipped: 0, constraintError: reason});
    const ownCESlotLimit = mode === 'grand' ? 6 : 5;
    if (requiredSvtIds.size > 5) return reject('必选从者超过 5 人，无法组队');

    // 礼装池先剔除「排除」项；必选/排除同时勾选时以必选为准（页面侧也会互斥）
    const rawOwnCEPool = (cePool || []).filter(ce => !excludedOwnCEKeys.has(ceConstraintKey(ce)));
    const rawSupportPool = supportCEPool && supportCEPool.length > 0 ? supportCEPool : [{
        type: 'none', name: '无礼装', bonusRate: 0, cost: 0
    }];
    const finalSupportCEPool = rawSupportPool.filter(ce => ce.type === 'none' || !excludedSupportCEKeys.has(ceConstraintKey(ce)));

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

    const supportSlots = mode === 'grand' ? 2 : 1;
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
        const svt = (servantPool || []).find(item => String(item.id) === id);
        if (svt && !allowedClassKeys.has(classConstraintKeyOf(svt))) {
            return reject(`必选从者 ${svt.name || id} 的职阶被职阶约束排除`);
        }
    }

    const entries = buildEntries(servantPool || [], userOptions, {
        requiredServantIds: requiredSvtIds,
        excludedServantIds: excludedSvtIds,
        formOverrides,
        allowedClassKeys
    });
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
    const portraitCost = portraitCE ? (portraitCE.cost || 5) : 0;
    const portraitBranchEnabled = !!portraitCE && !portraitRequired;
    const ownCEPool = portraitBranchEnabled ? ownCEPoolSource.filter(ce => ce !== portraitCE) : ownCEPoolSource;

    // 礼装支配链：同 Cost 内「覆盖集合包含且加成不低」的礼装可以互相替换
    const useCEDominance = payload.cedominance !== false;
    const ownCEDominance = useCEDominance ? buildCEDominance(ownCEPool, entries, traitIndex, requiredOwnCECounts.keys(), false) : null;
    const supportCEDominance = useCEDominance ? buildCEDominance(supportCEPoolSource, entries, traitIndex, requiredSupportCECounts.keys(), true) : null;
    let cePruned = 0;

    const supportCombosRaw = expandSupportCECombos(supportCEPoolSource, supportSlots, {
        respectDominance: requiredSupportCECounts.size === 0
    });
    let supportCombos = requiredSupportCECounts.size > 0
        ? supportCombosRaw.filter(combo => comboMeetsRequiredCEs(combo, requiredSupportCECounts))
        : supportCombosRaw;
    if (supportCEDominance) {
        const before = supportCombos.length;
        supportCombos = supportCombos.filter(combo => !comboIsDominated(combo, supportCEDominance));
        cePruned += before - supportCombos.length;
    }
    if (supportCombos.length === 0) return reject('助战礼装约束下没有可用组合');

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
    // 静态剪枝：每个 Cost 桶只保留"理论上限"最高的若干形态，避免每次评估都对整桶排序
    for (const [cost, list] of groups) {
        list.sort((a, b) => b.maxRate - a.maxRate);
        groups.set(cost, list.slice(0, STATIC_CANDIDATES_PER_COST));
    }

    // 礼装按「等价加成」排序：固定值礼装按 baseBond 折算成等效百分比，避免被前缀支配误剪；
    // 必选通用礼装排在桶首，保证「取前 u 张」的前缀一定包含它（其余仍按加成降序）
    const ceBuckets = groupCEPoolByCost(
        [...ownCEPool].map(ce => ({
            ...ce,
            currentBonus: getCEBonusValue(ce, false) + getCEDirectValue(ce) / Math.max(1, CONTEXT.baseBond)
        }))
            .sort((a, b) => b.currentBonus - a.currentBonus)
    );
    // 必选通用礼装：只把「需要的张数」挪到 Cost 桶的最前面（多出来的同款副本留在原位），
    // 这样前缀支配仍然按剩余礼装的加成降序，不会出现「必选 1 张 5% 却把午餐挤出前缀」的问题
    if (requiredOwnCECounts.size > 0) {
        for (const cost in ceBuckets) {
            ceBuckets[cost].universal = moveRequiredCEsToFront(ceBuckets[cost].universal, requiredOwnCECounts);
        }
    }
    const rateVectorBuffer = new Float64Array(rates.length);

    const ladder = buildCostLadder(entries);
    const eventSelfBonus = buildEventSelfBonus(currentEvents, activeIds);
    const topResults = [];
    let evaluationCount = 0;
    let dupSkipped = 0;

    // 每个 Cost 档实际有多少个「不同从者」可填：某些骨架会要求同一 Cost 的槽位
    // 比池子里该 Cost 的从者还多（如单职阶时 3 Cost 只有 2 人却要 5 个），
    // 这种骨架在 evaluateSkeleton 里必然落空，提前剪掉可以省下整组礼装枚举。
    const servantIdsByCost = new Map();
    for (const entry of entries) {
        if (!servantIdsByCost.has(entry.cost)) servantIdsByCost.set(entry.cost, new Set());
        servantIdsByCost.get(entry.cost).add(String(entry.svt.id));
    }
    const isConfigFeasible = (config) => {
        const counts = new Map();
        for (const cost of config.servantCosts) counts.set(cost, (counts.get(cost) || 0) + 1);
        for (const [cost, need] of counts) {
            const available = servantIdsByCost.get(cost)?.size || 0;
            if (need > available) return false;
        }
        return true;
    };

    const grandCandidates = mode === 'grand'
        ? (grandServants || []).filter(svt => svt)
        : [];

    const partyStates = buildPartyStates(payload.partyProviders || [], entries);

    // ==================== DP 实验路径（正常模式、无必选/活动位） ====================
    // 枚举一次 Cost 骨架的职责改成「收集所有不同的礼装组合」，选人交给桶背包 DP。
    const runDPOptimize = (dpGrandEntry = null) => {
        const useDummySlots = true;
        // 参考项目 GetCombination：礼装组合只枚举一次，不再按 Cost 骨架重复展开
        const dpPool = [...ownCEPool];
        if (portraitBranchEnabled) dpPool.push(portraitCE);
        dpPool.sort((a, b) => getCEBonusValue(b, false) - getCEBonusValue(a, false));
        const poolCounts = new Map();
        const keyCost = new Map();
        for (const ce of dpPool) {
            const key = ceConstraintKey(ce);
            poolCounts.set(key, (poolCounts.get(key) || 0) + 1);
            keyCost.set(key, ce.cost || 12);
        }

        const comboMap = new Map();
        const addCombo = (ces) => {
            let ceCost = ces.reduce((sum, ce) => sum + (ce.cost || 12), 0);
            // 戴冠战：冠位从者的额外礼装槽免费，扣掉组合里最贵的一张
            if (dpGrandEntry && ces.length > 0) {
                ceCost -= Math.max(...ces.map(ce => ce.cost || 12));
            }
            if (ceCost > costLimit) return;
            if (requiredOwnCECounts.size > 0 && !comboMeetsRequiredCEs(ces, requiredOwnCECounts)) return;
            if (ownCEDominance && comboIsDominated(ces, ownCEDominance)) return;
            const key = ces.map(ceIdentityKey).sort().join('|');
            if (comboMap.has(key)) return;
            comboMap.set(key, {ces, ceCost});
        };
        const picked = [];
        const dfsCombos = (start, cost) => {
            addCombo([...picked]);
            if (picked.length >= ownCESlotLimit) return;
            for (let i = start; i < dpPool.length; i++) {
                const ce = dpPool[i];
                const ceCost = ce.cost || 12;
                if (cost + ceCost > costLimit) continue;
                picked.push(ce);
                dfsCombos(i + 1, cost + ceCost);
                picked.pop();
            }
        };
        dfsCombos(0, 0);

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
        const hasRequired = requiredLists.length > 0;
        const hasPartyProvider = partyStates.some(state => state.entries.length > 0);
        // 允许少人队：空槽用 0 收益、0 Cost 的占位候选补满，出队时再剔除
        const makeDummyBucket = () => ({
            cost: 0,
            providers: [],
            items: [],
            dummy: true,
            candidates: Array.from({length: 5}, (_, index) => ({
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
            }))
        });
        const runDPConstrained = () => {
            const constrainedResults = [];
            let constrainedEvaluations = 0;
            let constrainedDups = 0;
            const constrainedMultipliers = (supportPos) => {
                const teamBonus = supportPos < 3 ? 0.04 : 0;
                const multipliers = [];
                for (let i = 0; i < 6 && multipliers.length < 5; i++) {
                    if (i !== supportPos) multipliers.push((i < 3 ? 1.2 : 1.0) + teamBonus);
                }
                return multipliers.sort((a, b) => b - a);
            };

            for (const {ces, ceCost} of comboMap.values()) {
                const rateVector = new Float64Array(rates.length);
                let universal = 0;
                let direct = 0;
                for (const ce of ces) {
                    if (ce.type === 'trait' && ce.trait) {
                        const idx = traitIndex.get(ce.trait);
                        if (idx !== undefined) rateVector[idx] += rates[idx];
                    } else if (ce.type === 'universal') {
                        universal += getUniversalCEBonusValue(ce, false) * 100;
                        direct += getCEDirectValue(ce);
                    }
                }

                for (const supportCEs of supportCombos) {
                    const rateVectorBuffer = new Float64Array(rateVector);
                    let contextUniversal = universal;
                    let contextDirect = direct;
                    for (const ce of supportCEs) {
                        if (ce.type === 'trait' && ce.trait) {
                            const idx = traitIndex.get(ce.trait);
                            if (idx !== undefined) rateVectorBuffer[idx] += rates[idx];
                        } else if (ce.type === 'universal') {
                            contextUniversal += getUniversalCEBonusValue(ce, true) * 100;
                            contextDirect += getCEDirectValue(ce);
                        }
                    }

                    for (const partyState of partyStates) {
                        for (const assignment of requiredAssignments) {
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
                        const mandatoryFull = mandatory.filter(entry => entry.is15 && !entry.upgradable).length;
                        const mandatoryEarners = mandatory.filter(entry => entry.upgradable);

                        const bucketsForPlan = [];
                        for (const [cost, list] of groups) {
                            const candidateMap = new Map();
                            const groupPicks = new Map();
                            const providers = [];
                            for (const entry of list) {
                                if (mandatoryIds.has(entry.svtKey) || excludedIds.has(entry.svtKey)) continue;
                                if (entry.exclusiveGroup && mandatoryGroups.has(entry.exclusiveGroup)) continue;
                                if (entry.is15 && !entry.upgradable) {
                                    providers.push(entry);
                                    continue;
                                }
                                if (!entry.upgradable || entry.is15) continue;
                                const extra = partyPercent + (eventSelfBonus.get(entry.svtKey) || 0);
                                const base = entryBasePoints(entry, rateVectorBuffer, contextUniversal, extra);
                                const key = entry.svtKey;
                                if (entry.exclusiveGroup) {
                                    const previousKey = groupPicks.get(entry.exclusiveGroup);
                                    if (previousKey !== undefined) {
                                        if (candidateMap.get(previousKey).base >= base) continue;
                                        candidateMap.delete(previousKey);
                                    }
                                    groupPicks.set(entry.exclusiveGroup, key);
                                }
                                if (!candidateMap.has(key) || base > candidateMap.get(key).base) {
                                    candidateMap.set(key, {entry, base});
                                }
                            }
                            const candidates = [...candidateMap.values()]
                                .sort((a, b) => b.base - a.base)
                                .slice(0, MAX_BUCKET_CANDIDATES);
                            bucketsForPlan.push({cost, candidates, providers, items: []});
                        }
                        if (useDummySlots) bucketsForPlan.push(makeDummyBucket());
                        const providerIds = new Set();
                        const uniqueProviders = [];
                        for (const bucket of bucketsForPlan) {
                            for (const entry of bucket.providers) {
                                if (providerIds.has(entry.svtKey)) continue;
                                providerIds.add(entry.svtKey);
                                uniqueProviders.push(entry);
                            }
                        }
                        uniqueProviders.sort((a, b) => a.cost - b.cost);

                        const bestByPos = new Map();
                        const baseBudget = costLimit - ceCost - mandatoryCost;
                        for (let q = 0; q <= uniqueProviders.length && mandatory.length + q <= 5; q++) {
                            const providers = uniqueProviders.slice(0, q);
                            const providerCost = providers.reduce((sum, entry) => sum + entry.cost, 0);
                            const earnerBudget = baseBudget - providerCost;
                            const earnerSlots = 5 - mandatory.length - q;
                            if (earnerBudget < 0 || earnerSlots < 0) break;
                            const usedProviderIds = new Set(providers.map(entry => entry.svtKey));
                            const totalProviders = mandatoryFull + q;
                            const radiation = Math.floor(CONTEXT.baseBond * 25 * totalProviders / 100);

                            const dp = Array.from({length: earnerSlots + 1}, () => new Float64Array(earnerBudget + 1).fill(-Infinity));
                            dp[0][0] = 0;
                            const choices = [];
                            for (const bucket of bucketsForPlan) {
                                const items = bucket.candidates.filter(item => !usedProviderIds.has(item.entry.svtKey));
                                const next = Array.from({length: earnerSlots + 1}, () => new Float64Array(earnerBudget + 1).fill(-Infinity));
                                const choice = Array.from({length: earnerSlots + 1}, () => new Int8Array(earnerBudget + 1).fill(-1));
                                const prefix = [0];
                                for (const item of items) prefix.push(prefix[prefix.length - 1] + (item.dummy ? 0 : item.base + radiation));
                                for (let usedSlots = 0; usedSlots <= earnerSlots; usedSlots++) {
                                    for (let cost = 0; cost <= earnerBudget; cost++) {
                                        const value = dp[usedSlots][cost];
                                        if (value === -Infinity) continue;
                                        const maxTake = Math.min(items.length, earnerSlots - usedSlots);
                                        for (let take = 0; take <= maxTake; take++) {
                                            const newCost = cost + take * bucket.cost;
                                            if (newCost > earnerBudget) break;
                                            const newValue = value + prefix[take];
                                            if (newValue > next[usedSlots + take][newCost]) {
                                                next[usedSlots + take][newCost] = newValue;
                                                choice[usedSlots + take][newCost] = take;
                                            }
                                        }
                                    }
                                }
                                dp.splice(0, dp.length, ...next);
                                choices.push({bucket, items, choice});
                            }

                            let bestCost = -1;
                            let bestValue = -Infinity;
                            for (let cost = 0; cost <= earnerBudget; cost++) {
                                if (dp[earnerSlots][cost] > bestValue) {
                                    bestValue = dp[earnerSlots][cost];
                                    bestCost = cost;
                                }
                            }
                            if (bestValue === -Infinity) continue;

                            let remainingSlots = earnerSlots;
                            let remainingCost = bestCost;
                            const chosen = [];
                            const seenIds = new Set();
                            let duplicate = false;
                            for (let b = choices.length - 1; b >= 0; b--) {
                                const {bucket, items, choice} = choices[b];
                                const take = choice[remainingSlots][remainingCost];
                                if (take < 0) continue;
                                for (let i = 0; i < take; i++) {
                                    const item = items[i];
                                    if (item.dummy) continue;
                                    const id = item.entry.svtKey;
                                    if (usedProviderIds.has(id) || seenIds.has(id)) {
                                        duplicate = true;
                                        break;
                                    }
                                    seenIds.add(id);
                                    const base = item.base;
                                    const points = base + radiation;
                                    const forms = formsBySvt.get(id) || [item.entry];
                                    const formMatters = forms.some(other => other.form.k !== item.entry.form.k
                                        && (other.cost !== item.entry.cost
                                            || entryBasePoints(other, rateVectorBuffer, contextUniversal,
                                                partyPercent + (eventSelfBonus.get(id) || 0)) !== base));
                                    chosen.push({entry: item.entry, points, formMatters});
                                }
                                if (duplicate) break;
                                remainingSlots -= take;
                                remainingCost -= take * bucket.cost;
                            }
                            if (duplicate || remainingSlots !== 0 || remainingCost !== 0) continue;

                            const mandatoryPoints = mandatoryEarners.map(entry => {
                                const extra = partyPercent + (eventSelfBonus.get(entry.svtKey) || 0);
                                return entryBasePoints(entry, rateVectorBuffer, contextUniversal, extra) + radiation;
                            });
                            const allPoints = [...mandatoryPoints, ...chosen.map(item => item.points)].sort((a, b) => b - a);
                            for (const supportPos of [2, 3]) {
                                const multipliers = constrainedMultipliers(supportPos);
                                let total = 0;
                                for (let i = 0; i < allPoints.length; i++) {
                                    total += allPoints[i] * multipliers[i] + contextDirect;
                                }
                                const prev = bestByPos.get(supportPos);
                                if (!prev || total > prev.total) {
                                    bestByPos.set(supportPos, {
                                        total,
                                        P: totalProviders,
                                        chosen,
                                        providers: [...providers],
                                        mandatory: [...mandatory]
                                    });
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
                                reserved: best.mandatory
                            };
                            const team = buildTeamPlan(result, ces, supportCEs, supportPos,
                                dpGrandEntry, dpGrandEntry ? 'grand' : 'normal');
                            const inserted = insertTopResult(constrainedResults, {
                                totalScore: best.total,
                                team,
                                supportCEs,
                                supportPos
                            });
                            if (inserted === 'dup') constrainedDups++;
                        }
                        constrainedEvaluations++;
                        }
                    }
                }
            }
            return {
                topResults: constrainedResults,
                evaluationCount: constrainedEvaluations,
                dupSkipped: constrainedDups,
                cePruned: 0
            };
        };

        const topResults = [];
        let evaluationCount = 0;
        let dupSkipped = 0;
        // DP 表在整个 DP 路径内复用，避免每个礼装/助战上下文重新分配
        const dpStride = costLimit + 1;
        const dpStateCount = 6 * dpStride;
        const dpBuf = new Int32Array(dpStateCount);
        const nextBuf = new Int32Array(dpStateCount);
        const choiceBufs = Array.from({length: groups.size + 1}, () => new Int8Array(dpStateCount));
        const prefixBuf = new Int32Array(MAX_BUCKET_CANDIDATES + 1);

        const multipliersFor = (supportPos) => {
            const teamBonus = supportPos < 3 ? 0.04 : 0;
            const multipliers = [];
            for (let i = 0; i < 6 && multipliers.length < 5; i++) {
                if (i !== supportPos) multipliers.push((i < 3 ? 1.2 : 1.0) + teamBonus);
            }
            return multipliers.sort((a, b) => b - a);
        };

        if (hasRequired || hasPartyProvider || dpGrandEntry) {
            return runDPConstrained();
        }

        let comboOrdinal = 0;
        const dpShard = payload.shard || null;
        for (const {ces, ceCost} of comboMap.values()) {
            const ordinal = comboOrdinal++;
            if (dpShard && dpShard.count > 1 && (ordinal % dpShard.count) !== dpShard.index) continue;
            const rateVector = new Float64Array(rates.length);
            let universal = 0;
            let direct = 0;
            for (const ce of ces) {
                if (ce.type === 'trait' && ce.trait) {
                    const idx = traitIndex.get(ce.trait);
                    if (idx !== undefined) rateVector[idx] += rates[idx];
                } else if (ce.type === 'universal') {
                    universal += getUniversalCEBonusValue(ce, false) * 100;
                    direct += getCEDirectValue(ce);
                }
            }

            for (const supportCEs of supportCombos) {
                const rateVectorBuffer = new Float64Array(rateVector);
                let contextUniversal = universal;
                let contextDirect = direct;
                for (const ce of supportCEs) {
                    if (ce.type === 'trait' && ce.trait) {
                        const idx = traitIndex.get(ce.trait);
                        if (idx !== undefined) rateVectorBuffer[idx] += rates[idx];
                    } else if (ce.type === 'universal') {
                        contextUniversal += getUniversalCEBonusValue(ce, true) * 100;
                        contextDirect += getCEDirectValue(ce);
                    }
                }

                // 每个 Cost 桶的候选（与 evaluateSkeleton 同一套静态候选）
                const bucketsForPlan = [];
                for (const [cost, list] of groups) {
                    const candidateMap = new Map();
                    const groupPicks = new Map();
                    const providers = [];
                    for (const entry of list) {
                        if (entry.is15 && !entry.upgradable) {
                            providers.push(entry);
                            continue;
                        }
                        if (!entry.upgradable || entry.is15) continue;
                        const extra = eventSelfBonus.get(entry.svtKey) || 0;
                        const base = entryBasePoints(entry, rateVectorBuffer, contextUniversal, extra);
                        const key = entry.svtKey;
                        if (entry.exclusiveGroup) {
                            const previousKey = groupPicks.get(entry.exclusiveGroup);
                            if (previousKey !== undefined) {
                                if (candidateMap.get(previousKey).base >= base) continue;
                                candidateMap.delete(previousKey);
                            }
                            groupPicks.set(entry.exclusiveGroup, key);
                        }
                        if (!candidateMap.has(key) || base > candidateMap.get(key).base) {
                            candidateMap.set(key, {entry, base});
                        }
                    }
                    const candidates = [...candidateMap.values()]
                        .sort((a, b) => b.base - a.base)
                        .slice(0, MAX_BUCKET_CANDIDATES);
                    bucketsForPlan.push({cost, candidates, providers, items: []});
                }
                if (useDummySlots) bucketsForPlan.push(makeDummyBucket());
                const allProviders = bucketsForPlan.flatMap(bucket => bucket.providers);
                const providerIds = new Set();
                const uniqueProviders = [];
                for (const entry of allProviders) {
                    const key = entry.svtKey;
                    if (providerIds.has(key)) continue;
                    providerIds.add(key);
                    uniqueProviders.push(entry);
                }
                uniqueProviders.sort((a, b) => a.cost - b.cost);

                const bestByPos = new Map();
                const remainingBudget = costLimit - ceCost;
                // 复用 runDPOptimize 开头预分配的 DP 表
                const stride = dpStride;
                for (let P = 0; P <= 5; P++) {
                    const providers = uniqueProviders.slice(0, P);
                    if (providers.length < P) break;
                    const providerCost = providers.reduce((sum, entry) => sum + entry.cost, 0);
                    const earnerBudget = remainingBudget - providerCost;
                    const earnerSlots = 5 - P;
                    if (earnerBudget < 0 || earnerSlots < 0) continue;
                    const usedProviderIds = new Set(providers.map(entry => entry.svtKey));
                    const radiation = Math.floor(CONTEXT.baseBond * 25 * P / 100);

                    for (let s = 0; s <= earnerSlots; s++) {
                        dpBuf.fill(-1, s * stride, s * stride + earnerBudget + 1);
                    }
                    dpBuf[0] = 0;
                    let current = dpBuf;
                    let next = nextBuf;
                    for (let b = 0; b < bucketsForPlan.length; b++) {
                        const bucket = bucketsForPlan[b];
                        const items = bucket.items;
                        items.length = 0;
                        for (const candidate of bucket.candidates) {
                            if (!usedProviderIds.has(candidate.entry.svtKey)) items.push(candidate);
                        }
                        prefixBuf[0] = 0;
                        for (let i = 0; i < items.length; i++) {
                            prefixBuf[i + 1] = prefixBuf[i] + (items[i].dummy ? 0 : items[i].base + radiation);
                        }
                        const prefix = prefixBuf;
                        for (let s = 0; s <= earnerSlots; s++) {
                            next.fill(-1, s * stride, s * stride + earnerBudget + 1);
                        }
                        choiceBufs[b].fill(-1);
                        for (let usedSlots = 0; usedSlots <= earnerSlots; usedSlots++) {
                            const row = usedSlots * stride;
                            const maxTake = Math.min(items.length, earnerSlots - usedSlots);
                            for (let cost = 0; cost <= earnerBudget; cost++) {
                                const value = current[row + cost];
                                if (value < 0) continue;
                                for (let take = 0; take <= maxTake; take++) {
                                    const newCost = cost + take * bucket.cost;
                                    if (newCost > earnerBudget) break;
                                    const newValue = value + prefix[take];
                                    const idx = (usedSlots + take) * stride + newCost;
                                    if (newValue > next[idx]) {
                                        next[idx] = newValue;
                                        choiceBufs[b][idx] = take;
                                    }
                                }
                            }
                        }
                        const swap = current;
                        current = next;
                        next = swap;
                    }

                    let bestCost = -1;
                    let bestValue = -1;
                    for (let cost = 0; cost <= earnerBudget; cost++) {
                        const value = current[earnerSlots * stride + cost];
                        if (value > bestValue) {
                            bestValue = value;
                            bestCost = cost;
                        }
                    }
                    if (bestValue < 0) continue;

                    let remainingSlots = earnerSlots;
                    let remainingCost = bestCost;
                    const chosen = [];
                    const seenIds = new Set();
                    let duplicate = false;
                    for (let b = bucketsForPlan.length - 1; b >= 0; b--) {
                        const items = bucketsForPlan[b].items;
                        const take = choiceBufs[b][remainingSlots * stride + remainingCost];
                        if (take < 0) continue;
                        for (let i = 0; i < take; i++) {
                            const item = items[i];
                            if (item.dummy) continue;
                            const id = item.entry.svtKey;
                            if (usedProviderIds.has(id) || seenIds.has(id)) {
                                duplicate = true;
                                break;
                            }
                            seenIds.add(id);
                            const base = item.base;
                            const points = base + radiation;
                            const forms = formsBySvt.get(id) || [item.entry];
                            const formMatters = forms.some(other => other.form.k !== item.entry.form.k
                                && (other.cost !== item.entry.cost
                                    || entryBasePoints(other, rateVectorBuffer, contextUniversal,
                                        eventSelfBonus.get(id) || 0) !== base));
                            chosen.push({entry: item.entry, points, formMatters});
                        }
                        if (duplicate) break;
                        remainingSlots -= take;
                        remainingCost -= take * bucketsForPlan[b].cost;
                    }
                    if (duplicate || remainingSlots !== 0 || remainingCost !== 0) continue;

                    // 同人物互斥：岸波白野 男/女 这类不能同时进队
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

                    chosen.sort((a, b) => b.points - a.points);
                    const sortedPoints = chosen.map(item => item.points);
                    for (const supportPos of [2, 3]) {
                        const multipliers = multipliersFor(supportPos);
                        let total = 0;
                        for (let i = 0; i < sortedPoints.length; i++) {
                            total += sortedPoints[i] * multipliers[i] + contextDirect;
                        }
                        const prev = bestByPos.get(supportPos);
                        if (!prev || total > prev.total) {
                            bestByPos.set(supportPos, {
                                total,
                                P,
                                chosen,
                                providers: [...providers]
                            });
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
                        buckets: bucketsForPlan,
                        reserved: []
                    };
                    const team = buildTeamPlan(result, ces, supportCEs, supportPos,
                        dpGrandEntry, dpGrandEntry ? 'grand' : 'normal');
                    const inserted = insertTopResult(topResults, {
                        totalScore: best.total,
                        team,
                        supportCEs,
                        supportPos
                    });
                    if (inserted === 'dup') dupSkipped++;
                }
                evaluationCount++;
            }
        }

        return {topResults, evaluationCount, dupSkipped, cePruned: 0};
    };

    if (payload.algorithm !== 'enumerate') {
        if (mode === 'normal') {
            const result = runDPOptimize();
            if (result.topResults.length === 0) {
                result.constraintError = '当前约束下没有可行方案（检查必选从者/礼装的 Cost、礼装位与职阶限制）';
            }
            return result;
        }
        if (mode === 'grand') {
            const grandEntriesBySvt = new Map();
            for (const grand of grandCandidates) {
                const entry = entries.find(item => String(item.svt.id) === String(grand.id) && !item.is15);
                if (!entry) {
                    return {
                        topResults: [],
                        evaluationCount: 0,
                        dupSkipped: 0,
                        cePruned: 0,
                        constraintError: `冠位从者 ${grand.name || grand.id} 在当前池中没有可用形态`
                    };
                }
                grandEntriesBySvt.set(String(grand.id), entry);
            }
            const merged = [];
            let evaluationCount = 0;
            let dupSkipped = 0;
            let cePruned = 0;
            for (const grand of grandCandidates) {
                const result = runDPOptimize(grandEntriesBySvt.get(String(grand.id)));
                evaluationCount += result.evaluationCount;
                dupSkipped += result.dupSkipped;
                cePruned += result.cePruned || 0;
                for (const item of result.topResults) {
                    insertTopResult(merged, item);
                }
            }
            return {
                topResults: merged,
                evaluationCount,
                dupSkipped,
                cePruned,
                ...(merged.length === 0 ? {
                    constraintError: '当前约束下没有可行方案（检查必选从者/礼装的 Cost、礼装位与职阶限制）'
                } : {})
            };
        }
    }

    const shard = payload.shard || null;
    let configOrdinal = 0;

    const runForGrand = (grandSvt) => {
        const grandEntries = grandSvt ? entries.filter(entry => String(entry.svt.id) === String(grandSvt.id) && !entry.is15) : [];
        const grandEntry = grandEntries.length > 0 ? grandEntries[0] : null;
        const grandCost = grandSvt ? (grandEntry ? grandEntry.cost : (Number(grandSvt.cost) || 0)) : 0;
        const configs = generateAbstractCostConfigs(costLimit, ownCEPool, mode, ladder, 5, grandCost)
            .filter(isConfigFeasible);

        for (const config of configs) {
            // 多 Worker 分片：按骨架序号取模，各分片负责不相交的骨架
            const ordinal = configOrdinal++;
            if (shard && shard.count > 1 && (ordinal % shard.count) !== shard.index) continue;
            // 空闲礼装位 + 剩余 Cost 够：英灵肖像一定值得挂（+50 × 收益人数），直接加一条分支；
            // 被「必选」时肖像已在礼装枚举里，不再走分支
            const maxOwnCECount = mode === 'grand' ? config.servantCount + 1 : config.servantCount;
            const canAddPortrait = portraitBranchEnabled
                && config.ceCount < maxOwnCECount
                && config.totalCost + portraitCost <= costLimit;
            const portraitDirect = canAddPortrait ? (portraitCE.directBonus || 0) : 0;

            let ownCombos = expandOwnCECombos(config, ceBuckets, requiredOwnCECounts);
            if (ownCEDominance) {
                const before = ownCombos.length;
                ownCombos = ownCombos.filter(combo => !comboIsDominated(combo, ownCEDominance));
                cePruned += before - ownCombos.length;
            }
            for (const ownCEs of ownCombos) {
                const ownCEsForPlan = canAddPortrait ? [...ownCEs, portraitCE] : ownCEs;
                for (const supportCEs of supportCombos) {
                    rateVectorBuffer.fill(0);
                    let universal = 0;
                    let direct = portraitDirect;
                    for (const ce of ownCEs) {
                        if (ce.type === 'trait' && ce.trait) {
                            const idx = traitIndex.get(ce.trait);
                            if (idx !== undefined) rateVectorBuffer[idx] += rates[idx];
                        } else if (ce.type === 'universal') {
                            universal += getUniversalCEBonusValue(ce, false) * 100;
                            direct += getCEDirectValue(ce);
                        }
                    }
                    for (const ce of supportCEs) {
                        if (ce.type === 'trait' && ce.trait) {
                            const idx = traitIndex.get(ce.trait);
                            if (idx !== undefined) rateVectorBuffer[idx] += rates[idx];
                        } else if (ce.type === 'universal') {
                            universal += getUniversalCEBonusValue(ce, true) * 100;
                            direct += getCEDirectValue(ce);
                        }
                    }

                    for (const partyState of partyStates) {
                        const resultsByPos = evaluateSkeleton({
                            costCombo: config.servantCosts,
                            ownCEs,
                            supportCEs,
                            groups,
                            mode,
                            grandEntry,
                            requiredEntries: requiredBySvt,
                            partyEntries: partyState.entries,
                            partyPercent: partyState.percent,
                            excludedSvtIds: partyState.excluded,
                            formsBySvt,
                            rateVector: rateVectorBuffer,
                            universalPercent: universal,
                            direct,
                            eventSelfBonus
                        });
                        // 一次评估同时得到助战位次 2/3 的最优结果
                        evaluationCount++;
                        if (resultsByPos) {
                            for (const [supportPos, result] of resultsByPos) {
                                if (!(result.total > 0)) continue;
                                const team = buildTeamPlan(result, ownCEsForPlan, supportCEs, supportPos, grandEntry, mode);
                                const inserted = insertTopResult(topResults, {
                                    totalScore: result.total,
                                    team,
                                    config,
                                    supportCEs,
                                    supportPos
                                });
                                if (inserted === 'dup') dupSkipped++;
                            }
                        }
                        if (onProgress && evaluationCount % 10000 === 0) onProgress(evaluationCount);
                    }
                }
            }
        }
    };

    if (mode === 'grand') {
        for (const grandSvt of grandCandidates) runForGrand(grandSvt);
    } else {
        runForGrand(null);
    }

    const hasConstraint = requiredSvtIds.size > 0
        || requiredOwnCECounts.size > 0
        || requiredSupportCECounts.size > 0
        || Object.keys(formOverrides).length > 0;
    if (topResults.length === 0 && hasConstraint) {
        return {
            topResults,
            evaluationCount,
            dupSkipped,
            cePruned,
            constraintError: '当前约束下没有可行方案（检查必选从者/礼装的 Cost、礼装位与职阶限制）'
        };
    }
    return {topResults, evaluationCount, dupSkipped, cePruned};
}

// ==================== Worker 桥接 ====================
if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
    self.onmessage = function (e) {
        const {action, payload} = e.data || {};
        if (action !== 'calculate') return;
        try {
            const result = optimize(payload, count => {
                self.postMessage({status: 'progress', data: {count}});
            });
            self.postMessage({status: 'done', data: result});
        } catch (err) {
            self.postMessage({status: 'error', error: err.message, stack: err.stack});
        }
    };
}

export {optimize, evaluateSkeleton, buildEntries, buildCEDominance, comboIsDominated};
