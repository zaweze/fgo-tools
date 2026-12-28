// 本地手动批量图片下载脚本。
// 不参与服务启动、后台更新或 API 运行；只通过 node 直接执行。
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const config = require('../config');
const {loadEquipCatalog} = require('./equipCatalog');
const {downloadImage, closeDownloadAgents} = require('./downloadServantData');

const SERVANT_IMAGE_TYPES = [
    {field: 'charaGraph', dir: 'charaGraph'},
    {field: 'faces', dir: 'faces'},
    {field: 'narrowFigure', dir: 'narrowFigure'},
    {field: 'charaFigure', dir: 'charaFigure'}
];
const IMAGE_BUCKETS = ['ascension', 'costume'];
const MAX_CONCURRENCY = 32;

function safeFilePart(value) {
    return String(value).replace(/[^0-9A-Za-z._-]/g, '_');
}

function loadServantDatasets(dataDir = config.paths.dataDir) {
    const sources = [
        {label: 'CN', fileName: 'nice_servants_full.json'},
        {label: 'JP', fileName: 'nice_servants_jp_full.json'}
    ];
    const datasets = [];
    for (const source of sources) {
        const filePath = path.join(dataDir, source.fileName);
        if (!fs.existsSync(filePath)) {
            console.warn(`未找到从者全量数据：${source.fileName}，跳过 ${source.label}`);
            continue;
        }
        try {
            const servants = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (!Array.isArray(servants)) throw new Error('根节点不是数组');
            datasets.push({label: source.label, servants});
        } catch (err) {
            console.warn(`读取 ${source.fileName} 失败，跳过 ${source.label}：${err.message}`);
        }
    }
    return datasets;
}

function buildServantImageTasks(datasets, imageRoot = config.paths.imagesDir) {
    const tasks = new Map();
    for (const dataset of datasets || []) {
        const servants = Array.isArray(dataset && dataset.servants) ? dataset.servants : [];
        for (const servant of servants) {
            if (!servant || servant.id === undefined || servant.id === null) continue;
            const id = safeFilePart(servant.id);
            const extraAssets = servant.extraAssets || {};
            for (const type of SERVANT_IMAGE_TYPES) {
                const fields = [
                    {field: type.field, change: false},
                    {field: `${type.field}Change`, change: true}
                ];
                for (const {field, change} of fields) {
                    const source = extraAssets[field];
                    if (!source || typeof source !== 'object') continue;
                    for (const bucket of IMAGE_BUCKETS) {
                        const variants = source[bucket];
                        if (!variants || typeof variants !== 'object') continue;
                        for (const [key, url] of Object.entries(variants)) {
                            if (typeof url !== 'string' || !url) continue;
                            const fileName = `${id}_${bucket}_${safeFilePart(key)}${change ? '_change' : ''}.png`;
                            const filePath = path.join(imageRoot, type.dir, fileName);
                            if (tasks.has(filePath)) continue;
                            tasks.set(filePath, {
                                url,
                                filePath,
                                category: `servant:${field}`
                            });
                        }
                    }
                }
            }
        }
    }
    return [...tasks.values()];
}

function buildEquipImageTasks(catalog, imageRoot = config.paths.cesImagesDir) {
    const tasks = new Map();
    const entries = Array.isArray(catalog && catalog.ces) ? catalog.ces : [];
    for (const ce of entries) {
        if (!ce || ce.id === undefined || ce.id === null) continue;
        const id = String(ce.id);
        if (ce.face) {
            const fileName = path.basename(ce.faceLocal || `f_${id}.png`);
            const filePath = path.join(imageRoot, fileName);
            if (!tasks.has(filePath)) {
                tasks.set(filePath, {
                    url: ce.face,
                    filePath,
                    category: 'equip:face'
                });
            }
        }
        if (ce.charaGraph) {
            const filePath = path.join(imageRoot, `cg_${id}.png`);
            if (!tasks.has(filePath)) {
                tasks.set(filePath, {
                    url: ce.charaGraph,
                    filePath,
                    category: 'equip:charaGraph'
                });
            }
        }
    }
    return [...tasks.values()];
}

function resolveConcurrency(value = process.env.IMAGE_DOWNLOAD_CONCURRENCY) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 1) {
        return Math.min(Math.floor(parsed), MAX_CONCURRENCY);
    }
    const configured = Number(config.dataUpdate.concurrencyLimit) || 15;
    return Math.max(1, Math.min(Math.floor(configured), MAX_CONCURRENCY));
}

async function prepareDirectories(tasks) {
    const directories = new Set(tasks.map(task => path.dirname(task.filePath)));
    for (const directory of directories) {
        await fsp.mkdir(directory, {recursive: true});
    }
}

async function runDownloadBatch(tasks, options = {}) {
    const concurrency = Math.max(1, Math.floor(Number(options.concurrency) || resolveConcurrency()));
    const delay = Math.max(0, Number(options.delay) || 0);
    const download = options.downloadImage || downloadImage;
    const total = tasks.length;
    let successCount = 0;
    let skippedCount = 0;
    let failCount = 0;
    let completed = 0;
    let lastReported = 0;

    for (let i = 0; i < total; i += concurrency) {
        const chunk = tasks.slice(i, i + concurrency);
        await Promise.all(chunk.map(async task => {
            try {
                try {
                    await fsp.access(task.filePath);
                    skippedCount++;
                } catch {
                    await download(task.url, task.filePath);
                    successCount++;
                }
            } catch (err) {
                failCount++;
                console.warn(`下载失败：${task.filePath}（${err.message}）`);
            } finally {
                completed++;
            }
        }));

        if (completed - lastReported >= 100) {
            lastReported = completed;
            console.log(`进度：${completed}/${total}，新下载 ${successCount}，已存在 ${skippedCount}，失败 ${failCount}`);
        }
        if (i + concurrency < total && delay > 0) {
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }

    return {
        total,
        successCount,
        skippedCount,
        failCount
    };
}

async function main() {
    const startedAt = Date.now();
    const datasets = loadServantDatasets();
    const servantTasks = buildServantImageTasks(datasets);

    let catalog = loadEquipCatalog();
    if (!catalog) {
        console.warn('未找到 data/equip_catalog.json，跳过概念礼装图片；请先执行数据同步。');
    }
    const equipTasks = buildEquipImageTasks(catalog);
    const tasks = [...servantTasks, ...equipTasks];

    console.log(`从者数据源：${datasets.map(dataset => dataset.label).join(', ') || '无'}`);
    console.log(`从者图片任务：${servantTasks.length}，概念礼装图片任务：${equipTasks.length}，合计：${tasks.length}`);
    console.log(`从者图片目录：${config.paths.imagesDir}`);
    console.log(`概念礼装图片目录：${config.paths.cesImagesDir}`);
    if (tasks.length === 0) {
        console.warn('没有可下载的图片。');
        process.exitCode = 1;
        return;
    }

    const categoryCounts = new Map();
    for (const task of tasks) {
        categoryCounts.set(task.category, (categoryCounts.get(task.category) || 0) + 1);
    }
    for (const [category, count] of categoryCounts) {
        console.log(`  ${category}: ${count}`);
    }

    await prepareDirectories(tasks);
    const concurrency = resolveConcurrency();
    const delay = Number(config.dataUpdate.requestDelay) || 0;
    console.log(`并发限制：${concurrency}${delay > 0 ? `，批次间隔：${delay}ms` : ''}`);
    console.log('开始下载...');

    const summary = await runDownloadBatch(tasks, {concurrency, delay});
    console.log(
        `完成：新下载 ${summary.successCount}，已存在 ${summary.skippedCount}，` +
        `失败 ${summary.failCount}，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)} 秒`
    );
    if (summary.failCount > 0) {
        process.exitCode = 1;
    }
}

if (require.main === module) {
    main()
        .catch(err => {
            console.error('批量图片下载失败：', err);
            process.exitCode = 1;
        })
        .finally(() => closeDownloadAgents());
}

module.exports = {
    loadServantDatasets,
    buildServantImageTasks,
    buildEquipImageTasks,
    resolveConcurrency,
    runDownloadBatch
};
