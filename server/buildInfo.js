// 应用版本 / 构建信息 / 前端资源缓存键的唯一运行时来源
//
// - 应用版本：package.json 的 version（单一真源）
// - 构建信息：git 短 commit + dirty + buildTime（打包后回退到 public/build-info.json）
// - 资源缓存键：`版本-前端内容哈希`，改任何一个前端文件都会变化，不再需要手改 assetVersion
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {execFileSync} = require('child_process');
const appPaths = require('./appPaths');

const BUILD_INFO_FILE = 'build-info.json';
const FRONTEND_EXTENSIONS = new Set(['.js', '.mjs', '.css', '.html', '.ico']);

function listFrontendFiles(publicDir) {
    const files = [];
    const walk = (dir, rel) => {
        let entries;
        try {
            entries = fs.readdirSync(dir, {withFileTypes: true});
        } catch (err) {
            return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (entry.name === 'images' || entry.name === BUILD_INFO_FILE) continue;
            const full = path.join(dir, entry.name);
            const relPath = rel ? `${rel}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                walk(full, relPath);
            } else if (entry.isFile() && FRONTEND_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
                files.push({full, relPath});
            }
        }
    };
    walk(publicDir, '');
    return files;
}

function computeAssetHash(publicDir) {
    const hash = crypto.createHash('sha256');
    for (const file of listFrontendFiles(publicDir)) {
        hash.update(file.relPath);
        hash.update('\0');
        hash.update(fs.readFileSync(file.full));
        hash.update('\0');
    }
    return hash.digest('hex');
}

function readJsonFile(filePath) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
        return null;
    }
}

function readGitInfo(appRoot) {
    try {
        const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
            cwd: appRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 2000
        }).trim();
        if (!/^[0-9a-f]{4,40}$/i.test(commit)) return null;
        const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {
            cwd: appRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 2000
        });
        return {commit, dirty: status.trim().length > 0};
    } catch (err) {
        return null;
    }
}

/**
 * 计算构建信息。所有输入都可通过参数注入，便于测试。
 * @param {object} [options]
 * @param {string} [options.appRoot]
 * @param {string} [options.publicDir]
 * @param {string} [options.version] 不传时读 appRoot/package.json，再回退到仓库自带 package.json
 * @param {{commit:string,dirty:boolean}|null} [options.gitInfo] 传 null 表示没有 git
 * @param {Date|string} [options.now]
 */
function computeBuildInfo(options = {}) {
    const appRoot = path.resolve(options.appRoot || appPaths.appRoot);
    const publicDir = options.publicDir || path.join(appRoot, 'public');
    let version = options.version;
    if (!version) {
        const pkg = readJsonFile(path.join(appRoot, 'package.json'));
        version = pkg && pkg.version;
    }
    if (!version) {
        try {
            version = require('../package.json').version;
        } catch (err) {
            version = '0.0.0';
        }
    }
    version = String(version || '0.0.0');

    const fileInfo = readJsonFile(path.join(publicDir, BUILD_INFO_FILE));
    const gitInfo = Object.prototype.hasOwnProperty.call(options, 'gitInfo')
        ? options.gitInfo
        : readGitInfo(appRoot);
    const commit = (gitInfo && gitInfo.commit)
        || (fileInfo && typeof fileInfo.commit === 'string' && fileInfo.commit)
        || 'unknown';
    const dirty = gitInfo ? !!gitInfo.dirty : !!(fileInfo && fileInfo.dirty);
    const now = options.now instanceof Date ? options.now : (options.now ? new Date(options.now) : new Date());
    const buildTime = (typeof options.buildTime === 'string' && options.buildTime)
        || (fileInfo && typeof fileInfo.buildTime === 'string' && fileInfo.buildTime)
        || now.toISOString();
    const hash = computeAssetHash(publicDir);
    return {
        version,
        commit,
        dirty,
        buildTime,
        assetVersion: `${version}-${hash.slice(0, 8)}`
    };
}

let cachedBuildInfo = null;

function getBuildInfo() {
    if (!cachedBuildInfo) cachedBuildInfo = computeBuildInfo();
    return {...cachedBuildInfo};
}

function resetBuildInfoCache() {
    cachedBuildInfo = null;
}

module.exports = {
    BUILD_INFO_FILE,
    listFrontendFiles,
    computeAssetHash,
    computeBuildInfo,
    getBuildInfo,
    resetBuildInfoCache,
    readGitInfo
};
