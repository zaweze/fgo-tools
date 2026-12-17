import test from 'node:test';
import assert from 'node:assert/strict';

import { optimize } from '../public/optimal-bond-worker.js';
import { calculateTeamBondGain, getTeamMemberCost } from '../public/modules/bondMath.js';
import { getServantForms } from '../public/modules/servantForms.js';

function makeMash() {
    return {
        id: 800100,
        name: '玛修·基列莱特',
        className: 'shielder',
        cost: 0,
        status: '2',
        friendshipRank: 10,
        friendship: 0,
        isGrandSvt: false,
        bondGrowth: Array.from({length: 15}, (_, i) => (i + 1) * 1000),
        forms: [
            {k: 'asc0', n: '第一阶段', c: 0, t: ['livingHuman', 'hasCostume', 'attributeEarth']},
            {k: 'cos:800190', n: '圣骑士', c: 16, t: ['livingHuman', 'hasCostume', 'attributeHuman', 'defender']}
        ]
    };
}

function makeEarner(id, cost = 12) {
    return {
        id,
        name: 'earner' + id,
        className: 'saber',
        cost,
        status: '2',
        friendshipRank: 5,
        friendship: 0,
        isGrandSvt: false,
        bondGrowth: Array.from({length: 15}, (_, i) => (i + 1) * 1000),
        forms: [{k: 'asc0', n: '第一阶段', c: cost, t: []}]
    };
}

test('柱子战玛修：形态强制圣骑士，己方编成内给全队 +20% 主线羁绊', () => {
    globalThis.window = {currentEvents: [], currentTeamMode: 'normal'};
    const mash = makeMash();
    assert.equal(getServantForms(mash, 'pillar').length, 1);
    assert.equal(getServantForms(mash, 'pillar')[0].k, 'cos:800190');
    assert.equal(getServantForms(mash, 'normal').length, 2);
    assert.equal(getTeamMemberCost({servant: mash, formKey: 'asc0'}, 'pillar'), 16);
    assert.equal(getTeamMemberCost({servant: mash, formKey: 'asc0'}, 'normal'), 0);

    const earner = makeEarner(7101, 12);
    const team = new Array(6).fill(null);
    team[0] = {servant: mash, formKey: 'asc0', ce: null, extraCE: null, isSupport: false};
    team[1] = {servant: earner, formKey: 'asc0', ce: null, extraCE: null, isSupport: false};

    const pillar = calculateTeamBondGain(team, {baseBond: 1000, activeEventIds: [], mode: 'pillar'}, []);
    assert.equal(pillar.details[0].formKey, 'cos:800190', '柱子战玛修形态应被强制为圣骑士');
    assert.equal(pillar.details[1].points, 1440, '玛修在己方队时全队 +20%：(1000+200)×1.2');
    assert.equal(pillar.totalPoints, 1440);

    const normal = calculateTeamBondGain(team, {baseBond: 1000, activeEventIds: [], mode: 'normal'}, []);
    assert.equal(normal.details[1].points, 1200, '普通模式不触发第二部主线加成');

    const noMash = new Array(6).fill(null);
    noMash[0] = {servant: earner, formKey: 'asc0', ce: null, extraCE: null, isSupport: false};
    const pillarNoMash = calculateTeamBondGain(noMash, {baseBond: 1000, activeEventIds: [], mode: 'pillar'}, []);
    assert.equal(pillarNoMash.totalPoints, 1200, '没有玛修时不加主线羁绊');
});

test('柱子战玛修：优化器可选中非可升级玛修并强制圣骑士形态 + 全队 +20%', () => {
    globalThis.window = {currentEvents: [], currentTeamMode: 'normal'};
    const mash = makeMash();
    const earners = [7101, 7102, 7103, 7104].map(id => makeEarner(id, 12));
    const payload = {
        costLimit: 64, ceSlotLimit: 10,
        cePool: [], supportCEPool: [],
        servantPool: [mash, ...earners],
        mode: 'pillar', selectedClass: '', grandServants: [],
        currentEvents: [], baseBond: 1000, partyProviders: [],
        constraints: {requiredServantIds: ['800100'], formOverrides: {'800100': 'asc0'}},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const result = optimize(payload);
    assert.ok(result.topResults.length > 0);
    const top = result.topResults[0];
    const mashMember = top.team.find(m => m && !m.isSupport && String(m.servant.id) === '800100');
    assert.ok(mashMember, '柱子战应能把非可升级玛修作为 +20% 主线提供者选入');
    assert.equal(mashMember.formKey, 'cos:800190', '即使指定 asc0 也应强制为圣骑士形态');
    assert.equal(mashMember.formCost, 16, '圣骑士形态 Cost 应为 16');
    const page = calculateTeamBondGain(top.team, {
        baseBond: 1000, activeEventIds: [], mode: 'pillar'
    }, []);
    assert.equal(top.totalScore, page.totalPoints, 'Worker 精确分与页面结算一致');

    const withoutMash = optimize({...payload, servantPool: earners, constraints: {}});
    assert.ok(top.totalScore > withoutMash.topResults[0].totalScore, '玛修 +20% 应高于不带玛修的同期队伍');
});

test('柱子战玛修：上界剪枝前后 top5 一致', () => {
    globalThis.window = {currentEvents: [], currentTeamMode: 'normal'};
    const mash = makeMash();
    const earners = Array.from({length: 6}, (_, i) => makeEarner(7200 + i, [12, 12, 9, 7][i % 4]));
    const payload = {
        costLimit: 80, ceSlotLimit: 10,
        cePool: [
            {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
            {type: 'universal', universalType: 'bond_5_ce', cost: 12},
            {type: 'universal', universalType: 'bond_5_ce', cost: 12},
            {type: 'universal', universalType: 'bond_2_ce', cost: 9},
            {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5}
        ],
        supportCEPool: [
            {type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0},
            {type: 'universal', universalType: 'chaldea_lunchtime', cost: 0}
        ],
        servantPool: [mash, ...earners],
        mode: 'pillar', selectedClass: '', grandServants: [],
        currentEvents: [], baseBond: 1000, partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const pruned = optimize(payload);
    const unpruned = optimize({...payload, prune: false});
    assert.ok(pruned.topResults.length > 0);
    const scores = result => result.topResults.map(row => row.totalScore).sort((a, b) => b - a);
    assert.deepEqual(scores(pruned), scores(unpruned), '柱子战玛修：剪枝前后 top5 分数应一致');
    assert.ok((pruned.comboPruned || 0) + (pruned.contextPruned || 0) > 0, '应实际触发上界剪枝');
});
