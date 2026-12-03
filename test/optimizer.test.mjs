// 优化器核心测试：小规模暴力对照 + 15 绊/活动 provider + 形态选择
import test from 'node:test';
import assert from 'node:assert/strict';

import { optimize } from '../public/optimal-bond-worker.js';
import { computeServantPoints } from '../public/modules/teamBondScore.js';
import { matchesBondCETrait, getTraitCEBonusRate } from '../public/modules/bondBonusRules.js';

function makeServant({id, name, cost = 12, rank = 0, traits = [], className = 'saber', forms = null}) {
    return {
        id,
        name,
        className,
        cost,
        status: '2',
        friendshipRank: rank,
        friendship: 0,
        bondGrowth: Array.from({length: 15}, (_, i) => (i + 1) * 1000),
        forms: forms || [{k: 'asc0', n: '第一阶段', c: cost, t: traits}]
    };
}

function runOptimize({servants, cePool = [], supportCEPool = [], costLimit = 56, baseBond = 1000, partyProviders = [], currentEvents = [], activeEventIds = []}) {
    return optimize({
        costLimit,
        cePool,
        supportCEPool,
        servantPool: servants,
        mode: 'normal',
        grandServants: [],
        currentEvents,
        baseBond,
        partyProviders,
        userOptions: {activeEventIds, servantOwned: true, servantUpgradable: true}
    });
}

// 独立实现的暴力枚举（只支持单形态），用于对照
function bruteForce({servants, cePool, supportCEPool, costLimit, baseBond}) {
    const support = supportCEPool[0];
    let best = 0;
    const n = servants.length;
    for (let mask = 0; mask < (1 << n); mask++) {
        const subset = [];
        let cost = 0;
        for (let i = 0; i < n; i++) {
            if (mask & (1 << i)) {
                subset.push(servants[i]);
                cost += servants[i].forms[0].c;
            }
        }
        if (subset.length === 0 || subset.length > 5) continue;

        for (let ceMask = 0; ceMask < (1 << cePool.length); ceMask++) {
            const usedCEs = cePool.filter((_, i) => ceMask & (1 << i));
            const ceCost = usedCEs.reduce((sum, ce) => sum + (ce.cost || 12), 0);
            if (cost + ceCost > costLimit) continue;

            for (const supportPos of [2, 3]) {
                const providers = subset.filter(svt => svt.friendshipRank === 15).length;
                const earners = subset.filter(svt => svt.friendshipRank !== 15);
                const points = earners.map(svt => {
                    const traits = svt.forms[0].t;
                    const percent = [...usedCEs, ...(support ? [support] : [])]
                        .reduce((sum, ce) => sum + (ce.type === 'trait' && matchesBondCETrait(ce.trait, traits, svt.className)
                            ? getTraitCEBonusRate(ce.trait) * 100 : 0), 0);
                    return computeServantPoints({baseBond, percent, radiationCount: providers});
                }).sort((a, b) => b - a);

                const mults = [];
                for (let i = 0; i < 6 && mults.length < subset.length; i++) {
                    if (i !== supportPos) mults.push((i < 3 ? 1.2 : 1.0) + (supportPos < 3 ? 0.04 : 0));
                }
                mults.sort((a, b) => b - a);
                const total = points.reduce((sum, p, i) => sum + p * (mults[i] ?? 1), 0);
                if (total > best) best = total;
            }
        }
    }
    return best;
}

test('优化器与暴力枚举结果一致（小规模）', () => {
    const servants = [
        makeServant({id: 1, name: '混沌A', traits: ['alignmentChaotic', 'standardClassServant']}),
        makeServant({id: 2, name: '混沌B', traits: ['alignmentChaotic', 'standardClassServant']}),
        makeServant({id: 3, name: '秩序C', traits: ['alignmentLawful', 'standardClassServant']}),
        makeServant({id: 4, name: '普通D', traits: ['alignmentLawful']}),
        makeServant({id: 5, name: '混沌E', traits: ['alignmentChaotic', 'standardClassServant']})
    ];
    const cePool = [{type: 'trait', trait: 'chaoticAndSevenKnights', cost: 12}];
    const supportCEPool = [{type: 'trait', trait: 'chaoticAndSevenKnights', cost: 12}];
    const config = {servants, cePool, supportCEPool, costLimit: 56, baseBond: 1000};

    const result = runOptimize(config);
    const expected = bruteForce(config);
    assert.ok(result.topResults.length > 0);
    assert.ok(Math.abs(result.topResults[0].totalScore - expected) < 1e-6,
        `worker=${result.topResults[0].totalScore} brute=${expected}`);
});

test('15 绊 provider 会在划算时入队', () => {
    const servants = [
        makeServant({id: 1, name: 'A'}),
        makeServant({id: 2, name: 'B'}),
        makeServant({id: 3, name: 'C'}),
        makeServant({id: 4, name: 'D'}),
        makeServant({id: 5, name: 'E'}),
        makeServant({id: 6, name: '满绊工具人', rank: 15})
    ];
    const result = runOptimize({servants, costLimit: 60});
    const best = result.topResults[0];
    const hasProvider = best.team.some(member => member && String(member.servant.id) === '6' && !member.isSupport);
    assert.ok(hasProvider, '满绊工具人应被选中');
});

test('全队型活动 provider 入队后全队加成生效', () => {
    const servants = [
        makeServant({id: 1, name: 'A'}),
        makeServant({id: 2, name: 'B'}),
        makeServant({id: 3, name: 'C'}),
        makeServant({id: 4, name: 'D'}),
        makeServant({id: 5, name: 'E'}),
        makeServant({id: 6, name: '加成提供者', cost: 0})
    ];
    const without = runOptimize({servants});
    const withParty = runOptimize({servants, partyProviders: [{svtId: 6, percent: 5}]});
    assert.ok(withParty.topResults[0].totalScore > without.topResults[0].totalScore);
    const hasProvider = withParty.topResults[0].team.some(member => member && String(member.servant.id) === '6' && !member.isSupport);
    assert.ok(hasProvider, '提供者应入队');
});

test('同加成可选：不含已入选从者、不含自己、不重复', () => {
    const servants = [
        // 同一从者的两个同 Cost 形态，用于验证替代名单不会把同一个名字放两次
        makeServant({
            id: 1,
            name: '双形态',
            cost: 3,
            forms: [
                {k: 'asc0', n: '第一阶段', c: 3, t: []},
                {k: 'asc3', n: '第三阶段', c: 3, t: []}
            ]
        }),
        ...Array.from({length: 6}, (_, i) => makeServant({id: i + 2, name: '从者' + (i + 2), cost: 3, traits: []}))
    ];

    const result = runOptimize({servants, costLimit: 15});
    assert.ok(result.topResults.length > 0);

    for (const row of result.topResults) {
        const ownMembers = row.team.filter(member => member && !member.isSupport);
        const teamNames = ownMembers.map(member => member.servant.name);
        for (const member of ownMembers) {
            assert.ok(!member.alternatives.includes(member.servant.name), '替代名单不能包含自己');
            assert.equal(new Set(member.alternatives).size, member.alternatives.length, '替代名单不能重复');
            for (const name of member.alternatives) {
                assert.ok(!teamNames.includes(name), '替代名单不能包含已入选从者');
            }
        }
    }
});

test('按形态匹配特性：只选有该特性的形态', () => {
    const servant = makeServant({
        id: 1,
        name: '双形态',
        forms: [
            {k: 'asc0', n: '第一阶段', c: 12, t: ['alignmentLawful']},
            {k: 'asc3', n: '第三阶段', c: 12, t: ['alignmentChaotic', 'standardClassServant']}
        ]
    });
    const result = runOptimize({
        servants: [servant],
        cePool: [{type: 'trait', trait: 'chaoticAndSevenKnights', cost: 12}],
        supportCEPool: []
    });
    const member = result.topResults[0].team.find(m => m && !m.isSupport);
    assert.equal(member.formKey, 'asc3');
    assert.equal(member.formMatters, true, '形态影响收益时应标记为需要显示');
});

test('形态不影响结果时 formMatters 为 false', () => {
    const servant = makeServant({
        id: 1,
        name: '双形态同收益',
        forms: [
            {k: 'asc0', n: '第一阶段', c: 12, t: ['alignmentLawful']},
            {k: 'asc3', n: '第三阶段', c: 12, t: ['alignmentLawful', 'alignmentGood']}
        ]
    });
    const result = runOptimize({servants: [servant]});
    const member = result.topResults[0].team.find(m => m && !m.isSupport);
    assert.equal(member.formMatters, false);
});

test('乘区活动按加算百分点叠加，与特性礼装同一乘区', () => {
    const servant = makeServant({id: 1, name: '活动从者'});
    const targetIds = [1];
    // 两个 ×1.2 的乘区 campaign：加算应为 +40
    const twoCampaigns = [
        {id: 1, campaigns: [{target: 'questFriendship', calcType: 'multiplication', value: 1200, targetIds}]},
        {id: 2, campaigns: [{target: 'questFriendship', calcType: 'multiplication', value: 1200, targetIds}]}
    ];
    // 单个 +40 的 campaign 是等价写法
    const oneCombined = [
        {id: 3, campaigns: [{target: 'questFriendship', calcType: 'multiplication', value: 1400, targetIds}]}
    ];

    const added = runOptimize({servants: [servant], currentEvents: twoCampaigns, activeEventIds: ['1', '2']});
    const combined = runOptimize({servants: [servant], currentEvents: oneCombined, activeEventIds: ['3']});
    assert.equal(added.topResults[0].totalScore, combined.topResults[0].totalScore);

    // 若误按乘算，1.2 × 1.2 = 1.44，会比 +40% 高出 4 个百分点
    const multiplicativePoints = computeServantPoints({baseBond: 1000, percent: 44});
    assert.notEqual(added.topResults[0].totalScore, multiplicativePoints * 1.24);
});

test('英灵肖像：固定 +50 羁绊点直接加点数，不随 baseBond 缩放', () => {
    const servant = makeServant({id: 1, name: '固定值'});
    const portrait = {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5};

    const withCE = runOptimize({servants: [servant], cePool: [portrait], supportCEPool: []});
    const withoutCE = runOptimize({servants: [servant]});
    assert.ok(withCE.topResults[0].totalScore > withoutCE.topResults[0].totalScore);

    // 单从者最优位次是前排 + 助战在前排的 4%，倍率 1.24；
    // +50 在位次倍率之后才加，所以是 1000 × 1.24 + 50，而不是 (1000 + 50) × 1.24
    assert.equal(withCE.topResults[0].totalScore, computeServantPoints({baseBond: 1000, direct: 50, rowMultiplier: 1.24}));
    assert.notEqual(withCE.topResults[0].totalScore, (1000 + 50) * 1.24);

    // 固定值与基础羁绊无关：baseBond 翻倍时多出来的只有基础值部分
    const doubled = runOptimize({servants: [servant], cePool: [portrait], supportCEPool: [], baseBond: 2000});
    assert.equal(doubled.topResults[0].totalScore, computeServantPoints({baseBond: 2000, direct: 50, rowMultiplier: 1.24}));
});
