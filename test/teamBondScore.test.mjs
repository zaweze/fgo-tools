// 羁绊点数口径测试
import test from 'node:test';
import assert from 'node:assert/strict';

import { computeServantPoints, fractionToPercentPoints } from '../public/modules/teamBondScore.js';

test('computeServantPoints：基础 + 百分比 + 固定值', () => {
    assert.equal(computeServantPoints({baseBond: 1000}), 1000);
    assert.equal(computeServantPoints({baseBond: 1000, percent: 20}), 1200);
    assert.equal(computeServantPoints({baseBond: 1000, percent: 20, direct: 50}), 1250);
});

test('computeServantPoints：固定值在位次倍率之后结算，不被放大', () => {
    // (1000 + 200) × 1.24 + 50 = 1538，而不是 (1000 + 200 + 50) × 1.24 = 1550
    assert.equal(computeServantPoints({baseBond: 1000, percent: 20, direct: 50, rowMultiplier: 1.24}), 1538);
    // 15 绊辐射仍属于百分比乘区，先加进去再乘位次倍率
    assert.equal(computeServantPoints({baseBond: 1000, percent: 20, radiationCount: 1, rowMultiplier: 1.2}), 1740);
    // 缺省位次倍率为 1
    assert.equal(computeServantPoints({baseBond: 1000, direct: 50, rowMultiplier: undefined}), 1050);
});

test('computeServantPoints：15 绊辐射与百分比同桶取整', () => {
    assert.equal(computeServantPoints({baseBond: 1000, percent: 20, radiationCount: 2}), 1700);
    assert.equal(computeServantPoints({baseBond: 999, percent: 0, radiationCount: 1}), 1248);
    // 999 × 145% = 1448.55 → 1448（旧口径会先分别取整得到 999+199+249=1447）
    assert.equal(computeServantPoints({baseBond: 999, percent: 20, radiationCount: 1}), 1448);
});

test('computeServantPoints：位次倍率先 floor 再乘百分比（游戏实测）', () => {
    // 术阶戴冠战实测：base 4748，前排 95% 加成
    assert.equal(computeServantPoints({baseBond: 4748, percent: 95, rowMultiplier: 1.2}), 11109);
    assert.equal(computeServantPoints({baseBond: 4748, percent: 95}), 9258);
    assert.equal(computeServantPoints({baseBond: 4748, percent: 75}), 8309);
    // 同基础 4748 的实测反推：前排 105% 加成应为 11678（旧口径会得到 11679）
    assert.equal(computeServantPoints({baseBond: 4748, percent: 105, rowMultiplier: 1.2}), 11678);
});

test('computeServantPoints：百分比取整与缺省值', () => {
    // 999 × 20% = 199.8 → 199
    assert.equal(computeServantPoints({baseBond: 999, percent: 20}), 999 + 199);
    assert.equal(computeServantPoints({}), 0);
    // 负百分比按数学结果处理（-50% → 一半），辐射人数则夹到 0 以上
    assert.equal(computeServantPoints({baseBond: 1000, percent: -50}), 500);
    assert.equal(computeServantPoints({baseBond: 1000, radiationCount: -3}), 1000);
});

test('computeServantPoints：最终结果统一乘倍率在固定值之后结算', () => {
    // (999 + 199 + 50) × 2，不在任何一个中间步骤放大
    assert.equal(computeServantPoints({baseBond: 999, percent: 20, direct: 50, pointMultiplier: 2}), 2496);
    assert.equal(computeServantPoints({baseBond: 999, percent: 20, direct: 50, pointMultiplier: 1}), 1248);
});

test('fractionToPercentPoints：小数百分比转百分点', () => {
    assert.equal(fractionToPercentPoints(0.2), 20);
    assert.equal(fractionToPercentPoints(0), 0);
    assert.equal(fractionToPercentPoints(undefined), 0);
});
