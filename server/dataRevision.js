// 数据版本：由数据文件的大小与修改时间汇总出的短哈希，以及最近数据更新时间
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const DATA_FILES = [
    'basic_servant.json',
    'basic_servant_jp.json',
    'basic_event.json',
    'basic_event_jp.json',
    'consolidated_servants.json',
    'consolidated_servants_jp.json',
    'revival_shops.json',
    'revival_shops_jp.json',
    'bond_ces.json',
    'toplogin.json'
];

function getDataRevision(dataDir = config.paths.dataDir) {
    const parts = [];
    let latest = 0;
    for (const name of DATA_FILES) {
        const filePath = path.join(dataDir, name);
        try {
            const stat = fs.statSync(filePath);
            parts.push(`${name}:${stat.size}:${stat.mtimeMs}`);
            if (stat.mtimeMs > latest) latest = stat.mtimeMs;
        } catch (err) {
            parts.push(`${name}:missing`);
        }
    }
    const revision = crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 10);
    return {
        dataRevision: revision,
        dataUpdatedAt: latest > 0 ? new Date(latest).toISOString() : null
    };
}

module.exports = {getDataRevision, DATA_FILES};
