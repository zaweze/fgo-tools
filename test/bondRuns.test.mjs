import test from 'node:test';
import assert from 'node:assert/strict';
import {bondForecast, planBondRuns} from '../public/modules/bondRuns.js';

function member(id, rank, points, extra = {}) {
    return {servant: {id, friendshipRank: rank, friendship: points, status: '2',
        bondGrowth: Array.from({length: 15}, (_, i) => 1000 * (i + 1)), ...extra}};
}

test('按槽位分别累计，跳过空位、助战及未持有从者，保留未升级进度', () => {
    const team = [member(1, 0, 5), null, {...member(2, 2, 2100), isSupport: true},
        member(3, 7, 7500), member(4, 1, 1200, {status: '1'})];
    const details = [{index: 4, points: 750}, {index: 3, points: 800}, {index: 1, points: 120}, {index: 5, points: 200}];
    const rows = planBondRuns(team, details, 2);
    assert.deepEqual(rows.map(r => [r.svtId, r.friendshipRank, r.friendship]), [['3', 9, 9000], ['1', 0, 245]]);
    for (const runs of [0, -1, 1.5, NaN]) assert.deepEqual(planBondRuns(team, details, runs), []);
});

test('场次直达9绊，10至14绊只预测下一级，不能整除时向上取整', () => {
    assert.equal(bondForecast(member(1, 0, 0), 100), '还有90场到达9羁绊');
    assert.equal(bondForecast(member(1, 8, 8899), 100), '还有2场到达9羁绊');
    for (let rank = 10; rank <= 14; rank++) {
        const own = member(1, rank, rank * 1000 + 500, {friendshipExceedCount: rank - 9});
        assert.equal(bondForecast(own, 250), `还有2场到达${rank + 1}羁绊`);
    }
    for (const m of [null, member(1, 9, 9000), member(1, 15, 15000), {...member(1, 3, 3100), isSupport: true}]) {
        assert.equal(bondForecast(m, 100), '');
    }
    assert.equal(bondForecast(member(1, 10, 10000), 0), '');
    assert.equal(bondForecast(member(1, 10, 10000), 250), '(需突破) 还有4场到达11羁绊');
});

test('已开放上限、玛修特殊上限和满级不溢出', () => {
    const team = [member(1, 9, 9900), member(800100, 5, 5100, {friendshipExceedCount: 1}),
        member(3, 10, 10000), member(4, 15, 15000, {friendshipExceedCount: 5})];
    const rows = planBondRuns(team, team.map((_, i) => ({index: i + 1, points: 700})), 100);
    assert.deepEqual(rows.map(r => [r.friendshipRank, r.friendship]), [[10, 10000], [6, 6000]]);
});
