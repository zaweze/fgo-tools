// utils.js 纯函数单元测试：不依赖 DOM，可直接用 node --test 运行
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    getBondOpenCap,
    isBondPendingOpen,
    getBondMarkTarget,
    servantComparator,
    getSortValue
} from '../public/modules/utils.js';
import { validateTeam } from '../public/modules/bondMath.js';

/**
 * 构造从者测试数据：bondGrowth 为累计经验，第 i 项代表升到 i+1 级所需
 */
function makeServant({id = 100100, rank = 0, exp = 0, exceed = 0, growth = 15, status = '2'} = {}) {
    return {
        id,
        status,
        friendship: exp,
        friendshipRank: rank,
        friendshipExceedCount: exceed,
        bondGrowth: Array.from({length: growth}, (_, i) => (i + 1) * 1000)
    };
}

test('getBondOpenCap：默认 10 级起算，每突破一次 +1', () => {
    assert.equal(getBondOpenCap(makeServant()), 10);
    assert.equal(getBondOpenCap(makeServant({exceed: 3})), 13);
    assert.equal(getBondOpenCap(null), 0);
});

test('getBondOpenCap：玛修初始上限为 5', () => {
    assert.equal(getBondOpenCap(makeServant({id: 800100})), 5);
    assert.equal(getBondOpenCap(makeServant({id: 800100, exceed: 2})), 7);
});

test('getBondOpenCap：不超过 bondGrowth 长度', () => {
    assert.equal(getBondOpenCap(makeServant({exceed: 10, growth: 12})), 12);
    // 无 bondGrowth 数据时不做裁剪
    assert.equal(getBondOpenCap(makeServant({exceed: 10, growth: 0})), 20);
});

test('isBondPendingOpen：达开放上限但未满级为待开放，绝对满级为 MAX', () => {
    assert.equal(isBondPendingOpen(makeServant({rank: 10})), true);
    assert.equal(isBondPendingOpen(makeServant({rank: 10, exceed: 1})), false);
    assert.equal(isBondPendingOpen(makeServant({rank: 15})), false);
    assert.equal(isBondPendingOpen(null), false);
});

test('16 绊数据：15 绊待开放，开放到 16 后解除待开放，16 绊满级为 MAX', () => {
    const pending = makeServant({rank: 15, exceed: 5, growth: 16});
    assert.equal(getBondOpenCap(pending), 15);
    assert.equal(isBondPendingOpen(pending), true);

    const opened = makeServant({rank: 15, exceed: 6, growth: 16});
    assert.equal(getBondOpenCap(opened), 16);
    assert.equal(isBondPendingOpen(opened), false);

    const maxed = makeServant({rank: 16, exceed: 6, growth: 16});
    assert.equal(getBondOpenCap(maxed), 16);
    assert.equal(isBondPendingOpen(maxed), false);
});

test('getBondMarkTarget：首次标记推到 10 级，之后逐级 +1', () => {
    const rank9 = makeServant({rank: 9});
    assert.deepEqual(getBondMarkTarget(rank9), {targetRank: 10, targetExp: 10000});

    // 已开放到 11 级：10 → 11
    const rank10Cap11 = makeServant({rank: 10, exceed: 1});
    assert.deepEqual(getBondMarkTarget(rank10Cap11), {targetRank: 11, targetExp: 11000});

    // 目标不得超过已开放上限：9 级、上限 10 → 10
    const rank9Cap10 = makeServant({rank: 9, exceed: 0});
    assert.equal(getBondMarkTarget(rank9Cap10).targetRank, 10);
});

test('getBondMarkTarget：不可标记的情况返回 null', () => {
    assert.equal(getBondMarkTarget(null), null);
    assert.equal(getBondMarkTarget(makeServant({growth: 0})), null);
    // 已满级
    assert.equal(getBondMarkTarget(makeServant({rank: 15})), null);
    // 待开放（上限 10、已到 10）
    assert.equal(getBondMarkTarget(makeServant({rank: 10})), null);
    // 玛修上限 5、已到 5
    assert.equal(getBondMarkTarget(makeServant({id: 800100, rank: 5})), null);
});

test('servantComparator：不适用（Infinity）在升降序都排最后', () => {
    const upgradable = makeServant({id: 1, rank: 3, exp: 100});
    const maxed = makeServant({id: 2, rank: 15});
    const unowned = makeServant({id: 3, status: '0'});
    const list = [maxed, upgradable, unowned];

    const asc = [...list].sort((a, b) => servantComparator(a, b, 'nextFriendship', 'asc'));
    assert.equal(asc[0].id, 1);

    const desc = [...list].sort((a, b) => servantComparator(a, b, 'nextFriendship', 'desc'));
    assert.equal(desc[0].id, 1, '降序时最需要升级的从者仍排第一');
    assert.ok(desc.slice(1).every(s => getSortValue(s, 'nextFriendship') === Infinity),
        '不适用项必须留在末尾');
});

test('servantComparator：普通数值列仍按方向排序', () => {
    const a = makeServant({id: 1, rank: 3});
    const b = makeServant({id: 2, rank: 7});
    assert.ok(servantComparator(a, b, 'friendshipRank', 'asc') < 0);
    assert.ok(servantComparator(a, b, 'friendshipRank', 'desc') > 0);
});

test('servantComparator：牵绊等级同级时待开放优先，再按下一级所需羁绊降序', () => {
    // 同为 5 级、均为开放状态：下一级所需较大的先排（friendship 越小，剩余越大）
    const lessRemaining = makeServant({id: 1, rank: 5, exp: 5000});
    const largerRemaining = makeServant({id: 2, rank: 5, exp: 1000});
    const asc = [lessRemaining, largerRemaining]
        .sort((a, b) => servantComparator(a, b, 'friendshipRank', 'asc'));
    assert.deepEqual(asc.map(s => s.id), [2, 1]);

    // 同为 10 级：待开放（超出开放上限）优先于已开放
    const pending = makeServant({id: 3, rank: 10, exceed: 0});
    const open = makeServant({id: 4, rank: 10, exceed: 1, exp: 0});
    const ascPending = [open, pending]
        .sort((a, b) => servantComparator(a, b, 'friendshipRank', 'asc'));
    assert.deepEqual(ascPending.map(s => s.id), [3, 4]);

    // 下一级所需牵绊不适用的从者始终排最后
    const unowned = makeServant({id: 5, rank: 5, exp: 0, status: '0'});
    const ascUnowned = [unowned, largerRemaining, lessRemaining]
        .sort((a, b) => servantComparator(a, b, 'friendshipRank', 'asc'));
    assert.deepEqual(ascUnowned.map(s => s.id), [2, 1, 5]);
});

test('servantComparator：从者等级/宝具等级按当前值排序，未拥有或缺档案排最后', () => {
    const low = {...makeServant({id: 1}), profile: {level: 80, np: 1}};
    const high = {...makeServant({id: 2}), profile: {level: 100, np: 5}};
    const unowned = {...makeServant({id: 3, status: '0'}), profile: {level: 120, np: 5}};
    const noProfile = {...makeServant({id: 4}), profile: null};
    const list = [high, unowned, low, noProfile];

    const ascLevel = [...list].sort((a, b) => servantComparator(a, b, 'level', 'asc'));
    assert.deepEqual(ascLevel.map(s => s.id), [1, 2, 3, 4]);
    const descLevel = [...list].sort((a, b) => servantComparator(a, b, 'level', 'desc'));
    assert.deepEqual(descLevel.map(s => s.id), [2, 1, 3, 4],
        '不适用项在降序时也留在末尾');

    const ascNp = [...list].sort((a, b) => servantComparator(a, b, 'np', 'asc'));
    assert.deepEqual(ascNp.map(s => s.id), [1, 2, 3, 4]);
    const descNp = [...list].sort((a, b) => servantComparator(a, b, 'np', 'desc'));
    assert.deepEqual(descNp.map(s => s.id), [2, 1, 3, 4]);
});

test('validateTeam：戴冠战的分组职阶由 classMatcher 判定', () => {
    const team = [
        {servant: {id: 1, name: '冠位裁定者', className: 'ruler', isGrandSvt: true}, ce: null, isSupport: false},
        {servant: {id: 'support', name: '助战从者'}, ce: null, isSupport: true},
        null, null, null, null
    ];
    const extra1Matcher = (className) => ['ruler', 'avenger', 'moonCancer', 'shielder'].includes(className);

    assert.equal(validateTeam(team, 'grand', 'extra1', extra1Matcher).valid, true);
    // 不传 matcher 时按 selectedClass 精确比较：extra1 不是 real className，必然不通过
    assert.equal(validateTeam(team, 'grand', 'extra1').valid, false);
    // 普通模式不校验冠位从者
    assert.equal(validateTeam(team, 'normal').valid, true);
});

test('validateTeam：ExtraⅠ 分组允许 2 名冠位同队，全队必须在分组内；七骑单职阶出现 2 名冠位视为数据异常', () => {
    const extra1Matcher = (className) => ['ruler', 'avenger', 'moonCancer', 'shielder'].includes(className);
    const support = {servant: {id: 'support', name: '助战从者'}, ce: null, isSupport: true};
    const grandRuler = {servant: {id: 1, name: '冠位裁定者', className: 'ruler', isGrandSvt: true}, ce: null, isSupport: false};
    const grandAvenger = {servant: {id: 2, name: '冠位复仇者', className: 'avenger', isGrandSvt: true}, ce: null, isSupport: false};

    // 双冠位同组同队：合法（只有 1 个额外礼装位生效，由优化器发放，这里不校验礼装位）
    const dualGrandTeam = [grandRuler, grandAvenger, support, null, null, null];
    assert.equal(validateTeam(dualGrandTeam, 'grand', 'extra1', extra1Matcher).valid, true);

    // 全队必须在所选分组内：混入七骑从者要被拦
    const offTeam = [grandRuler, {servant: {id: 3, name: '普通剑士', className: 'saber'}, ce: null, isSupport: false}, support, null, null, null];
    const off = validateTeam(offTeam, 'grand', 'extra1', extra1Matcher);
    assert.equal(off.valid, false);
    assert.ok(off.error.includes('只能使用所选职阶'));

    // 七骑单职阶只有 1 个冠位王座：出现 2 名冠位 = 数据异常
    const twoSabers = [
        {servant: {id: 11, name: '冠位Saber A', className: 'saber', isGrandSvt: true}, ce: null, isSupport: false},
        {servant: {id: 12, name: '冠位Saber B', className: 'saber', isGrandSvt: true}, ce: null, isSupport: false},
        support, null, null, null
    ];
    assert.equal(validateTeam(twoSabers, 'grand', 'saber').valid, false);
});
