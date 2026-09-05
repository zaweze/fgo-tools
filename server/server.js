const express = require('express');
const compression = require('compression');
const path = require('path');
const {downloadAllData, startFullDataUpdater} = require('./downloadServantData');
const config = require('../config');
const fs = require('fs').promises;

const app = express();
app.use(compression());
app.use(express.json());
const PORT = config.server.port;

// 数据更新状态跟踪
let isDataUpdating = true; // 初始状态为正在更新

// 全局禁用缓存的中间件
app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
});

// API路由 - 提供数据更新状态
app.get('/api/data-status', (req, res) => {
    res.json({isUpdating: isDataUpdating});
});

// 动态注入版本号并发送 HTML
async function sendHtmlWithVersion(res, fileName) {
    try {
        const filePath = path.join(__dirname, config.paths.publicDir, fileName);
        let content = await fs.readFile(filePath, 'utf8');
        // 替换 {{v}} 占位符
        content = content.replace(/\{\{v\}\}/g, config.assetVersion);
        res.send(content);
    } catch (err) {
        console.error(`读取 HTML 文件失败: ${fileName}`, err);
        res.status(500).send('服务器内部错误');
    }
}

// 使用API路由
app.use('/api', require('./routes/api'));

// 主页路由 - 根据数据更新状态决定是否显示加载页面
app.get('/', async (req, res) => {
    if (isDataUpdating) {
        // 如果数据正在更新，显示加载页面
        await sendHtmlWithVersion(res, 'loading.html');
    } else {
        // 数据更新完成，显示主页面
        await sendHtmlWithVersion(res, 'index.html');
    }
});

// 设置静态文件目录（但排除index.html，它由路由处理）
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
app.listen(PORT, async () => {
    console.log(`服务器正在运行在 http://${config.server.host}:${PORT}`);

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

    await downloadAllData(onComplete, onBasicDataComplete);

    // 全量从者/活动数据不在启动流程里下载，交给后台定时器按周期检查并更新
    startFullDataUpdater();
});