// optimal-bond-worker.js

// 引入 teamBondPlanner 中的纯计算逻辑组件
// 为了保证 Worker 能独立运行，我们需要将所需的计算函数复制或通过某种方式加载进来。
// 考虑到架构简单性，这里直接将需要的计算函数在 Worker 内部实现或从主线程传递数据。

let BOND_CE_TRAIT_MAP = null;

// 从者组合和礼装组合的生成逻辑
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

function getCECombinations(costs, count) {
    if (count === 0) return [[]];
    const results = [];
    const [cost12, cost9] = costs;
    for (let count9 = 0; count9 <= Math.min(1, count); count9++) {
        const count12 = count - count9;
        const combo = [];
        for (let i = 0; i < count12; i++) combo.push(cost12);
        for (let i = 0; i < count9; i++) combo.push(cost9);
        results.push(combo);
    }
    return results;
}

// 缓存组合
const servantCombinationsCache = {
    4: getCombinationsWithRepetition([16, 12, 7, 4, 3], 4),
    5: getCombinationsWithRepetition([16, 12, 7, 4, 3], 5)
};

const ceCombinationsCache = {};
for (let count = 0; count <= 5; count++) {
    const combos = getCECombinations([12, 9], count);
    ceCombinationsCache[`${count}-false`] = combos.filter(c => !c.includes(9));
    ceCombinationsCache[`${count}-true`] = combos.filter(c => c.includes(9));
}

function generateAllTeamCombinations(costLimit) {
    const validCombinations = [];
    for (let servantCount = 4; servantCount <= 5; servantCount++) {
        const servantCombinations = servantCombinationsCache[servantCount];
        for (const servantCombo of servantCombinations) {
            const servantTotalCost = servantCombo.reduce((a, b) => a + b, 0);
            if (servantTotalCost > costLimit) continue;

            const maxCECount = Math.min(servantCount, Math.floor((costLimit - servantTotalCost) / 9));
            for (let ceCount = 0; ceCount <= maxCECount; ceCount++) {
                const has9Options = [false, true];
                for (const has9 of has9Options) {
                    const cacheKey = `${ceCount}-${has9}`;
                    const ceCombinations = ceCombinationsCache[cacheKey] || [];
                    if (ceCombinations.length === 0) continue;

                    for (const ceCombo of ceCombinations) {
                        const ceTotalCost = ceCombo.reduce((a, b) => a + b, 0);
                        const totalCost = servantTotalCost + ceTotalCost;
                        const remainingCost = costLimit - totalCost;

                        if (totalCost <= costLimit) {
                            let isOptimal = true;
                            if (servantCount < 5 && remainingCost >= 3) isOptimal = false;
                            if (isOptimal && ceCount < servantCount) {
                                if (!has9 && remainingCost >= 9) isOptimal = false;
                                else if (has9 && remainingCost >= 12) isOptimal = false;
                            }

                            if (isOptimal) {
                                validCombinations.push({
                                    servantCount,
                                    servantCosts: [...servantCombo].sort((a, b) => b - a),
                                    ceCount,
                                    ceCosts: [...ceCombo].sort((a, b) => b - a),
                                    totalCost,
                                    remainingCost
                                });
                            }
                        }
                    }
                }
            }
        }
    }
    validCombinations.sort((a, b) => a.remainingCost - b.remainingCost);
    return validCombinations;
}

// 牵绊加成计算
function getBaseBondGain(team, bondCEMap) {
    let ceBonusTotal = 0;
    const servantBonuses = team.map(() => 0);
    const ceDetailsList = team.map(() => []);

    team.forEach((member, index) => {
        if (!member.ce || member.isSupport) return;
        const ce = member.ce;
        if (ce.id.startsWith('ce_universal_')) {
            const bonus = ce.universalType === 'chaldea_lunchtime' ? 0.1 : 0.05;
            ceBonusTotal += bonus;
            team.forEach((_, targetIdx) => {
                if (!team[targetIdx].isSupport) {
                    servantBonuses[targetIdx] += bonus;
                    ceDetailsList[targetIdx].push({ ceIndex: index + 1, bonus, isUniversal: true, universalName: ce.name });
                }
            });
        } else {
            const trait = ce.trait;
            const config = bondCEMap[trait];
            const bonusRate = config ? (typeof config === 'object' ? config.bonusRate : 0.2) : 0.2;
            let targetServants = [];
            team.forEach((targetMember, targetIdx) => {
                if (targetMember.isSupport) return;
                const servant = targetMember.servant;
                // 注意：在 Worker 中由于拿不到完整的缓存 Traits，主线程传递数据时请附带 servant._cachedTraits 数组
                const traits = servant._cachedTraits || [];
                const className = servant.className;

                let isMatch = false;
                if (trait === 'casterClass' && className === 'caster') isMatch = true;
                else if (trait === 'riderClass' && className === 'rider') isMatch = true;
                else if (trait === 'lawfulAndGood') {
                    if (traits.includes('alignmentLawful') && traits.includes('alignmentGood')) isMatch = true;
                }
                else if (trait === 'lawfulAndFemale') {
                    if (traits.includes('alignmentLawful') && traits.includes('genderFemale')) isMatch = true;
                }
                else if (traits.includes(trait)) {
                    isMatch = true;
                }

                if (isMatch) targetServants.push(targetIdx);
            });

            if (targetServants.length > 0) {
                targetServants.forEach(targetIdx => {
                    servantBonuses[targetIdx] += bonusRate;
                    ceDetailsList[targetIdx].push({ ceIndex: index + 1, bonus: bonusRate, isUniversal: false, trait: trait });
                });
            }
        }
    });

    let totalGain = 0;
    
    // 检查助战是否在前排
    const supportPosition = team.findIndex(m => m && m.isSupport);
    const isSupportInFront = supportPosition !== -1 && supportPosition < 3;
    const supportBonusForTeam = isSupportInFront ? 0.04 : 0.0;

    team.forEach((member, i) => {
        if (member.isSupport || typeof member.servant.name === 'undefined') return;
        const isFrontRow = i < 3;
        const baseMultiplier = isFrontRow ? 1.2 : 1.0;
        const finalMultiplier = baseMultiplier + supportBonusForTeam;
        
        const totalBonus = ceBonusTotal + servantBonuses[i];
        const gain = finalMultiplier * (1 + totalBonus);
        totalGain += gain;
    });

    return totalGain;
}

// 接收主线程消息
self.onmessage = function(e) {
    const { action, payload } = e.data;
    
    if (action === 'calculate') {
        const { costLimit, selectedSupportCE, servantCostGroupCacheArray, cePool, bondCEMap } = payload;
        BOND_CE_TRAIT_MAP = bondCEMap;

        // 恢复 Map 结构 (传递时转换成了数组)
        const servantCostGroupCache = new Map(servantCostGroupCacheArray);

        const teamCombinations = generateAllTeamCombinations(costLimit);
        
        let bestTeamConfig = null;
        let bestBondGain = -1;
        let evaluationCount = 0;

        for (const combo of teamCombinations) {
            const servantCandidates = [];
            for (const cost of combo.servantCosts) {
                const candidates = servantCostGroupCache.get(cost) || [];
                if (candidates.length === 0) break;
                servantCandidates.push(candidates);
            }
            if (servantCandidates.length !== combo.servantCount) continue;

            const selectedServants = [];
            const usedServantIds = new Set();

            for (const candidates of servantCandidates) {
                const available = candidates.filter(s => !usedServantIds.has(s.id));
                if (available.length === 0) break;
                selectedServants.push(available[0]);
                usedServantIds.add(available[0].id);
            }

            if (selectedServants.length !== combo.servantCount) continue;

            const selectedCEs = [];
            const availableCEs = [...cePool];

            for (const ceCost of combo.ceCosts) {
                const ceIndex = availableCEs.findIndex(ce => {
                    const actualCost = ce.type === 'trait' ? 12 : (ce.universalType === 'chaldea_lunchtime' ? 12 : 9);
                    return actualCost === ceCost;
                });
                if (ceIndex !== -1) {
                    selectedCEs.push(availableCEs[ceIndex]);
                    availableCEs.splice(ceIndex, 1);
                } else break;
            }

            if (selectedCEs.length !== combo.ceCount) continue;

            const tempTeamWithoutSupport = selectedServants.map((servant, idx) => ({
                servant: servant,
                ce: selectedCEs[idx] || null,
                isSupport: false
            }));

            const tempTeam = [];
            for (let i = 0; i < tempTeamWithoutSupport.length; i++) {
                if (i === 3) {
                    tempTeam.push({
                        servant: {id: 'support', name: '助战从者', cost: 0},
                        ce: selectedSupportCE,
                        isSupport: true
                    });
                }
                tempTeam.push(tempTeamWithoutSupport[i]);
            }

            const totalBondGain = getBaseBondGain(tempTeam, BOND_CE_TRAIT_MAP);
            evaluationCount++;

            if (totalBondGain > bestBondGain) {
                bestBondGain = totalBondGain;
                bestTeamConfig = {
                    team: tempTeam,
                    combo: combo,
                    bondResult: { totalBondGain }, // Worker 内只传简单的结果
                    servants: selectedServants,
                    ces: selectedCEs
                };
            }
            
            // 为了防止 Worker 长时间无响应导致外部认为死机，可定期发消息 (可选项)
            if (evaluationCount % 1000 === 0) {
                 self.postMessage({ status: 'progress', data: { count: evaluationCount } });
            }
        }

        self.postMessage({
            status: 'done',
            data: {
                bestTeamConfig,
                bestBondGain,
                evaluationCount
            }
        });
    }
};
