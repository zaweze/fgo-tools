// 概念礼装（CE）数据：从 Atlas nice_equip.json 中提取「羁绊加成礼装」并保存为统一目录
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const config = require('../config');

const dataDir = path.join(__dirname, config.paths.dataDir);
const CATALOG_PATH = path.join(dataDir, 'bond_ces.json');

const CLASS_TRAIT_MAP = {
    classSaber: 'saberClass',
    classArcher: 'archerClass',
    classLancer: 'lancerClass',
    classRider: 'riderClass',
    classCaster: 'casterClass',
    classAssassin: 'assassinClass',
    classBerserker: 'berserkerClass',
    classShielder: 'shielderClass',
    classRuler: 'rulerClass',
    classAlterEgo: 'alterEgoClass',
    classAvenger: 'avengerClass',
    classDemonGodPillar: 'demonGodPillarClass',
    classMoonCancer: 'moonCancerClass',
    classForeigner: 'foreignerClass',
    classPretender: 'pretenderClass',
    classBeastII: 'beastClass',
    classBeastI: 'beastClass',
    classBeastIIIR: 'beastClass',
    classBeastIIIL: 'beastClass',
    classBeastIV: 'beastClass',
    classBeastUnknown: 'beastClass',
    classUOlgaMarie: 'beastClass'
};

function normalizeTraitName(name) {
    return CLASS_TRAIT_MAP[name] || name;
}

function extractBondEffect(ce) {
    let best = null;
    let supportValue = 0;
    for (const skill of ce.skills || []) {
        const detail = String(skill.detail || '');
        for (const func of skill.functions || []) {
            if (func.funcType !== 'servantFriendshipUp' || func.funcTargetType !== 'ptFull') continue;
            const sval = (func.svals || [])[0] || {};
            if (sval.EventId) continue; // 活动限定/关卡限定，不能作为通用羁绊礼装
            const percent = (Number(sval.RateCount) || 0) / 10;
            const direct = Number(sval.AddCount) || 0;
            const score = percent + direct;
            const traits = (func.functvals || []).map(item => normalizeTraitName(item.name)).filter(Boolean);
            if (!best || score > best.score) {
                best = {
                    score,
                    kind: direct > 0 ? 'direct' : 'percent',
                    value: direct > 0 ? direct : percent,
                    traits
                };
            }
            // 午茶这类「自己/助战不同数值」：从最大解放说明里补助战档位
            const supportMatch = /助战时增加\s*([\d.]+)%/.exec(detail);
            if (supportMatch) supportValue = Math.max(supportValue, Number(supportMatch[1]) || 0);
        }
    }
    if (!best) return null;
    if (best.kind === 'percent') {
        best.rate = best.value;
        best.direct = 0;
    } else {
        best.rate = 0;
        best.direct = best.value;
    }
    delete best.value;
    delete best.score;
    if (supportValue > best.rate) best.supportRate = supportValue;
    return best;
}

function extractBondCEs(equipList, server) {
    const result = [];
    for (const ce of equipList || []) {
        const effect = extractBondEffect(ce);
        if (!effect) continue;
        result.push({
            id: ce.id,
            name: ce.name,
            server,
            cost: Number(ce.cost) || 12,
            rarity: Number(ce.rarity) || 0,
            flag: ce.flag || '',
            kind: effect.kind,
            rate: effect.rate || 0,
            direct: effect.direct || 0,
            ...(effect.supportRate ? {supportRate: effect.supportRate} : {}),
            traits: effect.traits || []
        });
    }
    return result;
}

function buildTypes(ces) {
    const map = new Map();
    for (const ce of ces) {
        const key = [
            ce.server || '',
            ce.traits.join(','),
            ce.kind,
            ce.rate,
            ce.direct,
            ce.cost
        ].join('|');
        if (!map.has(key)) {
            map.set(key, {
                server: ce.server,
                kind: ce.kind,
                rate: ce.rate,
                direct: ce.direct,
                cost: ce.cost,
                traits: [...ce.traits],
                ids: [],
                names: []
            });
        }
        const type = map.get(key);
        type.ids.push(ce.id);
        type.names.push(ce.name);
    }
    return [...map.values()].sort((a, b) =>
        (a.server || '').localeCompare(b.server || '')
        || a.cost - b.cost
        || b.rate - a.rate
        || b.direct - a.direct);
}

function readEquipFile(fileName) {
    const filePath = path.join(dataDir, fileName);
    if (!fs.existsSync(filePath)) return null;
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
        console.error(`读取 ${fileName} 失败：${err.message}`);
        return null;
    }
}

async function buildBondCECatalog() {
    const cn = readEquipFile('nice_equip_full.json');
    const jp = readEquipFile('nice_equip_jp_full.json');
    if (!cn && !jp) {
        console.log('概念礼装原始数据不存在，跳过 bond_ces.json 构建');
        return null;
    }
    const ces = [
        ...(cn ? extractBondCEs(cn, 'CN') : []),
        ...(jp ? extractBondCEs(jp, 'JP') : [])
    ];
    const catalog = {
        generatedAt: new Date().toISOString(),
        sources: {
            CN: cn ? 'nice_equip_full.json' : null,
            JP: jp ? 'nice_equip_jp_full.json' : null
        },
        counts: {
            ce: ces.length,
            cn: ces.filter(ce => ce.server === 'CN').length,
            jp: ces.filter(ce => ce.server === 'JP').length
        },
        types: buildTypes(ces),
        ces
    };
    const tmp = `${CATALOG_PATH}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(catalog, null, 2), 'utf8');
    await fsp.rename(tmp, CATALOG_PATH);
    console.log(`羁绊加成礼装目录已更新：${catalog.counts.ce} 张（CN ${catalog.counts.cn} / JP ${catalog.counts.jp}），${catalog.types.length} 种效果`);
    return catalog;
}

function loadBondCECatalog() {
    try {
        return JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
    } catch (err) {
        return null;
    }
}

module.exports = {
    buildBondCECatalog,
    loadBondCECatalog,
    extractBondCEs,
    CATALOG_PATH
};
