// 批次协调模拟 Worker：init 保存 prepared base，calculateBatch 只接收批次组合与全局阈值
import {parentPort} from 'node:worker_threads';
import {optimize} from '../public/optimal-bond-worker.js';

let sessionBase = null;

parentPort.on('message', message => {
    const {action, prepared, shardCombos, initialThreshold, batchId} = message || {};
    try {
        if (action === 'init') {
            sessionBase = prepared || null;
            parentPort.postMessage({status: 'initialized', batchId});
            return;
        }
        if (action === 'calculateBatch') {
            if (!sessionBase) throw new Error('session not initialized');
            const result = optimize({
                prepared: {
                    ...sessionBase,
                    shardCombos,
                    initialThreshold,
                    _sessionBase: sessionBase
                }
            });
            parentPort.postMessage({status: 'done', batchId, data: result});
        }
    } catch (err) {
        parentPort.postMessage({status: 'error', batchId, error: err.message});
    }
});
