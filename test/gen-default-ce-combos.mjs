// 生成三模式默认约束下的己方/助战礼装组合详情文档（读取本地 server 的 /api 数据）
// 用法：先确保 http://127.0.0.1:3001 在运行，然后 node test/gen-default-ce-combos.mjs
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareOptimization} from '../public/optimal-bond-worker.js';
import {buildOwnCEPool, buildSupportCEPool, filterServantsByUserOptions} from '../public/modules/bondMath.js';
import {matchGrandClassFor} from '../public/modules/classConstraint.js';
import {BOND_CE_TRAIT_MAP, UNIVERSAL_BOND_CES} from '../public/modules/constants.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = process.env.FGO_API_BASE || 'http://127.0.0.1:3001';
const allServants = await (await fetch(base + '/api/servants')).json();
const catalog = await (await fetch(base + '/api/bond-ces')).json();
const user = await (await fetch(base + '/api/user')).json();
const costLimit = Math.max(Number(user && user.costMax) || 0, 56);
globalThis.window = {bondCECatalog: catalog, currentEvents: []};
globalThis.document = {
    getElementById(id) {
        if (String(id).startsWith('trait-')) return {checked: true};
        return null;
    }
};

const traitNameByKey = new Map();
for (const [key, cfg] of Object.entries(BOND_CE_TRAIT_MAP)) traitNameByKey.set(key, typeof cfg === 'object' ? cfg.name : cfg);
for (const type of catalog.types || []) {
    if (type.traitKey && !traitNameByKey.has(type.traitKey)) {
        traitNameByKey.set(type.traitKey, type.names?.[0] || type.traitKey);
    }
}
const UNIVERSAL_LABELS = {
    chaldea_lunchtime: '午餐',
    chaldea_teatime: '午茶',
    bond_5_ce: '5%通用',
    universal_2_5: '2.5%通用',
    bond_2_ce: '2%通用',
    hero_portrait: '肖像'
};
const ceLabel = (ce) => {
    if (!ce) return '?';
    if (ce.type === 'trait') return '特性:' + (traitNameByKey.get(ce.trait) || ce.trait);
    return UNIVERSAL_LABELS[ce.universalType] || ce.universalType || ce.name || '?';
};
const defaultOptions = (mode, ownBond2Max = 6) => ({
    ownLunch: true, ownBond5: true, ownBond5Max: 5,
    ownUniversal25: true, ownUniversal25Max: 3,
    ownBond2: true, ownBond2Max,
    ownPortrait: true,
    supportTea: true, supportLunch: true, supportBond5: true,
    supportUniversal25: true, supportBond2: true, supportPortrait: true,
    servantOwned: true, servantUpgradable: true,
    disableFriendSupport: false, baseBond: 1000, activeEventIds: [],
    mode
});

function buildScenario(mode, ownBond2Max = 6) {
    const userOptions = defaultOptions(mode, ownBond2Max);
    let servants = filterServantsByUserOptions(allServants, userOptions);
    if (mode === 'grand') servants = servants.filter(s => matchGrandClassFor(s.className, 'saber'));
    const grandServants = servants.filter(s => s.isGrandSvt);
    const ownCEPoolRaw = buildOwnCEPool(userOptions);
    const supportCEPoolRaw = buildSupportCEPool(userOptions);
    for (const supportKey of ['universal:bond_5_ce', 'universal:universal_2_5', 'universal:bond_2_ce']) {
        const found = supportCEPoolRaw.find(ce => ce.type === 'universal' && `universal:${ce.universalType}` === supportKey);
        if (found) supportCEPoolRaw.push({...found});
    }
    const ownServantSlots = 5; // 默认槽位：6 − 禁用/系统位 0 − 好友助战位 1
    const grandOwnCount = mode === 'grand' ? 1 : (mode === 'pillar' ? ownServantSlots : 0);
    const ceSlotLimit = Math.max(0, ownServantSlots + grandOwnCount);
    const payload = {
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
        partyProviders: []
    };
    const prepared = prepareOptimization(payload);
    return {mode, userOptions, servants, grandServants, ownCEPoolRaw, supportCEPoolRaw, ownServantSlots, grandOwnCount, ceSlotLimit, payload, prepared};
}

function poolCounts(pool) {
    const map = new Map();
    for (const ce of pool) {
        const label = ceLabel(ce);
        map.set(label, (map.get(label) || 0) + 1);
    }
    return [...map.entries()].map(([label, count]) => `${label}×${count}`).join('、');
}

function comboText(ces) {
    if (!ces || ces.length === 0) return '（空）';
    const counts = new Map();
    for (const ce of ces) {
        const label = ceLabel(ce);
        counts.set(label, (counts.get(label) || 0) + 1);
    }
    return [...counts.entries()].map(([label, n]) => n === 1 ? label : `${label}×${n}`).join(' + ');
}

function sizeHistogram(combos) {
    const hist = new Map();
    for (const c of combos) {
        const n = (c.ces || c).length;
        hist.set(n, (hist.get(n) || 0) + 1);
    }
    return [...hist.entries()].sort((a, b) => a[0] - b[0]).map(([n, count]) => `${n}张:${count}`).join('；');
}

function poolSummaryFromCombos(combos) {
    const maxCount = new Map();
    const appearance = new Map();
    for (const c of combos) {
        const counts = new Map();
        for (const ce of c.ces) {
            const label = ceLabel(ce);
            counts.set(label, (counts.get(label) || 0) + 1);
            appearance.set(label, (appearance.get(label) || 0) + 1);
        }
        for (const [label, n] of counts) {
            if (n > (maxCount.get(label) || 0)) maxCount.set(label, n);
        }
    }
    return [...maxCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([label, n]) => `${label}(单组合最多${n}张，出现${appearance.get(label)}次)`).join('；');
}

const MODE_LABEL = {normal: '普通（normal）', grand: '戴冠战（grand，默认职阶 Saber）', pillar: '第二部终章柱子战（pillar）'};
const doc = [];
doc.push('# 三种模式默认约束下的己方 / 助战礼装组合详情');
doc.push('');
doc.push(`生成时间：${new Date().toISOString()}；数据来源：本地服务 ${base} 的 /api/servants（459 名从者）、/api/user（costMax=${costLimit}）、/api/bond-ces（${catalog.types.length} 类 / ${catalog.ces.length} 张礼装）。`);
doc.push('');
doc.push('## 0. 「默认约束」的定义');
doc.push('');
doc.push('- 从者筛选：`只选择已拥有从者`（status === \'2\'）与 `只选择牵绊可升级从者` 均为默认开 `true`，剔除 NPC 从者；筛选后普通/柱子战池 168 名、戴冠战（Saber）池 19 名。');
doc.push('- 额外搜索约束全部为空：无必选/排除从者、无指定形态、无职阶必选/排除、无己方/助战礼装必选/排除、无槽位锁定。');
doc.push('- 槽位默认：无尽用/系统位，好友助战可用（占 1 位），无槽位指定；因此己方从者位 = 5，己方助战位 = 1 个候选位 [2,3]。');
doc.push('- 礼装勾选默认：己方午餐/5%通用(最多5)/2.5%通用(最多3)/2%通用/**输入默认值 6**/肖像 均勾选；助战午茶/午餐/5%通用/2.5%通用/2%通用/肖像 均勾选；9 个特性礼装勾选框默认全勾选。');
doc.push('- 注意：页面切换模式时会调整 2% 通用礼装的输入上限（普通 6 / 戴冠 7 / 柱子战 12），但不会自动提高输入框 value（默认值 6 保持不变），所以下表三种模式的默认 2% 张数都是 6；文末附「按模式上限填满 2%」的组合数对照。');
doc.push('- 戴冠战默认职阶为 `saber`（页面初始 currentGrandClass=\'saber\'），戴冠从者候选取池中冠位；普通/柱子战不做职阶过滤。');
doc.push('- 活动未勾选（activeEventIds=空），不影响礼装组合；`partyProviders` 为空不影响组合枚举。');
doc.push('- 组合顺序即 Worker 内的枚举顺序（ordinal，分片按 ordinal % shardCount 切分）。`原价` = 组合内礼装 Cost 之和；`免费前缀` = 组合内最贵 1..k 张的价格前缀和（DP 按队内冠位数 g 取免费额度，净 Cost = 原价 − 免费前缀[min(上限, g)]）。');
doc.push('');

const modes = ['normal', 'grand', 'pillar'];
const scenarios = [];
for (const mode of modes) {
    const sc = buildScenario(mode, 6);
    scenarios.push(sc);
    const {prepared} = sc;
    if (prepared.constraintError || prepared.earlyResult) {
        doc.push(`## ${MODE_LABEL[mode]}`);
        doc.push('');
        doc.push('准备阶段直接返回：' + JSON.stringify(prepared));
        doc.push('');
        continue;
    }
    doc.push(`## ${MODE_LABEL[mode]}`);
    doc.push('');
    doc.push('### 参数');
    doc.push('');
    doc.push('| 项 | 值 |');
    doc.push('|---|---|');
    doc.push(`| 默认从者池 | ${sc.servants.length} 名${mode === 'grand' ? '（Saber 职阶 × 已拥有 × 可升级）' : '（已拥有 × 可升级，去 NPC）'} |`);
    doc.push(`| 池内冠位从者（grandPoolIds） | ${prepared.grandPoolIds.size} |`);
    doc.push(`| 己方从者位 | ${prepared.ownServantSlots}（6 − 禁用/系统位 0 − 助战位 1） |`);
    doc.push(`| 额外礼装位上限 ownExtraCESlots | ${prepared.modeCtx.ownExtraCESlots} |`);
    doc.push(`| 己方礼装位上限 ownCESlotLimit（page ceSlotLimit） | ${sc.ceSlotLimit} |`);
    doc.push(`| 助战礼装位 supportSlots | ${mode === 'normal' ? 1 : 2} |`);
    doc.push(`| Cost 上限 costLimit | ${prepared.costLimit} |`);
    doc.push(`| 免费位上界 maxFreeSlots（准备枚举时） | ${mode === 'grand' ? 1 : (mode === 'pillar' ? Math.min(prepared.modeCtx.ownExtraCESlots, prepared.ownServantSlots, prepared.grandPoolIds.size) : 0)} |`);
    doc.push(`| 己方礼装组合数（枚举后） | **${prepared.combos.length}**（按张数：${sizeHistogram(prepared.combos)}） |`);
    doc.push(`| 助战礼装组合数（枚举后） | **${prepared.supportCombos.length}**（按张数：${sizeHistogram(prepared.supportCombos.map(c => ({ces: c})))}） |`);
    doc.push('');
    doc.push('### 原始己方礼装池（buildOwnCEPool 默认，未剪枝）');
    doc.push('');
    doc.push(`- 条目数：${sc.ownCEPoolRaw.length}`);
    doc.push(`- 构成：${poolCounts(sc.ownCEPoolRaw)}`);
    doc.push('');
    doc.push('### 原始助战礼装池（buildSupportCEPool 默认 + 页面补充副本，未剪枝）');
    doc.push('');
    doc.push(`- 条目数：${sc.supportCEPoolRaw.length}`);
    doc.push(`- 构成：${poolCounts(sc.supportCEPoolRaw)}`);
    doc.push('');
    doc.push('### 最终出现在己方组合中的礼装类型');
    doc.push('');
    doc.push(poolSummaryFromCombos(prepared.combos) || '（无）');
    doc.push('');
    doc.push('### 助战礼装组合完整清单');
    doc.push('');
    doc.push('```text');
    prepared.supportCombos.forEach((combo, index) => {
        doc.push(`${index} | ${comboText(combo)}`);
    });
    doc.push('```');
    doc.push('');
    doc.push('### 己方礼装组合完整清单');
    doc.push('');
    doc.push('格式：`序号 | 组合（类型×张数） | 原价 | 免费前缀`');
    doc.push('');
    doc.push('```text');
    prepared.combos.forEach((combo, index) => {
        doc.push(`${index} | ${comboText(combo.ces)} | ${combo.ceCost} | [${combo.freePrefix.join(',')}]`);
    });
    doc.push('```');
    doc.push('');
}

doc.push('## 附录：按模式上限填满 2% 通用礼装时的组合数对照');
doc.push('');
doc.push('| 模式 | 2% 通用张数 | 己方礼装组合数 | 助战礼装组合数 | 按张数分布 |');
doc.push('|---|---|---|---|---|');
for (const mode of modes) {
    const cap = mode === 'grand' ? 7 : (mode === 'pillar' ? 12 : 6);
    const sc = buildScenario(mode, cap);
    const prepared = sc.prepared;
    if (prepared.constraintError || prepared.earlyResult) {
        doc.push(`| ${MODE_LABEL[mode]} | ${cap} | 准备失败 | - | - |`);
        continue;
    }
    doc.push(`| ${MODE_LABEL[mode]} | ${cap} | ${prepared.combos.length} | ${prepared.supportCombos.length} | ${sizeHistogram(prepared.combos)} |`);
}
doc.push('');

const outPath = path.join(repoRoot, 'docs', 'default-ce-combos.md');
fs.mkdirSync(path.dirname(outPath), {recursive: true});
fs.writeFileSync(outPath, doc.join('\n'), 'utf8');
console.log('written', outPath, (fs.statSync(outPath).size / 1024 / 1024).toFixed(2) + 'MB');
