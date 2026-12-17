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
const {loadBondCECatalog} = require('../bondCEs');
const localConfig = require('../localConfig');
const {copyLatestToploginData} = require('../downloadServantData');
const pathPicker = require('../pathPicker');

const router = express.Router();

// 本地配置：保存在 config.local.json 中，配置项默认为空
router.get('/local-config', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(localConfig.get());
});

router.post('/local-config', async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const previousTopLoginDir = localConfig.get().topLoginDir;
        const saved = await localConfig.save({
            topLoginDir: body.topLoginDir,
            adbPath: body.adbPath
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

// 流式解析大 JSON 里的一个数组字段：内存占用与文件大小无关
function parseJsonStreamItems(filePath, jsonPath, onItem) {
    return new Promise((resolve, reject) => {
        const stream = fs.createReadStream(filePath, {encoding: 'utf8'});
        const parser = JSONStream.parse(jsonPath);
        parser.on('data', onItem);
        parser.on('end', resolve);
        parser.on('error', reject);
        stream.on('error', reject);
        stream.pipe(parser);
    });
}

// 本地关卡名称缓存文件
const questCachePath = path.join(__dirname, '../../data/quest_name_cache.json');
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

function fetchQuestNameOnce(qid) {
    if (questNameInFlight.has(qid)) return questNameInFlight.get(qid);

    const task = fetchQuestNameFromApi(qid).finally(() => questNameInFlight.delete(qid));
    questNameInFlight.set(qid, task);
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

function fetchQuestNameFromApi(qid) {
    return new Promise((resolve, reject) => {
        const url = `${config.api.baseUrl}${config.api.endpoints.questDetail}${qid}`;
        const req = https.get(url, (res) => {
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

const niceServantsPath = path.join(__dirname, '../../data/nice_servants_full.json');
const niceEventsPath = path.join(__dirname, '../../data/nice_events_full.json');
const MARKED_FRIENDSHIP_PATH = path.join(__dirname, '../../data/marked_friendship.json');

let niceServantsMap = new Map();
let niceEventsMap = new Map();
let niceServantsMtime = 0;
let niceEventsMtime = 0;

// 重载几十 MB 的文件要好几秒，这期间 mtime 标记还没更新，同一时间的其它请求会以为「仍然需要重载」，
// 于是并解析出多份内存副本；这里让并发请求共用同一次加载
let niceDataLoading = null;

// 限时活动的被动羁绊加成扫描结果：同一活动只扫一次，nice 从者数据换版时清空
const limitTimeCampaignCache = new Map();

// 全队型（funcTargetType=ptFull）羁绊加成索引：eventId → [{svtId, value}]
let eventPartyBonusIndex = new Map();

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

function loadNiceDataIfNeeded() {
    if (!niceDataLoading) {
        niceDataLoading = readNiceDataIntoMemory().finally(() => {
            niceDataLoading = null;
        });
    }
    return niceDataLoading;
}

async function readNiceDataIntoMemory() {
    const [sMtime, eMtime] = await Promise.all([
        getFileMtime(niceServantsPath),
        getFileMtime(niceEventsPath)
    ]);

    if (sMtime !== niceServantsMtime && sMtime > 0) {
        console.log('API: 🔄 正在加载/重载 nice_servants_full.json 进入内存...');
        try {
            const data = JSON.parse(await fsp.readFile(niceServantsPath, 'utf8'));
            const newMap = new Map();
            for (const s of data) {
                newMap.set(s.id.toString(), s);
            }
            niceServantsMap = newMap;
            niceServantsMtime = sMtime;
            limitTimeCampaignCache.clear();
            eventPartyBonusIndex = buildEventPartyBonusIndex(newMap);
            console.log(`API: ✅ nice_servants_full.json 加载成功，共 ${niceServantsMap.size} 个从者（${eventPartyBonusIndex.size} 个活动含全队加成）`);
        } catch (err) {
            console.error('加载 nice_servants_full.json 失败:', err);
        }
    }

    if (eMtime !== niceEventsMtime && eMtime > 0) {
        console.log('API: 🔄 正在加载/重载 nice_events_full.json 进入内存...');
        try {
            const data = JSON.parse(await fsp.readFile(niceEventsPath, 'utf8'));
            const newMap = new Map();
            for (const e of data) {
                newMap.set(e.id.toString(), e);
            }
            niceEventsMap = newMap;
            niceEventsMtime = eMtime;
            console.log(`API: ✅ nice_events_full.json 加载成功，共 ${niceEventsMap.size} 个活动`);
        } catch (err) {
            console.error('加载 nice_events_full.json 失败:', err);
        }
    }
}

/**
 * 限时活动没有常规 campaigns 时，从从者 extraPassive 中扫描本活动关联的羁绊加成，
 * 结果按「加成比例」聚合成 campaign 结构。
 * @param {string} eventId
 * @returns {Array<{target:string, targetIds:number[], value:number}>}
 */
function scanLimitTimeCampaigns(eventId) {
    const numericEventId = Number(eventId);
    const matchingCampaigns = [];

    for (const [svtId, servant] of niceServantsMap.entries()) {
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

// 用户数据（toplogin.json）被替换后，强制下一次请求重新解析
function invalidateUserDataCaches() {
    servantsCache.data = null;
    userCache.data = null;
    userCache.mtime = 0;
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
    const consolidatedPath = path.join(__dirname, '../../data/consolidated_servants.json');
    const topPath = path.join(__dirname, '../../data/toplogin.json');
    const markedPath = path.join(__dirname, '../../data/marked_friendship.json');
    
    const [consolidatedMtime, topMtime, markedMtime] = await Promise.all([
        getFileMtime(consolidatedPath),
        getFileMtime(topPath),
        getFileMtime(markedPath)
    ]);
    
    return consolidatedMtime + topMtime + markedMtime;
}
// ------------------

// API 路由 - 提供从者数据
router.get('/servants', async (req, res) => {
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
        const consolidatedDataPath = path.join(__dirname, '../../data/consolidated_servants.json');
        let consolidatedServants = [];
        try {
            const data = await fsp.readFile(consolidatedDataPath, 'utf8');
            consolidatedServants = JSON.parse(data);
        } catch (err) {
            console.error('无法读取 consolidated_servants.json:', err.message);
            return res.status(500).json({error: '从者基础数据未准备好，请检查服务器启动状态'});
        }

        // 2. 从 toplogin 数据中提取 userSvtCollection (用户从者数据) 与 userSvtGrand (冠位从者设定数据)
        const userSvtCollectionMap = new Map();
        const grandSvtSet = new Set();
        const toploginDataPath = path.join(__dirname, '../../data/toplogin.json');
        
        // 检查 toplogin.json 是否存在
        const hasToplogin = await getFileMtime(toploginDataPath) > 0;
        
        if (hasToplogin) {
            // 两个数组互不依赖：并行读两路流，避免串行解析把重建耗时翻倍
            await Promise.all([
                parseJsonStreamItems(toploginDataPath, ['cache', 'replaced', 'userSvtCollection', true], function (item) {
                    userSvtCollectionMap.set(item.svtId, {
                        friendship: Number(item.friendship) || 0,
                        friendshipRank: Number(item.friendshipRank) || 0,
                        friendshipExceedCount: Number(item.friendshipExceedCount) || 0,
                        status: String(item.status || '0')
                    });
                }),
                parseJsonStreamItems(toploginDataPath, ['cache', 'replaced', 'userSvtGrand', true], function (item) {
                    if (item.grandSvt === 1 || item.grandSvt === '1') {
                        grandSvtSet.add(item.svtId.toString());
                    }
                })
            ]);
        }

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
                // 如果标记等级高于原始游戏等级，则采用标记数据
                if (markedInfo.friendshipRank > friendshipRank) {
                    friendshipRank = markedInfo.friendshipRank;
                    friendship = markedInfo.friendship;
                    isMarkedUpgrade = true;
                } else {
                    // 等级未被标记值超过：标记已失效（游戏数据已追平或更高），记下待清理
                    delete markedData[servant.id.toString()];
                    staleMarkedIds.push(servant.id.toString());
                }
            }

            return {
                ...servant,
                friendship: friendship,
                friendshipRank: friendshipRank,
                friendshipExceedCount: Number(userSvtCollection?.friendshipExceedCount || 0),
                status: String(userSvtCollection?.status || '0'),
                isGrandSvt: grandSvtSet.has(servant.id.toString()),
                isMarkedUpgrade: isMarkedUpgrade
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
                        if (Object.prototype.hasOwnProperty.call(latestMarkedData, id)) {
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

// API 路由 - 提供御主（用户）基础数据
router.get('/user', async (req, res) => {
    let claimed = false;
    try {
        allowRevalidation(res);
        const toploginDataPath = path.join(__dirname, '../../data/toplogin.json');
        const currentMtime = await getFileMtime(toploginDataPath);
        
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

function writeMarkedData(markedData) {
    return fsp.writeFile(MARKED_FRIENDSHIP_PATH, JSON.stringify(markedData, null, 4), 'utf8');
}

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
                friendshipRank: payload.friendshipRank,
                friendship: payload.friendship
            };
            await writeMarkedData(markedData);
        });
        
        // 强制失效从者数据缓存，确保下一次 GET 重新计算
        servantsCache.data = null;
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
        const eventDataPath = path.join(__dirname, '../../data/basic_event.json');
        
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
        const eventId = req.params.id;
        if (!/^\d+$/.test(eventId)) {
            return res.status(400).json({ error: '无效的活动 ID' });
        }

        // 确保全量大数据已载入内存 Map
        await loadNiceDataIfNeeded();

        // 1. 从内存的 niceEventsMap 中查找该活动
        const cachedEvent = niceEventsMap.get(eventId);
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
                if (questNameCache[qidStr]) {
                    exceptedQuestNames[qidStr] = questNameCache[qidStr];
                    return;
                }

                // 3. 尝试从在线 API 查找
                try {
                    name = await fetchQuestNameOnce(qidStr);
                    if (name) {
                        exceptedQuestNames[qidStr] = name;
                        rememberQuestName(qidStr, name);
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
        data.partyBonus = eventPartyBonusIndex.get(Number(eventId)) || [];

        // 3. 限时活动 (eventQuest/warBoard) 的被动羁绊从者和比例扫描
        // 判断是否为限时活动类型
        const isLimitTimeEvent = data.type === 'eventQuest' || data.type === 'warBoard';
        const hasNoBondCampaign = !data.campaigns || data.campaigns.length === 0;

        if (isLimitTimeEvent && hasNoBondCampaign) {
            let matchingCampaigns = limitTimeCampaignCache.get(eventId);
            if (!matchingCampaigns) {
                matchingCampaigns = scanLimitTimeCampaigns(eventId);
                limitTimeCampaignCache.set(eventId, matchingCampaigns);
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

// API 路由 - 羁绊加成礼装目录（由 nice_equip 数据提取）
router.get('/bond-ces', async (req, res) => {
    try {
        const catalog = loadBondCECatalog();
        if (!catalog) {
            return res.status(404).json({error: '羁绊加成礼装目录尚未生成，请先更新全量概念礼装数据'});
        }
        allowRevalidation(res);
        res.json(catalog);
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
        const topPath = path.join(__dirname, '../../data/toplogin.json');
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
