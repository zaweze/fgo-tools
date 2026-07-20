import { BOND_CE_TRAIT_MAP, UNIVERSAL_BOND_CES, TEAM_SIZE } from './constants.js';
import { filterServantsByCriteria } from './utils.js';

/**
 * 获取牵绊礼装的加成率
 * @param {string} traitValue - 特性值
 * @returns {number} - 加成率
 */
export function getBondCEBonusRate(traitValue) {
    if (BOND_CE_TRAIT_MAP && BOND_CE_TRAIT_MAP[traitValue]) {
        return BOND_CE_TRAIT_MAP[traitValue].bonusRate || 0.2;
    }
    return 0.2; // 默认 20%
}

/**
 * 获取牵绊礼装的 cost
 * @param {*} ce - 礼装对象
 * @param {string} traitValue - 特性值
 * @returns {number} - cost 值
 */
export function getBondCECost(ce, traitValue) {
    // 如果礼装对象有指定 cost，优先使用
    if (ce && ce.cost !== undefined) {
        return ce.cost;
    }
    // 如果是通用加成礼装
    if (ce && ce.universalType && UNIVERSAL_BOND_CES[ce.universalType]) {
        return UNIVERSAL_BOND_CES[ce.universalType].cost || 12;
    }
    // 否则从配置中获取
    if (BOND_CE_TRAIT_MAP && BOND_CE_TRAIT_MAP[traitValue]) {
        return BOND_CE_TRAIT_MAP[traitValue].cost || 12;
    }
    return 12; // 默认 12
}

/**
 * 判断从者是否为牵绊可升级从者
 * @param {Object} servant - 从者数据
 * @returns {boolean} 是否可升级
 */
export function isServantUpgradable(servant) {
    if (!servant) return false;
    const status = servant.status || '0';
    const isOwned = status === '2';

    // 未持有从者加成正常计算，视作可升级
    if (!isOwned) {
        return true;
    }

    const friendshipRank = servant.friendshipRank || 0;
    const friendshipExceedCount = servant.friendshipExceedCount || 0;
    const bondGrowth = servant.bondGrowth || [];
    const rankDiff = friendshipRank - friendshipExceedCount;

    // 可升级条件：1. 牵绊等级未达到最高等级；2. 不是待开放状态
    if (bondGrowth.length > 0 && friendshipRank < bondGrowth.length && rankDiff < 10) {
        return true;
    }

    return false;
}

/**
 * 根据用户选项筛选从者池
 * @param {Array} allServants - 所有从者数据
 * @param {Object} userOptions - 用户筛选选项
 * @returns {Array} 筛选后的从者池
 */
export function filterServantsByUserOptions(allServants, userOptions) {
    let filteredServants = [...allServants];

    if (userOptions.servantOwned || userOptions.servantUpgradable) {
        if (userOptions.servantOwned) {
            // 只选择已拥有从者（根据 status 字段判断，'2'表示拥有）
            filteredServants = filteredServants.filter(servant => servant.status === '2');
        }

        if (userOptions.servantUpgradable) {
            // 只选择牵绊可升级从者
            filteredServants = filteredServants.filter(isServantUpgradable);
        }

        if (filteredServants.length === 0) {
            console.warn('⚠️ 筛选后从者池为空，将使用所有从者');
            filteredServants = allServants;
        }
    }

    return filteredServants;
}

/**
 * 构建己方礼装池（包含通用加成礼装和特性加成礼装）
 * @param {Object} userOptions - 用户选项
 * @returns {Array} 礼装池数组
 */
export function buildOwnCEPool(userOptions) {
    const cePool = [];

    // 添加 Chaldea Lunchtime
    if (userOptions.ownLunch !== false) {
        for (let i = 0; i < UNIVERSAL_BOND_CES.chaldea_lunchtime.maxCount; i++) {
            cePool.push({
                type: 'universal',
                universalType: 'chaldea_lunchtime',
                name: UNIVERSAL_BOND_CES.chaldea_lunchtime.name,
                bonusRate: UNIVERSAL_BOND_CES.chaldea_lunchtime.bonusRate,
                cost: UNIVERSAL_BOND_CES.chaldea_lunchtime.cost || 12
            });
        }
    }

    // 添加牵绊 5% 通用加成礼装
    if (userOptions.ownBond5 !== false) {
        const ownBond5Max = userOptions.ownBond5Max || 4;
        for (let i = 0; i < ownBond5Max; i++) {
            cePool.push({
                type: 'universal',
                universalType: 'bond_5_ce',
                name: UNIVERSAL_BOND_CES.bond_5_ce.name,
                bonusRate: UNIVERSAL_BOND_CES.bond_5_ce.bonusRate,
                cost: UNIVERSAL_BOND_CES.bond_5_ce.cost || 12
            });
        }
    }

    // 添加牵绊特性加成礼装（仅添加用户勾选的）
    if (typeof BOND_CE_TRAIT_MAP !== 'undefined' && BOND_CE_TRAIT_MAP) {
        Object.entries(BOND_CE_TRAIT_MAP).forEach(([traitKey, config]) => {
            const checkbox = document.getElementById(`trait-${traitKey}`);
            const isChecked = checkbox?.checked ?? true;

            if (isChecked) {
                cePool.push({
                    type: 'trait',
                    trait: traitKey,
                    name: typeof config === 'object' ? config.name : config,
                    bonusRate: config.bonusRate || 0.2,
                    cost: config.cost || 12
                });
            }
        });
    }

    return cePool;
}

/**
 * 构建助战礼装池
 * @param {Object} userOptions - 用户选项
 * @returns {Array} 助战礼装池数组
 */
export function buildSupportCEPool(userOptions) {
    const supportCEPool = [];

    // 添加所有牵绊特性加成礼装（仅添加用户勾选的）
    if (typeof BOND_CE_TRAIT_MAP !== 'undefined' && BOND_CE_TRAIT_MAP) {
        Object.entries(BOND_CE_TRAIT_MAP).forEach(([traitKey, config]) => {
            const checkbox = document.getElementById(`trait-${traitKey}`);
            const isChecked = checkbox?.checked ?? true;

            if (isChecked) {
                supportCEPool.push({
                    type: 'trait',
                    trait: traitKey,
                    name: typeof config === 'object' ? config.name : config,
                    bonusRate: config.bonusRate || 0.2,
                    cost: config.cost || 12
                });
            }
        });
    }

    // 添加 Chaldea Teatime（如果用户选择了）
    if (userOptions.supportTea !== false) {
        supportCEPool.push({
            type: 'universal',
            universalType: 'chaldea_teatime',
            name: UNIVERSAL_BOND_CES.chaldea_teatime.name,
            ownBonusRate: UNIVERSAL_BOND_CES.chaldea_teatime.ownBonusRate,
            supportBonusRate: UNIVERSAL_BOND_CES.chaldea_teatime.supportBonusRate,
            cost: UNIVERSAL_BOND_CES.chaldea_teatime.cost || 12
        });
    }

    // 添加 Chaldea Lunchtime（如果用户在助战上选择了）
    if (userOptions.supportLunch !== false) {
        supportCEPool.push({
            type: 'universal',
            universalType: 'chaldea_lunchtime',
            name: UNIVERSAL_BOND_CES.chaldea_lunchtime.name,
            bonusRate: UNIVERSAL_BOND_CES.chaldea_lunchtime.bonusRate,
            cost: UNIVERSAL_BOND_CES.chaldea_lunchtime.cost || 12
        });
    }

    return supportCEPool;
}

/**
 * 读取用户选项（统一入口）
 * @returns {Object} 用户选项对象
 */
export function readUserOptions() {
    let ownBond5MaxVal = parseInt(document.getElementById('own-bond5-max')?.value) || 4;
    
    // 防御式防御限幅：戴冠战上限为 5，通常上限为 4
    const currentMode = window.currentTeamMode || 'normal';
    const currentMax = currentMode === 'grand' ? 5 : 4;
    if (ownBond5MaxVal > currentMax) {
        ownBond5MaxVal = currentMax;
    }
    if (ownBond5MaxVal < 1) {
        ownBond5MaxVal = 1;
    }

    return {
        // 礼装选项
        ownLunch: document.getElementById('own-lunch')?.checked ?? true,
        ownBond5: document.getElementById('own-bond5')?.checked ?? true,
        ownBond5Max: ownBond5MaxVal,
        supportTea: document.getElementById('support-tea')?.checked ?? true,
        supportLunch: document.getElementById('support-lunch')?.checked ?? true,
        // 从者筛选选项
        servantOwned: document.getElementById('servant-owned')?.checked ?? true,
        servantUpgradable: document.getElementById('servant-upgradable')?.checked ?? true,
        // 活动加成选项 (收集所有当前被勾选的活动 ID)
        activeEventIds: (() => {
            const ids = new Set();
            document.querySelectorAll('.limit-event-chk, .campaign-event-chk').forEach(chk => {
                if (chk.checked && chk.dataset.eventId) {
                    ids.add(chk.dataset.eventId.toString());
                }
            });
            return ids;
        })()
    };
}

// key: cost 值，value: { id, name, traits }[] (按 cost 分组的从者列表)
export const servantCostGroupCache = new Map();

// key: 特性值，value: { id, cost }[] (符合该特性的从者列表)
export const bondCEFilterCache = new Map();

export function buildServantCostGroupCache(filteredServants) {
    servantCostGroupCache.clear();
    const userOptions = readUserOptions();
    const allowUnowned = userOptions && userOptions.servantOwned === false;

    filteredServants.forEach(servant => {
        const cost = servant.cost || 0;
        if (!servantCostGroupCache.has(cost)) {
            servantCostGroupCache.set(cost, []);
        }
        // 动态附加 isUpgradable 属性，在高性能 Worker 计算评估中作为硬约束参考
        let isUpgradable = isServantUpgradable(servant);
        if (allowUnowned && servant.status !== '2') {
            isUpgradable = true;
        }
        servant.isUpgradable = isUpgradable;
        servantCostGroupCache.get(cost).push(servant);
    });
}

/**
 * 清除牵绊礼装筛选缓存
 * @param {string} cacheKey - 可选，指定要清除的缓存键（即特性值），不传则清空所有
 */
export function clearBondCEFilterCache(cacheKey = null) {
    if (cacheKey) {
        bondCEFilterCache.delete(cacheKey);
    } else {
        bondCEFilterCache.clear();
    }
}

/**
 * 清除从者 cost 分组缓存
 * @param {number} cost - 可选，指定要清除的 cost 值，不传则清空所有
 */
export function clearServantCostGroupCache(cost = null) {
    if (cost !== null && cost !== undefined) {
        servantCostGroupCache.delete(cost);
    } else {
        servantCostGroupCache.clear();
    }
}

/**
 * 自动缓存牵绊礼装特性条件的每一项筛选结果
 * @param {Array} allServants - 所有从者数据
 */
export function cacheBondCETraits(allServants) {
    if (!allServants || !Array.isArray(allServants) || allServants.length === 0) {
        return;
    }

    // 从全局配置获取所有牵绊礼装特性筛选项
    const bondCeTraits = Object.entries(BOND_CE_TRAIT_MAP).map(([value, config]) => ({
        value,
        name: config.name || value
    }));

    // 遍历每个特性，创建临时筛选条件并执行筛选
    bondCeTraits.forEach(trait => {
        // 创建只包含当前特性的筛选条件对象，客观提取其物理加成属性
        const tempFilters = {
            bondCe: new Set([trait.value])
        };

        // 使用通用筛选函数获取符合该特性的从者
        const filteredServants = filterServantsByCriteria(allServants, tempFilters);

        // 提取 id 和 cost 并缓存
        const cachedResult = filteredServants.map(servant => ({
            id: servant.id,
            cost: servant.cost || 0
        }));

        // 直接使用特性值作为缓存键
        bondCEFilterCache.set(trait.value, cachedResult);
    });

    // 为每个从者添加受加成的特性礼装列表
    allServants.forEach(servant => {
        // 找出该从者受哪些特性礼装加成
        const applicableTraits = [];

        bondCeTraits.forEach(trait => {
            const cachedServants = bondCEFilterCache.get(trait.value) || [];
            const isMatched = cachedServants.some(s => s.id === servant.id);

            if (isMatched) {
                applicableTraits.push(trait.value);
            }
        });

        // 添加到从者对象上
        servant.bondCETraits = applicableTraits;
    });
}

/**
 * 计算队伍的总 cost
 * @param {Array} team - 队伍数组，包含最多 6 个从者 + 礼装组合对象
 *                      每个元素结构：{ servant: {...}, ce: {...}, extraCE: {...}, isSupport: boolean }
 * @returns {Object} - 包含总 cost 和详细计算信息
 */
export function calculateTeamCost(team) {
    if (!team || !Array.isArray(team)) {
        return {
            totalCost: 0,
            details: [],
            error: '无效的队伍数据'
        };
    }

    const details = [];
    let totalCost = 0;

    for (let i = 0; i < Math.min(team.length, TEAM_SIZE); i++) {
        const teamMember = team[i];

        if (!teamMember) {
            continue;
        }

        // 使用 teamMember 的 isSupport 属性
        const isSupport = !!teamMember.isSupport;

        // teamMember 结构：{ servant: {...}, ce: {...}, extraCE: {...}, isSupport: boolean }
        const servant = teamMember.servant;
        const ce = teamMember.ce || {}; // 礼装对象
        const extraCE = teamMember.extraCE || null;

        if (!servant) {
            console.warn(`位置 ${i + 1} 缺少从者信息`);
            continue;
        }

        // 获取从者的 cost（直接从 servant 对象中获取）
        let servantCost = 0;
        if (!isSupport) {
            servantCost = servant.cost || 0;
        }
        // 助战从者的 cost 为 0

        // 获取礼装的 cost
        let ceCost = 0;
        if (!isSupport && teamMember.ce) {
            // 非助战位置且有礼装时才计算 cost
            ceCost = getBondCECost(teamMember.ce, teamMember.ce.trait);
        }
        // 助战位置的礼装 cost 为 0

        // 冠位从者专属额外礼装 cost 为 0
        const extraCECost = 0;

        // 该位置的总 cost = 从者 cost + 礼装 cost (额外礼装为 0 Cost)
        const positionTotalCost = servantCost + ceCost + extraCECost;
        totalCost += positionTotalCost;

        details.push({
            index: i + 1,
            servantId: servant.id,
            servantName: servant.name || `从者${servant.id}`,
            ceId: ce.id || null,
            ceName: ce.name || '牵绊礼装',
            extraCeName: extraCE ? (extraCE.name || '额外无Cost礼装') : null,
            isSupport: isSupport,
            servantCost: servantCost,
            ceCost: ceCost,
            extraCECost: extraCECost,
            totalCost: positionTotalCost
        });
    }

    return {
        totalCost: totalCost,
        details: details,
        summary: {
            servantsCount: team.length,
            ownServantsCount: team.filter(m => m && !m.isSupport).length,
            supportServantCount: team.filter(m => m && m.isSupport).length,
            totalServantCost: details.reduce((sum, d) => sum + d.servantCost, 0),
            totalCECost: details.reduce((sum, d) => sum + d.ceCost, 0)
        }
    };
}

/**
 * 验证队伍是否有效
 * @param {Array} team - 队伍数组
 *                      每个元素结构：{ servant: {...}, ce: {...}, isSupport: boolean }
 * @param {string} mode - 组队模式 ('normal' 或 'grand')
 * @param {string} selectedClass - 戴冠战选定职阶
 * @returns {Object} - 验证结果
 */
export function validateTeam(team, mode = 'normal', selectedClass = 'saber') {
    if (!team || !Array.isArray(team)) {
        return { valid: false, error: '队伍必须是数组格式' };
    }

    if (team.length > TEAM_SIZE) {
        return { valid: false, error: `队伍最多只能有${TEAM_SIZE}个从者` };
    }

    if (team.length === 0) {
        return { valid: false, error: '队伍不能为空' };
    }

    // 检查是否有且只有一个助战
    const supportCount = team.filter(m => m && m.isSupport).length;
    if (supportCount === 0) {
        return { valid: false, error: '队伍必须包含一个助战从者' };
    }
    if (supportCount > 1) {
        return { valid: false, error: '队伍中只能有一个助战从者' };
    }

    // 检查是否有重复的从者（助战从者除外）
    const ownServants = team.filter(m => m && !m.isSupport);
    const uniqueIds = new Set(ownServants.map(s => s.servant?.id || s.id));
    if (uniqueIds.size !== ownServants.length) {
        return { valid: false, error: '自己的从者不能重复' };
    }

    // 戴冠战模式额外校验：己方包含且只能有 1 个所选职阶的冠位从者
    if (mode === 'grand') {
        const ownServantsList = ownServants.map(m => m.servant).filter(Boolean);
        const grandServants = ownServantsList.filter(s => s.className === selectedClass && (s.isGrandSvt === true || s.isGrandSvt === 'true' || s.isGrandSvt === 1 || s.isGrandSvt === '1'));
        if (grandServants.length === 0) {
            const classNames = { saber: 'Saber', archer: 'Archer', lancer: 'Lancer', rider: 'Rider', caster: 'Caster', assassin: 'Assassin', berserker: 'Berserker' };
            const chClass = classNames[selectedClass] || selectedClass;
            return { valid: false, error: `戴冠战队伍中必须包含 1 个所选职阶 (${chClass}) 的己方冠位从者` };
        }
        if (grandServants.length > 1) {
            return { valid: false, error: '戴冠战队伍中只能有 1 个己方冠位从者' };
        }
    }

    return { valid: true, error: null };
}

/**
 * 计算队伍的总牵绊获取量（包含通用加成礼装）
 * @param {Array} team - 队伍数组，包含最多 6 个从者 + 礼装组合对象
 *                      每个元素结构：{ servant: {...}, ce: {...}, isSupport: boolean }
 * @returns {Object} - 包含总牵绊获取量和详细计算信息
 */
export function calculateTeamBondGain(team, userOptions = null) {
    if (!team || !Array.isArray(team)) {
        return {
            totalBondGain: 0,
            details: [],
            error: '无效的队伍数据'
        };
    }

    const details = [];

    // 收集队伍中所有从者（包括助战）装备的牵绊礼装信息
    const teamCEList = [];  // [{trait, position, isSupport}, ...]

    // 收集通用加成礼装
    const universalCEs = [];

    // 记录每个从者吃到的礼装加成（在函数开始时就初始化）
    const servantCEBonusMap = new Map();  // key: servant.id, value: [{trait, bonus, ceIndex}, ...]

    for (let i = 0; i < Math.min(team.length, TEAM_SIZE); i++) {
        const teamMember = team[i];
        if (!teamMember || !teamMember.servant) continue;

        const ce = teamMember.ce;
        const extraCE = teamMember.extraCE;
        const position = i + 1; // 位置序号（1-6）
        const isSupport = !!teamMember.isSupport;

        if (ce && ce.trait) {
            // 特性加成礼装
            teamCEList.push({
                trait: ce.trait,
                position: position,
                isSupport: isSupport
            });
        }
        // 检查是否是通用加成礼装
        if (ce && UNIVERSAL_BOND_CES[ce.universalType]) {
            universalCEs.push({
                ...UNIVERSAL_BOND_CES[ce.universalType],
                isSupport: isSupport,
                position: position
            });
        }

        // 收集额外加成礼装
        if (extraCE && extraCE.trait) {
            teamCEList.push({
                trait: extraCE.trait,
                position: position,
                isSupport: isSupport,
                isExtra: true
            });
        }
        if (extraCE && UNIVERSAL_BOND_CES[extraCE.universalType]) {
            universalCEs.push({
                ...UNIVERSAL_BOND_CES[extraCE.universalType],
                isSupport: isSupport,
                position: position,
                isExtra: true
            });
        }
    }

    // 遍历队伍中的每张牵绊礼装 - 特性加成礼装部分
    teamCEList.forEach((ceInfo) => {
        const cachedList = bondCEFilterCache.get(ceInfo.trait);
        if (!cachedList) return;

        // 统计队伍中符合该礼装条件的己方从者数量
        let matchCount = 0;
        for (let i = 0; i < Math.min(team.length, TEAM_SIZE); i++) {
            const teamMember = team[i];
            // 只统计非助战位置的己方从者
            if (!teamMember || !teamMember.servant || teamMember.isSupport) continue;

            const servant = teamMember.servant;
            // 检查该从者是否在该礼装的筛选结果中
            const isMatch = cachedList.some(cached => cached.id === servant.id);

            if (isMatch) {
                matchCount++;
                // 记录该从者吃到这张礼装的加成
                const bonusRate = getBondCEBonusRate(ceInfo.trait);
                const ceBonusItem = {
                    trait: ceInfo.trait,
                    bonus: bonusRate,
                    ceIndex: ceInfo.position,  // 使用礼装所在的位置序号
                    isUniversal: false
                };
                if (!servantCEBonusMap.has(servant.id)) {
                    servantCEBonusMap.set(servant.id, []);
                }
                servantCEBonusMap.get(servant.id).push(ceBonusItem);
            }
        }
    });

    // 计算通用加成礼装的加成
    universalCEs.forEach((universalCE) => {
        const ownServantsCount = team.filter(m => m && !m.isSupport && m.servant).length;

        if (universalCE.id === 'universal_chaldea_lunchtime') {
            // Chaldea Lunchtime：所有从者 +10%

            // 记录每个从者吃到的加成
            team.forEach((teamMember, i) => {
                if (!teamMember || !teamMember.servant || teamMember.isSupport) return;
                const ceBonusItem = {
                    universalName: universalCE.name,
                    bonus: universalCE.bonusRate,
                    ceIndex: universalCE.position,  // 使用礼装所在的位置序号
                    isUniversal: true
                };
                if (!servantCEBonusMap.has(teamMember.servant.id)) {
                    servantCEBonusMap.set(teamMember.servant.id, []);
                }
                servantCEBonusMap.get(teamMember.servant.id).push(ceBonusItem);
            });
        } else if (universalCE.id === 'universal_chaldea_teatime') {
            // Chaldea Teatime：根据装备位置决定加成
            // 记录每个从者吃到的加成
            team.forEach((teamMember, i) => {
                if (!teamMember || !teamMember.servant || teamMember.isSupport) return;
                const bonusRate = universalCE.isSupport ? universalCE.supportBonusRate : universalCE.ownBonusRate;
                const ceBonusItem = {
                    universalName: universalCE.name,
                    bonus: bonusRate,
                    ceIndex: universalCE.position,  // 使用礼装所在的位置序号
                    isUniversal: true
                };
                if (!servantCEBonusMap.has(teamMember.servant.id)) {
                    servantCEBonusMap.set(teamMember.servant.id, []);
                }
                servantCEBonusMap.get(teamMember.servant.id).push(ceBonusItem);
            });
        } else if (universalCE.id === 'universal_bond_5_ce') {
            // 牵绊 5% 通用加成礼装：所有从者 +5%

            // 记录每个从者吃到的加成
            team.forEach((teamMember, i) => {
                if (!teamMember || !teamMember.servant || teamMember.isSupport) return;
                const ceBonusItem = {
                    universalName: universalCE.name,
                    bonus: universalCE.bonusRate,
                    ceIndex: universalCE.position,  // 使用礼装所在的位置序号
                    isUniversal: true
                };
                if (!servantCEBonusMap.has(teamMember.servant.id)) {
                    servantCEBonusMap.set(teamMember.servant.id, []);
                }
                servantCEBonusMap.get(teamMember.servant.id).push(ceBonusItem);
            });
        }
    });

    // 生成每个从者的详细信息
    for (let i = 0; i < Math.min(team.length, TEAM_SIZE); i++) {
        const teamMember = team[i];

        // 跳过空位
        if (!teamMember) {
            continue;
        }

        const isSupport = !!teamMember.isSupport;
        const position = i + 1; // 位置序号（1-6）

        if (!teamMember.servant) {
            continue;
        }

        const servant = teamMember.servant;
        const ce = teamMember.ce;

        // 如果是助战从者，不计入牵绊获取
        if (isSupport) {
            details.push({
                index: i + 1,
                servantId: servant.id,
                servantName: servant.name || `从者${servant.id}`,
                isSupport: true,
                ceBonusList: [],
                totalCeBonus: 0,
                note: '助战从者',
                isFrontRow: false,
                frontRowBonus: 1.0
            });
            continue;
        }

        // 计算该从者吃到的所有礼装加成
        const ceBonusList = servantCEBonusMap.get(servant.id) || [];
        const totalCeBonus = ceBonusList.reduce((sum, item) => sum + item.bonus, 0);

        // 分离特性加成礼装和通用加成礼装
        const traitCEBonusList = ceBonusList.filter(item => !item.isUniversal);
        const universalCEBonusList = ceBonusList.filter(item => item.isUniversal);

        // 判断是否为前排（前 3 个位置）
        const isFrontRow = position <= 3;
        // 前排加成系数 1.2，后排 1.0
        const frontRowBonus = isFrontRow ? 1.2 : 1.0;

        details.push({
            index: i + 1,
            servantId: servant.id,
            servantName: servant.name || `从者${servant.id}`,
            isSupport: false,
            ceBonusList: ceBonusList,  // 该从者吃到的所有礼装加成 [{trait, bonus, ceIndex}]
            traitCEBonusList: traitCEBonusList,  // 特性加成礼装
            universalCEBonusList: universalCEBonusList,  // 通用加成礼装
            totalCeBonus: totalCeBonus,  // 该从者的总礼装加成
            note: totalCeBonus > 0 ? `受到 ${ceBonusList.length} 张礼装加成` : '无加成',
            isFrontRow: isFrontRow,  // 是否前排
            frontRowBonus: frontRowBonus  // 前排加成系数
        });
    }

    // 检查助战是否在前排（位置 1-3，即索引 0-2）
    const supportPosition = team.findIndex(m => m && m.isSupport);
    const isSupportInFront = supportPosition !== -1 && supportPosition < 3;
    // 如果助战在前排，全队（己方从者）额外获得 4% 加成
    const supportBonusForTeam = isSupportInFront ? 0.04 : 0.0;

    // 统计己方的 15 级满级从者数量，满级15级可对队伍内所有其他己方从者增加 25% 牵绊加成
    const bond15Count = team.filter(m => m && !m.isSupport && m.servant && m.servant.friendshipRank === 15).length;
    const bond15Bonus = bond15Count * 0.25;

    // 重新计算考虑前排加成后的总牵绊获取量
    let adjustedTotalBondGain = 0;
    const opts = userOptions || readUserOptions();
    const activeIds = opts && opts.activeEventIds ? opts.activeEventIds : new Set();
    const allowMaxed = opts && opts.servantUpgradable === false;
    const currentEvents = window.currentEvents || [];

    details.forEach(detail => {
        if (!detail.isSupport) {
            // 基础倍率：前排 1.2，后排 1.0
            // 最终倍率：基础倍率 + 助战前排额外加成 (0.04)
            const baseMultiplier = detail.frontRowBonus; // 1.2 或 1.0
            const finalMultiplier = baseMultiplier + supportBonusForTeam;

            // 检查当前从者是否可升级
            const teamMember = team[detail.index - 1];
            const isUpgradable = teamMember && teamMember.servant ? isServantUpgradable(teamMember.servant) : true;
            const isSvt15 = teamMember && teamMember.servant && teamMember.servant.friendshipRank === 15;
            const svtBond15Bonus = (isUpgradable && !isSvt15) ? bond15Bonus : 0;
            detail.bond15Bonus = svtBond15Bonus;

            // 累计活动加成
            let eventBonusSum = 0;

            currentEvents.forEach(evt => {
                const isChecked = activeIds.has(evt.id.toString());
                if (isChecked && evt.campaigns && Array.isArray(evt.campaigns)) {
                    evt.campaigns.forEach(camp => {
                        const isFriendship = camp.target === 'questFriendship' || camp.target === 'friendship';
                        if (isFriendship && camp.targetIds && camp.targetIds.includes(detail.servantId)) {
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
            detail.eventBonus = eventBonusSum;

            // 计算公式：(1 + 礼装加成 + 15级辐射加成 + 活动加成) × 最终倍率
            const isUpgradableForGain = isUpgradable;
            let finalBondGain = (1 + detail.totalCeBonus + svtBond15Bonus + eventBonusSum) * finalMultiplier;
            if (!isUpgradableForGain) {
                finalBondGain = 0;
                detail.note = '牵绊已达上限，无经验收益';
            }

            adjustedTotalBondGain += finalBondGain;

            // 更新 detail 里的信息用于前端显示
            detail.frontRowBonus = isUpgradableForGain ? finalMultiplier : 0;
            detail.finalBondGain = finalBondGain;
        }
    });

    return {
        totalBondGain: adjustedTotalBondGain,  // 总牵绊获取量（考虑前排加成和助战前排加成）
        details: details,
        summary: {
            servantsCount: team.length,  // 队伍总人数
            totalCEBonus: adjustedTotalBondGain,  // 实际总加成折算值
            adjustedTotalBondGain: adjustedTotalBondGain,
            bondGainPercentage: `${(adjustedTotalBondGain * 100).toFixed(1)}%`,
            frontRowBonusInfo: isSupportInFront ? '助战在前排：前排倍率 1.24 / 后排倍率 1.04' : '助战在后排：前排倍率 1.2 / 后排倍率 1.0'
        }
    };
}
