const appPaths = require('./server/appPaths');

module.exports = {
    // 服务器配置
    server: {
        port: process.env.PORT || 3001,
        // 日志展示用的主机名（对外展示，不代表实际绑定地址）
        host: process.env.HOST || 'localhost',
        // 实际监听地址：开发环境默认监听所有网卡便于局域网访问；
        // 打包版（SEA / 便携包）默认只监听本机，避免无鉴权服务暴露到局域网；需要局域网访问时设置 BIND_HOST=0.0.0.0
        bindHost: process.env.BIND_HOST || (appPaths.isPackaged ? '127.0.0.1' : '0.0.0.0'),
        // 启动完成后是否自动用默认浏览器打开页面：
        // OPEN_BROWSER=0 关闭；=1 强制开启；不设置时 npm run dev（nodemon 反复重启）不打开
        openBrowser: (() => {
            if (process.env.OPEN_BROWSER === '0') return false;
            if (process.env.OPEN_BROWSER === '1') return true;
            return process.env.npm_lifecycle_event !== 'dev';
        })(),
        // 跳过启动时的数据下载/更新（离线演示、测试或已有本地数据时可用）
        skipDataUpdate: process.env.SKIP_DATA_UPDATE === '1',
        // 单实例：打包版默认启用；开发环境可设置 SINGLE_INSTANCE=1 启用
        singleInstance: appPaths.isPackaged || process.env.SINGLE_INSTANCE === '1'
    },

    // API 数据源配置
    api: {
        baseUrl: 'https://api.atlasacademy.io',
        // 下载时声明的可接受编码：不声明的话服务端会返回明文（全量从者约 59MB），
        // 声明后同一份数据以 zstd 返回约 1.8MB。Node 不支持的编码会被自动剔除。
        acceptEncoding: 'zstd, br, gzip, deflate',
        // 是否启用条件请求（If-Modified-Since），服务端内容未变化时直接拿 304，零流量
        useConditionalRequest: true,
        endpoints: {
            basicServant: '/export/CN/basic_servant.json',
            basicEvent: '/export/CN/basic_event.json',
            basicServantJp: '/export/JP/basic_servant.json',
            basicEventJp: '/export/JP/basic_event.json',
            niceServant: '/export/CN/nice_servant.json',
            niceEvent: '/export/CN/nice_event.json',
            niceServantJp: '/export/JP/nice_servant.json',
            niceEventJp: '/export/JP/nice_event.json',
            niceEquip: '/export/CN/nice_equip.json',
            niceEquipJp: '/export/JP/nice_equip.json',
            revivalShops: '/nice/CN/shop/search?type=revivalItem&limit=2000',
            revivalShopsJp: '/nice/JP/shop/search?type=revivalItem&limit=2000',
            questDetail: '/nice/CN/quest/'
        }
    },

    // 数据更新策略
    dataUpdate: {
        // 基础数据检查文件更新的时间间隔（分钟）
        checkInterval: 720,
        // 全量数据检查文件更新的时间间隔（分钟）
        fullDataCheckInterval: 720,
        // 后台定时器检查全量数据的周期（分钟）：启动阶段不下载全量数据，只按这个周期检查是否过期
        fullDataTimerInterval: 60,
        // 并发下载数量限制
        concurrencyLimit: 15,
        // 请求延迟（毫秒）
        requestDelay: 100,
        // 详情数据请求延迟（毫秒）
        detailRequestDelay: 200,
        // 单个请求的超时时间（毫秒）
        requestTimeout: 60000,
        // 单个请求失败后的额外重试次数
        retryCount: 2,
        // keep-alive 连接池上限（图片数量上千，避免每张都重新 TLS 握手）
        maxSockets: 16
    },

    // 文件路径配置：统一由 server/appPaths.js 解析成绝对路径
    paths: {
        appRoot: appPaths.appRoot,
        storageRoot: appPaths.storageRoot,
        dataDir: appPaths.dataDir,
        servantDetailsDir: appPaths.servantDetailsDir,
        publicDir: appPaths.publicDir,
        imagesRoot: appPaths.imagesRoot,
        imagesDir: appPaths.imagesDir,
        cesImagesDir: appPaths.cesImagesDir,
        configLocalPath: appPaths.configLocalPath
    },
    capture: {
        proxyPort: Number(process.env.CAPTURE_PROXY_PORT) || 8899
    }
};
