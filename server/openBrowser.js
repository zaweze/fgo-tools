// 用系统默认浏览器打开页面
//
// 只在服务器启动流程结束时调用；没有图形环境、命令不可用或用户取消时
// 只记录一条警告，不能影响服务本身继续运行。

const {spawn} = require('child_process');

/**
 * 构造各平台的打开命令（独立出来便于单元测试）
 * @param {string} url
 * @param {string} [platform] 默认取当前平台
 * @returns {{command: string, args: string[]}}
 */
function buildCommand(url, platform = process.platform) {
    if (platform === 'win32') {
        // start 是 cmd 的内建命令；第一个参数是窗口标题，必须留空占位，否则 URL 会被当成标题
        return {command: 'cmd', args: ['/c', 'start', '', url]};
    }
    if (platform === 'darwin') {
        return {command: 'open', args: [url]};
    }
    return {command: 'xdg-open', args: [url]};
}

/**
 * 在默认浏览器中打开指定地址
 * @param {string} url
 */
function openInBrowser(url) {
    const {command, args} = buildCommand(url);
    try {
        // detached + unref：浏览器进程不随服务器退出而结束
        const child = spawn(command, args, {detached: true, stdio: 'ignore'});
        child.on('error', (err) => {
            console.warn(`自动打开浏览器失败，可手动访问 ${url}:`, err.message);
        });
        child.unref();
    } catch (err) {
        console.warn(`自动打开浏览器失败，可手动访问 ${url}:`, err.message);
    }
}

module.exports = {openInBrowser, buildCommand};
