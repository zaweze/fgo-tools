// 组队牵绊规划功能
// Team Bond Planner - FGO 从者组队牵绊规划工具

import { TEAM_SIZE, OWN_SERVANT_COUNT, UNIVERSAL_BOND_CES, BOND_CE_TRAIT_MAP } from './modules/constants.js';
import { getBondCECost, getBondCEBonusRate, calculateTeamCost, validateTeam, calculateTeamBondGain, cacheBondCETraits, clearBondCEFilterCache, buildOwnCEPool, buildSupportCEPool, filterServantsByUserOptions, readUserOptions, bondCEFilterCache, servantCostGroupCache, clearServantCostGroupCache, buildServantCostGroupCache } from './modules/bondMath.js';
import { getBondOpenCap, isBondPendingOpen } from './modules/utils.js';
// 移除对 './app.js' 的直接导入以防止模块被浏览器二次实例化导致两套隔离状态副本的 Bug
// 使用 Proxy 动态代理到共享的全局 window.allServants
const allServants = new Proxy([], {
    get(target, prop) {
        const actualArr = window.allServants || [];
        const value = actualArr[prop];
        if (typeof value === 'function') {
            return value.bind(actualArr);
        }
        return value;
    }
});

window.generateOptimizedRandomTeam = generateOptimizedRandomTeam;
window.calculateOptimalBond = calculateOptimalBond;

// 状态管理：当前组队牵绊规划器模式 ('normal' 或 'grand')
let currentTeamMode = 'normal';
window.currentTeamMode = currentTeamMode;

// 状态管理：当前冠位戴冠战选中的职阶，初始状态默认选择第一个 ('saber')
let currentGrandClass = 'saber';
window.currentGrandClass = currentGrandClass;

// 戴冠战职阶分组映射：ExtraⅠ / ExtraⅡ 包含多个职阶
const GRAND_CLASS_GROUPS = {
    extra1: ['ruler', 'avenger', 'moonCancer', 'shielder'],
    extra2: ['alterEgo', 'foreigner', 'pretender', 'beast']
};

// 职阶显示名称映射
const GRAND_CLASS_NAMES = {
    saber: 'Saber', archer: 'Archer', lancer: 'Lancer', rider: 'Rider',
    caster: 'Caster', assassin: 'Assassin', berserker: 'Berserker',
    extra1: 'ExtraⅠ', extra2: 'ExtraⅡ'
};

/**
 * 判断从者职阶是否匹配当前戴冠战所选职阶（支持 ExtraⅠ/ExtraⅡ 多职阶分组）
 * 特殊规则：'beast' 采用包含匹配，职阶名中含有 beast 均算匹配
 */
function matchGrandClass(className) {
    const group = GRAND_CLASS_GROUPS[currentGrandClass];
    if (group) {
        return group.some(g => g === 'beast' ? className.toLowerCase().includes('beast') : className === g);
    }
    return className === currentGrandClass;
}

console.log('Team Bond Planner loaded');

// ==================== 组队面板显示相关函数 ====================

// 状态管理：当前组队面板的数据缓存
let currentTeamData = null;

/**
 * 更新组队面板显示
 * @param {Array} team - 队伍数组，每个元素结构：{ servant: {...}, ce: {...}, isSupport: boolean }
 */
function updateTeamDisplay(team) {
    if (!team || !Array.isArray(team)) {
        console.warn('updateTeamDisplay: 无效的队伍数据');
        return;
    }
    currentTeamData = team;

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
                let svtName = teamMember.servant.name || `从者${i + 1}`;
                servantPlaceholder.textContent = svtName;
                servantPlaceholder.style.setProperty('display', 'flex', 'important');
                servantPlaceholder.style.color = ''; // 使用默认颜色

                // 新增：在名称下方渲染“冠位从者”标识
                let grandBadge = slotServant.querySelector('.grand-badge');
                const isGrand = teamMember.servant.isGrandSvt === true || teamMember.servant.isGrandSvt === 'true' || teamMember.servant.isGrandSvt === 1 || teamMember.servant.isGrandSvt === '1';
                
                if (isGrand) {
                    if (!grandBadge) {
                        grandBadge = document.createElement('div');
                        grandBadge.className = 'grand-badge';
                        grandBadge.textContent = '冠位从者';
                        slotServant.appendChild(grandBadge);
                    }
                    grandBadge.style.display = 'block';
                } else {
                    if (grandBadge) {
                        grandBadge.style.display = 'none';
                    }
                }

                // 新增：在右上角渲染“标记升满”或“撤销”动作按钮
                let plannerMarkBtn = slotServant.querySelector('.planner-mark-btn');
                const bondGrowth = teamMember.servant.bondGrowth || [];
                const friendshipRank = teamMember.servant.friendshipRank || 0;
                const bondOpenCap = getBondOpenCap(teamMember.servant);
                const isUpgradable = !teamMember.isSupport && bondGrowth.length > 0 && friendshipRank < bondGrowth.length && !isBondPendingOpen(teamMember.servant);

                if (isUpgradable || teamMember.servant.isMarkedUpgrade) {
                    if (!plannerMarkBtn) {
                        plannerMarkBtn = document.createElement('button');
                        plannerMarkBtn.className = 'planner-mark-btn';
                        slotServant.appendChild(plannerMarkBtn);
                    }
                    plannerMarkBtn.style.display = 'block';
                    plannerMarkBtn.disabled = false;

                    if (teamMember.servant.isMarkedUpgrade) {
                        plannerMarkBtn.textContent = '撤销';
                        plannerMarkBtn.className = 'planner-mark-btn cancel-mark';
                        plannerMarkBtn.dataset.action = 'cancel';
                    } else {
                        plannerMarkBtn.textContent = '标记升满';
                        plannerMarkBtn.className = 'planner-mark-btn mark-full';
                        plannerMarkBtn.dataset.action = 'mark';
                        const targetRank = Math.min(bondOpenCap, friendshipRank < 10 ? 10 : friendshipRank + 1);
                        const targetExp = bondGrowth[targetRank - 1] || 0;
                        plannerMarkBtn.dataset.nextRank = targetRank;
                        plannerMarkBtn.dataset.nextExp = targetExp;
                    }
                    plannerMarkBtn.dataset.svtId = teamMember.servant.id;
                } else {
                    if (plannerMarkBtn) {
                        plannerMarkBtn.style.display = 'none';
                    }
                }
            } else {
                // 没有从者（空位），显示占位符 - 灰色背景
                servantPlaceholder.textContent = '未设置';
                servantPlaceholder.style.setProperty('display', 'flex', 'important');
                servantPlaceholder.style.color = '#999'; // 灰色文字
                slotServant.style.backgroundImage = 'none';
                slotServant.style.backgroundColor = '#666'; // 深灰色背景
                slotServant.removeAttribute('data-no-image'); // 清除问号标记
                
                // 清除可能存在的冠位从者标识
                const grandBadge = slotServant.querySelector('.grand-badge');
                if (grandBadge) grandBadge.remove();

                // 清除可能存在的规划器标记动作按钮
                const plannerMarkBtn = slotServant.querySelector('.planner-mark-btn');
                if (plannerMarkBtn) plannerMarkBtn.remove();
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

        // 更新概念礼装区域 (仅展示主礼装)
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

        // 新增：渲染额外无 Cost 礼装槽 (单独的分栏卡框展示)
        let ceExtraElement = slotElement.querySelector('.slot-ce-extra');
        if (teamMember && teamMember.extraCE) {
            if (!ceExtraElement) {
                ceExtraElement = document.createElement('div');
                ceExtraElement.className = 'slot-ce slot-ce-extra';
                ceExtraElement.style.marginTop = '4px';
                ceExtraElement.innerHTML = `
                    <div class="slot-placeholder">未设置</div>
                    <div class="slot-cost">0</div>
                    <div class="slot-bonus-rate">0%</div>
                `;
                // 插入在常规的 slot-ce 元素后面
                const regularCE = slotElement.querySelector('.slot-ce');
                if (regularCE) {
                    regularCE.after(ceExtraElement);
                } else {
                    slotElement.appendChild(ceExtraElement);
                }
            }
            
            // 填充内容
            const extraCePlaceholder = ceExtraElement.querySelector('.slot-placeholder');
            if (extraCePlaceholder) {
                extraCePlaceholder.textContent = teamMember.extraCE.name || '额外礼装';
                extraCePlaceholder.style.color = '';
            }
            
            const extraCeCost = ceExtraElement.querySelector('.slot-cost');
            if (extraCeCost) {
                extraCeCost.textContent = '0'; // 始终是 0 Cost
            }
            
            const extraCeRate = ceExtraElement.querySelector('.slot-bonus-rate');
            if (extraCeRate) {
                let rate = 0;
                const eCE = teamMember.extraCE;
                if (eCE.universalType && UNIVERSAL_BOND_CES[eCE.universalType]) {
                    rate = UNIVERSAL_BOND_CES[eCE.universalType].bonusRate || 0;
                } else if (eCE.trait) {
                    rate = getBondCEBonusRate(eCE.trait);
                }
                extraCeRate.textContent = `${(rate * 100).toFixed(0)}%`;
            }
            ceExtraElement.style.display = 'block';
        } else {
            if (ceExtraElement) {
                ceExtraElement.remove();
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
            const userOptions = readUserOptions();
            const bondResult = calculateTeamBondGain(team, userOptions);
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

                // 新增：如果吃到了队伍中 15 级工具人的辐射加成
                if (detail.bond15Bonus && detail.bond15Bonus > 0) {
                    html += `<span class="bonus-detail-item ce-bonus-item" style="background-color: #ffc107; color: #212529; border-color: #ffc107; font-weight: bold;">满级15辐射加成: +${(detail.bond15Bonus * 100).toFixed(0)}%</span>`;
                }

                // 新增：如果吃到了活动/被动加成
                if (detail.eventBonus && detail.eventBonus > 0) {
                    html += `<span class="bonus-detail-item ce-bonus-item" style="background-color: #28a745; color: #fff; border-color: #28a745; font-weight: bold;">活动加成: +${(detail.eventBonus * 100).toFixed(0)}%</span>`;
                }

                // 显示总加成（公式化展示）
                const isFrontRow = detail.index <= 3;
                const basePosBonus = isFrontRow ? "20%" : "0%";
                const isSupportInFront = bondResult.summary.frontRowBonusInfo.includes('助战在前排');
                const extraPosBonus = isSupportInFront ? " + 4%" : "";
                const basePosBonusStr = `<span>${basePosBonus}</span>`;
                const extraPosBonusStr = isSupportInFront ? ` + <span>4%</span>` : "";
                
                const ceBonusParts = detail.ceBonusList.map(ce => `<span class="ce-bonus-item">${(ce.bonus * 100).toFixed(0)}%</span>`);
                if (detail.bond15Bonus && detail.bond15Bonus > 0) {
                    ceBonusParts.push(`<span class="ce-bonus-item" style="background-color: #ffc107; color: #212529; border-radius: 3px; padding: 1px 3px; font-weight: bold;">+${(detail.bond15Bonus * 100).toFixed(0)}%</span>`);
                }
                if (detail.eventBonus && detail.eventBonus > 0) {
                    ceBonusParts.push(`<span class="ce-bonus-item" style="background-color: #28a745; color: #fff; border-radius: 3px; padding: 1px 3px; font-weight: bold;">+${(detail.eventBonus * 100).toFixed(0)}%</span>`);
                }
                const ceBonusStr = ceBonusParts.length > 0 ? ` + ${ceBonusParts.join(' + ')}` : "";

                const formulaStr = `(1 + ${basePosBonusStr}${extraPosBonusStr}) * (1${ceBonusStr})`;
                // 使用底层 bondMath 计算所得的 finalBondGain，它已将 15 级辐射加成与归零完美结合
                const finalMultiplier = detail.finalBondGain !== undefined ? detail.finalBondGain : ((1 + detail.totalCeBonus) * detail.frontRowBonus);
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

        // 更新主概念礼装加成比率 (使用 :not(.slot-ce-extra) 与额外礼装位完全脱耦)
        const ceBonusRate = slotElement.querySelector('.slot-ce:not(.slot-ce-extra) .slot-bonus-rate');
        if (ceBonusRate) {
            if (teamMember && teamMember.ce) {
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
                ceBonusRate.textContent = `${(rate * 100).toFixed(0)}%`;
            } else {
                ceBonusRate.textContent = '0%';
            }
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

    const userOptions = readUserOptions();
    const bondResult = calculateTeamBondGain(team, userOptions);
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

    const currentMode = currentTeamMode; // 'normal' 或 'grand'
    const userOptions = readUserOptions();

    if (currentMode === 'grand') {
        // 戴冠战逻辑
        // 1. 过滤并随机选择 1 个所选职阶的己方冠位从者
        const allGrandCandidates = allServants.filter(s => matchGrandClass(s.className) && (s.isGrandSvt === true || s.isGrandSvt === 'true' || s.isGrandSvt === 1 || s.isGrandSvt === '1'));
        const filteredGrandCandidates = filterServantsByUserOptions(allGrandCandidates, userOptions);
        
        if (filteredGrandCandidates.length === 0) {
            const chName = GRAND_CLASS_NAMES[currentGrandClass] || currentGrandClass;
            alert(`⚠️ 未找到已拥有或符合筛选条件的 [${chName}] 职阶的己方冠位从者！\n根据戴冠战规则，队伍中必须包含且只能有1个所选职阶的己方冠位从者。请调整筛选条件或使用其他职阶。`);
            return null;
        }

        // 随机选择 1 个己方冠位
        const ownGrandSvt = filteredGrandCandidates[Math.floor(Math.random() * filteredGrandCandidates.length)];

        // 2. 筛选剩余普通从者（不包含已选的冠位从者且必须是选定职阶）
        const allNormalClassCandidates = allServants.filter(s => matchGrandClass(s.className));
        const filteredNormalServants = filterServantsByUserOptions(allNormalClassCandidates, userOptions).filter(s => s.id !== ownGrandSvt.id);
        const isSupportInFrontRow = Math.random() < 0.5;
        const supportIndex = isSupportInFrontRow ? 2 : 3;

        const ownFrontRowPositionsCount = isSupportInFrontRow ? 2 : 3;
        const ownBackRowPositionsCount = isSupportInFrontRow ? 3 : 2;
        const randomBackRowCount = Math.floor(Math.random() * (ownBackRowPositionsCount + 1));
        
        // 己方还需要选取的普通从者数量（总己方人数是 1 个冠位 + 若干个普通）
        // 己方至少要有这个冠位，如果还需要更多则选，最多 4 个普通从者 (加上 1 个冠位刚好 5 个)
        const normalServantsNeeded = Math.min(filteredNormalServants.length, Math.max(0, ownFrontRowPositionsCount + randomBackRowCount - 1));
        const ownNormalServants = [...filteredNormalServants].sort(() => Math.random() - 0.5).slice(0, normalServantsNeeded);

        // 己方所有从者（包含 1 个冠位和 N 个普通）
        const ownServants = [ownGrandSvt, ...ownNormalServants];

        // 3. 构建礼装池（在戴冠战下，ownBond5Max 可以在 readUserOptions 里是 5，因此 cePool 数量比平时多 1）
        const cePool = buildOwnCEPool(userOptions);
        const rawSupportCEPool = buildSupportCEPool(userOptions);
        const supportCEPool = rawSupportCEPool.length > 0 ? rawSupportCEPool : [{
            type: 'none',
            name: '无礼装',
            bonusRate: 0,
            cost: 0
        }];
        const selectedSupportCE = [...supportCEPool].sort(() => Math.random() - 0.5)[0];

        // 戴冠战模式下：助战冠位多出一个加成礼装位，从 supportCEPool 排除主礼装后随机选一张作为额外礼装
        const availableSupportExtraCEs = supportCEPool.filter(ce => ce.type !== 'none' && ce.name !== selectedSupportCE.name);
        const selectedSupportExtraCE = availableSupportExtraCEs.length > 0 
            ? [...availableSupportExtraCEs].sort(() => Math.random() - 0.5)[0] 
            : null;

        // 戴冠战最大可带 6 张礼装 (包含冠位无Cost槽位)
        const totalCEsNeeded = Math.floor(Math.random() * (ownServants.length + 2)); // 额外增加 1
        const selectedCEs = [...cePool].sort(() => Math.random() - 0.5).slice(0, Math.min(ownServants.length + 1, totalCEsNeeded));

        const team = new Array(6).fill(null);
        const supportCE = selectedSupportCE && selectedSupportCE.type !== 'none' ? (selectedSupportCE.type === 'universal' ? {
            id: UNIVERSAL_BOND_CES[selectedSupportCE.universalType].id,
            name: `${UNIVERSAL_BOND_CES[selectedSupportCE.universalType].name}`,
            cost: getBondCECost(null, null),
            universalType: selectedSupportCE.universalType
        } : {
            id: `ce_${selectedSupportCE.trait}`,
            name: `${selectedSupportCE.name}礼装`,
            cost: getBondCECost(null, selectedSupportCE.trait),
            trait: selectedSupportCE.trait
        }) : null;

        let supportExtraCE = null;
        if (selectedSupportExtraCE) {
            supportExtraCE = selectedSupportExtraCE.type === 'universal' ? {
                id: UNIVERSAL_BOND_CES[selectedSupportExtraCE.universalType].id,
                name: `${UNIVERSAL_BOND_CES[selectedSupportExtraCE.universalType].name}`,
                cost: 0,
                universalType: selectedSupportExtraCE.universalType
            } : {
                id: `ce_${selectedSupportExtraCE.trait}`,
                name: `${selectedSupportExtraCE.name}礼装`,
                cost: 0,
                trait: selectedSupportExtraCE.trait
            };
        }

        // 默认助战也是冠位 (且带有额外礼装)
        team[supportIndex] = { 
            servant: { id: 'support', name: '助战从者', cost: 0, className: ownGrandSvt.className, isGrandSvt: true }, 
            ce: supportCE, 
            extraCE: supportExtraCE,
            isSupport: true 
        };

        // 按加成高低为从者排序并分配礼装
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
            // 助战主礼装加成
            if (selectedSupportCE.type === 'universal' && selectedSupportCE.universalType === 'chaldea_teatime') totalBonus += 0.15;
            else if (selectedSupportCE.type === 'trait') {
                const cachedList = bondCEFilterCache.get(selectedSupportCE.trait);
                if (cachedList && cachedList.some(cached => cached.id === servant.id)) totalBonus += getBondCEBonusRate(selectedSupportCE.trait);
            }
            // 助战额外礼装加成
            if (selectedSupportExtraCE) {
                if (selectedSupportExtraCE.type === 'universal') {
                    if (selectedSupportExtraCE.universalType === 'chaldea_lunchtime') totalBonus += 0.1;
                    else if (selectedSupportExtraCE.universalType === 'bond_5_ce') totalBonus += 0.05;
                } else if (selectedSupportExtraCE.type === 'trait') {
                    const cachedList = bondCEFilterCache.get(selectedSupportExtraCE.trait);
                    if (cachedList && cachedList.some(cached => cached.id === servant.id)) totalBonus += getBondCEBonusRate(selectedSupportExtraCE.trait);
                }
            }
            return { servant, totalBonus };
        });

        // 冠位从者必须放在己方最前面，确保最优位置与加成
        servantBonusList.sort((a, b) => {
            if (a.servant.id === ownGrandSvt.id) return -1;
            if (b.servant.id === ownGrandSvt.id) return 1;
            return b.totalBonus - a.totalBonus;
        });

        const sortedCEs = [...selectedCEs].sort((a, b) => {
            const rateA = a.type === 'universal' ? (a.universalType === 'chaldea_lunchtime' ? 0.1 : 0.05) : getBondCEBonusRate(a.trait);
            const rateB = b.type === 'universal' ? (b.universalType === 'chaldea_lunchtime' ? 0.1 : 0.05) : getBondCEBonusRate(b.trait);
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

        // 分配礼装：只要有礼装，优先抽取 1 张最匹配冠位从者的作为其额外的无 Cost 礼装槽 (extraCE)
        let extraCEData = null;
        let remainingCEs = [...sortedCEs];
        
        if (remainingCEs.length > 0) {
            let bestIdx = 0;
            let maxBonus = -1;
            for (let idx = 0; idx < remainingCEs.length; idx++) {
                const ce = remainingCEs[idx];
                let bonus = 0;
                if (ce.type === 'trait') {
                    const cachedList = bondCEFilterCache.get(ce.trait);
                    if (cachedList && cachedList.some(cached => cached.id === ownGrandSvt.id)) {
                        bonus = getBondCEBonusRate(ce.trait);
                    }
                } else if (ce.type === 'universal') {
                    bonus = ce.universalType === 'chaldea_lunchtime' ? 0.1 : 0.05;
                }
                if (bonus > maxBonus) {
                    maxBonus = bonus;
                    bestIdx = idx;
                }
            }
            extraCEData = remainingCEs.splice(bestIdx, 1)[0];
        }

        let ceIndex = 0;
        assignedServants.forEach(assigned => {
            // 给当前从者分配主礼装
            if (ceIndex < remainingCEs.length) {
                const ce = remainingCEs[ceIndex];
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

            // 如果是己方冠位从者，将刚才单独提出来的最匹配礼装分配给其 extraCE 槽位
            if (assigned.servant.id === ownGrandSvt.id && extraCEData) {
                assigned.extraCE = extraCEData.type === 'universal' ? {
                    id: UNIVERSAL_BOND_CES[extraCEData.universalType].id,
                    name: `${UNIVERSAL_BOND_CES[extraCEData.universalType].name}`,
                    cost: getBondCECost(null, null),
                    universalType: extraCEData.universalType
                } : {
                    id: `ce_${extraCEData.trait}`,
                    name: `${extraCEData.name}礼装`,
                    cost: getBondCECost(null, extraCEData.trait),
                    trait: extraCEData.trait
                };
            }

            team[assigned.position] = { 
                servant: assigned.servant, 
                ce: assigned.ce || null, 
                extraCE: assigned.extraCE || null,
                isSupport: false 
            };
        });

        // 校验 Cost 并重试限制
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
        return team;
    }

    const isSupportInFrontRow = Math.random() < 0.5;
    const supportIndex = isSupportInFrontRow ? 2 : 3;
    const ownFrontRowPositionsCount = isSupportInFrontRow ? 2 : 3;
    const ownBackRowPositionsCount = isSupportInFrontRow ? 3 : 2;
    const randomBackRowCount = Math.floor(Math.random() * (ownBackRowPositionsCount + 1));
    const totalOwnServantsNeeded = ownFrontRowPositionsCount + randomBackRowCount;
    const filteredServants = filterServantsByUserOptions(allServants, userOptions);
    const shuffledServants = [...filteredServants].sort(() => Math.random() - 0.5);
    const ownServants = shuffledServants.slice(0, totalOwnServantsNeeded);
    const cePool = buildOwnCEPool(userOptions);
    const rawSupportCEPool = buildSupportCEPool(userOptions);
    const supportCEPool = rawSupportCEPool.length > 0 ? rawSupportCEPool : [{
        type: 'none',
        name: '无礼装',
        bonusRate: 0,
        cost: 0
    }];
    const selectedSupportCE = [...supportCEPool].sort(() => Math.random() - 0.5)[0];
    const totalCEsNeeded = Math.floor(Math.random() * (totalOwnServantsNeeded + 1));
    const selectedCEs = [...cePool].sort(() => Math.random() - 0.5).slice(0, totalCEsNeeded);

    const team = new Array(6).fill(null);
    const supportCE = selectedSupportCE && selectedSupportCE.type !== 'none' ? (selectedSupportCE.type === 'universal' ? {
        id: UNIVERSAL_BOND_CES[selectedSupportCE.universalType].id,
        name: `${UNIVERSAL_BOND_CES[selectedSupportCE.universalType].name}`,
        cost: getBondCECost(null, null),
        universalType: selectedSupportCE.universalType
    } : {
        id: `ce_${selectedSupportCE.trait}`,
        name: `${selectedSupportCE.name}礼装`,
        cost: getBondCECost(null, selectedSupportCE.trait),
        trait: selectedSupportCE.trait
    }) : null;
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
    if (userOptions.activeEventIds instanceof Set) {
        userOptions.activeEventIds = Array.from(userOptions.activeEventIds);
    }
    let filteredServants = filterServantsByUserOptions(allServants, userOptions);

    let grandServants = [];
    if (currentTeamMode === 'grand') {
        // 戴冠战模式下，己方出战的所有从者都必须是该职阶！
        filteredServants = filteredServants.filter(s => matchGrandClass(s.className));
        
        grandServants = filteredServants.filter(s => s.isGrandSvt === true || s.isGrandSvt === 'true' || s.isGrandSvt === 1 || s.isGrandSvt === '1');
        if (grandServants.length === 0) {
            const chName = GRAND_CLASS_NAMES[currentGrandClass] || currentGrandClass;
            alert(`⚠️ 未找到已拥有或符合筛选条件的 [${chName}] 职阶的己方冠位从者！\n根据戴冠战规则，队伍中必须包含且只能有1个所选职阶的己方冠位从者。请先调整筛选条件。`);
            return null;
        }
    }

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
            bondCEMap: BOND_CE_TRAIT_MAP,
            mode: currentTeamMode,
            selectedClass: currentGrandClass,
            grandServants: grandServants,
            currentEvents: window.currentEvents || [],
            userOptions: userOptions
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

/**
 * 初始化模式切换滑动胶囊及双面板显示切换
 */
function initModeToggle() {
    const toggleContainer = document.getElementById('team-mode-toggle');
    if (!toggleContainer) {
        // DOM可能尚未加载完毕，稍后重试
        setTimeout(initModeToggle, 100);
        return;
    }

    const tabs = toggleContainer.querySelectorAll('.mode-tab');
    const grandClassSection = document.getElementById('grand-class-section');

    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const selectedMode = tab.getAttribute('data-mode');
            if (selectedMode === currentTeamMode) return;

            currentTeamMode = selectedMode;
            window.currentTeamMode = currentTeamMode;

            // 切换标签高亮
            tabs.forEach(t => t.classList.remove('active'));
            tab.classList.add('active');

            // 根据选中的模式显示/隐藏戴冠战出战职阶设定行，保留其它面板区域一致共用
            const ownBond5MaxInput = document.getElementById('own-bond5-max');
            if (currentTeamMode === 'grand') {
                toggleContainer.classList.add('grand-active');
                if (grandClassSection) grandClassSection.style.display = 'block';
                if (ownBond5MaxInput) {
                    ownBond5MaxInput.max = 5;
                    ownBond5MaxInput.value = 5;
                }
            } else {
                toggleContainer.classList.remove('grand-active');
                if (grandClassSection) grandClassSection.style.display = 'none';
                if (ownBond5MaxInput) {
                    ownBond5MaxInput.max = 4;
                    if (parseInt(ownBond5MaxInput.value) > 4) {
                        ownBond5MaxInput.value = 4;
                    }
                }
            }

            console.log(`[Team Planner] 模式切换成功，当前模式为: ${currentTeamMode}`);
        });
    });
}

/**
 * 初始化冠位戴冠战专属职阶选择按钮组 (单选交互)
 */
function initGrandClassSelector() {
    const selectorContainer = document.getElementById('grand-class-selector');
    if (!selectorContainer) {
        // 延迟重试，保证 DOM 加载完毕
        setTimeout(initGrandClassSelector, 100);
        return;
    }

    const classBtns = selectorContainer.querySelectorAll('.class-selector-btn');

    classBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const selectedClass = btn.getAttribute('data-class');
            if (selectedClass === currentGrandClass) return;

            currentGrandClass = selectedClass;
            window.currentGrandClass = currentGrandClass;

            // 清除其他按钮的激活态，激活当前按钮
            classBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            console.log(`[Grand Planner] 戴冠战出战职阶设定更改为: ${currentGrandClass}`);
        });
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        initTraitCEOptions();
        initModeToggle();
        initGrandClassSelector();
        initPlannerMarkBtnEvents();
        initEventBonusToggleEvents();
    });
} else {
    initTraitCEOptions();
    initModeToggle();
    initGrandClassSelector();
    initPlannerMarkBtnEvents();
    initEventBonusToggleEvents();
}

/**
 * 初始化活动加成开关的事件绑定，以便在切换加成规则时实时刷新队伍加成显示
 */
function initEventBonusToggleEvents() {
    const passiveBonusCheckbox = document.getElementById('event-passive-bonus');
    const campaignBonusCheckbox = document.getElementById('event-campaign-bonus');
    
    const handleChange = () => {
        if (currentTeamData) {
            updateTeamDisplay(currentTeamData);
        }
    };

    if (passiveBonusCheckbox) {
        passiveBonusCheckbox.addEventListener('change', handleChange);
    }
    if (campaignBonusCheckbox) {
        campaignBonusCheckbox.addEventListener('change', handleChange);
    }
}

/**
 * 初始化组队卡槽中标记按钮的事件绑定 (使用事件委托绑定在大容器上，并开启双重防连击防重绑保护)
 */
function initPlannerMarkBtnEvents() {
    const teamSlotsContainer = document.querySelector('.team-slots');
    if (!teamSlotsContainer) {
        // 延迟重试以确保 DOM 已加载
        setTimeout(initPlannerMarkBtnEvents, 100);
        return;
    }

    if (teamSlotsContainer._isEventBound) return;
    teamSlotsContainer._isEventBound = true;

    teamSlotsContainer.addEventListener('click', async (e) => {
        const target = e.target;
        if (target.classList.contains('planner-mark-btn')) {
            e.stopPropagation(); // 阻止事件冒泡，避免触发选中从者面板的行为
            
            const svtId = target.dataset.svtId;
            const action = target.dataset.action;

            if (action === 'mark') {
                const nextRank = Number(target.dataset.nextRank);
                const nextExp = Number(target.dataset.nextExp);

                if (!target.classList.contains('pending-confirm')) {
                    // 复位其他所有待确认按钮
                    document.querySelectorAll('.planner-mark-btn.pending-confirm').forEach(btn => {
                        if (btn !== target) {
                            btn.classList.remove('pending-confirm');
                            btn.textContent = '标记升满';
                            if (btn._confirmTimeout) clearTimeout(btn._confirmTimeout);
                        }
                    });

                    target.classList.add('pending-confirm');
                    target.textContent = '确认升满？';
                    target._confirmActivatedTime = Date.now();

                    target._confirmTimeout = setTimeout(() => {
                        target.classList.remove('pending-confirm');
                        target.textContent = '标记升满';
                    }, 3000);
                } else {
                    // 300 毫秒防抖限制
                    const activatedTime = target._confirmActivatedTime || 0;
                    if (Date.now() - activatedTime < 300) return;

                    if (target._confirmTimeout) clearTimeout(target._confirmTimeout);
                    target.disabled = true;
                    target.textContent = '⏱️...';

                    try {
                        const response = await fetch('/api/mark-friendship', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                svtId: svtId,
                                friendshipRank: nextRank,
                                friendship: nextExp
                            })
                        });
                        const result = await response.json();
                        if (result.success) {
                            // 1. 触发全局从者池数据刷新
                            if (typeof window.refreshServantsData === 'function') {
                                await window.refreshServantsData();
                            }
                            // 2. 将新属性合并回 currentTeamData
                            if (currentTeamData) {
                                currentTeamData.forEach(member => {
                                    if (member && member.servant && member.servant.id.toString() === svtId.toString()) {
                                        const latest = allServants.find(s => s.id.toString() === svtId.toString());
                                        if (latest) {
                                            member.servant = { ...member.servant, ...latest };
                                        }
                                    }
                                });
                                // 3. 局部重绘
                                updateTeamDisplay(currentTeamData);
                            }
                        } else {
                            alert('标记失败: ' + (result.error || '未知错误'));
                            target.disabled = false;
                            target.classList.remove('pending-confirm');
                            target.textContent = '标记升满';
                        }
                    } catch (err) {
                        console.error('标记请求失败:', err);
                        alert('网络请求失败');
                        target.disabled = false;
                        target.classList.remove('pending-confirm');
                        target.textContent = '标记升满';
                    }
                }
            } else if (action === 'cancel') {
                target.disabled = true;
                target.textContent = '⏱️...';

                try {
                    const response = await fetch('/api/mark-friendship', {
                        method: 'DELETE',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ svtId: svtId })
                    });
                    const result = await response.json();
                    if (result.success) {
                        if (typeof window.refreshServantsData === 'function') {
                            await window.refreshServantsData();
                        }
                        if (currentTeamData) {
                            currentTeamData.forEach(member => {
                                if (member && member.servant && member.servant.id.toString() === svtId.toString()) {
                                    const latest = allServants.find(s => s.id.toString() === svtId.toString());
                                    if (latest) {
                                        member.servant = { ...member.servant, ...latest };
                                    }
                                }
                            });
                            updateTeamDisplay(currentTeamData);
                        }
                    } else {
                        alert('撤销失败: ' + (result.error || '未知错误'));
                        target.disabled = false;
                        target.textContent = '撤销';
                    }
                } catch (err) {
                    console.error('撤销请求失败:', err);
                    alert('网络请求失败');
                    target.disabled = false;
                    target.textContent = '撤销';
                }
            }
        }
    });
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

window.initPlannerEventsUI = function() {
    const limitContainer = document.getElementById('limit-time-events-container');
    const campaignContainer = document.getElementById('campaign-events-container');
    if (!limitContainer || !campaignContainer) return;

    const currentEvents = window.currentEvents || [];
    const now = Math.floor(Date.now() / 1000);

    limitContainer.innerHTML = '';
    campaignContainer.innerHTML = '';

    // 过滤出有从者羁绊加成的活动
    const bondEvents = currentEvents.filter(evt => {
        return evt.campaigns && evt.campaigns.some(camp => {
            const isFriendship = camp.target === 'questFriendship' || camp.target === 'friendship';
            return isFriendship && camp.targetIds && camp.targetIds.length > 0;
        });
    });

    if (bondEvents.length === 0) {
        limitContainer.innerHTML = '<div style="font-size: 12px; color: #999;">暂无加成活动</div>';
        campaignContainer.innerHTML = '<div style="font-size: 12px; color: #999;">暂无加成活动</div>';
        return;
    }

    let limitCount = 0;
    let campaignCount = 0;

    const formatTime = (ts) => {
        const date = new Date(ts * 1000);
        return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
    };

    bondEvents.forEach(evt => {
        const isLimitTime = evt.type === 'eventQuest' || evt.type === 'warBoard';
        const isCampaign = evt.type === 'questCampaign' || evt.type === 'combineCampaign';
        
        const isOngoing = evt.isPermanent || (evt.startedAt <= now && evt.endedAt >= now);

        // 创建复选框元素
        const label = document.createElement('label');
        label.className = 'checkbox-label';
        label.style.fontSize = '12px';
        label.style.display = 'inline-flex';
        label.style.alignItems = 'center';
        label.style.gap = '4px';
        label.style.cursor = 'pointer';

        let prefix = '';
        if (!evt.isPermanent) {
            if (now < evt.startedAt) {
                prefix = '【未开始】';
                label.style.opacity = '0.6';
            } else if (now > evt.endedAt) {
                prefix = '【已结束】';
                label.style.opacity = '0.5';
            }
        }

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.eventId = evt.id;

        if (isLimitTime) {
            checkbox.className = 'limit-event-chk';
            // 限时活动全部默认不选
            checkbox.checked = false;
        } else if (isCampaign) {
            checkbox.className = 'campaign-event-chk';
            // 正在进行的加成活动默认勾选，其他（即将开始或刚刚结束的）默认不勾选
            checkbox.checked = isOngoing;
        }

        const timeText = evt.isPermanent ? '(常驻)' : `(${formatTime(evt.startedAt)} - ${formatTime(evt.endedAt)})`;
        const span = document.createElement('span');
        span.textContent = `${prefix}${evt.name} ${timeText}`;

        label.appendChild(checkbox);
        label.appendChild(span);

        // 绑定事件
        checkbox.addEventListener('change', () => {
            if (isLimitTime && checkbox.checked) {
                // 限时活动单选互斥
                document.querySelectorAll('.limit-event-chk').forEach(chk => {
                    if (chk !== checkbox) chk.checked = false;
                });
            }
            // 触发队伍重绘
            if (currentTeamData) {
                updateTeamDisplay(currentTeamData);
            }
        });

        if (isLimitTime) {
            limitContainer.appendChild(label);
            limitCount++;
        } else if (isCampaign) {
            campaignContainer.appendChild(label);
            campaignCount++;
        }
    });

    if (limitCount === 0) {
        limitContainer.innerHTML = '<div style="font-size: 12px; color: #999;">暂无加成活动</div>';
    }
    if (campaignCount === 0) {
        campaignContainer.innerHTML = '<div style="font-size: 12px; color: #999;">暂无加成活动</div>';
    }
};
