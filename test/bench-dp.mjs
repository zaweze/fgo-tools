// DP 原型对比：固定礼装/位次后，比较「枚举 Cost 骨架 + 桶内贪心」与「一次背包 DP」
// 只比较选人子问题（不含外层礼装/助战枚举），用于判断 DP 是否值得接入 Worker。
import {buildEntries, evaluateSkeleton, optimize} from '../public/optimal-bond-worker.js';
import {BOND_CE_TRAIT_MAP, UNIVERSAL_BOND_CES} from '../public/modules/constants.js';
import {matchesBondCETrait} from '../public/modules/bondBonusRules.js';

const BASE = 1000;
const SLOTS = 5;
const TRAIT_RATE = 20;
const TRAITS = Object.keys(BOND_CE_TRAIT_MAP);

function makeTraitsPool() {
    return TRAITS.map(trait => ({
        type: 'trait',
        trait,
        name: BOND_CE_TRAIT_MAP[trait].name,
        cost: BOND_CE_TRAIT_MAP[trait].cost || 12
    }));
}

function makeOwnPool() {
    const pool = [{
        type: 'universal',
        universalType: 'chaldea_lunchtime',
        name: UNIVERSAL_BOND_CES.chaldea_lunchtime.name,
        bonusRate: 0.1,
        cost: 12
    }];
    for (let i = 0; i < 4; i++) {
        pool.push({
            type: 'universal',
            universalType: 'bond_5_ce',
            name: UNIVERSAL_BOND_CES.bond_5_ce.name,
            bonusRate: 0.05,
            cost: 12
        });
    }
    pool.push({
        type: 'universal',
        universalType: 'hero_portrait',
        name: UNIVERSAL_BOND_CES.hero_portrait.name,
        directBonus: 50,
        cost: 5
    });
    return pool.concat(makeTraitsPool());
}

function prepare(servants, className) {
    const entries = buildEntries(servants, {baseBond: BASE}, {
        allowedClassKeys: className ? new Set([className]) : null
    });
    const traitIndex = new Map(TRAITS.map((trait, index) => [trait, index]));
    for (const entry of entries) {
        for (const [trait, index] of traitIndex) {
            if (matchesBondCETrait(trait, entry.form.t, entry.svt.className)) {
                entry.mask |= (1 << index);
            }
        }
    }
    const groups = new Map();
    const formsBySvt = new Map();
    for (const entry of entries) {
        if (!groups.has(entry.cost)) groups.set(entry.cost, []);
        groups.get(entry.cost).push(entry);
        const key = String(entry.svt.id);
        if (!formsBySvt.has(key)) formsBySvt.set(key, []);
        formsBySvt.get(key).push(entry);
    }
    return {entries, traitIndex, groups, formsBySvt};
}

function ceContext(ownCEs, supportCEs) {
    const traitIndex = new Map(TRAITS.map((trait, index) => [trait, index]));
    const rateVector = new Float64Array(TRAITS.length);
    let universal = 0;
    let direct = 0;
    for (const ce of ownCEs) {
        if (ce.type === 'trait') rateVector[traitIndex.get(ce.trait)] += TRAIT_RATE;
        else if (ce.type === 'universal') {
            universal += (ce.universalType === 'chaldea_lunchtime' ? 10 : ce.universalType === 'bond_5_ce' ? 5 : 0);
            direct += ce.directBonus || 0;
        }
    }
    for (const ce of supportCEs) {
        if (ce.type === 'trait') rateVector[traitIndex.get(ce.trait)] += TRAIT_RATE;
        else if (ce.type === 'universal') {
            universal += ce.universalType === 'chaldea_teatime' ? 15 : ce.universalType === 'chaldea_lunchtime' ? 10 : 0;
            direct += ce.directBonus || 0;
        }
    }
    return {rateVector, universal, direct};
}

function percentOf(entry, rateVector, universal) {
    let percent = universal;
    let mask = entry.mask;
    let index = 0;
    while (mask) {
        if (mask & 1) percent += rateVector[index];
        mask >>= 1;
        index++;
    }
    return percent;
}

function costMultisets(costs, slots, maxCost) {
    const results = [];
    const current = [];
    function dfs(start, left, cost) {
        if (left === 0) {
            results.push([...current]);
            return;
        }
        for (let i = start; i < costs.length; i++) {
            if (cost + costs[i] * left > maxCost) continue;
            current.push(costs[i]);
            dfs(i, left - 1, cost + costs[i]);
            current.pop();
        }
    }
    dfs(0, slots, 0);
    return results;
}

function skeletonBest(ctx, ownCEs, supportCEs, budget, supportPos = 2) {
    const {entries, traitIndex, groups, formsBySvt} = ctx;
    const {rateVector, universal, direct} = ceContext(ownCEs, supportCEs);
    const costs = [...new Set(entries.map(entry => entry.cost))].sort((a, b) => a - b);
    const skeletons = costMultisets(costs, SLOTS, budget);
    let best = -Infinity;
    for (const costCombo of skeletons) {
        const results = evaluateSkeleton({
            costCombo,
            ownCEs,
            supportCEs,
            groups,
            mode: 'normal',
            grandEntry: null,
            requiredEntries: new Map(),
            partyEntries: [],
            partyPercent: 0,
            excludedSvtIds: new Set(),
            formsBySvt,
            rateVector,
            universalPercent: universal,
            direct,
            eventSelfBonus: new Map()
        });
        const result = results && results.get(supportPos);
        if (result && result.total > best) best = result.total;
    }
    return best;
}

function dpBest(ctx, ownCEs, supportCEs, budget, supportPos = 2) {
    const {entries, rateVector, universal, direct} = (() => {
        const cc = ceContext(ownCEs, supportCEs);
        return {...ctx, ...cc};
    })();
    const multipliers = [1.24, 1.24, 1.04, 1.04, 1.04];
    const providersAll = entries
        .filter(entry => entry.is15 && !entry.upgradable)
        .sort((a, b) => a.cost - b.cost);
    let best = -Infinity;

    for (let P = 0; P <= SLOTS; P++) {
        const providers = providersAll.slice(0, P);
        if (providers.length < P) break;
        const providerCost = providers.reduce((sum, entry) => sum + entry.cost, 0);
        const earnerSlots = SLOTS - P;
        const earnerBudget = budget - providerCost;
        if (earnerBudget < 0) continue;
        const used = new Set(providers.map(entry => String(entry.svt.id)));
        const radiation = Math.floor(BASE * 25 * P / 100);

        const buckets = new Map();
        for (const entry of entries) {
            if (!entry.upgradable || entry.is15) continue;
            if (used.has(String(entry.svt.id))) continue;
            if (!buckets.has(entry.cost)) buckets.set(entry.cost, []);
            const percent = percentOf(entry, rateVector, universal);
            const points = BASE + Math.floor(BASE * percent / 100) + radiation;
            buckets.get(entry.cost).push({entry, points});
        }
        const bucketList = [...buckets.entries()].map(([cost, list]) => {
            const unique = new Map();
            for (const item of list) {
                const key = String(item.entry.svt.id);
                if (!unique.has(key) || item.points > unique.get(key).points) unique.set(key, item);
            }
            return {
                cost,
                items: [...unique.values()].sort((a, b) => b.points - a.points).slice(0, 7)
            };
        });

        const dp = Array.from({length: earnerSlots + 1}, () => new Float64Array(earnerBudget + 1).fill(-Infinity));
        dp[0][0] = 0;
        const choices = [];
        for (const bucket of bucketList) {
            const next = Array.from({length: earnerSlots + 1}, () => new Float64Array(earnerBudget + 1).fill(-Infinity));
            const choice = Array.from({length: earnerSlots + 1}, () => new Int8Array(earnerBudget + 1).fill(-1));
            const prefix = [0];
            for (const item of bucket.items) prefix.push(prefix[prefix.length - 1] + item.points);
            for (let usedSlots = 0; usedSlots <= earnerSlots; usedSlots++) {
                for (let cost = 0; cost <= earnerBudget; cost++) {
                    const value = dp[usedSlots][cost];
                    if (value === -Infinity) continue;
                    const maxTake = Math.min(bucket.items.length, earnerSlots - usedSlots);
                    for (let take = 0; take <= maxTake; take++) {
                        const newCost = cost + take * bucket.cost;
                        if (newCost > earnerBudget) break;
                        const newValue = value + prefix[take];
                        if (newValue > next[usedSlots + take][newCost]) {
                            next[usedSlots + take][newCost] = newValue;
                            choice[usedSlots + take][newCost] = take;
                        }
                    }
                }
            }
            dp.splice(0, dp.length, ...next);
            choices.push(choice);
        }

        let bestCost = -1;
        let bestValue = -Infinity;
        for (let cost = 0; cost <= earnerBudget; cost++) {
            const value = dp[earnerSlots][cost];
            if (value > bestValue) {
                bestValue = value;
                bestCost = cost;
            }
        }
        if (bestValue === -Infinity) continue;

        const points = [];
        let remainingSlots = earnerSlots;
        let remainingCost = bestCost;
        for (let b = bucketList.length - 1; b >= 0; b--) {
            const take = choices[b][remainingSlots][remainingCost];
            if (take < 0) break;
            for (let i = 0; i < take; i++) points.push(bucketList[b].items[i].points);
            remainingSlots -= take;
            remainingCost -= take * bucketList[b].cost;
        }
        if (remainingSlots !== 0 || remainingCost !== 0) continue;
        points.sort((a, b) => b - a);
        let total = 0;
        for (let i = 0; i < points.length; i++) total += points[i] * multipliers[i] + direct;
        if (total > best) best = total;
    }
    return best;
}

const servants = await fetch('http://127.0.0.1:3001/api/servants').then(response => response.json());
// evaluateSkeleton 依赖 optimize 里设置的 CONTEXT.baseBond，先用空任务初始化一次
optimize({costLimit: 0, supportCEPool: [], servantPool: [], cePool: [], baseBond: BASE, userOptions: {baseBond: BASE}});
const scenarios = {full: null, archer: 'archer', caster: 'caster'};
const scenarioName = process.argv[2] || 'archer';
if (!(scenarioName in scenarios)) throw new Error('usage: node bench-dp.mjs <full|archer|caster>');
const classKey = scenarios[scenarioName];
const ctx = prepare(servants, classKey);

const traitCEs = makeTraitsPool();
const lunch = makeOwnPool()[0];
const bond5 = makeOwnPool()[1];
const portrait = makeOwnPool()[5];
const tea = {
    type: 'universal',
    universalType: 'chaldea_teatime',
    name: UNIVERSAL_BOND_CES.chaldea_teatime.name,
    ownBonusRate: 0.05,
    supportBonusRate: 0.15,
    cost: 12
};
const combos = [
    [lunch, bond5, {...bond5}, {...bond5}, {...bond5}],
    [lunch, bond5, {...bond5}, {...bond5}, portrait],
    [lunch, bond5, {...bond5}, traitCEs[0], traitCEs[2]],
    [lunch, bond5, traitCEs[1], traitCEs[3], traitCEs[4]]
];

let existingMs = 0;
let dpMs = 0;
let mismatches = 0;
const rows = [];
for (const ownCEs of combos) {
    const ceCost = ownCEs.reduce((sum, ce) => sum + ce.cost, 0);
    const budget = 117 - ceCost;
    const supportCEs = [tea];
    const t0 = performance.now();
    const existing = skeletonBest(ctx, ownCEs, supportCEs, budget);
    const t1 = performance.now();
    const dp = dpBest(ctx, ownCEs, supportCEs, budget);
    const t2 = performance.now();
    existingMs += t1 - t0;
    dpMs += t2 - t1;
    if (Math.abs(existing - dp) > 1e-6) mismatches++;
    rows.push({
        combo: ownCEs.map(ce => ce.universalType || ce.trait).join('+'),
        existing: Math.round(existing),
        dp: Math.round(dp),
        existingMs: Math.round(t1 - t0),
        dpMs: Math.round(t2 - t1)
    });
}
console.log(JSON.stringify({scenario: process.argv[2] || 'archer', rows, existingMs: Math.round(existingMs), dpMs: Math.round(dpMs), mismatches}, null, 2));

// 端到端：用完整 optimize 比较「Cost 骨架枚举」与「DP 路径」
const endToEndPayload = {
    costLimit: 117,
    supportCEPool: [...makeTraitsPool(), portrait, tea, lunch],
    servantPool: servants,
    cePool: makeOwnPool(),
    baseBond: BASE,
    mode: 'normal',
    grandServants: [],
    currentEvents: [],
    partyProviders: [],
    constraints: classKey ? {classConstraints: {required: [classKey]}} : {},
    userOptions: {baseBond: BASE}
};
const endToEnd = {};
for (const algorithm of ['enumerate', 'dp']) {
    const started = performance.now();
    const result = optimize({...endToEndPayload, ...(algorithm === 'dp' ? {algorithm: 'dp'} : {})});
    endToEnd[algorithm] = {
        ms: Math.round(performance.now() - started),
        evals: result.evaluationCount,
        score: result.topResults[0] && result.topResults[0].totalScore,
        results: result.topResults.length
    };
}
console.log(JSON.stringify({scenario: process.argv[2] || 'archer', endToEnd}, null, 2));
