const express = require('express');
const path = require('path');
const fs = require('fs');
const fsp = require('fs').promises;
const JSONStream = require('JSONStream');

const router = express.Router();

// --- 内存缓存机制 ---
let dataVersion = 0; // 新增：内存标记数据版本，每次修改标记时自增，确保 ETag 绝对发生变化，避开 304 缓存未更新问题

let servantsCache = {
    data: null,
    mtimeSum: 0 // 关联文件的最后修改时间总和
};

let userCache = {
    data: null,
    mtime: 0
};

// 辅助函数：获取文件的最后修改时间（如果不存则返回 0）
async function getFileMtime(filePath) {
    try {
        const stats = await fsp.stat(filePath);
        return stats.mtimeMs;
    } catch (err) {
        return 0;
    }
}

const crypto = require('crypto');

async function getCurrentServantsMtimeSum() {
    const consolidatedPath = path.join(__dirname, '../../data/consolidated_servants.json');
    const topPath = path.join(__dirname, '../../data/toplogin.json');
    const markedPath = path.join(__dirname, '../../data/marked_friendship.json');
    
    const [consolidatedMtime, topMtime, markedMtime] = await Promise.all([
        getFileMtime(consolidatedPath),
        getFileMtime(topPath),
        getFileMtime(markedPath)
    ]);
    
    return consolidatedMtime + topMtime + markedMtime;
}
// ------------------

// API 路由 - 提供从者数据
router.get('/servants', async (req, res) => {
    try {
        const currentMtimeSum = await getCurrentServantsMtimeSum();
        
        // 生成 ETag (基于修改时间总和和内存版本号的哈希)
        const eTag = crypto.createHash('md5').update(`${currentMtimeSum}-${dataVersion}`).digest('hex');
        
        // 设置缓存相关的响应头
        res.setHeader('ETag', eTag);
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');

        // 检查客户端请求 of ETag，如果匹配则返回 304 Not Modified
        if (req.headers['if-none-match'] === eTag) {
            console.log('API: ⚡ 客户端端数据未修改，返回 304 Not Modified');
            return res.status(304).end();
        }

        // 如果服务器内存缓存有效（即使 ETag 没命中，比如服务器重启或不同客户端），直接返回内存数据
        if (servantsCache.data && servantsCache.mtimeSum === currentMtimeSum && currentMtimeSum > 0) {
            console.log('API: ⚡ 从内存缓存高速返回从者数据');
            return res.json(servantsCache.data);
        }

        console.log('API: 🔄 重新读取并构建从者数据缓存...');

        // 1. 读取预先合并好的基础从者数据 (包含基础数据, 额外特性, bondGrowth)
        const consolidatedDataPath = path.join(__dirname, '../../data/consolidated_servants.json');
        let consolidatedServants = [];
        try {
            const data = await fsp.readFile(consolidatedDataPath, 'utf8');
            consolidatedServants = JSON.parse(data);
        } catch (err) {
            console.error('无法读取 consolidated_servants.json:', err.message);
            return res.status(500).json({error: '从者基础数据未准备好，请检查服务器启动状态'});
        }

        // 2. 从 toplogin 数据中提取 userSvtCollection (用户从者数据) 与 userSvtGrand (冠位从者设定数据)
        const userSvtCollectionMap = new Map();
        const grandSvtSet = new Set();
        const toploginDataPath = path.join(__dirname, '../../data/toplogin.json');
        
        // 检查 toplogin.json 是否存在
        const hasToplogin = await getFileMtime(toploginDataPath) > 0;
        
        if (hasToplogin) {
            // 首先流式读取并解析常规从者数据
            const collectionStream = fs.createReadStream(toploginDataPath, {encoding: 'utf8'});
            const collectionParser = JSONStream.parse(['cache', 'replaced', 'userSvtCollection', true]);

            collectionParser.on('data', function (item) {
                userSvtCollectionMap.set(item.svtId, {
                    friendship: Number(item.friendship) || 0,
                    friendshipRank: Number(item.friendshipRank) || 0,
                    friendshipExceedCount: Number(item.friendshipExceedCount) || 0,
                    status: String(item.status || '0')
                });
            });

            await new Promise((resolve, reject) => {
                collectionParser.on('end', resolve);
                collectionParser.on('error', reject);
                collectionStream.pipe(collectionParser);
            });

            // 紧接着流式读取并解析冠位从者设定数据
            const grandStream = fs.createReadStream(toploginDataPath, {encoding: 'utf8'});
            const grandParser = JSONStream.parse(['cache', 'replaced', 'userSvtGrand', true]);

            grandParser.on('data', function (item) {
                if (item.grandSvt === 1 || item.grandSvt === '1') {
                    grandSvtSet.add(item.svtId.toString());
                }
            });

            await new Promise((resolve, reject) => {
                grandParser.on('end', resolve);
                grandParser.on('error', reject);
                grandStream.pipe(grandParser);
            });
        }

        const markedPath = path.join(__dirname, '../../data/marked_friendship.json');
        let markedData = {};
        try {
            const fileData = await fsp.readFile(markedPath, 'utf8');
            markedData = JSON.parse(fileData);
        } catch (err) {
            // 不存在或解析出错
        }

        let isMarkedDataChanged = false;

        // 3. 构建最终的返回数据
        const finalServantsData = consolidatedServants.map(servant => {
            const userSvtCollection = userSvtCollectionMap.get(servant.id.toString());
            let friendship = Number(userSvtCollection?.friendship || 0);
            let friendshipRank = Number(userSvtCollection?.friendshipRank || 0);
            let isMarkedUpgrade = false;

            const markedInfo = markedData[servant.id.toString()];
            if (markedInfo) {
                // 如果标记等级高于原始游戏等级，则采用标记数据
                if (markedInfo.friendshipRank > friendshipRank) {
                    friendshipRank = markedInfo.friendshipRank;
                    friendship = markedInfo.friendship;
                    isMarkedUpgrade = true;
                } else {
                    // 若不高于，则清除对应标记
                    delete markedData[servant.id.toString()];
                    isMarkedDataChanged = true;
                }
            }

            return {
                ...servant,
                friendship: friendship,
                friendshipRank: friendshipRank,
                friendshipExceedCount: Number(userSvtCollection?.friendshipExceedCount || 0),
                status: String(userSvtCollection?.status || '0'),
                isGrandSvt: grandSvtSet.has(servant.id.toString()),
                isMarkedUpgrade: isMarkedUpgrade
                // bondGrowth 和 traitAdd 等已经在 consolidated_servants.json 中了
            };
        });

        // 如果标记数据发生了自清洗，写回文件
        if (isMarkedDataChanged) {
            try {
                await fsp.writeFile(markedPath, JSON.stringify(markedData, null, 4), 'utf8');
            } catch (err) {
                console.error('自清洗标记牵绊数据保存失败:', err);
            }
        }

        // 4. 更新内存缓存
        servantsCache = {
            data: finalServantsData,
            mtimeSum: currentMtimeSum
        };

        res.json(finalServantsData);
    } catch (error) {
        console.error('读取从者数据时出错:', error);
        res.status(500).json({error: '无法获取从者数据'});
    }
});

// API 路由 - 提供御主（用户）基础数据
router.get('/user', async (req, res) => {
    try {
        const toploginDataPath = path.join(__dirname, '../../data/toplogin.json');
        const currentMtime = await getFileMtime(toploginDataPath);
        
        // 如果缓存有效，直接返回内存数据
        if (userCache.data && userCache.mtime === currentMtime && currentMtime > 0) {
            console.log('API: ⚡ 从内存缓存高速返回用户数据');
            return res.json(userCache.data);
        }

        console.log('API: 🔄 重新读取并构建用户缓存...');

        // 读取 toplogin.json 文件
        const stream = fs.createReadStream(toploginDataPath, {encoding: 'utf8'});

        // 使用 JSONStream 流式解析大 JSON 文件，从 /cache/replaced/userGame/0/ 路径获取数据
        const parser = JSONStream.parse([
            'cache',
            'replaced',
            'userGame',
            '0' // 获取第一个用户数据
        ]);

        let userData = null;

        parser.on('data', function (item) {
            // 存储用户游戏数据
            userData = item;
        });

        // 等待解析完成
        await new Promise((resolve, reject) => {
            parser.on('end', resolve);
            parser.on('error', reject);
            stream.pipe(parser);
        });

        if (!userData) {
            return res.status(404).json({error: '未找到用户数据'});
        }

        // 提取用户基础信息
        const userInfo = {
            userId: userData.userId || null,
            name: userData.name || '未命名',
            biliUid: Number(userData.appuid) || null,        // Bilibili UID（转为数字）
            biliName: userData.appname || null,
            lv: Number(userData.lv) || 0,                    // 等级（转为数字）
            costMax: Number(userData.costMax) || 0,          // Cost 上限（转为数字）
            last_ac_time: Number(userData.last_ac_time) || null,  // 最后访问时间（转为数字）
        };

        // 更新缓存
        userCache = {
            data: userInfo,
            mtime: currentMtime
        };

        res.json(userInfo);
    } catch (error) {
        console.error('读取用户数据时出错:', error);
        res.status(500).json({error: '无法获取用户数据'});
    }
});

// API 路由 - 写入从者标记升级数据
router.post('/mark-friendship', async (req, res) => {
    try {
        const { svtId, friendshipRank, friendship } = req.body;
        if (!svtId || friendshipRank === undefined || friendship === undefined) {
            return res.status(400).json({ error: '缺少必要参数 svtId, friendshipRank 或 friendship' });
        }

        const markedPath = path.join(__dirname, '../../data/marked_friendship.json');
        let markedData = {};
        try {
            const fileData = await fsp.readFile(markedPath, 'utf8');
            markedData = JSON.parse(fileData);
        } catch (err) {
            // 文件不存在则置空
        }

        markedData[svtId.toString()] = {
            friendshipRank: Number(friendshipRank),
            friendship: Number(friendship)
        };

        await fsp.writeFile(markedPath, JSON.stringify(markedData, null, 4), 'utf8');
        
        // 强制失效从者数据缓存，确保下一次 GET 重新计算
        servantsCache.data = null;
        dataVersion++; // 自增版本号以更新 ETag

        res.json({ success: true });
    } catch (error) {
        console.error('保存标记牵绊数据出错:', error);
        res.status(500).json({ error: '无法保存标记数据' });
    }
});

// API 路由 - 撤销从者标记升级数据
router.delete('/mark-friendship', async (req, res) => {
    try {
        const { svtId } = req.body;
        if (!svtId) {
            return res.status(400).json({ error: '缺少必要参数 svtId' });
        }

        const markedPath = path.join(__dirname, '../../data/marked_friendship.json');
        let markedData = {};
        try {
            const fileData = await fsp.readFile(markedPath, 'utf8');
            markedData = JSON.parse(fileData);
        } catch (err) {
            // 文件不存在
        }

        if (markedData[svtId.toString()]) {
            delete markedData[svtId.toString()];
            await fsp.writeFile(markedPath, JSON.stringify(markedData, null, 4), 'utf8');
        }

        // 强制失效从者数据缓存
        servantsCache.data = null;
        dataVersion++; // 自增版本号以更新 ETag

        res.json({ success: true });
    } catch (error) {
        console.error('撤销标记牵绊数据出错:', error);
        res.status(500).json({ error: '无法撤销标记数据' });
    }
});

module.exports = router;