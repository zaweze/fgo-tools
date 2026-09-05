// optimal-bond-worker.js
// 针对性动态匹配 (Targeted Dynamic Matching) 算法实现

let BOND_CE_TRAIT_MAP = null;
let GLOBAL_SUPPORT_CE_POOL = null;
let GLOBAL_CURRENT_EVENTS = [];
let GLOBAL_USER_OPTIONS = {};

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

const servantCosts = [16, 12, 7, 4, 3];
const servantCombinationsCache = {
    4: getCombinationsWithRepetition(servantCosts, 4),
    5: getCombinationsWithRepetition(servantCosts, 5)
};

/**
 * 生成所有合法的 Cost 抽象配置
 */
function generateAbstractCostConfigs(costLimit, cePool, mode = 'normal', grandSvtCost = 0) {
    const configs = [];
    const availableCECosts = Array.from(new Set(cePool.map(ce => ce.cost || 12))).sort((a, b) => b - a);

    // 通常模式：考虑 1 到 5 个人的情况 (应对极端 Cost 限制)
    // 戴冠战模式：我们必须出满 5 人己方从者以使得牵绊最大化 (其中包含 1个己方冠位)
    const minServantCount = mode === 'grand' ? 5 : 1;
    const maxServantCount = mode === 'grand' ? 5 : 5;

    for (let servantCount = minServantCount; servantCount <= maxServantCount; servantCount++) {
        let servantCombos = [];
        if (mode === 'grand') {
            // 1 个固定的己方冠位 Cost，其余 4 个是普通从者的重复组合
            const normalCombos = getCombinationsWithRepetition(servantCosts, 4);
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
    
    traitCEs.forEach(ce => {
        const trait = ce.trait;
        let isMatch = false;
        if (trait === 'casterClass' && className === 'caster') isMatch = true;
        else if (trait === 'riderClass' && className === 'rider') isMatch = true;
        else if (trait === 'lawfulAndGood' && traits.includes('alignmentLawful') && traits.includes('alignmentGood')) isMatch = true;
        else if (trait === 'lawfulAndFemale' && traits.includes('alignmentLawful') && traits.includes('genderFemale')) isMatch = true;
        else if (trait === 'starOrEvil' && (traits.includes('attributeStar') || traits.includes('alignmentEvil'))) isMatch = true;
        else if (traits.includes(trait)) isMatch = true;

        if (isMatch) totalExtra += (BOND_CE_TRAIT_MAP[trait]?.bonusRate || 0.2);
    });
    return totalExtra;
}

/**
 * 计算单个从者的活动加成百分比总和 (包括限时活动关卡加成与加成活动)
 */
function getServantEventBonus(servant) {
    let eventBonusSum = 0;
    const currentEvents = GLOBAL_CURRENT_EVENTS || [];
    const activeEventIds = GLOBAL_USER_OPTIONS.activeEventIds || [];
    
    currentEvents.forEach(evt => {
        const isChecked = activeEventIds.includes(evt.id.toString()) || activeEventIds.includes(Number(evt.id));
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
/**
 * 核心：计算固定礼装池和助战位次下的全队最大牵绊
 */
function evaluateFixedSetup(servantCosts, ownCEs, supportCE, supportPos, servantCostGroups, mode = 'normal', grandSvt = null) {
    // 在评估开始时，如果 mode === 'grand'，我们可以先选出一个默认的助战额外礼装以优化从者挑选
    let tempSupportExtraCE = null;
    if (mode === 'grand' && GLOBAL_SUPPORT_CE_POOL) {
        const candidateCEs = GLOBAL_SUPPORT_CE_POOL.filter(ce => ce.name !== supportCE.name);
        if (candidateCEs.length > 0) {
            tempSupportExtraCE = candidateCEs[0];
        }
    }

    // 1. 分离通用加成和特性礼装加成
    const ownAndSupportCEs = [...ownCEs, supportCE];
    if (tempSupportExtraCE) {
        ownAndSupportCEs.push(tempSupportExtraCE);
    }
    const fullCEPool = ownAndSupportCEs;
    
    const universalBonus = fullCEPool.reduce((sum, ce) => {
        if (!ce) return sum;
        if (ce.universalType === 'chaldea_lunchtime') return sum + 0.1;
        if (ce.universalType === 'chaldea_teatime') return sum + (ce.currentBonus || 0.05);
        if (ce.universalType === 'bond_5_ce') return sum + 0.05;
        return sum;
    }, 0);
    
    const traitCEs = fullCEPool.filter(ce => ce && ce.type === 'trait');

    // 2. 为每个 Cost 桶选取在当前“特性礼装池”下加值最高的从者
    const usedServantIds = new Set();
    const selectedServants = [];
    
    let isGrandAssigned = false;

    for (let i = 0; i < servantCosts.length; i++) {
        const cost = servantCosts[i];
        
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
            const contribution = isUpgradable ? (1 + extra + eventBonus) : 0;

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

    // 3. 候选从者去重：从 alternatives 中剔除已经在 team 中的从者
    const finalTeamIds = new Set(selectedServants.map(s => s.servant.id));
    selectedServants.forEach(sData => {
        sData.alternatives = sData.alternatives
            .filter(alt => !finalTeamIds.has(alt.id))
            .map(alt => alt.name); // 只保留名字以减小传输体积
    });

    // 4. 精准选出对最终 5 名从者加成最强的助战额外礼装
    let bestSupportExtraCE = null;
    let maxSupportExtraBonusSum = -1;
    if (mode === 'grand' && GLOBAL_SUPPORT_CE_POOL) {
        const availableExtraCEs = GLOBAL_SUPPORT_CE_POOL.filter(ce => ce.name !== supportCE.name);
        
        availableExtraCEs.forEach(ce => {
            let ceBonusSum = 0;
            selectedServants.forEach(sData => {
                if (ce.type === 'universal') {
                    if (ce.universalType === 'chaldea_lunchtime') ceBonusSum += 0.1;
                    else if (ce.universalType === 'bond_5_ce') ceBonusSum += 0.05;
                } else {
                    const bonus = getServantExtraBonus(sData.servant, [ce]);
                    ceBonusSum += bonus;
                }
            });
            if (ceBonusSum > maxSupportExtraBonusSum) {
                maxSupportExtraBonusSum = ceBonusSum;
                bestSupportExtraCE = ce;
            }
        });
    }

    // 5. 位次优化：将加成最高的从者放在前排
    selectedServants.sort((a, b) => b.extraBonus - a.extraBonus);
    
    // 6. 将助战和己方从者以及礼装拼接填入 team
    const isSupportInFront = supportPos < 3;
    const teamBonus = isSupportInFront ? 0.04 : 0;
    
    const team = new Array(6).fill(null);
    team[supportPos] = { 
        servant: { id: 'support', name: '助战从者', cost: 0, className: mode === 'grand' ? grandSvt.className : 'unknown', isGrandSvt: mode === 'grand' }, 
        ce: supportCE && supportCE.type !== 'none' ? supportCE : null, 
        extraCE: mode === 'grand' ? (bestSupportExtraCE && bestSupportExtraCE.type !== 'none' ? bestSupportExtraCE : null) : null, 
        isSupport: true 
    };
    
    const availableSlots = [0, 1, 2, 3, 4, 5].filter(i => i !== supportPos);
    
    // 如果是 grand 模式，只要己方有礼装，就优先提取出 1 张给 grandSvt 的 extraCE！
    let extraCEForGrand = null;
    let ownCEPoolToAssign = [...ownCEs];
    
    if (mode === 'grand' && ownCEPoolToAssign.length > 0) {
        let bestIdx = 0;
        let maxBonus = -1;
        for (let idx = 0; idx < ownCEPoolToAssign.length; idx++) {
            const bonus = getServantExtraBonus(grandSvt, [ownCEPoolToAssign[idx]]);
            if (bonus > maxBonus) {
                maxBonus = bonus;
                bestIdx = idx;
            }
        }
        extraCEForGrand = ownCEPoolToAssign.splice(bestIdx, 1)[0];
    }

    // 重新校正 base universalBonus（即扣除 tempSupportExtraCE 的临时加成，改用精准的 bestSupportExtraCE 的实际通用加成）
    const baseCEPoolWithoutTempExtra = fullCEPool.filter(ce => ce !== tempSupportExtraCE);
    const baseUniversalBonus = baseCEPoolWithoutTempExtra.reduce((sum, ce) => {
        if (!ce) return sum;
        if (ce.universalType === 'chaldea_lunchtime') return sum + 0.1;
        if (ce.universalType === 'chaldea_teatime') return sum + (ce.currentBonus || 0.05);
        if (ce.universalType === 'bond_5_ce') return sum + 0.05;
        return sum;
    }, 0);

    const baseTraitCEsWithoutTempExtra = baseCEPoolWithoutTempExtra.filter(ce => ce && ce.type === 'trait');

    // 统计己方的 15 级满级从者数量，并计算辐射加成率
    const bond15Count = selectedServants.filter(s => s.servant.friendshipRank === 15).length;
    const bond15Bonus = bond15Count * 0.25;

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
        
        // 基于不带临时助战礼装时的基准加成
        let servantExtraBonus = getServantExtraBonus(sData.servant, baseTraitCEsWithoutTempExtra);
        let currentExtraCE = null;

        // 如果是己方冠位从者，且分配了额外礼装位
        if (mode === 'grand' && grandSvt && sData.servant.id === grandSvt.id && extraCEForGrand) {
            currentExtraCE = extraCEForGrand;
            const extraCEBonus = getServantExtraBonus(sData.servant, [extraCEForGrand]);
            servantExtraBonus += extraCEBonus;
        }

        // 加上最精准的助战额外礼装特性加成
        if (bestSupportExtraCE && bestSupportExtraCE.type === 'trait') {
            const supportExtraBonus = getServantExtraBonus(sData.servant, [bestSupportExtraCE]);
            servantExtraBonus += supportExtraBonus;
        }

        // 加上最精准的助战额外礼装通用加成
        let finalUniversalBonus = baseUniversalBonus;
        if (bestSupportExtraCE && bestSupportExtraCE.type === 'universal') {
            if (bestSupportExtraCE.universalType === 'chaldea_lunchtime') finalUniversalBonus += 0.1;
            else if (bestSupportExtraCE.universalType === 'bond_5_ce') finalUniversalBonus += 0.05;
        }

        const isUpgradable = sData.servant.isUpgradable !== false;
        const isSvt15 = sData.servant.friendshipRank === 15;
        const svtBond15Bonus = (isUpgradable && !isSvt15) ? bond15Bonus : 0;
        
        const servantEventBonus = getServantEventBonus(sData.servant);
        const totalMultiplier = isUpgradable ? ((1 + finalUniversalBonus + servantExtraBonus + svtBond15Bonus + servantEventBonus) * finalMult) : 0;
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

self.onmessage = function(e) {
    const { action, payload } = e.data;
    if (action !== 'calculate') return;

    const { costLimit, supportCEPool, servantCostGroupCacheArray, cePool, bondCEMap, mode = 'normal', selectedClass = 'saber', grandServants = [], currentEvents = [], userOptions = {} } = payload;
    BOND_CE_TRAIT_MAP = bondCEMap;
    GLOBAL_CURRENT_EVENTS = currentEvents;
    GLOBAL_USER_OPTIONS = userOptions;
    
    // 兜底：如果助战礼装池为空，则注入一个 none 占位，以便于即使全空礼装也能完成无缝计算
    const finalSupportCEPool = supportCEPool && supportCEPool.length > 0 ? supportCEPool : [{
        type: 'none',
        name: '无礼装',
        bonusRate: 0,
        cost: 0
    }];
    GLOBAL_SUPPORT_CE_POOL = finalSupportCEPool; // 保存为全局变量以支持助战额外礼装分配
    const servantCostGroups = new Map(servantCostGroupCacheArray);
    try {
        let bestResult = { totalScore: -1 };
        let evaluationCount = 0;

        if (mode === 'grand') {
            // 戴冠战搜索逻辑：遍历每一个候选己方冠位从者
            for (const grandSvt of grandServants) {
                // 1. 生成基于此冠位的抽象配置 (免除 1 张最贵礼装 Cost)
                const abstractConfigs = generateAbstractCostConfigs(costLimit, cePool, mode, grandSvt.cost);
                
                // 2. 礼装池预处理：按加成率降序排列，确保组合生成时高质量在前
                const sortedCEPool = [...cePool].map(ce => {
                    const p = { ...ce };
                    if (ce.universalType === 'chaldea_teatime') p.currentBonus = 0.05;
                    else if (ce.universalType === 'chaldea_lunchtime') p.currentBonus = 0.1;
                    else if (ce.universalType === 'bond_5_ce') p.currentBonus = 0.05;
                    else p.currentBonus = BOND_CE_TRAIT_MAP[ce.trait]?.bonusRate || 0.2;
                    return p;
                }).sort((a, b) => b.currentBonus - a.currentBonus);

                for (const config of abstractConfigs) {
                    const ceBuckets = {};
                    sortedCEPool.forEach(ce => {
                        const c = ce.cost || 12;
                        if (!ceBuckets[c]) ceBuckets[c] = [];
                        ceBuckets[c].push(ce);
                    });

                    // 生成具体的己方礼装组合
                    let possibleOwnCECombos = [[]];
                    for (const cost in config.ceCostDist) {
                        const countNeeded = config.ceCostDist[cost];
                        const bucket = ceBuckets[cost] || [];
                        const indexCombos = getKIndexCombinations(bucket.length, countNeeded);
                        
                        const nextGeneration = [];
                        possibleOwnCECombos.forEach(currentCombo => {
                            indexCombos.forEach(idxs => {
                                const items = idxs.map(i => bucket[i]);
                                nextGeneration.push([...currentCombo, ...items]);
                            });
                        });
                        possibleOwnCECombos = nextGeneration;
                    }

                    for (const supportCE of finalSupportCEPool) {
                        const sCE = { ...supportCE };
                        if (supportCE.universalType === 'chaldea_teatime') {
                            sCE.currentBonus = 0.15;
                        } else if (supportCE.type === 'trait') {
                            sCE.currentBonus = BOND_CE_TRAIT_MAP[supportCE.trait]?.bonusRate || 0.2;
                        } else {
                            sCE.currentBonus = supportCE.type === 'none' ? 0 : (supportCE.bonusRate || 0.1);
                        }

                        for (const supportPos of [2, 3]) { // 前排(3号位) vs 后排(4号位)
                            for (const ownCEs of possibleOwnCECombos) {
                                const result = evaluateFixedSetup(config.servantCosts, ownCEs, sCE, supportPos, servantCostGroups, mode, grandSvt);
                                evaluationCount++;

                                if (result && result.totalScore > bestResult.totalScore) {
                                    bestResult = result;
                                    bestResult.config = config;
                                    bestResult.supportCE = sCE;
                                    bestResult.supportPos = supportPos;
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
                if (ce.universalType === 'chaldea_teatime') p.currentBonus = 0.05;
                else if (ce.universalType === 'chaldea_lunchtime') p.currentBonus = 0.1;
                else if (ce.universalType === 'bond_5_ce') p.currentBonus = 0.05;
                else p.currentBonus = BOND_CE_TRAIT_MAP[ce.trait]?.bonusRate || 0.2;
                return p;
            }).sort((a, b) => b.currentBonus - a.currentBonus);

            for (const config of abstractConfigs) {
                const ceBuckets = {};
                sortedCEPool.forEach(ce => {
                    const c = ce.cost || 12;
                    if (!ceBuckets[c]) ceBuckets[c] = [];
                    ceBuckets[c].push(ce);
                });

                let possibleOwnCECombos = [[]];
                for (const cost in config.ceCostDist) {
                    const countNeeded = config.ceCostDist[cost];
                    const bucket = ceBuckets[cost] || [];
                    const indexCombos = getKIndexCombinations(bucket.length, countNeeded);
                    
                    const nextGeneration = [];
                    possibleOwnCECombos.forEach(currentCombo => {
                        indexCombos.forEach(idxs => {
                            const items = idxs.map(i => bucket[i]);
                            nextGeneration.push([...currentCombo, ...items]);
                        });
                    });
                    possibleOwnCECombos = nextGeneration;
                }

                for (const supportCE of finalSupportCEPool) {
                    const sCE = { ...supportCE };
                    if (supportCE.universalType === 'chaldea_teatime') {
                        sCE.currentBonus = 0.15;
                    } else if (supportCE.type === 'trait') {
                        sCE.currentBonus = BOND_CE_TRAIT_MAP[supportCE.trait]?.bonusRate || 0.2;
                    } else {
                        sCE.currentBonus = supportCE.type === 'none' ? 0 : (supportCE.bonusRate || 0.1);
                    }

                    for (const supportPos of [2, 3]) {
                        for (const ownCEs of possibleOwnCECombos) {
                            const result = evaluateFixedSetup(config.servantCosts, ownCEs, sCE, supportPos, servantCostGroups, mode);
                            evaluationCount++;

                            if (result && result.totalScore > bestResult.totalScore) {
                                    bestResult = result;
                                    bestResult.config = config;
                                    bestResult.supportCE = sCE;
                                    bestResult.supportPos = supportPos;
                            }

                            if (evaluationCount % 10000 === 0) {
                                self.postMessage({ status: 'progress', data: { count: evaluationCount } });
                            }
                        }
                    }
                }
            }
        }

        // 格式化返回结果
        if (bestResult.totalScore > 0) {
            self.postMessage({
                status: 'done',
                data: {
                    bestTeamConfig: { team: bestResult.team },
                    bestBondGain: bestResult.totalScore,
                    evaluationCount
                }
            });
        } else {
            self.postMessage({ status: 'done', data: { bestTeamConfig: null, evaluationCount } });
        }
    } catch (err) {
        self.postMessage({ status: 'error', error: err.message, stack: err.stack });
    }
};
