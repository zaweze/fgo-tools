// 概念礼装图鉴：筛选、排序与展示辅助（纯逻辑，供页面与测试共用）

// 概念礼装分类：采用 fgo.wiki 礼装图鉴的展示口径，兼容 Atlas nice_equip 的 flags。
// 数据中每张礼装通常只有一个 flag；少数礼装按 collectionNo 覆写到与 Wiki 一致的类别。
export const CE_CATEGORY_DEFS = [
    {key: 'svtEquipFriendShip', label: '牵绊礼装'},
    {key: 'svtEquipEvent', label: '期间限定'},
    {key: 'svtEquipCampaign', label: '纪念礼装'},
    {key: 'svtEquipEventReward', label: '活动奖励'},
    {key: 'svtEquipChocolate', label: '情人节礼物'},
    {key: 'svtEquipManaExchange', label: '达芬奇工房'},
    {key: 'svtEquipDropBonus', label: '掉落加成'},
    {key: 'svtEquipExp', label: '经验礼装'},
    {key: 'permanent', label: '卡池常驻'},
    {key: 'storyLimited', label: '剧情限定'}
];

const CE_CATEGORY_KEYS = new Set(CE_CATEGORY_DEFS.map(def => def.key));
const DEFAULT_CE_CATEGORY = 'permanent';

const CE_CATEGORY_OVERRIDES = new Map([
    // 无 flag → 剧情限定（其余无 flag 礼装默认卡池常驻）
    ...[776, 816, 915, 1018, 1132, 1210, 1318, 1463, 1611, 1748, 1832, 2034, 2125, 2226]
        .map(no => [no, 'storyLimited']),
    // ManaExchange → 掉落加成
    ...[1527, 1564, 1583, 1590, 1591, 1603, 1604, 1618, 1619, 1664, 1665, 1694, 1695,
        1705, 1706, 1716, 1717, 1724, 1725, 1733, 1734, 1743, 1796, 1827, 1836, 1957, 2051]
        .map(no => [no, 'svtEquipDropBonus']),
    // ManaExchange → 活动奖励（「立于…之巅者」系列）
    ...[2232, 2239, 2264, 2403, 2404, 2442, 2472, 2494, 2510]
        .map(no => [no, 'svtEquipEventReward'])
]);

export function getCECategories(ce) {
    const collectionNo = Number(ce && ce.collectionNo);
    if (CE_CATEGORY_OVERRIDES.has(collectionNo)) return [CE_CATEGORY_OVERRIDES.get(collectionNo)];
    const flags = Array.isArray(ce && ce.flags)
        ? ce.flags
        : (ce && ce.flag ? [ce.flag] : []);
    const keys = flags.filter(flag => CE_CATEGORY_KEYS.has(flag));
    return keys.length > 0 ? keys : [DEFAULT_CE_CATEGORY];
}

export function getCECategoryLabel(ce) {
    const labels = getCECategories(ce).map(key => {
        const def = CE_CATEGORY_DEFS.find(item => item.key === key);
        return def ? def.label : '卡池常驻';
    });
    return [...new Set(labels)].join(' / ');
}

export function formatCEEffectDetail(detail) {
    return String(detail || '').replace(/\[最大解放\]/g, '').trim();
}

// lvMax > 1 的礼装可升级；lvMax = 1 的经验卡、部分活动奖励礼装不可升级，直接按满破/满级展示
export function getCEMaxState(ce, limitCount, level) {
    const lvMax = Number(ce && ce.lvMax) || 0;
    const upgradable = lvMax > 1;
    const fixedMax = lvMax === 1;
    return {
        upgradable,
        limitMax: fixedMax || (upgradable && (Number(limitCount) || 0) >= 4),
        levelMax: fixedMax || (upgradable && (Number(level) || 0) >= lvMax)
    };
}

// 展示用：可升级礼装按 0-4 个突破阶段显示；没有满破阶段的礼装（lvMax <= 1）标记为不可升级
export const CE_LIMIT_BREAK_STAGE_COUNT = 4;

export function getCELimitBreakState(ce, limitCount) {
    const {upgradable} = getCEMaxState(ce, limitCount, 0);
    if (!upgradable) {
        return {upgradable: false, lit: 0, stageCount: CE_LIMIT_BREAK_STAGE_COUNT};
    }
    const lit = Math.min(CE_LIMIT_BREAK_STAGE_COUNT, Math.max(0, Math.floor(Number(limitCount) || 0)));
    return {upgradable: true, lit, stageCount: CE_LIMIT_BREAK_STAGE_COUNT};
}

const CE_LIMIT_BREAK_COUNT_FIELDS = {
    inventory: 'inventoryLimitBreakCounts',
    storage: 'storageLimitBreakCounts',
    total: 'limitBreakCounts'
};

// 各张礼装的突破阶段分布，数组下标即点亮的四角星数量（0-4）；旧数据缺少分布时返回 null
export function getCELimitBreakCounts(ce, location = 'total') {
    const field = CE_LIMIT_BREAK_COUNT_FIELDS[location] || CE_LIMIT_BREAK_COUNT_FIELDS.total;
    const raw = ce && ce[field];
    if (!Array.isArray(raw)) return null;
    return Array.from({length: CE_LIMIT_BREAK_STAGE_COUNT + 1}, (_, stage) => {
        const value = Number(raw[stage]);
        return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
    });
}

// 悬停明细：每行一种突破阶段，按阶段从高到低排列，lit 即该张礼装点亮的四角星数量
export function getCELimitBreakBreakdownRows(counts) {
    if (!Array.isArray(counts)) return [];
    const rows = [];
    for (let stage = CE_LIMIT_BREAK_STAGE_COUNT; stage >= 0; stage--) {
        const count = Math.max(0, Math.floor(Number(counts[stage]) || 0));
        if (count > 0) rows.push({lit: stage, count});
    }
    return rows;
}

// 文本形式：每行一种突破阶段，按阶段从高到低排列，如 "4亮x2\n2亮x1"
export function formatCELimitBreakBreakdown(ce, counts) {
    if (!getCELimitBreakState(ce, 0).upgradable) return '不可升级';
    return getCELimitBreakBreakdownRows(counts)
        .map(row => `${row.lit}亮x${row.count}`)
        .join('\n');
}

export function getCEPrimaryEffects(ce) {
    const effects = Array.isArray(ce && ce.effects) ? ce.effects : [];
    if (effects.length === 0) return [];
    const firstGroup = Math.min(...effects.map(effect => Number(effect.group) || 1));
    return effects.filter(effect => (Number(effect.group) || 1) === firstGroup);
}

// 同一效果组通常对应一个活动/版本；从说明文本的【『活动名』...】里提取名称
export function getCEEffectGroupLabel(effects) {
    for (const effect of Array.isArray(effects) ? effects : []) {
        const text = `${effect && effect.base || ''} ${effect && effect.max || ''}`;
        const match = /【『([^』]+)』/.exec(text);
        if (match && match[1]) return match[1];
    }
    return '';
}

function formatBondNumber(value) {
    const number = Number(value) || 0;
    return Number.isInteger(number) ? String(number) : String(Number(number.toFixed(2)));
}

export function getCEBondBonusText(ce) {
    const bond = ce && ce.bondBonus;
    if (!bond) return '';
    if (bond.kind === 'direct') return `+${formatBondNumber(bond.direct)}`;
    return `+${formatBondNumber(bond.rate)}%`;
}

export function getCEBondBonusTitle(ce) {
    const bond = ce && ce.bondBonus;
    if (!bond) return '';
    const main = bond.kind === 'direct'
        ? `每名从者获得牵绊 +${formatBondNumber(bond.direct)}`
        : `关卡通关时获得的牵绊 +${formatBondNumber(bond.rate)}%`;
    const support = bond.supportRate ? `（助战时 +${formatBondNumber(bond.supportRate)}%）` : '';
    return `牵绊加成礼装：${main}${support}`;
}

export function getCESearchText(ce) {
    if (!ce) return '';
    const effects = Array.isArray(ce.effects) ? ce.effects : [];
    const effectText = effects
        .map(effect => `${effect && effect.name || ''} ${effect && effect.base || ''} ${effect && effect.max || ''}`)
        .join(' ');
    const bond = ce.bondBonus
        ? `羁绊加成 ${getCEBondBonusText(ce)} ${(ce.bondBonus.traits || []).join(' ')}`
        : '';
    return [
        ce.id,
        ce.collectionNo,
        ce.name,
        getCECategoryLabel(ce),
        ...(Array.isArray(ce.flags) ? ce.flags : []),
        effectText,
        bond
    ].join('|').toLowerCase();
}

export function prepareCEs(ces) {
    for (const ce of Array.isArray(ces) ? ces : []) {
        if (ce && typeof ce === 'object') ce._searchText = getCESearchText(ce);
    }
    return ces;
}

export function filterCEs(ces, filters = {}) {
    const rarities = filters.rarities || new Set();
    const categories = filters.categories || new Set();
    const owned = filters.owned || new Set();
    const limitBreak = filters.limitBreak || new Set();
    const locations = filters.locations || new Set();
    const bondBonus = filters.bondBonus || new Set();
    const searchTokens = String(filters.search || '').trim().toLowerCase().split(/\s+/).filter(Boolean);

    return (Array.isArray(ces) ? ces : []).filter(ce => {
        if (!ce) return false;
        if (rarities.size > 0 && !rarities.has(String(ce.rarity))) return false;
        if (categories.size > 0 && !getCECategories(ce).some(key => categories.has(key))) return false;

        const status = String(ce.status || '0');
        const isOwned = status === '2';
        const isCollected = status === '1';
        if (owned.size > 0) {
            const matches = (owned.has('owned') && isOwned)
                || (owned.has('collected') && isCollected)
                || (owned.has('unobtained') && !isOwned && !isCollected);
            if (!matches) return false;
        }

        if (limitBreak.size > 0) {
            // 满破状态只对已持有礼装有意义；同时勾选「满破/未满破」等价于「已持有」
            if (!isOwned) return false;
            const isMax = getCEMaxState(ce, ce.maxLimitCount, ce.level).limitMax;
            const wantMax = limitBreak.has('max');
            const wantNotMax = limitBreak.has('not-max');
            if (wantMax && !wantNotMax && !isMax) return false;
            if (wantNotMax && !wantMax && isMax) return false;
        }

        // 所在位置只对已持有礼装生效：两处全选等价于「持有」；
        // 只选一处时，该位置还必须有实际实例。
        if (locations.size > 0) {
            if (!isOwned) return false;
            if (locations.size === 1) {
                if (locations.has('inventory') && (Number(ce.inventoryCount) || 0) <= 0) return false;
                if (locations.has('storage') && (Number(ce.storageCount) || 0) <= 0) return false;
            }
        }

        if (bondBonus.size === 1) {
            const hasBondBonus = !!ce.bondBonus;
            if (bondBonus.has('yes') && !hasBondBonus) return false;
            if (bondBonus.has('no') && hasBondBonus) return false;
        }

        if (searchTokens.length > 0) {
            const haystack = ce._searchText || getCESearchText(ce);
            for (const token of searchTokens) {
                if (!haystack.includes(token)) return false;
            }
        }
        return true;
    });
}

function getCELimitSortValue(ce, count, limit) {
    const numericLimit = Number(limit) || 0;
    if ((Number(count) || 0) <= 0) return numericLimit;
    return getCEMaxState(ce, numericLimit, 0).limitMax ? 4 : numericLimit;
}

export function getCESortValue(ce, column) {
    switch (column) {
        case 'no':
            return Number(ce.collectionNo) || 0;
        case 'name':
            return String(ce.name || '').toLowerCase();
        case 'rarity':
            return Number(ce.rarity) || 0;
        case 'cost':
            return Number(ce.cost) || 0;
        case 'lvMax':
            return Number(ce.lvMax) || 0;
        case 'atk':
            return Number(ce.atkMax) || 0;
        case 'hp':
            return Number(ce.hpMax) || 0;
        case 'owned':
            return String(ce.status || '0') === '2' ? 1 : 0;
        case 'inventoryLimit':
            return getCELimitSortValue(ce, ce.inventoryCount, ce.inventoryMaxLimitCount);
        case 'inventoryLevel':
            return Number(ce.inventoryLevel) || 0;
        case 'storageLimit':
            return getCELimitSortValue(ce, ce.storageCount, ce.storageMaxLimitCount);
        case 'storageLevel':
            return Number(ce.storageLevel) || 0;
        case 'totalLimit':
            return getCELimitSortValue(ce, ce.ownedCount, ce.maxLimitCount);
        case 'totalLevel':
            return Number(ce.level) || 0;
        case 'inventoryCount':
            return Number(ce.inventoryCount) || 0;
        case 'storageCount':
            return Number(ce.storageCount) || 0;
        case 'totalCount':
            return Number(ce.ownedCount) || 0;
        default:
            return 0;
    }
}

export function ceComparator(a, b, column, direction) {
    const sign = direction === 'desc' ? -1 : 1;
    if (column === 'owned') {
        const ownershipDiff = getCESortValue(a, 'owned') - getCESortValue(b, 'owned');
        if (ownershipDiff !== 0) return ownershipDiff * sign;
        const countDiff = (Number(a.ownedCount) || 0) - (Number(b.ownedCount) || 0);
        if (countDiff !== 0) return countDiff * sign;
        const limitDiff = (Number(a.maxLimitCount) || 0) - (Number(b.maxLimitCount) || 0);
        if (limitDiff !== 0) return limitDiff * sign;
        return ((Number(a.level) || 0) - (Number(b.level) || 0)) * sign;
    }
    const valueA = getCESortValue(a, column);
    const valueB = getCESortValue(b, column);
    const comparison = typeof valueA === 'string' || typeof valueB === 'string'
        ? String(valueA).localeCompare(String(valueB), 'zh-CN')
        : valueA - valueB;
    return comparison * sign;
}
