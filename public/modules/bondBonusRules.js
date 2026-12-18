// 牵绊礼装加成规则的唯一真值源
//
// 本模块只依赖 constants.js，不碰 document / localStorage / window，因此页面侧模块和
// Web Worker 可以 import 同一份：优化器的选人评分、图鉴侧的筛选与结算、随机组队的加分
// 全部走这里的实现，不再各自抄一遍规则表。改加成率只需动 constants.js，三处自动跟随。

import { BOND_CE_TRAIT_MAP, UNIVERSAL_BOND_CES } from './constants.js';

// 配置项缺字段时的兜底，仅此处出现，不要在调用方重复写死
const DEFAULT_TRAIT_BONUS_RATE = 0.2;
const TRAIT_KEY_ALIASES = {
    alignmentEvilAndStar: 'starOrEvil'
};
// 日服新增特性礼装统一按特性名称显示，而不是显示礼装卡名
const EXTRA_TRAIT_NAMES = {
    alignmentNeutral: '中立',
    saberClass: '剑阶',
    assassinClass: '杀阶',
    berserkerClass: '狂阶'
};
// 礼装生效对象的额外从者：原始数据 script.overwriteTvals 里可再加一组「从者编号」条件组。
// 迦勒底之人（No.2509）的「混沌且七骑士」效果第二组为从者 2801200（所罗门，被动「单独显现 E」）。
// Worker 内没有 window / 礼装目录，判定所需的白名单必须留在本模块里。
const EXTRA_SERVANT_ID_SETS = {
    chaoticAndSevenKnights: new Set([2801200])
};

export function canonicalTraitKey(trait) {
    return TRAIT_KEY_ALIASES[trait] || trait;
}

function findCatalogTraitType(trait) {
    if (typeof window === 'undefined' || !window.bondCECatalog || !Array.isArray(window.bondCECatalog.types)) return null;
    const server = window.currentGameServer === 'JP' ? 'JP' : 'CN';
    const key = canonicalTraitKey(trait);
    return window.bondCECatalog.types.find(type => (
        (!type.server || type.server === server)
        && (type.traitKey || (type.traits && type.traits.length === 1 ? type.traits[0] : '')) === key
    )) || null;
}

/**
 * 判定礼装形态：礼装池里的对象带 type，而队伍槽位上重新拼出的对象只有 trait / universalType
 * 字段。两种形态必须算出同一个加成值，否则调用方又会各自写一份分派逻辑。
 * @param {Object} ce
 * @returns {string} 'trait' | 'universal' | 原始 type（无礼装占位等）
 */
function resolveCEType(ce) {
    if (ce.type) return ce.type;
    if (ce.trait) return 'trait';
    if (ce.universalType) return 'universal';
    return 'unknown';
}

/**
 * 特性礼装对某个从者是否生效
 * @param {string} trait - 礼装要求的特性值（BOND_CE_TRAIT_MAP 的键）
 * @param {Array<string>} traits - 从者的全部特性名（含灵衣/再临附加的特性）
 * @param {string} className - 从者职阶，术阶/骑阶两张卡按职阶匹配
 * @param {string|number} [servantId] - 从者编号，用于判定 overwriteTvals 里按编号列出的额外生效对象
 * @returns {boolean}
 */
export function matchesBondCETrait(trait, traits, className, servantId) {
    const servantTraits = traits || [];
    trait = canonicalTraitKey(trait);

    switch (trait) {
        case 'casterClass':
            return className === 'caster';
        case 'riderClass':
            return className === 'rider';
        case 'saberClass':
            return className === 'saber';
        case 'assassinClass':
            return className === 'assassin';
        case 'berserkerClass':
            return className === 'berserker';
        case 'lawfulAndGood':
            return servantTraits.includes('alignmentLawful') && servantTraits.includes('alignmentGood');
        case 'lawfulAndFemale':
            return servantTraits.includes('alignmentLawful') && servantTraits.includes('genderFemale');
        case 'starOrEvil':
            return servantTraits.includes('attributeStar') || servantTraits.includes('alignmentEvil');
        case 'chaoticAndSevenKnights': {
            if (servantId !== undefined && servantId !== null) {
                const id = Number(servantId);
                if (EXTRA_SERVANT_ID_SETS.chaoticAndSevenKnights.has(id)) return true;
                // 页面侧可再参考礼装目录里 overwriteTvals 解析出的额外生效从者编号（Worker 侧没有目录，只靠上面的白名单）
                const catalogType = findCatalogTraitType('chaoticAndSevenKnights');
                if (catalogType && Array.isArray(catalogType.servantIds)
                    && catalogType.servantIds.some(extraId => Number(extraId) === id)) return true;
            }
            // 七骑士指七大标准职阶；数据里的 standardClassServant 与七骑士职阶完全一一对应
            return servantTraits.includes('alignmentChaotic') && servantTraits.includes('standardClassServant');
        }
        // 其余特性（兽科、活在当下的人类、持有灵衣、FSN 从者）都是数据里的真实特性名，直接查集合
        default:
            if (trait === 'alignmentNeutral') return servantTraits.includes('alignmentNeutral');
            return servantTraits.includes(trait);
    }
}

/**
 * 特性礼装自身的加成率（与佩戴者无关）
 * @param {string} trait
 * @returns {number}
 */
export function getTraitCEBonusRate(trait) {
    const key = canonicalTraitKey(trait);
    const config = BOND_CE_TRAIT_MAP[key];
    if (config && typeof config.bonusRate === 'number') return config.bonusRate;
    const catalogType = findCatalogTraitType(key);
    if (catalogType && Number(catalogType.rate) > 0) return Number(catalogType.rate) / 100;
    return DEFAULT_TRAIT_BONUS_RATE;
}

/**
 * 特性礼装显示名：优先静态译名；JP 新增特性从当前服务器礼装目录取名称。
 */
export function getTraitCEName(trait) {
    const key = canonicalTraitKey(trait);
    if (EXTRA_TRAIT_NAMES[key]) return EXTRA_TRAIT_NAMES[key];
    const config = BOND_CE_TRAIT_MAP[key];
    if (config) return typeof config === 'object' ? config.name : config;
    const catalogType = findCatalogTraitType(key);
    return catalogType?.names?.[0] || catalogType?.name || key;
}

/**
 * 通用加成礼装提供的无条件加成：午茶看挂在己方还是助战，其余卡双方一致
 * @param {Object} ce - 礼装对象，非通用礼装返回 0
 * @param {boolean} isSupport - 该礼装是否由助战携带
 * @returns {number}
 */
export function getUniversalCEBonusValue(ce, isSupport = false) {
    if (!ce || resolveCEType(ce) !== 'universal') return 0;

    const config = UNIVERSAL_BOND_CES[ce.universalType];
    if (!config) return typeof ce.bonusRate === 'number' ? ce.bonusRate : 0;

    if (isSupport && typeof config.supportBonusRate === 'number') return config.supportBonusRate;
    if (typeof config.ownBonusRate === 'number') return config.ownBonusRate;
    return config.bonusRate ?? 0;
}

/**
 * 礼装的固定羁绊点数（英灵肖像 +50）：直接加在点数的 direct 项上，与 baseBond 无关，
 * 不能和百分比加成换算成同一个数再合并
 * @param {Object} ce - 礼装对象
 * @returns {number} 固定加成点数
 */
export function getCEDirectValue(ce) {
    if (!ce) return 0;
    if (typeof ce.directBonus === 'number') return ce.directBonus;
    const config = ce.universalType ? UNIVERSAL_BOND_CES[ce.universalType] : null;
    return config && typeof config.directBonus === 'number' ? config.directBonus : 0;
}

/**
 * 一张礼装的百分比加成值（与佩戴者无关）：用于「加成值高的礼装优先发给加成高的从者」这类排序，
 * 以及把整池礼装的无条件/特性加成汇总为常数。固定值礼装这里返回 0，固定值请用 getCEDirectValue
 * @param {Object} ce - 礼装对象
 * @param {boolean} isSupport - 该礼装是否由助战携带（只影响午茶）
 * @returns {number}
 */
export function getCEBonusValue(ce, isSupport = false) {
    if (!ce) return 0;

    const ceType = resolveCEType(ce);
    if (ceType === 'trait') return getTraitCEBonusRate(ce.trait);
    if (ceType === 'universal') return getUniversalCEBonusValue(ce, isSupport);
    // 无礼装占位等其它形态
    return typeof ce.bonusRate === 'number' ? ce.bonusRate : 0;
}

/**
 * 按加成值降序返回礼装数组（不改动入参）
 * @param {Array<Object>} ces
 * @returns {Array<Object>}
 */
export function sortCEsByBonusValue(ces) {
    return [...ces].sort((a, b) => getCEBonusValue(b) - getCEBonusValue(a));
}
