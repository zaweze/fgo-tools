// Worker 批次会话协议：prepare(batchSize) → init → calculateBatch（带全局阈值）
import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {optimize} from '../public/optimal-bond-worker.js';

function makeServant({id, name, cost = 12, rank = 0, traits = [], className = 'saber'}) {
    return {
        id, name, className, cost, status: '2', friendshipRank: rank, friendship: 0,
        isGrandSvt: false, bondGrowth: Array.from({length: 15}, (_, i) => (i + 1) * 1000),
        forms: [{k: 'asc0', n: '第一阶段', c: cost, t: traits}]
    };
}

function nextMessage(worker, predicate, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            worker.off('message', onMessage);
            reject(new Error('等待 Worker 消息超时'));
        }, timeoutMs);
        const onMessage = (message) => {
            if (!predicate(message)) return;
            clearTimeout(timer);
            worker.off('message', onMessage);
            resolve(message);
        };
        worker.on('message', onMessage);
        worker.once('error', error => {
            clearTimeout(timer);
            worker.off('message', onMessage);
            reject(error);
        });
    });
}

test('Worker 批次会话协议：prepare 批次编码 + init + calculateBatch 阈值下发', async () => {
    const servants = Array.from({length: 6}, (_, i) => makeServant({
        id: 7500 + i, name: 'w' + i, cost: [7, 9, 12][i % 3],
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
    const worker = new Worker(new URL('./workerProtocolWorker.mjs', import.meta.url));
    try {
        worker.postMessage({action: 'prepare', payload, batchSize: 2});
        const preparedMessage = await nextMessage(worker, m => m.status === 'prepared');
        const prepared = preparedMessage.data;
        assert.ok(!prepared.constraintError && !prepared.earlyResult);
        assert.ok(Array.isArray(prepared.batches) && prepared.batches.length >= 1, '应返回批次数组');
        assert.ok(prepared.base.comboCePool.length > 0, 'base 应带 CE 去重池');
        assert.ok(prepared.base.comboCount > 0, 'base 应带组合数');
        assert.equal(prepared.batches.length, 1, '小任务应自动合并为单批（自适应批次）');

        worker.postMessage({action: 'init', payload: {prepared: prepared.base}});
        await nextMessage(worker, m => m.status === 'initialized');

        // 第一条批次：无全局阈值，应与直接调用结果一致
        const firstBatch = prepared.batches[0];
        worker.postMessage({
            action: 'calculateBatch',
            batchId: 7,
            payload: {shardCombos: firstBatch, initialThreshold: null}
        });
        const doneMessage = await nextMessage(worker, m => m.status === 'done');
        assert.equal(doneMessage.batchId, 7, 'done 应回传 batchId');
        const direct = optimize({
            prepared: {...prepared.base, shardCombos: firstBatch, initialThreshold: null}
        });
        assert.deepEqual(
            (doneMessage.data.topResults || []).map(r => `${r.totalScore}|${r.sig}`),
            (direct.topResults || []).map(r => `${r.totalScore}|${r.sig}`),
            'Worker 会话结果应与直接 solvePrepared 一致'
        );

        // 下发一个高于所有方案的上界阈值：应全部剪掉（验证 initialThreshold 生效）
        worker.postMessage({
            action: 'calculateBatch',
            batchId: 8,
            payload: {shardCombos: firstBatch, initialThreshold: 1e9}
        });
        const prunedMessage = await nextMessage(worker, m => m.status === 'done');
        assert.equal(prunedMessage.batchId, 8);
        assert.equal((prunedMessage.data.topResults || []).length, 0, '全局阈值过高时应剪掉全部结果');
        assert.equal(prunedMessage.data.evaluationCount || 0, 0, '全局阈值过高时不应再评估上下文');
    } finally {
        await worker.terminate();
    }
});
