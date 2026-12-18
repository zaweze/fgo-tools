// 概念礼装（CE）数据：从 Atlas nice_equip.json 中提取「羁绊加成礼装」并保存为统一目录
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const config = require('../config');
const {BOND_CE_SCHEMA_VERSION, isBondCECatalogCurrent} = require('./dataSchema');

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

// 把 Atlas 的复合特性映射到页面/优化器使用的 trait key
function toAppTraitKey(traits, matchMode) {
    const set = new Set(traits);
    if (set.has('alignmentLawful') && set.has('alignmentGood')) return 'lawfulAndGood';
    if (set.has('alignmentLawful') && set.has('genderFemale')) return 'lawfulAndFemale';
    if (set.has('alignmentChaotic') && set.has('standardClassServant')) return 'chaoticAndSevenKnights';
    if (set.has('alignmentEvil') && set.has('attributeStar')) {
        return matchMode === 'or' ? 'starOrEvil' : 'alignmentEvilAndStar';
    }
    if (traits.length === 1) return traits[0];
    return traits.join('+');
}

function collectTraits(func, detail) {
    const traits = [];
    const servantIds = [];
    const addGroup = (group) => {
        for (const item of group || []) {
            const name = normalizeTraitName(item && item.name);
            if (!name) continue;
            if (name === 'unknown') {
                // overwriteTvals 里以 unknown 出现的项是「额外生效的从者编号」
                // （如迦勒底之人的第二组：所罗门 2801200）
                const id = Number(item && item.id);
                if (Number.isFinite(id) && id > 0 && !servantIds.includes(id)) servantIds.push(id);
                continue;
            }
            if (!traits.includes(name)) traits.push(name);
        }
    };
    // 部分礼装把特性写在 script.overwriteTvals 而不是 functvals（如检查报告/献给幸福的新娘/迦勒底之人）。
    // 多组之间是「或」关系，必须全部保留，不能只取第一组。
    const functvals = Array.isArray(func.functvals) ? func.functvals : [];
    if (functvals.length > 0) {
        addGroup(functvals.map(item => ({ id: item && item.id, name: item && item.name })));
    }
    if (traits.length === 0 && servantIds.length === 0 && func.script && Array.isArray(func.script.overwriteTvals)) {
        for (const group of func.script.overwriteTvals) {
            if (!Array.isArray(group) || group.length === 0) continue;
            addGroup(group);
        }
    }
    const matchMode = traits.length <= 1 ? 'single' : (String(detail).includes('或') ? 'or' : 'and');
    return {traits, matchMode, servantIds};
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
            // 午茶这类「自己/助战不同数值」的礼装：助战档位存在 followerVals（日服说明文本是
            // 「サポート時は15%増やす」，不能只靠中文「助战时增加」匹配）
            const followerVal = (func.followerVals || [])[0] || {};
            const followerRate = (Number(followerVal.RateCount) || 0) / 10;
            if (followerRate > supportValue) supportValue = followerRate;
            const score = percent + direct;
            const {traits, matchMode, servantIds} = collectTraits(func, detail);
            if (!best || score > best.score) {
                best = {
                    score,
                    kind: direct > 0 ? 'direct' : 'percent',
                    value: direct > 0 ? direct : percent,
                    traits,
                    matchMode,
                    traitKey: toAppTraitKey(traits, matchMode),
                    ...(servantIds.length > 0 ? {servantIds} : {})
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
        const equipFaceMap = ce.extraAssets && ce.extraAssets.equipFace && ce.extraAssets.equipFace.equip
            ? ce.extraAssets.equipFace.equip
            : {};
        const equipFace = equipFaceMap[String(ce.id)] || equipFaceMap[ce.id] || '';
        result.push({
            id: ce.id,
            collectionNo: Number(ce.collectionNo) || 0,
            equipFace,
            equipFaceLocal: ce.id ? `/images/ces/ef_${ce.id}.png` : '',
            name: ce.name,
            server,
            cost: Number(ce.cost) || 12,
            rarity: Number(ce.rarity) || 0,
            flag: ce.flag || '',
            kind: effect.kind,
            rate: effect.rate || 0,
            direct: effect.direct || 0,
            ...(effect.supportRate ? {supportRate: effect.supportRate} : {}),
            traits: effect.traits || [],
            traitKey: effect.traitKey || '',
            matchMode: effect.matchMode || 'single',
            ...(effect.servantIds && effect.servantIds.length > 0 ? {servantIds: effect.servantIds} : {})
        });
    }
    return result;
}

function buildTypes(ces) {
    const map = new Map();
    for (const ce of ces) {
        const key = [
            ce.server || '',
            ce.traitKey || ce.traits.join(','),
            ce.matchMode || '',
            ce.kind,
            ce.rate,
            ce.direct,
            ce.cost,
            (ce.servantIds || []).join(',')
        ].join('|');
        if (!map.has(key)) {
            map.set(key, {
                server: ce.server,
                kind: ce.kind,
                rate: ce.rate,
                direct: ce.direct,
                cost: ce.cost,
                traits: [...ce.traits],
                traitKey: ce.traitKey || '',
                matchMode: ce.matchMode || 'single',
                ...(ce.servantIds && ce.servantIds.length > 0 ? {servantIds: [...ce.servantIds]} : {}),
                // 英灵肖像/FSN 这类是「多选一兑换」，同效果只能带一张；通用礼装按不同卡计数
                maxCount: (ce.traits.length > 0 || ce.direct > 0) ? 1 : undefined,
                ids: [],
                names: [],
                collectionNos: [],
                equipFaces: [],
                equipFaceLocals: []
            });
        }
        const type = map.get(key);
        type.ids.push(ce.id);
        type.names.push(ce.name);
        type.collectionNos.push(ce.collectionNo);
        type.equipFaces.push(ce.equipFace || '');
        type.equipFaceLocals.push(ce.equipFaceLocal || '');
    }
    // 多选一兑换（肖像/FSN 等特性或固定值）只能带 1 张；通用礼装按不同卡计数
    for (const type of map.values()) {
        type.maxCount = (type.traits.length > 0 || type.direct > 0 || (type.servantIds && type.servantIds.length > 0)) ? 1 : type.ids.length;
    }
    return [...map.values()].sort((a, b) =>
        (a.server || '').localeCompare(b.server || '')
        || a.cost - b.cost
        || b.rate - a.rate
        || b.direct - a.direct);
}

function readEquipFile(fileName, dir = dataDir) {
    const filePath = path.join(dir, fileName);
    if (!fs.existsSync(filePath)) return null;
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
        console.error(`读取 ${fileName} 失败：${err.message}`);
        return null;
    }
}

async function buildBondCECatalog(options = {}) {
    const dir = options.dataDir || dataDir;
    const catalogPath = options.catalogPath || CATALOG_PATH;
    const cn = readEquipFile('nice_equip_full.json', dir);
    const jp = readEquipFile('nice_equip_jp_full.json', dir);
    if (!cn && !jp) {
        console.log('概念礼装原始数据不存在，跳过 bond_ces.json 构建');
        return null;
    }
    const ces = [
        ...(cn ? extractBondCEs(cn, 'CN') : []),
        ...(jp ? extractBondCEs(jp, 'JP') : [])
    ];
    const catalog = {
        schemaVersion: BOND_CE_SCHEMA_VERSION,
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
    const tmp = `${catalogPath}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(catalog, null, 2), 'utf8');
    await fsp.rename(tmp, catalogPath);
    console.log(`羁绊加成礼装目录已更新：${catalog.counts.ce} 张（CN ${catalog.counts.cn} / JP ${catalog.counts.jp}），${catalog.types.length} 种效果`);
    return catalog;
}

function loadBondCECatalog(catalogPath = CATALOG_PATH) {
    try {
        return JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    } catch (err) {
        return null;
    }
}

function isBondCECatalogOutdated(catalog) {
    return !isBondCECatalogCurrent(catalog);
}

// 读取目录；缺失或 schema 过旧时从原始礼装数据自动重建（原始数据也没有时返回旧目录/ null）
async function ensureBondCECatalog(options = {}) {
    const catalogPath = options.catalogPath || CATALOG_PATH;
    const catalog = loadBondCECatalog(catalogPath);
    if (!isBondCECatalogOutdated(catalog)) return catalog;
    if (catalog) {
        console.warn('羁绊加成礼装目录缺少当前 schemaVersion，尝试从原始礼装数据重建...');
    }
    const rebuilt = await buildBondCECatalog({
        dataDir: options.dataDir || dataDir,
        catalogPath
    });
    return rebuilt || catalog || null;
}

module.exports = {
    buildBondCECatalog,
    loadBondCECatalog,
    ensureBondCECatalog,
    isBondCECatalogOutdated,
    extractBondCEs,
    CATALOG_PATH
};
