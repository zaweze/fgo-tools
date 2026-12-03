// 用户数据（top login）内部时间：cache.serverTime（Unix 秒）
// 统一用它比较两份用户数据的新旧，避免依赖文件名/修改时间。
function extractTopLoginTime(text) {
    if (typeof text !== 'string' || !text) return null;
    const match = /"serverTime"\s*:\s*(\d{9,14})/.exec(text);
    if (match) {
        let value = Number(match[1]);
        if (value > 1e12) value = Math.floor(value / 1000);
        if (value > 1e9) return value * 1000;
    }
    try {
        const data = JSON.parse(text);
        const raw = data && data.cache && data.cache.serverTime;
        let value = Number(raw);
        if (!Number.isFinite(value) || value <= 0) return null;
        if (value > 1e12) value = Math.floor(value / 1000);
        return value > 1e9 ? value * 1000 : null;
    } catch (err) {
        return null;
    }
}

function formatTopLoginTime(ms) {
    if (!Number.isFinite(ms)) return '';
    return new Date(ms).toLocaleString('zh-CN', {hour12: false});
}

module.exports = {extractTopLoginTime, formatTopLoginTime};
