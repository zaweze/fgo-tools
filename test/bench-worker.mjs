// bench-optimizer.mjs 的并行分片 Worker：接收 prepared 分片并返回 solvePrepared 结果
import {parentPort, workerData} from 'node:worker_threads';
import {optimize} from '../public/optimal-bond-worker.js';

const started = performance.now();
const prepared = workerData.prepared;
const result = optimize({prepared});
parentPort.postMessage({result, ms: performance.now() - started});
