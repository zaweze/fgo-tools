// 单实例锁：打包版默认启用；锁文件记录 PID 与端口，进程异常退出留下的旧锁会被忽略并覆盖
const fs = require('fs');
const path = require('path');

function isProcessAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err && err.code === 'EPERM';
    }
}

function readLock(lockPath) {
    try {
        return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    } catch (err) {
        return null;
    }
}

function acquireInstanceLock(lockPath, options = {}) {
    const pid = options.pid || process.pid;
    const port = options.port;
    const isAlive = options.isAlive || isProcessAlive;
    const existing = readLock(lockPath);
    if (existing && Number(existing.pid) !== pid && isAlive(Number(existing.pid))) {
        return {
            acquired: false,
            pid: Number(existing.pid),
            port: Number(existing.port) || null
        };
    }
    try {
        fs.mkdirSync(path.dirname(lockPath), {recursive: true});
        fs.writeFileSync(lockPath, JSON.stringify({
            pid,
            port,
            startedAt: new Date().toISOString()
        }), 'utf8');
    } catch (err) {
        console.warn('写入单实例锁文件失败:', err.message);
    }
    return {
        acquired: true,
        pid,
        port,
        release: () => releaseInstanceLock(lockPath, pid)
    };
}

function releaseInstanceLock(lockPath, pid = process.pid) {
    const existing = readLock(lockPath);
    if (existing && Number(existing.pid) === Number(pid)) {
        try {
            fs.unlinkSync(lockPath);
        } catch (err) {
            // 已被其他进程清理
        }
    }
}

module.exports = {acquireInstanceLock, releaseInstanceLock, isProcessAlive, readLock};
