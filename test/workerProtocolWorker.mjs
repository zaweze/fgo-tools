// 测试用 Worker：模拟 Web Worker 的 self，把 parentPort 消息喂给 optimal-bond-worker 的 onmessage
import {parentPort} from 'node:worker_threads';

globalThis.self = {
    postMessage(message) {
        parentPort.postMessage(message);
    }
};
await import('../public/optimal-bond-worker.js');
parentPort.on('message', message => {
    globalThis.self.onmessage({data: message});
});
