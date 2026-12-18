const express = require('express');
const compression = require('compression');
const path = require('path');
const {downloadAllData, startFullDataUpdater} = require('./downloadServantData');
const {openInBrowser} = require('./openBrowser');
const config = require('../config');
const fs = require('fs').promises;
const buildInfo = require('./buildInfo').getBuildInfo();
const {renderHtml} = require('./htmlRenderer');
const {createVersionedModuleMiddleware} = require('./servedModules');
const {getDataRevision} = require('./dataRevision');

const app = express();
app.use(compression());
app.use(express.json({limit: '50mb'}));
const PORT = config.server.port;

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

// API路由 - 提供数据更新状态
app.get('/api/data-status', (req, res) => {
    setNoStore(res);
    res.json({
        isUpdating: isDataUpdating,
        appVersion: buildInfo.version,
        ...getDataRevision()
    });
});

// 动态注入版本号并发送 HTML
async function sendHtmlWithVersion(res, fileName) {
    try {
        const filePath = path.join(__dirname, config.paths.publicDir, fileName);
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

// 使用API路由
app.use('/api', require('./routes/api'));

// 主页路由 - 根据数据更新状态决定是否显示加载页面
// 同时接管 /index.html：否则静态中间件会原样返回未替换 {{v}} 的文件
app.get(['/', '/index.html'], async (req, res) => {
    if (isDataUpdating) {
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
    publicDir: path.join(__dirname, config.paths.publicDir),
    assetVersion: buildInfo.assetVersion
}));
app.use(express.static(path.join(__dirname, config.paths.publicDir), {
    // 设置index选项为false，禁用自动提供index.html作为默认文件
    index: false,
    maxAge: 0 // 开发阶段禁用缓存
}));

// 设置图片静态文件目录
app.use('/images', express.static(path.join(__dirname, config.paths.imagesDir), {
    maxAge: '7d', // 7天缓存（7 * 24 * 60 * 60 秒）
    immutable: true // 在此期间浏览器绝对不会重新请求
}));

// 启动服务器
const bindHost = config.server.bindHost || '0.0.0.0';

app.listen(PORT, bindHost, async () => {
    console.log(`FGO 从者列表 v${buildInfo.version} (${buildInfo.commit}${buildInfo.dirty ? '-dirty' : ''})，资源版本 ${buildInfo.assetVersion}`);
    console.log(`服务器正在监听 ${bindHost}:${PORT}（本机访问 http://localhost:${PORT}）`);

    // 服务器启动后，开始下载数据
    console.log('开始下载最新数据...');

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
        await downloadAllData(onComplete, onBasicDataComplete);

        // 全量从者/活动数据不在启动流程里下载，交给后台定时器按周期检查并更新
        startFullDataUpdater();
    }

    // 启动流程结束、数据已就绪，再打开页面，避免落在数据加载页
    if (config.server.openBrowser) {
        const localUrl = `http://localhost:${PORT}`;
        console.log(`正在用默认浏览器打开 ${localUrl}`);
        openInBrowser(localUrl);
    }
});
