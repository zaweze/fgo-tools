// 组队牵绊规划功能
// Team Bond Planner - FGO 从者组队牵绊规划工具

import { TEAM_SIZE, OWN_SERVANT_COUNT, UNIVERSAL_BOND_CES, BOND_CE_TRAIT_MAP } from './modules/constants.js?v=4';
import { getBondCECost, getBondCEBonusRate, calculateTeamCost, validateTeam, calculateTeamBondGain, cacheBondCETraits, clearBondCEFilterCache, buildOwnCEPool, buildSupportCEPool, filterServantsByUserOptions, readUserOptions, bondCEFilterCache, servantCostGroupCache, clearServantCostGroupCache, buildServantCostGroupCache } from './modules/bondMath.js?v=4';
import { allServants } from './app.js?v=4';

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
                        html += `<span class="bonus-detail-item">${traitName}: +${(ce.bonus * 100).toFixed(0)}%</span>`;
                    });
                }

                // 显示通用加成礼装
                if (detail.universalCEBonusList && detail.universalCEBonusList.length > 0) {
                    detail.universalCEBonusList.forEach(ce => {
                        const ceName = ce.universalName || '通用加成礼装';
                        html += `<span class="bonus-detail-item">${ceName}: +${(ce.bonus * 100).toFixed(0)}%</span>`;
                    });
                }

                // 显示总加成（考虑前排加成）
                // 正确计算：(1 + 礼装加成) × 前排系数 - 1
                const baseWithBonus = 1 + detail.totalCeBonus;
                const finalBonus = baseWithBonus * detail.frontRowBonus - 1;
                html += `<span class="bonus-total">总加成：+${(finalBonus * 100).toFixed(1)}%</span>`;

                bonusDetails.innerHTML = html;
            } else {
                bonusDetails.innerHTML = '<span style="color: #999;">无加成</span>';
            }
        } else if (bonusDetails) {
            bonusDetails.innerHTML = '<span style="color: #999;">无加成</span>';
        }

        // 更新牵绊加成比率（根据礼装类型计算）
        const bonusRate = slotElement.querySelector('.slot-bonus-rate');
        if (bonusRate && teamMember && teamMember.ce) {
            let rate = 0;
            const ce = teamMember.ce;

            // 通用加成礼装
            if (ce.universalType && UNIVERSAL_BOND_CES[ce.universalType]) {
                const universalCE = UNIVERSAL_BOND_CES[ce.universalType];

                // 迦勒底午茶时光：根据装备位置决定加成
                if (ce.universalType === 'caldel_tea') {
                    rate = isSupport ? (universalCE.supportBonusRate || 0) : (universalCE.ownBonusRate || 0);
                }
                // 其他通用礼装：使用固定加成率或自身加成率
                else {
                    rate = universalCE.bonusRate || universalCE.ownBonusRate || 0;
                }
            }
            // 特性加成礼装
            else if (ce.trait) {
                rate = getBondCEBonusRate(ce.trait);
            }

            bonusRate.textContent = `+${(rate * 100).toFixed(0)}%`;
        } else if (bonusRate) {
            bonusRate.textContent = '+0%';
        }
    }

    // 更新队伍统计信息
    updateTeamStats(team);
}

/**
 * 更新队伍统计信息显示
 * @param {Array} team - 队伍数组
 */
function updateTeamStats(team) {
    if (!team || !Array.isArray(team)) return;

    // 计算总 Cost
    const costResult = calculateTeamCost(team);
    const totalCostElement = document.getElementById('team-total-cost');
    if (totalCostElement) {
        // 获取御主 Cost 上限
        const masterUser = window.masterUser || null;
        const costLimit = masterUser ? (masterUser.costMax || 0) : 0;

        // 显示格式：总 Cost / Cost 上限
        if (costLimit > 0) {
            totalCostElement.textContent = `${costResult.totalCost} / ${costLimit}`;

            // 如果超出上限，添加红色警告样式
            if (costResult.totalCost > costLimit) {
                totalCostElement.classList.add('cost-exceeded');
                totalCostElement.title = `超出 Cost 上限 ${costResult.totalCost - costLimit} 点`;
            } else {
                totalCostElement.classList.remove('cost-exceeded');
                totalCostElement.title = '';
            }
        } else {
            // 没有 Cost 上限时只显示总 Cost
            totalCostElement.textContent = costResult.totalCost;
            totalCostElement.classList.remove('cost-exceeded');
        }
    }

    // 计算牵绊获取量
    const bondResult = calculateTeamBondGain(team);
    const bondGainElement = document.getElementById('team-bond-gain');
    if (bondGainElement) {
        bondGainElement.textContent = bondResult.summary.bondGainPercentage;
    }
}

/**
 * 随机生成优化后的队伍信息
 * 基于牵绊加成最大化策略：
 * 1. 计算每个从者的预期总加成（包括所有己方礼装 + 助战礼装）
 * 2. 按加成从高到低排序，决定前排/后排位置
 * 3. 礼装按加成率从高到低依次分配给己方从者
 * 4. 前排从者享受 1.2 倍加成系数
 */
function generateOptimizedRandomTeam() {
    // 检查 allServants 是否已加载
    if (typeof allServants === 'undefined' || !allServants || allServants.length === 0) {
        console.warn('⚠️ allServants 数据正在加载中，请稍候...');

        // 设置按钮为等待状态
        const btnGenerate = document.getElementById('btn-generate-random');
        if (btnGenerate) {
            const originalText = btnGenerate.innerHTML;
            btnGenerate.disabled = true;
            btnGenerate.innerHTML = '⏳ 数据加载中...';
            btnGenerate.style.backgroundColor = '#6c757d'; // 灰色
            btnGenerate.style.cursor = 'not-allowed';

            // 轮询检查数据是否加载完成
            const checkInterval = setInterval(() => {
                if (typeof allServants !== 'undefined' && allServants && allServants.length > 0) {
                    clearInterval(checkInterval);
                    // 恢复按钮状态
                    btnGenerate.disabled = false;
                    btnGenerate.innerHTML = originalText;
                    btnGenerate.style.backgroundColor = '';
                    btnGenerate.style.cursor = '';

                    console.log('✅ allServants 数据加载完成，开始生成优化队伍...');
                    // 数据加载完成后再次调用
                    generateOptimizedRandomTeam();
                }
            }, 500); // 每 500ms 检查一次

            return null;
        }
    }

    console.log('\n=== 生成随机优化队伍 ===\n');

    // 检查必要的数据是否存在
    if (typeof allServants === 'undefined' || !allServants || allServants.length === 0) {
        console.error('错误：allServants 数据不存在或为空');
        return null;
    }

    if (typeof BOND_CE_TRAIT_MAP === 'undefined' || !BOND_CE_TRAIT_MAP) {
        console.error('错误：BOND_CE_TRAIT_MAP 不存在');
        return null;
    }

    // 1. 固定助战位置为 4 号位（索引 3）
    // 策略说明：助战放后排可让前排 1.2 倍加成留给高价值己方礼装
    const supportIndex = 3;
    console.log(`\n[步骤 1] 助战位置：4 号位（固定后排）`);

    // 2. 读取用户选择的选项（必须在从者选择之前）
    console.log('\n[步骤 2] 读取用户选项...');
    const userOptions = readUserOptions();

    console.log(`  ✓ 己方选项：`, userOptions);
    console.log(`    - 迦勒底午餐时光：${userOptions.ownLunch ? '✓ 启用' : '✗ 禁用'}`);
    console.log(`    - 牵绊 5% 通用加成：${userOptions.ownBond5 ? `✓ 启用 (最多${userOptions.ownBond5Max}张)` : '✗ 禁用'}`);
    console.log(`    - 助战午茶时光：${userOptions.supportTea ? '✓ 启用' : '✗ 禁用'}`);
    console.log(`    - 已拥有从者：${userOptions.servantOwned ? '✓ 只选已拥有' : '✗ 不限'}`);
    console.log(`    - 牵绊可升级：${userOptions.servantUpgradable ? '✓ 只选可升级' : '✗ 不限'}`);

    // 3. 随机选择从者：前排 3 个必选，后排随机 0-2 个
    console.log('\n[步骤 3] 选择从者...');

    // 前排 3 个己方从者
    const ownFrontRowCount = 3;

    // 后排 3 个位置可选（0-2 个从者，因为 4 号位是助战）
    const randomBackRowCount = Math.floor(Math.random() * 3);

    // 总共需要的己方从者数量
    const totalOwnServantsNeeded = ownFrontRowCount + randomBackRowCount;

    console.log(`  前排需要 ${ownFrontRowCount} 个己方从者`);
    console.log(`  后排随机选择 ${randomBackRowCount} 个己方从者（5-6 号位）`);
    console.log(`  总共需要 ${totalOwnServantsNeeded} 个己方从者`);

    // 根据用户选项筛选从者池
    console.log('\n  [应用从者筛选条件...]');
    let filteredServants = filterServantsByUserOptions(allServants, userOptions);
    console.log(`  ✓ 最终可用从者池：${filteredServants.length}个`);

    // 随机选择指定数量的己方从者
    const shuffledServants = [...filteredServants].sort(() => Math.random() - 0.5);
    const ownServants = shuffledServants.slice(0, totalOwnServantsNeeded);

    ownServants.forEach((servant, i) => {
        console.log(`  ${i + 1}. ${servant.name} (ID: ${servant.id}, Cost: ${servant.cost})`);
    });

    // 4. 构建礼装池（包含通用加成礼装和特性加成礼装）- 根据用户选择
    console.log('\n[步骤 4] 构建礼装池...');
    const cePool = buildOwnCEPool(userOptions);

    // 5. 构建助战礼装池并随机抽取 1 张
    console.log('\n[步骤 5] 抽取助战礼装...');
    const supportCEPool = buildSupportCEPool(userOptions);

    // 从助战池子中随机抽取 1 张
    const shuffledSupportCEPool = [...supportCEPool].sort(() => Math.random() - 0.5);
    const selectedSupportCE = shuffledSupportCEPool[0];

    console.log(`\n  抽取到的助战礼装：${selectedSupportCE.name}`);

    // 6. 根据从者数量随机抽取对应数量的己方礼装
    console.log('\n[步骤 6] 抽取己方礼装...');

    // 随机抽取 0 到 totalOwnServantsNeeded 之间的数作为礼装数量
    const totalCEsNeeded = Math.floor(Math.random() * (totalOwnServantsNeeded + 1));
    console.log(`  ${totalOwnServantsNeeded} 个己方从者中，随机抽取 ${totalCEsNeeded} 张礼装`);

    // 从礼装池中抽取对应数量的礼装
    const shuffledCEPool = [...cePool].sort(() => Math.random() - 0.5);
    const selectedCEs = shuffledCEPool.slice(0, totalCEsNeeded);

    console.log(`\n[步骤 6] 抽取到的 ${totalCEsNeeded} 张己方礼装：`);
    selectedCEs.forEach((ce, i) => {
        console.log(`  ${i + 1}. ${ce.name} (${ce.type === 'universal' ? '通用' : '特性'})`);
    });

    // 7. 智能分配礼装和从者顺序（牵绊加成最大化策略）
    console.log('\n[步骤 7] 智能分配礼装和从者顺序...');

    // 创建 6 个位置的数组
    const team = new Array(6).fill(null);

    // 7.1 放置助战位置（固定 4 号位）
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
    team[supportIndex] = {
        servant: {id: 'support', name: '助战从者', cost: 0},
        ce: supportCE,
        isSupport: true
    };
    console.log(`  4 号位：助战从者 + ${supportCE.name}【助战】`);

    // 7.2 计算每个己方从者的预期总加成（包括所有己方礼装 + 助战礼装）
    console.log('  计算每个从者的预期加成...');
    const servantBonusList = ownServants.map(servant => {
        let totalBonus = 0;

        // 检查所有己方礼装
        for (const ce of selectedCEs) {
            if (ce.type === 'trait') {
                // 特性礼装：检查是否符合
                const cachedList = bondCEFilterCache.get(ce.trait);
                const isMatch = cachedList && cachedList.some(cached => cached.id === servant.id);
                if (isMatch) {
                    totalBonus += getBondCEBonusRate(ce.trait);
                }
            } else if (ce.type === 'universal') {
                // 通用礼装：所有人都能享受加成
                if (ce.universalType === 'caldel_lunch') {
                    totalBonus += 0.1; // 午餐时光 10%
                } else if (ce.universalType === 'bond_5_ce') {
                    totalBonus += 0.05; // 牵绊 5% 通用加成礼装 5%
                }
                // 注意：如果己方池有午茶时光，也是 5%
            }
        }

        // 检查助战礼装的全队加成
        if (selectedSupportCE.type === 'universal' && selectedSupportCE.universalType === 'caldel_tea') {
            totalBonus += 0.15; // 助战午茶时光 15% 全队
        } else if (selectedSupportCE.type === 'trait') {
            const cachedList = bondCEFilterCache.get(selectedSupportCE.trait);
            const isMatch = cachedList && cachedList.some(cached => cached.id === servant.id);
            if (isMatch) {
                totalBonus += getBondCEBonusRate(selectedSupportCE.trait);
            }
        }

        return {servant, totalBonus};
    });

    // 7.3 按总加成从高到低排序，决定前排/后排位置
    servantBonusList.sort((a, b) => b.totalBonus - a.totalBonus);

    console.log('  从者按加成排序：');
    servantBonusList.forEach(({servant, totalBonus}) => {
        console.log(`    ${servant.name}: ${(totalBonus * 100).toFixed(1)}%`);
    });

    // 7.4 将礼装按加成率从高到低排序
    const sortedCEs = [...selectedCEs].sort((a, b) => {
        const rateA = a.type === 'universal' ?
            (a.universalType === 'caldel_lunch' ? 0.1 : 0.05) :
            getBondCEBonusRate(a.trait);
        const rateB = b.type === 'universal' ?
            (b.universalType === 'caldel_lunch' ? 0.1 : 0.05) :
            getBondCEBonusRate(b.trait);
        return rateB - rateA; // 从高到低
    });

    console.log(`  礼装已按加成排序：${sortedCEs.map(ce => ce.name).join(' > ')}`);

    // 7.5 分配从者到前排/后排位置
    const frontRowPositions = [0, 1, 2]; // 前排 3 个位置
    // 后排可选位置：4 号位是助战，所以后排只能放 5、6 号位（索引 4、5）- 紧凑靠前
    const backRowPositions = [4, 5]; // 对应实际的 5 号位和 6 号位

    const assignedServants = [];

    // 优先前排：按加成从高到低放满前排
    for (let i = 0; i < Math.min(servantBonusList.length, frontRowPositions.length); i++) {
        const {servant, totalBonus} = servantBonusList[i];
        assignedServants.push({
            servant,
            position: frontRowPositions[i],
            isFrontRow: true,
            totalBonus
        });
        console.log(`  前排${frontRowPositions[i] + 1}号位：${servant.name} (预期加成：${(totalBonus * 1.2 * 100).toFixed(1)}%)`);
    }

    // 剩余从者放后排（紧凑靠前：优先 5 号位，然后 6 号位）
    for (let i = frontRowPositions.length; i < servantBonusList.length && (i - frontRowPositions.length) < backRowPositions.length; i++) {
        const {servant, totalBonus} = servantBonusList[i];
        const backRowIndex = i - frontRowPositions.length;
        assignedServants.push({
            servant,
            position: backRowPositions[backRowIndex],
            isFrontRow: false,
            totalBonus
        });
        console.log(`  后排${backRowPositions[backRowIndex] + 1}号位：${servant.name} (预期加成：${(totalBonus * 100).toFixed(1)}%)`);
    }

    // 7.6 按礼装加成从高到低依次分配给己方从者（仅影响视觉归属）
    const ownServantPositions = assignedServants.filter(a => !a.isFrontRow || a.position !== supportIndex);
    let ceIndex = 0;

    for (const assigned of ownServantPositions) {
        if (ceIndex >= sortedCEs.length) break;

        const ce = sortedCEs[ceIndex];
        let ceObj = null;

        if (ce.type === 'universal') {
            ceObj = {
                id: UNIVERSAL_BOND_CES[ce.universalType].id,
                name: `${UNIVERSAL_BOND_CES[ce.universalType].name}`,
                cost: getBondCECost(null, null),
                universalType: ce.universalType
            };
        } else {
            ceObj = {
                id: `ce_${ce.trait}`,
                name: `${ce.name}礼装`,
                cost: getBondCECost(null, ce.trait),
                trait: ce.trait
            };
        }

        assigned.ce = ceObj;
        ceIndex++;
    }

    // 6.7 将分配好的从者和礼装填入队伍数组
    assignedServants.forEach(({servant, ce, position}) => {
        team[position] = {
            servant: servant,
            ce: ce || null,
            isSupport: false
        };
    });

    // 7. 计算队伍 Cost
    console.log('\n[步骤 7] 计算队伍 Cost...');
    const costResult = calculateTeamCost(team);

    console.log('\n=== Cost 计算结果 ===');
    console.log(`从者总 Cost: ${costResult.summary.totalServantCost}`);
    console.log(`礼装总 Cost: ${costResult.summary.totalCECost}`);
    console.log(`队伍总 Cost: ${costResult.totalCost}`);

    // 检查是否超出 Cost 限制
    const masterUser = window.masterUser || null;
    const costLimit = masterUser ? (masterUser.costMax || 0) : 0;

    if (costLimit > 0 && costResult.totalCost > costLimit) {
        const exceededAmount = costResult.totalCost - costLimit;
        console.warn(`\n⚠️ 警告：队伍总 Cost (${costResult.totalCost}) 超出上限 (${costLimit})，超出 ${exceededAmount} 点`);

        // 检查重试次数
        const currentRetryCount = parseInt(window.generateTeamRetryCount || '0');

        if (currentRetryCount < 3) {
            // 增加重试计数
            window.generateTeamRetryCount = currentRetryCount + 1;
            console.log(`🔄 正在尝试重新生成队伍... (第 ${currentRetryCount + 1}/3 次)`);
            console.log('---\n');

            // 递归调用重新生成
            return generateOptimizedRandomTeam();
        } else {
            // 超过最大重试次数
            console.error(`❌ 已重试 3 次，仍然超出 Cost 限制。请手动调整从者或礼装配置。`);
            alert(`⚠️ 警告：生成的队伍超出 Cost 限制！

队伍总 Cost: ${costResult.totalCost}
Cost 上限：${costLimit}
超出：${exceededAmount} 点

已尝试重新生成 3 次，请手动调整配置。`);
            // 清除重试计数
            window.generateTeamRetryCount = 0;
        }
    } else {
        // Cost 未超限，清除重试计数
        window.generateTeamRetryCount = 0;

        if (costLimit > 0) {
            console.log(`✅ Cost 符合要求：${costResult.totalCost} / ${costLimit}`);
        }
    }

    // 8. 计算牵绊加成
    console.log('\n[步骤 8] 计算牵绊加成...');
    const bondResult = calculateTeamBondGain(team);

    console.log(`礼装加成总和：${(bondResult.summary.totalCEBonus * 100).toFixed(1)}%`);
    console.log(`总牵绊获取量：${bondResult.summary.bondGainPercentage}`);

    // 9. 输出每个从者的牵绊加成详情
    console.log('\n=== 从者牵绊加成详情 ===');
    bondResult.details.forEach(detail => {
        const marker = detail.isSupport ? ' [助战]' : '';
        console.log(`\n位置${detail.index}: ${detail.servantName}${marker}`);

        if (detail.isSupport) {
            console.log('  └─ 助战从者，不计入牵绊获取');
        } else if (detail.ceBonusList.length === 0) {
            console.log('  └─ 无牵绊加成');
        } else {
            console.log(`  ├─ 受到 ${detail.ceBonusList.length} 张礼装加成`);
            console.log(`  ├─ 总加成：${(detail.totalCeBonus * 100).toFixed(1)}%`);
            console.log('  └─ 礼装详情:');

            detail.ceBonusList.forEach((ce, idx) => {
                let traitName;
                if (ce.isUniversal) {
                    // 通用加成礼装使用 universalName
                    traitName = ce.universalName || '通用加成礼装';
                } else {
                    // 特性加成礼装从 BOND_CE_TRAIT_MAP 获取
                    const config = BOND_CE_TRAIT_MAP[ce.trait];
                    traitName = (typeof config === 'object' ? config.name : config) || ce.trait;
                }
                const isLast = idx === detail.ceBonusList.length - 1;
                const prefix = isLast ? '    └─' : '    ├─';
                console.log(`${prefix} 第${ce.ceIndex}张礼装 [${traitName}]：+${(ce.bonus * 100).toFixed(0)}%`);
            });
        }
    });

    console.log('\n=== 队伍生成完成 ===\n');

    // 更新组队面板显示
    if (typeof updateTeamDisplay === 'function') {
        updateTeamDisplay(team);
        console.log('组队面板已更新');
    }

    return {
        team: team,
        costResult: costResult,
        bondResult: bondResult
    };
}

/**
 * 计算当前最优牵绊配置
 * 根据当前已选择的从者和礼装，计算最优的排列组合
 */
function calculateOptimalBond() {
    // 检查 allServants 是否已加载
    if (typeof allServants === 'undefined' || !allServants || allServants.length === 0) {
        console.warn('⚠️ allServants 数据正在加载中，请稍候...');

        // 设置按钮为等待状态
        const btnCalculate = document.getElementById('btn-calculate-optimal');
        if (btnCalculate) {
            const originalText = btnCalculate.innerHTML;
            btnCalculate.disabled = true;
            btnCalculate.innerHTML = '⏳ 数据加载中...';
            btnCalculate.style.backgroundColor = '#6c757d'; // 灰色
            btnCalculate.style.cursor = 'not-allowed';

            // 轮询检查数据是否加载完成
            const checkInterval = setInterval(() => {
                if (typeof allServants !== 'undefined' && allServants && allServants.length > 0) {
                    clearInterval(checkInterval);
                    // 恢复按钮状态
                    btnCalculate.disabled = false;
                    btnCalculate.innerHTML = originalText;
                    btnCalculate.style.backgroundColor = '';
                    btnCalculate.style.cursor = '';

                    console.log('✅ allServants 数据加载完成，开始计算最优牵绊...');
                    // 数据加载完成后再次调用
                    calculateOptimalBond();
                }
            }, 500); // 每 500ms 检查一次

            return null;
        }
    }

    console.log('\n=== 计算当前最优牵绊 ===\n');

    // 读取用户选择的选项（与 generateOptimizedRandomTeam 一致）
    console.log('[步骤 1] 读取用户选项...');
    const userOptions = readUserOptions();

    console.log(`  ✓ 从者筛选选项：`, userOptions);
    console.log(`    - 已拥有从者：${userOptions.servantOwned ? '✓ 只选已拥有' : '✗ 不限'}`);
    console.log(`    - 牵绊可升级：${userOptions.servantUpgradable ? '✓ 只选可升级' : '✗ 不限'}`);

    // 根据用户选项筛选从者池
    console.log('\n  [应用从者筛选条件...]');
    let filteredServants = filterServantsByUserOptions(allServants, userOptions);
    console.log(`  ✓ 最终可用从者池：${filteredServants.length}个`);

    // 根据筛选后的从者构建 cost 分组缓存
    console.log('\n[步骤 2] 构建按 cost 分组的从者列表缓存 ===');
    buildServantCostGroupCache(filteredServants);

    console.log('=== 从者 cost 分组缓存构建完成 ===\n');

    // 步骤 3: 获取御主 Cost 上限
    console.log('[步骤 3] 读取 Cost 上限配置...');
    const masterUser = window.masterUser || null;
    const costLimit = masterUser ? (masterUser.costMax || 54) : 54;
    console.log(`  ✓ Cost 上限：${costLimit}`);

    // 步骤 4: 构建礼装池（与 generateOptimizedRandomTeam 一致）
    console.log('\n[步骤 4] 构建礼装池...');
    const cePool = buildOwnCEPool(userOptions);

    // 构建助战礼装池并随机抽取 1 张
    console.log('\n[步骤 5] 抽取助战礼装...');
    const supportCEPool = buildSupportCEPool(userOptions);
    const shuffledSupportCEPool = [...supportCEPool].sort(() => Math.random() - 0.5);
    const selectedSupportCE = shuffledSupportCEPool[0];
    console.log(`  ✓ 抽取到的助战礼装：${selectedSupportCE.name}`);

    // 步骤 5 & 6: 将队伍组合及牵绊加成分配交给 Worker
    console.log('[步骤 5 & 6] 计算交由 Web Worker 后台运行...');
    
    // 设置按钮为计算状态
    const btnCalculate = document.getElementById('btn-calculate-optimal');
    const originalText = btnCalculate ? btnCalculate.innerHTML : '';
    if (btnCalculate) {
        btnCalculate.disabled = true;
        btnCalculate.innerHTML = '⚙️ 后台高性能计算中...请稍候';
        btnCalculate.style.backgroundColor = '#17a2b8'; // info 颜色
    }

    // 初始化 Worker
    const worker = new Worker('/optimal-bond-worker.js');
    
    worker.postMessage({
        action: 'calculate',
        payload: {
            costLimit: costLimit,
            selectedSupportCE: selectedSupportCE,
            // 组装 Array，方便传给 Worker 解析 (Map 传递有限制)
            servantCostGroupCacheArray: Array.from(servantCostGroupCache.entries()),
            cePool: cePool,
            bondCEMap: BOND_CE_TRAIT_MAP
        }
    });

    worker.onmessage = function(e) {
        if (e.data.status === 'progress') {
            console.log(`  ...正在评估组合... [${e.data.data.count}]`);
        } else if (e.data.status === 'done') {
            const { bestTeamConfig, bestBondGain, evaluationCount } = e.data.data;
            
            console.log(`\n=== 最优牵绊计算完成 ===`);
            console.log(`  ✓ 评估组合数：${evaluationCount}`);
            console.log(`  ✓ 最大牵绊加成：${(bestBondGain * 100).toFixed(1)}%`);
        
            if (bestTeamConfig) {
                console.log(`  ✓ 最优配置：生成 ${bestTeamConfig.servants.length}名从者 + ${bestTeamConfig.ces.length}张礼装`);
                
                // 将 Worker 中的计算结果重建渲染
                // 为了兼容之前的数据结构，在返回主线程后，补算一遍展示信息
                const finalBondResult = calculateTeamBondGain(bestTeamConfig.team);
                const finalCostResult = calculateTeamCost(bestTeamConfig.team);
                bestTeamConfig.bondResult = finalBondResult;
        
                if (typeof updateTeamDisplay === 'function') {
                    updateTeamDisplay(bestTeamConfig.team);
                    console.log('\n  ✓ 组队面板已更新为最优配置');
                }
            } else {
                console.warn('  ⚠️ 未找到合适的队伍配置');
                alert('未能计算出最优牵绊配置，请调整筛选条件后重试');
            }
            
            // 恢复按钮状态
            if (btnCalculate) {
                btnCalculate.disabled = false;
                btnCalculate.innerHTML = originalText;
                btnCalculate.style.backgroundColor = '';
            }
            
            worker.terminate();
        }
    };
    
    worker.onerror = function(err) {
        console.error('Web Worker 计算出错:', err);
        alert('后台计算出错，请查看控制台日志或刷新重试。');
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
 * 动态生成所有特性礼装的复选框
 */
function initTraitCEOptions() {
    // 等待 BOND_CE_TRAIT_MAP 加载完成
    if (typeof BOND_CE_TRAIT_MAP === 'undefined' || !BOND_CE_TRAIT_MAP) {
        console.warn('⚠️ BOND_CE_TRAIT_MAP 未加载，稍后重试...');
        setTimeout(initTraitCEOptions, 500);
        return;
    }

    const container = document.getElementById('trait-ce-options');
    if (!container) {
        console.warn('⚠️ 特性礼装容器未找到');
        return;
    }

    console.log('开始初始化特性礼装选项...');

    // 清空容器
    container.innerHTML = '';

    // 遍历 BOND_CE_TRAIT_MAP 生成复选框
    Object.entries(BOND_CE_TRAIT_MAP).forEach(([traitKey, config]) => {
        const traitName = typeof config === 'object' ? config.name : config;
        const bonusRate = (config.bonusRate || 0.2) * 100;

        const label = document.createElement('label');
        label.className = 'checkbox-label';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = `trait-${traitKey}`;
        checkbox.value = traitKey;
        checkbox.checked = true; // 默认全选

        const text = document.createElement('span');
        text.textContent = `${traitName} (+${bonusRate}%)`;

        label.appendChild(checkbox);
        label.appendChild(text);
        container.appendChild(label);
    });

    console.log(`✅ 已初始化 ${Object.keys(BOND_CE_TRAIT_MAP).length} 个特性礼装选项`);
}

// 页面加载完成后初始化特性礼装选项
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initTraitCEOptions);
} else {
    // DOM 已加载完成，立即执行
    initTraitCEOptions();
}

/**
 * 生成所有符合条件的队伍组合（优化版：直接生成最优组合）
 * @param {number} costLimit - Cost 上限（可选，默认从 window.masterUser 获取）
 * @returns {Array} 所有符合条件的队伍组合
 */
function generateAllTeamCombinations(costLimit) {
    // 如果没有传入 costLimit，则从 window.masterUser 获取
    if (costLimit === undefined || costLimit === null) {
        const masterUser = window.masterUser || null;
        costLimit = masterUser ? (masterUser.costMax || 54) : 54;
    }

    // 从者 cost 值（5 种）
    const servantCosts = [16, 12, 7, 4, 3];

    // 礼装 cost 值（2 种）
    const ceCosts = [12, 9];

    const validCombinations = [];

    // 枚举 4-5 位从者
    for (let servantCount = 4; servantCount <= 5; servantCount++) {
        // 直接从缓存获取预生成的从者组合
        const servantCombinations = servantCombinationsCache[servantCount];

        // 对每个从者组合，添加礼装
        for (const servantCombo of servantCombinations) {
            const servantTotalCost = servantCombo.reduce((a, b) => a + b, 0);

            // 提前剪枝：如果从者总 cost 已经超过上限，跳过
            if (servantTotalCost > costLimit) {
                continue;
            }

            // 计算最大可放置的礼装数量
            const maxCECount = Math.min(servantCount, Math.floor((costLimit - servantTotalCost) / 9));

            // 枚举礼装数量（0 到 maxCECount）
            for (let ceCount = 0; ceCount <= maxCECount; ceCount++) {
                // 根据是否已有 cost9 来决定使用哪个缓存
                // 这里需要遍历两种情况：没有 cost9 和有 cost9
                const has9Options = [false, true];

                for (const has9 of has9Options) {
                    const cacheKey = `${ceCount}-${has9}`;
                    const ceCombinations = ceCombinationsCache[cacheKey] || [];

                    // 如果没有对应的缓存数据，跳过
                    if (!ceCombinations || ceCombinations.length === 0) {
                        continue;
                    }

                    for (const ceCombo of ceCombinations) {
                        const ceTotalCost = ceCombo.reduce((a, b) => a + b, 0);
                        const totalCost = servantTotalCost + ceTotalCost;
                        const remainingCost = costLimit - totalCost;

                        // 检查是否超过 cost 上限
                        if (totalCost <= costLimit) {
                            // 检查是否是最优组合（无法再放入更多从者或礼装）
                            let isOptimal = true;

                            // 条件 1: 从者未满且还能放入从者（最小 cost 为 3）
                            if (servantCount < 5 && remainingCost >= 3) {
                                isOptimal = false;
                            }

                            // 条件 2: 礼装数小于从者数且还能放入礼装
                            // 注意：当前循环的 has9 已经告诉我们这个组合是否有 cost9
                            if (isOptimal && ceCount < servantCount) {
                                // 如果还没有 cost9 礼装，检查能否放入 cost9
                                if (!has9 && remainingCost >= 9) {
                                    isOptimal = false;
                                }
                                // 如果已经有 cost9 礼装，检查能否放入 cost12
                                else if (has9 && remainingCost >= 12) {
                                    isOptimal = false;
                                }
                            }

                            // 只保留最优组合
                            if (isOptimal) {
                                validCombinations.push({
                                    servantCount: servantCount,
                                    servantCosts: [...servantCombo].sort((a, b) => b - a),
                                    ceCount: ceCount,
                                    ceCosts: [...ceCombo].sort((a, b) => b - a),
                                    totalCost: totalCost,
                                    remainingCost: remainingCost
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    console.log(`\n=== 队伍组合统计（Cost 上限 ${costLimit}） ===`);
    console.log(`总组合数：${validCombinations.length}`);

    // 按剩余 cost 排序
    validCombinations.sort((a, b) => a.remainingCost - b.remainingCost);

    return validCombinations;
}

/**
 * 生成可重复的组合
 * @param {Array} values - 可选值数组
 * @param {number} count - 选择数量
 * @returns {Array} 所有组合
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
            backtrack(current, i); // 可以重复选择
            current.pop();
        }
    }

    backtrack([], 0);
    return results;
}

/**
 * 生成礼装组合（cost9 最多 1 次）
 * @param {Array} costs - 礼装 cost 值 [12, 9]
 * @param {number} count - 礼装数量
 * @returns {Array} 所有符合条件的礼装组合
 */
function getCECombinations(costs, count) {
    if (count === 0) return [[]];

    const results = [];
    const [cost12, cost9] = costs;

    // 枚举 cost9 的数量（0 或 1）
    for (let count9 = 0; count9 <= Math.min(1, count); count9++) {
        const count12 = count - count9;
        const combo = [];

        // 添加 cost12 的礼装
        for (let i = 0; i < count12; i++) {
            combo.push(cost12);
        }

        // 添加 cost9 的礼装
        for (let i = 0; i < count9; i++) {
            combo.push(cost9);
        }

        results.push(combo);
    }

    return results;
}

// 预生成并缓存组合数据
const servantCombinationsCache = {
    4: null,  // 4 位从者的所有组合
    5: null   // 5 位从者的所有组合
};

const ceCombinationsCache = {};

// key 格式："count-has9"，例如 "3-true" 表示 3 张礼装且有 cost9

// 缓存队伍组合结果
let cachedTeamCombinations = null;

/**
 * 初始化预生成组合数据
 */
function initCombinationCaches() {
    const servantCosts = [16, 12, 7, 4, 3];

    // 预生成 4 位和 5 位从者的所有组合
    servantCombinationsCache[4] = getCombinationsWithRepetition(servantCosts, 4);
    servantCombinationsCache[5] = getCombinationsWithRepetition(servantCosts, 5);

    // 预生成 0-5 张礼装的所有组合（按数量和是否有 cost9 分类）
    for (let count = 0; count <= 5; count++) {
        const combos = getCECombinations([12, 9], count);
        ceCombinationsCache[`${count}-false`] = combos.filter(combo => {
            // 筛选没有 cost9 的组合
            return !combo.includes(9);
        });
        ceCombinationsCache[`${count}-true`] = combos.filter(combo => {
            // 筛选有 cost9 的组合
            return combo.includes(9);
        });
    }
}

// 立即执行初始化
initCombinationCaches();

/**
 * 计算多个数组的笛卡尔积
 * @param {...Array} arrays - 多个输入数组
 * @returns {Array} 所有可能的排列组合
 */
function cartesianProduct(...arrays) {
    if (arrays.length === 0) return [[]];

    const [first, ...rest] = arrays;

    if (rest.length === 0) {
        return first.map(item => [item]);
    }

    const restProduct = cartesianProduct(...rest);
    const result = [];

    for (const item of first) {
        for (const combo of restProduct) {
            result.push([item, ...combo]);
        }
    }

    return result;
}

// 导出公共 API（如果需要）
