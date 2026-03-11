// 组队牵绊规划功能
// Team Bond Planner - FGO 从者组队牵绊规划工具

import { TEAM_SIZE, OWN_SERVANT_COUNT, UNIVERSAL_BOND_CES, BOND_CE_TRAIT_MAP } from './modules/constants.js';
import { getBondCECost, getBondCEBonusRate, calculateTeamCost, validateTeam, calculateTeamBondGain, cacheBondCETraits, clearBondCEFilterCache, buildOwnCEPool, buildSupportCEPool, filterServantsByUserOptions, readUserOptions, bondCEFilterCache, servantCostGroupCache, clearServantCostGroupCache, buildServantCostGroupCache } from './modules/bondMath.js';
import { allServants } from './app.js';

window.generateOptimizedRandomTeam = generateOptimizedRandomTeam;
window.calculateOptimalBond = calculateOptimalBond;

console.log('Team Bond Planner loaded');

// ==================== 组队面板显示相关函数 ====================

/**
 * 更新组队面板显示
 * @param {Array} team - 队伍数组，每个元素结构：{ servant: {...}, ce: {...}, isSupport: boolean }
 */
function updateTeamDisplay(team) {
    if (!team || !Array.isArray(team)) {
        console.warn('updateTeamDisplay: 无效的队伍数据');
        return;
    }

    // 遍历 6 个位置
    for (let i = 0; i < 6; i++) {
        const slotElement = document.querySelector(`.team-slot[data-slot="${i + 1}"]`);
        if (!slotElement) continue;

        const teamMember = team[i];
        const isSupport = teamMember && teamMember.isSupport;

        // 更新 header 标签（显示前后排）
        const labelElement = slotElement.querySelector('.slot-label');
        if (labelElement) {
            const positionName = i < 3 ? '前排' : '后排';
            labelElement.textContent = `${positionName} ${i + 1}`;
        }

        // 更新从者区域
        const servantPlaceholder = slotElement.querySelector('.slot-servant .slot-placeholder');
        const slotServant = slotElement.querySelector('.slot-servant');

        if (servantPlaceholder && slotServant) {
            if (teamMember && teamMember.servant) {
                // 有从者时显示头像和名字
                const localImagePath = `/images/servants/nf_${teamMember.servant.id}.png`;

                if (localImagePath && !teamMember.isSupport) {
                    // 仅对己方从者尝试加载实际头像（使用窄幅立绘作为背景）
                    const narrowFigurePath = localImagePath;

                    // 创建临时图片对象预加载
                    const tempImg = new Image();
                    tempImg.src = narrowFigurePath;

                    // 图片加载成功后设置为背景
                    tempImg.onload = () => {
                        slotServant.style.backgroundImage = `url('${narrowFigurePath}')`;
                        slotServant.style.backgroundColor = ''; // 清除背景色
                        slotServant.removeAttribute('data-no-image'); // 清除问号标记
                    };

                    // 图片加载失败时显示问号标记
                    tempImg.onerror = function () {
                        console.warn(`立绘加载失败：${teamMember.servant.name}`, narrowFigurePath);
                        slotServant.style.backgroundImage = 'none';
                        slotServant.style.backgroundColor = '#ccc'; // 浅灰色底
                        slotServant.setAttribute('data-no-image', '?'); // 设置问号标记
                    };
                } else if (teamMember.isSupport) {
                    // 助战从者 - 水蓝色背景
                    slotServant.style.backgroundImage = 'none';
                    slotServant.style.backgroundColor = '#87CEEB'; // 水蓝色
                    slotServant.removeAttribute('data-no-image'); // 清除问号标记
                } else {
                    // 其他情况清除背景
                    slotServant.style.backgroundImage = 'none';
                    slotServant.style.backgroundColor = '';
                    slotServant.removeAttribute('data-no-image'); // 清除问号标记
                }

                // 显示从者名字
                servantPlaceholder.textContent = teamMember.servant.name || `从者${i + 1}`;
                servantPlaceholder.style.setProperty('display', 'flex', 'important');
                servantPlaceholder.style.color = ''; // 使用默认颜色
            } else {
                // 没有从者（空位），显示占位符 - 灰色背景
                servantPlaceholder.textContent = '未设置';
                servantPlaceholder.style.setProperty('display', 'flex', 'important');
                servantPlaceholder.style.color = '#999'; // 灰色文字
                slotServant.style.backgroundImage = 'none';
                slotServant.style.backgroundColor = '#666'; // 深灰色背景
                slotServant.removeAttribute('data-no-image'); // 清除问号标记
            }
        }

        // 更新从者 cost
        const servantCost = slotElement.querySelector('.slot-servant .slot-cost');
        if (servantCost) {
            if (teamMember && teamMember.servant) {
                servantCost.textContent = isSupport ? '0' : (teamMember.servant.cost || '0');
            } else {
                servantCost.textContent = '0';
            }
        }

        // 更新助战标识显示
        const supportBadge = slotElement.querySelector('.support-badge');
        if (supportBadge) {
            supportBadge.style.display = isSupport ? 'block' : 'none';
        }

        // 更新概念礼装区域
        const cePlaceholder = slotElement.querySelector('.slot-ce .slot-placeholder');
        if (cePlaceholder) {
            if (teamMember && teamMember.ce) {
                cePlaceholder.textContent = teamMember.ce.name || '概念礼装';
                cePlaceholder.style.color = ''; // 使用默认颜色
            } else {
                cePlaceholder.textContent = '未设置';
                cePlaceholder.style.color = '#999'; // 灰色
            }
        }

        // 更新礼装 cost
        const ceCost = slotElement.querySelector('.slot-ce .slot-cost');
        if (ceCost) {
            if (teamMember && teamMember.ce) {
                ceCost.textContent = isSupport ? '0' : (teamMember.ce.cost || '0');
            } else {
                ceCost.textContent = '0';
            }
        }

        // 更新加成区域（显示该从者吃到的所有礼装加成）
        const bonusDetails = slotElement.querySelector('.bonus-details');
        if (bonusDetails && teamMember && !teamMember.isSupport && teamMember.servant) {
            // 计算该从者吃到的所有礼装加成
            const bondResult = calculateTeamBondGain(team);
            const detail = bondResult.details.find(d => d.index === i + 1);

            if (detail) {
                let html = '';

                // 显示特性加成礼装
                if (detail.traitCEBonusList && detail.traitCEBonusList.length > 0) {
                    detail.traitCEBonusList.forEach(ce => {
                        const config = typeof BOND_CE_TRAIT_MAP !== 'undefined' ? BOND_CE_TRAIT_MAP[ce.trait] : null;
                        const traitName = (typeof config === 'object' ? config.name : config) || ce.trait;
                        html += `<span class="bonus-detail-item ce-bonus-item">${traitName}: ${(ce.bonus * 100).toFixed(0)}%</span>`;
                    });
                }

                // 显示通用加成礼装
                if (detail.universalCEBonusList && detail.universalCEBonusList.length > 0) {
                    detail.universalCEBonusList.forEach(ce => {
                        let ceName = '通用加成礼装';
                        if (typeof UNIVERSAL_BOND_CES !== 'undefined' && UNIVERSAL_BOND_CES[ce.universalType]) {
                            ceName = UNIVERSAL_BOND_CES[ce.universalType].name;
                        } else {
                            ceName = ce.universalName || '通用加成礼装';
                        }
                        html += `<span class="bonus-detail-item ce-bonus-item">${ceName}: ${(ce.bonus * 100).toFixed(0)}%</span>`;
                    });
                }

                // 显示总加成（公式化展示）
                const isFrontRow = detail.index <= 3;
                const basePosBonus = isFrontRow ? "20%" : "0%";
                const isSupportInFront = bondResult.summary.frontRowBonusInfo.includes('助战在前排');
                const extraPosBonus = isSupportInFront ? " + 4%" : "";
                const basePosBonusStr = `<span>${basePosBonus}</span>`;
                const extraPosBonusStr = isSupportInFront ? ` + <span>4%</span>` : "";
                const ceBonusParts = detail.ceBonusList.map(ce => `<span class="ce-bonus-item">${(ce.bonus * 100).toFixed(0)}%</span>`);
                const ceBonusStr = ceBonusParts.length > 0 ? ` + ${ceBonusParts.join(' + ')}` : "";

                const formulaStr = `(1 + ${basePosBonusStr}${extraPosBonusStr}) * (1${ceBonusStr})`;
                const finalMultiplier = (1 + detail.totalCeBonus) * detail.frontRowBonus;
                const finalPercent = (finalMultiplier * 100).toFixed(1);

                html += `<div class="bonus-total">加成倍率：${finalPercent}%</div>`;
                html += `<div class="bonus-formula">= ${formulaStr}</div>`;

                bonusDetails.innerHTML = html;
            } else {
                bonusDetails.innerHTML = '<span style="color: #999;">无加成</span>';
            }
        } else if (bonusDetails) {
            bonusDetails.innerHTML = '<span style="color: #999;">无加成</span>';
        }

        // 更新牵绊加成比率
        const bonusRate = slotElement.querySelector('.slot-bonus-rate');
        if (bonusRate && teamMember && teamMember.ce) {
            let rate = 0;
            const ce = teamMember.ce;

            if (ce.universalType && UNIVERSAL_BOND_CES[ce.universalType]) {
                const universalCE = UNIVERSAL_BOND_CES[ce.universalType];
                if (ce.universalType === 'chaldea_teatime') {
                    rate = isSupport ? (universalCE.supportBonusRate || 0) : (universalCE.ownBonusRate || 0);
                } else {
                    rate = universalCE.bonusRate || universalCE.ownBonusRate || 0;
                }
            } else if (ce.trait) {
                rate = getBondCEBonusRate(ce.trait);
            }
            bonusRate.textContent = `${(rate * 100).toFixed(0)}%`;
        } else if (bonusRate) {
            bonusRate.textContent = '0%';
        }

        // --- 新增：更新可替换从者列表 ---
        let alternativesContainer = slotElement.querySelector('.slot-alternatives');
        if (!alternativesContainer) {
            alternativesContainer = document.createElement('div');
            alternativesContainer.className = 'slot-alternatives';
            slotElement.appendChild(alternativesContainer);
        }

        if (teamMember && teamMember.alternatives && teamMember.alternatives.length > 0) {
            const listHtml = teamMember.alternatives.map(name => `<span class="alternative-item">${name}</span>`).join('');
            alternativesContainer.innerHTML = `
                <div class="alternatives-label">
                    <svg t="1710214000000" viewBox="0 0 1024 1024" version="1.1" xmlns="http://www.w3.org/2000/svg" p-id="4256" width="12" height="12"><path d="M512 0a512 512 0 1 0 512 512A512 512 0 0 0 512 0z m0 928a416 416 0 1 1 416-416 416 416 0 0 1-416 416z" fill="#666666" p-id="4257"></path><path d="M544 256h-64v288h224v-64H544V256z" fill="#666666" p-id="4258"></path></svg>
                    <span>同加成可选:</span>
                </div>
                <div class="alternatives-list">${listHtml}</div>
            `;
            alternativesContainer.style.display = 'block';
        } else {
            alternativesContainer.innerHTML = '';
            alternativesContainer.style.display = 'none';
        }
    }

    updateTeamStats(team);
}

/**
 * 更新队伍统计信息显示
 */
function updateTeamStats(team) {
    if (!team || !Array.isArray(team)) return;

    const costResult = calculateTeamCost(team);
    const totalCostElement = document.getElementById('team-total-cost');
    if (totalCostElement) {
        const masterUser = window.masterUser || null;
        const costLimit = masterUser ? (masterUser.costMax || 0) : 0;

        if (costLimit > 0) {
            totalCostElement.textContent = `${costResult.totalCost} / ${costLimit}`;
            if (costResult.totalCost > costLimit) {
                totalCostElement.classList.add('cost-exceeded');
                totalCostElement.title = `超出 Cost 上限 ${costResult.totalCost - costLimit} 点`;
            } else {
                totalCostElement.classList.remove('cost-exceeded');
                totalCostElement.title = '';
            }
        } else {
            totalCostElement.textContent = costResult.totalCost;
            totalCostElement.classList.remove('cost-exceeded');
        }
    }

    const bondResult = calculateTeamBondGain(team);
    const bondGainElement = document.getElementById('team-bond-gain');
    if (bondGainElement) {
        bondGainElement.textContent = bondResult.summary.bondGainPercentage;
    }
}

/**
 * 随机生成队伍信息
 */
function generateOptimizedRandomTeam() {
    if (typeof allServants === 'undefined' || !allServants || allServants.length === 0) {
        const btnGenerate = document.getElementById('btn-generate-random');
        if (btnGenerate) {
            const originalText = btnGenerate.innerHTML;
            btnGenerate.disabled = true;
            btnGenerate.innerHTML = '⏳ 数据加载中...';
            btnGenerate.style.backgroundColor = '#6c757d';

            const checkInterval = setInterval(() => {
                if (typeof allServants !== 'undefined' && allServants && allServants.length > 0) {
                    clearInterval(checkInterval);
                    btnGenerate.disabled = false;
                    btnGenerate.innerHTML = originalText;
                    btnGenerate.style.backgroundColor = '';
                    generateOptimizedRandomTeam();
                }
            }, 500);
            return null;
        }
    }

    const isSupportInFrontRow = Math.random() < 0.5;
    const supportIndex = isSupportInFrontRow ? 2 : 3;
    const userOptions = readUserOptions();
    const ownFrontRowPositionsCount = isSupportInFrontRow ? 2 : 3;
    const ownBackRowPositionsCount = isSupportInFrontRow ? 3 : 2;
    const randomBackRowCount = Math.floor(Math.random() * (ownBackRowPositionsCount + 1));
    const totalOwnServantsNeeded = ownFrontRowPositionsCount + randomBackRowCount;
    const filteredServants = filterServantsByUserOptions(allServants, userOptions);
    const shuffledServants = [...filteredServants].sort(() => Math.random() - 0.5);
    const ownServants = shuffledServants.slice(0, totalOwnServantsNeeded);
    const cePool = buildOwnCEPool(userOptions);
    const supportCEPool = buildSupportCEPool(userOptions);
    const selectedSupportCE = [...supportCEPool].sort(() => Math.random() - 0.5)[0];
    const totalCEsNeeded = Math.floor(Math.random() * (totalOwnServantsNeeded + 1));
    const selectedCEs = [...cePool].sort(() => Math.random() - 0.5).slice(0, totalCEsNeeded);

    const team = new Array(6).fill(null);
    const supportCE = selectedSupportCE.type === 'universal' ? {
        id: UNIVERSAL_BOND_CES[selectedSupportCE.universalType].id,
        name: `${UNIVERSAL_BOND_CES[selectedSupportCE.universalType].name}`,
        cost: getBondCECost(null, null),
        universalType: selectedSupportCE.universalType
    } : {
        id: `ce_${selectedSupportCE.trait}`,
        name: `${selectedSupportCE.name}礼装`,
        cost: getBondCECost(null, selectedSupportCE.trait),
        trait: selectedSupportCE.trait
    };
    team[supportIndex] = { servant: { id: 'support', name: '助战从者', cost: 0 }, ce: supportCE, isSupport: true };

    const servantBonusList = ownServants.map(servant => {
        let totalBonus = 0;
        for (const ce of selectedCEs) {
            if (ce.type === 'trait') {
                const cachedList = bondCEFilterCache.get(ce.trait);
                if (cachedList && cachedList.some(cached => cached.id === servant.id)) totalBonus += getBondCEBonusRate(ce.trait);
            } else if (ce.type === 'universal') {
                if (ce.universalType === 'chaldea_lunchtime') totalBonus += 0.1;
                else if (ce.universalType === 'bond_5_ce') totalBonus += 0.05;
            }
        }
        if (selectedSupportCE.type === 'universal' && selectedSupportCE.universalType === 'chaldea_teatime') totalBonus += 0.15;
        else if (selectedSupportCE.type === 'trait') {
            const cachedList = bondCEFilterCache.get(selectedSupportCE.trait);
            if (cachedList && cachedList.some(cached => cached.id === servant.id)) totalBonus += getBondCEBonusRate(selectedSupportCE.trait);
        }
        return { servant, totalBonus };
    });

    servantBonusList.sort((a, b) => b.totalBonus - a.totalBonus);
    const sortedCEs = [...selectedCEs].sort((a, b) => {
        const rateA = a.type === 'universal' ? (a.universalType === 'chaldea_lunchtime' ? 0.1 : 0.05) : getBondCEBonusRate(a.trait);
        const rateB = b.type === 'universal' ? (b.universalType === 'chaldea_lunchtime' ? 0.1 : 0.05) : getBondCEBonusRate(a.trait);
        return rateB - rateA;
    });

    const frontRowPositions = [0, 1, 2].filter(p => p !== supportIndex);
    const backRowPositions = [3, 4, 5].filter(p => p !== supportIndex);
    const assignedServants = [];
    for (let i = 0; i < Math.min(servantBonusList.length, frontRowPositions.length); i++) {
        assignedServants.push({ servant: servantBonusList[i].servant, position: frontRowPositions[i] });
    }
    for (let i = frontRowPositions.length; i < servantBonusList.length && (i - frontRowPositions.length) < backRowPositions.length; i++) {
        assignedServants.push({ servant: servantBonusList[i].servant, position: backRowPositions[i - frontRowPositions.length] });
    }

    let ceIndex = 0;
    assignedServants.forEach(assigned => {
        if (ceIndex < sortedCEs.length) {
            const ce = sortedCEs[ceIndex];
            assigned.ce = ce.type === 'universal' ? {
                id: UNIVERSAL_BOND_CES[ce.universalType].id,
                name: `${UNIVERSAL_BOND_CES[ce.universalType].name}`,
                cost: getBondCECost(null, null),
                universalType: ce.universalType
            } : {
                id: `ce_${ce.trait}`,
                name: `${ce.name}礼装`,
                cost: getBondCECost(null, ce.trait),
                trait: ce.trait
            };
            ceIndex++;
        }
        team[assigned.position] = { servant: assigned.servant, ce: assigned.ce || null, isSupport: false };
    });

    const costResult = calculateTeamCost(team);
    const masterUser = window.masterUser || null;
    const costLimit = masterUser ? (masterUser.costMax || 0) : 0;
    if (costLimit > 0 && costResult.totalCost > costLimit) {
        const currentRetryCount = parseInt(window.generateTeamRetryCount || '0');
        if (currentRetryCount < 3) {
            window.generateTeamRetryCount = currentRetryCount + 1;
            return generateOptimizedRandomTeam();
        }
        window.generateTeamRetryCount = 0;
    } else {
        window.generateTeamRetryCount = 0;
    }

    if (typeof updateTeamDisplay === 'function') updateTeamDisplay(team);
}

/**
 * 计算当前最优牵绊配置
 */
function calculateOptimalBond() {
    if (typeof allServants === 'undefined' || !allServants || allServants.length === 0) {
        const btnCalculate = document.getElementById('btn-calculate-optimal');
        if (btnCalculate) {
            const originalText = btnCalculate.innerHTML;
            btnCalculate.disabled = true;
            btnCalculate.innerHTML = '⏳ 数据加载中...';
            const checkInterval = setInterval(() => {
                if (typeof allServants !== 'undefined' && allServants && allServants.length > 0) {
                    clearInterval(checkInterval);
                    btnCalculate.disabled = false;
                    btnCalculate.innerHTML = originalText;
                    calculateOptimalBond();
                }
            }, 500);
            return null;
        }
    }

    const userOptions = readUserOptions();
    let filteredServants = filterServantsByUserOptions(allServants, userOptions);
    buildServantCostGroupCache(filteredServants);

    const masterUser = window.masterUser || null;
    const costLimit = masterUser ? (masterUser.costMax || 54) : 54;
    const cePool = buildOwnCEPool(userOptions);
    const supportCEPool = buildSupportCEPool(userOptions);
    const btnCalculate = document.getElementById('btn-calculate-optimal');
    const originalText = btnCalculate ? btnCalculate.innerHTML : '';
    if (btnCalculate) {
        btnCalculate.disabled = true;
        btnCalculate.innerHTML = '⚙️ 后台高性能计算中...';
        btnCalculate.style.backgroundColor = '#17a2b8';
    }

    const worker = new Worker('/optimal-bond-worker.js');
    worker.postMessage({
        action: 'calculate',
        payload: {
            costLimit: costLimit,
            supportCEPool: [...supportCEPool], // 发送全量助战礼装池
            servantCostGroupCacheArray: Array.from(servantCostGroupCache.entries()),
            cePool: cePool,
            bondCEMap: BOND_CE_TRAIT_MAP
        }
    });

    worker.onmessage = function (e) {
        if (e.data.status === 'done') {
            const { bestTeamConfig } = e.data.data;
            if (bestTeamConfig) {
                updateTeamDisplay(bestTeamConfig.team);
            } else {
                alert('未能计算出最优牵绊配置，请调整筛选条件后重试');
            }
            if (btnCalculate) {
                btnCalculate.disabled = false;
                btnCalculate.innerHTML = originalText;
                btnCalculate.style.backgroundColor = '';
            }
            worker.terminate();
        } else if (e.data.status === 'error') {
            console.error('Worker 计算出错:', e.data.error, e.data.stack);
            alert('高性能计算过程中发生错误: ' + e.data.error);
            if (btnCalculate) {
                btnCalculate.disabled = false;
                btnCalculate.innerHTML = originalText;
                btnCalculate.style.backgroundColor = '';
            }
            worker.terminate();
        } else if (e.data.status === 'progress') {
            if (btnCalculate) {
                btnCalculate.innerHTML = `⚙️ 计算中 (${e.data.data.count})...`;
            }
        }
    };

    worker.onerror = function (err) {
        console.error('Worker 严重加载错误:', err);
        if (btnCalculate) {
            btnCalculate.disabled = false;
            btnCalculate.innerHTML = originalText;
            btnCalculate.style.backgroundColor = '';
        }
        worker.terminate();
    };
}

/**
 * 初始化特性礼装选择选项
 */
function initTraitCEOptions() {
    if (typeof BOND_CE_TRAIT_MAP === 'undefined' || !BOND_CE_TRAIT_MAP) {
        setTimeout(initTraitCEOptions, 500);
        return;
    }

    const container = document.getElementById('trait-ce-options');
    if (!container) return;

    container.innerHTML = '';
    Object.entries(BOND_CE_TRAIT_MAP).forEach(([traitKey, config]) => {
        const traitName = typeof config === 'object' ? config.name : config;
        const bonusRate = (config.bonusRate || 0.2) * 100;

        const label = document.createElement('label');
        label.className = 'checkbox-label';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = `trait-${traitKey}`;
        checkbox.value = traitKey;
        checkbox.checked = true;

        const text = document.createElement('span');
        text.textContent = `${traitName} (+${bonusRate}%)`;

        label.appendChild(checkbox);
        label.appendChild(text);
        container.appendChild(label);
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initTraitCEOptions);
} else {
    initTraitCEOptions();
}

/**
 * 下列为底层缓存与笛卡尔积计算辅助函数
 */
function generateAllTeamCombinations(costLimit) {
    if (costLimit === undefined || costLimit === null) {
        const masterUser = window.masterUser || null;
        costLimit = masterUser ? (masterUser.costMax || 54) : 54;
    }
    const servantCosts = [16, 12, 7, 4, 3];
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
    return validCombinations;
}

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

const servantCombinationsCache = { 4: null, 5: null };
const ceCombinationsCache = {};
function initCombinationCaches() {
    const servantCosts = [16, 12, 7, 4, 3];
    servantCombinationsCache[4] = getCombinationsWithRepetition(servantCosts, 4);
    servantCombinationsCache[5] = getCombinationsWithRepetition(servantCosts, 5);
    for (let count = 0; count <= 5; count++) {
        const combos = getCECombinations([12, 9], count);
        ceCombinationsCache[`${count}-false`] = combos.filter(combo => !combo.includes(9));
        ceCombinationsCache[`${count}-true`] = combos.filter(combo => combo.includes(9));
    }
}
initCombinationCaches();

function cartesianProduct(...arrays) {
    if (arrays.length === 0) return [[]];
    const [first, ...rest] = arrays;
    if (rest.length === 0) return first.map(item => [item]);
    const restProduct = cartesianProduct(...rest);
    const result = [];
    for (const item of first) {
        for (const combo of restProduct) result.push([item, ...combo]);
    }
    return result;
}
