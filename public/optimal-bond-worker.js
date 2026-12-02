// optimal-bond-worker.js
// 针对性动态匹配 (Targeted Dynamic Matching) 算法实现
// 以 module worker 方式加载：加成规则与页面侧共用同一份真值源，不在这里重复抄一遍
import { matchesBondCETrait, getCEBonusValue, getUniversalCEBonusValue, getTraitCEBonusRate } from './modules/bondBonusRules.js';

let GLOBAL_CURRENT_EVENTS = [];
// 已勾选的活动 ID 集合，元素一律为字符串；收到任务时归一化一次，热路径直接查
let GLOBAL_ACTIVE_EVENT_IDS = new Set();

/**
 * 生成笛卡尔积
 */
function cartesianProduct(...arrays) {
    if (arrays.length === 0) return [[]];
    const [first, ...rest] = arrays;
    if (rest.length === 0) return first.map(item => [item]);
    const restProduct = cartesianProduct(...rest);
    const result = [];
    for (const item of first) {
        for (const combo of restProduct) {
            result.push([item, ...combo]);
        }
    }
    return result;
}

/**
 * 从数组中选取 K 个元素的组合 (返回索引组合以避免重复对象干扰)
 */
function getKIndexCombinations(n, k) {
    const results = [];
    if (k > n || k < 0) return k === 0 ? [[]] : [];
    
    function backtrack(start, current) {
        if (current.length === k) {
            results.push([...current]);
            return;
        }
        for (let i = start; i < n; i++) {
            current.push(i);
            backtrack(i + 1, current);
            current.pop();
        }
    }
    backtrack(0, []);
    return results;
}

/**
 * 礼装池按 Cost 分桶：桶内再拆成「通用加成礼装 / 特性礼装」两组，组内保持传入时的加成率降序
 */
function groupCEPoolByCost(sortedCEPool) {
    const buckets = {};
    sortedCEPool.forEach(ce => {
        const c = ce.cost || 12;
        if (!buckets[c]) buckets[c] = {universal: [], trait: []};
        buckets[c][ce.type === 'universal' ? 'universal' : 'trait'].push(ce);
    });
    return buckets;
}

/**
 * 展开某个 Cost 分布配置对应的具体己方礼装组合
 * 剪枝依据：通用加成礼装是无条件加成，对全队等价、也不参与选人阶段的特性匹配，
 * 所以同一 Cost 下「取几张通用礼装」确定之后，只有加成最高的前 u 张这一种取法有意义，
 * 拿低加成通用礼装的组合必然被支配，不必生成。
 */
function expandOwnCECombos(config, ceBuckets) {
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
                // 已按加成率降序排列，取前缀即为该数量下的最优取法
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
    return combos;
}

/**
 * 展开助战礼装组合（无序，槽位之间没有主次之分）
 * 必须在选人之前就把这一组礼装定下来：特性池决定选谁，而「选完人再挑第二张」只能保证
 * 对那支（用错误的池子选出来的）队伍最优，与「先定两张再选人」互不支配，会漏解。
 * 支配剪枝：两槽时「午餐 + 特性」必被「午茶 + 特性」支配（通用卡不参与选人、只加常数，15% > 10%）；
 * 单槽时午餐被午茶直接支配。
 */
function expandSupportCECombos(pool, slotCount) {
    const hasTeatime = pool.some(ce => ce.universalType === 'chaldea_teatime');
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
    // 池里凑不满两张时退化为单张
    return combos.length > 0 ? combos : pool.map(ce => [ce]);
}

/**
 * 核心组合生成逻辑：抽象 Cost 组合
 */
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

// 从者 Cost 档位：真实阶梯是 0/3/4/7/12/16。0 档默认不入骨架（会把骨架数翻倍），
// 拿到筛选后的从者池后由 configureCostLadder 判断池子里是否真有可用的 0 Cost 从者再决定补上。
let SERVANT_COST_LADDER = [16, 12, 7, 4, 3];
let servantCombinationsCache = {};
// 骨架里 0 Cost 槽位的数量上限 = 池中可用的 0 Cost 从者个数：每个槽位必须由不同的从者来填，
// 多出来的 0 槽在取桶时必然因 usedServantIds 去重而落空，属于纯浪费，生成阶段直接剪掉（无损）
let maxZeroCostSlots = 0;

function pruneZeroSlotCombos(combos) {
    if (SERVANT_COST_LADDER.indexOf(0) === -1) return combos;
    return combos.filter(combo => {
        let zeros = 0;
        for (const c of combo) if (c === 0) zeros++;
        return zeros <= maxZeroCostSlots;
    });
}

function rebuildServantCombinationsCache() {
    servantCombinationsCache = {};
    // 通常模式只取 4、5 人骨架（见 generateAbstractCostConfigs 里的 servantCombinationsCache 取值）
    for (let n = 4; n <= 5; n++) {
        servantCombinationsCache[n] = pruneZeroSlotCombos(getCombinationsWithRepetition(SERVANT_COST_LADDER, n));
    }
}
rebuildServantCombinationsCache();

/**
 * 只有在候选池里确实存在可用 0 Cost 从者（当前即玛修）时才开放 0 档，避免无谓地抬高性能开销
 */
function configureCostLadder(servantCostGroups) {
    const zeroGroup = servantCostGroups.get(0);
    maxZeroCostSlots = zeroGroup ? zeroGroup.length : 0;
    SERVANT_COST_LADDER = maxZeroCostSlots > 0 ? [16, 12, 7, 4, 3, 0] : [16, 12, 7, 4, 3];
    rebuildServantCombinationsCache();
}

/**
 * 索引满级（牵绊 15 级）不产分的“工具人”：他们自身刷不了牵绊，却能给队友辐射 +25%，
 * 而这份外部性在桶内单人比较中看不见，需按 Cost 分桶交给 evaluateFixedSetup 做精确取舍
 */
function buildMaxedToolGroups(servantCostGroups) {
    const groups = new Map();
    servantCostGroups.forEach((list, cost) => {
        const tools = (list || []).filter(s => s.isUpgradable === false && s.friendshipRank === 15);
        if (tools.length > 0) groups.set(cost, tools);
    });
    return groups;
}

/**
 * 生成所有合法的 Cost 抽象配置
 */
function generateAbstractCostConfigs(costLimit, cePool, mode = 'normal', grandSvtCost = 0) {
    const configs = [];
    const availableCECosts = Array.from(new Set(cePool.map(ce => ce.cost || 12))).sort((a, b) => b - a);

    // 通常模式：骨架缓存只建 4、5 人两档（Cost 下限 56 时更少的人数必被支配）
    // 戴冠战模式：必须出满 5 人己方从者以使得牵绊最大化 (其中包含 1 个己方冠位)
    const minServantCount = mode === 'grand' ? 5 : 4;
    const maxServantCount = 5;

    for (let servantCount = minServantCount; servantCount <= maxServantCount; servantCount++) {
        let servantCombos = [];
        if (mode === 'grand') {
            // 1 个固定的己方冠位 Cost，其余 4 个是普通从者的重复组合
            const normalCombos = pruneZeroSlotCombos(getCombinationsWithRepetition(SERVANT_COST_LADDER, 4));
            servantCombos = normalCombos.map(combo => [grandSvtCost, ...combo]);
        } else {
            servantCombos = servantCombinationsCache[servantCount];
        }
        
        if (!servantCombos) continue;

        for (const servantCombo of servantCombos) {
            const sCostSum = servantCombo.reduce((a, b) => a + b, 0);
            if (sCostSum > costLimit) continue;

            // 通常模式下，最大礼装数是从者数
            // 戴冠战模式下，由于冠位从者多 1 个额外礼装位，最大礼装数是从者数 + 1 (即最多 6 张)
            const maxCECount = mode === 'grand' ? (servantCount + 1) : servantCount;

            for (let ceCount = 0; ceCount <= maxCECount; ceCount++) {
                
                // 统计每种 Cost 礼装的具体拥有数量
                const ceCostCounts = {};
                cePool.forEach(ce => {
                    const c = ce.cost || 12;
                    ceCostCounts[c] = (ceCostCounts[c] || 0) + 1;
                });

                function getCECostDistributions(remainingCount, costIndex) {
                    if (remainingCount === 0) return [{}];
                    if (costIndex >= availableCECosts.length) return [];
                    
                    const cost = availableCECosts[costIndex];
                    const maxAvailable = ceCostCounts[cost] || 0;
                    const results = [];
                    
                    for (let n = 0; n <= Math.min(remainingCount, maxAvailable); n++) {
                        const subDists = getCECostDistributions(remainingCount - n, costIndex + 1);
                        subDists.forEach(sub => {
                            const dist = { ...sub };
                            if (n > 0) dist[cost] = n;
                            results.push(dist);
                        });
                    }
                    return results;
                }

                const ceDistributions = getCECostDistributions(ceCount, 0);
                const minCECost = availableCECosts.length > 0 ? availableCECosts[availableCECosts.length - 1] : 999;
                
                for (const dist of ceDistributions) {
                    let ceTotalCost = 0;
                    let maxSingleCECost = 0;

                    for (const cost in dist) {
                        const count = dist[cost];
                        const costVal = parseInt(cost);
                        ceTotalCost += costVal * count;
                        if (count > 0 && costVal > maxSingleCECost) {
                            maxSingleCECost = costVal;
                        }
                    }
                    
                    // 戴冠战模式下，抹去 1 张最贵礼装的 Cost (因为是由冠位携带的无 Cost 礼装)
                    if (mode === 'grand' && ceCount > 0) {
                        ceTotalCost -= maxSingleCECost;
                    }

                    const totalCost = sCostSum + ceTotalCost;
                    if (totalCost > costLimit) continue;

                    // 剪枝增强
                    const remainingCost = costLimit - totalCost;
                    
                    // 通常模式下多带一张礼装（必须还没带满且没有将可用礼装池带光）
                    if (mode !== 'grand' && ceCount < servantCount && ceCount < cePool.length && remainingCost >= minCECost) continue;
                    // 戴冠战模式下多带一张礼装（最多 6 张，且没有将可用礼装池带光）
                    if (mode === 'grand' && ceCount < (servantCount + 1) && ceCount < cePool.length && remainingCost >= minCECost) continue;

                    configs.push({
                        servantCount,
                        servantCosts: [...servantCombo],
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

/**
 * 计算单个从者在特定“特性礼装池”下的最大加成增量
 */
function getServantExtraBonus(servant, traitCEs) {
    const traits = servant._cachedTraits || [];
    const className = servant.className;
    let totalExtra = 0;

    // 命中判定与加成率均取自共享规则模块，与图鉴筛选、随机组队完全同一口径
    traitCEs.forEach(ce => {
        if (matchesBondCETrait(ce.trait, traits, className)) totalExtra += getTraitCEBonusRate(ce.trait);
    });
    return totalExtra;
}

/**
 * 计算单个从者的活动加成百分比总和 (包括限时活动关卡加成与加成活动)
 */
function getServantEventBonus(servant) {
    let eventBonusSum = 0;
    const currentEvents = GLOBAL_CURRENT_EVENTS || [];
    const activeEventIds = GLOBAL_ACTIVE_EVENT_IDS;
    
    currentEvents.forEach(evt => {
        const isChecked = activeEventIds.has(String(evt.id));
        if (isChecked && evt.campaigns && Array.isArray(evt.campaigns)) {
            evt.campaigns.forEach(camp => {
                const isFriendship = camp.target === 'questFriendship' || camp.target === 'friendship';
                if (isFriendship && camp.targetIds && camp.targetIds.includes(servant.id)) {
                    let val = 0;
                    if (camp.value) {
                        if (camp.calcType === 'multiplication') {
                            val = (camp.value / 1000) - 1;
                        } else {
                            val = camp.value / 100;
                        }
                    }
                    eventBonusSum += val;
                }
            });
        }
    });
    return eventBonusSum;
}

/**
 * 核心：计算固定礼装池和助战位次下的全队最大牵绊
 */
function evaluateFixedSetup(costCombo, ownCEs, supportCEs, supportPos, servantCostGroups, mode = 'normal', grandSvt = null, maxedToolGroups = null) {
    // 1. 己方 + 助战的礼装合成一个池：助战两个槽位等价，携带哪几张由外层枚举决定
    const fullCEPool = [...ownCEs, ...supportCEs];
    
    // 无条件加成只看「是不是助战携带」，午茶挂在助战身上就是 +15%，与落在哪个槽无关
    const supportCESSet = new Set(supportCEs);
    const universalBonus = fullCEPool.reduce((sum, ce) => sum + getUniversalCEBonusValue(ce, supportCESSet.has(ce)), 0);
    
    const traitCEs = fullCEPool.filter(ce => ce && ce.type === 'trait');

    // 己方各槽位的位次倍率（supportPos 已知，事先算好）：
    // 后面判断「要不要换入满级工具人」时必须把整队的位次分配重算一遍，光看单人价值会漏算收益
    const teamBonus = supportPos < 3 ? 0.04 : 0;
    const ownMultsSorted = [];
    for (let i = 0; i < 6 && ownMultsSorted.length < costCombo.length; i++) {
        if (i !== supportPos) ownMultsSorted.push((i < 3 ? 1.2 : 1.0) + teamBonus);
    }
    ownMultsSorted.sort((a, b) => b - a);

    // 2. 为每个 Cost 桶选取在当前“特性礼装池”下加值最高的从者
    const usedServantIds = new Set();
    const selectedServants = [];
    
    let isGrandAssigned = false;

    for (let i = 0; i < costCombo.length; i++) {
        const cost = costCombo[i];
        
        // 戴冠战模式下：强制第一个位置是指定的己方冠位从者
        if (mode === 'grand' && grandSvt && !isGrandAssigned) {
            const extra = getServantExtraBonus(grandSvt, traitCEs);
            const eventBonus = getServantEventBonus(grandSvt);
            selectedServants.push({ servant: grandSvt, extraBonus: extra + eventBonus, alternatives: [] });
            usedServantIds.add(grandSvt.id);
            isGrandAssigned = true;
            continue;
        }

        const candidates = servantCostGroups.get(cost) || [];
        let bestS = null;
        let maxContribution = -1;
        let bestExtra = 0;
        let tiedCandidates = [];

        for (const s of candidates) {
            if (usedServantIds.has(s.id)) continue;
            // 排除其它的冠位从者以防止戴冠战中己方出现第二个冠位，即使职阶不同
            if (mode === 'grand' && (s.isGrandSvt === true || s.isGrandSvt === 'true' || s.isGrandSvt === 1 || s.isGrandSvt === '1')) {
                continue;
            }
            const extra = getServantExtraBonus(s, traitCEs);
            const eventBonus = getServantEventBonus(s);
            const isUpgradable = s.isUpgradable !== false;
            // 满级 (15 级) 从者自身不产分但能辐射队友：这里只给一个极小的正权重，
            // 保证「本桶只剩工具人可填」时它能顶掉其它 0 分成员，真正的取舍在第 2.5 步精确比较
            const contribution = isUpgradable
                ? (1 + extra + eventBonus)
                : (s.friendshipRank === 15 ? 1e-6 : 0);

            if (contribution > maxContribution) {
                maxContribution = contribution;
                bestExtra = isUpgradable ? (extra + eventBonus) : -1; // 不可升级时 extraBonus 设为 -1，使其位次自动排往后排
                bestS = s;
                tiedCandidates = [s];
            } else if (contribution === maxContribution) {
                tiedCandidates.push(s);
            }
        }
        if (!bestS) return null;
        selectedServants.push({ servant: bestS, extraBonus: bestExtra, alternatives: tiedCandidates });
        usedServantIds.add(bestS.id);
    }

    // 2.5 换入满级工具人：工具人自己不产分，收益全是「给其余每名可升级队友 +0.25」的外部性，
    //     无法在单桶比较中算清，只能拿整队的位次分配重算每次候选；此处的口径与第 5 步完全一致，
    //     置换前后的差值就是真实收益，所以只在分数确实变高时才换，并且一次只换收益最大的一个
    if (maxedToolGroups && maxedToolGroups.size > 0 && ownMultsSorted.length > 1
        && costCombo.some(c => maxedToolGroups.has(c))) {
        const totalOf = (sel) => {
            const radiation = sel.reduce((n, e) => n + (e.servant.friendshipRank === 15 ? 1 : 0), 0) * 0.25;
            const vals = sel.map(e => e.extraBonus < 0
                    ? 0
                    : 1 + universalBonus + e.extraBonus + (e.servant.friendshipRank === 15 ? 0 : radiation))
                .sort((a, b) => b - a);
            let sum = 0;
            for (let i = 0; i < vals.length; i++) sum += vals[i] * ownMultsSorted[i];
            return sum;
        };

        let swapped = true;
        let guard = 0;
        // 每次只保留收益最大的一个置换，然后以新的队伍为基准重算；分数单调上升，最多迭代槽位数次
        while (swapped && guard < selectedServants.length) {
            guard++;
            swapped = false;
            const base = totalOf(selectedServants);
            let best = null;
            for (let i = 0; i < selectedServants.length; i++) {
                if (mode === 'grand' && grandSvt && selectedServants[i].servant.id === grandSvt.id) continue; // 己方冠位本人不可换
                const tools = maxedToolGroups.get(costCombo[i]);
                if (!tools) continue;
                for (const tool of tools) {
                    if (usedServantIds.has(tool.id)) continue;
                    // 与其它冠位从者一样：戴冠战中不能让己方出现第二个冠位
                    if (mode === 'grand' && (tool.isGrandSvt === true || tool.isGrandSvt === 'true' || tool.isGrandSvt === 1 || tool.isGrandSvt === '1')) continue;
                    const trial = selectedServants.slice();
                    trial[i] = { servant: tool, extraBonus: -1, alternatives: [] };
                    const gain = totalOf(trial) - base;
                    if (gain > 1e-9 && (!best || gain > best.gain)) best = { i, tool, gain };
                }
            }
            if (best) {
                usedServantIds.add(best.tool.id);
                selectedServants[best.i] = { servant: best.tool, extraBonus: -1, alternatives: selectedServants[best.i].alternatives };
                swapped = true;
            }
        }
    }

    // 3. 候选从者去重：从 alternatives 中剔除已经在 team 中的从者
    const finalTeamIds = new Set(selectedServants.map(s => s.servant.id));
    selectedServants.forEach(sData => {
        sData.alternatives = sData.alternatives
            .filter(alt => !finalTeamIds.has(alt.id))
            .map(alt => alt.name); // 只保留名字以减小传输体积
    });

    // 4. 位次优化：按「最终真的会计入总分的基数」降序摆放，加成高的吃前排 1.2
    //     辐射必须先算：满级从者自己吃不到这 0.25，吃得到的队友才把它加进基数，
    //     否则一个满级从者会被排在同加成的普通从者之前，白占前排
    const bond15Count = selectedServants.filter(s => s.servant.friendshipRank === 15).length;
    const bond15Bonus = bond15Count * 0.25;
    selectedServants.forEach(sData => {
        const isSvt15 = sData.servant.friendshipRank === 15;
        sData.rankValue = sData.extraBonus < 0
            ? 0
            : 1 + universalBonus + sData.extraBonus + (isSvt15 ? 0 : bond15Bonus);
    });
    selectedServants.sort((a, b) => b.rankValue - a.rankValue);
    
    // 5. 将助战和己方从者以及礼装拼接填入 team（teamBonus 已在函数开头随位次一起算好）
    
    const team = new Array(6).fill(null);
    team[supportPos] = { 
        servant: { id: 'support', name: '助战从者', cost: 0, className: mode === 'grand' ? grandSvt.className : 'unknown', isGrandSvt: mode === 'grand' }, 
        ce: supportCEs[0] && supportCEs[0].type !== 'none' ? supportCEs[0] : null,
        extraCE: supportCEs[1] && supportCEs[1].type !== 'none' ? supportCEs[1] : null,
        isSupport: true 
    };
    
    const availableSlots = [0, 1, 2, 3, 4, 5].filter(i => i !== supportPos);
    
    // 如果是 grand 模式，只要己方有礼装，就优先提取出 1 张给 grandSvt 的 extraCE！
    let extraCEForGrand = null;
    let ownCEPoolToAssign = [...ownCEs];
    
    if (mode === 'grand' && ownCEPoolToAssign.length > 0) {
        // 无 Cost 槽位放 Cost 最高的一张，与抽象 Cost 骨架「豁免最贵一张」的口径对齐；
        // Cost 相同时再比这张卡对冠位从者本人的价值
        let bestIdx = 0;
        const valueForGrand = ce => getServantExtraBonus(grandSvt, [ce]) + getUniversalCEBonusValue(ce, false);
        for (let idx = 1; idx < ownCEPoolToAssign.length; idx++) {
            const curCost = ownCEPoolToAssign[idx].cost || 12;
            const bestCost = ownCEPoolToAssign[bestIdx].cost || 12;
            if (curCost > bestCost || (curCost === bestCost && valueForGrand(ownCEPoolToAssign[idx]) > valueForGrand(ownCEPoolToAssign[bestIdx]))) {
                bestIdx = idx;
            }
        }
        extraCEForGrand = ownCEPoolToAssign.splice(bestIdx, 1)[0];
    }

    // bond15Count / bond15Bonus 已在第 4 步（位次排序之前）算出

    let totalScore = 0;
    
    // 找出 selectedServants 中谁是冠位从者，并提前计算普通概念礼装分配以防空置落在冠位从者上
    let grandSvtIdxInSelected = -1;
    if (mode === 'grand' && grandSvt) {
        grandSvtIdxInSelected = selectedServants.findIndex(s => s.servant.id === grandSvt.id);
    }

    const assignedCEs = new Array(selectedServants.length).fill(null);
    let remainingCEs = [...ownCEPoolToAssign];

    if (grandSvtIdxInSelected !== -1 && remainingCEs.length > 0) {
        // 冠位从者优先分配一张主概念礼装！挑选对其加成最高的一张
        let bestCEIdx = 0;
        let maxCEBonus = -1;
        const gSvt = selectedServants[grandSvtIdxInSelected].servant;
        for (let idx = 0; idx < remainingCEs.length; idx++) {
            const bonus = getServantExtraBonus(gSvt, [remainingCEs[idx]]);
            if (bonus > maxCEBonus) {
                maxCEBonus = bonus;
                bestCEIdx = idx;
            }
        }
        assignedCEs[grandSvtIdxInSelected] = remainingCEs.splice(bestCEIdx, 1)[0];
    }

    // 剩下的从者依次分配剩余的礼装
    for (let i = 0; i < selectedServants.length; i++) {
        if (i === grandSvtIdxInSelected) continue; // 冠位已经分配过了
        if (remainingCEs.length > 0) {
            assignedCEs[i] = remainingCEs.shift();
        }
    }

    let sIdx = 0;
    availableSlots.forEach(slot => {
        const sData = selectedServants[sIdx];
        if (!sData) return; // 容错

        const baseMult = (slot < 3 ? 1.2 : 1.0);
        const finalMult = baseMult + teamBonus;
        
        // 特性池 = 己方 + 助战两张礼装，每张的效果对全队各计一次
        let servantExtraBonus = getServantExtraBonus(sData.servant, traitCEs);
        let currentExtraCE = null;

        // 己方冠位的无 Cost 额外槽只决定 Cost 归属与展示，其效果已在 traitCEs 中计入，不再重复累加
        if (mode === 'grand' && grandSvt && sData.servant.id === grandSvt.id && extraCEForGrand) {
            currentExtraCE = extraCEForGrand;
        }

        const isUpgradable = sData.servant.isUpgradable !== false;
        const isSvt15 = sData.servant.friendshipRank === 15;
        const svtBond15Bonus = (isUpgradable && !isSvt15) ? bond15Bonus : 0;
        
        const servantEventBonus = getServantEventBonus(sData.servant);
        const totalMultiplier = isUpgradable ? ((1 + universalBonus + servantExtraBonus + svtBond15Bonus + servantEventBonus) * finalMult) : 0;
        totalScore += totalMultiplier;
        
        team[slot] = { 
            servant: sData.servant, 
            ce: assignedCEs[sIdx] || null, 
            extraCE: currentExtraCE || null,
            isSupport: false,
            multiplier: totalMultiplier,
            alternatives: sData.alternatives // 传递备选列表
        };
        sIdx++;
    });

    return { totalScore, team };
}

// ===== 前五方案去重 =====
// 指纹 = 「己方从者集 + 己方礼装多重集 + 助战礼装多重集」，故意不含佩戴者与助战位次：
// 特性礼装的效果是对全队匹配成员生效（见 evaluateFixedSetup 里整池 traitCEs），同一套卡挂在哪个人身上、
// 助战放前排还是后排都不改变“这是同一个方案”，所以同一家族只保留分数最高的那条排法。
// 不去重的后果：前五会被同一队伍的不同排法占位，用户点 1-5 看到的其实是一个方案。
function ceIdentityKey(ce) {
    if (!ce) return '-';
    if (ce.id) return String(ce.id);
    return (ce.type || '?') + ':' + (ce.trait || ce.universalType || ce.name || '?') + ':' + (ce.cost || 0);
}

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

/**
 * 按分数降序插入前五（最多 5 个不同方案）
 * @returns {'in'|'dup'|'out'} 入选 / 与已有方案同指纹被弃 / 分数不够被弃
 */
function insertTopResult(topResults, entry) {
    // 先过分数门槛：挤不进前五的绝大多数枚举不必再算指纹（也保证 dupSkipped 只统计去重真正拦下的重复插入）
    if (topResults.length >= 5 && entry.totalScore <= topResults[4].totalScore) return 'out';
    const sig = planSignature(entry);
    for (let i = 0; i < topResults.length; i++) {
        if (topResults[i].sig !== sig) continue;
        // 同一方案的另一次枚举：只有分数严格更高（礼装分配更优）才替换掉已记录的那一条
        if (entry.totalScore <= topResults[i].totalScore + 1e-9) return 'dup';
        topResults.splice(i, 1);
        break;
    }
    let i = 0;
    while (i < topResults.length && topResults[i].totalScore >= entry.totalScore) i++;
    entry.sig = sig;
    topResults.splice(i, 0, entry);
    if (topResults.length > 5) topResults.length = 5;
    return 'in';
}

self.onmessage = function(e) {
    const { action, payload } = e.data;
    if (action !== 'calculate') return;

    const { costLimit, supportCEPool, servantCostGroupCacheArray, cePool, mode = 'normal', selectedClass = 'saber', grandServants = [], currentEvents = [], userOptions = {} } = payload;
    GLOBAL_CURRENT_EVENTS = currentEvents;
    // 约定形态是字符串数组，但这里不依赖调用方：数组/集合、字符串/数字元素一律按字符串归一
    GLOBAL_ACTIVE_EVENT_IDS = new Set(Array.from(userOptions.activeEventIds || []).map(String));
    
    // 兜底：如果助战礼装池为空，则注入一个 none 占位，以便于即使全空礼装也能完成无缝计算
    const finalSupportCEPool = supportCEPool && supportCEPool.length > 0 ? supportCEPool : [{
        type: 'none',
        name: '无礼装',
        bonusRate: 0,
        cost: 0
    }];
    // 助战礼装的加成口径预先算好，再按槽位数展开成组合交给外层枚举
    const preparedSupportPool = finalSupportCEPool.map(ce => {
        const p = { ...ce };
        p.currentBonus = getCEBonusValue(ce, true);
        return p;
    });
    const supportCombos = expandSupportCECombos(preparedSupportPool, mode === 'grand' ? 2 : 1);
    const servantCostGroups = new Map(servantCostGroupCacheArray);
    // 0 Cost 档只在池子里真有可用 0 Cost 从者时开放；满级工具人索引同样按池子构建
    configureCostLadder(servantCostGroups);
    const maxedToolGroups = buildMaxedToolGroups(servantCostGroups);
    try {
        const topResults = []; // 记录前五最优组合，按 totalScore 降序，同指纹只留一条
        let evaluationCount = 0;
        let dupSkipped = 0; // 被指纹去重挡掉的等价枚举次数

        if (mode === 'grand') {
            // 戴冠战搜索逻辑：遍历每一个候选己方冠位从者
            for (const grandSvt of grandServants) {
                // 1. 生成基于此冠位的抽象配置 (免除 1 张最贵礼装 Cost)
                const abstractConfigs = generateAbstractCostConfigs(costLimit, cePool, mode, grandSvt.cost);
                
                // 2. 礼装池预处理：按加成率降序排列，确保组合生成时高质量在前
                const sortedCEPool = [...cePool].map(ce => {
                    const p = { ...ce };
                    p.currentBonus = getCEBonusValue(ce, false);
                    return p;
                }).sort((a, b) => b.currentBonus - a.currentBonus);

                // 礼装池按 Cost 分桶一次，该冠位下的所有配置共用
                const ceBuckets = groupCEPoolByCost(sortedCEPool);

                for (const config of abstractConfigs) {
                    // 生成具体的己方礼装组合（被支配的通用礼装取法不生成）
                    const possibleOwnCECombos = expandOwnCECombos(config, ceBuckets);

                    for (const supportCEs of supportCombos) {
                        for (const supportPos of [2, 3]) { // 前排(3号位) vs 后排(4号位)
                            for (const ownCEs of possibleOwnCECombos) {
                                const result = evaluateFixedSetup(config.servantCosts, ownCEs, supportCEs, supportPos, servantCostGroups, mode, grandSvt, maxedToolGroups);
                                evaluationCount++;

                                if (result && result.totalScore > 0) {
                                    if (insertTopResult(topResults, { totalScore: result.totalScore, team: result.team, config, supportCEs, supportPos }) === 'dup') dupSkipped++;
                                }

                                if (evaluationCount % 10000 === 0) {
                                    self.postMessage({ status: 'progress', data: { count: evaluationCount } });
                                }
                            }
                        }
                    }
                }
            }
        } else {
            // 通常组队搜索逻辑
            const abstractConfigs = generateAbstractCostConfigs(costLimit, cePool, mode);
            const sortedCEPool = [...cePool].map(ce => {
                const p = { ...ce };
                p.currentBonus = getCEBonusValue(ce, false);
                return p;
            }).sort((a, b) => b.currentBonus - a.currentBonus);

            // 礼装池按 Cost 分桶一次，所有配置共用
            const ceBuckets = groupCEPoolByCost(sortedCEPool);

            for (const config of abstractConfigs) {
                // 生成具体的己方礼装组合（被支配的通用礼装取法不生成）
                const possibleOwnCECombos = expandOwnCECombos(config, ceBuckets);

                for (const supportCEs of supportCombos) {
                    for (const supportPos of [2, 3]) {
                        for (const ownCEs of possibleOwnCECombos) {
                            const result = evaluateFixedSetup(config.servantCosts, ownCEs, supportCEs, supportPos, servantCostGroups, mode, null, maxedToolGroups);
                            evaluationCount++;

                            if (result && result.totalScore > 0) {
                                if (insertTopResult(topResults, { totalScore: result.totalScore, team: result.team, config, supportCEs, supportPos }) === 'dup') dupSkipped++;
                            }

                            if (evaluationCount % 10000 === 0) {
                                self.postMessage({ status: 'progress', data: { count: evaluationCount } });
                            }
                        }
                    }
                }
            }
        }

        // 格式化返回结果：返回前五最优组合
        if (topResults.length > 0) {
            self.postMessage({
                status: 'done',
                data: {
                    topResults: topResults.map(r => ({
                        team: r.team,
                        totalScore: r.totalScore,
                        config: r.config,
                        supportCEs: r.supportCEs,
                        supportPos: r.supportPos
                    })),
                    evaluationCount,
                    dupSkipped
                }
            });
        } else {
            self.postMessage({ status: 'done', data: { topResults: [], evaluationCount, dupSkipped } });
        }
    } catch (err) {
        self.postMessage({ status: 'error', error: err.message, stack: err.stack });
    }
};
