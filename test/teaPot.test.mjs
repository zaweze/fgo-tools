import test from 'node:test';
import assert from 'node:assert/strict';

import { calculateTeamBondGain } from '../public/modules/bondMath.js';
import { optimize } from '../public/optimal-bond-worker.js';

function makeServant(id) {
    return {
        id,
        name: `servant${id}`,
        className: 'saber',
        cost: 12,
        status: '2',
        friendshipRank: 0,
        friendship: 0,
        bondGrowth: Array.from({length: 15}, (_, i) => (i + 1) * 1000),
        forms: [{k: 'asc0', n: '第一阶段', c: 12, t: []}]
    };
}

test('占星茶壶只对每名从者的最终点数统一 ×2，并同步队伍合计与倍率展示', () => {
    const previousWindow = globalThis.window;
    globalThis.window = {currentEvents: [], currentTeamMode: 'normal'};
    try {
        const team = new Array(6).fill(null);
        team[0] = {servant: makeServant(1), formKey: 'asc0', ce: null, extraCE: null, isSupport: false};
        team[3] = {servant: makeServant(2), formKey: 'asc0', ce: null, extraCE: null, isSupport: false};
        const baseOptions = {baseBond: 999, activeEventIds: [], mode: 'normal'};
        const base = calculateTeamBondGain(team, baseOptions, []);
        const teaPot = calculateTeamBondGain(team, {...baseOptions, useTeaPot: true}, []);

        assert.equal(base.totalPoints, 1198 + 999, '未勾选茶壶：前排 999×1.2 取整 + 后排 999');
        assert.equal(teaPot.totalPoints, base.totalPoints * 2);
        assert.equal(teaPot.details[0].points, base.details[0].points * 2);
        assert.equal(teaPot.details[1].points, base.details[1].points * 2);
        assert.equal(teaPot.pointMultiplier, 2);
        assert.equal(teaPot.details[0].pointMultiplier, 2);
        assert.equal(teaPot.details[0].finalBondGain, base.details[0].finalBondGain * 2);
        assert.equal(teaPot.details[1].finalBondGain, base.details[1].finalBondGain * 2);
        assert.equal(teaPot.summary.bondGainPercentage, '440.0%');
    } finally {
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
    }
});

test('占星茶壶不改变 Worker 选出的方案，页面最终结算按 ×2 口径保持一致', () => {
    const previousWindow = globalThis.window;
    globalThis.window = {currentEvents: [], currentTeamMode: 'normal'};
    try {
        const servants = [1, 2, 3].map(makeServant);
        const basePayload = {
            costLimit: 56, ceSlotLimit: 10, cePool: [], supportCEPool: [],
            servantPool: servants, mode: 'normal', selectedClass: '', grandServants: [],
            currentEvents: [], baseBond: 999, partyProviders: [], constraints: {},
            userOptions: {activeEventIds: [], servantOwned: true, servantUpgradable: true}
        };
        const base = optimize(basePayload);
        const teaPot = optimize({
            ...basePayload,
            userOptions: {...basePayload.userOptions, useTeaPot: true}
        });
        const baseTop = base.topResults[0];
        const teaTop = teaPot.topResults[0];
        assert.ok(baseTop && teaTop);
        assert.deepEqual(
            teaTop.team.map(m => m?.servant?.id),
            baseTop.team.map(m => m?.servant?.id),
            '统一 ×2 不改变最优队伍选择'
        );
        assert.equal(teaTop.totalScore, baseTop.totalScore, 'Worker 内部分数保持未翻倍口径');

        const page = calculateTeamBondGain(teaTop.team, {
            ...basePayload.userOptions, baseBond: 999, mode: 'normal', useTeaPot: true
        }, []);
        assert.equal(page.pointMultiplier, 2);
        assert.equal(page.totalPoints, teaTop.totalScore * 2);
    } finally {
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
    }
});
