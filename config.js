module.exports = {
    // 静态资源版本号
    assetVersion: '6',

    // 服务器配置
    server: {
        port: process.env.PORT || 3000,
        host: process.env.HOST || 'localhost'
    },

    // API 数据源配置
    api: {
        baseUrl: 'https://api.atlasacademy.io',
        endpoints: {
            basicServant: '/export/CN/basic_servant.json',
            basicEvent: '/export/CN/basic_event.json',
            niceServant: '/export/CN/nice_servant.json',
            niceEvent: '/export/CN/nice_event.json',
            questDetail: '/nice/CN/quest/'
        }
    },

    // 数据更新策略
    dataUpdate: {
        // 检查文件更新的时间间隔（分钟）
        checkInterval: 30,
        // 并发下载数量限制
        concurrencyLimit: 15,
        // 请求延迟（毫秒）
        requestDelay: 100,
        // 详情数据请求延迟（毫秒）
        detailRequestDelay: 200
    },

    // 文件路径配置 - 修正路径，确保数据目录在项目根目录下
    paths: {
        dataDir: '../data',
        servantDetailsDir: '../data/servant_details',
        publicDir: '../public',
        imagesDir: '../public/images/servants',
        userToploginDir: '//localhost/toplogin'
    }
};