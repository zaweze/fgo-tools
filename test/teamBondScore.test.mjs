// 羁绊点数口径测试
import test from 'node:test';
import assert from 'node:assert/strict';

import { computeServantPoints, fractionToPercentPoints } from '../public/modules/teamBondScore.js';

test('computeServantPoints：基础 + 百分比 + 固定值', () => {
    assert.equal(computeServantPoints({baseBond: 1000}), 1000);
    assert.equal(computeServantPoints({baseBond: 1000, percent: 20}), 1200);
    assert.equal(computeServantPoints({baseBond: 1000, percent: 20, direct: 50}), 1250);
});

test('computeServantPoints：15 绊辐射单独取整', () => {
    // 2 个 provider：floor(1000 × 25 × 2 / 100) = 500
    assert.equal(computeServantPoints({baseBond: 1000, percent: 20, radiationCount: 2}), 1700);
    // 999 × 25% = 249.75 → 249
    assert.equal(computeServantPoints({baseBond: 999, percent: 0, radiationCount: 1}), 999 + 249);
});

test('computeServantPoints：百分比取整与缺省值', () => {
    // 999 × 20% = 199.8 → 199
    assert.equal(computeServantPoints({baseBond: 999, percent: 20}), 999 + 199);
    assert.equal(computeServantPoints({}), 0);
    // 负百分比按数学结果处理（-50% → 一半），辐射人数则夹到 0 以上
    assert.equal(computeServantPoints({baseBond: 1000, percent: -50}), 500);
    assert.equal(computeServantPoints({baseBond: 1000, radiationCount: -3}), 1000);
});

test('fractionToPercentPoints：小数百分比转百分点', () => {
    assert.equal(fractionToPercentPoints(0.2), 20);
    assert.equal(fractionToPercentPoints(0), 0);
    assert.equal(fractionToPercentPoints(undefined), 0);
});
