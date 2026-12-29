// 概念礼装（CE）图鉴数据：从 Atlas nice_equip.json 提取全量礼装目录
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const config = require('../config');
const {EQUIP_CATALOG_SCHEMA_VERSION, isEquipCatalogCurrent} = require('./dataSchema');
const {extractBondCEs} = require('./bondCEs');

const dataDir = config.paths.dataDir;
const CATALOG_PATH = path.join(dataDir, 'equip_catalog.json');

function pickAsset(map, id) {
    if (!map || typeof map !== 'object') return '';
    const preferred = map[String(id)];
    if (typeof preferred === 'string' && preferred) return preferred;
    const first = Object.values(map).find(value => typeof value === 'string' && value);
    return first || '';
}

/**
 * 把 Atlas 的礼装技能整理成「效果组」：
 * - priority 成对出现（1 基础 / 2 最大解放，3 基础 / 4 最大解放……），每对代表一个版本/活动；
 * - num 区分同一版本内的多条效果（如主效果与活动加成）。
 * 返回按 group、num 排序的扁平数组，base/max 为未展开/最大解放后的说明文本。
 */
function extractCEEffects(skills) {
    const groups = new Map();
    (Array.isArray(skills) ? skills : []).forEach((skill, index) => {
        if (!skill || typeof skill !== 'object') return;
        const detail = typeof skill.detail === 'string' ? skill.detail.trim() : '';
        if (!detail) return;
        const priority = Number(skill.priority) || 1;
        const groupNo = Math.max(1, Math.ceil(priority / 2));
        const num = Number.isFinite(Number(skill.num)) ? Number(skill.num) : index + 1;
        const key = `${groupNo}|${num}`;
        let group = groups.get(key);
        if (!group) {
            group = {group: groupNo, num, name: skill.name || '', base: '', max: ''};
            groups.set(key, group);
        }
        if (!group.name && skill.name) group.name = skill.name;
        // 偶数 priority 即最大解放档位（与 condLimitCount=4 一致；数据中两者总是同步）
        if (priority % 2 === 0) {
            if (!group.max) group.max = detail;
        } else if (!group.base) {
            group.base = detail;
        }
    });
    return [...groups.values()]
        .sort((a, b) => a.group - b.group || a.num - b.num)
        .map(group => ({
            group: group.group,
            num: group.num,
            name: group.name,
            base: group.base || group.max,
            max: group.max || group.base
        }));
}

/**
 * Atlas 的礼装效果文本里会用 [servantName 800100] 这类占位符引用从者名，
 * 展示前按从者 ID 替换为对应名称；找不到名称时保留原占位符。
 */
function replaceServantNameTokens(text, names) {
    const source = String(text == null ? '' : text);
    if (!source.includes('[servantName')) return source;
    return source.replace(/\[\s*servantName\s+(\d+)\s*\]/g, (match, id) => {
        const name = names && typeof names.get === 'function'
            ? names.get(id)
            : (names ? names[id] : '');
        return name ? String(name) : match;
    });
}

function resolveCEEffectsServantNames(effects, names) {
    return (Array.isArray(effects) ? effects : []).map(effect => ({
        ...effect,
        name: replaceServantNameTokens(effect && effect.name, names),
        base: replaceServantNameTokens(effect && effect.base, names),
        max: replaceServantNameTokens(effect && effect.max, names)
    }));
}

function toBondBonus(bond) {
    if (!bond) return null;
    return {
        kind: bond.kind,
        rate: bond.rate,
        direct: bond.direct,
        ...(bond.supportRate ? {supportRate: bond.supportRate} : {}),
        traits: bond.traits || [],
        traitKey: bond.traitKey || '',
        matchMode: bond.matchMode || 'single',
        ...(bond.servantIds && bond.servantIds.length > 0 ? {servantIds: bond.servantIds} : {})
    };
}

function extractEquipEntries(equipList, server) {
    const list = Array.isArray(equipList) ? equipList : [];
    const bondById = new Map(
        extractBondCEs(list, server).map(ce => [String(ce.id), ce])
    );
    const entries = [];
    for (const ce of list) {
        if (!ce || ce.id === null || ce.id === undefined) continue;
        const id = String(ce.id);
        const assets = ce.extraAssets || {};
        const flags = Array.isArray(ce.flags)
            ? ce.flags.filter(flag => typeof flag === 'string' && flag)
            : (ce.flag && ce.flag !== 'unknown' ? [ce.flag] : []);
        const entry = {
            id: ce.id,
            collectionNo: Number(ce.collectionNo) || 0,
            name: ce.name || '',
            rarity: Number(ce.rarity) || 0,
            cost: Number(ce.cost) || 0,
            lvMax: Number(ce.lvMax) || 0,
            type: ce.type || '',
            flag: ce.flag || '',
            flags,
            atkBase: Number(ce.atkBase) || 0,
            atkMax: Number(ce.atkMax) || 0,
            hpBase: Number(ce.hpBase) || 0,
            hpMax: Number(ce.hpMax) || 0,
            face: pickAsset(assets.faces && assets.faces.equip, id),
            faceLocal: `/images/ces/f_${id}.png`,
            charaGraph: pickAsset(assets.charaGraph && assets.charaGraph.equip, id),
            equipFace: pickAsset(assets.equipFace && assets.equipFace.equip, id),
            equipFaceLocal: `/images/ces/ef_${id}.png`,
            effects: extractCEEffects(ce.skills),
            server
        };
        const bondBonus = toBondBonus(bondById.get(id));
        if (bondBonus) entry.bondBonus = bondBonus;
        entries.push(entry);
    }
    return entries;
}

/**
 * 从 toplogin.cache.replaced 提取礼装持有信息。
 * 持有判定以实际实例为准：物品栏 userSvt 或保管室 userSvtStorage 中至少有一条实例
 * 才算「持有」（status='2'）。没有实例但存在图鉴合集记录（status 1 或 2）记为
 * 「已开图鉴」（status='1'）；否则为「未获得」（status='0'）。
 * 实例同时来自物品栏 userSvt 与灵基保管室 userSvtStorage；分别统计数量，并各自取
 * 突破数与等级的最大值；同时记录每张礼装的突破阶段分布（下标为突破数 0-4），
 * 汇总字段保留两处合计/最大值供筛选与排序使用。
 */
function buildEquipOwnership(replaced) {
    const collected = new Map();
    const ensure = (id) => {
        let entry = collected.get(id);
        if (!entry) {
            entry = {
                inventoryCount: 0,
                storageCount: 0,
                inventoryMaxLimitCount: 0,
                storageMaxLimitCount: 0,
                inventoryLevel: 0,
                storageLevel: 0,
                inventoryLimitBreakCounts: [0, 0, 0, 0, 0],
                storageLimitBreakCounts: [0, 0, 0, 0, 0],
                collectionStatus: '0'
            };
            collected.set(id, entry);
        }
        return entry;
    };

    const locationLists = [
        {prefix: 'inventory', list: replaced && replaced.userSvt},
        {prefix: 'storage', list: replaced && replaced.userSvtStorage}
    ];
    for (const {prefix, list} of locationLists) {
        for (const item of Array.isArray(list) ? list : []) {
            const id = String(item && item.svtId || '');
            if (!id || id === 'undefined') continue;
            const entry = ensure(id);
            entry[`${prefix}Count`] += 1;
            const limitCount = Math.min(4, Math.max(0, Math.floor(Number(item.limitCount) || 0)));
            entry[`${prefix}MaxLimitCount`] = Math.max(
                entry[`${prefix}MaxLimitCount`],
                limitCount
            );
            entry[`${prefix}LimitBreakCounts`][limitCount] += 1;
            entry[`${prefix}Level`] = Math.max(entry[`${prefix}Level`], Number(item.lv) || 0);
        }
    }

    for (const item of Array.isArray(replaced && replaced.userSvtCollection) ? replaced.userSvtCollection : []) {
        const id = String(item && item.svtId || '');
        if (!id || id === 'undefined') continue;
        const entry = ensure(id);
        entry.collectionStatus = String(item.status || '0');
    }

    const ownership = new Map();
    for (const [id, entry] of collected) {
        const hasInstances = entry.inventoryCount > 0 || entry.storageCount > 0;
        const inCollection = entry.collectionStatus === '1' || entry.collectionStatus === '2';
        const status = hasInstances ? '2' : (inCollection ? '1' : entry.collectionStatus);
        const maxLimitCount = hasInstances
            ? Math.max(entry.inventoryMaxLimitCount, entry.storageMaxLimitCount)
            : 0;
        const level = hasInstances
            ? Math.max(entry.inventoryLevel, entry.storageLevel)
            : 0;
        const inventoryLimitBreakCounts = hasInstances
            ? entry.inventoryLimitBreakCounts.slice()
            : [0, 0, 0, 0, 0];
        const storageLimitBreakCounts = hasInstances
            ? entry.storageLimitBreakCounts.slice()
            : [0, 0, 0, 0, 0];
        const limitBreakCounts = inventoryLimitBreakCounts.map(
            (count, stage) => count + storageLimitBreakCounts[stage]
        );
        ownership.set(id, {
            status,
            ownedCount: hasInstances ? entry.inventoryCount + entry.storageCount : 0,
            maxLimitCount,
            level,
            inventoryCount: hasInstances ? entry.inventoryCount : 0,
            storageCount: hasInstances ? entry.storageCount : 0,
            inventoryMaxLimitCount: hasInstances ? entry.inventoryMaxLimitCount : 0,
            storageMaxLimitCount: hasInstances ? entry.storageMaxLimitCount : 0,
            inventoryLevel: hasInstances ? entry.inventoryLevel : 0,
            storageLevel: hasInstances ? entry.storageLevel : 0,
            inventoryLimitBreakCounts,
            storageLimitBreakCounts,
            limitBreakCounts
        });
    }
    return ownership;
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

async function buildEquipCatalog(options = {}) {
    const dir = options.dataDir || dataDir;
    const catalogPath = options.catalogPath || CATALOG_PATH;
    const cn = readEquipFile('nice_equip_full.json', dir);
    const jp = readEquipFile('nice_equip_jp_full.json', dir);
    if (!cn && !jp) {
        console.log('概念礼装原始数据不存在，跳过 equip_catalog.json 构建');
        return null;
    }
    const ces = [
        ...(cn ? extractEquipEntries(cn, 'CN') : []),
        ...(jp ? extractEquipEntries(jp, 'JP') : [])
    ];
    const catalog = {
        schemaVersion: EQUIP_CATALOG_SCHEMA_VERSION,
        generatedAt: new Date().toISOString(),
        sources: {
            CN: cn ? 'nice_equip_full.json' : null,
            JP: jp ? 'nice_equip_jp_full.json' : null
        },
        counts: {
            total: ces.length,
            cn: ces.filter(ce => ce.server === 'CN').length,
            jp: ces.filter(ce => ce.server === 'JP').length
        },
        ces
    };
    const tmp = `${catalogPath}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(catalog), 'utf8');
    await fsp.rename(tmp, catalogPath);
    console.log(`概念礼装图鉴目录已更新：${catalog.counts.total} 张（CN ${catalog.counts.cn} / JP ${catalog.counts.jp}）`);
    return catalog;
}

function loadEquipCatalog(catalogPath = CATALOG_PATH) {
    try {
        return JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    } catch (err) {
        return null;
    }
}

function isEquipCatalogOutdated(catalog) {
    return !isEquipCatalogCurrent(catalog);
}

function catalogFileKey(catalogPath) {
    try {
        const stat = fs.statSync(catalogPath);
        return `${catalogPath}|${stat.mtimeMs}|${stat.size}`;
    } catch (err) {
        return `${catalogPath}|missing`;
    }
}

let cachedCatalog = {key: '', catalog: null};
const catalogBuildsInFlight = new Map();

// 读取图鉴目录；缺失或 schema 过旧时从原始礼装数据自动重建（原始数据也没有时返回旧目录 / null）
async function ensureEquipCatalog(options = {}) {
    const dir = options.dataDir || dataDir;
    const catalogPath = options.catalogPath || CATALOG_PATH;
    const key = catalogFileKey(catalogPath);
    if (cachedCatalog.key === key && isEquipCatalogCurrent(cachedCatalog.catalog)) {
        return cachedCatalog.catalog;
    }

    let catalog = loadEquipCatalog(catalogPath);
    if (!isEquipCatalogCurrent(catalog)) {
        // 并发首次请求共用同一次构建，避免同时写同一个 .tmp 文件
        if (!catalogBuildsInFlight.has(catalogPath)) {
            const build = buildEquipCatalog({dataDir: dir, catalogPath})
                .finally(() => catalogBuildsInFlight.delete(catalogPath));
            catalogBuildsInFlight.set(catalogPath, build);
        }
        const rebuilt = await catalogBuildsInFlight.get(catalogPath);
        if (rebuilt) catalog = rebuilt;
    }
    if (isEquipCatalogCurrent(catalog)) {
        cachedCatalog = {key: catalogFileKey(catalogPath), catalog};
    }
    return catalog || null;
}

module.exports = {
    CATALOG_PATH,
    extractCEEffects,
    extractEquipEntries,
    replaceServantNameTokens,
    resolveCEEffectsServantNames,
    buildEquipOwnership,
    buildEquipCatalog,
    loadEquipCatalog,
    ensureEquipCatalog,
    isEquipCatalogOutdated
};
