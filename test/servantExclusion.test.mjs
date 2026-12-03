// 同人物互斥规则：岸波白野 男/女 不能同时进己方队伍
import test from 'node:test';
import assert from 'node:assert/strict';

import { getExclusiveGroup, areServantsExclusive, findExclusiveConflict } from '../public/modules/servantExclusion.js';
import { validateTeam } from '../public/modules/bondMath.js';
import { optimize } from '../public/optimal-bond-worker.js';

const MALE = '2300700';
const FEMALE = '2300800';

test('岸波白野 男/女 属于同一互斥组', () => {
    const group = getExclusiveGroup(MALE);
    assert.ok(group);
    assert.equal(group.name, '岸波白野');
    assert.equal(getExclusiveGroup(FEMALE), group);
    assert.equal(areServantsExclusive(MALE, FEMALE), true);
    assert.equal(areServantsExclusive(MALE, '100100'), false);
    assert.equal(getExclusiveGroup('100100'), null);
});

test('findExclusiveConflict 能识别同时出现的情况', () => {
    assert.deepEqual(findExclusiveConflict([MALE]), null);
    assert.deepEqual(findExclusiveConflict([MALE, '100100']), null);
    const conflict = findExclusiveConflict([MALE, '100100', FEMALE]);
    assert.ok(conflict);
    assert.equal(conflict.group, '岸波白野');
    assert.deepEqual(conflict.ids.sort(), [MALE, FEMALE].sort());
});

test('validateTeam 拒绝同时上场的岸波白野', () => {
    const team = [
        {servant: {id: MALE, name: '岸波白野'}, isSupport: false},
        {servant: {id: FEMALE, name: '岸波白野'}, isSupport: false},
        {servant: {id: 'support', name: '助战从者'}, isSupport: true},
        null, null, null
    ];
    const result = validateTeam(team, 'normal', 'saber', null);
    assert.equal(result.valid, false);
    assert.match(result.error, /岸波白野/);
});

function makeServant({id, name, cost = 12}) {
    return {
        id,
        name,
        className: 'moonCancer',
        cost,
        status: '2',
        friendshipRank: 0,
        friendship: 0,
        bondGrowth: Array.from({length: 15}, (_, i) => (i + 1) * 1000),
        forms: [{k: 'asc0', n: '第一阶段', c: cost, t: []}]
    };
}

test('优化器不会把岸波白野 男/女 选进同一队', () => {
    const servants = [
        makeServant({id: 2300700, name: '岸波白野(男)'}),
        makeServant({id: 2300800, name: '岸波白野(女)'}),
        makeServant({id: 100100, name: '阿尔托莉雅'}),
        makeServant({id: 100200, name: '阿尔托莉雅〔Alter〕'})
    ];
    const result = optimize({
        costLimit: 56,
        cePool: [],
        supportCEPool: [],
        servantPool: servants,
        mode: 'normal',
        grandServants: [],
        currentEvents: [],
        baseBond: 1000,
        partyProviders: [],
        userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
    });
    assert.ok(result.topResults.length > 0);
    for (const entry of result.topResults) {
        const ids = entry.team.filter(m => m && !m.isSupport).map(m => String(m.servant.id));
        assert.ok(!(ids.includes(MALE) && ids.includes(FEMALE)), `同一队出现了两个岸波白野: ${ids.join(',')}`);
    }
});
