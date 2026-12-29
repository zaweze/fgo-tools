import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    CE_CATEGORY_DEFS,
    getCECategories,
    getCECategoryLabel,
    formatCEEffectDetail,
    getCEPrimaryEffects,
    getCEEffectGroupLabel,
    getCEBondBonusText,
    getCEBondBonusTitle,
    getCEMaxState,
    getCELimitBreakState,
    getCELimitBreakCounts,
    getCELimitBreakBreakdownRows,
    formatCELimitBreakBreakdown,
    getCESearchText,
    getCESortValue,
    prepareCEs,
    filterCEs,
    ceComparator
} from '../public/modules/ceCodex.js';

function makeCE(overrides = {}) {
    return {
        id: 1,
        collectionNo: 1,
        name: '测试礼装',
        rarity: 5,
        cost: 12,
        lvMax: 100,
        atkMax: 2000,
        hpMax: 3000,
        flags: ['svtEquipManaExchange'],
        effects: [{
            group: 1,
            num: 1,
            name: '测试礼装',
            base: '自身的攻击力提升10%',
            max: '自身的攻击力提升15%[最大解放]'
        }],
        status: '0',
        ownedCount: 0,
        maxLimitCount: 0,
        level: 0,
        ...overrides
    };
}

function makeFilters(overrides = {}) {
    return {
        rarities: new Set(),
        categories: new Set(),
        owned: new Set(),
        limitBreak: new Set(),
        locations: new Set(),
        bondBonus: new Set(),
        search: '',
        ...overrides
    };
}

test('礼装分类、效果与羁绊加成展示辅助', () => {
    assert.deepEqual(
        CE_CATEGORY_DEFS.map(def => def.label),
        ['牵绊礼装', '期间限定', '纪念礼装', '活动奖励', '情人节礼物', '达芬奇工房', '掉落加成', '经验礼装', '卡池常驻', '剧情限定']
    );
    assert.deepEqual(getCECategories({flags: ['svtEquipEvent']}), ['svtEquipEvent']);
    assert.deepEqual(getCECategories({flags: []}), ['permanent']);
    assert.deepEqual(getCECategories({flags: ['unknown']}), ['permanent']);
    assert.deepEqual(getCECategories({flag: 'svtEquipFriendShip'}), ['svtEquipFriendShip']);
    assert.equal(getCECategoryLabel({flags: ['svtEquipEventReward']}), '活动奖励');
    assert.equal(getCECategoryLabel({flags: ['unknown']}), '卡池常驻');
    // 与 Wiki 对齐的覆写：剧情限定、掉落加成、活动奖励、达芬奇工房
    assert.deepEqual(getCECategories({collectionNo: 776, flags: []}), ['storyLimited']);
    assert.equal(getCECategoryLabel({collectionNo: 1527, flags: ['svtEquipManaExchange']}), '掉落加成');
    assert.equal(getCECategoryLabel({collectionNo: 2232, flags: ['svtEquipManaExchange']}), '活动奖励');
    for (const no of [2232, 2239, 2264, 2403, 2404, 2442, 2472, 2494, 2510]) {
        assert.equal(getCECategoryLabel({collectionNo: no, flags: ['svtEquipManaExchange']}), '活动奖励');
    }
    assert.equal(getCECategoryLabel({collectionNo: 80, flags: ['svtEquipManaExchange']}), '达芬奇工房');

    assert.equal(formatCEEffectDetail('攻击力提升15%[最大解放]'), '攻击力提升15%');
    assert.equal(formatCEEffectDetail(null), '');

    const ce = makeCE({
        effects: [
            {group: 1, num: 1, name: '主效果', base: '基础', max: '满破'},
            {group: 1, num: 2, name: '活动加成', base: '活动效果', max: '活动满破'},
            {group: 2, num: 1, name: '活动加成', base: '另一个活动【『测试活动』活动限定】', max: '另一个活动满破[最大解放]'}
        ]
    });
    assert.equal(getCEPrimaryEffects(ce).length, 2);
    assert.equal(getCEPrimaryEffects(ce)[0].num, 1);
    assert.equal(getCEEffectGroupLabel(ce.effects), '测试活动');
    assert.equal(getCEEffectGroupLabel([{base: '没有活动标记'}]), '');

    const bondCE = makeCE({
        bondBonus: {kind: 'percent', rate: 5, direct: 0, supportRate: 15}
    });
    assert.equal(getCEBondBonusText(bondCE), '+5%');
    assert.match(getCEBondBonusTitle(bondCE), /\+5%/);
    assert.match(getCEBondBonusTitle(bondCE), /助战时 \+15%/);
    assert.equal(getCEBondBonusText(makeCE({bondBonus: {kind: 'direct', rate: 0, direct: 50}})), '+50');
});

test('getCEMaxState 可升级礼装按满破/满级判断，不可升级礼装视为满破满级', () => {
    const ce = makeCE({lvMax: 100});
    assert.deepEqual(getCEMaxState(ce, 4, 100), {upgradable: true, limitMax: true, levelMax: true});
    assert.deepEqual(getCEMaxState(ce, 4, 80), {upgradable: true, limitMax: true, levelMax: false});
    assert.deepEqual(getCEMaxState(ce, 3, 100), {upgradable: true, limitMax: false, levelMax: true});
    // 经验卡、部分活动奖励礼装 lvMax=1，不可升级，直接按满破/满级展示
    assert.deepEqual(getCEMaxState({...ce, lvMax: 1}, 4, 1), {
        upgradable: false,
        limitMax: true,
        levelMax: true
    });
    assert.deepEqual(getCEMaxState({...ce, lvMax: 1}, 4, 0), {
        upgradable: false,
        limitMax: true,
        levelMax: true
    });
    assert.deepEqual(getCEMaxState({...ce, lvMax: 0}, 4, 1), {
        upgradable: false,
        limitMax: false,
        levelMax: false
    });
    assert.deepEqual(getCEMaxState(null, 4, 100), {
        upgradable: false,
        limitMax: false,
        levelMax: false
    });
});

test('getCELimitBreakState 按展示口径给出 0-4 个点亮阶段，不可升级礼装单独标记', () => {
    const ce = makeCE({lvMax: 100});
    assert.deepEqual(getCELimitBreakState(ce, 0), {upgradable: true, lit: 0, stageCount: 4});
    assert.deepEqual(getCELimitBreakState(ce, 1), {upgradable: true, lit: 1, stageCount: 4});
    assert.deepEqual(getCELimitBreakState(ce, 3), {upgradable: true, lit: 3, stageCount: 4});
    assert.deepEqual(getCELimitBreakState(ce, 4), {upgradable: true, lit: 4, stageCount: 4});
    assert.deepEqual(getCELimitBreakState(ce, 9), {upgradable: true, lit: 4, stageCount: 4});
    assert.deepEqual(getCELimitBreakState(ce, -1), {upgradable: true, lit: 0, stageCount: 4});
    // lvMax=1 的经验卡、活动奖励礼装没有满破阶段，不显示 4 个图标
    assert.deepEqual(getCELimitBreakState({...ce, lvMax: 1}, 4), {upgradable: false, lit: 0, stageCount: 4});
    assert.deepEqual(getCELimitBreakState({...ce, lvMax: 0}, 0), {upgradable: false, lit: 0, stageCount: 4});
});

test('getCELimitBreakCounts 与 formatCELimitBreakBreakdown 按各张突破阶段生成悬停明细', () => {
    const ce = makeCE({
        lvMax: 100,
        inventoryLimitBreakCounts: [1, 1, 1, 0, 2],
        storageLimitBreakCounts: [1, 0, 0, 0, 0],
        limitBreakCounts: [2, 1, 1, 0, 2]
    });
    assert.deepEqual(getCELimitBreakCounts(ce, 'inventory'), [1, 1, 1, 0, 2]);
    assert.deepEqual(getCELimitBreakCounts(ce, 'storage'), [1, 0, 0, 0, 0]);
    assert.deepEqual(getCELimitBreakCounts(ce, 'total'), [2, 1, 1, 0, 2]);
    assert.equal(getCELimitBreakCounts(makeCE(), 'total'), null);
    assert.deepEqual(getCELimitBreakBreakdownRows([2, 1, 1, 0, 2]), [
        {lit: 4, count: 2},
        {lit: 2, count: 1},
        {lit: 1, count: 1},
        {lit: 0, count: 2}
    ]);
    assert.deepEqual(getCELimitBreakBreakdownRows(null), []);
    assert.equal(formatCELimitBreakBreakdown(ce, [2, 1, 1, 0, 2]), '4亮x2\n2亮x1\n1亮x1\n0亮x2');
    assert.equal(formatCELimitBreakBreakdown(ce, [1, 1, 1, 0, 2]), '4亮x2\n2亮x1\n1亮x1\n0亮x1');
    assert.equal(formatCELimitBreakBreakdown(ce, [0, 0, 0, 0, 0]), '');
    assert.equal(formatCELimitBreakBreakdown(ce, null), '');
    // 没有满破阶段的礼装不按各张突破阶段展示
    assert.equal(formatCELimitBreakBreakdown(makeCE({lvMax: 1}), [5, 0, 0, 0, 0]), '不可升级');
});

test('不可升级礼装按满破/满级处理，参与满破筛选与排序', () => {
    const fixed = makeCE({
        id: 31, collectionNo: 310, lvMax: 1, status: '2', ownedCount: 1,
        inventoryCount: 1, storageCount: 0,
        maxLimitCount: 0, inventoryMaxLimitCount: 0, inventoryLevel: 1, level: 1
    });
    const normalNotMax = makeCE({
        id: 32, collectionNo: 320, lvMax: 100, status: '2', ownedCount: 1,
        inventoryCount: 1, maxLimitCount: 1, inventoryMaxLimitCount: 1,
        inventoryLevel: 20, level: 20
    });
    const normalMax = makeCE({
        id: 33, collectionNo: 330, lvMax: 100, status: '2', ownedCount: 1,
        inventoryCount: 1, maxLimitCount: 4, inventoryMaxLimitCount: 4,
        inventoryLevel: 100, level: 100
    });
    const ces = prepareCEs([fixed, normalNotMax, normalMax]);
    const ids = filters => filterCEs(ces, makeFilters(filters)).map(ce => ce.id);

    assert.deepEqual(ids({limitBreak: new Set(['max'])}), [31, 33]);
    assert.deepEqual(ids({limitBreak: new Set(['not-max'])}), [32]);
    assert.equal(getCESortValue(fixed, 'inventoryLimit'), 4);
    assert.equal(getCESortValue(fixed, 'totalLimit'), 4);
    assert.equal(getCESortValue(fixed, 'storageLimit'), 0);
});

test('filterCEs 支持稀有度、类别、拥有、满破、羁绊加成与搜索', () => {
    const ownedMax = makeCE({
        id: 1, collectionNo: 10, name: '迦勒底午茶时光', rarity: 5, cost: 12,
        flags: ['svtEquipManaExchange'], status: '2', ownedCount: 2, maxLimitCount: 4, level: 100,
        inventoryCount: 1, storageCount: 1,
        bondBonus: {kind: 'percent', rate: 5, direct: 0, supportRate: 15},
        effects: [{group: 1, num: 1, name: '迦勒底午茶时光', base: '关卡通关时获得的牵绊点数增加5%(助战时增加15%)', max: '同上'}]
    });
    const unowned = makeCE({
        id: 2, collectionNo: 20, name: '活动礼装', rarity: 4, cost: 9,
        flags: ['svtEquipEvent'], status: '0', ownedCount: 0, maxLimitCount: 0, level: 0,
        effects: [{group: 1, num: 1, name: '活动礼装', base: '宝具威力提升20%', max: '宝具威力提升30%'}]
    });
    const ownedNotMax = makeCE({
        id: 3, collectionNo: 30, name: '羁绊礼装', rarity: 3, cost: 5,
        flags: ['svtEquipFriendShip'], status: '2', ownedCount: 1, maxLimitCount: 1, level: 50,
        inventoryCount: 1, storageCount: 0,
        effects: [{group: 1, num: 1, name: '羁绊礼装', base: '自身的暴击威力提升10%', max: '自身的暴击威力提升15%'}]
    });
    const collectedOnly = makeCE({
        id: 4, collectionNo: 40, name: '已开图鉴礼装', rarity: 4, cost: 9,
        flags: ['svtEquipEvent'], status: '1', ownedCount: 0, maxLimitCount: 0, level: 0,
        effects: [{group: 1, num: 1, name: '已开图鉴礼装', base: '宝具威力提升10%', max: '宝具威力提升15%'}]
    });
    const ces = prepareCEs([ownedMax, unowned, ownedNotMax, collectedOnly]);

    const ids = filters => filterCEs(ces, makeFilters(filters)).map(ce => ce.id);

    assert.deepEqual(ids({rarities: new Set(['5'])}), [1]);
    assert.deepEqual(ids({categories: new Set(['svtEquipEvent'])}), [2, 4]);
    assert.deepEqual(ids({categories: new Set(['svtEquipFriendShip', 'svtEquipManaExchange'])}), [1, 3]);
    assert.deepEqual(ids({owned: new Set(['owned'])}), [1, 3]);
    assert.deepEqual(ids({owned: new Set(['collected'])}), [4]);
    assert.deepEqual(ids({owned: new Set(['unobtained'])}), [2]);
    // 同时选择多类时按并集匹配；三项全选等同不过滤
    assert.deepEqual(ids({owned: new Set(['collected', 'unobtained'])}), [2, 4]);
    assert.deepEqual(ids({owned: new Set(['owned', 'collected'])}), [1, 3, 4]);
    assert.deepEqual(ids({owned: new Set(['owned', 'collected', 'unobtained'])}), [1, 2, 3, 4]);
    // 旧存储里的 not-owned 已废弃，不匹配任何礼装
    assert.deepEqual(ids({owned: new Set(['not-owned'])}), []);
    assert.deepEqual(ids({limitBreak: new Set(['max'])}), [1]);
    assert.deepEqual(ids({limitBreak: new Set(['not-max'])}), [3]);
    // 两个满破选项都选时只保留已持有礼装
    assert.deepEqual(ids({limitBreak: new Set(['max', 'not-max'])}), [1, 3]);
    // 所在位置：全不选不限制位置；单选只保留该处有实例的礼装
    assert.deepEqual(ids({locations: new Set()}), [1, 2, 3, 4]);
    assert.deepEqual(ids({locations: new Set(['inventory'])}), [1, 3]);
    assert.deepEqual(ids({locations: new Set(['storage'])}), [1]);
    // 两处全选等价于「持有」：包含只有图鉴记录、没有实例的已持有礼装
    assert.deepEqual(ids({locations: new Set(['inventory', 'storage'])}), [1, 3]);
    assert.deepEqual(ids({owned: new Set(['owned'])}), ids({
        locations: new Set(['inventory', 'storage'])
    }));
    assert.deepEqual(ids({bondBonus: new Set(['yes'])}), [1]);
    assert.deepEqual(ids({bondBonus: new Set(['no'])}), [2, 3, 4]);
    assert.equal(ids({bondBonus: new Set(['yes', 'no'])}).length, 4);
    assert.deepEqual(ids({search: '午茶'}), [1]);
    assert.deepEqual(ids({search: '助战'}), [1]);
    assert.deepEqual(ids({search: '暴击 15'}), [3]);
    assert.deepEqual(ids({search: '图鉴礼装'}), [4]);
    assert.deepEqual(ids({search: '不存在'}), []);
    assert.equal(getCESearchText(ownedMax).includes('午茶'), true);
});

test('所在位置两处全选与持有一致，包含无实例的已持有礼装', () => {
    const ownedCollectionOnly = makeCE({id: 11, collectionNo: 110, status: '2', ownedCount: 0});
    const ownedInInventory = makeCE({id: 12, collectionNo: 120, status: '2', ownedCount: 1, inventoryCount: 1});
    const unowned = makeCE({id: 13, collectionNo: 130, status: '0'});
    const ces = prepareCEs([ownedCollectionOnly, ownedInInventory, unowned]);
    const ids = filters => filterCEs(ces, makeFilters(filters)).map(ce => ce.id);

    assert.deepEqual(ids({owned: new Set(['owned'])}), [11, 12]);
    assert.deepEqual(ids({locations: new Set(['inventory', 'storage'])}), [11, 12]);
    assert.deepEqual(ids({locations: new Set(['inventory'])}), [12]);
    assert.deepEqual(ids({locations: new Set(['storage'])}), []);
});

test('ceComparator 按列与方向排序', () => {
    const a = makeCE({id: 1, collectionNo: 10, name: 'B', rarity: 3, cost: 5, atkMax: 100, status: '0'});
    const b = makeCE({id: 2, collectionNo: 20, name: 'A', rarity: 5, cost: 12, atkMax: 300, status: '2', ownedCount: 1, maxLimitCount: 4});
    const c = makeCE({id: 3, collectionNo: 30, name: 'C', rarity: 4, cost: 9, atkMax: 200, status: '2', ownedCount: 2, maxLimitCount: 2});
    const list = [a, b, c];

    assert.deepEqual([...list].sort((x, y) => ceComparator(x, y, 'no', 'asc')).map(ce => ce.id), [1, 2, 3]);
    assert.deepEqual([...list].sort((x, y) => ceComparator(x, y, 'no', 'desc')).map(ce => ce.id), [3, 2, 1]);
    assert.deepEqual([...list].sort((x, y) => ceComparator(x, y, 'rarity', 'desc')).map(ce => ce.id), [2, 3, 1]);
    assert.deepEqual([...list].sort((x, y) => ceComparator(x, y, 'atk', 'asc')).map(ce => ce.id), [1, 3, 2]);
    // 拥有列：降序把已拥有排在前面，同为已拥有时按持有数量
    assert.deepEqual([...list].sort((x, y) => ceComparator(x, y, 'owned', 'desc')).map(ce => ce.id), [3, 2, 1]);
    assert.deepEqual([...list].sort((x, y) => ceComparator(x, y, 'owned', 'asc')).map(ce => ce.id), [1, 2, 3]);
});

test('ceComparator 支持持有拆分的物品栏、保管室、总计各分列排序', () => {
    const a = makeCE({
        id: 1, status: '2', ownedCount: 4, inventoryCount: 4, storageCount: 0,
        inventoryMaxLimitCount: 4, inventoryLevel: 100,
        storageMaxLimitCount: 1, storageLevel: 20,
        maxLimitCount: 4, level: 100
    });
    const b = makeCE({
        id: 2, status: '2', ownedCount: 5, inventoryCount: 2, storageCount: 3,
        inventoryMaxLimitCount: 2, inventoryLevel: 50,
        storageMaxLimitCount: 3, storageLevel: 60,
        maxLimitCount: 3, level: 60
    });
    const c = makeCE({
        id: 3, status: '2', ownedCount: 1, inventoryCount: 0, storageCount: 1,
        inventoryMaxLimitCount: 1, inventoryLevel: 30,
        storageMaxLimitCount: 2, storageLevel: 80,
        maxLimitCount: 2, level: 80
    });
    const list = [a, b, c];
    const order = (column, direction = 'desc') =>
        [...list].sort((x, y) => ceComparator(x, y, column, direction)).map(ce => ce.id);

    assert.deepEqual(order('inventoryLimit'), [1, 2, 3]);
    assert.deepEqual(order('inventoryLimit', 'asc'), [3, 2, 1]);
    assert.deepEqual(order('inventoryLevel'), [1, 2, 3]);
    assert.deepEqual(order('storageLimit'), [2, 3, 1]);
    assert.deepEqual(order('storageLevel'), [3, 2, 1]);
    assert.deepEqual(order('totalLimit'), [1, 2, 3]);
    assert.deepEqual(order('totalLevel'), [1, 3, 2]);
    assert.deepEqual(order('inventoryCount'), [1, 2, 3]);
    assert.deepEqual(order('storageCount'), [2, 3, 1]);
    assert.deepEqual(order('totalCount'), [2, 1, 3]);
});

const localEquipCatalogPath = new URL('../data/equip_catalog.json', import.meta.url);

test('国服礼装分类数量与 Wiki 对齐', {
    skip: fs.existsSync(localEquipCatalogPath)
        ? false
        : '本地 data/equip_catalog.json 不存在（数据文件不入库）'
}, () => {
    const catalog = JSON.parse(fs.readFileSync(localEquipCatalogPath, 'utf8'));
    const ces = catalog.ces.filter(ce => ce.server === 'CN');
    const counts = Object.fromEntries(CE_CATEGORY_DEFS.map(def => [def.key, 0]));
    for (const ce of ces) {
        assert.equal(getCECategories(ce).length, 1);
        counts[getCECategories(ce)[0]]++;
    }
    assert.equal(ces.length, 2547);
    assert.deepEqual(counts, {
        svtEquipFriendShip: 449,
        svtEquipEvent: 453,
        svtEquipCampaign: 732,
        svtEquipEventReward: 175,
        svtEquipChocolate: 443,
        svtEquipManaExchange: 34,
        svtEquipDropBonus: 27,
        svtEquipExp: 40,
        permanent: 180,
        storyLimited: 14
    });
});
