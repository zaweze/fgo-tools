import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const equipCatalog = require('../server/equipCatalog.js');
const schema = require('../server/dataSchema.js');

function makeTempDir(prefix = 'fgo-equip-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function bondFunc({rate = 0, add = 0, traits = []} = {}) {
    return {
        funcType: 'servantFriendshipUp',
        funcTargetType: 'ptFull',
        functvals: traits.map(name => ({name})),
        svals: [{RateCount: rate, AddCount: add, EventId: 0}]
    };
}

function makeEquip(id, overrides = {}) {
    return {
        id,
        collectionNo: 100,
        name: '测试礼装',
        rarity: 4,
        cost: 9,
        lvMax: 80,
        type: 'servantEquip',
        flag: 'svtEquipEvent',
        flags: ['svtEquipEvent'],
        atkBase: 100,
        atkMax: 500,
        hpBase: 200,
        hpMax: 800,
        extraAssets: {
            faces: {equip: {[id]: `https://face/${id}.png`}},
            charaGraph: {equip: {[id]: `https://art/${id}.png`}},
            equipFace: {equip: {[id]: `https://strip/${id}.png`}}
        },
        skills: [{
            num: 1,
            name: '测试礼装',
            priority: 1,
            condLimitCount: 0,
            detail: '自身的攻击力提升10%'
        }, {
            num: 1,
            name: '测试礼装',
            priority: 2,
            condLimitCount: 4,
            detail: '自身的攻击力提升15%[最大解放]'
        }],
        ...overrides
    };
}

test('extractCEEffects 按 priority 对与 num 分组，保留基础/最大解放说明', () => {
    const effects = equipCatalog.extractCEEffects([
        {num: 2, name: '活动加成', priority: 1, detail: '活动攻击力提升20%【『测试活动』活动限定】'},
        {num: 1, name: '主效果', priority: 1, detail: '基础效果'},
        {num: 1, name: '主效果', priority: 2, detail: '满破效果[最大解放]'},
        {num: 2, name: '活动加成', priority: 2, detail: '活动攻击力提升40%【『测试活动』活动限定】'},
        {num: 1, name: '主效果', priority: 3, detail: '复刻基础效果'},
        {num: 1, name: '主效果', priority: 4, detail: '复刻满破效果[最大解放]'}
    ]);
    assert.equal(effects.length, 3);
    assert.deepEqual(effects[0], {
        group: 1,
        num: 1,
        name: '主效果',
        base: '基础效果',
        max: '满破效果[最大解放]'
    });
    assert.equal(effects[1].group, 1);
    assert.equal(effects[1].num, 2);
    assert.equal(effects[1].base, '活动攻击力提升20%【『测试活动』活动限定】');
    assert.equal(effects[2].group, 2);
    assert.equal(effects[2].base, '复刻基础效果');
    assert.equal(effects[2].max, '复刻满破效果[最大解放]');

    // 只有单个档位时 base/max 互相兜底；空技能返回空数组
    const single = equipCatalog.extractCEEffects([{num: 1, priority: 1, detail: '只有基础'}]);
    assert.equal(single[0].base, '只有基础');
    assert.equal(single[0].max, '只有基础');
    assert.deepEqual(equipCatalog.extractCEEffects([]), []);
    assert.deepEqual(equipCatalog.extractCEEffects(null), []);
});

test('resolveCEEffectsServantNames 将 servantName 占位符替换为从者名', () => {
    const names = new Map([
        ['800100', '玛修·基列莱特'],
        ['202300', '阿尔托莉雅·潘德拉贡']
    ]);
    assert.equal(
        equipCatalog.replaceServantNameTokens('仅限[servantName 800100]装备', names),
        '仅限玛修·基列莱特装备'
    );
    assert.equal(
        equipCatalog.replaceServantNameTokens('[servantName 800100]与[servantName 202300]', names),
        '玛修·基列莱特与阿尔托莉雅·潘德拉贡'
    );
    assert.equal(
        equipCatalog.replaceServantNameTokens('[servantName 999999]', names),
        '[servantName 999999]'
    );
    assert.equal(equipCatalog.replaceServantNameTokens('没有占位符', names), '没有占位符');
    assert.equal(equipCatalog.replaceServantNameTokens(null, names), '');

    assert.deepEqual(
        equipCatalog.resolveCEEffectsServantNames([
            {
                group: 1,
                num: 1,
                name: '效果',
                base: '自身的攻击力提升10%[servantName 800100]',
                max: '自身的攻击力提升15%[servantName 800100]'
            }
        ], names),
        [{
            group: 1,
            num: 1,
            name: '效果',
            base: '自身的攻击力提升10%玛修·基列莱特',
            max: '自身的攻击力提升15%玛修·基列莱特'
        }]
    );
    assert.deepEqual(equipCatalog.resolveCEEffectsServantNames(null, names), []);
});

test('extractEquipEntries 提取图鉴字段、图片与羁绊加成', () => {
    const bond = makeEquip(101, {
        name: '羁绊礼装',
        collectionNo: 910,
        flag: 'svtEquipManaExchange',
        flags: ['svtEquipManaExchange'],
        skills: [
            {
                num: 1,
                name: '羁绊礼装',
                priority: 1,
                detail: '关卡通关时获得的牵绊点数增加1%',
                functions: [bondFunc({rate: 10})]
            },
            {
                num: 1,
                name: '羁绊礼装',
                priority: 2,
                detail: '关卡通关时获得的牵绊点数增加5%[最大解放]',
                functions: [bondFunc({rate: 50})]
            }
        ]
    });
    const plain = makeEquip(102, {collectionNo: 101});
    const [bondEntry, plainEntry] = equipCatalog.extractEquipEntries([bond, plain], 'CN');

    assert.equal(bondEntry.id, 101);
    assert.equal(bondEntry.collectionNo, 910);
    assert.equal(bondEntry.name, '羁绊礼装');
    assert.equal(bondEntry.rarity, 4);
    assert.equal(bondEntry.cost, 9);
    assert.equal(bondEntry.lvMax, 80);
    assert.equal(bondEntry.atkMax, 500);
    assert.equal(bondEntry.hpMax, 800);
    assert.equal(bondEntry.server, 'CN');
    assert.deepEqual(bondEntry.flags, ['svtEquipManaExchange']);
    assert.equal(bondEntry.face, 'https://face/101.png');
    assert.equal(bondEntry.faceLocal, '/images/ces/f_101.png');
    assert.equal(bondEntry.charaGraph, 'https://art/101.png');
    assert.equal(bondEntry.equipFace, 'https://strip/101.png');
    assert.equal(bondEntry.equipFaceLocal, '/images/ces/ef_101.png');
    assert.equal(bondEntry.effects.length, 1);
    assert.equal(bondEntry.effects[0].max, '关卡通关时获得的牵绊点数增加5%[最大解放]');
    assert.equal(bondEntry.bondBonus.kind, 'percent');
    assert.equal(bondEntry.bondBonus.rate, 5);
    assert.equal(bondEntry.bondBonus.direct, 0);
    assert.equal(bondEntry.bondBonus.traitKey, '');
    assert.equal(plainEntry.bondBonus, undefined);
    assert.deepEqual(plainEntry.effects[0], {
        group: 1,
        num: 1,
        name: '测试礼装',
        base: '自身的攻击力提升10%',
        max: '自身的攻击力提升15%[最大解放]'
    });
});

test('buildEquipOwnership 以实例判定持有，并汇总背包、保管室与图鉴状态', () => {
    const ownership = equipCatalog.buildEquipOwnership({
        userSvt: [
            {svtId: '1', limitCount: '4', lv: '80'},
            {svtId: '1', limitCount: '0', lv: '20'},
            {svtId: '9300010', limitCount: '2', lv: '55'}
        ],
        userSvtStorage: [
            {svtId: '1', limitCount: '2', lv: '50'},
            {svtId: '1', limitCount: '3', lv: '60'}
        ],
        userSvtCollection: [
            {svtId: '1', status: '2', maxLimitCount: '4', maxLv: '80'},
            {svtId: '2', status: '2', maxLimitCount: '4', maxLv: '50'},
            {svtId: '3', status: '1', maxLimitCount: '0', maxLv: '0'}
        ]
    });
    assert.deepEqual(ownership.get('1'), {
        status: '2',
        ownedCount: 4,
        maxLimitCount: 4,
        level: 80,
        inventoryCount: 2,
        storageCount: 2,
        inventoryMaxLimitCount: 4,
        storageMaxLimitCount: 3,
        inventoryLevel: 80,
        storageLevel: 60,
        inventoryLimitBreakCounts: [1, 0, 0, 0, 1],
        storageLimitBreakCounts: [0, 0, 1, 1, 0],
        limitBreakCounts: [1, 0, 1, 1, 1]
    });
    // 只有合集记录、没有实例（如已经用掉的经验卡）不再算持有，而是已开图鉴
    assert.deepEqual(ownership.get('2'), {
        status: '1',
        ownedCount: 0,
        maxLimitCount: 0,
        level: 0,
        inventoryCount: 0,
        storageCount: 0,
        inventoryMaxLimitCount: 0,
        storageMaxLimitCount: 0,
        inventoryLevel: 0,
        storageLevel: 0,
        inventoryLimitBreakCounts: [0, 0, 0, 0, 0],
        storageLimitBreakCounts: [0, 0, 0, 0, 0],
        limitBreakCounts: [0, 0, 0, 0, 0]
    });
    // status=1 仅图鉴登记、未持有
    assert.deepEqual(ownership.get('3'), {
        status: '1',
        ownedCount: 0,
        maxLimitCount: 0,
        level: 0,
        inventoryCount: 0,
        storageCount: 0,
        inventoryMaxLimitCount: 0,
        storageMaxLimitCount: 0,
        inventoryLevel: 0,
        storageLevel: 0,
        inventoryLimitBreakCounts: [0, 0, 0, 0, 0],
        storageLimitBreakCounts: [0, 0, 0, 0, 0],
        limitBreakCounts: [0, 0, 0, 0, 0]
    });
    // 只有实例、没有合集记录时仍视为拥有
    assert.deepEqual(ownership.get('9300010'), {
        status: '2',
        ownedCount: 1,
        maxLimitCount: 2,
        level: 55,
        inventoryCount: 1,
        storageCount: 0,
        inventoryMaxLimitCount: 2,
        storageMaxLimitCount: 0,
        inventoryLevel: 55,
        storageLevel: 0,
        inventoryLimitBreakCounts: [0, 0, 1, 0, 0],
        storageLimitBreakCounts: [0, 0, 0, 0, 0],
        limitBreakCounts: [0, 0, 1, 0, 0]
    });
    // 仅图鉴收录（无实例）时属于已开图鉴，不输出突破/等级
    const collectionOnly = equipCatalog.buildEquipOwnership({
        userSvtCollection: [{svtId: '9', status: '2', maxLimitCount: '2', maxLv: '30'}]
    });
    assert.deepEqual(collectionOnly.get('9'), {
        status: '1',
        ownedCount: 0,
        maxLimitCount: 0,
        level: 0,
        inventoryCount: 0,
        storageCount: 0,
        inventoryMaxLimitCount: 0,
        storageMaxLimitCount: 0,
        inventoryLevel: 0,
        storageLevel: 0,
        inventoryLimitBreakCounts: [0, 0, 0, 0, 0],
        storageLimitBreakCounts: [0, 0, 0, 0, 0],
        limitBreakCounts: [0, 0, 0, 0, 0]
    });
    assert.equal(ownership.has('missing'), false);
    assert.equal(equipCatalog.buildEquipOwnership({}).size, 0);
});

test('ensureEquipCatalog 从原始数据生成并缓存图鉴目录', async () => {
    const dir = makeTempDir();
    const catalogPath = path.join(dir, 'equip_catalog.json');
    fs.writeFileSync(path.join(dir, 'nice_equip_full.json'), JSON.stringify([makeEquip(1)]), 'utf8');
    fs.writeFileSync(path.join(dir, 'nice_equip_jp_full.json'), JSON.stringify([makeEquip(2)]), 'utf8');

    const catalog = await equipCatalog.ensureEquipCatalog({dataDir: dir, catalogPath});
    assert.equal(catalog.schemaVersion, schema.EQUIP_CATALOG_SCHEMA_VERSION);
    assert.equal(schema.isEquipCatalogCurrent(catalog), true);
    assert.equal(catalog.counts.total, 2);
    assert.equal(catalog.counts.cn, 1);
    assert.equal(catalog.counts.jp, 1);
    assert.equal(catalog.sources.CN, 'nice_equip_full.json');
    assert.equal(catalog.sources.JP, 'nice_equip_jp_full.json');

    const onDisk = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    assert.equal(onDisk.schemaVersion, schema.EQUIP_CATALOG_SCHEMA_VERSION);
    assert.equal(onDisk.ces.length, 2);

    // 已是最新 schema 时不重复重建
    const again = await equipCatalog.ensureEquipCatalog({dataDir: dir, catalogPath});
    assert.equal(again.generatedAt, catalog.generatedAt);

    // 旧 schema 目录会被重建
    fs.writeFileSync(catalogPath, JSON.stringify({schemaVersion: 0, ces: []}), 'utf8');
    const rebuilt = await equipCatalog.ensureEquipCatalog({dataDir: dir, catalogPath});
    assert.equal(rebuilt.schemaVersion, schema.EQUIP_CATALOG_SCHEMA_VERSION);
    assert.equal(rebuilt.ces.length, 2);
    fs.rmSync(dir, {recursive: true, force: true});
});

test('ensureEquipCatalog 原始数据缺失且目录过旧时返回旧目录', async () => {
    const dir = makeTempDir();
    const catalogPath = path.join(dir, 'equip_catalog.json');
    fs.writeFileSync(catalogPath, JSON.stringify({ces: []}), 'utf8');
    const catalog = await equipCatalog.ensureEquipCatalog({dataDir: dir, catalogPath});
    assert.equal(catalog.schemaVersion, undefined);
    assert.equal(equipCatalog.isEquipCatalogOutdated(catalog), true);
    fs.rmSync(dir, {recursive: true, force: true});
});

test('extractEquipEntries 在 flags 缺失时回退到 flag 字段', () => {
    const equip = makeEquip(5, {flag: 'svtEquipCampaign', flags: undefined});
    const [entry] = equipCatalog.extractEquipEntries([equip], 'CN');
    assert.deepEqual(entry.flags, ['svtEquipCampaign']);
});
