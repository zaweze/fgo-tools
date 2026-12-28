// 优化器核心测试：小规模暴力对照 + 15 绊/活动 provider + 形态选择
import test from 'node:test';
import assert from 'node:assert/strict';

import { optimize, prepareOptimization, encodePreparedForTransfer, encodePreparedForBatches, buildCEDominance, comboIsDominated, solveExactPositionAssignment } from '../public/optimal-bond-worker.js';
import { computeServantPoints } from '../public/modules/teamBondScore.js';
import { matchesBondCETrait, getTraitCEBonusRate, getUniversalCEBonusValue, getCEDirectValue } from '../public/modules/bondBonusRules.js';
import { calculateTeamBondGain, isServantUpgradable } from '../public/modules/bondMath.js';

function makeServant({id, name, cost = 12, rank = 0, traits = [], className = 'saber', forms = null, isGrandSvt = false}) {
    return {
        id,
        name,
        className,
        cost,
        status: '2',
        friendshipRank: rank,
        friendship: 0,
        isGrandSvt,
        bondGrowth: Array.from({length: 15}, (_, i) => (i + 1) * 1000),
        forms: forms || [{k: 'asc0', n: '第一阶段', c: cost, t: traits}]
    };
}

function runOptimize({servants, cePool = [], supportCEPool = [], costLimit = 56, baseBond = 1000, partyProviders = [], currentEvents = [], activeEventIds = [], constraints = null, algorithm = null, prune = null, kbest = null, objective = null, costBitmap = null, servantUpgradable = true}) {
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
        constraints: constraints || {},
        algorithm,
        ...(prune === null ? {} : {prune}),
        ...(kbest === null ? {} : {kbest}),
        ...(objective === null ? {} : {objective}),
        ...(costBitmap === null ? {} : {costBitmap}),
        userOptions: {activeEventIds, servantOwned: true, servantUpgradable}
    });
}

// 独立实现的暴力枚举（单形态），用于对照：支持特性/通用/固定值礼装与多个助战候选
function bruteForce({servants, cePool, supportCEPool, costLimit, baseBond}) {
    let best = 0;
    const n = servants.length;
    // 助战位只有 1 个：逐个助战礼装分别求最优后取最大；空池则视为不上助战
    const supportOptions = (supportCEPool && supportCEPool.length > 0) ? supportCEPool : [null];
    for (const support of supportOptions) {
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
                // 普通模式 ownExtraCESlots=0：没有免费额外礼装位，每名从者最多挂 1 张己方礼装
                if (usedCEs.length > subset.length) continue;

                // 固定值礼装（英灵肖像 +50）加在位次倍率之外，每名正收益成员各计一次
                const direct = [...usedCEs, ...(support ? [support] : [])]
                    .reduce((sum, ce) => sum + getCEDirectValue(ce), 0);

                for (const supportPos of [2, 3]) {
                    const providers = subset.filter(svt => Number(svt.friendshipRank) >= 15).length;
                    const earners = subset.filter(svt => isServantUpgradable(svt));
                    const points = earners.map(svt => {
                        const traits = svt.forms[0].t;
                        const ownPercent = usedCEs.reduce((sum, ce) => {
                            if (ce.type === 'trait') {
                                return sum + (matchesBondCETrait(ce.trait, traits, svt.className, svt.id)
                                    ? getTraitCEBonusRate(ce.trait) * 100 : 0);
                            }
                            if (ce.type === 'universal') return sum + getUniversalCEBonusValue(ce, false) * 100;
                            return sum;
                        }, 0);
                        let percent = ownPercent;
                        if (support) {
                            if (support.type === 'trait') {
                                percent += matchesBondCETrait(support.trait, traits, svt.className, svt.id)
                                    ? getTraitCEBonusRate(support.trait) * 100 : 0;
                            } else if (support.type === 'universal') {
                                percent += getUniversalCEBonusValue(support, true) * 100;
                            }
                        }
                        return {
                            percent,
                            unweighted: computeServantPoints({baseBond, percent, radiationCount: providers})
                        };
                    }).sort((a, b) => b.unweighted - a.unweighted);

                    const mults = [];
                    for (let i = 0; i < 6 && mults.length < subset.length; i++) {
                        if (i !== supportPos) mults.push((i < 3 ? 1.2 : 1.0) + (supportPos < 3 ? 0.04 : 0));
                    }
                    mults.sort((a, b) => b - a);
                    const total = points.reduce((sum, info, i) => sum
                        + computeServantPoints({
                            baseBond, percent: info.percent, radiationCount: providers, rowMultiplier: mults[i] ?? 1
                        }), 0)
                        + direct * earners.length;
                    if (total > best) best = total;
                }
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

test('计分口径：低 baseBond 下 DP 点数按真实双层 floor 公式，与暴力枚举一致', () => {
    // 旧实现把百分比和 15 绊辐射分别 floor 后再乘位次倍率；baseBond=1 时百分比会被完全舍掉，
    // 导致 DP 选了真实分更低的队伍（此例旧实现 top1=3，真实最优=4）。
    const servants = [
        makeServant({id: 11120, name: 'p1', cost: 9, rank: 15, traits: ['chaoticAndSevenKnights', 'lawfulAndGood', 'livingHuman']}),
        makeServant({id: 11121, name: 'p2', cost: 9, rank: 15, traits: ['livingHuman']}),
        makeServant({id: 11122, name: 'a', cost: 9, rank: 3, traits: ['lawfulAndGood', 'livingHuman']}),
        makeServant({id: 11123, name: 'b', cost: 12, rank: 7, traits: ['lawfulAndGood', 'attributeStar']}),
        makeServant({id: 11124, name: 'c', cost: 9, rank: 4, traits: ['chaoticAndSevenKnights', 'lawfulAndGood']})
    ];
    const cePool = [
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'bond_2_ce', cost: 9},
        {type: 'trait', trait: 'attributeStar', cost: 12}
    ];
    const supportCEPool = [
        {type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0},
        {type: 'trait', trait: 'attributeStar', cost: 0}
    ];
    const costLimit = 110;
    const baseBond = 1;
    const result = runOptimize({servants, cePool, supportCEPool, costLimit, baseBond});
    const expected = bruteForce({servants, cePool, supportCEPool, costLimit, baseBond});
    assert.equal(result.topResults[0].totalScore, expected);
});

test('计分口径：随机小规模配置的 top1 与独立暴力精确最优一致（含低 baseBond/肖像/15 绊）', () => {
    let seed = 0x7e57c0de;
    const nextRandom = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0x100000000;
    };
    const traitPool = ['chaoticAndSevenKnights', 'lawfulAndGood', 'attributeStar', 'livingHuman'];
    const baseBonds = [1, 10, 100, 999, 1000, 4748];
    for (let iter = 0; iter < 120; iter++) {
        const servants = Array.from({length: 5}, (_, i) => makeServant({
            id: 12000 + iter * 10 + i,
            name: 'exact' + i,
            cost: [4, 6, 9, 12][Math.floor(nextRandom() * 4)],
            rank: nextRandom() < 0.2 ? 15 : Math.floor(nextRandom() * 8),
            traits: traitPool.filter(() => nextRandom() < 0.5),
            className: nextRandom() < 0.3 ? 'caster' : 'saber'
        }));
        const cePool = [];
        if (nextRandom() < 0.5) cePool.push({type: 'universal', universalType: 'chaldea_lunchtime', cost: 12});
        const fiveCopies = 1 + Math.floor(nextRandom() * 3);
        for (let c = 0; c < fiveCopies; c++) {
            cePool.push({type: 'universal', universalType: c < 2 ? 'bond_5_ce' : 'bond_2_ce', cost: c < 2 ? 12 : 9});
        }
        if (nextRandom() < 0.5) cePool.push({type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5});
        for (const trait of traitPool) {
            if (nextRandom() < 0.25 && cePool.length < 6) cePool.push({type: 'trait', trait, cost: 12});
        }
        const supportCEPool = [];
        if (nextRandom() < 0.6) {
            supportCEPool.push({type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0});
        } else {
            supportCEPool.push({type: 'trait', trait: traitPool[Math.floor(nextRandom() * traitPool.length)], cost: 0});
        }
        const costLimit = 95 + Math.floor(nextRandom() * 30);
        const baseBond = baseBonds[Math.floor(nextRandom() * baseBonds.length)];
        const result = runOptimize({servants, cePool, supportCEPool, costLimit, baseBond, prune: false});
        const expected = bruteForce({servants, cePool, supportCEPool, costLimit, baseBond});
        assert.equal(result.topResults[0]?.totalScore, expected, `iter=${iter} baseBond=${baseBond}`);
        const kbest = runOptimize({servants, cePool, supportCEPool, costLimit, baseBond, prune: false, objective: 'unweighted'});
        assert.ok((kbest.topResults[0]?.totalScore ?? -Infinity) <= expected,
            `kbest 不应高于暴力精确最优 iter=${iter} baseBond=${baseBond}`);
        if (iter === 0) {
            const exactDense = runOptimize({servants, cePool, supportCEPool, costLimit, baseBond, prune: false, objective: 'exactT', costBitmap: false});
            assert.equal(exactDense.topResults[0]?.totalScore, expected, 'exactT dense');
        }
    }
});

test('位次倍率：k-best DP 的最终结果仍与独立暴力精确最优一致', () => {
    // 固定礼装组合下存在多支候选队伍，用来校验 k-best 回溯与真实 T 计分的组合结果。
    const servants = [
        makeServant({id: 14001, name: 't1a', cost: 12, traits: ['alignmentLawful', 'alignmentGood', 'FSNServant']}),
        makeServant({id: 14002, name: 't1b', cost: 12, traits: ['alignmentLawful', 'alignmentGood', 'FSNServant']}),
        makeServant({id: 14003, name: 't2a', cost: 9, traits: ['FSNServant']}),
        makeServant({id: 14004, name: 't2b', cost: 9, traits: ['FSNServant']}),
        makeServant({id: 14005, name: 't2c', cost: 9, traits: ['FSNServant']}),
        makeServant({id: 14006, name: 'plainA', cost: 7, traits: []}),
        makeServant({id: 14007, name: 'plainB', cost: 7, traits: []})
    ];
    const cePool = [
        {type: 'trait', trait: 'lawfulAndGood', cost: 12},
        {type: 'trait', trait: 'FSNServant', cost: 12}
    ];
    const payload = {servants, cePool, supportCEPool: [], costLimit: 60, baseBond: 1000};
    const expected = bruteForce(payload);
    const k2 = runOptimize({...payload, kbest: 2});
    assert.equal(k2.topResults[0]?.totalScore, expected);
});

test('交叉剪枝：助战特性 A + 己方同 Cost 通用 B 时跳过，结果仍与暴力枚举一致', () => {
    const servants = [
        makeServant({id: 1, name: '星A', traits: ['attributeStar']}),
        makeServant({id: 2, name: '普通B', traits: []}),
        makeServant({id: 3, name: '星C', traits: ['attributeStar']})
    ];
    const traitCE = {type: 'trait', trait: 'starOrEvil', cost: 12};
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', bonusRate: 0.1, cost: 12};
    const config = {
        servants,
        cePool: [traitCE, lunch],
        supportCEPool: [traitCE, lunch],
        costLimit: 60,
        baseBond: 1000
    };

    const result = runOptimize(config);
    assert.ok(result.topResults.length > 0);
    assert.ok((result.crossPruned || 0) > 0, '应触发交叉剪枝');

    const expected = bruteForce(config);
    assert.ok(Math.abs(result.topResults[0].totalScore - expected) < 1e-6,
        `worker=${result.topResults[0].totalScore} brute=${expected}`);
});

test('交叉剪枝：助战池没有空闲午餐/午茶时前提不成立，不剪', () => {
    const servants = [
        makeServant({id: 1, name: '星A', traits: ['attributeStar']}),
        makeServant({id: 2, name: '普通B', traits: []})
    ];
    const traitCE = {type: 'trait', trait: 'starOrEvil', cost: 12};
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', bonusRate: 0.1, cost: 12};
    const result = runOptimize({
        servants,
        cePool: [traitCE, lunch],
        supportCEPool: [traitCE],
        costLimit: 60,
        baseBond: 1000
    });
    assert.ok(result.topResults.length > 0);
    assert.equal(result.crossPruned || 0, 0, '没有空闲午餐/午茶就没有等价替代，不应剪枝');
});

test('交叉剪枝：通用礼装 B 是必选、移除后不满足必选时不剪', () => {
    const servants = [
        makeServant({id: 1, name: '星A', traits: ['attributeStar']}),
        makeServant({id: 2, name: '普通B', traits: []})
    ];
    const traitCE = {type: 'trait', trait: 'starOrEvil', cost: 12};
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', bonusRate: 0.1, cost: 12};
    const result = runOptimize({
        servants,
        cePool: [traitCE, lunch],
        supportCEPool: [traitCE, lunch],
        costLimit: 60,
        baseBond: 1000,
        constraints: {ownCE: {required: [{type: 'universal', universalType: 'chaldea_lunchtime'}]}}
    });
    assert.ok(result.topResults.length > 0);
    assert.equal(result.crossPruned || 0, 0, 'B 被必选占住时换入 A 的组合不存在，不能剪');
});

test('交叉剪枝：1-5 名从者规模（覆盖 / 半覆盖 / 未覆盖）都与暴力枚举一致', () => {
    const traitCE = {type: 'trait', trait: 'starOrEvil', cost: 12};
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', bonusRate: 0.1, cost: 12};
    // 两种覆盖形态：仅首人有特性（k ≤ N/2，走「A→午餐」替代表分支）、隔一人有特性（k ≥ N/2，走「B→A」分支）
    const patterns = [
        count => (i) => (i === 0 ? ['attributeStar'] : []),
        count => (i) => (i % 2 === 0 ? ['attributeStar'] : [])
    ];
    for (const pattern of patterns) {
        for (let count = 1; count <= 5; count++) {
            const servants = Array.from({length: count}, (_, i) => makeServant({
                id: i + 1, name: `从者${i + 1}`, cost: 6, traits: pattern(count)(i)
            }));
            const config = {
                servants,
                cePool: [traitCE, lunch],
                supportCEPool: [traitCE, lunch],
                costLimit: 60,
                baseBond: 1000
            };
            const result = runOptimize(config);
            assert.ok(result.topResults.length > 0, `N=${count} 应有结果`);
            // N=1 时唯一从者被特性完全覆盖 → 特性礼装支配午餐，两个池里都没有 [午餐]，无从剪枝
            if (count >= 2) {
                assert.ok((result.crossPruned || 0) > 0, `N=${count} 应触发交叉剪枝`);
            }
            const expected = bruteForce(config);
            assert.ok(Math.abs(result.topResults[0].totalScore - expected) < 1e-6,
                `N=${count}: worker=${result.topResults[0].totalScore} brute=${expected}`);
        }
    }
});

test('A3：基础羁绊 >500 时空闲午餐/午茶可替换肖像；边界与必选情形保留', () => {
    const servants = [
        makeServant({id: 501, name: '星', traits: ['attributeStar']}),
        makeServant({id: 502, name: '普通', traits: []})
    ];
    const tea = {type: 'universal', universalType: 'chaldea_teatime', name: '午茶', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 12};
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', name: '午餐', bonusRate: 0.1, cost: 12};
    const portrait = {type: 'universal', universalType: 'hero_portrait', name: '肖像', directBonus: 50, cost: 5};
    const nameOf = combo => combo.map(ce => ce.universalType || ce.trait || ce.type).sort().join('+');
    const prepare = (supportCEPool, baseBond, required = []) => {
        const prep = prepareOptimization({
            costLimit: 60, cePool: [], supportCEPool, servantPool: servants, mode: 'pillar', baseBond,
            constraints: required.length ? {supportCE: {required}} : {},
            userOptions: {servantOwned: true, servantUpgradable: true}
        });
        assert.ok(prep.supportCombos, prep.constraintError || '应生成助战组合');
        return new Set(prep.supportCombos.map(nameOf));
    };

    // baseBond>500：肖像组合全被剪，只剩 [午餐+午茶]
    assert.deepEqual([...prepare([portrait, lunch, tea], 1000)].sort(),
        ['chaldea_lunchtime+chaldea_teatime'], 'baseBond=1000 应剪掉含肖像的组合');
    // 边界：baseBond=500 不触发
    assert.ok(prepare([portrait, lunch, tea], 500).has('chaldea_teatime+hero_portrait'),
        'baseBond=500 不满足 >500，应保留肖像组合');
    // 肖像必选：替换组合过不了必选过滤
    assert.ok(prepare([portrait, lunch, tea], 1000,
        [{type: 'universal', universalType: 'hero_portrait'}]).has('chaldea_teatime+hero_portrait'),
        '肖像必选时不能剪');
    // 池里没有空闲的午餐/午茶（午餐已被本组合占用且无午茶）：无合法替换
    assert.deepEqual([...prepare([portrait, lunch], 1000)].sort(),
        ['chaldea_lunchtime+hero_portrait'], '没有空闲替换时应保留肖像组合');
});

test('低加成通用礼装剪枝：超过从者位数且池里有更高加成时剪掉', () => {
    // 柱子战要池内有冠位才发放免 Cost 礼装位（maxFreeSlots>0），否则规则不生效
    const grand = makeServant({id: 900, name: '冠位', isGrandSvt: true, traits: ['attributeStar']});
    const other = makeServant({id: 901, name: '普通'});
    const low2 = {type: 'universal', universalType: 'bond_2_ce', bonusRate: 0.02, cost: 9};
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', bonusRate: 0.1, cost: 12};
    const comboNames = (prep) => prep.combos.map(c => {
        const counts = new Map();
        for (const ce of c.ces) {
            const k = ce.universalType || ce.trait || ce.type;
            counts.set(k, (counts.get(k) || 0) + 1);
        }
        return [...counts.entries()].map(([k, n]) => (n === 1 ? k : `${k}x${n}`)).join('+');
    });
    const prepare = (cePool) => {
        const prep = prepareOptimization({
            costLimit: 56, cePool, supportCEPool: [], servantPool: [grand, other],
            mode: 'pillar', baseBond: 1000, constraints: {},
            userOptions: {servantOwned: true, servantUpgradable: true}
        });
        assert.ok(prep.combos, prep.constraintError || '应生成组合');
        return comboNames(prep);
    };
    const six = Array.from({length: 6}, () => low2);

    // 6 张 2% > 己方从者位 5，且池里还有午餐可换 → 剪掉
    const withLunch = prepare([...six, lunch]);
    assert.ok(!withLunch.includes('bond_2_cex6'), `6 张 2% 应被剪掉: ${withLunch}`);

    // 池里没有更高加成通用礼装 → 无处可换，保留
    const noBetter = prepare([...six]);
    assert.ok(noBetter.includes('bond_2_cex6'), '没有更高加成可换时应保留 6 张 2%');

    // 只有 5 张（不超过从者位数 5）→ 条件不成立，保留
    const fiveOnly = prepare([...six.slice(0, 5), lunch]);
    assert.ok(fiveOnly.includes('bond_2_cex5'), '不超过从者位数时应保留');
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

test('所罗门（2801200）：通过额外生效名单吃到「迦勒底之人」的混沌且七骑士 +20%', () => {
    const solomon = makeServant({
        id: 2801200,
        name: '所罗门',
        className: 'pretender',
        traits: ['alignmentChaotic', 'alignmentEvil', 'classPretender']
    });
    const cePool = [{type: 'trait', trait: 'chaoticAndSevenKnights', cost: 12}];
    // 优化器端到端：所罗门能拿到 +20%，分数与暴力对照一致
    const config = {servants: [solomon], cePool, supportCEPool: [], costLimit: 56, baseBond: 1000};
    const result = runOptimize(config);
    assert.ok(result.topResults.length > 0);
    const member = result.topResults[0].team.find(m => m && !m.isSupport);
    assert.ok(member, '所罗门应被选入队伍');
    assert.ok(member.ce && member.ce.trait === 'chaoticAndSevenKnights', '所罗门应佩戴该礼装');
    assert.ok(Math.abs(result.topResults[0].totalScore - bruteForce(config)) < 1e-6,
        `worker=${result.topResults[0].totalScore} brute=${bruteForce(config)}`);
    // 不带礼装时分数应更低
    const plain = runOptimize({...config, cePool: []});
    assert.ok(result.topResults[0].totalScore > plain.topResults[0].totalScore);
    // 其他混沌 Pretender 不佩戴/不享受该礼装
    const other = makeServant({
        id: 2800100,
        name: '其他Pretender',
        className: 'pretender',
        traits: ['alignmentChaotic', 'alignmentEvil', 'classPretender']
    });
    const otherResult = runOptimize({...config, servants: [other]});
    const otherMember = otherResult.topResults[0].team.find(m => m && !m.isSupport);
    assert.equal(otherMember && otherMember.ce ? otherMember.ce.trait : null, null, '其他混沌 Pretender 不应佩戴该礼装');
});

test('所罗门（2801200）：组队结算对「迦勒底之人」生效 +20%，普通混沌 Pretender 不吃', () => {
    const previousWindow = globalThis.window;
    globalThis.window = {currentEvents: [], currentTeamMode: 'normal'};
    try {
        const solomon = makeServant({id: 2801200, name: '所罗门', className: 'pretender', traits: ['alignmentChaotic', 'classPretender']});
        const other = makeServant({id: 2800100, name: '其他', className: 'pretender', traits: ['alignmentChaotic', 'classPretender']});
        const ce = {type: 'trait', trait: 'chaoticAndSevenKnights', cost: 12};
        const team = new Array(6).fill(null);
        team[0] = {servant: solomon, formKey: 'asc0', ce, extraCE: null, isSupport: false};
        team[1] = {servant: other, formKey: 'asc0', ce: null, extraCE: null, isSupport: false};
        const result = calculateTeamBondGain(team, {baseBond: 1000, activeEventIds: []}, []);
        // 所罗门吃 +20%： (1000 + 200) × 1.2 = 1440；其他 Pretender 无加成：1000 × 1.2 = 1200
        assert.equal(result.details[0].points, 1440);
        assert.equal(result.details[1].points, 1200);
    } finally {
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
    }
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

// ==================== 搜索约束 ====================
function ownTeam(result) {
    return (result.topResults[0].team || []).filter(member => member && !member.isSupport);
}

test('必选从者一定进队，排除从者一定不进队', () => {
    const servants = Array.from({length: 6}, (_, i) => makeServant({id: i + 1, name: '从者' + (i + 1), cost: 8}));
    const result = runOptimize({
        servants,
        costLimit: 60,
        constraints: {requiredServantIds: ['6'], excludedServantIds: ['1']}
    });
    assert.ok(result.topResults.length > 0);
    for (const row of result.topResults) {
        const ids = row.team.filter(m => m && !m.isSupport).map(m => String(m.servant.id));
        assert.ok(ids.includes('6'), '必选从者必须在队里');
        assert.ok(!ids.includes('1'), '排除从者不能进队');
    }
});

test('必选从者无法满足时返回约束原因', () => {
    const servants = [
        makeServant({id: 1, name: '大Cost', cost: 16}),
        makeServant({id: 2, name: '普通', cost: 8})
    ];
    const result = runOptimize({
        servants,
        costLimit: 10,
        constraints: {requiredServantIds: ['1']}
    });
    assert.equal(result.topResults.length, 0);
    assert.ok(result.constraintError, '应给出约束无法满足的原因');
});

test('指定形态：必选从者只使用指定形态', () => {
    const servant = makeServant({
        id: 1,
        name: '双形态',
        cost: 12,
        forms: [
            {k: 'asc0', n: '第一阶段', c: 12, t: ['alignmentLawful']},
            {k: 'asc3', n: '第三阶段', c: 12, t: ['alignmentChaotic']}
        ]
    });
    const result = runOptimize({
        servants: [servant, makeServant({id: 2, name: '陪跑', cost: 12})],
        costLimit: 60,
        constraints: {requiredServantIds: ['1'], formOverrides: {'1': 'asc3'}}
    });
    const member = ownTeam(result).find(m => String(m.servant.id) === '1');
    assert.ok(member, '必选从者应在队里');
    assert.equal(member.formKey, 'asc3');
    assert.equal(member.formMatters, false, '指定形态后不需要形态徽章');
});

test('己方礼装必选/排除生效', () => {
    const servants = Array.from({length: 4}, (_, i) => makeServant({id: i + 1, name: '从者' + (i + 1), cost: 8}));
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', name: '午餐', bonusRate: 0.1, cost: 12};
    const trait = {type: 'trait', trait: 'chaoticAndSevenKnights', name: '混沌且七骑士', cost: 12};
    const result = runOptimize({
        servants,
        costLimit: 60,
        cePool: [lunch, trait],
        constraints: {
            ownCE: {
                required: [{type: 'universal', universalType: 'chaldea_lunchtime'}],
                excluded: [{type: 'trait', trait: 'chaoticAndSevenKnights'}]
            }
        }
    });
    assert.ok(result.topResults.length > 0);
    for (const row of result.topResults) {
        const ces = row.team.filter(m => m && !m.isSupport && m.ce).map(m => m.ce);
        assert.ok(ces.some(ce => ce.universalType === 'chaldea_lunchtime'), '必选礼装应出现');
        assert.ok(!ces.some(ce => ce.trait === 'chaoticAndSevenKnights'), '排除礼装不应出现');
    }
});

test('必选通用礼装只占需要的张数，不会挤掉更优的通用礼装', () => {
    const servants = Array.from({length: 4}, (_, i) => makeServant({id: i + 1, name: '从者' + (i + 1), cost: 8}));
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', name: '午餐', bonusRate: 0.1, cost: 12};
    const bond5 = {type: 'universal', universalType: 'bond_5_ce', name: '5%', bonusRate: 0.05, cost: 12};
    const result = runOptimize({
        servants,
        costLimit: 60,
        cePool: [lunch, bond5, {...bond5}],
        constraints: {ownCE: {required: [{type: 'universal', universalType: 'bond_5_ce'}]}}
    });
    assert.ok(result.topResults.length > 0);
    const ces = result.topResults[0].team.filter(m => m && !m.isSupport && m.ce).map(m => m.ce);
    assert.ok(ces.some(ce => ce.universalType === 'bond_5_ce'), '必选礼装应出现');
    assert.ok(ces.some(ce => ce.universalType === 'chaldea_lunchtime'), '必选 5% 时午餐仍应被选中');
});

test('职阶排除：被排除的职阶不会进队', () => {
    const servants = [
        ...Array.from({length: 3}, (_, i) => makeServant({id: i + 1, name: 'Saber' + (i + 1), cost: 8, className: 'saber'})),
        ...Array.from({length: 3}, (_, i) => makeServant({id: i + 4, name: 'Archer' + (i + 1), cost: 8, className: 'archer'}))
    ];
    const result = runOptimize({
        servants,
        costLimit: 60,
        constraints: {classConstraints: {required: [], excluded: ['saber']}}
    });
    assert.ok(result.topResults.length > 0);
    for (const row of result.topResults) {
        const classes = row.team.filter(m => m && !m.isSupport).map(m => m.servant.className);
        assert.ok(classes.every(className => className !== 'saber'), '排除的职阶不应出现');
    }
});

test('职阶必选：只允许所选职阶（等价于排除其余职阶）', () => {
    const servants = [
        ...Array.from({length: 3}, (_, i) => makeServant({id: i + 1, name: 'Saber' + (i + 1), cost: 8, className: 'saber'})),
        ...Array.from({length: 3}, (_, i) => makeServant({id: i + 4, name: 'Caster' + (i + 1), cost: 8, className: 'caster'}))
    ];
    const result = runOptimize({
        servants,
        costLimit: 60,
        constraints: {classConstraints: {required: ['caster'], excluded: []}}
    });
    assert.ok(result.topResults.length > 0);
    for (const row of result.topResults) {
        const classes = row.team.filter(m => m && !m.isSupport).map(m => m.servant.className);
        assert.ok(classes.length > 0);
        assert.ok(classes.every(className => className === 'caster'), '只应出现必选职阶');
    }
});

test('必选从者与职阶约束冲突时返回原因', () => {
    const servants = [
        makeServant({id: 1, name: 'Saber', cost: 8, className: 'saber'}),
        makeServant({id: 2, name: 'Caster', cost: 8, className: 'caster'})
    ];
    const result = runOptimize({
        servants,
        costLimit: 60,
        constraints: {
            requiredServantIds: ['1'],
            classConstraints: {required: [], excluded: ['saber']}
        }
    });
    assert.equal(result.topResults.length, 0);
    assert.ok(result.constraintError && result.constraintError.includes('职阶'), '应提示职阶冲突');
});

test('助战礼装必选时绕过「午餐被午茶支配」剪枝', () => {
    const servant = makeServant({id: 1, name: '单人', cost: 12});
    const tea = {type: 'universal', universalType: 'chaldea_teatime', name: '午茶', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 12};
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', name: '午餐', bonusRate: 0.1, cost: 12};
    const result = runOptimize({
        servants: [servant],
        costLimit: 60,
        supportCEPool: [tea, lunch],
        constraints: {supportCE: {required: [{type: 'universal', universalType: 'chaldea_lunchtime'}]}}
    });
    assert.ok(result.topResults.length > 0);
    const support = result.topResults[0].team.find(m => m && m.isSupport);
    assert.equal(support.ce.universalType, 'chaldea_lunchtime');
});

test('助战礼装排除后不会出现在方案里', () => {
    const servant = makeServant({id: 1, name: '单人', cost: 12});
    const tea = {type: 'universal', universalType: 'chaldea_teatime', name: '午茶', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 12};
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', name: '午餐', bonusRate: 0.1, cost: 12};
    const result = runOptimize({
        servants: [servant],
        costLimit: 60,
        supportCEPool: [tea, lunch],
        constraints: {supportCE: {excluded: [{type: 'universal', universalType: 'chaldea_teatime'}]}}
    });
    assert.ok(result.topResults.length > 0);
    for (const row of result.topResults) {
        const support = row.team.find(m => m && m.isSupport);
        assert.ok(!support.ce || support.ce.universalType !== 'chaldea_teatime', '排除的助战礼装不应出现');
    }
});

test('助战礼装通用支配：2 个助战位时跨 Cost 比较，且保留英灵肖像固定加成', () => {
    // 一名星特性 + 一名无特性，让「星或恶」只覆盖部分形态，避免它反过来支配午茶
    const servants = [
        makeServant({id: 501, name: '星', traits: ['attributeStar']}),
        makeServant({id: 502, name: '普通', traits: []})
    ];
    const tea = {type: 'universal', universalType: 'chaldea_teatime', name: '午茶', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 12};
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', name: '午餐', bonusRate: 0.1, cost: 0};
    const bond5 = {type: 'universal', universalType: 'bond_5_ce', name: '5%', bonusRate: 0.05, cost: 9};
    const portrait = {type: 'universal', universalType: 'hero_portrait', name: '肖像', directBonus: 50, cost: 5};
    const trait = {type: 'trait', trait: 'starOrEvil', name: '星或恶', cost: 0};
    const nameOf = combo => combo.map(ce => ce.universalType || ce.trait || ce.type).sort().join('+');
    const prepare = (supportCEPool, required = [], mode = 'pillar') => {
        const prep = prepareOptimization({
            costLimit: 60,
            cePool: [],
            supportCEPool,
            servantPool: servants,
            mode,
            baseBond: 1000,
            constraints: required.length ? {supportCE: {required}} : {},
            userOptions: {servantOwned: true, servantUpgradable: true}
        });
        assert.ok(prep.supportCombos, prep.constraintError || '应生成助战组合');
        return new Set(prep.supportCombos.map(nameOf));
    };

    const combos = prepare([tea, lunch, bond5, trait]);
    assert.deepEqual([...combos].sort(), ['chaldea_lunchtime+chaldea_teatime', 'chaldea_teatime+starOrEvil']);

    const requiredCombos = prepare([tea, lunch, bond5, trait], [{type: 'universal', universalType: 'bond_5_ce'}]);
    assert.deepEqual([...requiredCombos].sort(), ['bond_5_ce+chaldea_teatime', 'bond_5_ce+starOrEvil']);

    const portraitCombos = prepare([tea, portrait]);
    assert.deepEqual([...portraitCombos], ['chaldea_teatime+hero_portrait'],
        '英灵肖像的 +50 固定加成不能被高百分比礼装误判为支配，且两槽必须填满');

    const normalCombos = prepare([tea, lunch, bond5, trait], [], 'normal');
    assert.deepEqual([...normalCombos].sort(), ['chaldea_teatime', 'starOrEvil'],
        '1 个助战位时不再枚举空助战组合');
});

test('CE dominance chain: superset coverage prunes dominated combos', () => {
    // entry masks: starOrEvil covers all; livingHuman covers e0,e1; chaotic covers e0
    const entries = [
        {mask: 0b111},
        {mask: 0b011},
        {mask: 0b001}
    ];
    const traitIndex = new Map([
        ['starOrEvil', 0],
        ['livingHuman', 1],
        ['chaoticAndSevenKnights', 2]
    ]);
    const ce = (trait, cost = 12) => ({type: 'trait', trait, name: trait, cost});
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', name: 'lunch', bonusRate: 0.1, cost: 12};
    const star = ce('starOrEvil');
    const living = ce('livingHuman');
    const chaotic = ce('chaoticAndSevenKnights');

    const dom = buildCEDominance([star, living, chaotic, lunch], entries, traitIndex, new Set(), false);
    assert.ok(dom, 'dominance map should be built');
    assert.ok(comboIsDominated([chaotic], dom), 'chaotic is dominated by living/star');
    assert.ok(comboIsDominated([living], dom), 'living is dominated by star');
    assert.ok(comboIsDominated([lunch], dom), 'lunch (10%) is dominated by trait (20%)');
    assert.ok(!comboIsDominated([star], dom), 'star itself is not dominated');
    assert.ok(!comboIsDominated([star, lunch], dom), 'single star copy already used, lunch can stay');
    assert.ok(comboIsDominated([star, chaotic], dom), 'chaotic can be replaced by free living');

    const twoStars = buildCEDominance([star, {...star}, lunch], entries, traitIndex, new Set(), false);
    assert.ok(comboIsDominated([star, lunch], twoStars), 'second star copy is available');

    const required = buildCEDominance([star, lunch], entries, traitIndex, new Set(['universal:chaldea_lunchtime']), false);
    assert.ok(!comboIsDominated([lunch], required), 'required CE must not be pruned');
});

test('DP path matches enumeration top score', () => {
    const servants = Array.from({length: 6}, (_, i) => makeServant({
        id: 900 + i,
        name: `dp-s${i}`,
        cost: 12,
        rank: 0
    }));
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', name: 'lunch', bonusRate: 0.1, cost: 12};
    const opts = {servants, cePool: [lunch], costLimit: 100};
    const enumerated = runOptimize(opts);
    const dp = runOptimize({...opts, algorithm: 'dp'});
    assert.ok(enumerated.topResults.length > 0);
    assert.ok(dp.topResults.length > 0);
    assert.equal(dp.topResults[0].totalScore, enumerated.topResults[0].totalScore);
});

test('DP path matches enumeration with required servant and party provider', () => {
    const servants = Array.from({length: 6}, (_, i) => makeServant({id: i + 1, name: 'dp-req' + (i + 1), cost: 8}));
    const constraints = {requiredServantIds: ['6'], excludedServantIds: ['1']};
    const enumerated = runOptimize({servants, costLimit: 60, constraints});
    const dp = runOptimize({servants, costLimit: 60, constraints, algorithm: 'dp'});
    assert.ok(dp.topResults.length > 0);
    assert.equal(dp.topResults[0].totalScore, enumerated.topResults[0].totalScore);
    const ids = dp.topResults[0].team.filter(m => m && !m.isSupport).map(m => String(m.servant.id));
    assert.ok(ids.includes('6'));
    assert.ok(!ids.includes('1'));

    const partyServants = [
        makeServant({id: 11, name: 'p1', cost: 8}),
        makeServant({id: 12, name: 'p2', cost: 8}),
        makeServant({id: 13, name: 'p3', cost: 8}),
        makeServant({id: 14, name: 'p4', cost: 8}),
        makeServant({id: 15, name: 'p5', cost: 8}),
        makeServant({id: 16, name: 'party', cost: 0})
    ];
    const partyEnumerated = runOptimize({servants: partyServants, partyProviders: [{svtId: 16, percent: 5}]});
    const partyDp = runOptimize({servants: partyServants, partyProviders: [{svtId: 16, percent: 5}], algorithm: 'dp'});
    assert.ok(partyDp.topResults.length > 0);
    assert.equal(partyDp.topResults[0].totalScore, partyEnumerated.topResults[0].totalScore);
    assert.ok(partyDp.topResults[0].team.some(m => m && String(m.servant.id) === '16' && !m.isSupport));
});

test('DP path honors required/excluded own CE', () => {
    const servants = Array.from({length: 5}, (_, i) => makeServant({id: i + 1, name: 'dp-ce' + (i + 1), cost: 8}));
    const lunch = {type: 'universal', universalType: 'chaldea_lunchtime', name: 'lunch', bonusRate: 0.1, cost: 12};
    const bond5 = {type: 'universal', universalType: 'bond_5_ce', name: 'bond5', bonusRate: 0.05, cost: 12};
    const trait = {type: 'trait', trait: 'chaoticAndSevenKnights', name: 'trait', cost: 12};
    const constraints = {
        ownCE: {
            required: [{type: 'universal', universalType: 'chaldea_lunchtime'}],
            excluded: [{type: 'trait', trait: 'chaoticAndSevenKnights'}]
        }
    };
    const opts = {servants, costLimit: 70, cePool: [lunch, bond5, trait], constraints};
    const enumerated = runOptimize(opts);
    const dp = runOptimize({...opts, algorithm: 'dp'});
    assert.ok(dp.topResults.length > 0);
    assert.equal(dp.topResults[0].totalScore, enumerated.topResults[0].totalScore);
    const ces = dp.topResults[0].team.filter(m => m && !m.isSupport && m.ce).map(m => m.ce);
    assert.ok(ces.some(ce => ce.universalType === 'chaldea_lunchtime'));
    assert.ok(!ces.some(ce => ce.trait === 'chaoticAndSevenKnights'));
});

test('DP path applies event self bonus like enumeration', () => {
    const servants = Array.from({length: 5}, (_, i) => makeServant({id: 40 + i, name: 'dp-event' + i, cost: 8}));
    const ids = servants.map(servant => servant.id);
    const currentEvents = [
        {id: 9, campaigns: [{target: 'questFriendship', calcType: 'addition', value: 5000, targetIds: ids}]}
    ];
    const opts = {servants, costLimit: 70, currentEvents, activeEventIds: ['9']};
    const enumerated = runOptimize(opts);
    const dp = runOptimize({...opts, algorithm: 'dp'});
    assert.ok(dp.topResults.length > 0);
    assert.equal(dp.topResults[0].totalScore, enumerated.topResults[0].totalScore);
});

test('DP handles fewer than five eligible servants', () => {
    const servants = Array.from({length: 4}, (_, i) => makeServant({id: 70 + i, name: 'dp-small' + i, cost: 8}));
    const opts = {servants, costLimit: 60};
    const enumerated = runOptimize(opts);
    const dp = runOptimize({...opts, algorithm: 'dp'});
    assert.ok(dp.topResults.length > 0);
    assert.equal(dp.topResults[0].totalScore, enumerated.topResults[0].totalScore);
    assert.equal(dp.topResults[0].team.filter(m => m && !m.isSupport && m.servant.id < 70).length, 0);
});

test('DP handles grand mode like enumeration', () => {
    const grand = makeServant({id: 99, name: 'grand', cost: 12});
    grand.isGrandSvt = true;
    const servants = [
        makeServant({id: 81, name: 'g1', cost: 8}),
        makeServant({id: 82, name: 'g2', cost: 8}),
        makeServant({id: 83, name: 'g3', cost: 8}),
        makeServant({id: 84, name: 'g4', cost: 8}),
        makeServant({id: 85, name: 'g5', cost: 8}),
        grand
    ];
    const payload = {
        costLimit: 117,
        cePool: [
            {type: 'universal', universalType: 'chaldea_lunchtime', name: 'lunch', bonusRate: 0.1, cost: 12},
            {type: 'universal', universalType: 'bond_5_ce', name: 'bond5', bonusRate: 0.05, cost: 12}
        ],
        supportCEPool: [],
        servantPool: servants,
        mode: 'grand',
        selectedClass: 'saber',
        grandServants: [grand],
        baseBond: 1000,
        constraints: {},
        userOptions: {baseBond: 1000, servantOwned: true, servantUpgradable: true}
    };
    const enumerated = optimize(payload);
    const dp = optimize({...payload, algorithm: 'dp'});
    assert.ok(dp.topResults.length > 0);
    assert.equal(dp.topResults[0].totalScore, enumerated.topResults[0].totalScore);
    assert.ok(dp.topResults[0].team.some(m => m && String(m.servant.id) === '99'));
});

test('戴冠战/柱子战：未固定从者但锁定第二张礼装时强制该位置为冠位并保留礼装锁', () => {
    for (const mode of ['grand', 'pillar']) {
        const grand = makeServant({id: 9900, name: 'grand', cost: 12});
        grand.isGrandSvt = true;
        const normals = Array.from({length: 5}, (_, i) => makeServant({
            id: 9901 + i, name: 'normal' + i, cost: 9, traits: ['attributeStar']
        }));
        const payload = {
            costLimit: 200,
            cePool: [
                {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12, name: 'lunch'},
                {type: 'universal', universalType: 'bond_5_ce', cost: 12, name: 'bond5'}
            ],
            supportCEPool: [],
            servantPool: [grand, ...normals],
            mode,
            selectedClass: mode === 'grand' ? 'saber' : '',
            grandServants: mode === 'grand' ? [grand] : [],
            baseBond: 1000,
            constraints: {},
            // 只锁槽位 2 的两张礼装，不固定该位从者；第二礼装锁隐含该位必须是冠位从者
            ceSlotLocks: {
                2: {
                    kind: 'bond',
                    key: 'universal:chaldea_lunchtime',
                    extra: {kind: 'bond', key: 'universal:bond_5_ce'}
                }
            },
            userOptions: {baseBond: 1000, servantOwned: true, servantUpgradable: true}
        };
        const prepared = prepareOptimization(payload);
        assert.deepEqual(prepared.extraOwnSlots, [2], `${mode} 应识别未固定从者的第二礼装锁槽位`);
        assert.ok(prepared.supportScoringPositions.every(pos => pos !== 2), `${mode} 该槽位不能作为助战位`);
        assert.deepEqual(encodePreparedForTransfer(prepared, 1).base.extraOwnSlots, [2], `${mode} 预处理转移应保留冠位槽信息`);
        const result = optimize({prepared});
        assert.ok(result.topResults.length > 0, `${mode} 应有可行结果`);
        const team = result.topResults[0].team;
        assert.equal(String(team[2]?.servant?.id), '9900', `${mode} 锁定第二礼装的槽位应为冠位从者`);
        assert.ok(team[2].servant.isGrandSvt, `${mode} 该从者应标记为冠位`);
        assert.equal(team[2].isSupport, false, `${mode} 该槽位不能变成助战位`);
        assert.equal(team[2].ce?.universalType, 'chaldea_lunchtime', `${mode} 主礼装载入锁定礼装`);
        assert.equal(team[2].extraCE?.universalType, 'bond_5_ce', `${mode} 第二礼装槽装入锁定礼装`);
    }
});

test('柱子战：每个上场冠位从者各多1个免费额外礼装位，普通从者没有', () => {
    const grandA = makeServant({id: 31, name: '冠位A', cost: 12});
    grandA.isGrandSvt = true;
    const grandB = makeServant({id: 32, name: '冠位B', cost: 12});
    grandB.isGrandSvt = true;
    const grandC = makeServant({id: 33, name: '冠位C', cost: 12});
    grandC.isGrandSvt = true;
    const normalD = makeServant({id: 34, name: '普通D', cost: 12});
    const cePool = [
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'universal_2_5', cost: 12},
        {type: 'universal', universalType: 'bond_2_ce', cost: 9}
    ];
    const payload = {
        costLimit: 60,
        cePool,
        supportCEPool: [],
        servantPool: [grandA, grandB, grandC, normalD],
        mode: 'pillar',
        baseBond: 1000,
        constraints: {},
        userOptions: {servantOwned: true, servantUpgradable: true}
    };

    const pillar = optimize(payload);
    assert.ok(pillar.topResults.length > 0);
    const ownMembers = pillar.topResults[0].team.filter(m => m && !m.isSupport);
    const grandMembers = ownMembers.filter(m => m.servant.isGrandSvt);
    assert.ok(grandMembers.length >= 1, '队伍里应有冠位从者');
    for (const member of grandMembers) {
        assert.ok(member.extraCE, `冠位从者 ${member.servant.name} 应拿到额外礼装位`);
    }
    for (const member of ownMembers) {
        if (!member.servant.isGrandSvt) assert.ok(!member.extraCE, '普通从者不应有额外礼装位');
    }

    // 免费位的价值：4 人 + 4 张礼装的净 Cost = 48 + (45−36) = 57 ≤ 60；
    // 普通模式同预算只能 4 人 0 礼装或 3 人 1 礼装 → 柱子战必须严格更强
    const normal = optimize({...payload, mode: 'normal'});
    assert.ok(normal.topResults.length > 0);
    assert.ok(pillar.topResults[0].totalScore > normal.topResults[0].totalScore,
        `pillar=${pillar.topResults[0].totalScore} normal=${normal.topResults[0].totalScore}`);

    // 池里没有冠位从者时，柱子战退化为普通模式（额外位数为 0，计分完全一致）
    const noGrandPool = [normalD, makeServant({id: 35, name: '普通E', cost: 12}), makeServant({id: 36, name: '普通F', cost: 12})];
    const pillarNoGrand = optimize({...payload, servantPool: noGrandPool});
    const normalNoGrand = optimize({...payload, servantPool: noGrandPool, mode: 'normal'});
    assert.equal(pillarNoGrand.topResults[0].totalScore, normalNoGrand.topResults[0].totalScore);

    // 必选从者 → 走约束 DP 路径：该路径的 g 状态维同样生效（必选在队、冠位仍拿额外位）
    const constrained = optimize({...payload, constraints: {requiredServantIds: ['34']}});
    assert.ok(constrained.topResults.length > 0);
    const constrainedOwn = constrained.topResults[0].team.filter(m => m && !m.isSupport);
    assert.ok(constrainedOwn.some(m => String(m.servant.id) === '34'), '必选从者应在队中');
    for (const member of constrainedOwn) {
        if (member.servant.isGrandSvt) assert.ok(member.extraCE, '约束路径下冠位从者也应拿到额外礼装位');
    }
});

test('柱子战：候选截断不能挤掉冠位从者——紧 Cost 下仍应全冠位 + 多礼装', () => {
    const mk = (id, isGrand) => {
        const svt = makeServant({id, name: (isGrand ? 'G' : 'N') + id, cost: 12});
        svt.isGrandSvt = isGrand;
        return svt;
    };
    // 普通从者先入池：base 同分时旧实现按入池顺序取前 8，冠位会全部被截出候选，
    // 导致 g 状态维没有候选、免费礼装位预算永远解不开（回归自页面实测 bug）
    const pool = [
        mk(101, false), mk(102, false), mk(103, false), mk(104, false), mk(105, false), mk(106, false),
        mk(1, true), mk(2, true), mk(3, true), mk(4, true), mk(5, true), mk(6, true)
    ];
    const ces = [
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'universal_2_5', cost: 12},
        {type: 'universal', universalType: 'bond_2_ce', cost: 9}
    ];
    const result = optimize({
        costLimit: 56, cePool: ces, supportCEPool: [], servantPool: pool,
        mode: 'pillar', baseBond: 1000, constraints: {},
        userOptions: {servantOwned: true, servantUpgradable: true}
    });
    const top = result.topResults[0];
    assert.ok(top, '应有结果');
    const own = top.team.filter(m => m && !m.isSupport);
    const grands = own.filter(m => m.servant.isGrandSvt).length;
    const cesOnTeam = own.reduce((n, m) => n + (m.ce ? 1 : 0) + (m.extraCE ? 1 : 0), 0);
    // 免费位解锁后：4 冠位 + 4 张礼装（净 Cost 48+0=48 ≤56）远高于无礼装基线 4600
    assert.ok(grands >= 4, `应上至少4名冠位，实际 ${grands}`);
    assert.ok(cesOnTeam >= 3, `应放至少3张礼装，实际 ${cesOnTeam}`);
    assert.ok(top.totalScore > 5000, `分数应超过无礼装基线4600，实际 ${top.totalScore}`);
});

test('柱子战：低分冠位排在候选截断之后仍应可选', () => {
    // 8 名同 Cost 非冠位都吃特性礼装（base 1200），冠位不吃（base 1000）且排在候选截断之外。
    // 旧实现把冠位追加在桶候选末尾，DP 前缀取法在收益位上限内永远取不到它。
    const normals = Array.from({length: 8}, (_, i) => makeServant({
        id: 1800 + i, name: 'n' + i, cost: 12, traits: ['havingAnimalsCharacteristics']
    }));
    const grand = makeServant({id: 1900, name: 'grand', cost: 12, traits: []});
    grand.isGrandSvt = true;
    const result = optimize({
        costLimit: 56, ceSlotLimit: 10,
        cePool: [{type: 'trait', trait: 'havingAnimalsCharacteristics', cost: 12}],
        supportCEPool: [],
        servantPool: [...normals, grand],
        mode: 'pillar', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    });
    assert.ok(result.topResults.length > 0);
    const own = result.topResults[0].team.filter(m => m && !m.isSupport);
    const ids = new Set(own.map(m => String(m.servant.id)));
    assert.ok(ids.has('1900'), '低分冠位应可被选中以解锁免费礼装位');
    assert.ok(own.reduce((n, m) => n + (m.ce ? 1 : 0) + (m.extraCE ? 1 : 0), 0) >= 1, '应带上免费位礼装');
    assert.ok(result.topResults[0].totalScore > 4500, `冠位 + 特性礼装应优于 4 名无礼装 4000，实际 ${result.topResults[0].totalScore}`);
});

test('DP handles multi-form required servant', () => {
    const required = makeServant({
        id: 201,
        name: 'multi',
        cost: 8,
        forms: [
            {k: 'asc0', n: 'a0', c: 8, t: []},
            {k: 'asc3', n: 'a3', c: 12, t: []}
        ]
    });
    const servants = [
        required,
        makeServant({id: 202, name: 'm2', cost: 8}),
        makeServant({id: 203, name: 'm3', cost: 8}),
        makeServant({id: 204, name: 'm4', cost: 8}),
        makeServant({id: 205, name: 'm5', cost: 8}),
        makeServant({id: 206, name: 'm6', cost: 8})
    ];
    const opts = {servants, costLimit: 80, constraints: {requiredServantIds: ['201']}};
    const enumerated = runOptimize(opts);
    const dp = runOptimize({...opts, algorithm: 'dp'});
    assert.ok(dp.topResults.length > 0);
    assert.equal(dp.topResults[0].totalScore, enumerated.topResults[0].totalScore);
    assert.ok(dp.topResults[0].team.some(m => m && !m.isSupport && String(m.servant.id) === '201'));
});

function makeBondServant(id, rank = 0, status = '2') {
    return {
        id,
        name: `svt${id}`,
        className: 'saber',
        cost: 12,
        status,
        friendshipRank: rank,
        friendship: 0,
        bondGrowth: Array.from({length: 15}, (_, i) => (i + 1) * 1000),
        forms: [{k: 'asc0', n: '第一阶段', c: 12, t: []}]
    };
}

function optimizeWithOptions(servants, userOptions, constraints = {}) {
    return optimize({
        costLimit: 117,
        cePool: [],
        supportCEPool: [],
        servantPool: servants,
        mode: 'normal',
        grandServants: [],
        currentEvents: [],
        baseBond: 1000,
        partyProviders: [],
        constraints,
        userOptions
    });
}

test('未拥有从者在允许未拥有时按 0 级牵绊参与计算', () => {
    const servants = Array.from({length: 5}, (_, i) => makeBondServant(100 + i, 0, '0'));
    const result = optimizeWithOptions(servants, {activeEventIds: [], servantOwned: false, servantUpgradable: true});
    assert.ok(result.topResults.length > 0);
    assert.ok(result.topResults[0].totalScore > 0);
    assert.equal(result.topResults[0].team.filter(m => m && !m.isSupport).length, 5);
});

test('未勾选可升级时满 15 绊从者可入队并给队友辐射', () => {
    const servants = [1, 2, 3, 4].map(id => makeBondServant(id));
    servants.push(makeBondServant(5, 15));
    const result = optimizeWithOptions(servants, {activeEventIds: [], servantOwned: true, servantUpgradable: false}, {
        requiredServantIds: ['5']
    });
    assert.ok(result.topResults.length > 0);
    assert.equal(result.topResults[0].totalScore, 5750);
    assert.ok(result.topResults[0].team.some(m => m && !m.isSupport && String(m.servant.id) === '5'));
});

test('未勾选可升级时未满 15 的不可升级从者也可 0 收益入队', () => {
    const servants = [1, 2, 3, 4].map(id => makeBondServant(id));
    servants.push(makeBondServant(5, 10));
    const result = optimizeWithOptions(servants, {activeEventIds: [], servantOwned: true, servantUpgradable: false}, {
        requiredServantIds: ['5']
    });
    assert.ok(result.topResults.length > 0);
    assert.equal(result.topResults[0].totalScore, 4600);
    assert.ok(result.topResults[0].team.some(m => m && !m.isSupport && String(m.servant.id) === '5'));
});

test('全部从者不可升级时仍能组成 0 收益队伍', () => {
    const servants = Array.from({length: 5}, (_, i) => makeBondServant(200 + i, 10));
    const result = optimizeWithOptions(servants, {activeEventIds: [], servantOwned: true, servantUpgradable: false});
    assert.ok(result.topResults.length > 0);
    assert.equal(result.topResults[0].totalScore, 0);
    assert.equal(result.topResults[0].team.filter(m => m && !m.isSupport).length, 5);
});

test('关闭可升级筛选时，大量 0 收益从者不会挤掉可升级从者', () => {
    const upgradable = [1, 2, 3, 4].map(id => makeBondServant(id, 9));
    const maxed = Array.from({length: 20}, (_, i) => {
        const svt = makeBondServant(300 + i, 10);
        // 10 级即当前开放上限：不可升级，但未满 15，自身收益为 0
        svt.bondGrowth = svt.bondGrowth.slice(0, 10);
        return svt;
    });
    const grand = upgradable[0];
    grand.isGrandSvt = true;
    const result = optimize({
        costLimit: 117,
        cePool: [],
        supportCEPool: [],
        servantPool: [...upgradable, ...maxed],
        mode: 'grand',
        selectedClass: 'saber',
        grandServants: [grand],
        currentEvents: [],
        baseBond: 1000,
        partyProviders: [],
        constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: false}
    });
    assert.ok(result.topResults.length > 0);
    const ids = new Set(result.topResults[0].team.filter(m => m && !m.isSupport).map(m => String(m.servant.id)));
    for (const id of ['1', '2', '3', '4']) assert.ok(ids.has(id));
    assert.ok(result.topResults[0].totalScore > 0);
});

test('槽位指定从者与禁用位约束落位', () => {
    const servants = [1, 2, 3, 4, 5].map(id => makeBondServant(id, 0));
    const result = optimize({
        costLimit: 117,
        cePool: [],
        supportCEPool: [],
        servantPool: servants,
        mode: 'normal',
        grandServants: [],
        currentEvents: [],
        baseBond: 1000,
        partyProviders: [],
        constraints: {requiredServantIds: ['1', '5']},
        servantSlotLocks: {0: {svtId: '1'}, 5: {svtId: '5'}},
        inactiveSlots: [],
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    });
    const team = result.topResults[0].team;
    assert.equal(String(team[0].servant.id), '1');
    assert.equal(String(team[5].servant.id), '5');
});

test('系统/禁用位减少可用槽位，全系统位返回空队', () => {
    const servants = [1, 2, 3, 4, 5].map(id => makeBondServant(id, 0));
    const result = optimize({
        costLimit: 117,
        cePool: [],
        supportCEPool: [],
        servantPool: servants,
        mode: 'normal',
        grandServants: [],
        currentEvents: [],
        baseBond: 1000,
        partyProviders: [],
        constraints: {},
        inactiveSlots: [4, 5],
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    });
    const own = result.topResults[0].team.filter(m => m && !m.isSupport).length;
    assert.equal(own, 3);

    const empty = optimize({
        costLimit: 117, cePool: [], supportCEPool: [], servantPool: servants,
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {}, inactiveSlots: [0, 1, 2, 3, 4, 5],
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    });
    assert.equal(empty.topResults[0].totalScore, 0);
    assert.equal(empty.topResults[0].team.filter(Boolean).length, 0);
});

test('位置级精确选人 DP 与暴力枚举一致', () => {
    const buckets = [
        {cost: 12, points: [100, 90, 80]},
        {cost: 13, points: [95, 85]}
    ];
    const got = solveExactPositionAssignment(buckets, 2, 1, 25, 1.2, 1.0);
    const candidates = [];
    buckets.forEach(bucket => bucket.points.forEach(point => candidates.push({cost: bucket.cost, point})));
    let best = -Infinity;
    for (let i = 0; i < candidates.length; i++) {
        for (let j = i + 1; j < candidates.length; j++) {
            if (candidates[i].cost + candidates[j].cost > 25) continue;
            const pair = [candidates[i].point, candidates[j].point].sort((a, b) => b - a);
            best = Math.max(best, pair[0] * 1.2 + pair[1] * 1.0);
        }
    }
    assert.equal(got, best);
});

test('Worker 分片：约束路径与无约束路径合并后的最优分与不分片一致', () => {
    const servants = Array.from({length: 5}, (_, i) => makeServant({id: 700 + i, name: 'shard' + i, cost: 8}));
    const cePool = [
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'universal_2_5', cost: 12},
        {type: 'universal', universalType: 'bond_2_ce', cost: 9}
    ];
    const base = {
        costLimit: 80, cePool, supportCEPool: [], servantPool: servants,
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {}, algorithm: null,
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const check = (label, payload) => {
        const full = optimize(payload);
        const parts = [0, 1].map(index => optimize({...payload, shard: {index, count: 2}}));
        const merged = parts.flatMap(part => part.topResults || []);
        assert.ok(full.topResults.length > 0, `${label}: 不分片应有结果`);
        const best = Math.max(0, ...merged.map(row => row.totalScore));
        assert.equal(best, full.topResults[0].totalScore, `${label}: 合并后最优分应一致`);
        assert.ok(merged.some(row => row.sig === full.topResults[0].sig), `${label}: 合并结果应包含全局最优方案`);
        // 上界剪枝开启时每个分片各自建立 top5 阈值，评估次数可以不同；
        // 关闭剪枝后分片评估总数应与不分片一致（证明是切分而非重复或漏算）
        const fullNoPrune = optimize({...payload, prune: false});
        const partsNoPrune = [0, 1].map(index => optimize({...payload, prune: false, shard: {index, count: 2}}));
        assert.equal(partsNoPrune[0].evaluationCount + partsNoPrune[1].evaluationCount, fullNoPrune.evaluationCount,
            `${label}: 关闭上界剪枝时评估总数应一致`);
    };
    // 无约束路径
    check('无约束', base);
    // 约束路径（必选从者 → mandatory），此前完全忽略 shard、每个 Worker 全量重算
    check('约束', {...base, constraints: {requiredServantIds: ['702']}});
});

test('DFS 层礼装支配剪枝与关闭支配剪枝的最优分一致', () => {
    // 两个覆盖全体形态的特性礼装（各 1 张，20% Cost12）支配同 Cost 的通用礼装（午餐 10%、5%×2）
    const servants = Array.from({length: 4}, (_, i) => makeServant({
        id: 800 + i, name: 'dom' + i, cost: 12,
        traits: ['alignmentLawful', 'alignmentGood', 'standardClassServant', 'hasCostume']
    }));
    const cePool = [
        {type: 'trait', trait: 'lawfulAndGood', cost: 12},
        {type: 'trait', trait: 'hasCostume', cost: 12},
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'bond_2_ce', cost: 9}
    ];
    const payload = {
        costLimit: 80, cePool, supportCEPool: [], servantPool: servants,
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const withDom = optimize(payload);
    const withoutDom = optimize({...payload, cedominance: false});
    assert.ok(withDom.topResults.length > 0 && withoutDom.topResults.length > 0);
    assert.equal(withDom.topResults[0].totalScore, withoutDom.topResults[0].totalScore);
    // 剪枝确实减少了枚举（评估次数 = 组合数 × 助战组合数）
    assert.ok(withDom.evaluationCount < withoutDom.evaluationCount,
        `dominance=${withDom.evaluationCount} vs no=${withoutDom.evaluationCount}`);

    // 必选礼装不参与支配剪枝：即使被支配也必须保留在组合里
    const requiredPayload = {...payload, constraints: {ownCE: {
        required: [{type: 'universal', universalType: 'chaldea_lunchtime'}]
    }}};
    const reqWithDom = optimize(requiredPayload);
    const reqWithoutDom = optimize({...requiredPayload, cedominance: false});
    assert.ok(reqWithDom.topResults.length > 0 && reqWithoutDom.topResults.length > 0);
    assert.equal(reqWithDom.topResults[0].totalScore, reqWithoutDom.topResults[0].totalScore);
});

test('准备 Worker 流程：准备结果编码→结构化克隆→分片 DP 与直接调用一致', () => {
    const servants = Array.from({length: 5}, (_, i) => makeServant({id: 900 + i, name: 'prep' + i, cost: 8}));
    const cePool = [
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'universal_2_5', cost: 12},
        {type: 'universal', universalType: 'bond_2_ce', cost: 9}
    ];
    const payload = {
        costLimit: 80, cePool, supportCEPool: [], servantPool: servants,
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const full = optimize(payload);
    assert.ok(full.topResults.length > 0);
    const shardCount = 3;
    const prepared = prepareOptimization(payload);
    assert.ok(!prepared.constraintError && !prepared.earlyResult);
    const encoded = encodePreparedForTransfer(prepared, shardCount);
    // 模拟 postMessage 的结构化克隆（prepared 内只有可克隆的 Map/Set/数组/普通对象/TypedArray）
    const wireBase = structuredClone(encoded.base);
    assert.ok(!('combos' in wireBase), '传输格式不应包含原始组合对象');
    const parts = encoded.comboShards.map(shard =>
        optimize({prepared: {...wireBase, shardCombos: structuredClone(shard)}}));
    const merged = parts.flatMap(part => part.topResults || []);
    assert.ok(merged.length > 0);
    assert.equal(Math.max(...merged.map(row => row.totalScore)), full.topResults[0].totalScore);
    // 上界剪枝默认开启后各分片阈值独立；评估次数切分一致性在关闭剪枝时验证
    const fullNoPrune = optimize({...payload, prune: false});
    const partsNoPrune = [0, 1, 2].map(index => optimize({...payload, prune: false, shard: {index, count: 3}}));
    assert.equal(partsNoPrune.reduce((sum, part) => sum + part.evaluationCount, 0), fullNoPrune.evaluationCount);

    // 错误传播：准备阶段直接返回 constraintError，不应进入 DP
    const badPrepared = prepareOptimization({...payload, constraints: {requiredServantIds: ['9999']}});
    assert.ok(badPrepared.constraintError);
    const badResult = optimize({prepared: badPrepared});
    assert.equal(badResult.topResults.length, 0);
    assert.ok(badResult.constraintError);
});

test('柱子战静态初筛：活动自身加成参与排序，不被同 Cost 的特性从者挤出', () => {
    const traitServants = Array.from({length: 12}, (_, i) => makeServant({
        id: 1200 + i, name: 'trait' + i, cost: 12, traits: ['havingAnimalsCharacteristics']
    }));
    const special = makeServant({id: 1300, name: 'event', cost: 12, traits: []});
    const payload = {
        costLimit: 120, ceSlotLimit: 10,
        cePool: [{type: 'trait', trait: 'havingAnimalsCharacteristics', cost: 12}],
        supportCEPool: [],
        servantPool: [...traitServants, special],
        mode: 'pillar', grandServants: [],
        currentEvents: [{id: 'evt', campaigns: [{target: 'questFriendship', targetIds: [1300], value: 100}]}],
        baseBond: 1000, partyProviders: [], constraints: {},
        userOptions: {activeEventIds: ['evt'], servantOwned: true, servantUpgradable: true}
    };
    const withSpecial = optimize(payload);
    const withoutSpecial = optimize({...payload, servantPool: traitServants});
    assert.ok(withSpecial.topResults.length > 0 && withoutSpecial.topResults.length > 0);
    const ids = new Set(withSpecial.topResults[0].team
        .filter(m => m && !m.isSupport)
        .map(m => String(m.servant.id)));
    assert.ok(ids.has('1300'), '带高额活动加成的从者应保留在静态候选里并被选中');
    assert.ok(withSpecial.topResults[0].totalScore > withoutSpecial.topResults[0].totalScore);
});

test('柱子战静态初筛：额外保留 15 绊 provider（即使可升级从者超过 12 个同 Cost）', () => {
    const upgradable = Array.from({length: 13}, (_, i) => makeServant({id: 1400 + i, name: 'u' + i, cost: 12}));
    const provider = makeServant({id: 1500, name: 'provider', cost: 12, rank: 15});
    const payload = {
        costLimit: 120, ceSlotLimit: 10, cePool: [], supportCEPool: [],
        servantPool: [...upgradable, provider],
        mode: 'pillar', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: false}
    };
    const result = optimize(payload);
    assert.ok(result.topResults.length > 0);
    const ids = new Set(result.topResults[0].team
        .filter(m => m && !m.isSupport)
        .map(m => String(m.servant.id)));
    assert.ok(ids.has('1500'), '15 绊 provider 不应被静态初筛裁掉');
});

test('活动 provider 形态枚举：选中与礼装组合匹配的形态', () => {
    const providerServant = makeServant({
        id: 10, name: 'partyProvider', cost: 1,
        forms: [
            {k: 'formA', n: 'A', c: 1, t: ['havingAnimalsCharacteristics']},
            {k: 'formB', n: 'B', c: 1, t: ['FSNServant']}
        ]
    });
    const others = Array.from({length: 4}, (_, i) => makeServant({
        id: 11 + i, name: 'fsn' + i, cost: 1, traits: ['FSNServant']
    }));
    const result = optimize({
        costLimit: 24,
        cePool: [
            {type: 'trait', trait: 'havingAnimalsCharacteristics', cost: 12},
            {type: 'trait', trait: 'FSNServant', cost: 9}
        ],
        supportCEPool: [],
        servantPool: [providerServant, ...others],
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [{svtId: '10', percent: 0}],
        constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    });
    assert.ok(result.topResults.length > 0);
    const member = result.topResults[0].team.find(m => m && !m.isSupport && String(m.servant.id) === '10');
    assert.ok(member, '活动 provider 必须在队');
    assert.equal(member.formKey, 'formB', '应枚举 provider 形态并选用与礼装匹配的形态');
});

test('柱子战 provider 选择：考虑冠位 provider 解锁免费礼装位，不只取最便宜', () => {
    const earners = Array.from({length: 5}, (_, i) => makeServant({id: 1600 + i, name: 'e' + i, cost: 12}));
    const grandProvider = {...makeServant({id: 1700, name: 'grandProvider', cost: 16, rank: 15}), isGrandSvt: true};
    const cheapProvider = makeServant({id: 1701, name: 'cheapProvider', cost: 5, rank: 15});
    const result = optimize({
        costLimit: 64, ceSlotLimit: 10,
        cePool: [{type: 'universal', universalType: 'chaldea_lunchtime', cost: 12}],
        supportCEPool: [],
        servantPool: [...earners, grandProvider, cheapProvider],
        mode: 'pillar', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: false}
    });
    assert.ok(result.topResults.length > 0);
    const ids = new Set(result.topResults[0].team
        .filter(m => m && !m.isSupport)
        .map(m => String(m.servant.id)));
    assert.ok(ids.has('1700'), '应选择冠位 provider 以解锁柱子战免费礼装位');
    assert.ok(!ids.has('1701'), '不应选择更便宜但无免费礼装位的 provider');
});

test('槽位锁定优先于助战位：被从者锁定的槽位不会被选为助战位', () => {
    const servants = [1, 2, 3, 4, 5].map(id => makeServant({id, name: 'lock' + id, cost: 12}));
    const result = optimize({
        costLimit: 117, cePool: [], supportCEPool: [], servantPool: servants,
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {requiredServantIds: ['1']},
        servantSlotLocks: {2: {svtId: '1'}},
        inactiveSlots: [],
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    });
    assert.ok(result.topResults.length > 0);
    const team = result.topResults[0].team;
    assert.equal(String(team[2].servant.id), '1');
    const supportPos = team.findIndex(m => m && m.isSupport);
    assert.ok(supportPos === 1 || supportPos === 3, '助战应落在空闲的前排/后排候选位，而非锁定槽');
});

test('未固定助战位时按空闲槽在前后排各保留一个候选（锁定/禁用位会灵活调整）', () => {
    const servants = [1, 2, 3, 4, 5, 6].map(id => makeServant({id, name: 's' + id, cost: 12}));
    const prepareSlots = ({inactiveSlots = [], servantSlotLocks = {}, supportSlot = null} = {}) => {
        const prepared = prepareOptimization({
            costLimit: 117, cePool: [], supportCEPool: [], servantPool: servants,
            mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
            partyProviders: [], constraints: {}, inactiveSlots, servantSlotLocks, supportSlot,
            userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
        });
        return prepared.supportScoringPositions;
    };
    assert.deepEqual(prepareSlots({}), [2, 3]);
    assert.deepEqual(prepareSlots({inactiveSlots: [2]}), [1, 3]);
    assert.deepEqual(prepareSlots({inactiveSlots: [0, 1, 2]}), [3]);
    assert.deepEqual(prepareSlots({servantSlotLocks: {2: {svtId: '1'}}}), [1, 3]);
    // 前排 3 个 + 后排 1 个（slot3）都被锁定：前排无可选，后排仍保留一个候选
    assert.deepEqual(prepareSlots({servantSlotLocks: {
        0: {svtId: '1'}, 1: {svtId: '2'}, 2: {svtId: '3'}, 3: {svtId: '4'}
    }}), [4]);
    // 前排全占满、后排全空：只保留后排候选
    assert.deepEqual(prepareSlots({servantSlotLocks: {
        0: {svtId: '1'}, 1: {svtId: '2'}, 2: {svtId: '3'}
    }}), [3]);
    // 后排全占满、前排全空：只保留前排候选
    assert.deepEqual(prepareSlots({servantSlotLocks: {
        3: {svtId: '1'}, 4: {svtId: '2'}, 5: {svtId: '3'}
    }}), [2]);
    // 全排/全槽被占满：没有候选位
    assert.deepEqual(prepareSlots({servantSlotLocks: {
        0: {svtId: '1'}, 1: {svtId: '2'}, 2: {svtId: '3'},
        3: {svtId: '4'}, 4: {svtId: '5'}, 5: {svtId: '6'}
    }}), []);
    // 固定助战位仍只取该位（且不可用时去掉）
    assert.deepEqual(prepareSlots({supportSlot: 4}), [4]);
    assert.deepEqual(prepareSlots({supportSlot: 4, inactiveSlots: [4]}), []);
});

test('DP 身份位：跨 Cost 形态与跨 Cost 互斥组被提前规避', () => {
    const multi = makeServant({
        id: 1000, name: 'multiCost', cost: 5,
        forms: [
            {k: 'f5', n: '5', c: 5, t: ['FSNServant']},
            {k: 'f10', n: '10', c: 10, t: ['FSNServant']}
        ]
    });
    const others = Array.from({length: 4}, (_, i) => makeServant({id: 1001 + i, name: 'o' + i, cost: 5, traits: ['FSNServant']}));
    const payload = {
        costLimit: 40, cePool: [], supportCEPool: [],
        servantPool: [multi, ...others],
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const prepared = prepareOptimization(payload);
    assert.ok(prepared.dpConflictKeyCount >= 1);
    const result = optimize(payload);
    const own = result.topResults[0].team.filter(m => m && !m.isSupport);
    assert.ok(own.filter(m => String(m.servant.id) === '1000').length <= 1);

    const a = makeServant({id: 2300700, name: '岸波白野A', cost: 5, traits: ['FSNServant']});
    const b = makeServant({id: 2300800, name: '岸波白野B', cost: 10, traits: ['FSNServant']});
    const groupPayload = {
        ...payload, cePool: [],
        servantPool: [a, b, ...others.slice(0, 3)]
    };
    const groupPrepared = prepareOptimization(groupPayload);
    assert.ok(groupPrepared.dpConflictKeyCount >= 1);
    const groupResult = optimize(groupPayload);
    const groupIds = new Set(groupResult.topResults[0].team
        .filter(m => m && !m.isSupport)
        .map(m => String(m.servant.id)));
    assert.ok(!(groupIds.has('2300700') && groupIds.has('2300800')));
});

test('16 绊上限：15 绊待开放 vs 开放后可升级', () => {
    const pending = makeServant({id: 5001, name: 'pending15', cost: 12, rank: 15});
    pending.bondGrowth = Array.from({length: 16}, (_, i) => (i + 1) * 1000);
    pending.friendshipExceedCount = 5; // 当前开放上限仍是 15
    assert.equal(isServantUpgradable(pending), false, '15 绊待开放仍不可升级');

    const opened = makeServant({id: 5002, name: 'opened15', cost: 12, rank: 15});
    opened.bondGrowth = Array.from({length: 16}, (_, i) => (i + 1) * 1000);
    opened.friendshipExceedCount = 6; // 上限开放到 16
    assert.equal(isServantUpgradable(opened), true, '上限开放后 15 绊从者变为可升级');

    const maxed = makeServant({id: 5003, name: 'max16', cost: 12, rank: 16});
    maxed.bondGrowth = Array.from({length: 16}, (_, i) => (i + 1) * 1000);
    maxed.friendshipExceedCount = 6;
    assert.equal(isServantUpgradable(maxed), false, '16 绊满级不可再升级');
});

test('16 绊上限：15 绊可升级者既赚羁绊又提供辐射，且不享受自己的被动', () => {
    const future15 = makeServant({id: 5010, name: 'future15', cost: 12, rank: 15});
    future15.bondGrowth = Array.from({length: 16}, (_, i) => (i + 1) * 1000);
    future15.friendshipExceedCount = 6;
    const low = makeServant({id: 5011, name: 'low5', cost: 12, rank: 5});
    const team = [null, null, null, null, null, null];
    team[0] = {servant: future15, formKey: 'asc0', ce: null, extraCE: null, isSupport: false};
    team[1] = {servant: low, formKey: 'asc0', ce: null, extraCE: null, isSupport: false};
    const result = calculateTeamBondGain(team, {baseBond: 1000, activeEventIds: []}, []);
    // future15 自身也吃自己的 +25%（游戏实测口径）→ 1250 × 1.2；low5 同样享受 1 个提供者 → 1250 × 1.2
    assert.equal(result.details[0].points, 1500);
    assert.equal(result.details[1].points, 1500);
    assert.equal(result.totalPoints, 3000);
});

test('16 绊上限：15 绊待开放/16 绊 MAX 仍可提供辐射', () => {
    const pending15 = makeServant({id: 5020, name: 'pending15', cost: 12, rank: 15});
    pending15.bondGrowth = Array.from({length: 16}, (_, i) => (i + 1) * 1000);
    pending15.friendshipExceedCount = 5;
    const max16 = makeServant({id: 5021, name: 'max16', cost: 12, rank: 16});
    max16.bondGrowth = Array.from({length: 16}, (_, i) => (i + 1) * 1000);
    max16.friendshipExceedCount = 6;
    const low = makeServant({id: 5022, name: 'low5', cost: 12, rank: 5});
    const team = [null, null, null, null, null, null];
    team[0] = {servant: pending15, formKey: 'asc0', ce: null, extraCE: null, isSupport: false};
    team[1] = {servant: max16, formKey: 'asc0', ce: null, extraCE: null, isSupport: false};
    team[2] = {servant: low, formKey: 'asc0', ce: null, extraCE: null, isSupport: false};
    const result = calculateTeamBondGain(team, {baseBond: 1000, activeEventIds: []}, []);
    assert.equal(result.details[0].points, 0, '待开放 15 绊不可赚羁绊');
    assert.equal(result.details[1].points, 0, '16 绊 MAX 不可赚羁绊');
    assert.equal(result.details[2].points, 1800, '低绊收益者应享受两个 15+ 提供者的 +50%（1500 × 1.2）');
});

test('16 绊上限：优化器能把 15 绊可升级者作为收益者选中', () => {
    const future15 = makeServant({id: 5030, name: 'future15', cost: 12, rank: 15});
    future15.bondGrowth = Array.from({length: 16}, (_, i) => (i + 1) * 1000);
    future15.friendshipExceedCount = 6;
    const others = Array.from({length: 5}, (_, i) => makeServant({id: 5031 + i, name: 'n' + i, cost: 12, rank: 5}));
    const payload = {
        costLimit: 120, cePool: [], supportCEPool: [],
        servantPool: [future15, ...others],
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const withFuture = optimize(payload);
    const withoutFuture = optimize({...payload, servantPool: others});
    assert.ok(withFuture.topResults.length > 0 && withoutFuture.topResults.length > 0);
    const ids = new Set(withFuture.topResults[0].team
        .filter(m => m && !m.isSupport)
        .map(m => String(m.servant.id)));
    assert.ok(ids.has('5030'), '15 绊可升级者应进入收益候选并可被选中');
    assert.ok(withFuture.topResults[0].totalScore > withoutFuture.topResults[0].totalScore);
});

test('16 绊上限：优化器把 16 绊 MAX 继续作为辐射 provider', () => {
    const max16 = makeServant({id: 5040, name: 'max16', cost: 12, rank: 16});
    max16.bondGrowth = Array.from({length: 16}, (_, i) => (i + 1) * 1000);
    max16.friendshipExceedCount = 6;
    const others = Array.from({length: 5}, (_, i) => makeServant({id: 5041 + i, name: 'm' + i, cost: 12, rank: 5}));
    const payload = {
        costLimit: 120, cePool: [], supportCEPool: [],
        servantPool: [max16, ...others],
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const withMax = optimize(payload);
    const withoutMax = optimize({...payload, servantPool: others});
    assert.ok(withMax.topResults.length > 0 && withoutMax.topResults.length > 0);
    const ids = new Set(withMax.topResults[0].team
        .filter(m => m && !m.isSupport)
        .map(m => String(m.servant.id)));
    assert.ok(ids.has('5040'), '16 绊 MAX 应作为 provider 被选用并辐射');
    assert.ok(withMax.topResults[0].totalScore >= withoutMax.topResults[0].totalScore);
});

// ==================== P0 上界剪枝（松弛上界 + 种子阈值） ====================
function sortedTopScores(result) {
    return (result.topResults || []).map(row => row.totalScore).sort((a, b) => b - a);
}

function assertPruneEquivalent(payload, label) {
    const pruned = optimize(payload);
    const unpruned = optimize({...payload, prune: false});
    assert.deepEqual(sortedTopScores(pruned), sortedTopScores(unpruned), `${label}: 上界剪枝不应改变 top5 分数`);
    assert.ok(pruned.evaluationCount <= unpruned.evaluationCount, `${label}: 剪枝后评估次数不应增加`);
    return {pruned, unpruned};
}

test('上界剪枝：中等配置下确实剪枝且与关闭剪枝 top5 一致', () => {
    const traitA = 'chaoticAndSevenKnights';
    const traitB = 'lawfulAndGood';
    const traitC = 'attributeStar';
    const traitList = [traitA, traitB, traitC];
    const servants = Array.from({length: 14}, (_, i) => makeServant({
        id: 2000 + i,
        name: 'prune' + i,
        cost: [7, 9, 12][i % 3],
        traits: traitList.filter((_, j) => (i + j) % 2 === 0),
        className: i % 4 === 0 ? 'caster' : 'saber'
    }));
    const cePool = [
        {type: 'trait', trait: traitA, cost: 12},
        {type: 'trait', trait: traitC, cost: 12},
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        ...Array.from({length: 3}, () => ({type: 'universal', universalType: 'bond_5_ce', cost: 12})),
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5}
    ];
    const supportCEPool = [
        {type: 'trait', trait: traitA, cost: 0},
        {type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0},
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 0}
    ];
    const payload = {
        costLimit: 90, cePool, supportCEPool, servantPool: servants,
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const {pruned, unpruned} = assertPruneEquivalent(payload, '中等配置');
    assert.ok((pruned.comboPruned || 0) + (pruned.contextPruned || 0) > 0, '应实际触发上界剪枝');
    assert.ok(pruned.evaluationCount < unpruned.evaluationCount, '剪枝后评估次数应下降');
});

test('上界剪枝：平分阈值保留并列，top5 与关闭剪枝一致', () => {
    // 所有从者同 Cost、无特性 → 大量完全同分的队伍；阈值处的并列不能被剪掉
    const servants = Array.from({length: 10}, (_, i) => makeServant({
        id: 2500 + i, name: 'tie' + i, cost: 12, traits: []
    }));
    const cePool = [
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        ...Array.from({length: 3}, () => ({type: 'universal', universalType: 'bond_5_ce', cost: 12}))
    ];
    const supportCEPool = [
        {type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0}
    ];
    const payload = {
        costLimit: 75, cePool, supportCEPool, servantPool: servants,
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const {pruned, unpruned} = assertPruneEquivalent(payload, '平分场景');
    assert.equal(pruned.topResults.length, unpruned.topResults.length, '并列 top5 数量应一致');
    assert.equal(pruned.topResults.length, 5, '应保留 5 个不同方案');
});

test('上界剪枝：15 绊辐射 / 活动自身与全队加成 / 固定值礼装不被误剪', () => {
    const earners = Array.from({length: 5}, (_, i) => makeServant({
        id: 3000 + i, name: 'e' + i, cost: 12, traits: ['attributeStar']
    }));
    const providers = Array.from({length: 2}, (_, i) => makeServant({
        id: 3100 + i, name: 'p' + i, cost: 12, rank: 15
    }));
    const cePool = [
        {type: 'trait', trait: 'attributeStar', cost: 12},
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5}
    ];
    const supportCEPool = [
        {type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0},
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 0}
    ];
    const base = {
        costLimit: 80, cePool, supportCEPool, servantPool: [...earners, ...providers],
        mode: 'normal', grandServants: [], baseBond: 1000, constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    assertPruneEquivalent({...base, currentEvents: [], partyProviders: []}, '15 绊辐射');

    // 活动自身加成（campaign）与全队型 provider 同时生效
    const eventPayload = {
        ...base,
        currentEvents: [{
            id: '1',
            campaigns: [{target: 'friendship', targetIds: [3000, 3001], value: 30}]
        }],
        userOptions: {...base.userOptions, activeEventIds: ['1']},
        partyProviders: [{svtId: 3004, percent: 20}]
    };
    assertPruneEquivalent(eventPayload, '活动自身 + 全队 provider');

    // 未显式传 partyProviders 时，精确计分回退读取 currentEvents.partyBonus
    const eventPartyFallback = {
        ...base,
        currentEvents: [{id: '2', campaigns: [], partyBonus: [{svtId: 3002, value: 15}]}],
        userOptions: {...base.userOptions, activeEventIds: ['2']}
    };
    assertPruneEquivalent(eventPartyFallback, '活动 partyBonus 回退');
});

test('活动全队型 provider：满绊/不可升级的玛修形态也可入队提供全队 +5%', () => {
    const mash = makeServant({id: 800100, name: '玛修', cost: 12, rank: 15, traits: []});
    const earners = Array.from({length: 4}, (_, i) => makeServant({
        id: 3200 + i, name: 'earner' + i, cost: 12, rank: 0, traits: ['livingHuman']
    }));
    const base = {
        costLimit: 60, cePool: [], supportCEPool: [], servantPool: [mash, ...earners],
        mode: 'normal', grandServants: [], currentEvents: [], baseBond: 1000,
        constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: false}
    };
    const withoutEvent = optimize(base);
    const eventPayload = {
        ...base,
        currentEvents: [{id: 'evt-mash', campaigns: [], partyBonus: [{svtId: 800100, value: 5}]}],
        partyProviders: [{svtId: 800100, percent: 5}],
        userOptions: {...base.userOptions, activeEventIds: ['evt-mash']}
    };
    const withEvent = optimize(eventPayload);
    assert.ok(withEvent.topResults.length > 0);
    const team = withEvent.topResults[0].team;
    assert.ok(team.some(m => m && !m.isSupport && String(m.servant.id) === '800100'),
        '满绊玛修应能被选为活动 provider');
    assert.ok(withEvent.topResults[0].totalScore > withoutEvent.topResults[0].totalScore,
        '全队 +5% 应提高最优分');
});

test('上界剪枝：戴冠战与柱子战（含玛修/免费礼装位）结果一致', () => {
    const grand = makeServant({id: 4100, name: 'grand', cost: 12});
    grand.isGrandSvt = true;
    const others = Array.from({length: 6}, (_, i) => makeServant({
        id: 4101 + i, name: 'g' + i, cost: [7, 9, 12][i % 3], traits: ['livingHuman']
    }));
    const cePool = [
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        ...Array.from({length: 2}, () => ({type: 'universal', universalType: 'bond_5_ce', cost: 12})),
        {type: 'universal', universalType: 'bond_2_ce', cost: 9}
    ];
    const supportCEPool = [
        {type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0},
        {type: 'universal', universalType: 'bond_5_ce', cost: 0}
    ];
    const grandPayload = {
        costLimit: 80, ceSlotLimit: 6, cePool, supportCEPool,
        servantPool: [grand, ...others],
        mode: 'grand', selectedClass: 'saber', grandServants: [grand],
        currentEvents: [], baseBond: 1000, partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const grandRes = assertPruneEquivalent(grandPayload, '戴冠战');
    assert.ok((grandRes.pruned.comboPruned || 0) + (grandRes.pruned.contextPruned || 0) > 0, '戴冠战应触发剪枝');

    const pillarPayload = {
        costLimit: 75, ceSlotLimit: 10, cePool, supportCEPool,
        servantPool: [grand, ...others],
        mode: 'pillar', selectedClass: '', grandServants: [],
        currentEvents: [], baseBond: 1000, partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const pillarRes = assertPruneEquivalent(pillarPayload, '柱子战（冠位免费礼装位）');
    assert.ok((pillarRes.pruned.comboPruned || 0) + (pillarRes.pruned.contextPruned || 0) > 0, '柱子战应触发剪枝');
});

test('上界剪枝：小规模随机配置与关闭剪枝 top5 一致', () => {
    let seed = 0x5eed1234;
    const nextRandom = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0x100000000;
    };
    const traitPool = ['chaoticAndSevenKnights', 'lawfulAndGood', 'attributeStar', 'livingHuman'];
    for (let iter = 0; iter < 24; iter++) {
        const n = 4 + Math.floor(nextRandom() * 4);
        const servants = Array.from({length: n}, (_, i) => makeServant({
            id: 5000 + iter * 10 + i,
            name: 'rand' + i,
            cost: [4, 7, 9, 12][Math.floor(nextRandom() * 4)],
            rank: nextRandom() < 0.15 ? 15 : Math.floor(nextRandom() * 8),
            traits: traitPool.filter(() => nextRandom() < 0.5),
            className: nextRandom() < 0.3 ? 'caster' : 'saber'
        }));
        const cePool = [];
        if (nextRandom() < 0.7) cePool.push({type: 'universal', universalType: 'chaldea_lunchtime', cost: 12});
        const fiveCopies = 1 + Math.floor(nextRandom() * 3);
        for (let c = 0; c < fiveCopies; c++) {
            cePool.push({type: 'universal', universalType: c < 2 ? 'bond_5_ce' : 'bond_2_ce', cost: c < 2 ? 12 : 9});
        }
        if (nextRandom() < 0.5) cePool.push({type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5});
        for (const trait of traitPool) {
            if (nextRandom() < 0.4) cePool.push({type: 'trait', trait, cost: 12});
        }
        const supportCEPool = [];
        if (nextRandom() < 0.6) {
            supportCEPool.push({type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0});
        }
        if (nextRandom() < 0.5) {
            supportCEPool.push({type: 'trait', trait: traitPool[Math.floor(nextRandom() * traitPool.length)], cost: 0});
        }
        const payload = {
            costLimit: 30 + Math.floor(nextRandom() * 40),
            cePool, supportCEPool, servantPool: servants,
            mode: 'normal', grandServants: [], currentEvents: [],
            baseBond: nextRandom() < 0.5 ? 1000 : 2000,
            partyProviders: [], constraints: {},
            userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
        };
        assertPruneEquivalent(payload, `随机配置 #${iter}`);
    }
});

test('上界剪枝：助战礼装槽锁把同一张礼装锁到主/额外位时上界仍安全', () => {
    // 普通模式助战只有 1 个礼装位，但 lock.extra 仍会把同一张礼装对象同时写进 ce 与 extraCE，
    // 精确计分会把这张礼装算两次；上界必须覆盖这个重复贡献，否则会误剪。
    const servants = Array.from({length: 10}, (_, i) => makeServant({
        id: 4500 + i, name: 'lock' + i, cost: [7, 9, 12][i % 3], traits: ['attributeStar']
    }));
    const cePool = [
        {type: 'trait', trait: 'attributeStar', cost: 12},
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        ...Array.from({length: 2}, () => ({type: 'universal', universalType: 'bond_5_ce', cost: 12})),
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5}
    ];
    const supportCEPool = [
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 0},
        {type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0}
    ];
    const payload = {
        costLimit: 80, cePool, supportCEPool, servantPool: servants,
        mode: 'normal', selectedClass: '', grandServants: [], currentEvents: [],
        baseBond: 1000, partyProviders: [], constraints: {},
        supportSlot: 2,
        ceSlotLocks: {
            2: {kind: 'bond', key: 'universal:chaldea_lunchtime', extra: {kind: 'bond', key: 'universal:chaldea_lunchtime'}}
        },
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const {pruned} = assertPruneEquivalent(payload, '助战礼装同卡复用');
    assert.ok((pruned.comboPruned || 0) + (pruned.contextPruned || 0) > 0, '应实际触发上界剪枝');
});

test('上界剪枝：柱子战必选从者与 party provider 不被误剪', () => {
    // 同 Cost 15 个可升级形态；把必选/ provider 放在最后，覆盖完整候选池下的上界剪枝
    const servants = Array.from({length: 15}, (_, i) => makeServant({
        id: 6700 + i, name: 'trunc' + i, cost: 12, traits: []
    }));
    const cePool = [
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        ...Array.from({length: 2}, () => ({type: 'universal', universalType: 'bond_5_ce', cost: 12})),
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5}
    ];
    const base = {
        costLimit: 120, ceSlotLimit: 10, cePool, supportCEPool: [],
        servantPool: servants, mode: 'pillar', selectedClass: '', grandServants: [],
        currentEvents: [], baseBond: 1000, partyProviders: [],
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const requiredId = '6714';
    const prepRequired = prepareOptimization({...base, constraints: {requiredServantIds: [requiredId]}});
    assert.ok(prepRequired.groups.get(12).some(entry => entry.svtKey === requiredId),
        '必选形态应完整保留在 groups 中（静态预筛已移除）');
    const requiredPayload = {...base, constraints: {requiredServantIds: [requiredId]}};
    const requiredPruned = optimize(requiredPayload);
    const requiredUnpruned = optimize({...requiredPayload, prune: false});
    assert.deepEqual(planSignatures(requiredPruned), planSignatures(requiredUnpruned),
        '必选从者不应导致上界误剪');
    assert.ok(requiredPruned.topResults.length > 0);
    assert.ok(requiredPruned.topResults[0].team.some(member => member && !member.isSupport
        && String(member.servant.id) === requiredId), '必选从者应在最优方案中');

    // 仅作为活动 party provider 时也要进入组合级上界候选集
    const providerPayload = {...base, partyProviders: [{svtId: Number(requiredId), percent: 20}]};
    const providerPruned = optimize(providerPayload);
    const providerUnpruned = optimize({...providerPayload, prune: false});
    assert.deepEqual(planSignatures(providerPruned), planSignatures(providerUnpruned),
        'party provider 不应导致上界误剪');
});

test('上界剪枝：15 绊 provider 占位容量与柱子战玛修状态不误剪', () => {
    // 3 个非可升级 15 绊 provider（其中一个是柱子战玛修）+ 可升级收益者；
    // 旧上界会把 +75% 辐射与满额收益位同时放宽，导致剪枝失效；容量感知上界需正确枚举 provider 数量 q。
    const providers = [
        makeServant({id: 6801, name: 'p1', cost: 12, rank: 15}),
        makeServant({id: 6802, name: 'p2', cost: 12, rank: 15}),
        makeServant({id: 6803, name: 'p3', cost: 3, rank: 15}),
        makeServant({id: 800100, name: 'mash', cost: 0, rank: 15})
    ];
    const earners = Array.from({length: 5}, (_, i) => makeServant({
        id: 6810 + i, name: 'e' + i, cost: [7, 9, 12][i % 3], rank: 5,
        traits: i % 2 === 0 ? ['livingHuman'] : []
    }));
    const cePool = [
        {type: 'trait', trait: 'livingHuman', cost: 12},
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        ...Array.from({length: 2}, () => ({type: 'universal', universalType: 'bond_5_ce', cost: 12})),
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5}
    ];
    const supportCEPool = [
        {type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0},
        {type: 'trait', trait: 'livingHuman', cost: 0},
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 0}
    ];
    const payload = {
        costLimit: 90, ceSlotLimit: 10, cePool, supportCEPool,
        servantPool: [...providers, ...earners],
        mode: 'pillar', selectedClass: '', grandServants: [],
        currentEvents: [], baseBond: 1000, partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: false}
    };
    const pruned = optimize(payload);
    const unpruned = optimize({...payload, prune: false});
    assert.ok(pruned.topResults.length > 0);
    assert.deepEqual(planSignatures(pruned), planSignatures(unpruned),
        '15 绊 provider 与玛修状态场景下剪枝不应改变 top5');
    assert.ok((pruned.comboPruned || 0) + (pruned.contextPruned || 0) > 0, '应触发上界剪枝');
});

// ==================== DP 可达 Cost 位图（稀疏遍历） ====================
function planSignatures(result) {
    return (result.topResults || []).map(row => `${row.totalScore}|${row.sig}`);
}

test('DP 可达 Cost 位图：开关切换后 top5 方案与评估计数完全一致', () => {
    const assertBitmapEquivalent = (payload, label) => {
        const bitmap = optimize(payload);
        const dense = optimize({...payload, costBitmap: false});
        assert.deepEqual(planSignatures(bitmap), planSignatures(dense), `${label}: 位图与稠密遍历的 top5 方案应完全一致`);
        assert.equal(bitmap.evaluationCount, dense.evaluationCount, `${label}: 评估次数应一致`);
        assert.equal(bitmap.dupSkipped, dense.dupSkipped, `${label}: 去重次数应一致`);
        assert.equal(bitmap.contextPruned, dense.contextPruned, `${label}: 剪枝计数应一致`);
        assert.equal(bitmap.comboPruned, dense.comboPruned, `${label}: 组合剪枝计数应一致`);
        return bitmap;
    };

    // 多形态跨 Cost（冲突身份位 dpMaskCount>1）+ 15 绊可升级者（辐射人数维 rStateDim>1）
    // + 15 绊不可升级 provider + 支持组合/活动 party 状态，覆盖 DP 状态各维度
    const future15 = makeServant({id: 6001, name: 'future15', rank: 15, cost: 12, traits: ['attributeStar']});
    future15.bondGrowth = Array.from({length: 16}, (_, i) => (i + 1) * 1000);
    future15.friendshipExceedCount = 6;
    const multi = makeServant({
        id: 6002, name: 'multi', cost: 3, traits: ['attributeStar'],
        forms: [
            {k: 'asc0', n: '第一阶段', c: 3, t: ['attributeStar']},
            {k: 'asc3', n: '第三阶段', c: 12, t: ['attributeStar', 'livingHuman']}
        ]
    });
    const others = Array.from({length: 5}, (_, i) => makeServant({
        id: 6003 + i, name: 'b' + i, cost: [7, 9, 12][i % 3],
        rank: i === 0 ? 15 : 5,
        traits: i % 2 === 0 ? ['livingHuman'] : []
    }));
    const cePool = [
        {type: 'trait', trait: 'attributeStar', cost: 12},
        {type: 'trait', trait: 'livingHuman', cost: 12},
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        ...Array.from({length: 2}, () => ({type: 'universal', universalType: 'bond_5_ce', cost: 12})),
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5}
    ];
    const supportCEPool = [
        {type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0},
        {type: 'trait', trait: 'attributeStar', cost: 0},
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 0}
    ];
    const normalPayload = {
        costLimit: 80, cePool, supportCEPool,
        servantPool: [future15, multi, ...others],
        mode: 'normal', grandServants: [], currentEvents: [],
        baseBond: 1000, partyProviders: [{svtId: 6007, percent: 15}], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const normalRes = assertBitmapEquivalent(normalPayload, '普通多形态+辐射');
    assert.ok(normalRes.topResults.length > 0);

    // 柱子战：g 状态维（0..gStateMax 多层）与免费礼装位
    const grandSvt = makeServant({id: 6010, name: 'grand', cost: 12, traits: ['attributeStar']});
    grandSvt.isGrandSvt = true;
    const pillarPayload = {
        ...normalPayload,
        ceSlotLimit: 8,
        servantPool: [grandSvt, future15, multi, ...others],
        mode: 'pillar', selectedClass: '', partyProviders: []
    };
    const pillarRes = assertBitmapEquivalent(pillarPayload, '柱子战多层 g');
    assert.ok(pillarRes.topResults.length > 0);
    // 关闭剪枝时同样应一致（覆盖 DP 在所有上下文上的完整状态空间）
    assertBitmapEquivalent({...pillarPayload, prune: false}, '柱子战多层 g（关闭剪枝）');
});

// ==================== Cost 桶构建有界缓存 ====================
test('Cost 桶缓存：开启/关闭结果一致，命中与容量淘汰不改变方案', () => {
    // 5% 通用礼装（1 张）与 2.5%×2（每张 2.5%）产生相同总百分比：
    // 当 Cost 不同但礼装效果相同时，桶构建结果相同，应命中缓存；
    // 同时 Cost 不同使后续预算不同，验证缓存键不影响 DP/计分。
    const servants = Array.from({length: 5}, (_, i) => makeServant({
        id: 6500 + i, name: 'c' + i, cost: 12, traits: []
    }));
    const cePool = [
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'universal_2_5', cost: 12},
        {type: 'universal', universalType: 'universal_2_5', cost: 12}
    ];
    const supportCEPool = [
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 0}
    ];
    const basePayload = {
        costLimit: 60, cePool, supportCEPool, servantPool: servants,
        mode: 'normal', grandServants: [], currentEvents: [],
        baseBond: 1000, partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true},
        prune: false
    };
    const off = optimize({...basePayload, bucketCache: false});
    const on = optimize({...basePayload, bucketCache: true, bucketCacheMax: 32});
    assert.deepEqual(planSignatures(on), planSignatures(off), 'Cost 桶缓存不应改变 top5 方案');
    assert.equal(on.evaluationCount, off.evaluationCount, '评估次数应一致');
    assert.equal(on.dupSkipped, off.dupSkipped, '去重次数应一致');
    assert.ok((on.bucketCacheHits || 0) > 0, '应实际命中 Cost 桶缓存');
    assert.equal(off.bucketCacheHits || 0, 0, '关闭缓存时不应有命中');
    assert.ok((on.bucketCacheHits || 0) + (on.bucketCacheMisses || 0) > 0);

    // 极小容量验证 FIFO 淘汰后结果仍一致
    const tiny = optimize({...basePayload, bucketCache: true, bucketCacheMax: 1});
    assert.deepEqual(planSignatures(tiny), planSignatures(off), '小容量淘汰后 top5 方案应一致');
    assert.ok((tiny.bucketCacheEvicted || 0) > 0, '容量为 1 时应发生淘汰');

    // 必选从者 + 活动 party provider + partyState 维度下同样不能串缓存
    const constrained = {
        ...basePayload,
        constraints: {requiredServantIds: ['6500']},
        partyProviders: [{svtId: 6501, percent: 20}]
    };
    const offConstrained = optimize({...constrained, bucketCache: false});
    const onConstrained = optimize({...constrained, bucketCache: true});
    assert.deepEqual(planSignatures(onConstrained), planSignatures(offConstrained),
        '带必选与 party provider 时 Cost 桶缓存不应改变结果');
    assert.equal(onConstrained.evaluationCount, offConstrained.evaluationCount);
});

// ==================== 批次编码 + 共享全局 top5 阈值 ====================
test('批次编码与共享全局阈值：逐批协调结果与单次求解一致', () => {
    const servants = Array.from({length: 8}, (_, i) => makeServant({
        id: 7000 + i, name: 'batch' + i, cost: [7, 9, 12][i % 3],
        traits: i % 2 === 0 ? ['livingHuman'] : []
    }));
    const cePool = [
        {type: 'trait', trait: 'livingHuman', cost: 12},
        {type: 'universal', universalType: 'chaldea_lunchtime', cost: 12},
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'bond_5_ce', cost: 12},
        {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5}
    ];
    const supportCEPool = [
        {type: 'universal', universalType: 'chaldea_teatime', ownBonusRate: 0.05, supportBonusRate: 0.15, cost: 0}
    ];
    const payload = {
        costLimit: 70, cePool, supportCEPool, servantPool: servants,
        mode: 'normal', grandServants: [], currentEvents: [],
        baseBond: 1000, partyProviders: [], constraints: {},
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    };
    const prepared = prepareOptimization(payload);
    assert.ok(!prepared.constraintError && !prepared.earlyResult);
    const encoded = encodePreparedForBatches(prepared, 4);
    assert.ok(encoded.batches.length > 1, '应切成多个批次');
    assert.equal(encoded.base.comboCount, prepared.combos.length, 'base 应携带组合总数');
    let decodedCombos = 0;
    for (const batch of encoded.batches) decodedCombos += batch.offsets.length - 1;
    assert.equal(decodedCombos, prepared.combos.length, '批次应覆盖全部组合');

    const full = optimize(payload);
    const unpruned = optimize({...payload, prune: false});
    const coordSig = new Map();
    const top = [];
    const insertTop = (item, signature) => {
        let existing = -1;
        for (let i = 0; i < top.length; i++) if (top[i].sig === signature) { existing = i; break; }
        if (existing >= 0) {
            if (item.totalScore <= top[existing].totalScore) return;
            top.splice(existing, 1);
        }
        if (top.length >= 5 && item.totalScore <= top[4].totalScore) return;
        let i = 0;
        while (i < top.length && top[i].totalScore >= item.totalScore) i++;
        top.splice(i, 0, {sig: signature, totalScore: item.totalScore});
        if (top.length > 5) top.length = 5;
    };
    let coordEvalCount = 0;
    for (const batch of encoded.batches) {
        const threshold = top.length >= 5 ? top[4].totalScore : null;
        const part = optimize({
            prepared: {...encoded.base, shardCombos: batch, initialThreshold: threshold}
        });
        coordEvalCount += part.evaluationCount || 0;
        for (const item of part.topResults || []) {
            const signature = item.sig || `${item.totalScore}`;
            const previous = coordSig.get(signature);
            if (!previous || item.totalScore > previous.totalScore) coordSig.set(signature, item);
            insertTop(item, signature);
        }
    }
    const coordScores = [...coordSig.values()].map(item => item.totalScore).sort((a, b) => b - a).slice(0, 5);
    assert.deepEqual(coordScores, sortedTopScores(full), '逐批协调的 top5 分数应与单次求解一致');
    assert.deepEqual(coordScores, sortedTopScores(unpruned), '共享阈值剪枝不应丢 top5');
    assert.ok(coordEvalCount > 0);
});
