import test from 'node:test';
import assert from 'node:assert/strict';

import { optimize } from '../public/optimal-bond-worker.js';
import {
    filterServantsByUserOptions,
    isServantAllowedInMode,
    isCEAllowedInMode
} from '../public/modules/bondMath.js';

function makeBondServant(id, rank = 0, status = '2', collectionNo) {
    return {
        id,
        name: `svt${id}`,
        className: 'saber',
        cost: 12,
        status,
        friendshipRank: rank,
        friendship: 0,
        ...(collectionNo === undefined ? {} : {collectionNo}),
        bondGrowth: Array.from({length: 15}, (_, i) => (i + 1) * 1000),
        forms: [{k: 'asc0', n: '第一阶段', c: 12, t: []}]
    };
}

test('从者筛选四项范围依次收窄', () => {
    const servants = [
        makeBondServant(1, 0, '0'),   // 未拥有（可升级）
        makeBondServant(2, 0, '2'),   // 已拥有、可升级
        makeBondServant(3, 15, '2'),  // 已拥有、15 绊满级
        makeBondServant(4, 10, '2'),  // 已拥有、待开放下一级（不可升级且未到15）
        makeBondServant(5, 9, '2')    // 已拥有、可升级
    ];
    const ids = mode => new Set(filterServantsByUserOptions(servants, {servantFilter: mode})
        .map(svt => String(svt.id)));
    const all = ids('all');
    const owned = ids('owned');
    const ownedOr15 = ids('ownedUpgradableOr15');
    const upgradable = ids('ownedUpgradable');

    assert.deepEqual([...all].sort(), ['1', '2', '3', '4', '5']);
    assert.deepEqual([...owned].sort(), ['2', '3', '4', '5']);
    assert.deepEqual([...ownedOr15].sort(), ['2', '3', '5']);
    assert.deepEqual([...upgradable].sort(), ['2', '5']);
    assert.ok(all.size > owned.size && owned.size > ownedOr15.size && ownedOr15.size > upgradable.size,
        '四项范围应依次收窄');
});

test('终章可单独排除9绊，保留8绊和10绊，不影响其他模式', () => {
    const servants = [8, 9, '9', 10, 11].map((rank, i) => makeBondServant(i + 1, rank));
    const ids = (mode, excludeBondNine) => filterServantsByUserOptions(servants,
        {servantFilter: 'owned', excludeBondNine}, mode).map(s => s.id);
    assert.deepEqual(ids('pillar', true), [1, 4, 5]);
    assert.deepEqual(ids('pillar', false), [1, 2, 3, 4, 5]);
    for (const mode of ['normal', 'grand']) assert.deepEqual(ids(mode, true), [1, 2, 3, 4, 5]);
});

test('排除后无可升级从者时，不回退到9绊或未拥有从者', () => {
    const servants = [makeBondServant(1, 9), makeBondServant(2, 8, '0')];
    assert.deepEqual(filterServantsByUserOptions(servants,
        {servantFilter: 'ownedUpgradable', excludeBondNine: true}, 'pillar'), []);
});

test('终章10绊筛选与排除9绊独立，包含满绊时剔除15绊', () => {
    const pool = [8, 9, 10, 11, 12, 13, 14, 15].map(n => makeBondServant(n, n));
    pool[3].friendshipExceedCount = 2;
    const ids = (pillarBondFilter, excludeBondNine = false, mode = 'pillar', servantFilter = 'ownedUpgradable') =>
        filterServantsByUserOptions(pool, {servantFilter, pillarBondFilter, excludeBondNine}, mode).map(s => s.id);
    assert.deepEqual(ids(''), [8, 9, 11]);
    assert.deepEqual(ids('excludeTen'), [8, 9]);
    assert.deepEqual(ids('excludeTen', true), [8]);
    assert.deepEqual(ids('includeCapped', true), [8, 10, 11, 12, 13, 14]);
    assert.deepEqual(ids('includeCapped', false, 'pillar', 'all'), [8, 9, 10, 11, 12, 13, 14]);
    for (const mode of ['normal', 'grand']) assert.deepEqual(ids('includeCapped', true, mode), [8, 9, 11]);
});

test('终章优化器给待开放从者计算预期收益，不改动真实上限', () => {
    const servant = makeBondServant(1, 10);
    servant.friendship = 10000;
    const result = optimize({costLimit: 56, cePool: [], supportCEPool: [], servantPool: [servant, makeBondServant(2, 15)],
        mode: 'pillar', grandServants: [], currentEvents: [], baseBond: 1000, partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantFilter: 'ownedUpgradable', pillarBondFilter: 'includeCapped'}});
    const best = result.topResults[0];
    assert.ok(best.totalScore > 0);
    assert.deepEqual(best.team.filter(m => m && !m.isSupport).map(m => m.servant.id), [1]);
    assert.equal(servant.friendshipExceedCount, undefined);
});

test('柱子战从者与概念礼装序号限制', () => {
    assert.equal(isServantAllowedInMode({collectionNo: 459}, 'pillar'), true);
    assert.equal(isServantAllowedInMode({collectionNo: 460}, 'pillar'), false);
    assert.equal(isServantAllowedInMode({}, 'pillar'), true, '缺少序号的历史/测试数据不拦');
    assert.equal(isServantAllowedInMode({collectionNo: 460}, 'normal'), true);

    assert.equal(isCEAllowedInMode({collectionNo: 2509}, 'pillar'), true);
    assert.equal(isCEAllowedInMode({collectionNos: [2512, 2532]}, 'pillar'), true);
    assert.equal(isCEAllowedInMode({collectionNos: [2533]}, 'pillar'), false);
    assert.equal(isCEAllowedInMode({collectionNos: [2533]}, 'normal'), true);
    assert.equal(isCEAllowedInMode({}, 'pillar'), true);
});

test('柱子战 Worker 过滤超过序号的从者', () => {
    const allowed = makeBondServant(1, 0, '2', 459);
    const blocked = makeBondServant(2, 0, '2', 460);
    const result = optimize({
        costLimit: 56, cePool: [], supportCEPool: [],
        servantPool: [allowed, blocked],
        mode: 'pillar', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantFilter: 'all', servantOwned: false, servantUpgradable: false}
    });
    assert.ok(result.topResults.length > 0);
    const ids = result.topResults[0].team
        .filter(m => m && !m.isSupport)
        .map(m => String(m.servant.id));
    assert.ok(ids.includes('1'));
    assert.equal(ids.includes('2'), false, '超过所罗门序号的从者不应进入柱子战队');
});

test('柱子战 Worker 过滤超过序号的概念礼装', () => {
    const servant = makeBondServant(1, 0, '2', 459);
    const base = {
        costLimit: 56, supportCEPool: [],
        servantPool: [servant],
        mode: 'pillar', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantFilter: 'all', servantOwned: false, servantUpgradable: false}
    };
    const allowedCE = {
        type: 'universal', universalType: 'bond_5_ce', name: '允许的礼装',
        bonusRate: 0.05, cost: 12, collectionNo: 2512
    };
    const blockedCE = {
        type: 'universal', universalType: 'bond_5_ce', name: '超限礼装',
        bonusRate: 0.05, cost: 12, collectionNo: 2533
    };
    const none = optimize({...base, cePool: []});
    const allowed = optimize({...base, cePool: [allowedCE]});
    const blocked = optimize({...base, cePool: [blockedCE]});
    assert.ok(allowed.topResults[0].totalScore > none.topResults[0].totalScore);
    assert.equal(blocked.topResults[0].totalScore, none.topResults[0].totalScore,
        '超过序号限制的概念礼装应被忽略');
});
