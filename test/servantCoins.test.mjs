import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const coins = require('../server/servantCoins.js');

test('从者币规则：九周年后普通从者与玛修的羁绊币', () => {
    assert.deepEqual(coins.BOND_COIN_REWARDS,
        [5, 5, 5, 5, 5, 5, 20, 20, 20, 40, 50, 60, 60, 60, 60]);
    assert.equal(coins.getBondCoinTotal('100100', 6), 30);
    assert.equal(coins.getBondCoinTotal('100100', 9), 90);
    assert.equal(coins.getBondCoinTotal('100100', 10), 130);
    assert.equal(coins.getBondCoinTotal('100100', 11), 180);
    assert.equal(coins.getBondCoinTotal('100100', 15), 420);
    assert.equal(coins.getBondCoinTotal('100100', 99), 420, '超过 15 级按 15 级算');

    assert.deepEqual(coins.getBondCoinRewards('800100'),
        [10, 10, 20, 20, 30, 30, 40, 40, 40, 60, 60, 60, 60, 60, 60]);
    assert.equal(coins.getBondCoinTotal('800100', 9), 240);
    assert.equal(coins.getBondCoinTotal('800100', 10), 300);
    assert.equal(coins.getBondCoinTotal('800100', 15), 600);
});

test('从者币消耗：追加技能 120/个，100 级后圣杯转临 30/次', () => {
    assert.equal(coins.getAppendCoinCost(0), 0);
    assert.equal(coins.getAppendCoinCost(1), 120);
    assert.equal(coins.getAppendCoinCost(5), 600);
    assert.equal(coins.getGrailCoinSpent(90), 0);
    assert.equal(coins.getGrailCoinSpent(100), 0);
    assert.equal(coins.getGrailCoinSpent(102), 30);
    assert.equal(coins.getGrailCoinSpent(120), 300);
});

test('buildRevivalShopState：剩余库存、解锁条件与叶子余额可换数量', () => {
    const servants = [
        {id: 100100, name: 'A', rarity: 5, coin: {itemId: 10010001, summonNum: 90}},
        {id: 100200, name: 'B', rarity: 4, coin: {itemId: 10020001, summonNum: 50}}
    ];
    const shops = [
        {
            id: 200001, shopType: 'revivalItem', targetIds: [10010001],
            cost: {item: {id: 48, name: '巡灵之叶'}, amount: 50},
            setNum: 10, limitNum: 48,
            releaseConditions: [{condType: 'svtGet', condValues: [100100], condNum: 1}],
            openedAt: 1, closedAt: 9999999999
        },
        {
            id: 200002, shopType: 'revivalItem', targetIds: [10020001],
            cost: {item: {id: 48, name: '巡灵之叶'}, amount: 100},
            setNum: 10, limitNum: 48,
            releaseConditions: [{condType: 'svtGet', condValues: [100200], condNum: 1}],
            openedAt: 1, closedAt: 9999999999
        }
    ];
    const state = coins.buildRevivalShopState({
        shops,
        servants,
        userShop: [{shopId: '200001', num: '8'}],
        ownedSvtIds: new Set(['100100']),
        leafBalance: 1000,
        now: 1000
    });

    assert.equal(state.entries.length, 2);
    const first = state.entries[0];
    assert.equal(first.remainingPurchases, 40);
    assert.equal(first.remainingCoins, 400);
    assert.equal(first.remainingLeafCost, 2000);
    assert.equal(first.unlocked, true);
    assert.equal(first.exchangeable, true);
    const second = state.entries[1];
    assert.equal(second.unlocked, false);
    assert.equal(second.exchangeable, false);
    assert.equal(second.remainingCoins, 480);

    assert.equal(state.totals.exchangeableEntries, 1);
    assert.equal(state.totals.remainingCoins, 400);
    assert.equal(state.totals.allRemainingCoins, 880);
    assert.equal(state.totals.affordableCoins, 200, '1000 叶全部买 50 叶/10 币，可换 200 币');
    assert.equal(state.totals.affordableLeafCost, 1000);
    assert.equal(state.totals.leafRemainingAfterAffordable, 0);
    assert.equal(state.bySvt['100100'].remainingCoins, 400);
    assert.equal(state.bySvt['100200'].remainingCoins, 0);
});

test('buildCoinState：汇总用户余额、羁绊/追加/圣杯消耗与巡灵商店', () => {
    const replaced = {
        userSvt: [{
            id: '111', svtId: '100100', lv: '100', limitCount: '4', exceedCount: '5',
            treasureDeviceLv1: '2', skillLv1: '10', skillLv2: '10', skillLv3: '10'
        }],
        userSvtStorage: [],
        userSvtCoin: [{svtId: '100100', num: '120'}],
        userSvtCollection: [{svtId: '100100', status: '2', friendshipRank: '11'}],
        userSvtAppendPassiveSkill: [{svtId: '100100', unlockNums: [100, 101]}],
        userShop: [{shopId: '200001', num: '8'}],
        userItem: [{itemId: '48', num: '1000'}]
    };
    const servants = [{
        id: 100100, name: '测试从者', rarity: 5,
        lvMax: 90, ascensionLvMax: {'4': 90}, grailRarity: 5,
        coin: {itemId: 10010001, summonNum: 90}
    }];
    const shops = [{
        id: 200001, shopType: 'revivalItem', targetIds: [10010001],
        cost: {item: {id: 48, name: '巡灵之叶'}, amount: 50},
        setNum: 10, limitNum: 48,
        releaseConditions: [{condType: 'svtGet', condValues: [100100], condNum: 1}],
        openedAt: 1, closedAt: 9999999999
    }];

    const state = coins.buildCoinState({replaced, servants, revivalShops: shops, now: 1000});
    assert.equal(state.rules.appendUnlockCoinCost, 120);
    assert.equal(state.rules.grailCoinCost, 30);
    assert.equal(state.user.leafBalance, 1000);
    assert.equal(state.user.totalCoins, 120);
    assert.equal(state.user.coinBalances['100100'], 120);

    const servant = state.user.servants['100100'];
    assert.equal(servant.owned, true);
    assert.equal(servant.summonNum, 90);
    assert.equal(servant.coinBalance, 120);
    assert.equal(servant.levelCap, 100);
    assert.equal(servant.bondRank, 11);
    assert.equal(servant.bondCoinsEarned, 180);
    assert.equal(servant.appendUnlocked, 2);
    assert.equal(servant.appendCoinSpent, 240);
    assert.equal(servant.grailCoinSpent, 0);
    assert.equal(servant.revivalShop.remainingCoins, 400);
    assert.equal(state.user.revivalShop.totals.affordableCoins, 200);
});
