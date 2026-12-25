import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {buildServantProfiles, computeLevelCap, APPEND_SLOT_BASE, APPEND_SLOT_COUNT} = require('../server/servantProfiles.js');

// 组装一份最小 toplogin replaced 片段
function makeReplaced(overrides = {}) {
    return {
        userSvt: [],
        userSvtStorage: [],
        userSvtAppendPassiveSkill: [],
        userSvtAppendPassiveSkillLv: [],
        ...overrides
    };
}

function inst(overrides = {}) {
    return {
        id: '111', svtId: '100100', lv: '70',
        skillLv1: '10', skillLv2: '9', skillLv3: '8',
        treasureDeviceLv1: '3', createdAt: '1000',
        ...overrides
    };
}

test('buildServantProfiles：空输入返回空 Map', () => {
    assert.equal(buildServantProfiles(null).size, 0);
    assert.equal(buildServantProfiles(undefined).size, 0);
    assert.equal(buildServantProfiles({}).size, 0);
});

test('buildServantProfiles：重复实例取等级最高的一份', () => {
    const replaced = makeReplaced({
        userSvt: [
            inst({id: '111', lv: '70'}),
            inst({id: '222', lv: '1', skillLv1: '1', skillLv2: '1', skillLv3: '1', treasureDeviceLv1: '1'})
        ]
    });
    const p = buildServantProfiles(replaced).get('100100');
    assert.equal(p.level, 70);
    assert.equal(p.np, 3);
    assert.deepEqual(p.skills, [10, 9, 8]);
});

test('buildServantProfiles：等级相同的副本取技能和更高、创建更早的', () => {
    const replaced = makeReplaced({
        userSvt: [
            // 技能和低 → 应落选
            inst({id: '222', lv: '70', skillLv1: '1', skillLv2: '1', skillLv3: '1', createdAt: '1000'}),
            // 技能和高 → 应胜出
            inst({id: '111', lv: '70', skillLv1: '10', skillLv2: '10', skillLv3: '10', createdAt: '2000'})
        ]
    });
    const p = buildServantProfiles(replaced).get('100100');
    assert.equal(p.level, 70);
    assert.deepEqual(p.skills, [10, 10, 10], '同级应取技能和更高的副本');
});

test('buildServantProfiles：第二仓库实例也能取到（主仓库无记录时）', () => {
    const replaced = makeReplaced({
        userSvtStorage: [
            inst({id: '333', svtId: '300300', lv: '60', skillLv1: '6', skillLv2: '6', skillLv3: '6', treasureDeviceLv1: '2'})
        ]
    });
    const p = buildServantProfiles(replaced).get('300300');
    assert.equal(p.level, 60);
    assert.equal(p.np, 2);
});

test('buildServantProfiles：无实例不建档（与 chaldea 一致，图鉴记录不兜底）', () => {
    const replaced = makeReplaced({
        userSvtCollection: [
            {svtId: '200200', status: '2', maxLv: '80', skillLv1: '10', skillLv2: '10', skillLv3: '7', treasureDeviceLv1: '5'}
        ]
    });
    assert.equal(buildServantProfiles(replaced).size, 0, '仅图鉴记录、无实例的从者不建档案');
});

test('buildServantProfiles：追加技能 5 槽，未解锁 null、解锁无等级记录=1、有记录取记录', () => {
    const replaced = makeReplaced({
        userSvt: [inst({id: '111', lv: '100', skillLv1: '10', skillLv2: '10', skillLv3: '10', treasureDeviceLv1: '5'})],
        userSvtAppendPassiveSkill: [
            // 解锁 100/102/104 三槽
            {svtId: '100100', unlockNums: [APPEND_SLOT_BASE, APPEND_SLOT_BASE + 2, APPEND_SLOT_BASE + 4]}
        ],
        userSvtAppendPassiveSkillLv: [
            // 100 有等级记录=10；102、104 无记录（=1 级）
            {userSvtId: '111', appendPassiveSkillNums: [APPEND_SLOT_BASE], appendPassiveSkillLvs: [10]}
        ]
    });
    const p = buildServantProfiles(replaced).get('100100');
    assert.equal(p.appends.length, APPEND_SLOT_COUNT);
    assert.deepEqual(p.appends, [10, null, 1, null, 1]);
});

test('buildServantProfiles：追加等级只查该实例自己的表，不借其他副本的', () => {
    const replaced = makeReplaced({
        userSvt: [
            // 主实例（技能和高 → 胜出）id=111：没有自己的等级表
            inst({id: '111', lv: '90', skillLv1: '10', skillLv2: '10', skillLv3: '10'}),
            // 副本 id=222：有等级表 101=9
            inst({id: '222', lv: '90', skillLv1: '1', skillLv2: '1', skillLv3: '1', createdAt: '9999'})
        ],
        userSvtAppendPassiveSkill: [
            {svtId: '100100', unlockNums: [APPEND_SLOT_BASE + 1]}
        ],
        userSvtAppendPassiveSkillLv: [
            {userSvtId: '222', appendPassiveSkillNums: [APPEND_SLOT_BASE + 1], appendPassiveSkillLvs: [9]}
        ]
    });
    const p = buildServantProfiles(replaced).get('100100');
    assert.equal(p.appends[1], 1, '主实例无等级表 → 1 级，不借用副本的 9 级');
});

test('buildServantProfiles：有解锁记录但完全没有等级表时全部=1级', () => {
    const replaced = makeReplaced({
        userSvt: [inst({id: '111', svtId: '400400', lv: '1', skillLv1: '1', skillLv2: '1', skillLv3: '1', treasureDeviceLv1: '1'})],
        userSvtAppendPassiveSkill: [
            {svtId: '400400', unlockNums: [APPEND_SLOT_BASE, APPEND_SLOT_BASE + 1]}
        ]
    });
    const p = buildServantProfiles(replaced).get('400400');
    assert.deepEqual(p.appends, [1, 1, null, null, null]);
});

test('buildServantProfiles：无解锁记录时 5 槽全 null；实例字段缺失时 skills 为 null', () => {
    const replaced = makeReplaced({
        userSvt: [{id: '555', svtId: '500500', lv: '1'}]
    });
    const p = buildServantProfiles(replaced).get('500500');
    assert.deepEqual(p.appends, [null, null, null, null, null], '无解锁记录时 5 槽全 null');
    assert.equal(p.level, 1);
    assert.deepEqual(p.skills, [null, null, null], '字段缺失时 skills 各位为 null');
});

test('computeLevelCap：按再临阶段取基础上限，并叠加圣杯转临提升', () => {
    const meta = {lvMax: 90, ascensionLvMax: {0: 50, 1: 60, 2: 70, 3: 80, 4: 90}, grailRarity: 5};
    assert.equal(computeLevelCap(meta, {limitCount: '0', exceedCount: '0'}), 50);
    assert.equal(computeLevelCap(meta, {limitCount: '4', exceedCount: '0'}), 90);
    assert.equal(computeLevelCap(meta, {limitCount: '4', exceedCount: '5'}), 100, '5★ 每圣杯 +2');
    assert.equal(computeLevelCap(meta, {limitCount: '4', exceedCount: '15'}), 120, '5★ 满圣杯 120');
});

test('computeLevelCap：低稀有度前几圣杯加算 +5', () => {
    const meta4 = {lvMax: 80, ascensionLvMax: {4: 80}, rarity: 4};
    assert.equal(computeLevelCap(meta4, {limitCount: '4', exceedCount: '2'}), 90, '4★ 前 2 圣杯各 +5');
    assert.equal(computeLevelCap(meta4, {limitCount: '4', exceedCount: '3'}), 92, '之后每圣杯 +2');
    const meta3 = {lvMax: 70, ascensionLvMax: {4: 70}, rarity: 3};
    assert.equal(computeLevelCap(meta3, {limitCount: '4', exceedCount: '4'}), 90, '3★ 前 4 圣杯各 +5');
});

test('computeLevelCap：缺少基础数据时返回 null', () => {
    const meta = {lvMax: 90, ascensionLvMax: {4: 90}, grailRarity: 5};
    assert.equal(computeLevelCap(null, {limitCount: '4'}), null);
    assert.equal(computeLevelCap({}, {limitCount: '4'}), null);
    assert.equal(computeLevelCap(meta, null), null);
});

test('buildServantProfiles：传入基础数据时附带等级上限', () => {
    const replaced = makeReplaced({
        userSvt: [inst({lv: '100', limitCount: '4', exceedCount: '5'})]
    });
    const meta = new Map([
        ['100100', {lvMax: 90, ascensionLvMax: {4: 90}, grailRarity: 5}]
    ]);
    const p = buildServantProfiles(replaced, meta).get('100100');
    assert.equal(p.level, 100);
    assert.equal(p.levelCap, 100);
});

test('buildServantProfiles：附带从者币余额与再临/圣杯次数', () => {
    const replaced = makeReplaced({
        userSvt: [inst({limitCount: '4', exceedCount: '5'})],
        userSvtCoin: [{svtId: '100100', num: '120'}]
    });
    const p = buildServantProfiles(replaced).get('100100');
    assert.equal(p.coins, 120);
    assert.equal(p.limitCount, 4);
    assert.equal(p.exceedCount, 5);
});
