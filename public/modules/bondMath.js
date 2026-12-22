import {
    BOND_CE_TRAIT_MAP, UNIVERSAL_BOND_CES, TEAM_SIZE, DEFAULT_BASE_BOND,
    MASH_SERVANT_ID, MASH_PILLAR_MAIN_STORY_PERCENT,
    PILLAR_MAX_SERVANT_COLLECTION_NO, PILLAR_MAX_CE_COLLECTION_NO,
    CHALDEA_TEATIME_CE_ID, CHALDEA_TEATIME_COLLECTION_NO
} from './constants.js';
import { getTraitCEBonusRate, getTraitCEName, getUniversalCEBonusValue, getCEDirectValue, matchesBondCETrait } from './bondBonusRules.js';
import { filterServantsByCriteria, isBondPendingOpen } from './utils.js';
import { getServantForms, findServantForm } from './servantForms.js';
import { findExclusiveConflict } from './servantExclusion.js';
import { computeServantPoints } from './teamBondScore.js';
import { SEVEN_CLASSES } from './classConstraint.js';

function resolveTeamMode(options) {
    if (options && options.mode) return options.mode;
    if (typeof window !== 'undefined' && window.currentTeamMode) return window.currentTeamMode;
    return 'normal';
}

/**
 * 第二部终章柱子战的从者序号限制：只到所罗门为止。
 * 缺少 collectionNo 的历史/测试数据不拦截，真实图鉴数据均带该字段。
 */
export function isServantAllowedInMode(servant, mode = 'normal') {
    if (mode !== 'pillar') return true;
    const collectionNo = Number(servant && servant.collectionNo);
    return !Number.isFinite(collectionNo) || collectionNo <= PILLAR_MAX_SERVANT_COLLECTION_NO;
}

function getCECollectionNos(ce) {
    if (!ce) return [];
    if (Array.isArray(ce.collectionNos)) {
        return ce.collectionNos.map(Number).filter(Number.isFinite);
    }
    const single = Number(ce.collectionNo);
    return Number.isFinite(single) ? [single] : [];
}

/**
 * 第二部终章柱子战的概念礼装序号限制：只到「英灵极点（2%）」为止
 * （同类型多张时按 collectionNos 列表判断）。
 */
export function isCEAllowedInMode(ce, mode = 'normal') {
    if (mode !== 'pillar') return true;
    const collectionNos = getCECollectionNos(ce);
    if (collectionNos.length === 0) return true;
    return collectionNos.some(no => no <= PILLAR_MAX_CE_COLLECTION_NO);
}

function restrictCETypeForMode(type, mode) {
    if (mode !== 'pillar') return type;
    const collectionNos = Array.isArray(type.collectionNos)
        ? type.collectionNos.map(Number)
        : [];
    if (collectionNos.length === 0) return type;
    const allowedIndexes = [];
    for (let i = 0; i < collectionNos.length; i++) {
        if (Number.isFinite(collectionNos[i]) && collectionNos[i] <= PILLAR_MAX_CE_COLLECTION_NO) {
            allowedIndexes.push(i);
        }
    }
    if (allowedIndexes.length === 0) return null;
    if (allowedIndexes.length === collectionNos.length) return type;
    return {
        ...type,
        ids: Array.isArray(type.ids) ? allowedIndexes.map(i => type.ids[i]) : type.ids,
        names: Array.isArray(type.names) ? allowedIndexes.map(i => type.names[i]) : type.names,
        collectionNos: allowedIndexes.map(i => collectionNos[i]),
        equipFaces: Array.isArray(type.equipFaces) ? allowedIndexes.map(i => type.equipFaces[i]) : type.equipFaces,
        equipFaceLocals: Array.isArray(type.equipFaceLocals) ? allowedIndexes.map(i => type.equipFaceLocals[i]) : type.equipFaceLocals,
        maxCount: type.maxCount === undefined ? undefined : Math.min(type.maxCount, allowedIndexes.length)
    };
}

/**
 * 获取牵绊礼装的加成率
 * 真值在共享规则模块里，此处保留导出名以服务现有调用方
 * @param {string} traitValue - 特性值
 * @returns {number} - 加成率
 */
export function getBondCEBonusRate(traitValue) {
    return getTraitCEBonusRate(traitValue);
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
    const bondGrowth = servant.bondGrowth || [];

    // 可升级条件：1. 牵绊等级未达到最高等级；2. 不是待开放状态
    if (bondGrowth.length > 0 && friendshipRank < bondGrowth.length && !isBondPendingOpen(servant)) {
        return true;
    }

    return false;
}

/**
 * 仅作为敌方/剧情图鉴存在的单位（如盖提亚、Beast Ⅳ、Ｅ－玛丽等）：不可编入队伍
 * @param {Object} servant - 从者数据
 * @returns {boolean} 是否为仅供图鉴使用的剧情 NPC
 */
export function isNpcOnlyServant(servant) {
    if (!servant) return false;
    if (servant.type === 'enemyCollectionDetail') return true;
    const flags = servant.flags || [];
    return Array.isArray(flags) ? flags.includes('onlyUseForNpc') : String(flags).includes('onlyUseForNpc');
}

export function pillarBondFilter() {
    if (document.getElementById('exclude-bond-ten')?.checked) return 'excludeTen';
    return document.getElementById('include-capped-bond')?.checked ? 'includeCapped' : '';
}

export function excludedByPillarBond(servant, options) {
    const rank = Number(servant.friendshipRank);
    return (options?.excludeBondNine && rank === 9)
        || (options?.pillarBondFilter === 'excludeTen' && rank >= 10)
        || (options?.pillarBondFilter === 'includeCapped' && rank >= 15);
}

// 只预估梦火开放后的收益，不改动实际开放等级和本地结算上限。
export function canPlanBond(servant, options, mode) {
    if (isServantUpgradable(servant)) return true;
    const rank = Number(servant.friendshipRank);
    return mode === 'pillar' && options?.pillarBondFilter === 'includeCapped'
        && rank >= 10 && rank < 15 && servant.bondGrowth?.length > rank;
}

/**
 * 根据用户选项筛选从者池
 * @param {Array} allServants - 所有从者数据
 * @param {Object} userOptions - 用户筛选选项
 * @returns {Array} 筛选后的从者池
 */
export function filterServantsByUserOptions(allServants, userOptions, mode = 'normal') {
    // 剧情 NPC 图鉴单位一律不参与组队规划：它们的 Cost 为 0，若不剔除会被优化器当成「零成本战力」选进队伍
    const strict = mode === 'pillar' && (userOptions?.excludeBondNine || userOptions?.pillarBondFilter);
    const poolWithoutNpc = allServants.filter(servant => !isNpcOnlyServant(servant)
        && isServantAllowedInMode(servant, mode)
        && (!strict || !excludedByPillarBond(servant, userOptions)));
    const canEarn = servant => canPlanBond(servant, userOptions, mode);
    let filteredServants = poolWithoutNpc;

    const servantFilter = userOptions && userOptions.servantFilter;
    if (['all', 'owned', 'ownedUpgradableOr15', 'ownedUpgradable'].includes(servantFilter)) {
        if (servantFilter !== 'all') {
            // 四项范围依次收窄：全部 → 已拥有 → 已拥有且(可升级或15绊+) → 已拥有且可升级
            let owned = filteredServants.filter(servant => servant.status === '2');
            if (servantFilter === 'ownedUpgradable') {
                owned = owned.filter(canEarn);
            } else if (servantFilter === 'ownedUpgradableOr15') {
                owned = owned.filter(servant => canEarn(servant)
                    || Number(servant.friendshipRank) >= 15);
            }
            filteredServants = owned;
            if (!strict && filteredServants.length === 0) {
                console.warn('⚠️ 筛选后从者池为空，将使用柱子战/当前模式允许的所有从者');
                filteredServants = poolWithoutNpc;
            }
        }
        return filteredServants;
    }

    // 兼容旧版 servantOwned / servantUpgradable 组合（测试与外部调用）
    if (userOptions.servantOwned || userOptions.servantUpgradable) {
        if (userOptions.servantOwned) {
            filteredServants = filteredServants.filter(servant => servant.status === '2');
        }
        if (userOptions.servantUpgradable) {
            filteredServants = filteredServants.filter(canEarn);
        }
        if (!strict && filteredServants.length === 0) {
            console.warn('⚠️ 筛选后从者池为空，将使用所有从者');
            filteredServants = poolWithoutNpc;
        }
    }

    return filteredServants;
}

function findCatalogTypeForCE(ce, catalog) {
    if (!catalog || !Array.isArray(catalog.types)) return null;
    const server = getActiveGameServer();
    const types = catalog.types.filter(type => !type.server || type.server === server);
    if (ce.type === 'trait') {
        return types.find(type => {
            const traitKey = type.traitKey || (type.traits && type.traits.length === 1 ? type.traits[0] : '');
            return traitKey === ce.trait;
        }) || null;
    }
    if (ce.type !== 'universal') return null;
    const direct = Number(ce.directBonus ?? ce.direct ?? 0);
    const rate = ce.bonusRate !== undefined ? Number(ce.bonusRate) * 100 : NaN;
    return types.find(type => {
        if (type.traitKey) return false;
        if (Number(type.direct || 0) !== direct) return false;
        if (Number(type.cost) !== Number(ce.cost)) return false;
        return !Number.isFinite(rate) || Math.abs(Number(type.rate || 0) - rate) < 1e-6;
    }) || null;
}

function getCEForMode(ce, catalog, mode) {
    const type = findCatalogTypeForCE(ce, catalog);
    if (!type) return {ce, known: false};
    const restricted = restrictCETypeForMode(type, mode);
    if (!restricted) return {ce: null, known: true};
    const collectionNos = Array.isArray(restricted.collectionNos) && restricted.collectionNos.length > 0
        ? [...restricted.collectionNos]
        : null;
    const equipFaces = Array.isArray(restricted.equipFaces) ? restricted.equipFaces : [];
    const equipFaceLocals = Array.isArray(restricted.equipFaceLocals) ? restricted.equipFaceLocals : [];
    // 特性礼装同类型多张时（如 FSN 从者加成）不指定单张图，继续显示文字名称
    const equipFace = ce.type === 'trait' && equipFaces.length !== 1 ? '' : (equipFaces[0] || '');
    const equipFaceLocal = ce.type === 'trait' && equipFaces.length !== 1 ? '' : (equipFaceLocals[0] || '');
    return {
        ce: {
            ...ce,
            ...(collectionNos ? {collectionNos} : {}),
            ...(equipFace ? {equipFace} : {}),
            ...(equipFaceLocal ? {equipFaceLocal} : {})
        },
        known: true,
        maxAllowed: collectionNos ? collectionNos.length : undefined
    };
}

/**
 * 构建己方礼装池（包含通用加成礼装和特性加成礼装）
 * @param {Object} userOptions - 用户选项
 * @returns {Array} 礼装池数组
 */
export function buildOwnCEPool(userOptions, mode = 'normal') {
    // 这里只负责「用户勾选后有哪些礼装」，不做优化剪枝；
    // 被支配的低加成礼装由 Worker 在计算开始时整池剔除。
    const cePool = [];
    const catalog = typeof window !== 'undefined' ? window.bondCECatalog : null;
    const pushCopies = (ce, count) => {
        const info = getCEForMode(ce, catalog, mode);
        if (!info.ce || count <= 0) return;
        const maxCopies = info.maxAllowed === undefined ? count : Math.min(count, info.maxAllowed);
        for (let i = 0; i < maxCopies; i++) cePool.push({...info.ce});
    };

    // 添加 Chaldea Lunchtime
    if (userOptions.ownLunch !== false) {
        pushCopies({
            type: 'universal',
            universalType: 'chaldea_lunchtime',
            name: UNIVERSAL_BOND_CES.chaldea_lunchtime.name,
            bonusRate: UNIVERSAL_BOND_CES.chaldea_lunchtime.bonusRate,
            cost: UNIVERSAL_BOND_CES.chaldea_lunchtime.cost || 12
        }, UNIVERSAL_BOND_CES.chaldea_lunchtime.maxCount);
    }

    // 添加牵绊 5% 通用加成礼装
    if (userOptions.ownBond5 !== false) {
        const ownBond5Max = userOptions.ownBond5Max || 5;
        pushCopies({
            type: 'universal',
            universalType: 'bond_5_ce',
            name: UNIVERSAL_BOND_CES.bond_5_ce.name,
            bonusRate: UNIVERSAL_BOND_CES.bond_5_ce.bonusRate,
            cost: UNIVERSAL_BOND_CES.bond_5_ce.cost || 12
        }, ownBond5Max);
    }

    // 2.5% 通用礼装：最多 3 张，页面上可选实际张数
    if (userOptions.ownUniversal25 !== false) {
        const config = UNIVERSAL_BOND_CES.universal_2_5;
        if (config) {
            const max = Math.max(1, Math.min(config.maxCount || 3, userOptions.ownUniversal25Max || config.maxCount || 3));
            pushCopies({
                type: 'universal',
                universalType: 'universal_2_5',
                name: config.name,
                bonusRate: config.bonusRate,
                cost: config.cost || 12
            }, max);
        }
    }

    // 2% 通用礼装（英灵极点系列）：最多 12 张，页面上可选实际张数
    if (userOptions.ownBond2 !== false) {
        const config = UNIVERSAL_BOND_CES.bond_2_ce;
        if (config) {
            const max = Math.max(1, Math.min(config.maxCount || 12, userOptions.ownBond2Max || 6));
            pushCopies({
                type: 'universal',
                universalType: 'bond_2_ce',
                name: config.name,
                bonusRate: config.bonusRate,
                cost: config.cost || 9
            }, max);
        }
    }

    // 英灵肖像：固定 +50 羁绊点，最多只能获得 1 张
    if (userOptions.ownPortrait !== false) {
        const portraitConfig = UNIVERSAL_BOND_CES.hero_portrait;
        pushCopies({
            type: 'universal',
            universalType: 'hero_portrait',
            name: portraitConfig.name,
            directBonus: portraitConfig.directBonus,
            cost: portraitConfig.cost || 5
        }, 1);
    }

    // 添加牵绊特性加成礼装（仅添加用户勾选的）
    getTraitCEChoices().forEach(choice => {
        const checkbox = document.getElementById(`trait-${choice.key}`);
        const isChecked = checkbox?.checked ?? true;
        if (isChecked) {
            pushCopies({
                type: 'trait',
                trait: choice.key,
                name: choice.name,
                bonusRate: choice.bonusRate,
                cost: choice.cost
            }, 1);
        }
    });

    return cePool;
}

function getActiveGameServer() {
    return (typeof window !== 'undefined' && window.currentGameServer === 'JP') ? 'JP' : 'CN';
}

/**
 * 当前服务器可用的特性礼装选项：静态表 + 该服务器礼装目录里新增的特性礼装。
 * 这样日服新增的中立/剑阶/杀阶/狂阶等羁绊礼装也能出现在勾选列表和己方礼装池中。
 */
export function getTraitCEChoices() {
    const server = getActiveGameServer();
    const choices = new Map();
    for (const [traitKey, config] of Object.entries(BOND_CE_TRAIT_MAP || {})) {
        choices.set(traitKey, {
            key: traitKey,
            name: getTraitCEName(traitKey),
            bonusRate: getTraitCEBonusRate(traitKey),
            cost: (config && config.cost) || 12
        });
    }
    const catalog = typeof window !== 'undefined' ? window.bondCECatalog : null;
    for (const type of (catalog && Array.isArray(catalog.types) ? catalog.types : [])) {
        if (type.server && type.server !== server) continue;
        const traitKey = type.traitKey || (type.traits && type.traits.length === 1 ? type.traits[0] : '');
        if (!traitKey || choices.has(traitKey)) continue;
        const rate = Number(type.rate) > 0 ? Number(type.rate) / 100 : getTraitCEBonusRate(traitKey);
        choices.set(traitKey, {
            key: traitKey,
            name: getTraitCEName(traitKey),
            bonusRate: rate,
            cost: Number(type.cost) || 12
        });
    }
    return [...choices.values()];
}

/**
 * 构建助战礼装池
 * @param {Object} userOptions - 用户选项
 * @returns {Array} 助战礼装池数组
 */
export function buildSupportCEPool(userOptions, mode = 'normal') {
    // 同上：这里只描述可选礼装，不做优化剪枝。
    const supportCEPool = [];

    // 有完整礼装目录时，助战池直接按目录生成；助战礼装一律 0 Cost。
    const catalog = typeof window !== 'undefined' ? window.bondCECatalog : null;
    if (catalog && Array.isArray(catalog.types) && catalog.types.length > 0) {
        const server = getActiveGameServer();
        const cesById = new Map((catalog.ces || [])
            .filter(ce => !ce.server || ce.server === server)
            .map(ce => [ce.id, ce]));
        const added = new Set();
        for (const rawType of catalog.types) {
            const type = restrictCETypeForMode(rawType, mode);
            if (!type) continue;
            if (type.server && type.server !== server) continue;
            const collectionNos = Array.isArray(type.collectionNos) ? [...type.collectionNos] : null;
            const equipFaces = Array.isArray(type.equipFaces) ? type.equipFaces : [];
            const equipFaceLocals = Array.isArray(type.equipFaceLocals) ? type.equipFaceLocals : [];
            const traitKey = type.traitKey || (type.traits && type.traits.length === 1 ? type.traits[0] : '');
            if (traitKey) {
                const checkbox = document.getElementById(`trait-${traitKey}`);
                if (checkbox && !checkbox.checked) continue;
                if (added.has(`trait:${traitKey}`)) continue;
                added.add(`trait:${traitKey}`);
                supportCEPool.push({
                    type: 'trait',
                    trait: traitKey,
                    name: getTraitCEName(traitKey),
                    bonusRate: (Number(type.rate) || 0) / 100,
                    cost: 0,
                    ...(collectionNos ? {collectionNos} : {}),
                    ...(type.ids && type.ids.length === 1 && equipFaces[0] ? {equipFace: equipFaces[0]} : {}),
                    ...(type.ids && type.ids.length === 1 && equipFaceLocals[0] ? {equipFaceLocal: equipFaceLocals[0]} : {})
                });
                continue;
            }

            const rate = Number(type.rate) || 0;
            const direct = Number(type.direct) || 0;
            let universalType = '';
            if (direct > 0) {
                if (userOptions.supportPortrait === false) continue;
                universalType = 'hero_portrait';
            } else if (rate === 10) {
                if (userOptions.supportLunch === false) continue;
                universalType = 'chaldea_lunchtime';
            } else if (rate === 5) {
                const ids = type.ids || [];
                // 目录里旧数据可能缺 supportRate（例如早期只按中文文案提取导致日服条目漏字段），
                // 这里用 id / collectionNo 再兜底一次，确保午茶始终被识别出来
                const isTeaCE = ce => !!ce && (
                    !!ce.supportRate
                    || Number(ce.collectionNo) === CHALDEA_TEATIME_COLLECTION_NO
                    || Number(ce.id) === CHALDEA_TEATIME_CE_ID
                );
                const teaId = ids.find(id => isTeaCE(cesById.get(id)));
                const hasTea = !!teaId;
                const hasPlain = ids.some(id => !isTeaCE(cesById.get(id)));
                if (hasTea && userOptions.supportTea !== false && !added.has('universal:chaldea_teatime')) {
                    added.add('universal:chaldea_teatime');
                    const config = UNIVERSAL_BOND_CES.chaldea_teatime;
                    const teaIndex = Array.isArray(type.ids) ? type.ids.indexOf(teaId) : -1;
                    const teaFace = teaIndex >= 0 ? equipFaces[teaIndex] : '';
                    const teaFaceLocal = teaIndex >= 0 ? equipFaceLocals[teaIndex] : '';
                    supportCEPool.push({
                        type: 'universal',
                        universalType: 'chaldea_teatime',
                        name: config.name,
                        ownBonusRate: config.ownBonusRate,
                        supportBonusRate: config.supportBonusRate,
                        cost: 0,
                        ...(collectionNos ? {collectionNos} : {}),
                        ...(teaFace ? {equipFace: teaFace} : {}),
                        ...(teaFaceLocal ? {equipFaceLocal: teaFaceLocal} : {})
                    });
                }
                if (hasPlain && userOptions.supportBond5 !== false && !added.has('universal:bond_5_ce')) {
                    added.add('universal:bond_5_ce');
                    const config = UNIVERSAL_BOND_CES.bond_5_ce;
                    supportCEPool.push({
                        type: 'universal',
                        universalType: 'bond_5_ce',
                        name: config.name,
                        bonusRate: config.bonusRate,
                        cost: 0,
                        ...(collectionNos ? {collectionNos} : {})
                    });
                }
                continue;
            } else if (rate === 2.5) {
                if (userOptions.supportUniversal25 === false) continue;
                universalType = 'universal_2_5';
            } else if (rate === 2) {
                if (userOptions.supportBond2 === false) continue;
                universalType = 'bond_2_ce';
            } else {
                universalType = `catalog_${type.ids?.[0] || rate}`;
            }
            if (added.has(`universal:${universalType}`)) continue;
            added.add(`universal:${universalType}`);
            const config = UNIVERSAL_BOND_CES[universalType];
            supportCEPool.push({
                type: 'universal',
                universalType,
                name: config?.name || type.names?.[0] || universalType,
                ...(direct > 0 ? {directBonus: direct} : {}),
                ...(config ? {
                    ...(config.bonusRate !== undefined ? {bonusRate: config.bonusRate} : {}),
                    ...(config.ownBonusRate !== undefined ? {ownBonusRate: config.ownBonusRate} : {}),
                    ...(config.supportBonusRate !== undefined ? {supportBonusRate: config.supportBonusRate} : {})
                } : {bonusRate: rate / 100}),
                cost: 0,
                ...(collectionNos ? {collectionNos} : {}),
                ...(equipFaces[0] ? {equipFace: equipFaces[0]} : {}),
                ...(equipFaceLocals[0] ? {equipFaceLocal: equipFaceLocals[0]} : {})
            });
        }
        return supportCEPool;
    }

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
                    bonusRate: getTraitCEBonusRate(traitKey),
                    cost: config.cost || 12
                });
            }
        });
    }

    // 英灵肖像：助战携带时同样给全队固定 +50
    if (userOptions.supportPortrait !== false) {
        const portraitConfig = UNIVERSAL_BOND_CES.hero_portrait;
        supportCEPool.push({
            type: 'universal',
            universalType: 'hero_portrait',
            name: portraitConfig.name,
            directBonus: portraitConfig.directBonus,
            cost: portraitConfig.cost || 5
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

    // 助战 5% 通用礼装（助战只带 1 张）
    if (userOptions.supportBond5 !== false) {
        const config = UNIVERSAL_BOND_CES.bond_5_ce;
        supportCEPool.push({
            type: 'universal',
            universalType: 'bond_5_ce',
            name: config.name,
            bonusRate: config.bonusRate,
            cost: config.cost || 12
        });
    }

    // 助战也可携带 2.5% 通用礼装
    if (userOptions.supportUniversal25 !== false) {
        const config = UNIVERSAL_BOND_CES.universal_2_5;
        if (config) {
            supportCEPool.push({
                type: 'universal',
                universalType: 'universal_2_5',
                name: config.name,
                bonusRate: config.bonusRate,
                cost: config.cost || 12
            });
        }
    }

    // 助战也可携带 2% 通用礼装（英灵极点系列）
    if (userOptions.supportBond2 !== false) {
        const config = UNIVERSAL_BOND_CES.bond_2_ce;
        if (config) {
            supportCEPool.push({
                type: 'universal',
                universalType: 'bond_2_ce',
                name: config.name,
                bonusRate: config.bonusRate,
                cost: config.cost || 9
            });
        }
    }

    for (const ce of supportCEPool) ce.cost = 0;
    return supportCEPool;
}

/**
 * 读取用户选项（统一入口）
 * @returns {Object} 用户选项对象
 */
export function readUserOptions() {
    let ownBond5MaxVal = parseInt(document.getElementById('own-bond5-max')?.value) || 5;

    // 5% 通用礼装上限：普通/戴冠战统一 5 张（游戏里也只有 5 张 5% 通用礼装）
    const currentMax = 5;
    if (ownBond5MaxVal > currentMax) {
        ownBond5MaxVal = currentMax;
    }
    if (ownBond5MaxVal < 1) {
        ownBond5MaxVal = 1;
    }

    // 2.5% 通用礼装最多 3 张
    let ownUniversal25Max = parseInt(document.getElementById('own-universal-2_5-max')?.value) || 3;
    ownUniversal25Max = Math.max(1, Math.min(3, ownUniversal25Max));

    // 2% 通用礼装（英灵极点系列）：普通 6；戴冠战 = 6 从者位 + 1 额外礼装位 = 7；柱子战 = 6 从者位 × 2 = 12
    const bond2ModeMax = window.currentTeamMode === 'grand' ? 7 : (window.currentTeamMode === 'pillar' ? 12 : 6);
    let ownBond2Max = parseInt(document.getElementById('own-bond-2-max')?.value) || 6;
    ownBond2Max = Math.max(1, Math.min(bond2ModeMax, ownBond2Max));
    const servantFilter = document.getElementById('servant-filter-select')?.value || 'ownedUpgradable';

    // 英灵肖像最多只能获得 1 张，这里不再需要数量选项
    return {
        // 礼装选项
        ownLunch: document.getElementById('own-lunch')?.checked ?? true,
        ownBond5: document.getElementById('own-bond5')?.checked ?? true,
        ownBond5Max: ownBond5MaxVal,
        ownPortrait: document.getElementById('own-portrait')?.checked ?? true,
        ownUniversal25: document.getElementById('own-universal-2_5')?.checked ?? true,
        ownUniversal25Max,
        ownBond2: document.getElementById('own-bond-2')?.checked ?? true,
        ownBond2Max,
        supportTea: document.getElementById('support-tea')?.checked ?? true,
        supportLunch: document.getElementById('support-lunch')?.checked ?? true,
        supportBond5: document.getElementById('support-bond5')?.checked ?? true,
        supportPortrait: document.getElementById('support-portrait')?.checked ?? true,
        supportUniversal25: document.getElementById('support-universal-2_5')?.checked ?? true,
        supportBond2: document.getElementById('support-bond-2')?.checked ?? true,
        // 关卡基础羁绊（固定值礼装与取整用）
        baseBond: Math.max(1, parseInt(document.getElementById('base-bond')?.value, 10) || DEFAULT_BASE_BOND),
        // 从者筛选（四选一，范围依次收窄）：all → owned → ownedUpgradableOr15 → ownedUpgradable
        servantFilter,
        excludeBondNine: !!document.getElementById('exclude-bond-nine')?.checked,
        pillarBondFilter: pillarBondFilter(),
        // 兼容旧调用方的布尔字段（实际筛选以 servantFilter 为准）
        servantOwned: servantFilter !== 'all',
        servantUpgradable: servantFilter === 'ownedUpgradable' || servantFilter === 'ownedUpgradableOr15',
        disableFriendSupport: document.getElementById('disable-friend-support')?.checked ?? false,
        useTeaPot: document.getElementById('use-tea-pot')?.checked ?? false,
        // 活动加成选项 (收集所有当前被勾选的活动 ID)
        // 形态契约：字符串数组。同一个对象既要原样发给优化器，又要喂给结算函数，
        // 不能再是集合，否则调用方必须先在原地把它换掉才能发出去
        activeEventIds: (() => {
            const ids = new Set();
            document.querySelectorAll('.limit-event-chk, .campaign-event-chk').forEach(chk => {
                if (chk.checked && chk.dataset.eventId) {
                    ids.add(String(chk.dataset.eventId));
                }
            });
            return [...ids];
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
    const allowUnowned = userOptions && (userOptions.servantFilter === 'all' || userOptions.servantOwned === false);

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

    // 当前服务器可用的特性礼装筛选项（含日服新增）
    const bondCeTraits = getTraitCEChoices().map(choice => ({
        value: choice.key,
        name: choice.name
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
}

/**
 * 队伍成员的从者 Cost：优先使用其形态 Cost（玛修灵衣可能是 16），
 * 没有 formKey 时（随机队伍）退回第一个形态 / 基础 Cost
 * @param {Object} member - { servant, formKey, isSupport }
 * @param {string} [mode] 队伍模式；不传时页面侧回退 window.currentTeamMode
 * @returns {number}
 */
export function getTeamMemberCost(member, mode) {
    if (!member || !member.servant || member.isSupport) return 0;
    const forms = getServantForms(member.servant, mode);
    const form = member.formKey
        ? (forms.find(item => item.k === member.formKey) || forms[0])
        : forms[0];
    return Number(form && form.c) || 0;
}

/**
 * 计算队伍的总 cost
 * @param {Array} team - 队伍数组，包含最多 6 个从者 + 礼装组合对象
 *                      每个元素结构：{ servant: {...}, ce: {...}, extraCE: {...}, isSupport: boolean }
 * @returns {Object} - 包含总 cost 和详细计算信息
 */
export function calculateTeamCost(team, mode) {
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

        // 获取从者的 cost（按所选形态计算，助战为 0）
        const servantCost = getTeamMemberCost(teamMember, mode);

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
 * @param {string} selectedClass - 戴冠战选定职阶（含 extra1/extra2 分组）
 * @param {Function} [classMatcher] - 职阶匹配函数，缺省按 selectedClass 精确比较；
 *                                    戴冠战的 ExtraⅠ/Ⅱ 是对个多职阶分组，由调用方传入分组匹配
 * @returns {Object} - 验证结果
 */
export function validateTeam(team, mode = 'normal', selectedClass = 'saber', classMatcher = null) {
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

    // 同人物互斥：岸波白野 男/女 不能同时上场（只限制己方，助战占位不算）
    const exclusiveConflict = findExclusiveConflict(ownServants.map(s => s.servant?.id || s.id));
    if (exclusiveConflict) {
        return { valid: false, error: `${exclusiveConflict.group} 的男/女版本不能同时进己方队伍` };
    }

    // 戴冠战模式校验（初始条件：全队限定所选职阶/分组 + 必含该分组的冠位从者）
    // - 全队必须都在所选职阶（七骑单职阶）或 ExtraⅠ/Ⅱ 分组内
    // - 七骑按游戏设定单职阶只有 1 个冠位王座，数据上不会出现第二名（出现即数据异常，拦截）
    // - ExtraⅠ/Ⅱ 分组可能存在 2 名同组冠位，允许同时上场；但只有 1 个额外礼装位生效
    //   （额外槽按初始条件上限由优化器发放，这里不校验礼装位）
    if (mode === 'grand') {
        const matchesClass = typeof classMatcher === 'function'
            ? classMatcher
            : (className) => className === selectedClass;
        const ownServantsList = ownServants.map(m => m.servant).filter(Boolean);
        const offGroup = ownServantsList.find(s => !matchesClass(s.className));
        if (offGroup) {
            return { valid: false, error: `戴冠战队伍中只能使用所选职阶/分组的从者：${offGroup.name || offGroup.id}` };
        }
        const grandServants = ownServantsList.filter(s => s.isGrandSvt === true || s.isGrandSvt === 'true' || s.isGrandSvt === 1 || s.isGrandSvt === '1');
        if (grandServants.length === 0) {
            const classNames = { saber: 'Saber', archer: 'Archer', lancer: 'Lancer', rider: 'Rider', caster: 'Caster', assassin: 'Assassin', berserker: 'Berserker' };
            const chClass = classNames[selectedClass] || selectedClass;
            return { valid: false, error: `戴冠战队伍中必须包含 1 个所选职阶 (${chClass}) 的己方冠位从者` };
        }
        if (SEVEN_CLASSES.has(selectedClass) && grandServants.length > 1) {
            return { valid: false, error: '单职阶（前七骑）只能有 1 个冠位从者' };
        }
    }

    return { valid: true, error: null };
}

/**
 * 在没有显式 formKey 时（随机队伍、旧数据），按当前特性礼装挑选收益最高的形态
 * @param {Object} servant
 * @param {Array<{trait:string}>} traitCEList
 * @returns {Object} 形态对象
 */
function pickBestFormForCraftEssences(servant, traitCEList, mode) {
    const forms = getServantForms(servant, mode);
    if (forms.length <= 1) return forms[0];

    let best = forms[0];
    let bestScore = -Infinity;
    for (const form of forms) {
        let score = 0;
        for (const ce of traitCEList) {
            if (matchesBondCETrait(ce.trait, form.t, servant.className, servant.id)) {
                score += getTraitCEBonusRate(ce.trait);
            }
        }
        if (score > bestScore) {
            bestScore = score;
            best = form;
        }
    }
    return best;
}

/**
 * 计算队伍的总牵绊获取量（包含通用加成礼装）
 * @param {Array} team - 队伍数组，包含最多 6 个从者 + 礼装组合对象
 *                      每个元素结构：{ servant: {...}, ce: {...}, isSupport: boolean }
 * @returns {Object} - 包含总牵绊获取量和详细计算信息
 */
export function calculateTeamBondGain(team, userOptions = null, partyProviders = null) {
    if (!team || !Array.isArray(team)) {
        return {
            totalBondGain: 0,
            totalPoints: 0,
            details: [],
            error: '无效的队伍数据'
        };
    }

    const opts = userOptions || readUserOptions();
    const mode = resolveTeamMode(opts);
    // 占星茶壶只在最终点数上统一 ×2，不参与任何中间取整与加成步骤
    const pointMultiplier = opts.useTeaPot ? 2 : 1;
    // 终章柱子战：玛修算作第二部主线，己方编成里真有玛修时「占星的旅途」给全队 +20%
    const mashMainStoryPercent = mode === 'pillar' && team.some(m => m && !m.isSupport && m.servant
        && String(m.servant.id) === MASH_SERVANT_ID) ? MASH_PILLAR_MAIN_STORY_PERCENT : 0;
    const baseBond = Math.max(1, Number(opts && opts.baseBond) || DEFAULT_BASE_BOND);
    // 数组还是集合、元素是字符串还是数字都吃：在此按字符串归一
    const activeIds = new Set(Array.from((opts && opts.activeEventIds) || []).map(String));
    const currentEvents = window.currentEvents || [];
    const memberCount = Math.min(team.length, TEAM_SIZE);
    const details = [];

    // 全队型活动加成（evt.partyBonus）：提供者在队时全队生效，与 Worker 的 partyStates 同一口径。
    // 显式传入 partyProviders（优化器 payload）优先；否则从当前勾选活动自动收集（页面展示路径）
    const partyPercentBySvt = new Map();
    const providerList = partyProviders == null
        ? (() => {
            const list = [];
            currentEvents.forEach(evt => {
                if (!activeIds.has(String(evt.id)) || !Array.isArray(evt.partyBonus)) return;
                evt.partyBonus.forEach(item => {
                    if (item && item.svtId) list.push({svtId: item.svtId, percent: Number(item.value) || 0});
                });
            });
            return list;
        })()
        : partyProviders;
    for (const item of providerList) {
        if (!item) continue;
        const id = String(item.svtId);
        const pct = Number(item.percent ?? item.value) || 0;
        partyPercentBySvt.set(id, (partyPercentBySvt.get(id) || 0) + pct);
    }
    let partyPercentPoints = 0;
    if (partyPercentBySvt.size > 0) {
        const ownIds = new Set();
        for (let i = 0; i < memberCount; i++) {
            const m = team[i];
            if (m && m.servant && !m.isSupport) ownIds.add(String(m.servant.id));
        }
        for (const [id, pct] of partyPercentBySvt) {
            if (ownIds.has(id)) partyPercentPoints += pct;
        }
    }

    // 1. 收集队伍中所有牵绊礼装。特性礼装的效果对全体匹配成员生效，与佩戴者无关
    const traitCEList = [];
    const universalCEs = [];
    for (let i = 0; i < memberCount; i++) {
        const member = team[i];
        if (!member || !member.servant) continue;
        const position = i + 1;
        const isSupport = !!member.isSupport;
        for (const ce of [member.ce, member.extraCE]) {
            if (!ce) continue;
            if (ce.trait) {
                traitCEList.push({trait: ce.trait, position, isSupport, isExtra: ce === member.extraCE});
            }
            if (UNIVERSAL_BOND_CES[ce.universalType]) {
                universalCEs.push({
                    ...UNIVERSAL_BOND_CES[ce.universalType],
                    universalType: ce.universalType,
                    isSupport,
                    position,
                    isExtra: ce === member.extraCE
                });
            }
        }
    }

    // 2. 解析每个己方成员使用的形态：优化器回传了 formKey 就用它，
    //    否则按队伍当前的特性礼装挑选收益最高的形态（随机队伍/旧数据会走这里）
    const formByIndex = new Map();
    for (let i = 0; i < memberCount; i++) {
        const member = team[i];
        if (!member || !member.servant || member.isSupport) continue;
        const form = member.formKey
            ? findServantForm(member.servant, member.formKey, mode)
            : pickBestFormForCraftEssences(member.servant, traitCEList, mode);
        formByIndex.set(i, form);
    }

    // 3. 特性礼装：按形态特性匹配，累计每个己方成员的加成
    const servantCEBonusMap = new Map();
    for (const ceInfo of traitCEList) {
        const bonusRate = getBondCEBonusRate(ceInfo.trait);
        for (let i = 0; i < memberCount; i++) {
            const member = team[i];
            if (!member || !member.servant || member.isSupport) continue;
            const form = formByIndex.get(i);
            if (!matchesBondCETrait(ceInfo.trait, form.t, member.servant.className, member.servant.id)) continue;

            const list = servantCEBonusMap.get(member.servant.id) || [];
            list.push({trait: ceInfo.trait, bonus: bonusRate, ceIndex: ceInfo.position, isUniversal: false});
            servantCEBonusMap.set(member.servant.id, list);
        }
    }

    // 4. 通用礼装：无条件加成，对每个己方成员各计一次；固定值礼装单独累加进 direct 项
    let directTotal = 0;
    const directBonusList = [];
    for (const universalCE of universalCEs) {
        const bonusRate = getUniversalCEBonusValue(universalCE, universalCE.isSupport);
        const directBonus = getCEDirectValue(universalCE);
        if (directBonus > 0) {
            directTotal += directBonus;
            directBonusList.push({name: universalCE.name, direct: directBonus});
            continue;
        }
        for (let i = 0; i < memberCount; i++) {
            const member = team[i];
            if (!member || !member.servant || member.isSupport) continue;
            const list = servantCEBonusMap.get(member.servant.id) || [];
            list.push({
                universalName: universalCE.name,
                universalType: universalCE.universalType || '',
                bonus: bonusRate,
                ceIndex: universalCE.position,
                isUniversal: true
            });
            servantCEBonusMap.set(member.servant.id, list);
        }
    }

    // 5. 位次与 15+ 绊（辐射被动：达到 15 绊即获得，16 绊上限下依然生效）计数
    const supportPosition = team.findIndex(m => m && m.isSupport);
    const isSupportInFront = supportPosition !== -1 && supportPosition < 3;
    const supportBonusForTeam = isSupportInFront ? 0.04 : 0.0;
    const bond15Count = team.filter(m => m && !m.isSupport && m.servant && Number(m.servant.friendshipRank) >= 15).length;

    let adjustedTotalBondGain = 0;
    let totalPoints = 0;

    // 6. 逐个己方成员结算
    for (let i = 0; i < memberCount; i++) {
        const member = team[i];
        if (!member || !member.servant) continue;
        const position = i + 1;

        if (member.isSupport) {
            details.push({
                index: position,
                servantId: member.servant.id,
                servantName: member.servant.name || `从者${member.servant.id}`,
                isSupport: true,
                ceBonusList: [],
                totalCeBonus: 0,
                note: '助战从者',
                isFrontRow: false,
                frontRowBonus: 1.0,
                formKey: null,
                formName: '助战从者',
                percentPoints: 0,
                points: 0
            });
            continue;
        }

        const servant = member.servant;
        const form = formByIndex.get(i) || {
            k: 'default',
            n: '默认',
            c: Number(servant.cost) || 0,
            t: []
        };
        const ceBonusList = servantCEBonusMap.get(servant.id) || [];
        const totalCeBonus = ceBonusList.reduce((sum, item) => sum + item.bonus, 0);
        const traitCEBonusList = ceBonusList.filter(item => !item.isUniversal);
        const universalCEBonusList = ceBonusList.filter(item => item.isUniversal);

        const isFrontRow = position <= 3;
        const frontRowBonus = isFrontRow ? 1.2 : 1.0;
        const finalMultiplier = frontRowBonus + supportBonusForTeam;

        const isUpgradable = canPlanBond(servant, opts, mode);
        // 15 绊被动：15 绊可升级者自己也享受自己的 +25%（游戏实测口径）。
        // 16 绊上限开放后 15 绊从者可继续升级（isUpgradable=true），自身也参与收益计算。
        const radiationCountForSelf = bond15Count;
        const svtBond15Bonus = isUpgradable ? bond15Count * 0.25 : 0;

        // 活动加成统一换算成百分点（1300 → +30），与特性礼装同一乘区（已实测确认是加算）
        let eventBonusPercent = 0;
        currentEvents.forEach(evt => {
            if (!activeIds.has(String(evt.id)) || !Array.isArray(evt.campaigns)) return;
            evt.campaigns.forEach(camp => {
                const isFriendship = camp.target === 'questFriendship' || camp.target === 'friendship';
                if (!isFriendship || !Array.isArray(camp.targetIds) || !camp.targetIds.includes(servant.id)) return;
                if (!camp.value) return;
                eventBonusPercent += camp.calcType === 'multiplication'
                    ? (camp.value / 1000 - 1) * 100
                    : camp.value;
            });
        });

        const earnsBond = isUpgradable;
        // 浮点百分比会有 44.99999999999999 这种误差，直接 floor 会少 1 点基础羁绊；
        // 先按 1e-6 精度归一（仍保留 2.5% 这类小数加成）
        const percentPoints = Math.round((totalCeBonus + partyPercentPoints / 100 + eventBonusPercent / 100
            + mashMainStoryPercent / 100) * 100 * 1e6) / 1e6;
        // 固定值（英灵肖像 +50）在位次倍率之后结算，不会被前排/助战倍率放大
        const points = earnsBond
            ? computeServantPoints({
                baseBond,
                percent: percentPoints,
                direct: directTotal,
                radiationCount: radiationCountForSelf,
                rowMultiplier: finalMultiplier,
                pointMultiplier
            })
            : 0;

        // 兼容旧的"倍率"显示口径
        let finalBondGain = (1 + totalCeBonus + svtBond15Bonus + partyPercentPoints / 100 + eventBonusPercent / 100
            + mashMainStoryPercent / 100) * finalMultiplier;
        if (!earnsBond) finalBondGain = 0;
        else finalBondGain *= pointMultiplier;

        adjustedTotalBondGain += finalBondGain;
        totalPoints += earnsBond ? points : 0;

        const note = !earnsBond
            ? '牵绊已达上限，无经验收益'
            : (totalCeBonus > 0 ? `受到 ${ceBonusList.length} 张礼装加成` : '无加成');

        details.push({
            index: position,
            servantId: servant.id,
            servantName: servant.name || `从者${servant.id}`,
            isSupport: false,
            ceBonusList,
            traitCEBonusList,
            universalCEBonusList,
            totalCeBonus,
            note,
            isFrontRow,
            frontRowBonus: earnsBond ? finalMultiplier : 0,
            formKey: form.k,
            formName: form.n,
            percentPoints,
            directPoints: directTotal,
            directBonusList,
            points: earnsBond ? points : 0,
            bond15Bonus: svtBond15Bonus,
            eventBonus: eventBonusPercent / 100,
            mainStoryBonus: mashMainStoryPercent / 100,
            pointMultiplier,
            finalBondGain
        });
    }

    return {
        totalBondGain: adjustedTotalBondGain,
        totalPoints,
        baseBond,
        pointMultiplier,
        details,
        summary: {
            servantsCount: team.length,
            totalCEBonus: adjustedTotalBondGain,
            adjustedTotalBondGain,
            bondGainPercentage: `${(adjustedTotalBondGain * 100).toFixed(1)}%`,
            totalPoints,
            baseBond,
            frontRowBonusInfo: isSupportInFront ? '助战在前排：前排倍率 1.24 / 后排倍率 1.04' : '助战在后排：前排倍率 1.2 / 后排倍率 1.0'
        }
    };
}
