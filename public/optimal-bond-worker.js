// optimal-bond-worker.js
// 针对性动态匹配 (Targeted Dynamic Matching) 算法实现

let BOND_CE_TRAIT_MAP = null;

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
 * 生成所有合法的 Cost 抽象配置 (彻底放宽：不做任何基于经验的剪枝)
 */
function generateAbstractCostConfigs(costLimit, cePool) {
    const configs = [];
    const availableCECosts = Array.from(new Set(cePool.map(ce => ce.cost || 12))).sort((a, b) => b - a);

    // 考虑 1 到 5 个人的情况 (应对极端 Cost 限制)
    for (let servantCount = 1; servantCount <= 5; servantCount++) {
        const servantCombos = servantCombinationsCache[servantCount];
        if (!servantCombos) continue;

        for (const servantCombo of servantCombos) {
            const sCostSum = servantCombo.reduce((a, b) => a + b, 0);
            if (sCostSum > costLimit) continue;

            // CE 数量理论上最多就是 5 个 (己方从者位)
            for (let ceCount = 0; ceCount <= servantCount; ceCount++) {
                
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
                    
                    // 取剩余礼装槽位、当前 Cost 礼装拥有数、以及剩余总礼装需求中的最小值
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
                    for (const cost in dist) ceTotalCost += parseInt(cost) * dist[cost];
                    
                    const totalCost = sCostSum + ceTotalCost;
                    if (totalCost > costLimit) continue;

                    // 剪枝增强：非饱和配置检查
                    const remainingCost = costLimit - totalCost;
                    
                    // 1. 如果还能多塞一个人（3 Cost）且没满，剪掉
                    if (servantCount < 5 && remainingCost >= 3) continue;
                    
                    // 2. 如果还能再多带一张礼装（minCECost）且没满，剪掉
                    if (ceCount < servantCount && remainingCost >= minCECost) continue;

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
        else if (traits.includes(trait)) isMatch = true;

        if (isMatch) totalExtra += (BOND_CE_TRAIT_MAP[trait]?.bonusRate || 0.2);
    });
    return totalExtra;
}

/**
 * 核心：计算固定礼装池和助战位次下的全队最大牵绊
 */
function evaluateFixedSetup(servantCosts, ownCEs, supportCE, supportPos, servantCostGroups) {
    // 1. 分离通用加成和特性礼装加成
    const fullCEPool = [...ownCEs, supportCE];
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
    for (const cost of servantCosts) {
        const candidates = servantCostGroups.get(cost) || [];
        let bestS = null;
        let maxExtra = -1;
        let tiedCandidates = [];

        for (const s of candidates) {
            if (usedServantIds.has(s.id)) continue;
            const extra = getServantExtraBonus(s, traitCEs);
            if (extra > maxExtra) {
                maxExtra = extra;
                bestS = s;
                tiedCandidates = [s];
            } else if (extra === maxExtra) {
                tiedCandidates.push(s);
            }
        }
        if (!bestS) return null;
        selectedServants.push({ servant: bestS, extraBonus: maxExtra, alternatives: tiedCandidates });
        usedServantIds.add(bestS.id);
    }

    // 3. 候选从者去重：从 alternatives 中剔除已经在 team 中的从者
    const finalTeamIds = new Set(selectedServants.map(s => s.servant.id));
    selectedServants.forEach(sData => {
        sData.alternatives = sData.alternatives
            .filter(alt => !finalTeamIds.has(alt.id))
            .map(alt => alt.name); // 只保留名字以减小传输体积
    });

    // 4. 位次优化：将加成最高的从者放在前排
    const isSupportInFront = supportPos < 3;
    const teamBonus = isSupportInFront ? 0.04 : 0;
    
    selectedServants.sort((a, b) => b.extraBonus - a.extraBonus);
    
    const team = new Array(6).fill(null);
    team[supportPos] = { servant: {id: 'support', name: '助战从者'}, ce: supportCE, isSupport: true };
    const availableSlots = [0, 1, 2, 3, 4, 5].filter(i => i !== supportPos);
    
    let totalScore = 0;
    let sIdx = 0;
    availableSlots.forEach(slot => {
        const sData = selectedServants[sIdx];
        if (!sData) return; // 容错：如果配置中人数不足 5 人，跳过剩余位置

        const baseMult = (slot < 3 ? 1.2 : 1.0);
        const finalMult = baseMult + teamBonus;
        const totalMultiplier = (1 + universalBonus + sData.extraBonus) * finalMult;
        
        totalScore += totalMultiplier;
        team[slot] = { 
            servant: sData.servant, 
            ce: ownCEs[sIdx] || null, 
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

    const { costLimit, supportCEPool, servantCostGroupCacheArray, cePool, bondCEMap } = payload;
    BOND_CE_TRAIT_MAP = bondCEMap;
    const servantCostGroups = new Map(servantCostGroupCacheArray);
    try {
        // 制作高性能计算准备
        // 1. 生成抽象配置
        const abstractConfigs = generateAbstractCostConfigs(costLimit, cePool);
        
        // 2. 礼装池预处理：按加成率降序排列，确保组合生成时高质量在前
        const sortedCEPool = [...cePool].map(ce => {
            const p = { ...ce };
            if (ce.universalType === 'chaldea_teatime') p.currentBonus = 0.05;
            else if (ce.universalType === 'chaldea_lunchtime') p.currentBonus = 0.1;
            else if (ce.universalType === 'bond_5_ce') p.currentBonus = 0.05;
            else p.currentBonus = BOND_CE_TRAIT_MAP[ce.trait]?.bonusRate || 0.2;
            return p;
        }).sort((a, b) => b.currentBonus - a.currentBonus);

        let bestResult = { totalScore: -1 };
        let evaluationCount = 0;

        // 3. 遍历
        for (const config of abstractConfigs) {
            // 己方礼装按 Cost 分组缓存
            const ceBuckets = {};
            sortedCEPool.forEach(ce => {
                const c = ce.cost || 12;
                if (!ceBuckets[c]) ceBuckets[c] = [];
                ceBuckets[c].push(ce);
            });

            // 生成具体的己方礼装组合 (b 种)
            // 根据 config.ceCostDist 进行多桶组合枚举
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

            for (const supportCE of supportCEPool) {
                // 给助战礼装标上当前加成
                const sCE = { ...supportCE };
                if (supportCE.universalType === 'chaldea_teatime') {
                    sCE.currentBonus = 0.15;
                } else if (supportCE.type === 'trait') {
                    sCE.currentBonus = BOND_CE_TRAIT_MAP[supportCE.trait]?.bonusRate || 0.2;
                } else {
                    sCE.currentBonus = supportCE.bonusRate || 0.1;
                }

                for (const supportPos of [2, 3]) { // 前排(3号位) vs 后排(4号位)
                    for (const ownCEs of possibleOwnCECombos) {
                        const result = evaluateFixedSetup(config.servantCosts, ownCEs, sCE, supportPos, servantCostGroups);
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
