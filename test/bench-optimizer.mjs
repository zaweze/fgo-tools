// 优化器性能基准：三模式默认约束（直接读 data/ 下的本地数据，不依赖服务器）
// 用法：node test/bench-optimizer.mjs [--mode normal|grand|pillar|all] [--combos N] [--offset N]
//        [--prune on|off] [--kbest N] [--objective unweighted|exactT] [--costbitmap on|off] [--bucketcache on|off] [--bucketcachemax N] [--shards N] [--parallel]
//        [--upgradable on|off] [--batched] [--batchsize N] [--workers N] [--prepare-only]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {optimize, prepareOptimization, encodePreparedForTransfer, encodePreparedForBatches, sortPreparedCombosByBound} from '../public/optimal-bond-worker.js';
import {buildOwnCEPool, buildSupportCEPool, filterServantsByUserOptions} from '../public/modules/bondMath.js';
import {matchGrandClassFor} from '../public/modules/classConstraint.js';
import {BOND_CE_TRAIT_MAP} from '../public/modules/constants.js';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
    const idx = args.indexOf(`--${name}`);
    return idx >= 0 && args[idx + 1] !== undefined ? args[idx + 1] : fallback;
};
const modeArg = argValue('mode', 'all');
const comboLimit = Number(argValue('combos', 0)) || 0;
const comboOffset = Number(argValue('offset', 0)) || 0;
const pruneArg = argValue('prune', 'on');
const costBitmapArg = argValue('costbitmap', 'on');
const kbestArg = Number(argValue('kbest', 0)) || 0;
const objectiveArg = argValue('objective', '');
const bucketCacheArg = argValue('bucketcache', 'off');
const upgradableArg = argValue('upgradable', 'on');
const bucketCacheMax = Number(argValue('bucketcachemax', 4096)) || 4096;
const shardCount = Number(argValue('shards', 1)) || 1;
const parallel = args.includes('--parallel');
const prepareOnly = args.includes('--prepare-only');
const batched = args.includes('--batched');
const batchSize = Number(argValue('batchsize', 512)) || 512;
const maxWorkersArg = Number(argValue('workers', 0)) || 0;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(repoRoot, 'data');
const consolidatedRaw = JSON.parse(fs.readFileSync(path.join(dataDir, 'consolidated_servants.json'), 'utf8'));
const consolidated = Array.isArray(consolidatedRaw) ? consolidatedRaw : consolidatedRaw.servants;
const topLogin = JSON.parse(fs.readFileSync(path.join(dataDir, 'toplogin.json'), 'utf8'));
const catalog = JSON.parse(fs.readFileSync(path.join(dataDir, 'bond_ces.json'), 'utf8'));
const replaced = topLogin.cache.replaced;
const collectionMap = new Map();
for (const item of replaced.userSvtCollection || []) {
    collectionMap.set(String(item.svtId), item);
}
const grandSet = new Set();
for (const item of replaced.userSvtGrand || []) {
    if (item.grandSvt === 1 || item.grandSvt === '1') grandSet.add(String(item.svtId));
}
const allServants = consolidated.map(servant => {
    const owned = collectionMap.get(String(servant.id));
    return {
        ...servant,
        friendship: Number(owned?.friendship || 0),
        friendshipRank: Number(owned?.friendshipRank || 0),
        friendshipExceedCount: Number(owned?.friendshipExceedCount || 0),
        status: String(owned?.status || '0'),
        isGrandSvt: grandSet.has(String(servant.id))
    };
});
const userGame = replaced.userGame && replaced.userGame[0];
const costLimit = Math.max(Number(userGame && userGame.costMax) || 0, 56);
globalThis.window = {bondCECatalog: catalog, currentEvents: []};
globalThis.document = {
    getElementById(id) {
        if (String(id).startsWith('trait-')) return {checked: true};
        return null;
    }
};

const defaultOptions = (mode) => ({
    ownLunch: true, ownBond5: true, ownBond5Max: 5,
    ownUniversal25: true, ownUniversal25Max: 3,
    ownBond2: true, ownBond2Max: 6,
    ownPortrait: true,
    supportTea: true, supportLunch: true, supportBond5: true,
    supportUniversal25: true, supportBond2: true, supportPortrait: true,
    servantOwned: true, servantUpgradable: upgradableArg !== 'off',
    disableFriendSupport: false, baseBond: 1000, activeEventIds: [],
    mode
});

function buildPayload(mode) {
    const userOptions = defaultOptions(mode);
    let servants = filterServantsByUserOptions(allServants, userOptions);
    if (mode === 'grand') servants = servants.filter(s => matchGrandClassFor(s.className, 'saber'));
    const grandServants = servants.filter(s => s.isGrandSvt);
    const ownCEPoolRaw = buildOwnCEPool(userOptions);
    const supportCEPoolRaw = buildSupportCEPool(userOptions);
    for (const supportKey of ['universal:bond_5_ce', 'universal:universal_2_5', 'universal:bond_2_ce']) {
        const found = supportCEPoolRaw.find(ce => ce.type === 'universal' && `universal:${ce.universalType}` === supportKey);
        if (found) supportCEPoolRaw.push({...found});
    }
    const ownServantSlots = 5;
    const grandOwnCount = mode === 'grand' ? 1 : (mode === 'pillar' ? ownServantSlots : 0);
    const ceSlotLimit = Math.max(0, ownServantSlots + grandOwnCount);
    return {
        costLimit, ceSlotLimit,
        supportCEPool: supportCEPoolRaw,
        servantPool: servants,
        cePool: ownCEPoolRaw,
        mode,
        selectedClass: mode === 'grand' ? 'saber' : '',
        grandServants,
        currentEvents: [],
        supportSlot: null,
        inactiveSlots: [],
        disableFriendSupport: false,
        servantSlotLocks: {},
        ceSlotLocks: {},
        userOptions,
        constraints: {},
        partyProviders: [],
        prune: pruneArg !== 'off',
        ...(kbestArg ? {kbest: kbestArg} : {}),
        ...(objectiveArg ? {objective: objectiveArg} : {}),
        costBitmap: costBitmapArg !== 'off',
        bucketCache: bucketCacheArg !== 'off',
        bucketCacheMax
    };
}

const modes = modeArg === 'all' ? ['normal', 'grand', 'pillar'] : [modeArg];
const summary = {};
for (const mode of modes) {
    const payload = buildPayload(mode);
    const prepStart = performance.now();
    const prepared = prepareOptimization(payload);
    const prepMs = performance.now() - prepStart;
    if (prepared.constraintError || prepared.earlyResult) {
        console.log(mode, 'prepare failed', prepared.constraintError || 'earlyResult');
        continue;
    }
    let entriesCount = 0;
    for (const list of prepared.groups.values()) entriesCount += list.length;
    if (prepareOnly) {
        let is15 = 0;
        let upgradable = 0;
        let grand = 0;
        for (const entry of prepared.entries) {
            if (entry.is15) is15++;
            if (entry.upgradable) upgradable++;
            if (entry.isGrand) grand++;
        }
        console.log(mode, JSON.stringify({
            servants: payload.servantPool.length,
            entriesArray: prepared.entries.length,
            groupEntries: entriesCount,
            costGroups: prepared.groups.size,
            is15,
            upgradable,
            grand,
            partyStates: prepared.partyStates.length,
            requiredAssignments: prepared.requiredAssignments.length,
            supportCombos: prepared.supportCombos.length,
            combos: prepared.combos.length,
            prepMs: Math.round(prepMs)
        }));
        continue;
    }
    let combos = prepared.combos;
    if (comboLimit > 0 && combos.length > comboLimit) combos = combos.slice(comboOffset, comboOffset + comboLimit);
    const results = [];
    const shardMs = [];
    const calcStart = performance.now();
    const calcCpuStart = process.cpuUsage();
    let usedWorkers = shardCount;
    let batchCount = 0;
    let comboSortMs = 0;
    if (batched) {
        const batchPrepared = {...prepared, combos};
        const workEstimateForBatching = combos.length * prepared.supportCombos.length
            * prepared.partyStates.length * prepared.requiredAssignments.length;
        const effectiveBatchSize = workEstimateForBatching < 80000
            ? Math.max(1, combos.length)
            : batchSize;
        if (workEstimateForBatching >= 80000 && pruneArg !== 'off') {
            const sortStart = performance.now();
            sortPreparedCombosByBound(batchPrepared);
            comboSortMs = performance.now() - sortStart;
        }
        const encoded = encodePreparedForBatches(batchPrepared, effectiveBatchSize);
        const base = {
            ...encoded.base,
            prune: pruneArg !== 'off',
            costBitmap: costBitmapArg !== 'off',
            bucketCache: bucketCacheArg !== 'off',
            bucketCacheMax
        };
        const batches = encoded.batches;
        batchCount = batches.length;
        const workEstimate = combos.length * prepared.supportCombos.length
            * prepared.partyStates.length * prepared.requiredAssignments.length;
        const maxWorkers = maxWorkersArg || Math.max(1, os.cpus().length);
        let desiredWorkers = 1;
        if (workEstimate >= 200000) desiredWorkers = maxWorkers;
        else if (workEstimate >= 80000) desiredWorkers = Math.min(maxWorkers, 2);
        desiredWorkers = Math.max(1, Math.min(desiredWorkers, batchCount));
        usedWorkers = desiredWorkers;
        const {Worker} = await import('node:worker_threads');
        const workerUrl = new URL('./bench-session-worker.mjs', import.meta.url);
        const idleSlots = [];
        const thresholdTop = [];
        const bestBySig = new Map();
        let nextBatch = 0;
        let activeJobs = 0;
        const insertThreshold = (item, signature) => {
            let existing = -1;
            for (let i = 0; i < thresholdTop.length; i++) {
                if (thresholdTop[i].sig === signature) { existing = i; break; }
            }
            if (existing >= 0) {
                if (item.totalScore <= thresholdTop[existing].totalScore) return;
                thresholdTop.splice(existing, 1);
            }
            if (thresholdTop.length >= 5 && item.totalScore <= thresholdTop[4].totalScore) return;
            let i = 0;
            while (i < thresholdTop.length && thresholdTop[i].totalScore >= item.totalScore) i++;
            thresholdTop.splice(i, 0, {sig: signature, totalScore: item.totalScore});
            if (thresholdTop.length > 5) thresholdTop.length = 5;
        };
        await new Promise((resolve, reject) => {
            const dispatch = () => {
                while (idleSlots.length > 0 && nextBatch < batchCount) {
                    const slot = idleSlots.pop();
                    const batchId = nextBatch;
                    const batch = batches[nextBatch++];
                    const threshold = thresholdTop.length >= 5 ? thresholdTop[4].totalScore : null;
                    activeJobs++;
                    slot.busy = true;
                    slot.worker.postMessage({
                        action: 'calculateBatch',
                        batchId,
                        shardCombos: batch,
                        initialThreshold: threshold
                    });
                }
                if (activeJobs === 0 && nextBatch >= batchCount) resolve();
            };
            try {
                for (let i = 0; i < desiredWorkers; i++) {
                    const worker = new Worker(workerUrl);
                    const slot = {worker, busy: false};
                    worker.on('message', message => {
                        if (message.status === 'done') {
                            results.push(message.data);
                            for (const item of message.data.topResults || []) {
                                const signature = item.sig || `${item.totalScore}`;
                                const previous = bestBySig.get(signature);
                                if (!previous || item.totalScore > previous.totalScore) {
                                    bestBySig.set(signature, item);
                                    insertThreshold(item, signature);
                                }
                            }
                            activeJobs--;
                            slot.busy = false;
                            idleSlots.push(slot);
                            dispatch();
                        } else if (message.status === 'error') {
                            reject(new Error(message.error));
                        }
                    });
                    worker.on('error', reject);
                    worker.postMessage({action: 'init', prepared: base});
                    idleSlots.push(slot);
                }
                dispatch();
            } catch (err) {
                reject(err);
            }
        });
        for (const slot of idleSlots) {
            try { await slot.worker.terminate(); } catch (err) { /* ignore */ }
        }
    } else {
        const encoded = encodePreparedForTransfer({...prepared, combos}, Math.max(1, shardCount));
        const shardPayload = shard => ({
            ...encoded.base,
            prune: pruneArg !== 'off',
            costBitmap: costBitmapArg !== 'off',
            bucketCache: bucketCacheArg !== 'off',
            bucketCacheMax,
            shardCombos: encoded.comboShards[shard]
        });
        if (parallel && shardCount > 1) {
            const {Worker} = await import('node:worker_threads');
            const workerUrl = new URL('./bench-worker.mjs', import.meta.url);
            const parts = await Promise.all(encoded.comboShards.map((_, shard) => new Promise((resolve, reject) => {
                const worker = new Worker(workerUrl, {workerData: {prepared: shardPayload(shard)}});
                worker.once('message', message => {
                    resolve(message);
                    worker.terminate();
                });
                worker.once('error', reject);
            })));
            for (const part of parts) {
                results.push(part.result);
                if (typeof part.ms === 'number') shardMs.push(Math.round(part.ms));
            }
        } else {
            for (let shard = 0; shard < Math.max(1, shardCount); shard++) {
                results.push(optimize({prepared: shardPayload(shard)}));
            }
        }
    }
    const calcMs = performance.now() - calcStart;
    const calcCpu = process.cpuUsage(calcCpuStart);
    let evaluationCount = 0;
    let dupSkipped = 0;
    let contextPruned = 0;
    let comboPruned = 0;
    let bucketCacheHits = 0;
    let bucketCacheMisses = 0;
    let bucketCacheEvicted = 0;
    let crossPruned = 0;
    const allTop = [];
    for (const r of results) {
        evaluationCount += r.evaluationCount || 0;
        dupSkipped += r.dupSkipped || 0;
        contextPruned += r.contextPruned || 0;
        comboPruned += r.comboPruned || 0;
        bucketCacheHits += r.bucketCacheHits || 0;
        bucketCacheMisses += r.bucketCacheMisses || 0;
        bucketCacheEvicted += r.bucketCacheEvicted || 0;
        crossPruned += r.crossPruned || 0;
        for (const item of r.topResults || []) {
            allTop.push(item);
        }
    }
    allTop.sort((a, b) => b.totalScore - a.totalScore);
    const topScores = allTop.slice(0, 5).map(item => item.totalScore);
    summary[mode] = {
        servants: payload.servantPool.length,
        entries: entriesCount,
        combos: combos.length,
        supportCombos: prepared.supportCombos.length,
        partyStates: prepared.partyStates.length,
        prepMs: Math.round(prepMs),
        calcMs: Math.round(calcMs),
        cpuMs: Math.round((calcCpu.user + calcCpu.system) / 1000),
        evaluationCount,
        contextPruned,
        comboPruned,
        shardMs,
        usedWorkers,
        batchCount,
        comboSortMs: Math.round(comboSortMs),
        bucketCacheHits,
        bucketCacheMisses,
        bucketCacheEvicted,
        crossPruned,
        dupSkipped,
        kbest: prepared.kbest,
        objective: prepared.objective,
        topScores
    };
    console.log(mode, JSON.stringify(summary[mode]));
}
