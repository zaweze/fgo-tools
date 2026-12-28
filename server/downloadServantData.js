const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const https = require('https');
const http = require('http');
const zlib = require('zlib');
const {pipeline, Transform} = require('stream');
const {StringDecoder} = require('string_decoder');
const config = require('../config');
const localConfig = require('./localConfig');
const {getHttpAgents, closeHttpAgents} = require('./httpAgents');
const {extractTopLoginTime, formatTopLoginTime} = require('./toploginTime');
const {buildBondCECatalog, loadBondCECatalog, ensureBondCECatalog} = require('./bondCEs');
const {buildEquipCatalog, loadEquipCatalog, isEquipCatalogOutdated} = require('./equipCatalog');
const {buildConsolidatedDocument} = require('./dataSchema');

const dataDirPath = config.paths.dataDir;
// 数据文件的服务端缓存标识（last-modified 等），用于条件请求，避免每次启动都全量重下
const cacheMetaPath = path.join(dataDirPath, 'download_cache.json');

// 由全量从者数据派生出来、API 直接读取的文件
const extraTraitsPath = path.join(dataDirPath, 'extra_traits.json');
const consolidatedPath = path.join(dataDirPath, 'consolidated_servants.json');
const consolidatedJpPath = path.join(dataDirPath, 'consolidated_servants_jp.json');
const revivalShopsPath = path.join(dataDirPath, 'revival_shops.json');
const revivalShopsJpPath = path.join(dataDirPath, 'revival_shops_jp.json');

// 只声明本进程确实能解码的编码，避免拿到无法还原的响应体
const DECODERS = {
    gzip: zlib.createGunzip,
    deflate: zlib.createInflate,
    br: zlib.createBrotliDecompress,
    zstd: zlib.createZstdDecompress
};

const ACCEPT_ENCODING = String(config.api.acceptEncoding || 'gzip, deflate')
    .split(',')
    .map(enc => enc.trim().toLowerCase())
    .filter(enc => enc === 'identity' || typeof DECODERS[enc] === 'function')
    .join(', ');

function closeDownloadAgents() {
    closeHttpAgents();
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 单次下载：支持内容压缩、条件请求与超时，先落临时文件再改名，避免中断留下半截 JSON
 * @returns {Promise<{status:number, notModified:boolean, lastModified:?string, encoding:string, bytes:number, wireBytes:number, elapsedMs:number}>}
 */
function requestDownload(url, filePath, options = {}) {
    return new Promise((resolve, reject) => {
        const fileName = path.basename(filePath);
        const isHttps = url.startsWith('https');
        const client = isHttps ? https : http;
        const timeout = options.timeout || config.dataUpdate.requestTimeout || 60000;
        const headers = Object.assign({'User-Agent': 'fgo-tools'}, options.headers || {});
        const tmpPath = `${filePath}.download`;
        const startedAt = Date.now();
        let bytes = 0;
        let wireBytes = 0;
        let settled = false;

        const fail = (err) => {
            if (settled) return;
            settled = true;
            fs.unlink(tmpPath, () => {
            }); // 删除可能残留的临时文件
            reject(err instanceof Error ? err : new Error(String(err)));
        };

        const {httpsAgent, httpAgent} = getHttpAgents();
        const req = client.get(url, {agent: isHttps ? httpsAgent : httpAgent, headers}, (response) => {
            const {statusCode, headers: resHeaders} = response;

            // 304 表示服务端内容未变化，必须原样保留本地文件（旧实现直接 pipe 会把文件清空）
            if (statusCode === 304) {
                if (settled) return;
                settled = true;
                response.resume();
                fs.unlink(tmpPath, () => {
                });
                return resolve({
                    status: 304,
                    notModified: true,
                    bytes: 0,
                    wireBytes: 0,
                    elapsedMs: Date.now() - startedAt
                });
            }

            if (statusCode !== 200) {
                console.error(`下载 ${fileName} 失败，状态码: ${statusCode}`);
                response.resume();
                const err = new Error(`HTTP ${statusCode}`);
                // 4xx 重试也不会变结果（如缺失的窄幅立绘），直接失败；5xx 才重试
                err.notRetryable = statusCode >= 400 && statusCode < 500;
                return fail(err);
            }

            const encoding = (resHeaders['content-encoding'] || '').toLowerCase();
            let source = response;
            response.on('data', chunk => {
                wireBytes += chunk.length;
            });
            if (encoding && encoding !== 'identity') {
                if (typeof DECODERS[encoding] !== 'function') {
                    response.resume();
                    return fail(new Error(`服务端返回了无法解码的内容编码: ${encoding}`));
                }
                source = response.pipe(DECODERS[encoding]());
            }

            source.on('data', chunk => {
                bytes += chunk.length;
            });

            pipeline(source, fs.createWriteStream(tmpPath), (err) => {
                if (err) return fail(err);
                fs.rename(tmpPath, filePath, renameErr => {
                    if (renameErr) return fail(renameErr);
                    if (settled) return;
                    settled = true;
                    resolve({
                        status: 200,
                        notModified: false,
                        lastModified: resHeaders['last-modified'] || null,
                        encoding,
                        bytes,
                        wireBytes,
                        elapsedMs: Date.now() - startedAt
                    });
                });
            });
        });

        req.on('error', (err) => fail(new Error(`下载 ${fileName} 时发生错误: ${err.message}`)));
        req.setTimeout(timeout, () => req.destroy(new Error(`下载 ${fileName} 超时（>${timeout}ms）`)));
    });
}

// 通用下载函数（带超时重试）
async function downloadFile(url, filePath, options = {}) {
    const fileName = path.basename(filePath);
    const retries = options.retries ?? config.dataUpdate.retryCount ?? 2;

    for (let attempt = 0; ; attempt++) {
        try {
            return await requestDownload(url, filePath, options);
        } catch (err) {
            if (attempt >= retries || err.notRetryable) throw err;
            const delay = (options.retryDelay || 500) * (attempt + 1);
            console.warn(`${fileName} 第 ${attempt + 1} 次下载失败（${err.message}），${delay}ms 后重试`);
            await sleep(delay);
        }
    }
}

// /CN/ 长 4，跨 chunk 的文本必须处理被切断的情况，否则跨边界的 /CN/ 会漏替换
function createImageLinkReplacer() {
    const decoder = new StringDecoder('utf8');
    let carry = '';

    return new Transform({
        transform(chunk, encoding, callback) {
            const text = carry + decoder.write(chunk);
            const parts = text.split('/CN/');

            if (parts.length > 1) {
                // 存在完整匹配：尾段可能是被切断的 "/CN" 前缀，整段留到下一块再判定
                carry = parts.pop();
                // 匹配与匹配之间的分隔符要替换成 /JP/，末尾那个匹配后面也一样
                callback(null, parts.join('/JP/') + '/JP/');
                return;
            }

            // 本块无完整匹配 → 无论在哪里切都不会拆散一个匹配，只需保留末尾 3 个字符
            const safeEnd = Math.max(0, text.length - 3);
            carry = text.slice(safeEnd);
            callback(null, text.slice(0, safeEnd));
        },
        flush(callback) {
            // 文件结束，尾部不存在后续字节，可直接替换
            const tail = carry + decoder.end();
            callback(null, tail.length ? tail.replace(/\/CN\//g, '/JP/') : null);
        }
    });
}

const EXCLUSIVE_EQUIP_COLLECTION_NO_MIN = 100000;
const IMAGE_LINK_NORMALIZE_VERSION = 2;

function mapJsonStrings(value, transform) {
    if (typeof value === 'string') return transform(value);
    if (Array.isArray(value)) return value.map(item => mapJsonStrings(item, transform));
    if (value && typeof value === 'object') {
        const mapped = {};
        for (const [key, item] of Object.entries(value)) mapped[key] = mapJsonStrings(item, transform);
        return mapped;
    }
    return value;
}

/**
 * 概念礼装（CN）图片地址归一化：
 * 1. 共享礼装统一把 Atlas 的 /CN/ 图片替换为 /JP/（国服可能对图片做和谐）；
 * 2. 100000 以上编号的概念礼装是各服务器独占，JP 没有对应图片，保留 /CN/；
 *    对已经错误归一化成 /JP/ 的独占礼装数据，再恢复为 /CN/，可重复执行。
 */
function normalizeEquipImageLinks(equips) {
    if (!Array.isArray(equips)) return equips;
    return equips.map(equip => {
        const exclusive = Number(equip?.collectionNo) >= EXCLUSIVE_EQUIP_COLLECTION_NO_MIN;
        return mapJsonStrings(equip, text => {
            if (exclusive) {
                return text.split('https://static.atlasacademy.io/JP/').join('https://static.atlasacademy.io/CN/');
            }
            return text.split('https://static.atlasacademy.io/CN/').join('https://static.atlasacademy.io/JP/');
        });
    });
}

// 概念礼装数据按条目区分独占/共享，不能对整份文本统一替换
async function replaceEquipImageLinks(filePath) {
    const fileName = path.basename(filePath);
    try {
        const raw = await fsp.readFile(filePath, 'utf8');
        const equips = normalizeEquipImageLinks(JSON.parse(raw.replace(/^\uFEFF/, '')));
        await writeFileAtomic(filePath, JSON.stringify(equips));
    } catch (err) {
        console.error(`处理 ${fileName} 图片链接时出错`, err.message);
        throw err;
    }
}

// 替换文件中的图片链接（流式，不把几十 MB 整体读进内存再写回）
async function replaceImageLinks(filePath) {
    if (path.basename(filePath) === 'nice_equip_full.json') {
        return await replaceEquipImageLinks(filePath);
    }
    return new Promise((resolve, reject) => {
        const fileName = path.basename(filePath);
        const tmpPath = `${filePath}.replace`;

        pipeline(
            fs.createReadStream(filePath),
            createImageLinkReplacer(),
            fs.createWriteStream(tmpPath),
            (err) => {
                if (err) {
                    fs.unlink(tmpPath, () => {
                    });
                    console.error(`处理 ${fileName} 图片链接时出错`, err.message);
                    return reject(err);
                }
                fs.rename(tmpPath, filePath, renameErr => renameErr ? reject(renameErr) : resolve());
            }
        );
    });
}

// 先写临时文件再改名替换：读取方任何时刻只能看到完整的旧文件或完整的新文件
async function writeFileAtomic(filePath, content) {
    const tmpPath = `${filePath}.tmp`;
    await fsp.writeFile(tmpPath, content, 'utf8');
    await fsp.rename(tmpPath, filePath);
}

// 检查JSON文件是否有效
function isJsonFileValid(filePath) {
    try {
        const fileContent = fs.readFileSync(filePath, 'utf8');
        JSON.parse(fileContent);
        return true;
    } catch (jsonErr) {
        const fileName = path.basename(filePath);
        console.log(`${fileName} 文件JSON格式错误: ${jsonErr.message}`);
        return false;
    }
}

// 数据文件的服务端缓存标识读写（条件请求所需）
let cacheMeta = null;

function loadCacheMeta() {
    if (cacheMeta) return cacheMeta;
    try {
        // 带 BOM 的 UTF-8 会让 JSON.parse 直接失败，而这里的降级结果是「无条件全量重下」，必须清掉
        const raw = fs.readFileSync(cacheMetaPath, 'utf8').replace(/^\uFEFF/, '');
        cacheMeta = JSON.parse(raw);
    } catch (err) {
        console.warn(`读取 ${path.basename(cacheMetaPath)} 失败，本次将全量下载: ${err.message}`);
        cacheMeta = {};
    }
    return cacheMeta;
}

function updateCacheMeta(fileName, info) {
    const meta = loadCacheMeta();
    meta[fileName] = Object.assign({}, meta[fileName], info);
    try {
        fs.writeFileSync(cacheMetaPath, JSON.stringify(meta, null, 2), 'utf8');
    } catch (err) {
        console.warn(`写入 ${path.basename(cacheMetaPath)} 失败:`, err.message);
    }
    return meta[fileName];
}

// 条件请求头：只用 If-Modified-Since。实测带 content-encoding 的响应会返回加了编码后缀的
// etag（如 "dl5ma68qrwasai4f-zstd"），回传 If-None-Match 必然失配（304 响应里才是原始的
// "dl5ma68qrwasai4f"），失配后还会直接返回 200，If-Modified-Since 就没机会生效了
function buildConditionalHeaders(fileName, filePath, options = {}) {
    if (config.api.useConditionalRequest === false) return {};
    // 本地文件已不存在时不能再带条件请求头，否则服务端会返回 304，
    // 但此时没有可复用的本地文件，文件将一直无法重新下载。
    if (filePath && !fs.existsSync(filePath)) return {};
    const entry = (options.cacheMeta || loadCacheMeta())[fileName];
    if (!entry) return {};

    const headers = {};
    if (entry.lastModified) headers['If-Modified-Since'] = entry.lastModified;
    return headers;
}

// 服务端文件的实际修改时间带毫秒，而 HTTP 日期只精确到秒：原样回传 Last-Modified
// 会被当成「这一秒内又改过」而永远返回 200，所以记下时往后进位 1 秒
function toConditionalDate(lastModified) {
    const time = lastModified ? Date.parse(lastModified) : NaN;
    return Number.isNaN(time) ? null : new Date(time + 1000).toUTCString();
}

/**
 * 统一的「按需更新数据文件」流程：本地新鲜度检查 → 条件请求 → 压缩下载 → 图片链接归一化
 * @returns {Promise<boolean>} 本次是否更新了磁盘上的数据文件
 */
async function ensureDataFile({label, fileName, url, checkInterval}) {
    const filePath = path.join(dataDirPath, fileName);

    if (!fs.existsSync(filePath)) {
        console.log(`${label}文件不存在，开始下载...`);
        return await fetchAndNormalize(label, fileName, url, filePath);
    }

    const entry = loadCacheMeta()[fileName] || {};
    // 取「文件修改时间」与「上次确认时间」中较新者，命中 304 时就不必改动本地文件
    const lastChangedAt = Math.max(fs.statSync(filePath).mtimeMs, entry.checkedAt || 0);
    const diffMinutes = (Date.now() - lastChangedAt) / (1000 * 60);
    // processed 表示该文件由本流程完整下载并处理过，无需再全量解析几十 MB 校验 JSON
    const isProcessed = entry.processed === true;

    if (!isProcessed && !isJsonFileValid(filePath)) {
        console.log(`${label}文件JSON格式不正确，开始重新下载...`);
        return await fetchAndNormalize(label, fileName, url, filePath);
    }

    if (diffMinutes <= checkInterval) {
        console.log(`${label}文件更新时间不足${checkInterval}分钟 (${diffMinutes.toFixed(1)} 分钟)，跳过下载`);
        await normalizeImageLinks(fileName, filePath);
        return false;
    }

    console.log(`${label}文件已超过${checkInterval}分钟未更新 (${diffMinutes.toFixed(1)} 分钟)，开始检查更新...`);
    return await fetchAndNormalize(label, fileName, url, filePath);
}

// 拉取数据文件（带条件请求），命中 304 则原样保留本地文件
async function fetchAndNormalize(label, fileName, url, filePath) {
    try {
        const baseHeaders = {'Accept-Encoding': ACCEPT_ENCODING};
        let result = await downloadFile(url, filePath, {
            timeout: config.dataUpdate.requestTimeout,
            headers: Object.assign({}, baseHeaders, buildConditionalHeaders(fileName, filePath))
        });

        // 极端情况：本地文件在请求期间被删除，服务端仍返回 304。此时必须无条件重下，
        // 不能把不存在的本地文件当成“内容未变化”直接复用。
        if (result.notModified && !fs.existsSync(filePath)) {
            console.warn(`${label}服务端返回 304，但本地文件不存在，改为重新下载...`);
            result = await downloadFile(url, filePath, {
                timeout: config.dataUpdate.requestTimeout,
                headers: baseHeaders
            });
        }

        if (result.notModified) {
            if (!fs.existsSync(filePath)) {
                console.error(`${label}服务端返回 304，但本地文件不存在，无法复用本地文件`);
                return false;
            }
            // 内容未变化：只记下本次确认时间，文件内容与 mtime 都不动，避开下游缓存重载
            console.log(`${label}服务端内容未变化（304），直接复用本地文件，用时 ${(result.elapsedMs / 1000).toFixed(1)}s`);
            updateCacheMeta(fileName, {checkedAt: Date.now()});
            // 上一次若因异常没完成链接归一化，这里补上（已处理过则直接返回）
            await normalizeImageLinks(fileName, filePath);
            return false;
        }

        console.log(`${label}下载完成：传输 ${(result.wireBytes / 1048576).toFixed(2)}MB` +
            `${result.encoding ? `（${result.encoding}）` : '（明文）'}` +
            `，落盘 ${(result.bytes / 1048576).toFixed(2)}MB，用时 ${(result.elapsedMs / 1000).toFixed(1)}s`);
        updateCacheMeta(fileName, {
            lastModified: toConditionalDate(result.lastModified),
            downloadedAt: Date.now(),
            checkedAt: Date.now(),
            processed: false
        });
        await normalizeImageLinks(fileName, filePath);
        return true;
    } catch (err) {
        console.error(`下载${label}时出错:`, err.message);
        return false;
    }
}

// 图片链接归一化（普通数据 /CN/ → /JP/，概念礼装独占条目保留 /CN/）
// 带 processed 标记与归一化版本，避免每次启动把几十 MB 文件整读整写一遍；
// 版本不一致时对旧文件补做一次修正，兼容历史上已被错误替换成 /JP/ 的独占礼装。
async function normalizeImageLinks(fileName, filePath) {
    const entry = loadCacheMeta()[fileName];
    const needsVersionCheck = fileName === 'nice_equip_full.json';
    if (entry?.processed === true
        && (!needsVersionCheck || entry.imageLinksVersion === IMAGE_LINK_NORMALIZE_VERSION)) return;
    try {
        await replaceImageLinks(filePath);
        updateCacheMeta(fileName, {processed: true, imageLinksVersion: IMAGE_LINK_NORMALIZE_VERSION});
    } catch (err) {
        console.error(`${fileName} 图片链接替换失败:`, err.message);
    }
}

// 检查并更新基础从者数据
function checkAndUpdateBasicServantData() {
    return ensureDataFile({
        label: '基础从者数据',
        fileName: 'basic_servant.json',
        url: config.api.baseUrl + config.api.endpoints.basicServant,
        checkInterval: config.dataUpdate.checkInterval
    });
}

// 检查并更新基础活动数据
function checkAndUpdateBasicEventData() {
    return ensureDataFile({
        label: '基础活动数据',
        fileName: 'basic_event.json',
        url: config.api.baseUrl + config.api.endpoints.basicEvent,
        checkInterval: config.dataUpdate.checkInterval
    });
}

// 检查并更新 JP 基础从者/活动数据
function checkAndUpdateBasicServantJpData() {
    return ensureDataFile({
        label: '基础从者数据（JP）',
        fileName: 'basic_servant_jp.json',
        url: config.api.baseUrl + config.api.endpoints.basicServantJp,
        checkInterval: config.dataUpdate.checkInterval
    });
}

function checkAndUpdateBasicEventJpData() {
    return ensureDataFile({
        label: '基础活动数据（JP）',
        fileName: 'basic_event_jp.json',
        url: config.api.baseUrl + config.api.endpoints.basicEventJp,
        checkInterval: config.dataUpdate.checkInterval
    });
}

// 检查并更新全量从者数据
function checkAndUpdateNiceServantData() {
    return ensureDataFile({
        label: '全量从者详细数据',
        fileName: 'nice_servants_full.json',
        url: config.api.baseUrl + config.api.endpoints.niceServant,
        checkInterval: config.dataUpdate.fullDataCheckInterval
    });
}

// 检查并更新全量活动数据
function checkAndUpdateNiceEventData() {
    return ensureDataFile({
        label: '全量活动详细数据',
        fileName: 'nice_events_full.json',
        url: config.api.baseUrl + config.api.endpoints.niceEvent,
        checkInterval: config.dataUpdate.fullDataCheckInterval
    });
}

function checkAndUpdateNiceServantJpData() {
    return ensureDataFile({
        label: '全量从者详细数据（JP）',
        fileName: 'nice_servants_jp_full.json',
        url: config.api.baseUrl + config.api.endpoints.niceServantJp,
        checkInterval: config.dataUpdate.fullDataCheckInterval
    });
}

function checkAndUpdateNiceEventJpData() {
    return ensureDataFile({
        label: '全量活动详细数据（JP）',
        fileName: 'nice_events_jp_full.json',
        url: config.api.baseUrl + config.api.endpoints.niceEventJp,
        checkInterval: config.dataUpdate.fullDataCheckInterval
    });
}

// 检查并更新全量概念礼装数据（CN + JP）：用于提取羁绊加成礼装目录
function checkAndUpdateNiceEquipData() {
    return ensureDataFile({
        label: '全量概念礼装数据（CN）',
        fileName: 'nice_equip_full.json',
        url: config.api.baseUrl + config.api.endpoints.niceEquip,
        checkInterval: config.dataUpdate.fullDataCheckInterval
    });
}

function checkAndUpdateNiceEquipJpData() {
    return ensureDataFile({
        label: '全量概念礼装数据（JP）',
        fileName: 'nice_equip_jp_full.json',
        url: config.api.baseUrl + config.api.endpoints.niceEquipJp,
        checkInterval: config.dataUpdate.fullDataCheckInterval
    });
}

// 巡灵之叶商店（revivalItem）：从者币兑换条目的主数据，供从者币计算使用
function checkAndUpdateRevivalShopsData() {
    return ensureDataFile({
        label: '巡灵之叶商店数据（CN）',
        fileName: 'revival_shops.json',
        url: config.api.baseUrl + config.api.endpoints.revivalShops,
        checkInterval: config.dataUpdate.fullDataCheckInterval
    });
}

function checkAndUpdateRevivalShopsJpData() {
    return ensureDataFile({
        label: '巡灵之叶商店数据（JP）',
        fileName: 'revival_shops_jp.json',
        url: config.api.baseUrl + config.api.endpoints.revivalShopsJp,
        checkInterval: config.dataUpdate.fullDataCheckInterval
    });
}

// 读取基础从者数据
function loadBasicServantData() {
    const servantDataPath = path.join(dataDirPath, 'basic_servant.json');
    return JSON.parse(fs.readFileSync(servantDataPath, 'utf8'));
}

function loadBasicServantJpData() {
    const servantDataPath = path.join(dataDirPath, 'basic_servant_jp.json');
    if (!fs.existsSync(servantDataPath)) return null;
    try {
        return JSON.parse(fs.readFileSync(servantDataPath, 'utf8'));
    } catch (err) {
        console.error('读取 JP 基础从者数据失败:', err.message);
        return null;
    }
}

// 读取全量从者数据（同一轮流程里多处需要，只解析一次，不重复读几十 MB JSON）
function loadFullServantData() {
    const fullDataPath = path.join(dataDirPath, 'nice_servants_full.json');

    if (!fs.existsSync(fullDataPath)) {
        console.error('Nice全量从者数据文件不存在');
        return null;
    }
    try {
        return JSON.parse(fs.readFileSync(fullDataPath, 'utf8'));
    } catch (err) {
        console.error('读取全量从者数据失败:', err.message);
        return null;
    }
}

function loadFullServantJpData() {
    const fullDataPath = path.join(dataDirPath, 'nice_servants_jp_full.json');
    if (!fs.existsSync(fullDataPath)) return null;
    try {
        return JSON.parse(fs.readFileSync(fullDataPath, 'utf8'));
    } catch (err) {
        console.error('读取 JP 全量从者数据失败:', err.message);
        return null;
    }
}

// 由全量从者数组构建 id → 详情 的映射
function buildFullServantMap(fullServants) {
    const map = new Map();
    for (const fsItem of fullServants || []) {
        map.set(fsItem.id.toString(), fsItem);
    }
    return map;
}

// ==================== 形态（再临/灵衣）数据 ====================
// 优化器必须按形态计算特性：再临 2 才出现的特性不能算到再临 1 头上，
// 灵衣特性也不能和基础特性同时生效。这里在数据层一次性算好每个形态的
// 完整特性集与 Cost，前端只做读取。

const FORM_ATTRIBUTE_MAP = {
    sky: 'attributeSky',
    earth: 'attributeEarth',
    human: 'attributeHuman',
    star: 'attributeStar',
    beast: 'attributeBeast'
};
const ATTRIBUTE_TRAIT_NAMES = new Set(Object.values(FORM_ATTRIBUTE_MAP));

// 战斗形象分组：灵基再临的 5 个状态里，真正换战斗形象的只有 3 次（0 / 1&2 / 3&4）
const BATTLE_FORMS = [
    {states: [0], name: '第一阶段'},
    {states: [1, 2], name: '第二阶段'},
    {states: [3, 4], name: '第三阶段'}
];

function toTraitNames(list) {
    const names = [];
    for (const item of list || []) {
        const name = typeof item === 'string' ? item : (item && item.name);
        if (name) names.push(name);
    }
    return names;
}

// 形态的 attribute 覆盖（如玛修某些灵衣是 human 而不是 earth）
function applyAttributeOverride(traits, attribute) {
    const mapped = FORM_ATTRIBUTE_MAP[attribute];
    if (!mapped) return traits;
    return [...traits.filter(name => !ATTRIBUTE_TRAIT_NAMES.has(name)), mapped];
}

function sortedAssetKeys(map) {
    return Object.keys(map || {}).filter(key => map[key]).sort((a, b) => {
        const na = Number(a);
        const nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return String(a).localeCompare(String(b));
    });
}

function firstAssetUrl(map) {
    for (const key of sortedAssetKeys(map)) {
        if (typeof map[key] === 'string' && map[key]) return map[key];
    }
    return '';
}

/**
 * 头像优先使用 extraAssets.facesChange：先匹配基础头像对应的再临阶段，
 * 没有同阶段变化版时取第一个变化版；变化版使用独立的本地文件名避免旧缓存。
 */
function resolveServantFaceAsset(basicServant, fullServant) {
    const id = String((basicServant && basicServant.id) ?? (fullServant && fullServant.id) ?? '');
    const extraAssets = (fullServant && fullServant.extraAssets) || {};
    const normalFaces = extraAssets.faces || {};
    let normalUrl = basicServant && typeof basicServant.face === 'string' ? basicServant.face : '';
    if (!normalUrl) normalUrl = firstAssetUrl(normalFaces.ascension) || firstAssetUrl(normalFaces.costume);

    const faceChange = extraAssets.facesChange || {};
    const changedAscension = faceChange.ascension || {};
    const normalAscension = normalFaces.ascension || {};
    const normalStage = normalUrl
        ? Object.keys(normalAscension).find(stage => normalAscension[stage] === normalUrl) || ''
        : '';
    let changedUrl = normalStage ? changedAscension[normalStage] || '' : '';
    if (!changedUrl) changedUrl = firstAssetUrl(changedAscension) || firstAssetUrl(faceChange.costume);

    const url = changedUrl || normalUrl;
    if (!id || !url) return {url, localPath: '', fileName: '', changed: false};
    const fileName = `f_${id}${changedUrl ? '_change' : ''}.png`;
    return {url, localPath: `/images/servants/${fileName}`, fileName, changed: !!changedUrl};
}

function resolveServantNarrowFigureAsset(fullServant, formKey) {
    const extraAssets = fullServant && fullServant.extraAssets;
    if (!extraAssets) return null;
    const normal = extraAssets.narrowFigure || {};
    const change = extraAssets.narrowFigureChange || {};
    let bucket = '';
    let key = '';
    if (typeof formKey === 'string' && formKey.startsWith('asc')) {
        bucket = 'ascension';
        key = String(Math.min(Number(formKey.slice(3)) + 1, 4));
    } else if (typeof formKey === 'string' && formKey.startsWith('cos:')) {
        bucket = 'costume';
        key = formKey.slice(4);
    } else {
        return null;
    }
    const changedUrl = change[bucket] && change[bucket][key];
    const normalUrl = normal[bucket] && normal[bucket][key];
    const url = changedUrl || normalUrl;
    return url ? {url, changed: !!changedUrl} : null;
}

/**
 * 构建单个从者的形态列表
 * @param {Object} basicServant - basic_servant.json 中的从者（带 costume 名称/id）
 * @param {Object} fullServant - nice_servants_full.json 中的从者（带 ascensionAdd）
 * @param {number} nowSeconds - 当前时间（秒），用于过滤已过期的 traitAdd
 * @returns {Array<{k:string,n:string,c:number,t:string[]}>}
 */
function buildServantForms(basicServant, fullServant, nowSeconds = Math.floor(Date.now() / 1000)) {
    if (!basicServant && !fullServant) return [];

    const baseTraits = toTraitNames((basicServant && basicServant.traits) || (fullServant && fullServant.traits));
    const alwaysTraits = [];
    for (const item of (fullServant && fullServant.traitAdd) || []) {
        if (item.eventId !== 0) continue;
        if (item.endedAt && item.endedAt < nowSeconds) continue;
        alwaysTraits.push(...toTraitNames(item.trait));
    }
    const baseSet = [...new Set([...baseTraits, ...alwaysTraits])];

    const ascensionAdd = (fullServant && fullServant.ascensionAdd) || {};
    const ascensionTraits = (ascensionAdd.individuality && ascensionAdd.individuality.ascension) || {};
    const ascensionAttr = (ascensionAdd.attribute && ascensionAdd.attribute.ascension) || {};
    const ascensionCost = (ascensionAdd.overwriteCost && ascensionAdd.overwriteCost.ascension) || {};
    const costumeTraits = (ascensionAdd.individuality && ascensionAdd.individuality.costume) || {};
    const costumeAttr = (ascensionAdd.attribute && ascensionAdd.attribute.costume) || {};
    const costumeCost = (ascensionAdd.overwriteCost && ascensionAdd.overwriteCost.costume) || {};
    const baseCost = Number((fullServant && fullServant.cost) ?? (basicServant && basicServant.cost) ?? 0);
    const servantId = (basicServant && basicServant.id) ?? (fullServant && fullServant.id);
    const buildFormImage = (key, changed) => {
        if (!servantId) return undefined;
        return `/images/servants/nf_${servantId}_${key.replace(':', '_')}${changed ? '_change' : ''}.png`;
    };

    const forms = [];

    // 灵基再临可以升 4 次，但实际战斗形象只有 3 套：状态 0 / 1&2 / 3&4
    // （数据里 key4 恒等于 key3，key1 与 key2 的特性也恒相同）。特性跟着战斗形象走，
    // 所以这里按三套形象建形态，名字直接叫「第一阶段 / 第二阶段 / 第三阶段」。
    for (const battleForm of BATTLE_FORMS) {
        const states = battleForm.states;
        // 该套形象下第一个有数据的再临状态作代表；整组都没有数据就取组内第一个状态
        const representative = states
            .map(String)
            .find(key => ascensionTraits[key] !== undefined || ascensionAttr[key] !== undefined || ascensionCost[key] !== undefined)
            || String(states[0]);
        const extraTraits = toTraitNames(ascensionTraits[representative]);
        const traits = applyAttributeOverride([...new Set([...baseSet, ...extraTraits])], ascensionAttr[representative]);
        const cost = ascensionCost[representative] !== undefined ? Number(ascensionCost[representative]) : baseCost;
        const form = {k: `asc${representative}`, n: battleForm.name, c: cost, t: traits};
        const imageAsset = resolveServantNarrowFigureAsset(fullServant, form.k);
        if (imageAsset) {
            form.img = buildFormImage(form.k, imageAsset.changed);
            form.remoteImg = imageAsset.url;
        }
        forms.push(form);
    }

    // 灵衣：costume 的 key 是 basic 数据的 costume 键，特性表是完整集合
    for (const costumeKey of Object.keys(costumeTraits)) {
        const extraTraits = toTraitNames(costumeTraits[costumeKey]);
        const traits = applyAttributeOverride([...new Set([...baseSet, ...extraTraits])], costumeAttr[costumeKey]);
        const basicCostume = basicServant && basicServant.costume && basicServant.costume[costumeKey];
        const costumeId = basicCostume && basicCostume.id;
        // overwriteCost 的键是 costume.id，不是 costume 集合键
        const cost = (costumeId !== undefined && costumeCost[String(costumeId)] !== undefined)
            ? Number(costumeCost[String(costumeId)])
            : baseCost;
        const name = basicCostume && basicCostume.shortName ? basicCostume.shortName.trim() : '';
        const form = { k: `cos:${costumeKey}`, n: name || '灵衣', c: cost, t: traits };
        const imageAsset = resolveServantNarrowFigureAsset(fullServant, form.k);
        if (imageAsset) {
            form.img = buildFormImage(form.k, imageAsset.changed);
            form.remoteImg = imageAsset.url;
        }
        forms.push(form);
    }

    // 特性与 Cost 完全相同的形态只保留一个（再临优先于灵衣）；
    // 如果同组中有变化后立绘，则保留变化后的形态，确保界面实际显示变化后版本。
    const bySignature = new Map();
    for (const form of forms) {
        const signature = `${form.c}|${form.t.slice().sort().join(',')}`;
        const current = bySignature.get(signature);
        if (!current) {
            bySignature.set(signature, form);
            continue;
        }
        const currentChanged = typeof current.img === 'string' && current.img.includes('_change');
        const formChanged = typeof form.img === 'string' && form.img.includes('_change');
        if (formChanged && !currentChanged) bySignature.set(signature, form);
    }
    return [...bySignature.values()];
}

// 形态键 → nice 数据里的窄幅立绘 URL（asc0..3 对应 ascension 1..4；asc4 也取第 4 张，
// 因为状态 3 与 4 共用最后一套形象）
function resolveFormImageUrl(fullServant, formKey) {
    const asset = resolveServantNarrowFigureAsset(fullServant, formKey);
    return asset ? asset.url : null;
}

// 从已解析的全量从者数据中提取 extraTraits
function extractExtraTraitsFromFullData(fullServants, label = '') {
    console.log(`正在从全量从者数据中提取额外特性数据${label ? `（${label}）` : ''}...`);
    const extraTraits = {};

    try {
        if (!fullServants) {
            console.error('Nice全量从者数据不存在，无法提取特性');
            return extraTraits;
        }
        
        for (const servant of fullServants) {
            const servantId = servant.id.toString();
            const { traitAdd, ascensionAdd, cost } = servant;

            if (traitAdd || ascensionAdd || cost !== undefined) {
                extraTraits[servantId] = {};

                if (cost !== undefined) {
                    extraTraits[servantId].cost = cost;
                }

                if (traitAdd && Array.isArray(traitAdd)) {
                    const filteredTraitAdd = traitAdd.filter(item => item.eventId === 0);
                    if (filteredTraitAdd.length > 0) {
                        extraTraits[servantId].traitAdd = filteredTraitAdd;
                    }
                }

                if (ascensionAdd && ascensionAdd.individuality) {
                    const extractedAscensionAdd = {};

                    if (ascensionAdd.individuality.ascension) {
                        const ascensionData = ascensionAdd.individuality.ascension;
                        const hasDataAscensions = {};
                        for (const [stage, traits] of Object.entries(ascensionData)) {
                            if (traits && Array.isArray(traits) && traits.length > 0) {
                                hasDataAscensions[stage] = traits;
                            }
                        }
                        if (Object.keys(hasDataAscensions).length > 0) {
                            extractedAscensionAdd.ascension = hasDataAscensions;
                        }
                    }

                    if (ascensionAdd.individuality.costume) {
                        const costumeData = ascensionAdd.individuality.costume;
                        const hasDataCostumes = {};
                        for (const [costumeId, traits] of Object.entries(costumeData)) {
                            if (traits && Array.isArray(traits) && traits.length > 0) {
                                hasDataCostumes[costumeId] = traits;
                            }
                        }
                        if (Object.keys(hasDataCostumes).length > 0) {
                            extractedAscensionAdd.costume = hasDataCostumes;
                        }
                    }

                    if (Object.keys(extractedAscensionAdd).length > 0) {
                        extraTraits[servantId].ascensionAdd = {
                            individuality: extractedAscensionAdd
                        };
                    }
                }

                if (Object.keys(extraTraits[servantId]).length === 0) {
                    delete extraTraits[servantId];
                }
            }
        }
    } catch (err) {
        console.error('从全量数据提取特性失败:', err.message);
    }
    return extraTraits;
}

// 更新 extra_traits.json 文件
async function updateExtraTraitsFile(extraTraits) {
    try {
        await writeFileAtomic(extraTraitsPath, JSON.stringify(extraTraits, null, 2));
        console.log(`extra_traits.json 文件已更新，共 ${Object.keys(extraTraits).length} 个从者的额外特性数据（覆盖模式）`);
    } catch (err) {
        console.error('更新 extra_traits.json 文件时出错:', err.message);
    }
}

// 创建图片存储目录
async function createImageDir() {
    const imageDir = config.paths.imagesDir;
    try {
        await fsp.access(imageDir);
    } catch {
        await fsp.mkdir(imageDir, {recursive: true});
    }
    return imageDir;
}

// 下载图片函数 - 使用通用下载函数（图片已自带压缩，不必声明 Accept-Encoding）
async function downloadImage(url, filepath) {
    await downloadFile(url, filepath, {retries: 1, retryDelay: 300});
    return filepath;
}

// 下载所有从者头像和窄幅立绘
async function downloadAllServantImages(servants, fullServants) {
    try {
        const imageDir = await createImageDir();
        console.log(`开始下载 ${servants.length} 个从者头像和窄幅立绘...`);

        // 复用主流程已解析的全量从者数据，获取窄幅立绘链接
        const fullServantMap = buildFullServantMap(fullServants);

        let successCount = 0;
        let failCount = 0;
        let narrowFigureSuccessCount = 0;
        let narrowFigureFailCount = 0;
        let formImageSuccessCount = 0;
        let formImageFailCount = 0;

        const limit = config.dataUpdate.concurrencyLimit || 15;
        console.log(`图片并发限制数: ${limit}`);

        for (let i = 0; i < servants.length; i += limit) {
            const chunk = servants.slice(i, i + limit);
            
            await Promise.all(chunk.map(async (servant) => {
                const servantDetail = fullServantMap.get(servant.id.toString());
                try {
                    // 下载头像
                    const faceAsset = resolveServantFaceAsset(servant, servantDetail);
                    const filename = faceAsset.fileName || `f_${servant.id}.png`;
                    const filepath = path.join(imageDir, filename);
                    const faceUrl = faceAsset.url || servant.face;

                    try {
                        await fsp.access(filepath);
                        successCount++;
                    } catch {
                        await downloadImage(faceUrl, filepath);
                        successCount++;
                    }

                    // 窄幅立绘与形态立绘的链接都在全量从者数据里；首次启动全量数据尚未下载时跳过，
                    // 由后台全量数据更新完成后带上 fullServants 再补下，避免产生大量假失败
                    if (servantDetail) {
                        // 下载窄幅立绘（第 1 阶段）
                        const narrowFigureFilename = `nf_${servant.id}.png`;
                        const narrowFigureFilepath = path.join(imageDir, narrowFigureFilename);

                        try {
                            await fsp.access(narrowFigureFilepath);
                            narrowFigureSuccessCount++;
                        } catch {
                            const narrowFigureUrl = servantDetail?.extraAssets?.narrowFigure?.ascension?.["1"];

                            if (narrowFigureUrl) {
                                try {
                                    await downloadImage(narrowFigureUrl, narrowFigureFilepath);
                                    narrowFigureSuccessCount++;
                                } catch (narrowFigErr) {
                                    console.warn(`下载 ${servant.name} 窄幅立绘失败：${narrowFigErr.message}`);
                                    narrowFigureFailCount++;
                                }
                            } else {
                                narrowFigureFailCount++;
                            }
                        }

                        // 形态立绘（再临 2-4 / 各灵衣），供组队面板显示所选形态
                        const forms = buildServantForms(servant, servantDetail);
                        for (const form of forms) {
                            if (!form.img) continue;
                            const formImagePath = path.join(imageDir, path.basename(form.img));
                            try {
                                await fsp.access(formImagePath);
                                continue;
                            } catch {
                                // 需要下载
                            }
                            const url = resolveFormImageUrl(servantDetail, form.k);
                            if (!url) continue;
                            try {
                                await downloadImage(url, formImagePath);
                                formImageSuccessCount++;
                            } catch (formImageErr) {
                                formImageFailCount++;
                            }
                        }
                    }
                } catch (error) {
                    console.error(`下载 ${servant.name} 图片失败:`, error.message);
                    failCount++;
                    narrowFigureFailCount++;
                }
            }));
            
            if (i + limit < servants.length) {
                await new Promise(resolve => setTimeout(resolve, config.dataUpdate.requestDelay));
            }
        }

        console.log(`\n图片下载完成！`);
        console.log(`头像 - 成功：${successCount}, 失败：${failCount}`);
        console.log(`窄幅立绘 - 成功：${narrowFigureSuccessCount}, 失败：${narrowFigureFailCount}`);
        console.log(`形态立绘 - 成功：${formImageSuccessCount}, 失败：${formImageFailCount}`);
    } catch (error) {
        console.error('下载图片过程中出现错误:', error);
    }
}

// 下载羁绊礼装横条图到本地静态目录；目录里的礼装记录带 equipFaceLocal 路径。
// 页面始终先请求本地文件，文件尚不存在时才回退到 Atlas 的远程图。
async function downloadAllBondCEImages() {
    try {
        const catalog = loadBondCECatalog();
        if (!catalog || !Array.isArray(catalog.ces)) return;
        const unique = new Map();
        for (const ce of catalog.ces) {
            if (ce && ce.id && ce.equipFace) unique.set(String(ce.id), ce);
        }
        const list = [...unique.values()];
        if (list.length === 0) return;
        const imageDir = config.paths.cesImagesDir;
        await fsp.mkdir(imageDir, {recursive: true});
        console.log(`开始检查/下载 ${list.length} 张礼装横条图...`);
        const limit = config.dataUpdate.concurrencyLimit || 15;
        let successCount = 0;
        let skippedCount = 0;
        let failCount = 0;
        for (let i = 0; i < list.length; i += limit) {
            const chunk = list.slice(i, i + limit);
            await Promise.all(chunk.map(async ce => {
                const fileName = path.basename(ce.equipFaceLocal || `ef_${ce.id}.png`);
                const filepath = path.join(imageDir, fileName);
                try {
                    await fsp.access(filepath);
                    skippedCount++;
                } catch {
                    try {
                        await downloadImage(ce.equipFace, filepath);
                        successCount++;
                    } catch (err) {
                        console.warn(`下载礼装横条图失败 ${ce.name || ce.id}: ${err.message}`);
                        failCount++;
                    }
                }
            }));
            if (i + limit < list.length) {
                await new Promise(resolve => setTimeout(resolve, config.dataUpdate.requestDelay));
            }
        }
        console.log(`礼装横条图 - 新下载：${successCount}, 已存在：${skippedCount}, 失败：${failCount}`);
    } catch (err) {
        console.error('下载礼装横条图过程中出错:', err.message);
    }
}

// 下载概念礼装图鉴头像（128px 方图）到本地静态目录，图鉴列表优先使用本地文件
async function downloadAllCEFaceImages() {
    try {
        const catalog = loadEquipCatalog();
        if (!catalog || !Array.isArray(catalog.ces)) return;
        const unique = new Map();
        for (const ce of catalog.ces) {
            if (ce && ce.id && ce.face) unique.set(String(ce.id), ce);
        }
        const list = [...unique.values()];
        if (list.length === 0) return;
        const imageDir = config.paths.cesImagesDir;
        await fsp.mkdir(imageDir, {recursive: true});
        console.log(`开始检查/下载 ${list.length} 张礼装头像...`);
        const limit = config.dataUpdate.concurrencyLimit || 15;
        let successCount = 0;
        let skippedCount = 0;
        let failCount = 0;
        for (let i = 0; i < list.length; i += limit) {
            const chunk = list.slice(i, i + limit);
            await Promise.all(chunk.map(async ce => {
                const fileName = path.basename(ce.faceLocal || `f_${ce.id}.png`);
                const filepath = path.join(imageDir, fileName);
                try {
                    await fsp.access(filepath);
                    skippedCount++;
                } catch {
                    try {
                        await downloadImage(ce.face, filepath);
                        successCount++;
                    } catch (err) {
                        console.warn(`下载礼装头像失败 ${ce.name || ce.id}: ${err.message}`);
                        failCount++;
                    }
                }
            }));
            if (i + limit < list.length) {
                await new Promise(resolve => setTimeout(resolve, config.dataUpdate.requestDelay));
            }
        }
        console.log(`礼装头像 - 新下载：${successCount}, 已存在：${skippedCount}, 失败：${failCount}`);
    } catch (err) {
        console.error('下载礼装头像过程中出错:', err.message);
    }
}

// 礼装大图（charaGraph）不做批量下载；仅在查看详情时按需下载并缓存到本地
const ceCharaGraphDownloads = new Map();

async function cacheCECharaGraphImage(ce) {
    if (!ce || !ce.charaGraph || !ce.id) return '';
    const id = String(ce.id);
    const fileName = `cg_${id}.png`;
    const imageDir = config.paths.cesImagesDir;
    const filePath = path.join(imageDir, fileName);
    const localUrl = `/images/ces/${fileName}`;
    try {
        await fsp.access(filePath);
        return localUrl;
    } catch (err) {
        // 本地尚未缓存，继续下载
    }
    const pending = ceCharaGraphDownloads.get(filePath);
    if (pending) {
        await pending;
        return localUrl;
    }
    const task = (async () => {
        await fsp.mkdir(imageDir, {recursive: true});
        await downloadImage(ce.charaGraph, filePath);
    })();
    ceCharaGraphDownloads.set(filePath, task);
    try {
        await task;
    } finally {
        ceCharaGraphDownloads.delete(filePath);
    }
    return localUrl;
}

async function listCachedCECharaGraphIds() {
    try {
        const files = await fsp.readdir(config.paths.cesImagesDir);
        const ids = new Set();
        for (const file of files) {
            const match = /^cg_(\d+)\.png$/.exec(file);
            if (match) ids.add(match[1]);
        }
        return ids;
    } catch (err) {
        return new Set();
    }
}

/**
 * 重建依赖全量从者数据的派生文件（extra_traits / consolidated_servants）
 * 全量数据还没就绪时，只要本地已有一版派生数据就原样保留，免得把正确数据清成空值
 * @returns {Promise<boolean>} 本次是否重写了派生文件
 */
async function rebuildDerivedData(basicServants, fullServants) {
    let rebuilt = false;

    if (Array.isArray(fullServants)) {
        // 先从全量 Nice 从者数据中提取特性，再与基础数据合并
        const extraTraits = extractExtraTraitsFromFullData(fullServants);
        await updateExtraTraitsFile(extraTraits);
        await generateConsolidatedData(basicServants, extraTraits, fullServants);
        rebuilt = true;
    } else if (fs.existsSync(consolidatedPath)) {
        console.log('CN 全量从者数据尚未就绪，跳过 CN 派生数据重建，沿用现有 extra_traits / consolidated_servants');
    }

    // JP 从者数据独立重建；即使 CN 全量尚未更新，JP 也能单独就绪
    const basicServantsJp = loadBasicServantJpData();
    const fullServantsJp = loadFullServantJpData();
    if (Array.isArray(basicServantsJp) && Array.isArray(fullServantsJp)) {
        const extraTraitsJp = extractExtraTraitsFromFullData(fullServantsJp, 'JP');
        await generateConsolidatedData(basicServantsJp, extraTraitsJp, fullServantsJp, {
            outputPath: consolidatedJpPath,
            label: 'JP'
        });
        // JP 从者同样落本地头像/窄幅立绘/形态立绘，页面与规划器优先使用静态资源
        await downloadAllServantImages(basicServantsJp, fullServantsJp);
        rebuilt = true;
    }

    return rebuilt;
}

/**
 * 启动阶段流程：只下载基础从者/活动数据
 * 几十 MB 的全量从者与活动数据改由 startFullDataUpdater 的后台定时器负责，不占用启动时间
 */
async function downloadAllData(onComplete, onBasicDataComplete) {
    const startedAt = Date.now();
    fs.mkdirSync(dataDirPath, {recursive: true});
    console.log(`开始更新基础数据...（请求编码: ${ACCEPT_ENCODING || 'identity'}）`);
    try {
        // 两个基础文件互不依赖，并发下载；命中 304 时几乎零流量
        await Promise.all([
            checkAndUpdateBasicServantData(),
            checkAndUpdateBasicEventData(),
            checkAndUpdateBasicServantJpData(),
            checkAndUpdateBasicEventJpData()
        ]);

        // 全量数据这里不下载，只用本地已有的那份（可能来自上一轮后台更新）
        const fullServants = loadFullServantData();
        const servantData = loadBasicServantData();
        
        // 礼装目录缺失或 schema 过旧时按需重建（原始数据不存在时跳过，稍后后台更新会补齐）
        await ensureBondCECatalog();

        // 基础数据下载完成
        if (onBasicDataComplete) onBasicDataComplete();

        // 复制最新的 toplogin.json 文件
        await copyLatestToploginData();

        await rebuildDerivedData(servantData, fullServants);

        // 下载所有从者头像和窄幅立绘
        await downloadAllServantImages(servantData, fullServants);
        // 礼装横条图同样先落本地，页面再按本地优先/远程回退
        await downloadAllBondCEImages();

        // 异步清理旧零碎数据目录 (如果有的话)
        const oldDetailsDir = config.paths.servantDetailsDir;
        const oldEventDetailsDir = path.join(dataDirPath, 'event_details');
        
        const cleanupDir = async (dirPath) => {
            try {
                if (fs.existsSync(dirPath)) {
                    console.log(`清理旧数据目录: ${dirPath}...`);
                    const files = await fsp.readdir(dirPath);
                    await Promise.all(files.map(file => fsp.unlink(path.join(dirPath, file))));
                    await fsp.rmdir(dirPath);
                    console.log(`✅ 旧数据目录清理完成: ${dirPath}`);
                }
            } catch (err) {
                console.warn(`清理旧目录 ${dirPath} 失败:`, err.message);
            }
        };

        await cleanupDir(oldDetailsDir);
        await cleanupDir(oldEventDetailsDir);

        console.log(`启动阶段的下载及整合任务完成！总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)} 秒`);
        if (onComplete) onComplete();
    } catch (err) {
        console.error('下载数据时出错:', err.message);
        if (onComplete) onComplete();
    }
}

// 生成整合后的从者基础数据文件（包含基础数据 + 额外特性 + bondGrowth）
async function generateConsolidatedData(basicServants, extraTraits, fullServants, options = {}) {
    try {
        const outputPath = options.outputPath || consolidatedPath;
        const label = options.label || 'CN';
        const outputName = path.basename(outputPath);
        console.log(`正在生成预合并的从者数据 (${outputName} / ${label})...`);
        
        // 复用主流程已解析的全量从者数据，获取 bondGrowth
        const fullServantMap = buildFullServantMap(fullServants);

        const consolidatedData = [];
        const nowSeconds = Math.floor(Date.now() / 1000);
        let formCount = 0;

        for (const servant of basicServants) {
            const servantId = servant.id.toString();
            const mergedServant = { ...servant };
            
            // 1. 合并额外特性 (extraTraits)
            if (extraTraits[servantId]) {
                Object.assign(mergedServant, extraTraits[servantId]);
            }

            // 2. 读取并合并 bondGrowth (来自全量从者数据)
            const detailData = fullServantMap.get(servantId);
            mergedServant.bondGrowth = detailData?.bondGrowth || [];
            // 等级上限所需数据：再临阶段对应的上限、满破上限，以及圣杯加算用的原始稀有度
            if (detailData) {
                if (detailData.lvMax != null) mergedServant.lvMax = detailData.lvMax;
                const ascLvMax = detailData.ascensionAdd?.lvMax?.ascension;
                if (ascLvMax) mergedServant.ascensionLvMax = ascLvMax;
                if (detailData.rarity != null) mergedServant.grailRarity = detailData.rarity;
                // 从者币：抽到一宝时的发放数量由该从者主数据决定（受稀有度/限定/常驻影响）
                if (detailData.coin) {
                    mergedServant.coin = {
                        itemId: detailData.coin.item?.id ?? null,
                        summonNum: detailData.coin.summonNum ?? 0
                    };
                }
            }

            const faceAsset = resolveServantFaceAsset(servant, detailData);
            if (faceAsset.url) mergedServant.face = faceAsset.url;
            if (faceAsset.localPath) mergedServant.faceLocal = faceAsset.localPath;

            // 3. 形态（再临/灵衣）的完整特性与 Cost，供优化器按形态计算
            const forms = buildServantForms(servant, detailData, nowSeconds);
            if (forms.length > 0) {
                mergedServant.forms = forms;
                formCount += forms.length;
            }
            
            consolidatedData.push(mergedServant);
        }

        // 新格式带上 schemaVersion/generatedAt，读取端据此判断数据是否需要重建
        const document = buildConsolidatedDocument(consolidatedData, {label});
        await writeFileAtomic(outputPath, JSON.stringify(document, null, 2));
        console.log(`✅ ${outputName} 生成完毕，共包含 ${consolidatedData.length} 个从者数据（${formCount} 个形态）。`);
    } catch (err) {
        console.error('生成合并后的从者数据时出错:', err.message);
    }
}

// 检查文件内容是否为 Base64 编码
function isBase64Content(content) {
    if (!content || typeof content !== 'string') return false;
    
    // 如果开头已经是 { 则很大可能不是 Base64 而是 JSON
    if (content.trim().startsWith('{')) return false;

    // 针对用户提到的情况：如果 Base64 包含 URL 编码（如 %3D）
    let testStr = content.trim();
    if (testStr.includes('%')) {
        try {
            testStr = decodeURIComponent(testStr);
        } catch (e) {
            // 如果 URL 解码失败，保留原样尝试
        }
    }

    // 移除换行符和空格
    const cleanStr = testStr.replace(/\s/g, '');

    // 检查字符集：只能包含 Base64 字符
    const base64Chars = /^[A-Za-z0-9+/]*={0,2}$/;
    if (!base64Chars.test(cleanStr)) {
        return false;
    }

    // 检查长度：必须是 4 的倍数（这是 Base64 的规范要求）
    if (cleanStr.length % 4 !== 0) {
        return false;
    }

    // 尝试解码并检查结果是否像 JSON 以进行二次确认
    try {
        const decoded = Buffer.from(cleanStr, 'base64').toString('utf8');
        return decoded.trim().startsWith('{') || decoded.trim().startsWith('[');
    } catch (error) {
        return false;
    }
}

// 从配置目录查找并复制最新的toplogin.json文件
async function copyLatestToploginData() {
    try {
        const userToploginDir = localConfig.get().topLoginDir;

        if (!userToploginDir) {
            console.log('未配置账号数据目录，跳过自动同步（可在页面「本地配置」中选择）');
            return false;
        }

        // 检查用户数据目录是否存在
        try {
            await fsp.access(userToploginDir);
        } catch {
            console.log(`账号数据目录不存在或无法访问: ${userToploginDir}（可在页面「本地配置」中修改）`);
            return false;
        }

        // 读取目录中的所有文件
        const files = await fsp.readdir(userToploginDir);

        // 过滤出toplogin.json相关文件（可能有多个版本，如toplogin.json, toplogin_20250101.json等）
        const toploginFiles = files.filter(file => file.startsWith('toplogin') && file.endsWith('.json'));

        if (toploginFiles.length === 0) {
            console.log('在用户数据目录中未找到toplogin.json相关文件');
            return false;
        }

        // 按修改时间排序，找到最新的文件
        const fileInfoPromises = toploginFiles.map(async (file) => {
            const filePath = path.join(userToploginDir, file);
            const stat = await fsp.stat(filePath);

            // 从文件名中提取时间戳（如果格式为toplogin_YYYYMMDD_HHMMSS.json）
            const timestampMatch = file.match(/_(\d{8})_(\d{6})\.json$/);
            let timestamp = null;
            if (timestampMatch) {
                const dateStr = timestampMatch[1];  // YYYYMMDD
                const timeStr = timestampMatch[2];  // HHMMSS
                timestamp = new Date(
                    parseInt(dateStr.substring(0, 4)),  // 年
                    parseInt(dateStr.substring(4, 6)) - 1,  // 月 (月份从0开始)
                    parseInt(dateStr.substring(6, 8)),  // 日
                    parseInt(timeStr.substring(0, 2)),  // 时
                    parseInt(timeStr.substring(2, 4)),  // 分
                    parseInt(timeStr.substring(4, 6))   // 秒
                );
            }

            return {
                name: file,
                path: filePath,
                mtime: stat.mtime,
                timestamp: timestamp
            };
        });

        const fileInfoList = await Promise.all(fileInfoPromises);

        // 优先使用从文件名解析的时间戳，如果没有解析到时间戳，则使用文件修改时间
        let latestFile = fileInfoList[0];
        for (let i = 1; i < fileInfoList.length; i++) {
            const current = fileInfoList[i];
            const latestTime = latestFile.timestamp || latestFile.mtime;
            const currentTime = current.timestamp || current.mtime;

            if (currentTime > latestTime) {
                latestFile = current;
            }
        }

        // 目标路径
        const targetPath = path.join(dataDirPath, 'toplogin.json');

        const usedTime = latestFile.timestamp ? `文件名时间戳：${latestFile.timestamp}` : `最后修改时间：${latestFile.mtime}`;
        console.log(`找到最新的toplogin 文件：${latestFile.name}, ${usedTime}`);

        // 读取文件内容并检查格式
        const content = await fsp.readFile(latestFile.path, 'utf8');
        let textToWrite = content;

        // 检查是否为 Base64 编码
        if (isBase64Content(content)) {
            console.log(`检测到文件内容为 Base64 编码，正在进行解码...`);
            // 处理可能存在的 URL 编码（如 %2B / %2F / %3D）
            let cleanBase64 = content.trim();
            if (/%[0-9A-Fa-f]{2}/.test(cleanBase64)) {
                cleanBase64 = cleanBase64.replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
                console.log('检测到 URL 编码，已完成 URL 解码');
            }
            textToWrite = Buffer.from(cleanBase64, 'base64').toString('utf8');
            try {
                JSON.parse(textToWrite);
                console.log('解码后的内容为有效的 JSON 格式');
            } catch (jsonError) {
                console.error('解码后的内容不是有效的 JSON 格式:', jsonError.message);
            }
        } else {
            console.log('文件内容为普通文本格式');
        }

        // 统一用数据内部的 cache.serverTime 比较新旧；缺失时才退回文件时间
        const shareTime = extractTopLoginTime(textToWrite) || (latestFile.timestamp || latestFile.mtime).getTime();
        let localTime = null;
        try {
            const localText = await fsp.readFile(targetPath, 'utf8');
            localTime = extractTopLoginTime(localText) || (await fsp.stat(targetPath)).mtime.getTime();
        } catch (err) {
            localTime = null;
        }
        if (localTime && localTime >= shareTime) {
            console.log(`本地用户数据（${formatTopLoginTime(localTime)}）不比共享目录最新文件（${formatTopLoginTime(shareTime)}）旧，跳过覆盖`);
            return false;
        }

        await fsp.writeFile(targetPath, textToWrite, 'utf8');
        console.log(`toplogin.json 已更新为 ${formatTopLoginTime(shareTime)}${localTime ? `（原 ${formatTopLoginTime(localTime)}）` : ''}`);
        return true;
    } catch (error) {
        console.error('复制 toplogin.json文件时出错:', error.message);
        return false;
    }
}

// ==================== 全量数据后台定时更新 ====================

let fullDataTimer = null;
let isFullDataUpdating = false;

// 一轮后台检查：未过期时只是本地判断（秒级），过期才发条件请求，真正下完才替换文件
async function updateFullDataOnce() {
    if (isFullDataUpdating) {
        console.log('上一轮全量数据更新尚未结束，跳过本次检查');
        return;
    }
    isFullDataUpdating = true;
    fs.mkdirSync(dataDirPath, {recursive: true});
    const startedAt = Date.now();

    try {
        const updatedFlags = await Promise.all([
            checkAndUpdateNiceServantData(),
            checkAndUpdateNiceEventData(),
            checkAndUpdateNiceServantJpData(),
            checkAndUpdateNiceEventJpData(),
            checkAndUpdateNiceEquipData(),
            checkAndUpdateNiceEquipJpData(),
            checkAndUpdateRevivalShopsData(),
            checkAndUpdateRevivalShopsJpData()
        ]);

        // 礼装数据可能没更新，但 bond_ces.json 缺失（首次升级/删缓存）时也要重建
        await buildBondCECatalog();
        await downloadAllBondCEImages();

        // 概念礼装图鉴目录：礼装数据更新或目录缺失/过旧时重建，并补齐礼装头像
        const equipDataUpdated = !!(updatedFlags[4] || updatedFlags[5]);
        if (equipDataUpdated || isEquipCatalogOutdated(loadEquipCatalog())) {
            await buildEquipCatalog();
        }
        await downloadAllCEFaceImages();

        if (!updatedFlags.some(Boolean)) {
            console.log(`全量数据无需更新，本轮检查用时 ${((Date.now() - startedAt) / 1000).toFixed(1)} 秒`);
            return;
        }

        // 全量数据换成新版本了，重建依赖它的派生数据并补齐图片
        const fullServants = loadFullServantData();
        const servantData = loadBasicServantData();
        await rebuildDerivedData(servantData, fullServants);
        await downloadAllServantImages(servantData, fullServants);

        console.log(`全量数据更新完成，本轮总用时 ${((Date.now() - startedAt) / 1000).toFixed(1)} 秒`);
    } catch (err) {
        console.error('后台更新全量数据时出错:', err.message);
    } finally {
        isFullDataUpdating = false;
    }
}

/**
 * 启动全量数据的后台定时器：每 fullDataTimerInterval 分钟检查一次，
 * 只有距上次更新超过 fullDataCheckInterval 才实际下载
 */
function startFullDataUpdater() {
    if (fullDataTimer) return;

    const intervalMinutes = config.dataUpdate.fullDataTimerInterval || 60;
    console.log(`全量数据改为后台更新：每 ${intervalMinutes} 分钟检查一次，` +
        `超过 ${config.dataUpdate.fullDataCheckInterval} 分钟未更新才实际下载`);

    // 先查一次：本地数据新鲜时只是秒级判断，首次运行（本地没有全量数据）也能尽快把数据补上
    updateFullDataOnce();
    fullDataTimer = setInterval(() => updateFullDataOnce(), intervalMinutes * 60 * 1000);
}

module.exports = {
    downloadAllData,
    startFullDataUpdater,
    buildServantForms,
    resolveServantFaceAsset,
    resolveServantNarrowFigureAsset,
    downloadImage,
    closeDownloadAgents,
    buildConditionalHeaders,
    generateConsolidatedData,
    copyLatestToploginData,
    checkAndUpdateBasicServantJpData,
    checkAndUpdateBasicEventJpData,
    checkAndUpdateNiceServantJpData,
    checkAndUpdateNiceEventJpData,
    checkAndUpdateRevivalShopsData,
    checkAndUpdateRevivalShopsJpData,
    downloadAllBondCEImages,
    downloadAllCEFaceImages,
    cacheCECharaGraphImage,
    listCachedCECharaGraphIds,
    normalizeEquipImageLinks,
    replaceImageLinks
};

if (require.main === module) {
    (async () => {
        try {
            console.log('开始手动数据同步...');
            await downloadAllData();
            await updateFullDataOnce();
            console.log('手动数据同步完成');
        } catch (err) {
            console.error('手动数据同步失败:', err);
            process.exitCode = 1;
        } finally {
            closeDownloadAgents();
        }
    })();
}
