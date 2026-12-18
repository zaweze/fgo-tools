// 应用根目录与可写目录解析
//
// 开发环境：APP_ROOT = 仓库根目录，可写数据目录 = 仓库根目录。
// SEA 单 exe：APP_ROOT = exe 所在目录（可用 APP_ROOT 环境变量覆盖）。
// 便携包：启动器把 APP_ROOT 设为程序所在目录。
// 可写根目录选择顺序：FGO_DATA_DIR 环境变量 > APP_ROOT（可写时）> 用户数据目录（%LOCALAPPDATA%\fgo-tools 等）。
const fs = require('fs');
const path = require('path');

function isSeaRuntime() {
    try {
        return require('node:sea').isSea();
    } catch (err) {
        return false;
    }
}

function probeWritable(dir) {
    try {
        fs.mkdirSync(dir, {recursive: true});
        const probe = path.join(dir, `.fgo-write-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
        fs.writeFileSync(probe, '');
        fs.unlinkSync(probe);
        return true;
    } catch (err) {
        return false;
    }
}

function defaultFallbackRoot(env, platform) {
    const home = env.HOME || env.USERPROFILE || '';
    if (platform === 'win32') {
        const base = env.LOCALAPPDATA || (home ? path.join(home, 'AppData', 'Local') : path.join(home || '.', '.config'));
        return path.join(base, 'fgo-tools');
    }
    if (platform === 'darwin') {
        return path.join(home || '.', 'Library', 'Application Support', 'fgo-tools');
    }
    const xdg = env.XDG_DATA_HOME || path.join(home || '.', '.local', 'share');
    return path.join(xdg, 'fgo-tools');
}

function createAppPaths(options = {}) {
    const env = options.env || process.env;
    const platform = options.platform || process.platform;
    const scriptDir = options.scriptDir || __dirname;
    const repoRoot = path.resolve(options.repoRoot || path.resolve(scriptDir, '..'));
    const execPath = options.execPath || process.execPath;
    const isSea = options.isSea !== undefined ? options.isSea : isSeaRuntime();
    const appRootEnv = env.APP_ROOT ? path.resolve(env.APP_ROOT) : '';
    const isPackaged = isSea || !!appRootEnv;

    let appRoot;
    if (appRootEnv) appRoot = appRootEnv;
    else if (isSea) appRoot = path.dirname(execPath);
    else appRoot = repoRoot;

    const isWritable = typeof options.isWritable === 'function' ? options.isWritable : probeWritable;

    let storageRoot;
    if (env.FGO_DATA_DIR) {
        storageRoot = path.resolve(appRoot, env.FGO_DATA_DIR);
    } else if (isWritable(appRoot)) {
        storageRoot = appRoot;
    } else {
        storageRoot = defaultFallbackRoot(env, platform);
    }

    const dataDir = path.join(storageRoot, 'data');
    const imagesRoot = path.join(storageRoot, 'public', 'images');
    return {
        appRoot,
        storageRoot,
        dataDir,
        servantDetailsDir: path.join(dataDir, 'servant_details'),
        publicDir: path.join(appRoot, 'public'),
        imagesRoot,
        imagesDir: path.join(imagesRoot, 'servants'),
        cesImagesDir: path.join(imagesRoot, 'ces'),
        configLocalPath: path.join(storageRoot, 'config.local.json'),
        packageJsonPath: path.join(appRoot, 'package.json'),
        isPackaged,
        isSea
    };
}

// 首次运行/干净机器上 data、images 目录可能不存在，启动时一次性创建
function ensureAppDirs(paths) {
    const dirs = [paths.storageRoot, paths.dataDir, paths.imagesDir, paths.cesImagesDir];
    for (const dir of dirs) {
        fs.mkdirSync(dir, {recursive: true});
    }
}

module.exports = {
    createAppPaths,
    isSeaRuntime,
    probeWritable,
    defaultFallbackRoot,
    ensureAppDirs,
    ...createAppPaths()
};
