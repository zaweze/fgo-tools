const express = require('express');
const path = require('path');
const fs = require('fs');
const fsp = require('fs').promises;
const JSONStream = require('JSONStream');
const https = require('https');
const zlib = require('zlib');
const config = require('../../config');
const capture = require('../capture');
const {extractTopLoginTime, formatTopLoginTime} = require('../toploginTime');
const {ensureBondCECatalog} = require('../bondCEs');
const {
    ensureEquipCatalog,
    buildEquipOwnership,
    resolveCEEffectsServantNames,
    CATALOG_PATH: EQUIP_CATALOG_PATH
} = require('../equipCatalog');
const {parseConsolidatedServants, isConsolidatedServantsCurrent} = require('../dataSchema');
const buildInfo = require('../buildInfo');
const localConfig = require('../localConfig');
const {normalizeProxyUrl, getHttpAgents} = require('../httpAgents');
const {
    copyLatestToploginData,
    cacheCECharaGraphImage,
    listCachedCECharaGraphIds
} = require('../downloadServantData');
const {buildServantProfiles} = require('../servantProfiles');
const {buildCoinState} = require('../servantCoins');
const pathPicker = require('../pathPicker');

const router = express.Router();

// 应用版本 / 构建信息 / 资源缓存键
router.get('/version', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildInfo.getBuildInfo());
});

async function readConsolidatedServantsFile(filePath, label) {
    const text = await fsp.readFile(filePath, 'utf8');
    const parsed = parseConsolidatedServants(text);
    if (parsed.legacy || !isConsolidatedServantsCurrent(parsed)) {
        console.warn(`API: ${label} consolidated_servants 数据 schema 过旧（${parsed.legacy ? '旧数组格式' : `schemaVersion=${parsed.schemaVersion}`}），将在数据重建时自动升级`);
    }
    return parsed;
}

// 本地配置：保存在 config.local.json 中，配置项默认为空
router.get('/local-config', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(localConfig.get());
});

router.post('/local-config', async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const previousTopLoginDir = localConfig.get().topLoginDir;
        let proxyUrl;
        if (Object.prototype.hasOwnProperty.call(body, 'proxyUrl')) {
            try {
                proxyUrl = normalizeProxyUrl(body.proxyUrl);
            } catch (error) {
                return res.status(400).json({error: `代理配置无效：${error.message}`});
            }
        }
        const saved = await localConfig.save({
            topLoginDir: body.topLoginDir,
            adbPath: body.adbPath,
            proxyUrl
        });
        let userDataUpdated = false;
        if (saved.topLoginDir && saved.topLoginDir !== previousTopLoginDir) {
            userDataUpdated = await copyLatestToploginData();
            if (userDataUpdated) invalidateUserDataCaches();
        }
        res.json({...saved, userDataUpdated});
    } catch (error) {
        console.error('保存本地配置失败:', error);
        res.status(500).json({error: `保存本地配置失败：${error.message}`});
    }
});

router.post('/local-config/pick', async (req, res) => {
    try {
        const type = req.body && req.body.type;
        if (type !== 'directory' && type !== 'file') {
            return res.status(400).json({error: '无效的选择类型'});
        }
        const picked = await pathPicker.pickPath(type);
        res.json({path: picked});
    } catch (error) {
        const status = error && error.code === 'PICKER_BUSY' ? 409 : 500;
        res.status(status).json({error: error.message});
    }
});

function sendCaptureError(res, error) {
    const status = error && error.code === 'CONFIG_MISSING' ? 400 : 500;
    res.status(status).json({
        error: error.message,
        ...(error && error.code ? {code: error.code} : {})
    });
}

// 数据类接口允许浏览器重验证：内容未变时直接 304 复用本地副本，省掉整包重传
function allowRevalidation(res) {
    res.setHeader('Cache-Control', 'no-cache');
}

// 本地关卡名称缓存文件
const questCachePath = path.join(config.paths.dataDir, 'quest_name_cache.json');
let questNameCache = {};

// 载入缓存
async function loadQuestCache() {
    try {
        const content = await fsp.readFile(questCachePath, 'utf8');
        questNameCache = JSON.parse(content);
    } catch (err) {
        questNameCache = {};
    }
}

// 写入缓存
async function saveQuestCache() {
    try {
        await fsp.writeFile(questCachePath, JSON.stringify(questNameCache, null, 4), 'utf8');
    } catch (err) {
        console.error('Failed to save quest cache:', err);
    }
}

// 同一 qid 的并发请求共用一次外网查询
const questNameInFlight = new Map();
// 缓存条数上限：对象上的数字键按值升序排列，超限时淘汰最小的 1000 个（即最老的关卡）
const QUEST_NAME_CACHE_LIMIT = 5000;

function getQuestCacheKey(server, qid) {
    return server === 'CN' ? String(qid) : `${server}:${qid}`;
}

function fetchQuestNameOnce(qid, server = 'CN') {
    const key = `${server}:${qid}`;
    if (questNameInFlight.has(key)) return questNameInFlight.get(key);

    const task = fetchQuestNameFromApi(qid, server).finally(() => questNameInFlight.delete(key));
    questNameInFlight.set(key, task);
    return task;
}

function rememberQuestName(qid, name) {
    questNameCache[qid] = name;

    const keys = Object.keys(questNameCache);
    if (keys.length <= QUEST_NAME_CACHE_LIMIT) return;

    keys.sort((a, b) => Number(a) - Number(b))
        .slice(0, 1000)
        .forEach(key => delete questNameCache[key]);
}

function fetchQuestNameFromApi(qid, server = 'CN') {
    return new Promise((resolve, reject) => {
        const questPath = server === 'JP' ? `/nice/JP/quest/${qid}` : `${config.api.endpoints.questDetail}${qid}`;
        const url = `${config.api.baseUrl}${questPath}`;
        const {httpsAgent} = getHttpAgents();
        const req = https.get(url, {agent: httpsAgent}, (res) => {
            if (res.statusCode !== 200) {
                res.resume();
                return resolve(null);
            }
            let body = '';
            res.on('data', chunk => body += chunk);
            res.on('end', () => {
                try {
                    const parsed = JSON.parse(body);
                    resolve(parsed.name || null);
                } catch (err) {
                    resolve(null);
                }
            });
        });
        req.on('error', (err) => {
            reject(err);
        });
        req.setTimeout(3000, () => {
            req.destroy();
            resolve(null);
        });
    });
}

// --- 内存缓存机制 ---
let dataVersion = 0; // 新增：内存标记数据版本，每次修改标记时自增，确保 ETag 绝对发生变化，避开 304 缓存未更新问题

const MARKED_FRIENDSHIP_PATH = path.join(config.paths.dataDir, 'marked_friendship.json');

function resolveGameServer(value) {
    return String(value || '').trim().toUpperCase() === 'JP' ? 'JP' : 'CN';
}

// CN/JP 各持有一套 nice 从者/活动内存缓存；文件均为几十 MB，
// 每个服务器首次请求时才加载，避免启动时同时解析两套大文件。
const niceServerData = {
    CN: {
        servantsPath: path.join(config.paths.dataDir, 'nice_servants_full.json'),
        eventsPath: path.join(config.paths.dataDir, 'nice_events_full.json'),
        servantsMap: new Map(),
        eventsMap: new Map(),
        servantsMtime: 0,
        eventsMtime: 0,
        loading: null,
        limitTimeCampaignCache: new Map(),
        eventPartyBonusIndex: new Map()
    },
    JP: {
        servantsPath: path.join(config.paths.dataDir, 'nice_servants_jp_full.json'),
        eventsPath: path.join(config.paths.dataDir, 'nice_events_jp_full.json'),
        servantsMap: new Map(),
        eventsMap: new Map(),
        servantsMtime: 0,
        eventsMtime: 0,
        loading: null,
        limitTimeCampaignCache: new Map(),
        eventPartyBonusIndex: new Map()
    }
};

function getNiceState(server) {
    return niceServerData[resolveGameServer(server)];
}

function loadNiceDataIfNeeded(server = 'CN') {
    const state = getNiceState(server);
    if (!state.loading) {
        state.loading = readNiceDataIntoMemory(server).finally(() => {
            state.loading = null;
        });
    }
    return state.loading;
}

function buildEventPartyBonusIndex(servantsMap) {
    const index = new Map();
    for (const [svtId, servant] of servantsMap) {
        for (const ep of servant.extraPassive || []) {
            const eventIds = [];
            if (ep.eventId) eventIds.push(Number(ep.eventId));
            if (ep.script && ep.script.otherValidEventId) eventIds.push(Number(ep.script.otherValidEventId));
            if (Array.isArray(ep.extraPassive)) {
                for (const sub of ep.extraPassive) if (sub.eventId) eventIds.push(Number(sub.eventId));
            }
            if (eventIds.length === 0) continue;

            for (const fn of ep.functions || []) {
                if (fn.funcType !== 'servantFriendshipUp' || fn.funcTargetType !== 'ptFull') continue;
                const rateCount = fn.svals && fn.svals[0] ? Number(fn.svals[0].RateCount) || 0 : 0;
                if (rateCount <= 0) continue;

                for (const eventId of eventIds) {
                    if (!index.has(eventId)) index.set(eventId, []);
                    index.get(eventId).push({svtId: Number(svtId), value: rateCount / 10});
                }
            }
        }
    }
    return index;
}

async function readNiceDataIntoMemory(server = 'CN') {
    const state = getNiceState(server);
    const [sMtime, eMtime] = await Promise.all([
        getFileMtime(state.servantsPath),
        getFileMtime(state.eventsPath)
    ]);

    if (sMtime !== state.servantsMtime && sMtime > 0) {
        console.log(`API: 🔄 正在加载/重载 ${path.basename(state.servantsPath)} 进入内存...`);
        try {
            const data = JSON.parse(await fsp.readFile(state.servantsPath, 'utf8'));
            const newMap = new Map();
            for (const s of data) {
                newMap.set(s.id.toString(), s);
            }
            state.servantsMap = newMap;
            state.servantsMtime = sMtime;
            state.limitTimeCampaignCache.clear();
            state.eventPartyBonusIndex = buildEventPartyBonusIndex(newMap);
            console.log(`API: ✅ ${path.basename(state.servantsPath)} 加载成功，共 ${state.servantsMap.size} 个从者（${state.eventPartyBonusIndex.size} 个活动含全队加成）`);
        } catch (err) {
            console.error(`加载 ${path.basename(state.servantsPath)} 失败:`, err);
        }
    }

    if (eMtime !== state.eventsMtime && eMtime > 0) {
        console.log(`API: 🔄 正在加载/重载 ${path.basename(state.eventsPath)} 进入内存...`);
        try {
            const data = JSON.parse(await fsp.readFile(state.eventsPath, 'utf8'));
            const newMap = new Map();
            for (const e of data) {
                newMap.set(e.id.toString(), e);
            }
            state.eventsMap = newMap;
            state.eventsMtime = eMtime;
            console.log(`API: ✅ ${path.basename(state.eventsPath)} 加载成功，共 ${state.eventsMap.size} 个活动`);
        } catch (err) {
            console.error(`加载 ${path.basename(state.eventsPath)} 失败:`, err);
        }
    }
}

/**
 * 限时活动没有常规 campaigns 时，从从者 extraPassive 中扫描本活动关联的羁绊加成，
 * 结果按「加成比例」聚合成 campaign 结构。
 * @param {string} eventId
 * @returns {Array<{target:string, targetIds:number[], value:number}>}
 */
function scanLimitTimeCampaigns(eventId, server = 'CN') {
    const state = getNiceState(server);
    const numericEventId = Number(eventId);
    const matchingCampaigns = [];

    for (const [svtId, servant] of state.servantsMap.entries()) {
        const extraPassives = servant.extraPassive || [];
        for (const ep of extraPassives) {
            const isEventMatch = ep.eventId === numericEventId ||
                (ep.script && ep.script.otherValidEventId === numericEventId) ||
                (Array.isArray(ep.extraPassive) && ep.extraPassive.some(sub => sub.eventId === numericEventId));

            if (!isEventMatch) continue;

            const friendshipFunc = ep.functions ? ep.functions.find(f => f.funcType === 'servantFriendshipUp') : null;
            if (!friendshipFunc || !friendshipFunc.svals || friendshipFunc.svals.length === 0) continue;
            // 全队型加成由 partyBonus 单独处理，这里只聚合自身型
            if (friendshipFunc.funcTargetType === 'ptFull') continue;

            const ratePercent = friendshipFunc.svals[0].RateCount / 10; // 200 => 20
            let camp = matchingCampaigns.find(c => c.value === ratePercent);
            if (!camp) {
                camp = {target: 'questFriendship', targetIds: [], value: ratePercent};
                matchingCampaigns.push(camp);
            }
            camp.targetIds.push(Number(svtId));
        }
    }

    return matchingCampaigns;
}

let servantsCache = {
    data: null,
    mtimeSum: 0 // 关联文件的最后修改时间总和
};

let userCache = {
    data: null,
    mtime: 0
};
// 概念礼装图鉴持有信息缓存（随 toplogin.json 修改时间失效）
let equipOwnershipCache = {mtime: -1, map: new Map(), hash: ''};
let equipServantNameCache = {key: '', map: new Map()};

// 用户数据（toplogin.json）被替换后，强制下一次请求重新解析
function invalidateUserDataCaches() {
    servantsCache.data = null;
    jpServantsCache.data = null;
    coinCache.CN.data = null;
    coinCache.CN.mtimeSum = 0;
    coinCache.JP.data = null;
    coinCache.JP.mtimeSum = 0;
    userCache.data = null;
    userCache.mtime = 0;
    equipOwnershipCache = {mtime: -1, map: new Map(), hash: ''};
    dataVersion++;
}

/**
 * 并发构建去重：几十 MB 的文件解析耗时以秒计，这期间内存缓存还是空的，
 * 同时到达的请求会各自把同一份数据重复解析进内存；用这个工具让后来者等第一个构建的结果
 */
function claimBuild(build) {
    if (build.task) return false;
    let resolve;
    build.task = new Promise((r) => { resolve = r; });
    build.resolve = resolve;
    return true;
}

function releaseBuild(build) {
    if (!build.task) return;
    const resolve = build.resolve;
    build.task = null;
    build.resolve = null;
    resolve();
}

const servantsBuild = {task: null, resolve: null};
const userBuild = {task: null, resolve: null};

// 辅助函数：获取文件的最后修改时间（如果不存则返回 0）
async function getFileMtime(filePath) {
    try {
        const stats = await fsp.stat(filePath);
        return stats.mtimeMs;
    } catch (err) {
        return 0;
    }
}

const crypto = require('crypto');

async function getCurrentServantsMtimeSum() {
    const consolidatedPath = path.join(config.paths.dataDir, 'consolidated_servants.json');
    const topPath = path.join(config.paths.dataDir, 'toplogin.json');
    const markedPath = path.join(config.paths.dataDir, 'marked_friendship.json');
    
    const [consolidatedMtime, topMtime, markedMtime] = await Promise.all([
        getFileMtime(consolidatedPath),
        getFileMtime(topPath),
        getFileMtime(markedPath)
    ]);
    
    return consolidatedMtime + topMtime + markedMtime;
}

const JP_CONSOLIDATED_PATH = path.join(config.paths.dataDir, 'consolidated_servants_jp.json');
const CN_BASIC_SERVANT_PATH = path.join(config.paths.dataDir, 'basic_servant.json');
const JP_BASIC_SERVANT_PATH = path.join(config.paths.dataDir, 'basic_servant_jp.json');
const TOPLOGIN_PATH = path.join(config.paths.dataDir, 'toplogin.json');
let jpServantsCache = {
    data: null,
    mtimeSum: 0
};
const jpServantsBuild = {task: null, resolve: null};

async function getJpServantsMtimeSum() {
    const [jpMtime, cnBasicMtime, topMtime, markedMtime] = await Promise.all([
        getFileMtime(JP_CONSOLIDATED_PATH),
        getFileMtime(CN_BASIC_SERVANT_PATH),
        getFileMtime(TOPLOGIN_PATH),
        getFileMtime(MARKED_FRIENDSHIP_PATH)
    ]);
    return jpMtime + cnBasicMtime + topMtime + markedMtime;
}

const REVIVAL_SHOPS_PATH = path.join(config.paths.dataDir, 'revival_shops.json');
const REVIVAL_SHOPS_JP_PATH = path.join(config.paths.dataDir, 'revival_shops_jp.json');
const coinCache = {
    CN: {data: null, mtimeSum: 0},
    JP: {data: null, mtimeSum: 0}
};

async function getCoinMtimeSum(server) {
    const consolidatedPath = server === 'JP'
        ? JP_CONSOLIDATED_PATH
        : path.join(config.paths.dataDir, 'consolidated_servants.json');
    const shopPath = server === 'JP' ? REVIVAL_SHOPS_JP_PATH : REVIVAL_SHOPS_PATH;
    const [consolidatedMtime, topMtime, shopMtime] = await Promise.all([
        getFileMtime(consolidatedPath),
        getFileMtime(TOPLOGIN_PATH),
        getFileMtime(shopPath)
    ]);
    return consolidatedMtime + topMtime + shopMtime;
}

// toplogin.json 单次 JSON.parse（9MB 约 45ms）：旧的 6 路 JSONStream 并行扫描要 ~3.5s，
// 且这里本来就需要同一次读取里的多个数组，一次解析反而更快更简单。
// 返回 {collectionMap, grandSet, profileMap}；文件不存在时三个都是空的。
// servantMeta 为 svtId → 从者基础数据的映射，用于计算等级上限。
async function readUserServantOverlay(servantMeta) {
    const collectionMap = new Map();
    const grandSet = new Set();
    let profileMap = new Map();
    const hasToplogin = await getFileMtime(TOPLOGIN_PATH) > 0;
    if (hasToplogin) {
        const text = await fsp.readFile(TOPLOGIN_PATH, 'utf8');
        const replaced = JSON.parse(text)?.cache?.replaced || {};
        for (const item of replaced.userSvtCollection || []) {
            collectionMap.set(String(item.svtId), {
                friendship: Number(item.friendship) || 0,
                friendshipRank: Number(item.friendshipRank) || 0,
                friendshipExceedCount: Number(item.friendshipExceedCount) || 0,
                status: String(item.status || '0')
            });
        }
        for (const item of replaced.userSvtGrand || []) {
            if (item.grandSvt === 1 || item.grandSvt === '1') {
                grandSet.add(String(item.svtId));
            }
        }
        profileMap = buildServantProfiles(replaced, servantMeta);
    }
    return {collectionMap, grandSet, profileMap};
}

function hashEquipOwnership(map) {
    const hash = crypto.createHash('md5');
    for (const [id, entry] of map) {
        hash.update(String(id));
        hash.update('\0');
        hash.update(JSON.stringify(entry));
        hash.update('\0');
    }
    return hash.digest('hex');
}

// 概念礼装持有信息：背包 userSvt + 灵基保管室 userSvtStorage 的实例，以及图鉴合集状态。
// 文件不存在或解析失败时返回空 Map（页面全部按未拥有显示）。
async function readEquipOwnership() {
    const mtime = await getFileMtime(TOPLOGIN_PATH);
    if (equipOwnershipCache.mtime === mtime) return equipOwnershipCache;
    let map = new Map();
    if (mtime > 0) {
        try {
            const text = await fsp.readFile(TOPLOGIN_PATH, 'utf8');
            const replaced = JSON.parse(text)?.cache?.replaced || {};
            map = buildEquipOwnership(replaced);
        } catch (err) {
            console.error('读取礼装持有数据失败:', err.message);
        }
    }
    equipOwnershipCache = {mtime, map, hash: hashEquipOwnership(map)};
    return equipOwnershipCache;
}

// 礼装效果里的 [servantName 800100] 占位符按从者 ID 解析：
// 优先用国服译名，国服没有该从者时退回日服名称；随两份基础从者数据修改时间失效。
async function readEquipServantNames() {
    const [cnMtime, jpMtime] = await Promise.all([
        getFileMtime(CN_BASIC_SERVANT_PATH),
        getFileMtime(JP_BASIC_SERVANT_PATH)
    ]);
    const key = `${cnMtime}|${jpMtime}`;
    if (equipServantNameCache.key === key) return equipServantNameCache;

    const readBasicList = async filePath => {
        try {
            const list = JSON.parse(await fsp.readFile(filePath, 'utf8'));
            return Array.isArray(list) ? list : [];
        } catch (err) {
            return [];
        }
    };
    const [cnList, jpList] = await Promise.all([
        readBasicList(CN_BASIC_SERVANT_PATH),
        readBasicList(JP_BASIC_SERVANT_PATH)
    ]);
    const map = new Map();
    for (const [list, overwrite] of [[jpList, false], [cnList, true]]) {
        for (const servant of list) {
            const id = String(servant && servant.id || '');
            if (!id) continue;
            const name = String(servant && (servant.name || servant.originalName) || '').trim();
            if (!name) continue;
            if (!overwrite && map.has(id)) continue;
            map.set(id, name);
        }
    }
    equipServantNameCache = {key, map};
    return equipServantNameCache;
}

// 日服从者：使用 JP 独立 consolidated 数据，名称优先映射到国服译名；
// 国服账号的持有/牵绊/冠位仅对同 id 从者复用，日服独占从者没有账号数据，按未拥有处理。
function isAheadOfGame(mark, rank, points) {
    return mark && (Number(mark.friendshipRank) > rank ||
        (Number(mark.friendshipRank) === rank && Number(mark.friendship) > points));
}

async function handleJpServants(req, res) {
    let claimed = false;
    try {
        const currentMtimeSum = await getJpServantsMtimeSum();
        if (currentMtimeSum <= 0) {
            return res.status(404).json({error: '日服从者基础数据尚未准备好，请等待服务器完成 JP 数据更新'});
        }
        const eTag = crypto.createHash('md5').update(`JP-${currentMtimeSum}-${dataVersion}`).digest('hex');
        res.setHeader('ETag', eTag);
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        if (req.headers['if-none-match'] === eTag) {
            console.log('API: ⚡ JP 从者数据未修改，返回 304 Not Modified');
            return res.status(304).end();
        }
        if (jpServantsCache.data && jpServantsCache.mtimeSum === currentMtimeSum) {
            console.log('API: ⚡ 从内存缓存高速返回 JP 从者数据');
            return res.json(jpServantsCache.data);
        }
        claimed = claimBuild(jpServantsBuild);
        if (!claimed) {
            await jpServantsBuild.task;
            if (jpServantsCache.data && jpServantsCache.mtimeSum === currentMtimeSum) {
                console.log('API: ⚡ 从内存缓存高速返回 JP 从者数据');
                return res.json(jpServantsCache.data);
            }
            claimed = claimBuild(jpServantsBuild);
        }

        console.log('API: 🔄 重新读取并构建 JP 从者数据缓存...');
        const [jpParsed, basicCnData] = await Promise.all([
            readConsolidatedServantsFile(JP_CONSOLIDATED_PATH, 'JP'),
            fsp.readFile(CN_BASIC_SERVANT_PATH, 'utf8').then(JSON.parse).catch(() => [])
        ]);
        const jpData = jpParsed.servants;
        const jpServantMeta = new Map((jpData || []).map(servant => [String(servant.id), servant]));
        const overlay = await readUserServantOverlay(jpServantMeta);
        const cnNameMap = new Map((basicCnData || []).map(servant => [String(servant.id), servant.name]));
        const markedData = await readMarkedData();
        const finalServantsData = (jpData || []).map(servant => {
            const id = String(servant.id);
            const user = overlay.collectionMap.get(id);
            let friendshipRank = Number(user?.friendshipRank || 0);
            let friendship = Number(user?.friendship || 0);
            let isMarkedUpgrade = false;
            const markedInfo = markedData[id];
            if (isAheadOfGame(markedInfo, friendshipRank, friendship)) {
                friendshipRank = Number(markedInfo.friendshipRank);
                friendship = Number(markedInfo.friendship || 0);
                isMarkedUpgrade = true;
            }
            return {
                ...servant,
                name: cnNameMap.get(id) || servant.name,
                friendship,
                friendshipRank,
                friendshipExceedCount: Math.max(Number(user?.friendshipExceedCount || 0), markedInfo?.friendshipExceedCount || 0),
                // 同 id 从者沿用国服账号的持有状态；日服独占从者没有账号数据，按未拥有处理
                status: String(user?.status || '0'),
                isGrandSvt: overlay.grandSet.has(id),
                isMarkedUpgrade,
                isMarkedExceed: Number(markedInfo?.friendshipExceedCount || 0) > Number(user?.friendshipExceedCount || 0),
                // 从者等级/宝具/主动技能/追加技能（国服账号数据，日服独占从者为 null）
                profile: overlay.profileMap.get(id) || null
            };
        });

        jpServantsCache = {data: finalServantsData, mtimeSum: currentMtimeSum};
        res.json(finalServantsData);
    } catch (error) {
        console.error('读取 JP 从者数据时出错:', error);
        res.status(500).json({error: '无法获取日服从者数据'});
    } finally {
        if (claimed) releaseBuild(jpServantsBuild);
    }
}
// ------------------

// API 路由 - 提供从者数据
router.get('/servants', async (req, res) => {
    if (resolveGameServer(req.query.server) === 'JP') {
        return handleJpServants(req, res);
    }
    let claimed = false;
    try {
        const currentMtimeSum = await getCurrentServantsMtimeSum();
        
        // 生成 ETag (基于修改时间总和和内存版本号的哈希)
        const eTag = crypto.createHash('md5').update(`${currentMtimeSum}-${dataVersion}`).digest('hex');
        
        // 设置缓存相关的响应头
        res.setHeader('ETag', eTag);
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');

        // 检查客户端请求 of ETag，如果匹配则返回 304 Not Modified
        if (req.headers['if-none-match'] === eTag) {
            console.log('API: ⚡ 客户端端数据未修改，返回 304 Not Modified');
            return res.status(304).end();
        }

        // 如果服务器内存缓存有效（即使 ETag 没命中，比如服务器重启或不同客户端），直接返回内存数据
        if (servantsCache.data && servantsCache.mtimeSum === currentMtimeSum && currentMtimeSum > 0) {
            console.log('API: ⚡ 从内存缓存高速返回从者数据');
            return res.json(servantsCache.data);
        }

        // 没抢到构建权的请求等上一次构建完成后直接共用结果，不重复解析
        claimed = claimBuild(servantsBuild);
        if (!claimed) {
            await servantsBuild.task;
            if (servantsCache.data && servantsCache.mtimeSum === currentMtimeSum && currentMtimeSum > 0) {
                console.log('API: ⚡ 从内存缓存高速返回从者数据');
                return res.json(servantsCache.data);
            }
            // 上一轮构建没产出可用数据，重新抢占构建权后自己再构建一次
            claimed = claimBuild(servantsBuild);
        }

        console.log('API: 🔄 重新读取并构建从者数据缓存...');

        // 1. 读取预先合并好的基础从者数据 (包含基础数据, 额外特性, bondGrowth)
        const consolidatedDataPath = path.join(config.paths.dataDir, 'consolidated_servants.json');
        let consolidatedServants = [];
        try {
            const parsed = await readConsolidatedServantsFile(consolidatedDataPath, 'CN');
            consolidatedServants = parsed.servants;
        } catch (err) {
            console.error('无法读取 consolidated_servants.json:', err.message);
            return res.status(500).json({error: '从者基础数据未准备好，请检查服务器启动状态'});
        }

        // 2. 从 toplogin 数据中提取用户从者数据（持有/牵绊/冠位）与个体档案（等级/宝具/技能）
        const servantMetaMap = new Map(consolidatedServants.map(servant => [String(servant.id), servant]));
        const overlay = await readUserServantOverlay(servantMetaMap);
        const userSvtCollectionMap = overlay.collectionMap;
        const grandSvtSet = overlay.grandSet;

        const markedData = await readMarkedData();
        // 只记录本轮判定为过期的 id：写回时按 id 删除，避免整文件覆盖掉期间新增的标记
        const staleMarkedIds = [];

        // 3. 构建最终的返回数据
        const finalServantsData = consolidatedServants.map(servant => {
            const userSvtCollection = userSvtCollectionMap.get(servant.id.toString());
            let friendship = Number(userSvtCollection?.friendship || 0);
            let friendshipRank = Number(userSvtCollection?.friendshipRank || 0);
            let isMarkedUpgrade = false;

            const markedInfo = markedData[servant.id.toString()];
            if (markedInfo) {
                if (isAheadOfGame(markedInfo, friendshipRank, friendship)) {
                    friendshipRank = markedInfo.friendshipRank;
                    friendship = markedInfo.friendship;
                    isMarkedUpgrade = true;
                } else if (!(markedInfo.friendshipExceedCount > Number(userSvtCollection?.friendshipExceedCount || 0))) {
                    // 游戏数据已追平本地进度和开放上限。
                    staleMarkedIds.push(servant.id.toString());
                }
            }

            return {
                ...servant,
                friendship: friendship,
                friendshipRank: friendshipRank,
                friendshipExceedCount: Math.max(Number(userSvtCollection?.friendshipExceedCount || 0), markedInfo?.friendshipExceedCount || 0),
                status: String(userSvtCollection?.status || '0'),
                isGrandSvt: grandSvtSet.has(servant.id.toString()),
                isMarkedUpgrade: isMarkedUpgrade,
                isMarkedExceed: Number(markedInfo?.friendshipExceedCount || 0) > Number(userSvtCollection?.friendshipExceedCount || 0),
                // 从者等级/宝具/主动技能/追加技能
                profile: overlay.profileMap.get(servant.id.toString()) || null
                // bondGrowth 和 traitAdd 等已经在 consolidated_servants.json 中了
            };
        });

        // 标记自清洗：与 POST/DELETE 共用同一把写锁，并且只删本轮确认过期的 id，
        // 不整文件覆盖，避免把期间用户新加的标记一起抹掉
        if (staleMarkedIds.length > 0) {
            try {
                await withMarkWriteLock(async () => {
                    const latestMarkedData = await readMarkedData();
                    let removed = false;
                    for (const id of staleMarkedIds) {
                        if (latestMarkedData[id]?.friendship === markedData[id].friendship &&
                            latestMarkedData[id]?.friendshipRank === markedData[id].friendshipRank &&
                            latestMarkedData[id]?.friendshipExceedCount === markedData[id].friendshipExceedCount) {
                            delete latestMarkedData[id];
                            removed = true;
                        }
                    }
                    if (removed) await writeMarkedData(latestMarkedData);
                });
            } catch (err) {
                console.error('自清洗标记牵绊数据保存失败:', err);
            }
        }

        // 4. 更新内存缓存
        servantsCache = {
            data: finalServantsData,
            mtimeSum: currentMtimeSum
        };

        res.json(finalServantsData);
    } catch (error) {
        console.error('读取从者数据时出错:', error);
        res.status(500).json({error: '无法获取从者数据'});
    } finally {
        // 无论构建成功还是失败，都要通知等在这儿的并发请求
        if (claimed) releaseBuild(servantsBuild);
    }
});

// API 路由 - 从者币规则与用户从者币数据（供后续从者币页面/规划使用）
// 注意：本接口故意不读取 marked_friendship.json。标记升满 / 按场次增加羁绊 / 羁绊突破只是
// 图鉴与组队规划用的本地进度模拟；从者币的满绊新增必须按游戏内实际羁绊等级计算，否则标记后
// 尚未实际获得的羁绊币会被排除在“满绊新增”之外，导致可用从者币总缺口被高估。
router.get('/servant-coins', async (req, res) => {
    const server = resolveGameServer(req.query.server);
    try {
        const currentMtimeSum = await getCoinMtimeSum(server);
        if (currentMtimeSum <= 0) {
            return res.status(404).json({error: '从者币数据尚未准备好'});
        }

        const cache = coinCache[server];
        if (cache.data && cache.mtimeSum === currentMtimeSum) {
            return res.json(cache.data);
        }

        const consolidatedPath = server === 'JP'
            ? JP_CONSOLIDATED_PATH
            : path.join(config.paths.dataDir, 'consolidated_servants.json');
        const shopPath = server === 'JP' ? REVIVAL_SHOPS_JP_PATH : REVIVAL_SHOPS_PATH;
        const [parsed, shops] = await Promise.all([
            readConsolidatedServantsFile(consolidatedPath, server),
            fsp.readFile(shopPath, 'utf8').then(JSON.parse).catch(() => [])
        ]);

        let replaced = {};
        try {
            const text = await fsp.readFile(TOPLOGIN_PATH, 'utf8');
            replaced = JSON.parse(text)?.cache?.replaced || {};
        } catch (err) {
            // 尚未导入用户数据时仍返回规则与商店主数据
        }

        const data = buildCoinState({
            replaced,
            servants: parsed.servants,
            revivalShops: Array.isArray(shops) ? shops : []
        });
        cache.data = data;
        cache.mtimeSum = currentMtimeSum;
        res.json(data);
    } catch (error) {
        console.error('读取从者币数据时出错:', error);
        res.status(500).json({error: '无法获取从者币数据'});
    }
});

// API 路由 - 提供御主（用户）基础数据
router.get('/user', async (req, res) => {
    let claimed = false;
    try {
        allowRevalidation(res);
        const toploginDataPath = path.join(config.paths.dataDir, 'toplogin.json');
        const currentMtime = await getFileMtime(toploginDataPath);
        if (!currentMtime) {
            // 干净机器首次启动时 topLogin 尚未导入/抓包；返回 null 表示没有账号数据（不要创建流读不存在的文件，
            // 那样会触发未处理的 error 事件导致进程退出）
            return res.json(null);
        }
        
        // 如果缓存有效，直接返回内存数据
        if (userCache.data && userCache.mtime === currentMtime && currentMtime > 0) {
            console.log('API: ⚡ 从内存缓存高速返回用户数据');
            return res.json(userCache.data);
        }

        claimed = claimBuild(userBuild);
        if (!claimed) {
            await userBuild.task;
            if (userCache.data && userCache.mtime === currentMtime && currentMtime > 0) {
                console.log('API: ⚡ 从内存缓存高速返回用户数据');
                return res.json(userCache.data);
            }
            claimed = claimBuild(userBuild);
        }

        console.log('API: 🔄 重新读取并构建用户缓存...');

        // 读取 toplogin.json 文件
        const stream = fs.createReadStream(toploginDataPath, {encoding: 'utf8'});

        // 使用 JSONStream 流式解析大 JSON 文件，从 /cache/replaced/userGame/0/ 路径获取数据
        const parser = JSONStream.parse([
            'cache',
            'replaced',
            'userGame',
            '0' // 获取第一个用户数据
        ]);

        let userData = null;

        parser.on('data', function (item) {
            // 存储用户游戏数据
            userData = item;
        });

        // 等待解析完成
        await new Promise((resolve, reject) => {
            parser.on('end', resolve);
            parser.on('error', reject);
            stream.on('error', reject);
            stream.pipe(parser);
        });

        if (!userData) {
            return res.status(404).json({error: '未找到用户数据'});
        }

        // 提取用户基础信息
        const userInfo = {
            userId: userData.userId || null,
            name: userData.name || '未命名',
            biliUid: Number(userData.appuid) || null,        // Bilibili UID（转为数字）
            biliName: userData.appname || null,
            lv: Number(userData.lv) || 0,                    // 等级（转为数字）
            costMax: Number(userData.costMax) || 0,          // Cost 上限（转为数字）
            last_ac_time: Number(userData.last_ac_time) || null,  // 最后访问时间（转为数字）
        };

        // 更新缓存
        userCache = {
            data: userInfo,
            mtime: currentMtime
        };

        res.json(userInfo);
    } catch (error) {
        console.error('读取用户数据时出错:', error);
        res.status(500).json({error: '无法获取用户数据'});
    } finally {
        if (claimed) releaseBuild(userBuild);
    }
});

// ==================== 标记牵绊写入 ====================
// 「读文件 → 改内存 → 整文件覆盖写」在并发请求下会互相覆盖（后写者用旧快照），
// 这里用进程内队列把读改写串行化；本项目单进程部署，不需要文件锁
let markWriteQueue = Promise.resolve();

function withMarkWriteLock(task) {
    const run = markWriteQueue.then(task, task);
    // 某次失败不能让队列断掉，后续请求仍然要排队执行
    markWriteQueue = run.then(() => {}, () => {});
    return run;
}

const SVT_ID_PATTERN = /^\d{1,9}$/;
const MAX_FRIENDSHIP_RANK = 99;
const MAX_FRIENDSHIP_VALUE = 2000000000;

/**
 * 校验标记入参。非法时返回 { error }，合法时返回归一化后的字段。
 * 只接受整数：前端传的是 Number，字符串数字属于调用方 bug，不做隐式转换。
 * @param {Object} body
 * @returns {{svtId:string, friendshipRank:number, friendship:number}|{error:string}}
 */
function parseMarkPayload(body) {
    const {svtId, friendshipRank, friendship} = body || {};

    if (!SVT_ID_PATTERN.test(String(svtId))) {
        return {error: 'svtId 必须是 1-9 位数字'};
    }
    if (!Number.isInteger(friendshipRank) || friendshipRank < 1 || friendshipRank > MAX_FRIENDSHIP_RANK) {
        return {error: `friendshipRank 必须是 1-${MAX_FRIENDSHIP_RANK} 的整数`};
    }
    if (!Number.isInteger(friendship) || friendship < 0 || friendship > MAX_FRIENDSHIP_VALUE) {
        return {error: `friendship 必须是 0-${MAX_FRIENDSHIP_VALUE} 的整数`};
    }

    return {svtId: String(svtId), friendshipRank, friendship};
}

// 读失败按空对象处理：文件不存在是正常状态
async function readMarkedData() {
    try {
        const parsed = JSON.parse(await fsp.readFile(MARKED_FRIENDSHIP_PATH, 'utf8'));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (err) {
        return {};
    }
}

async function writeMarkedData(markedData) {
    const tmp = `${MARKED_FRIENDSHIP_PATH}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(markedData, null, 4), 'utf8');
    await fsp.rename(tmp, MARKED_FRIENDSHIP_PATH);
}

function membershipMismatch(growth, rank, points) {
    return rank < 0 || rank > growth.length || (rank > 0 && points < growth[rank - 1]) ||
        (rank < growth.length && points >= growth[rank]);
}

async function currentBondData(server) {
    const jp = server === 'JP';
    const cache = jp ? jpServantsCache : servantsCache;
    const stamp = await (jp ? getJpServantsMtimeSum() : getCurrentServantsMtimeSum());
    return stamp === cache.mtimeSum ? cache.data : null;
}

// 玛修的突破次数从剧情开放的 5 绊起算，其余从者从 10 绊起算。
function openRank(svt) {
    return (String(svt.id) === '800100' ? 5 : 10) + svt.friendshipExceedCount;
}

router.post('/open-bond-level', async (req, res) => {
    const {server, svtId, rank} = req.body || {};
    if (!SVT_ID_PATTERN.test(String(svtId)) || !Number.isInteger(rank) || rank < 10 || rank >= 15) {
        return res.status(400).json({error: '仅支持已满的 10～14 绊从者'});
    }
    try {
        await withMarkWriteLock(async () => {
            const data = await currentBondData(server);
            const svt = data?.find(s => String(s.id) === String(svtId));
            if (!svt || svt.status !== '2' || svt.friendshipRank !== rank || openRank(svt) !== rank || !svt.bondGrowth?.[rank]) {
                return res.status(409).json({error: '当前无法突破，请刷新图鉴确认羁绊上限'});
            }
            const marks = await readMarkedData();
            marks[svtId] = {...marks[svtId], friendshipExceedCount: svt.friendshipExceedCount + 1};
            await writeMarkedData(marks);
            servantsCache.data = jpServantsCache.data = null;
            dataVersion++;
            res.json({success: true});
        });
    } catch (error) {
        console.error('保存羁绊突破失败', error);
        res.status(500).json({error: '无法保存羁绊突破'});
    }
});

// 整队统一提交；旧页面或重复提交不得覆盖其他窗口刚刚记录的进度。
router.post('/team-friendship', async (req, res) => {
    const {server, updates} = req.body || {};
    if (!Array.isArray(updates) || !updates.length || updates.length > 6 ||
        new Set(updates.map(row => String(row?.svtId))).size !== updates.length) {
        return res.status(400).json({error: '队伍数据无效或从者重复'});
    }
    try {
        await withMarkWriteLock(async () => {
            const data = await currentBondData(server);
            if (!data) {
                return res.status(409).json({error: '本地数据已更新，请刷新页面后重新计算'});
            }
            const marks = await readMarkedData();
            for (const row of updates) {
                const svt = data.find(s => String(s.id) === String(row?.svtId));
                if (!svt || svt.status !== '2' || svt.friendship !== row.before || svt.friendshipRank !== row.beforeRank) {
                    return res.status(409).json({error: '从者进度已变化，请刷新页面后重新计算'});
                }
                const {friendship, friendshipRank} = row;
                const growth = svt.bondGrowth;
                if (!Number.isInteger(friendship) || friendship <= svt.friendship || !growth?.length ||
                    friendship > growth[Math.min(openRank(svt), growth.length) - 1] ||
                    !Number.isInteger(friendshipRank) || membershipMismatch(growth, friendshipRank, friendship)) {
                    return res.status(400).json({error: '羁绊点数与等级不符'});
                }
                marks[svt.id] = {...marks[svt.id], friendship, friendshipRank};
            }
            await writeMarkedData(marks);
            servantsCache.data = jpServantsCache.data = null;
            dataVersion++;
            res.json({success: true});
        });
    } catch (error) {
        console.error('保存队伍羁绊失败', error);
        res.status(500).json({error: '无法保存队伍羁绊'});
    }
});

// API 路由 - 写入从者标记升级数据
router.post('/mark-friendship', async (req, res) => {
    try {
        const payload = parseMarkPayload(req.body);
        if (payload.error) {
            return res.status(400).json({ error: payload.error });
        }

        await withMarkWriteLock(async () => {
            const markedData = await readMarkedData();
            markedData[payload.svtId] = {
                ...markedData[payload.svtId],
                friendshipRank: payload.friendshipRank,
                friendship: payload.friendship
            };
            await writeMarkedData(markedData);
        });
        
        // 强制失效从者数据缓存，确保下一次 GET 重新计算
        servantsCache.data = null;
        jpServantsCache.data = null;
        dataVersion++; // 自增版本号以更新 ETag

        res.json({ success: true });
    } catch (error) {
        console.error('保存标记牵绊数据出错:', error);
        res.status(500).json({ error: '无法保存标记数据' });
    }
});

// API 路由 - 撤销从者标记升级数据
router.delete('/mark-friendship', async (req, res) => {
    try {
        const svtId = String((req.body && req.body.svtId) ?? '');
        if (!SVT_ID_PATTERN.test(svtId)) {
            return res.status(400).json({ error: 'svtId 必须是 1-9 位数字' });
        }

        await withMarkWriteLock(async () => {
            const markedData = await readMarkedData();
            if (Object.prototype.hasOwnProperty.call(markedData, svtId)) {
                delete markedData[svtId];
                await writeMarkedData(markedData);
            }
        });

        // 强制失效从者数据缓存
        servantsCache.data = null;
        jpServantsCache.data = null;
        dataVersion++; // 自增版本号以更新 ETag

        res.json({ success: true });
    } catch (error) {
        console.error('撤销标记牵绊数据出错:', error);
        res.status(500).json({ error: '无法撤销标记数据' });
    }
});

// API 路由 - 获取当前正在进行的活动
router.get('/current-events', async (req, res) => {
    try {
        allowRevalidation(res);
        const server = resolveGameServer(req.query.server);
        const eventDataPath = path.join(config.paths.dataDir, `basic_event${server === 'JP' ? '_jp' : ''}.json`);
        
        // 检查文件是否存在
        try {
            await fsp.access(eventDataPath);
        } catch {
            return res.status(404).json({ error: '活动数据文件未准备好，请检查服务器启动状态' });
        }

        const data = await fsp.readFile(eventDataPath, 'utf8');
        const events = JSON.parse(data);
        
        const now = Math.floor(Date.now() / 1000);
        
        const filterRange = 10 * 24 * 60 * 60;
        // 过滤出当前时间前后10天范围内的有效活动
        const currentEvents = events.filter(event => {
            return event.startedAt <= now + filterRange && event.endedAt >= now - filterRange;
        });

        res.json(currentEvents);
    } catch (error) {
        console.error('获取当前活动时出错:', error);
        res.status(500).json({ error: '无法获取当前活动数据' });
    }
});

// API 路由 - 获取单活动详情
router.get('/event-detail/:id', async (req, res) => {
    try {
        allowRevalidation(res);
        const server = resolveGameServer(req.query.server);
        const niceState = getNiceState(server);
        const eventId = req.params.id;
        if (!/^\d+$/.test(eventId)) {
            return res.status(400).json({ error: '无效的活动 ID' });
        }

        // 确保全量大数据已载入内存 Map
        await loadNiceDataIfNeeded(server);

        // 1. 从内存的 niceEventsMap 中查找该活动
        const cachedEvent = niceState.eventsMap.get(eventId);
        if (!cachedEvent) {
            console.warn(`API: ⚠️ 内存中未找到活动 ${eventId} 详情`);
            return res.status(404).json({ error: `未找到活动 ${eventId} 详情` });
        }

        // 深度拷贝以防污染内存 Map 中的原始数据
        const data = JSON.parse(JSON.stringify(cachedEvent));

        // 2. 提取排除关卡 ID，并从活动的 quests 列表或全量内存中匹配出关卡名称，实现本地无网络请求拼装
        const exceptedQuestIds = [];
        if (data.campaignQuests && data.campaignQuests.length > 0) {
            data.campaignQuests.forEach(cq => {
                if (cq.isExcepted && cq.questId && cq.questId !== 0) {
                    exceptedQuestIds.push(cq.questId);
                }
            });
        }

        const exceptedQuestNames = {};
        if (exceptedQuestIds.length > 0) {
            // 确保已载入缓存
            if (Object.keys(questNameCache).length === 0) {
                await loadQuestCache();
            }

            // 首先建立当前活动的关卡名称映射字典
            const activityQuestMap = new Map();
            if (data.quests && Array.isArray(data.quests)) {
                data.quests.forEach(q => {
                    activityQuestMap.set(q.id.toString(), q.name);
                });
            }

            // 使用 Promise.all 并发获取关卡名
            let hasNewCache = false;
            await Promise.all(exceptedQuestIds.map(async qid => {
                const qidStr = qid.toString();
                // 1. 先尝试从活动本身查找
                let name = activityQuestMap.get(qidStr);
                if (name) {
                    exceptedQuestNames[qidStr] = name;
                    return;
                }
                
                // 2. 尝试从本地缓存中查找
                const questCacheKey = getQuestCacheKey(server, qidStr);
                if (questNameCache[questCacheKey]) {
                    exceptedQuestNames[qidStr] = questNameCache[questCacheKey];
                    return;
                }

                // 3. 尝试从在线 API 查找
                try {
                    name = await fetchQuestNameOnce(qidStr, server);
                    if (name) {
                        exceptedQuestNames[qidStr] = name;
                        rememberQuestName(questCacheKey, name);
                        hasNewCache = true;
                        return;
                    }
                } catch (err) {
                    console.warn(`Failed to fetch quest name for ${qidStr}:`, err.message);
                }

                // 4. 兜底策略
                exceptedQuestNames[qidStr] = `关卡 ${qidStr}`;
            }));

            if (hasNewCache) {
                await saveQuestCache();
            }
        }
        data.exceptedQuestNames = exceptedQuestNames;
        // 全队型活动加成（该从者入队时全队生效）
        data.partyBonus = niceState.eventPartyBonusIndex.get(Number(eventId)) || [];

        // 3. 限时活动 (eventQuest/warBoard) 的被动羁绊从者和比例扫描
        // 判断是否为限时活动类型
        const isLimitTimeEvent = data.type === 'eventQuest' || data.type === 'warBoard';
        const hasNoBondCampaign = !data.campaigns || data.campaigns.length === 0;

        if (isLimitTimeEvent && hasNoBondCampaign) {
            let matchingCampaigns = niceState.limitTimeCampaignCache.get(eventId);
            if (!matchingCampaigns) {
                matchingCampaigns = scanLimitTimeCampaigns(eventId, server);
                niceState.limitTimeCampaignCache.set(eventId, matchingCampaigns);
                if (matchingCampaigns.length > 0) {
                    const total = matchingCampaigns.reduce((acc, c) => acc + c.targetIds.length, 0);
                    console.log(`API: 🔍 成功从 Nice Servant 被动技能中为限时活动 ${eventId} 扫描到 ${total} 个加成从者`);
                }
            }

            if (matchingCampaigns.length > 0) {
                // 缓存数组不直接挂到响应上，避免调用方修改污染缓存
                data.campaigns = JSON.parse(JSON.stringify(matchingCampaigns));
            }
        }

        res.json(data);
    } catch (error) {
        console.error(`获取活动详情失败 (ID: ${req.params.id}):`, error);
        res.status(500).json({ error: `无法获取活动 ${req.params.id} 详情` });
    }
});

// API 路由 - 概念礼装图鉴全量目录（由 nice_equip 数据提取）
router.get('/ces', async (req, res) => {
    const server = resolveGameServer(req.query.server);
    try {
        const catalog = await ensureEquipCatalog();
        if (!catalog || !Array.isArray(catalog.ces)) {
            return res.status(404).json({error: '概念礼装图鉴数据尚未准备好，请等待礼装数据更新'});
        }

        const [ownershipState, catalogMtime, topMtime, servantNames, charaGraphIds] = await Promise.all([
            readEquipOwnership(),
            getFileMtime(EQUIP_CATALOG_PATH),
            getFileMtime(TOPLOGIN_PATH),
            readEquipServantNames(),
            listCachedCECharaGraphIds()
        ]);
        const ownership = ownershipState.map;
        const charaGraphHash = crypto.createHash('md5');
        for (const id of [...charaGraphIds].sort()) charaGraphHash.update(`${id}\0`);
        const charaGraphCacheKey = charaGraphHash.digest('hex');
        const eTag = crypto.createHash('md5')
            .update(`CES-${server}-${catalog.generatedAt || ''}-${catalogMtime}-${topMtime}-${ownershipState.hash}-${servantNames.key}-${charaGraphCacheKey}-${dataVersion}`)
            .digest('hex');
        res.setHeader('ETag', eTag);
        allowRevalidation(res);
        if (req.headers['if-none-match'] === eTag) {
            return res.status(304).end();
        }

        // 日服礼装优先复用国服译名；日服独占礼装保留日文名
        const cnNames = new Map();
        for (const ce of catalog.ces) {
            if (ce.server === 'CN') cnNames.set(String(ce.id), ce.name);
        }
        const ces = catalog.ces
            .filter(ce => ce.server === server)
            .map(ce => {
                const id = String(ce.id);
                const own = ownership.get(id);
                return {
                    ...ce,
                    name: server === 'JP' && cnNames.has(id) ? cnNames.get(id) : ce.name,
                    status: own ? own.status : '0',
                    ownedCount: own ? own.ownedCount : 0,
                    maxLimitCount: own ? own.maxLimitCount : 0,
                    level: own ? own.level : 0,
                    inventoryCount: own ? own.inventoryCount : 0,
                    storageCount: own ? own.storageCount : 0,
                    inventoryMaxLimitCount: own ? own.inventoryMaxLimitCount : 0,
                    storageMaxLimitCount: own ? own.storageMaxLimitCount : 0,
                    inventoryLevel: own ? own.inventoryLevel : 0,
                    storageLevel: own ? own.storageLevel : 0,
                    inventoryLimitBreakCounts: own ? own.inventoryLimitBreakCounts : [0, 0, 0, 0, 0],
                    storageLimitBreakCounts: own ? own.storageLimitBreakCounts : [0, 0, 0, 0, 0],
                    limitBreakCounts: own ? own.limitBreakCounts : [0, 0, 0, 0, 0],
                    charaGraphLocal: `/images/ces/cg_${id}.png`,
                    charaGraphCached: charaGraphIds.has(id),
                    effects: resolveCEEffectsServantNames(ce.effects, servantNames.map)
                };
            });

        res.json({
            selectedServer: server,
            generatedAt: catalog.generatedAt || null,
            counts: {
                cn: catalog.ces.filter(ce => ce.server === 'CN').length,
                jp: catalog.ces.filter(ce => ce.server === 'JP').length,
                selected: ces.length
            },
            ces
        });
    } catch (error) {
        console.error('读取概念礼装图鉴数据失败:', error);
        res.status(500).json({error: '无法读取概念礼装图鉴数据'});
    }
});

// 按需缓存概念礼装大图：详情页首次使用 Atlas 地址显示，同时调用本接口落盘，
// 下载完成后前端再切换到返回的本地地址；不参与全量数据更新的批量图片下载。
router.get('/ces/:id/chara-graph', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const id = String(req.params.id || '');
    if (!/^\d+$/.test(id)) {
        return res.status(400).json({error: '礼装 ID 无效'});
    }
    const server = resolveGameServer(req.query.server);
    try {
        const catalog = await ensureEquipCatalog();
        const ce = catalog && Array.isArray(catalog.ces)
            ? catalog.ces.find(item => item.server === server && String(item.id) === id)
            : null;
        if (!ce) {
            return res.status(404).json({error: '未找到概念礼装'});
        }
        if (!ce.charaGraph) {
            return res.status(404).json({error: '该礼装没有大图资源'});
        }
        const url = await cacheCECharaGraphImage(ce);
        if (!url) {
            return res.status(404).json({error: '该礼装没有大图资源'});
        }
        res.json({url});
    } catch (error) {
        console.error('缓存概念礼装大图失败:', error);
        res.status(500).json({error: '无法缓存概念礼装大图'});
    }
});

// API 路由 - 羁绊加成礼装目录（由 nice_equip 数据提取）
router.get('/bond-ces', async (req, res) => {
    try {
        const catalog = await ensureBondCECatalog();
        if (!catalog) {
            return res.status(404).json({error: '羁绊加成礼装目录尚未生成，请先更新全量概念礼装数据'});
        }
        allowRevalidation(res);
        const server = resolveGameServer(req.query.server);
        const cnNames = new Map((catalog.ces || [])
            .filter(ce => ce.server === 'CN')
            .map(ce => [String(ce.id), ce.name]));
        const cnTypesByIds = new Map((catalog.types || [])
            .filter(type => type.server === 'CN')
            .map(type => [(type.ids || []).map(String).sort().join(','), type]));
        const ces = (catalog.ces || [])
            .filter(ce => ce.server === server)
            .map(ce => ({
                ...ce,
                // 日服礼装优先复用国服译名；国服尚未实装/没有同 id 的才保留日文名
                name: server === 'JP' && cnNames.has(String(ce.id)) ? cnNames.get(String(ce.id)) : ce.name
            }));
        const types = (catalog.types || [])
            .filter(type => type.server === server)
            .map(type => {
                // 同一张卡在 CN/JP 可能因说明文本差异被解析成不同 traitKey（例如异星之神
                // CN 是星或恶，JP 被识别成恶且星）；按卡 id 集合统一回 CN 口径，避免重复/错配。
                const sameCapsule = server === 'JP'
                    ? cnTypesByIds.get((type.ids || []).map(String).sort().join(','))
                    : null;
                return {
                    ...type,
                    ...(sameCapsule ? {
                        traitKey: sameCapsule.traitKey,
                        traits: sameCapsule.traits,
                        matchMode: sameCapsule.matchMode,
                        rate: sameCapsule.rate,
                        kind: sameCapsule.kind,
                        direct: sameCapsule.direct,
                        cost: sameCapsule.cost
                    } : {}),
                    ...(sameCapsule && sameCapsule.servantIds ? {servantIds: sameCapsule.servantIds} : {}),
                    names: (type.ids || []).map((id, index) => (
                        server === 'JP' && cnNames.has(String(id))
                            ? cnNames.get(String(id))
                            : (type.names || [])[index] || ''
                    ))
                };
            });
        res.json({
            ...catalog,
            selectedServer: server,
            ces,
            types,
            counts: {
                ...catalog.counts,
                selected: ces.length
            }
        });
    } catch (error) {
        console.error('读取羁绊加成礼装目录失败:', error);
        res.status(500).json({error: '无法读取羁绊加成礼装目录'});
    }
});

// ==================== 用户数据导入 / 抓包 ====================

// 导入本地用户数据文件（JSON / 标准 base64 / URL 编码 base64 / gzip+base64），覆盖 data/toplogin.json
function decodeTopLoginContent(content) {
    const trimmed = content.trim();
    const candidates = [];
    // 部分导出工具会对 base64 再做一次 URL 编码（%2B / %2F / %3D），优先尝试解码版本
    if (/%[0-9A-Fa-f]{2}/.test(trimmed)) {
        candidates.push(trimmed.replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
    }
    candidates.push(trimmed);
    for (const candidate of candidates) {
        const text = candidate.trim();
        if (text.startsWith('{')) {
            try {
                JSON.parse(text);
                return text;
            } catch (err) {
                continue;
            }
        }
        let buffer;
        try {
            buffer = Buffer.from(text, 'base64');
        } catch (err) {
            continue;
        }
        if (buffer.length < 2) continue;
        try {
            if (buffer[0] === 0x1f && buffer[1] === 0x8b) {
                buffer = zlib.gunzipSync(buffer);
            } else if (buffer[0] === 0x78) {
                try { buffer = zlib.inflateSync(buffer); } catch (err) { /* 不是 zlib，保持原样 */ }
            }
        } catch (err) {
            // 解压失败则按原 buffer 处理
        }
        const decoded = buffer.toString('utf8').trim();
        if (decoded.startsWith('{')) {
            try {
                JSON.parse(decoded);
                return decoded;
            } catch (err) {
                // 不是完整 JSON，继续尝试下一个候选
            }
        }
    }
    return null;
}

router.post('/user/import', express.json({limit: '50mb'}), async (req, res) => {
    try {
        const content = req.body && req.body.content;
        if (typeof content !== 'string' || content.trim() === '') {
            return res.status(400).json({error: '文件内容为空'});
        }
        const jsonText = decodeTopLoginContent(content);
        if (!jsonText) {
            return res.status(400).json({error: '不是有效的 JSON 或 Base64 用户数据（支持标准/URL 编码 base64 与 gzip）'});
        }
        let parsed;
        try {
            parsed = JSON.parse(jsonText);
        } catch (err) {
            return res.status(400).json({error: `用户数据 JSON 解析失败：${err.message}`});
        }
        if (!parsed || typeof parsed !== 'object') {
            return res.status(400).json({error: '用户数据格式不正确'});
        }
        const topPath = path.join(config.paths.dataDir, 'toplogin.json');
        const incomingTime = extractTopLoginTime(jsonText);
        let localTime = null;
        try {
            const localText = await fsp.readFile(topPath, 'utf8');
            localTime = extractTopLoginTime(localText) || (await fsp.stat(topPath)).mtime.getTime();
        } catch (err) {
            localTime = null;
        }
        const confirmed = !!(req.body && req.body.confirm);
        if (incomingTime && localTime && incomingTime < localTime && !confirmed) {
            return res.status(409).json({
                requiresConfirmation: true,
                error: `文件内数据时间（${formatTopLoginTime(incomingTime)}）早于本地数据（${formatTopLoginTime(localTime)}）`,
                incomingTime,
                localTime,
                incomingTimeText: formatTopLoginTime(incomingTime),
                localTimeText: formatTopLoginTime(localTime)
            });
        }
        const tmpPath = `${topPath}.import.tmp`;
        await fsp.writeFile(tmpPath, jsonText, 'utf8');
        await fsp.rename(tmpPath, topPath);
        invalidateUserDataCaches();
        console.log(`API: 已导入用户数据（${jsonText.length} 字节，数据时间 ${formatTopLoginTime(incomingTime)}）`);
        res.json({
            success: true,
            size: jsonText.length,
            dataTime: incomingTime,
            dataTimeText: formatTopLoginTime(incomingTime)
        });
    } catch (error) {
        console.error('导入用户数据失败:', error);
        res.status(500).json({error: '导入用户数据失败：' + error.message});
    }
});

// 检测 adb 设备
router.get('/capture/device', async (req, res) => {
    try {
        res.json(await capture.detectDevices());
    } catch (error) {
        sendCaptureError(res, error);
    }
});

// 生成并安装系统证书
router.post('/capture/cert', async (req, res) => {
    try {
        const serial = req.body && req.body.serial;
        res.json(await capture.installCertificate(serial));
    } catch (error) {
        sendCaptureError(res, error);
    }
});

// 开始抓包（代理 + adb reverse + 设备全局代理）
router.post('/capture/start', async (req, res) => {
    try {
        const serial = req.body && req.body.serial;
        res.json(await capture.startCapture(serial, invalidateUserDataCaches));
    } catch (error) {
        sendCaptureError(res, error);
    }
});

// 停止抓包并还原设备代理
router.post('/capture/stop', async (req, res) => {
    try {
        res.json(await capture.stopCapture());
    } catch (error) {
        sendCaptureError(res, error);
    }
});

// 抓包状态（前端轮询）
router.get('/capture/status', (req, res) => {
    res.json(capture.getStatus());
});

module.exports = router;
