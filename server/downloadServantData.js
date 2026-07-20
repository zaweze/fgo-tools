const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const https = require('https');
const http = require('http');
const config = require('../config');

// 通用下载函数
function downloadFile(url, filePath) {
    return new Promise((resolve, reject) => {
        const fileName = path.basename(filePath);
        // console.log(`正在下载 ${fileName}...`); // Cleaned up spammy log

        const file = fs.createWriteStream(filePath);
        const client = url.startsWith('https') ? https : http;

        client.get(url, (response) => {
            if (response.statusCode === 200) {
                response.pipe(file);
                file.on('finish', () => {
                    file.close(() => {
                        // console.log(`${fileName} 下载完成`); // Cleaned up spammy log
                        resolve(true); // 返回是否是新下载的文件
                    });
                });
            } else {
                console.error(`下载 ${fileName} 失败，状态码: ${response.statusCode}`);
                fs.unlink(filePath, () => {
                }); // 删除可能创建的空文件
                reject(new Error(`HTTP ${response.statusCode}`));
            }
        }).on('error', (err) => {
            console.error(`下载 ${fileName} 时发生错误:`, err.message);
            fs.unlink(filePath, () => {
            }); // 删除可能创建的空文件
            reject(err);
        });
    });
}

// 替换文件中的图片链接
function replaceImageLinks(filePath) {
    return new Promise((resolve, reject) => {
        const fileName = path.basename(filePath);
        fs.readFile(filePath, 'utf8', (err, data) => {
            if (err) {
                console.error(`读取 ${fileName} 文件时出错`, err.message);
                reject(err);
                return;
            }
            const updatedData = data.replace(/\/CN\//g, '/JP/');
            fs.writeFile(filePath, updatedData, 'utf8', (err) => {
                if (err) {
                    console.error(`写入 ${fileName} 文件时出错`, err.message);
                    reject(err);
                }
                resolve();
            });
        });
    });
}

// 检查JSON文件是否有效
function isJsonFileValid(filePath) {
    try {
        const fileContent = fs.readFileSync(filePath, 'utf8');
        JSON.parse(fileContent);
        return true;
    } catch (jsonErr) {
        const fileName = path.basename(filePath);
        console.log(`${fileName} 文件JSON格式错误: ${jsonErr.message}`);
        return false;
    }
}

// 检查并更新基础从者数据
async function checkAndUpdateBasicServantData() {
    const filePath = path.join(__dirname, config.paths.dataDir, 'basic_servant.json');

    // 检查文件是否存在
    if (!fs.existsSync(filePath)) {
        console.log('基础从者数据文件不存在，开始下载...');
        await downloadBasicServantData(filePath);
        return;
    }

    // 检查文件的最后修改时间
    const stats = fs.statSync(filePath);
    const now = Date.now();
    const fileTime = stats.mtime.getTime();
    const diffMinutes = (now - fileTime) / (1000 * 60);

    // 检查JSON格式是否正确
    const isValidJson = isJsonFileValid(filePath);

    if (diffMinutes > config.dataUpdate.checkInterval || !isValidJson) {
        if (!isValidJson) {
            console.log('基础从者数据文件JSON格式不正确，开始重新下载...');
        } else {
            console.log(`基础从者数据文件已超过${config.dataUpdate.checkInterval}分钟未更新 (${diffMinutes.toFixed(1)} 分钟)，开始下载更新...`);
        }
        await downloadBasicServantData(filePath);
    } else {
        console.log(`基础从者数据文件更新时间不足${config.dataUpdate.checkInterval}分钟 (${diffMinutes.toFixed(1)} 分钟)，跳过下载`);
        // 即使不更新也要执行图片链接替换
        await replaceImageLinks(filePath);
    }
}

// 下载基础从者数据
async function downloadBasicServantData(filePath) {
    const url = config.api.baseUrl + config.api.endpoints.basicServant;

    try {
        await downloadFile(url, filePath);
        // 确保文件完全写入后再替换基础数据中的图片链接
        await replaceImageLinks(filePath);
    } catch (err) {
        console.error('下载基础从者数据时出错:', err.message);
    }
}

// 检查并更新基础活动数据
async function checkAndUpdateBasicEventData() {
    const filePath = path.join(__dirname, config.paths.dataDir, 'basic_event.json');

    // 检查文件是否存在
    if (!fs.existsSync(filePath)) {
        console.log('基础活动数据文件不存在，开始下载...');
        await downloadBasicEventData(filePath);
        return;
    }

    // 检查文件的最后修改时间
    const stats = fs.statSync(filePath);
    const now = Date.now();
    const fileTime = stats.mtime.getTime();
    const diffMinutes = (now - fileTime) / (1000 * 60);

    // 检查JSON格式是否正确
    const isValidJson = isJsonFileValid(filePath);

    if (diffMinutes > config.dataUpdate.checkInterval || !isValidJson) {
        if (!isValidJson) {
            console.log('基础活动数据文件JSON格式不正确，开始重新下载...');
        } else {
            console.log(`基础活动数据文件已超过${config.dataUpdate.checkInterval}分钟未更新 (${diffMinutes.toFixed(1)} 分钟)，开始下载更新...`);
        }
        await downloadBasicEventData(filePath);
    } else {
        console.log(`基础活动数据文件更新时间不足${config.dataUpdate.checkInterval}分钟 (${diffMinutes.toFixed(1)} 分钟)，跳过下载`);
        // 即使不更新也要执行图片链接替换
        await replaceImageLinks(filePath);
    }
}

// 下载基础活动数据
async function downloadBasicEventData(filePath) {
    const url = config.api.baseUrl + config.api.endpoints.basicEvent;

    try {
        await downloadFile(url, filePath);
        // 确保文件完全写入后再替换基础数据中的图片链接
        await replaceImageLinks(filePath);
    } catch (err) {
        console.error('下载基础活动数据时出错:', err.message);
    }
}

// 读取基础从者数据
function loadBasicServantData() {
    const servantDataPath = path.join(__dirname, config.paths.dataDir, 'basic_servant.json');
    return JSON.parse(fs.readFileSync(servantDataPath, 'utf8'));
}

// 检查并更新全量从者数据
async function checkAndUpdateNiceServantData() {
    const filePath = path.join(__dirname, config.paths.dataDir, 'nice_servants_full.json');

    if (!fs.existsSync(filePath)) {
        console.log('全量从者详细数据文件不存在，开始下载...');
        await downloadNiceServantData(filePath);
        return;
    }

    const stats = fs.statSync(filePath);
    const now = Date.now();
    const fileTime = stats.mtime.getTime();
    const diffMinutes = (now - fileTime) / (1000 * 60);
    const isValidJson = isJsonFileValid(filePath);

    if (diffMinutes > config.dataUpdate.checkInterval || !isValidJson) {
        if (!isValidJson) {
            console.log('全量从者详细数据文件JSON格式不正确，开始重新下载...');
        } else {
            console.log(`全量从者详细数据文件已超过${config.dataUpdate.checkInterval}分钟未更新 (${diffMinutes.toFixed(1)} 分钟)，开始下载更新...`);
        }
        await downloadNiceServantData(filePath);
    } else {
        console.log(`全量从者详细数据文件更新时间不足${config.dataUpdate.checkInterval}分钟 (${diffMinutes.toFixed(1)} 分钟)，跳过下载`);
        await replaceImageLinks(filePath);
    }
}

// 下载全量从者数据
async function downloadNiceServantData(filePath) {
    const url = config.api.baseUrl + config.api.endpoints.niceServant;
    try {
        await downloadFile(url, filePath);
        await replaceImageLinks(filePath);
    } catch (err) {
        console.error('下载全量从者数据时出错:', err.message);
    }
}

// 检查并更新全量活动数据
async function checkAndUpdateNiceEventData() {
    const filePath = path.join(__dirname, config.paths.dataDir, 'nice_events_full.json');

    if (!fs.existsSync(filePath)) {
        console.log('全量活动详细数据文件不存在，开始下载...');
        await downloadNiceEventData(filePath);
        return;
    }

    const stats = fs.statSync(filePath);
    const now = Date.now();
    const fileTime = stats.mtime.getTime();
    const diffMinutes = (now - fileTime) / (1000 * 60);
    const isValidJson = isJsonFileValid(filePath);

    if (diffMinutes > config.dataUpdate.checkInterval || !isValidJson) {
        if (!isValidJson) {
            console.log('全量活动详细数据文件JSON格式不正确，开始重新下载...');
        } else {
            console.log(`全量活动详细数据文件已超过${config.dataUpdate.checkInterval}分钟未更新 (${diffMinutes.toFixed(1)} 分钟)，开始下载更新...`);
        }
        await downloadNiceEventData(filePath);
    } else {
        console.log(`全量活动详细数据文件更新时间不足${config.dataUpdate.checkInterval}分钟 (${diffMinutes.toFixed(1)} 分钟)，跳过下载`);
        await replaceImageLinks(filePath);
    }
}

// 下载全量活动数据
async function downloadNiceEventData(filePath) {
    const url = config.api.baseUrl + config.api.endpoints.niceEvent;
    try {
        await downloadFile(url, filePath);
        await replaceImageLinks(filePath);
    } catch (err) {
        console.error('下载全量活动数据时出错:', err.message);
    }
}

// 从大文件中提取 extraTraits
function extractExtraTraitsFromFullData() {
    console.log('正在从全量从者数据中提取额外特性数据 (extra_traits.json)...');
    const fullDataPath = path.join(__dirname, config.paths.dataDir, 'nice_servants_full.json');
    const extraTraits = {};

    try {
        if (!fs.existsSync(fullDataPath)) {
            console.error('Nice全量从者数据文件不存在，无法提取特性');
            return extraTraits;
        }

        const fullServants = JSON.parse(fs.readFileSync(fullDataPath, 'utf8'));
        
        for (const servant of fullServants) {
            const servantId = servant.id.toString();
            const { traitAdd, ascensionAdd, cost } = servant;

            if (traitAdd || ascensionAdd || cost !== undefined) {
                extraTraits[servantId] = {};

                if (cost !== undefined) {
                    extraTraits[servantId].cost = cost;
                }

                if (traitAdd && Array.isArray(traitAdd)) {
                    const filteredTraitAdd = traitAdd.filter(item => item.eventId === 0);
                    if (filteredTraitAdd.length > 0) {
                        extraTraits[servantId].traitAdd = filteredTraitAdd;
                    }
                }

                if (ascensionAdd && ascensionAdd.individuality) {
                    const extractedAscensionAdd = {};

                    if (ascensionAdd.individuality.ascension) {
                        const ascensionData = ascensionAdd.individuality.ascension;
                        const hasDataAscensions = {};
                        for (const [stage, traits] of Object.entries(ascensionData)) {
                            if (traits && Array.isArray(traits) && traits.length > 0) {
                                hasDataAscensions[stage] = traits;
                            }
                        }
                        if (Object.keys(hasDataAscensions).length > 0) {
                            extractedAscensionAdd.ascension = hasDataAscensions;
                        }
                    }

                    if (ascensionAdd.individuality.costume) {
                        const costumeData = ascensionAdd.individuality.costume;
                        const hasDataCostumes = {};
                        for (const [costumeId, traits] of Object.entries(costumeData)) {
                            if (traits && Array.isArray(traits) && traits.length > 0) {
                                hasDataCostumes[costumeId] = traits;
                            }
                        }
                        if (Object.keys(hasDataCostumes).length > 0) {
                            extractedAscensionAdd.costume = hasDataCostumes;
                        }
                    }

                    if (Object.keys(extractedAscensionAdd).length > 0) {
                        extraTraits[servantId].ascensionAdd = {
                            individuality: extractedAscensionAdd
                        };
                    }
                }

                if (Object.keys(extraTraits[servantId]).length === 0) {
                    delete extraTraits[servantId];
                }
            }
        }
    } catch (err) {
        console.error('从全量数据提取特性失败:', err.message);
    }
    return extraTraits;
}

// 更新 extra_traits.json 文件
async function updateExtraTraitsFile(extraTraits) {
    try {
        const extraTraitsPath = path.join(__dirname, config.paths.dataDir, 'extra_traits.json');
        fs.writeFileSync(extraTraitsPath, JSON.stringify(extraTraits, null, 2), 'utf8');
        console.log(`extra_traits.json 文件已更新，共 ${Object.keys(extraTraits).length} 个从者的额外特性数据（覆盖模式）`);
    } catch (err) {
        console.error('更新 extra_traits.json 文件时出错:', err.message);
    }
}

// 创建图片存储目录
async function createImageDir() {
    const imageDir = path.join(__dirname, config.paths.imagesDir);
    try {
        await fsp.access(imageDir);
    } catch {
        await fsp.mkdir(imageDir, {recursive: true});
    }
    return imageDir;
}

// 下载图片函数 - 使用通用下载函数
async function downloadImage(url, filepath) {
    await downloadFile(url, filepath);
    return filepath;
}

// 下载所有从者头像和窄幅立绘
async function downloadAllServantImages(servants) {
    try {
        const imageDir = await createImageDir();
        console.log(`开始下载 ${servants.length} 个从者头像和窄幅立绘...`);

        // 在本地读取全量从者映射，以便获取窄幅立绘
        const fullDataPath = path.join(__dirname, config.paths.dataDir, 'nice_servants_full.json');
        const fullServantMap = new Map();
        if (fs.existsSync(fullDataPath)) {
            try {
                const fullServants = JSON.parse(fs.readFileSync(fullDataPath, 'utf8'));
                for (const fsItem of fullServants) {
                    fullServantMap.set(fsItem.id.toString(), fsItem);
                }
            } catch (err) {
                console.error('读取全量从者映射失败，窄幅立绘可能无法完全下载:', err.message);
            }
        }

        let successCount = 0;
        let failCount = 0;
        let narrowFigureSuccessCount = 0;
        let narrowFigureFailCount = 0;

        const limit = config.dataUpdate.concurrencyLimit || 15;
        console.log(`图片并发限制数: ${limit}`);

        for (let i = 0; i < servants.length; i += limit) {
            const chunk = servants.slice(i, i + limit);
            
            await Promise.all(chunk.map(async (servant) => {
                try {
                    // 下载头像
                    const filename = `f_${servant.id}.png`;
                    const filepath = path.join(imageDir, filename);

                    try {
                        await fsp.access(filepath);
                        successCount++;
                    } catch {
                        await downloadImage(servant.face, filepath);
                        successCount++;
                    }

                    // 下载窄幅立绘（第 1 阶段）
                    const narrowFigureFilename = `nf_${servant.id}.png`;
                    const narrowFigureFilepath = path.join(imageDir, narrowFigureFilename);

                    try {
                        await fsp.access(narrowFigureFilepath);
                        narrowFigureSuccessCount++;
                    } catch {
                        const servantDetail = fullServantMap.get(servant.id.toString());
                        const narrowFigureUrl = servantDetail?.extraAssets?.narrowFigure?.ascension?.["1"];

                        if (narrowFigureUrl) {
                            try {
                                await downloadImage(narrowFigureUrl, narrowFigureFilepath);
                                narrowFigureSuccessCount++;
                            } catch (narrowFigErr) {
                                console.warn(`下载 ${servant.name} 窄幅立绘失败：${narrowFigErr.message}`);
                                narrowFigureFailCount++;
                            }
                        } else {
                            narrowFigureFailCount++;
                        }
                    }
                } catch (error) {
                    console.error(`下载 ${servant.name} 图片失败:`, error.message);
                    failCount++;
                    narrowFigureFailCount++;
                }
            }));
            
            if (i + limit < servants.length) {
                await new Promise(resolve => setTimeout(resolve, config.dataUpdate.requestDelay));
            }
        }

        console.log(`\n图片下载完成！`);
        console.log(`头像 - 成功：${successCount}, 失败：${failCount}`);
        console.log(`窄幅立绘 - 成功：${narrowFigureSuccessCount}, 失败：${narrowFigureFailCount}`);
    } catch (error) {
        console.error('下载图片过程中出现错误:', error);
    }
}

// 主函数：执行完整的下载流程
async function downloadAllData(onComplete, onBasicDataComplete) {
    console.log('正在下载最新全量数据...');
    try {
        await checkAndUpdateBasicServantData();
        await checkAndUpdateBasicEventData();
        await checkAndUpdateNiceServantData();
        await checkAndUpdateNiceEventData();

        const servantData = loadBasicServantData();
        
        // 基础数据下载完成
        if (onBasicDataComplete) onBasicDataComplete();

        // 复制最新的 toplogin.json 文件
        await copyLatestToploginData();

        // 直接从全量 Nice 从者数据中提取特性
        const extraTraits = extractExtraTraitsFromFullData();

        // 更新 extra_traits.json 文件
        await updateExtraTraitsFile(extraTraits);

        // 生成合并后的基础+特性数据
        await generateConsolidatedData(servantData, extraTraits);

        // 下载所有从者头像和窄幅立绘
        await downloadAllServantImages(servantData);

        // 异步清理旧零碎数据目录 (如果有的话)
        const oldDetailsDir = path.join(__dirname, config.paths.servantDetailsDir);
        const oldEventDetailsDir = path.join(__dirname, '../data/event_details');
        
        const cleanupDir = async (dirPath) => {
            try {
                if (fs.existsSync(dirPath)) {
                    console.log(`清理旧数据目录: ${dirPath}...`);
                    const files = await fsp.readdir(dirPath);
                    await Promise.all(files.map(file => fsp.unlink(path.join(dirPath, file))));
                    await fsp.rmdir(dirPath);
                    console.log(`✅ 旧数据目录清理完成: ${dirPath}`);
                }
            } catch (err) {
                console.warn(`清理旧目录 ${dirPath} 失败:`, err.message);
            }
        };

        await cleanupDir(oldDetailsDir);
        await cleanupDir(oldEventDetailsDir);

        console.log('所有下载及整合任务完成！');
        if (onComplete) onComplete();
    } catch (err) {
        console.error('下载数据时出错:', err.message);
        if (onComplete) onComplete();
    }
}

// 生成整合后的从者基础数据文件（包含基础数据 + 额外特性 + bondGrowth）
async function generateConsolidatedData(basicServants, extraTraits) {
    try {
        console.log('正在生成预合并的从者数据 (consolidated_servants.json)...');
        
        // 在本地读取全量从者映射，以便获取 bondGrowth
        const fullDataPath = path.join(__dirname, config.paths.dataDir, 'nice_servants_full.json');
        const fullServantMap = new Map();
        if (fs.existsSync(fullDataPath)) {
            try {
                const fullServants = JSON.parse(fs.readFileSync(fullDataPath, 'utf8'));
                for (const fsItem of fullServants) {
                    fullServantMap.set(fsItem.id.toString(), fsItem);
                }
            } catch (err) {
                console.error('合并数据时读取全量从者映射失败:', err.message);
            }
        }

        const consolidatedData = [];

        for (const servant of basicServants) {
            const servantId = servant.id.toString();
            const mergedServant = { ...servant };
            
            // 1. 合并额外特性 (extraTraits)
            if (extraTraits[servantId]) {
                Object.assign(mergedServant, extraTraits[servantId]);
            }

            // 2. 读取并合并 bondGrowth (来自全量从者数据)
            const detailData = fullServantMap.get(servantId);
            mergedServant.bondGrowth = detailData?.bondGrowth || [];
            
            consolidatedData.push(mergedServant);
        }

        const consolidatedPath = path.join(__dirname, config.paths.dataDir, 'consolidated_servants.json');
        await fsp.writeFile(consolidatedPath, JSON.stringify(consolidatedData, null, 2), 'utf8');
        console.log(`✅ consolidated_servants.json 生成完毕，共包含 ${consolidatedData.length} 个从者数据。`);
    } catch (err) {
        console.error('生成合并后的从者数据时出错:', err.message);
    }
}

// 检查文件内容是否为 Base64 编码
function isBase64Content(content) {
    if (!content || typeof content !== 'string') return false;
    
    // 如果开头已经是 { 则很大可能不是 Base64 而是 JSON
    if (content.trim().startsWith('{')) return false;

    // 针对用户提到的情况：如果 Base64 包含 URL 编码（如 %3D）
    let testStr = content.trim();
    if (testStr.includes('%')) {
        try {
            testStr = decodeURIComponent(testStr);
        } catch (e) {
            // 如果 URL 解码失败，保留原样尝试
        }
    }

    // 移除换行符和空格
    const cleanStr = testStr.replace(/\s/g, '');

    // 检查字符集：只能包含 Base64 字符
    const base64Chars = /^[A-Za-z0-9+/]*={0,2}$/;
    if (!base64Chars.test(cleanStr)) {
        return false;
    }

    // 检查长度：必须是 4 的倍数（这是 Base64 的规范要求）
    if (cleanStr.length % 4 !== 0) {
        return false;
    }

    // 尝试解码并检查结果是否像 JSON 以进行二次确认
    try {
        const decoded = Buffer.from(cleanStr, 'base64').toString('utf8');
        return decoded.trim().startsWith('{') || decoded.trim().startsWith('[');
    } catch (error) {
        return false;
    }
}

// 从配置目录查找并复制最新的toplogin.json文件
async function copyLatestToploginData() {
    try {
        const userToploginDir = config.paths.userToploginDir;

        // 检查用户数据目录是否存在
        try {
            await fsp.access(userToploginDir);
        } catch {
            console.log(`用户数据目录不存在: ${userToploginDir}`);
            return;
        }

        // 读取目录中的所有文件
        const files = await fsp.readdir(userToploginDir);

        // 过滤出toplogin.json相关文件（可能有多个版本，如toplogin.json, toplogin_20250101.json等）
        const toploginFiles = files.filter(file => file.startsWith('toplogin') && file.endsWith('.json'));

        if (toploginFiles.length === 0) {
            console.log('在用户数据目录中未找到toplogin.json相关文件');
            return;
        }

        // 按修改时间排序，找到最新的文件
        const fileInfoPromises = toploginFiles.map(async (file) => {
            const filePath = path.join(userToploginDir, file);
            const stat = await fsp.stat(filePath);

            // 从文件名中提取时间戳（如果格式为toplogin_YYYYMMDD_HHMMSS.json）
            const timestampMatch = file.match(/_(\d{8})_(\d{6})\.json$/);
            let timestamp = null;
            if (timestampMatch) {
                const dateStr = timestampMatch[1];  // YYYYMMDD
                const timeStr = timestampMatch[2];  // HHMMSS
                timestamp = new Date(
                    parseInt(dateStr.substring(0, 4)),  // 年
                    parseInt(dateStr.substring(4, 6)) - 1,  // 月 (月份从0开始)
                    parseInt(dateStr.substring(6, 8)),  // 日
                    parseInt(timeStr.substring(0, 2)),  // 时
                    parseInt(timeStr.substring(2, 4)),  // 分
                    parseInt(timeStr.substring(4, 6))   // 秒
                );
            }

            return {
                name: file,
                path: filePath,
                mtime: stat.mtime,
                timestamp: timestamp
            };
        });

        const fileInfoList = await Promise.all(fileInfoPromises);

        // 优先使用从文件名解析的时间戳，如果没有解析到时间戳，则使用文件修改时间
        let latestFile = fileInfoList[0];
        for (let i = 1; i < fileInfoList.length; i++) {
            const current = fileInfoList[i];
            const latestTime = latestFile.timestamp || latestFile.mtime;
            const currentTime = current.timestamp || current.mtime;

            if (currentTime > latestTime) {
                latestFile = current;
            }
        }

        // 目标路径
        const targetPath = path.join(__dirname, config.paths.dataDir, 'toplogin.json');

        const usedTime = latestFile.timestamp ? `文件名时间戳：${latestFile.timestamp}` : `最后修改时间：${latestFile.mtime}`;
        console.log(`找到最新的toplogin 文件：${latestFile.name}, ${usedTime}`);

        // 读取文件内容并检查格式
        const content = await fsp.readFile(latestFile.path, 'utf8');

        // 检查是否为 Base64 编码
        if (isBase64Content(content)) {
            console.log(`检测到文件内容为 Base64 编码，正在进行解码...`);
            
            // 处理可能存在的 URL 编码（如 %3D 转为 =）
            let cleanBase64 = content.trim();
            if (cleanBase64.includes('%')) {
                try {
                    cleanBase64 = decodeURIComponent(cleanBase64);
                    console.log('检测到 URL 编码，已完成 URL 解码');
                } catch (e) {
                    console.warn('URL 解码失败，尝试直接作为 Base64 处理:', e.message);
                }
            }

            // Base64 解码
            const decodedContent = Buffer.from(cleanBase64, 'base64').toString('utf8');

            // 验证明解码后的内容是否为有效的 JSON
            try {
                JSON.parse(decodedContent);
                console.log('解码后的内容为有效的 JSON 格式');
                // 写入解码后的内容到目标文件
                await fsp.writeFile(targetPath, decodedContent);
                console.log('toplogin.json文件已解码并复制完成');
            } catch (jsonError) {
                console.error('解码后的内容不是有效的 JSON 格式:', jsonError.message);
                // 如果不是有效 JSON，仍然保存解码后的内容
                await fsp.writeFile(targetPath, decodedContent);
                console.log('toplogin.json文件已解码并复制完成（内容非 JSON 格式）');
            }
        } else {
            console.log('文件内容为普通文本格式，直接复制');
            // 直接复制文件内容
            await fsp.copyFile(latestFile.path, targetPath);
            console.log('toplogin.json文件复制完成');
        }
    } catch (error) {
        console.error('复制 toplogin.json文件时出错:', error.message);
    }
}

module.exports = {downloadAllData};