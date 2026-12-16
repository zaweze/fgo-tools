import {optimize} from '../public/optimal-bond-worker.js';
import {BOND_CE_TRAIT_MAP, UNIVERSAL_BOND_CES} from '../public/modules/constants.js';

const servants = await fetch('http://127.0.0.1:3001/api/servants').then(response => response.json());
const traitCEs = Object.entries(BOND_CE_TRAIT_MAP).map(([trait, config]) => ({
    type: 'trait',
    trait,
    name: typeof config === 'object' ? config.name : config,
    cost: config.cost || 12
}));
const ownCEPool = [
    {
        type: 'universal',
        universalType: 'chaldea_lunchtime',
        name: UNIVERSAL_BOND_CES.chaldea_lunchtime.name,
        bonusRate: UNIVERSAL_BOND_CES.chaldea_lunchtime.bonusRate,
        cost: 12
    },
    ...Array.from({length: 4}, () => ({
        type: 'universal',
        universalType: 'bond_5_ce',
        name: UNIVERSAL_BOND_CES.bond_5_ce.name,
        bonusRate: UNIVERSAL_BOND_CES.bond_5_ce.bonusRate,
        cost: 12
    })),
    {
        type: 'universal',
        universalType: 'hero_portrait',
        name: UNIVERSAL_BOND_CES.hero_portrait.name,
        directBonus: UNIVERSAL_BOND_CES.hero_portrait.directBonus,
        cost: 5
    },
    ...traitCEs
];
const supportCEPool = [
    ...traitCEs,
    {
        type: 'universal',
        universalType: 'hero_portrait',
        name: UNIVERSAL_BOND_CES.hero_portrait.name,
        directBonus: UNIVERSAL_BOND_CES.hero_portrait.directBonus,
        cost: 5
    },
    {
        type: 'universal',
        universalType: 'chaldea_teatime',
        name: UNIVERSAL_BOND_CES.chaldea_teatime.name,
        ownBonusRate: 0.05,
        supportBonusRate: 0.15,
        cost: 12
    },
    {
        type: 'universal',
        universalType: 'chaldea_lunchtime',
        name: UNIVERSAL_BOND_CES.chaldea_lunchtime.name,
        bonusRate: 0.1,
        cost: 12
    }
];

const scenarios = {
    full: {},
    caster: {classConstraints: {required: ['caster'], excluded: []}},
    archer: {classConstraints: {required: ['archer'], excluded: []}}
};

const scenario = process.argv[2] || 'caster';
const constraints = scenarios[scenario];
if (!constraints) throw new Error(`unknown scenario ${scenario}`);

const basePayload = {
    costLimit: 117,
    supportCEPool,
    servantPool: servants,
    cePool: ownCEPool,
    baseBond: 1000,
    mode: 'normal',
    selectedClass: 'caster',
    grandServants: [],
    currentEvents: [],
    partyProviders: [],
    constraints,
    userOptions: {baseBond: 1000}
};

function run(useDominance) {
    const started = performance.now();
    const result = optimize({...basePayload, cedominance: useDominance});
    const ms = performance.now() - started;
    return {
        ms: Math.round(ms),
        evals: result.evaluationCount,
        cePruned: result.cePruned || 0,
        crossPruned: result.crossPruned || 0,
        score: result.topResults[0] && result.topResults[0].totalScore,
        results: result.topResults.length
    };
}

run(false); // warmup
const results = {off: [], on: []};
for (let i = 0; i < 2; i++) {
    results.off.push(run(false));
    results.on.push(run(true));
}
console.log(JSON.stringify({scenario, dominanceOff: results.off, dominanceOn: results.on}, null, 2));
