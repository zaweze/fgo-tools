import test from 'node:test';
import assert from 'node:assert/strict';

import {
    getBondCoinsToMax,
    getFullBuildCoinCost,
    calculateCoinPlanning,
    calculateShopCoinSuggestion,
    calculateAfterLevel120
} from '../public/modules/servantCoinPlanning.js';

const rules = {
    mashSvtId: '800100',
    bondCoins: {
        standard: [5, 5, 5, 5, 5, 5, 20, 20, 20, 40, 50, 60, 60, 60, 60],
        mash: [10, 10, 20, 20, 30, 30, 40, 40, 40, 60, 60, 60, 60, 60, 60]
    },
    appendUnlockCoinCost: 120,
    grailCoinCost: 30,
    grailCoinMinLevel: 100,
    maxAppendSkills: 5,
    maxLevelCap: 120
};

function makeServant(overrides = {}) {
    return {
        svtId: '100100',
        owned: true,
        levelCap: 100,
        appendUnlocked: 2,
        appendCoinSpent: 240,
        grailCoinSpent: 0,
        coinBalance: 120,
        bondRank: 11,
        ...overrides
    };
}

test('getBondCoinsToMax：从当前羁绊到 15 级还能获得的从者币', () => {
    assert.equal(getBondCoinsToMax(makeServant({bondRank: 10}), rules), 290);
    assert.equal(getBondCoinsToMax(makeServant({bondRank: 11}), rules), 240);
    assert.equal(getBondCoinsToMax(makeServant({bondRank: 15}), rules), 0);
    assert.equal(getBondCoinsToMax(makeServant({svtId: '800100', bondRank: 10}), rules), 300,
        '玛修使用专用羁绊币表');
});

test('calculateCoinPlanning：根据等级上限与追加技能倒推已用从者币', () => {
    const plan = calculateCoinPlanning(makeServant({
        levelCap: 104,
        appendUnlocked: 2,
        appendCoinSpent: 240,
        grailCoinSpent: 60
    }), rules);
    assert.equal(plan.usedCoins, 300);
    assert.equal(plan.appendCoinSpent, 240);
    assert.equal(plan.grailCoinSpent, 60);

    const fallback = calculateCoinPlanning(makeServant({
        levelCap: 104,
        appendUnlocked: 2,
        appendCoinSpent: undefined,
        grailCoinSpent: undefined
    }), rules);
    assert.equal(fallback.usedCoins, 300, '接口未提供分项时可按规则推算');
});

test('getFullBuildCoinCost：120 级 + 5 追加共需 900 从者币', () => {
    assert.equal(getFullBuildCoinCost(rules), 900);
});

test('calculateCoinPlanning：追加技能优先时先补追加槽，剩余再升等级上限', () => {
    const servant = makeServant({
        levelCap: 100,
        appendUnlocked: 2,
        coinBalance: 120,
        bondRank: 11,
        appendCoinSpent: 240,
        grailCoinSpent: 0
    });
    const plan = calculateCoinPlanning(servant, rules, {priority: 'append'});
    assert.equal(plan.availableCoins, 360);
    assert.equal(plan.finalAppendUnlocked, 5);
    assert.equal(plan.finalLevelCap, 100);
    assert.equal(plan.remainingCoins, 0);
    assert.equal(plan.totalCoinsForMax, 600);
    assert.equal(plan.coinShortfall, 300);
});

test('calculateCoinPlanning：等级上限优先时先把圣杯升满，再开追加技能', () => {
    const servant = makeServant({
        levelCap: 100,
        appendUnlocked: 2,
        coinBalance: 120,
        bondRank: 11,
        appendCoinSpent: 240,
        grailCoinSpent: 0
    });
    const plan = calculateCoinPlanning(servant, rules, {priority: 'level'});
    assert.equal(plan.availableCoins, 360);
    assert.equal(plan.finalLevelCap, 120);
    assert.equal(plan.finalAppendUnlocked, 2);
    assert.equal(plan.remainingCoins, 60);
});

test('calculateCoinPlanning：余额不足时优先项外的剩余币仍继续利用', () => {
    const servant = makeServant({
        levelCap: 100,
        appendUnlocked: 4,
        appendCoinSpent: 480,
        grailCoinSpent: 0,
        coinBalance: 150,
        bondRank: 15
    });
    const appendFirst = calculateCoinPlanning(servant, rules, {priority: 'append'});
    assert.equal(appendFirst.finalAppendUnlocked, 5);
    assert.equal(appendFirst.finalLevelCap, 102, '补完追加槽后剩余 30 币再升一次圣杯');

    const levelFirst = calculateCoinPlanning(servant, rules, {priority: 'level'});
    assert.equal(levelFirst.finalLevelCap, 110);
    assert.equal(levelFirst.finalAppendUnlocked, 4);
});

test('calculateCoinPlanning：按目标追加技能数量分配，剩余币再升等级上限', () => {
    const servant = makeServant({
        levelCap: 100,
        appendUnlocked: 0,
        appendCoinSpent: 0,
        grailCoinSpent: 0,
        coinBalance: 500,
        bondRank: 15
    });
    const plan = calculateCoinPlanning(servant, rules, {priority: 'append', appendTarget: 1});
    assert.equal(plan.finalAppendUnlocked, 1);
    assert.equal(plan.finalLevelCap, 120);
    assert.equal(plan.remainingCoins, 80);
});

test('calculateCoinPlanning：按目标等级上限分配，剩余币再开追加技能', () => {
    const servant = makeServant({
        levelCap: 100,
        appendUnlocked: 0,
        appendCoinSpent: 0,
        grailCoinSpent: 0,
        coinBalance: 500,
        bondRank: 15
    });
    const plan = calculateCoinPlanning(servant, rules, {priority: 'level', levelTarget: 102});
    assert.equal(plan.finalLevelCap, 102);
    assert.equal(plan.finalAppendUnlocked, 3);
    assert.equal(plan.remainingCoins, 110);
});

test('calculateShopCoinSuggestion：不足满配时按商店剩余库存补足缺口', () => {
    const servant = makeServant({
        levelCap: 100,
        appendUnlocked: 2,
        appendCoinSpent: 240,
        grailCoinSpent: 0,
        coinBalance: 120,
        bondRank: 11,
        revivalShop: {
            entries: [{
                exchangeable: true,
                remainingPurchases: 48,
                setNum: 10,
                costPerPurchase: 50
            }]
        }
    });
    const plan = calculateCoinPlanning(servant, rules);
    assert.equal(plan.coinShortfall, 300);
    const suggestion = calculateShopCoinSuggestion(servant, rules, plan);
    assert.deepEqual(suggestion, {
        shortfall: 300,
        suggestedCoins: 300,
        suggestedLeafCost: 1500,
        purchases: 30,
        remainingShortfall: 0,
        coversAll: true
    });
});

test('calculateShopCoinSuggestion：缺口非整组时向上取整，库存不足时只建议剩余库存', () => {
    const servant = makeServant({
        levelCap: 100,
        appendUnlocked: 2,
        appendCoinSpent: 240,
        grailCoinSpent: 0,
        coinBalance: 125,
        bondRank: 11,
        revivalShop: {
            entries: [{
                exchangeable: true,
                remainingPurchases: 20,
                setNum: 10,
                costPerPurchase: 50
            }]
        }
    });
    const suggestion = calculateShopCoinSuggestion(servant, rules);
    assert.equal(suggestion.shortfall, 295);
    assert.equal(suggestion.suggestedCoins, 200, '库存只有 20 次');
    assert.equal(suggestion.suggestedLeafCost, 1000);
    assert.equal(suggestion.remainingShortfall, 95);
    assert.equal(suggestion.coversAll, false);
});

test('calculateShopCoinSuggestion：已足够或没有可兑换商店时返回 null', () => {
    const enough = makeServant({appendUnlocked: 5, appendCoinSpent: 600, levelCap: 120, grailCoinSpent: 300});
    assert.equal(calculateShopCoinSuggestion(enough, rules), null);
    const noShop = makeServant({coinBalance: 0});
    assert.equal(calculateShopCoinSuggestion(noShop, rules), null);
});

test('calculateAfterLevel120：先升到 120 级后剩余币可新开追加技能', () => {
    const servant = makeServant({
        levelCap: 90,
        appendUnlocked: 3,
        appendCoinSpent: 360,
        coinBalance: 480,
        bondRank: 14
    });
    const result = calculateAfterLevel120(servant, rules);
    assert.equal(result.coinCostTo120, 300);
    assert.equal(result.remainingAfter120, 240);
    assert.equal(result.currentAppend, 3);
    assert.equal(result.newAppendSlots, 2);
    assert.equal(result.finalAppendUnlocked, 5);
    assert.equal(result.canReach120, true);
});

test('calculateAfterLevel120：不足 120 级或已无追加槽时不支持新开', () => {
    const insufficient = makeServant({
        levelCap: 100,
        appendUnlocked: 2,
        coinBalance: 0,
        bondRank: 10
    });
    const result = calculateAfterLevel120(insufficient, rules);
    assert.equal(result.canReach120, false);
    assert.equal(result.newAppendSlots, 0);

    const fullAppend = makeServant({
        levelCap: 120,
        appendUnlocked: 5,
        appendCoinSpent: 600,
        grailCoinSpent: 300,
        coinBalance: 500,
        bondRank: 15
    });
    const fullResult = calculateAfterLevel120(fullAppend, rules);
    assert.equal(fullResult.remainingAfter120, 500);
    assert.equal(fullResult.newAppendSlots, 0);
});

test('关闭预设满羁绊：不计满绊新增，只按当前持有数量计算', () => {
    const servant = makeServant({
        levelCap: 100,
        appendUnlocked: 2,
        appendCoinSpent: 240,
        grailCoinSpent: 0,
        coinBalance: 120,
        bondRank: 11
    });
    const plan = calculateCoinPlanning(servant, rules, {
        priority: 'append',
        appendTarget: 5,
        assumeMaxBond: false
    });
    assert.equal(plan.futureBondCoins, 0);
    assert.equal(plan.availableCoins, 120);
    assert.equal(plan.finalAppendUnlocked, 3);
    assert.equal(plan.totalCoinsForMax, 360);
    assert.equal(plan.coinShortfall, 540);

    const after = calculateAfterLevel120(servant, rules, {assumeMaxBond: false});
    assert.equal(after.futureBondCoins, 0);
    assert.equal(after.remainingAfter120, -180);
    assert.equal(after.newAppendSlots, 0);
});
