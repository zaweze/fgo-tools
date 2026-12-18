const express = require('express');
const compression = require('compression');
const path = require('path');
const {downloadAllData, startFullDataUpdater} = require('./downloadServantData');
const {openInBrowser} = require('./openBrowser');
const config = require('../config');
const fs = require('fs').promises;
const fsSync = require('fs');
const buildInfo = require('./buildInfo').getBuildInfo();
const {renderHtml} = require('./htmlRenderer');
const {createVersionedModuleMiddleware} = require('./servedModules');
const {getDataRevision} = require('./dataRevision');
const {acquireInstanceLock} = require('./instanceLock');
const {probeAppVersion} = require('./portCheck');
const {ensureAppDirs} = require('./appPaths');

// 数据更新状态跟踪
let isDataUpdating = true; // 初始状态为正在更新

// 缓存策略按路由分别设置：数据接口允许浏览器重验证（304 省流量），
// 轮询接口必须 no-store，HTML 必须重验证才能拿到最新的 {{v}}
function setNoStore(res) {
    res.setHeader('Cache-Control', 'no-store');
}

function setMustRevalidate(res) {
    res.setHeader('Cache-Control', 'no-cache');
}

// 从者合并数据与礼装目录都就绪后，主页面才算可用（首次启动它们由后台全量更新生成）
function isDataReady() {
    return fsSync.existsSync(path.join(config.paths.dataDir, 'consolidated_servants.json'))
        && fsSync.existsSync(path.join(config.paths.dataDir, 'bond_ces.json'));
}

// 动态注入版本号并发送 HTML
async function sendHtmlWithVersion(res, fileName) {
    try {
        const filePath = path.join(config.paths.publicDir, fileName);
        let content = await fs.readFile(filePath, 'utf8');
        // 替换 {{v}} / {{appVersion}} / {{commit}} / {{buildTime}} 占位符
        content = renderHtml(content, buildInfo);
        // HTML 必须每次重验证，否则资源版本号更新后用户仍会拿到旧页面
        setMustRevalidate(res);
        res.send(content);
    } catch (err) {
        console.error(`读取 HTML 文件失败: ${fileName}`, err);
        res.status(500).send('服务器内部错误');
    }
}

function createApp() {
    const app = express();
    app.use(compression());
    app.use(express.json({limit: '50mb'}));

    // API路由 - 提供数据更新状态
    app.get('/api/data-status', (req, res) => {
        setNoStore(res);
        res.json({
            isUpdating: isDataUpdating,
            dataReady: isDataReady(),
            appVersion: buildInfo.version,
            ...getDataRevision()
        });
    });

    // 使用API路由
    app.use('/api', require('./routes/api'));

    // 主页路由 - 根据数据更新状态决定是否显示加载页面
    // 同时接管 /index.html：否则静态中间件会原样返回未替换 {{v}} 的文件
    app.get(['/', '/index.html'], async (req, res) => {
        if (isDataUpdating || !isDataReady()) {
            // 如果数据正在更新，显示加载页面
            await sendHtmlWithVersion(res, 'loading.html');
        } else {
            // 数据更新完成，显示主页面
            await sendHtmlWithVersion(res, 'index.html');
        }
    });

    // 设置静态文件目录（但排除index.html，它由路由处理）
    // 前端 JS 模块：按资源版本重写相对 import 的 ?v= 参数，保证入口与子模块缓存键一致
    app.use(createVersionedModuleMiddleware({
        publicDir: config.paths.publicDir,
        assetVersion: buildInfo.assetVersion
    }));
    app.use(express.static(config.paths.publicDir, {
        // 设置index选项为false，禁用自动提供index.html作为默认文件
        index: false,
        maxAge: 0 // 开发阶段禁用缓存
    }));

    // 设置图片静态文件目录（public/images 下同时有 servants 与 ces）
    app.use('/images', express.static(config.paths.imagesRoot, {
        maxAge: '7d', // 7天缓存（7 * 24 * 60 * 60 秒）
        immutable: true // 在此期间浏览器绝对不会重新请求
    }));

    return app;
}

const app = createApp();
const PORT = Number(config.server.port) || 3001;
const bindHost = config.server.bindHost || '0.0.0.0';

function listen(appInstance, port, host) {
    return new Promise((resolve, reject) => {
        const server = appInstance.listen(port, host);
        server.once('listening', () => resolve(server));
        server.once('error', reject);
    });
}

function openLocalPage(port) {
    if (!config.server.openBrowser) return;
    const localUrl = `http://localhost:${port}`;
    console.log(`正在用默认浏览器打开 ${localUrl}`);
    openInBrowser(localUrl);
}

async function startServer() {
    // 干净机器上 data/images 目录不存在，先创建再下载
    ensureAppDirs(config.paths);

    let lock = null;
    if (config.server.singleInstance) {
        const lockPath = path.join(config.paths.storageRoot, 'fgo-tools.lock');
        lock = acquireInstanceLock(lockPath, {port: PORT});
        if (!lock.acquired) {
            console.log(`检测到已有实例正在运行（PID ${lock.pid}，端口 ${lock.port || PORT}），不再重复启动。`);
            openLocalPage(lock.port || PORT);
            return null;
        }
        process.once('exit', () => lock.release());
        for (const signal of ['SIGINT', 'SIGTERM']) {
            process.once(signal, () => {
                lock.release();
                process.exit(0);
            });
        }
    }

    let server;
    try {
        server = await listen(app, PORT, bindHost);
    } catch (err) {
        // Windows 上已有实例监听 0.0.0.0 时，再绑定 127.0.0.1 返回的是 EACCES 而不是 EADDRINUSE
        if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
            const existing = await probeAppVersion(PORT);
            if (existing) {
                console.log(`端口 ${PORT} 上已有本应用在运行（v${existing.version}），直接打开页面。`);
                openLocalPage(PORT);
                if (lock && lock.release) lock.release();
                return null;
            }
            console.error(`无法监听 ${bindHost}:${PORT}：端口已被其他程序占用或权限不足。请关闭占用进程，或设置环境变量 PORT 使用其他端口。`);
            if (lock && lock.release) lock.release();
            process.exitCode = 1;
            return null;
        }
        if (lock && lock.release) lock.release();
        throw err;
    }

    console.log(`FGO 从者列表 v${buildInfo.version} (${buildInfo.commit}${buildInfo.dirty ? '-dirty' : ''})，资源版本 ${buildInfo.assetVersion}`);
    console.log(`服务器正在监听 ${bindHost}:${PORT}（本机访问 http://localhost:${PORT}）`);
    console.log(`应用根目录：${config.paths.appRoot}`);
    console.log(`数据目录：${config.paths.dataDir}`);

    // 基础数据下载完成后更新状态
    const onBasicDataComplete = () => {
        isDataUpdating = false;
        console.log('基础数据更新完成，服务器现在可用');
    };

    // 所有下载任务完成后
    const onComplete = () => {
        console.log('所有下载任务完成！');
    };

    if (config.server.skipDataUpdate) {
        console.log('SKIP_DATA_UPDATE=1：跳过启动数据下载与后台更新');
        isDataUpdating = false;
    } else {
        // 服务器启动后，开始下载数据
        console.log('开始下载最新数据...');
        await downloadAllData(onComplete, onBasicDataComplete);

        // 全量从者/活动数据不在启动流程里下载，交给后台定时器按周期检查并更新
        startFullDataUpdater();
        // 下载失败时 onBasicDataComplete 不会被调用，这里兜底释放加载页，避免永远停在加载中
        if (isDataUpdating) {
            isDataUpdating = false;
            console.warn('基础数据未能全部就绪，服务器仍可访问；请检查网络后重启或等待后台更新');
        }
    }

    // 启动流程结束、数据已就绪，再打开页面，避免落在数据加载页
    openLocalPage(PORT);
    return server;
}

if (require.main === module) {
    if (process.argv.includes('--version') || process.argv.includes('-v')) {
        console.log(`fgo-tools v${buildInfo.version} (${buildInfo.commit}${buildInfo.dirty ? '-dirty' : ''})`);
    } else {
        startServer().catch((err) => {
            console.error('服务器启动失败:', err);
            process.exitCode = 1;
        });
    }
}

module.exports = {app, createApp, startServer, buildInfo};
