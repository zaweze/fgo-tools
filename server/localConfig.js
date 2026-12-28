// 本地配置：保存在项目根目录的 config.local.json。
// 配置项默认为空，页面弹窗负责选择；相关功能在真正需要时再检查并提示。
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const appPaths = require('./appPaths');

const DEFAULT_CONFIG_PATH = appPaths.configLocalPath;
const FIELDS = ['topLoginDir', 'adbPath', 'proxyUrl'];
const DEFAULTS = Object.freeze({
    topLoginDir: '',
    adbPath: '',
    proxyUrl: '',
    initialSetupDone: false
});

function normalizeLocalConfig(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const normalized = {
        topLoginDir: '',
        adbPath: '',
        proxyUrl: '',
        initialSetupDone: source.initialSetupDone === true
    };
    for (const field of FIELDS) {
        if (typeof source[field] === 'string') normalized[field] = source[field].trim();
    }
    return normalized;
}

function createLocalConfigStore(filePath = DEFAULT_CONFIG_PATH) {
    let cache = null;
    let writeQueue = Promise.resolve();

    const readFromDisk = () => {
        try {
            return normalizeLocalConfig(JSON.parse(fs.readFileSync(filePath, 'utf8')));
        } catch (err) {
            return {...DEFAULTS};
        }
    };

    const get = () => {
        if (!cache) cache = readFromDisk();
        return {...cache};
    };

    const save = (patch = {}) => {
        const task = writeQueue.then(async () => {
            const current = get();
            const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
            const merged = {...current};
            for (const field of FIELDS) {
                if (Object.prototype.hasOwnProperty.call(input, field) && input[field] !== undefined) {
                    merged[field] = typeof input[field] === 'string' ? input[field] : '';
                }
            }
            // 任意一次保存/关闭弹窗都表示首次配置流程已经完成
            merged.initialSetupDone = true;
            const next = normalizeLocalConfig(merged);
            const tmpPath = `${filePath}.tmp`;
            await fsp.writeFile(tmpPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
            try {
                await fsp.rename(tmpPath, filePath);
            } catch (err) {
                // Windows 下目标已存在时某些环境会拒绝覆盖，退回先删后改名
                try { await fsp.unlink(filePath); } catch (unlinkErr) { /* 目标不存在 */ }
                await fsp.rename(tmpPath, filePath);
            }
            cache = next;
            return {...next};
        });
        writeQueue = task.catch(() => {});
        return task;
    };

    return {
        get,
        save,
        getPath: () => filePath,
        clearCache: () => { cache = null; }
    };
}

const defaultStore = createLocalConfigStore();

module.exports = {
    createLocalConfigStore,
    normalizeLocalConfig,
    defaults: {...DEFAULTS},
    configPath: DEFAULT_CONFIG_PATH,
    get: defaultStore.get,
    save: defaultStore.save,
    clearCache: defaultStore.clearCache
};
