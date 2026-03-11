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

// 读取基础从者数据
function loadBasicServantData() {
    const servantDataPath = path.join(__dirname, config.paths.dataDir, 'basic_servant.json');
    return JSON.parse(fs.readFileSync(servantDataPath, 'utf8'));
}

// 创建存储详细数据的目录
const detailsDir = path.join(__dirname, config.paths.servantDetailsDir);
if (!fs.existsSync(detailsDir)) {
    fs.mkdirSync(detailsDir, {recursive: true});
}

// 下载单个从者数据的函数
async function downloadServantDetail(servantId) {
    const url = config.api.baseUrl + config.api.endpoints.servantDetail(servantId);
    const filePath = path.join(detailsDir, `${servantId}.json`);

    // 检查文件是否已存在
    if (fs.existsSync(filePath)) {
        // 检查 JSON 格式是否正确
        const isValidJson = isJsonFileValid(filePath);

        if (isValidJson) {
            // console.log(`从者 ${servantId} 的数据已存在且格式正确，跳过下载`); // Cleaned up spammy log
            // 即使文件已存在也执行图片链接替换
            await replaceImageLinks(filePath);
            // 读取替换后的数据
            const servantData = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            return {
                servantData: servantData,
                isNewDownload: false
            };
        } else {
            console.log(`从者 ${servantId} 的数据文件不完整或格式错误，重新下载`);
            // 继续执行下载流程
        }
    }

    try {
        const isNewDownload = await downloadFile(url, filePath);
        // 替换刚下载文件中的图片链接
        await replaceImageLinks(filePath);
        // 读取替换后的数据
        const servantData = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        // 只有新下载的文件才返回 isNewDownload 标志
        return {
            servantData: servantData,
            isNewDownload: isNewDownload !== undefined ? isNewDownload : true
        };
    } catch (err) {
        console.error(`下载从者 ${servantId} 数据时出错:`, err.message);
        return null;
    }
}

// 替换文件中的图片链接
function replaceImageLinks(filePath) {
    return new Promise((resolve, reject) => {
        // 获取文件名用于日志显示
        const fileName = path.basename(filePath);
        // console.log(`正在替换 ${fileName} 中的图片链接...`); // Cleaned up spammy log

        // 读取文件内容
        fs.readFile(filePath, 'utf8', (err, data) => {
            if (err) {
                console.error(`读取 ${fileName} 文件时出错:`, err.message);
                reject(err);
                return;
            }

            // 替换所有 /CN/ 为 /JP/
            const updatedData = data.replace(/\/CN\//g, '/JP/');

            // 写回文件
            fs.writeFile(filePath, updatedData, 'utf8', (err) => {
                if (err) {
                    console.error(`写入 ${fileName} 文件时出错:`, err.message);
                    reject(err);
                } else {
                    // console.log(`${fileName} 的图片链接替换完成`); // Cleaned up spammy log
                }
                resolve();
            });
        });
    });
}

// 修正下载所有从者详细数据函数，改为并发分块下载
async function downloadAllServantDetails(servantIds, extraTraits = {}) {
    const limit = config.dataUpdate.concurrencyLimit || 15;
    console.log(`开始按块(并发=${limit})下载所有从者详细数据...`);

    for (let i = 0; i < servantIds.length; i += limit) {
        const chunk = servantIds.slice(i, i + limit);
        let hasNewDownload = false;

        await Promise.all(chunk.map(async (servantId) => {
            const result = await downloadServantDetail(servantId);
            if (result && result.isNewDownload) {
                hasNewDownload = true;
            }

            // 提取 traitAdd、ascensionAdd 和 cost 字段
            if (result && result.servantData) {
                const {traitAdd, ascensionAdd, cost} = result.servantData;

                // 如果有需要提取的数据
                if (traitAdd || ascensionAdd || cost) {
                    extraTraits[servantId] = {};

                    // 处理 cost 字段
                    if (cost !== undefined) {
                        extraTraits[servantId].cost = cost;
                    }

                    // 处理 traitAdd：只保留 eventId 为 0 的项
                    if (traitAdd && Array.isArray(traitAdd)) {
                        const filteredTraitAdd = traitAdd.filter(item => item.eventId === 0);
                        if (filteredTraitAdd.length > 0) {
                            extraTraits[servantId].traitAdd = filteredTraitAdd;
                        }
                    }

                    // 处理 ascensionAdd：只提取 individuality/costume和 individuality/ascension中有数据的部分
                    if (ascensionAdd && ascensionAdd.individuality) {
                        const extractedAscensionAdd = {};

                        // 处理 ascension
                        if (ascensionAdd.individuality.ascension) {
                            const ascensionData = ascensionAdd.individuality.ascension;
                            const hasDataAscensions = {};

                            // 检查每个 ascension 阶段是否有数据
                            for (const [stage, traits] of Object.entries(ascensionData)) {
                                if (traits && Array.isArray(traits) && traits.length > 0) {
                                    hasDataAscensions[stage] = traits;
                                }
                            }

                            // 只有当有数据的 ascension 时才保存
                            if (Object.keys(hasDataAscensions).length > 0) {
                                extractedAscensionAdd.ascension = hasDataAscensions;
                            }
                        }

                        // 处理 costume
                        if (ascensionAdd.individuality.costume) {
                            const costumeData = ascensionAdd.individuality.costume;
                            const hasDataCostumes = {};

                            // 检查每个 costume 是否有数据
                            for (const [costumeId, traits] of Object.entries(costumeData)) {
                                if (traits && Array.isArray(traits) && traits.length > 0) {
                                    hasDataCostumes[costumeId] = traits;
                                }
                            }

                            // 只有当有数据的 costume 时才保存
                            if (Object.keys(hasDataCostumes).length > 0) {
                                extractedAscensionAdd.costume = hasDataCostumes;
                            }
                        }

                        // 只有当有数据时才保存 ascensionAdd
                        if (Object.keys(extractedAscensionAdd).length > 0) {
                            extraTraits[servantId].ascensionAdd = {
                                individuality: extractedAscensionAdd
                            };
                        }
                    }

                    // 如果该从者没有任何数据，删除这个 key
                    if (Object.keys(extraTraits[servantId]).length === 0) {
                        delete extraTraits[servantId];
                    } else {
                        // console.log(`已从者 ${servantId} 提取额外特性数据`); // Cleaned up spammy log
                    }
                }
            }
        }));

        // 只有当前分块有新下载的文件才添加延迟
        if (hasNewDownload && i + limit < servantIds.length) {
            await new Promise(resolve => setTimeout(resolve, config.dataUpdate.detailRequestDelay)); // 详情数据请求延迟
        }
    }

    console.log('所有从者详细数据处理完成！');
}

// 更新 extra_traits.json 文件
async function updateExtraTraitsFile(extraTraits) {
    try {
        const extraTraitsPath = path.join(__dirname, config.paths.dataDir, 'extra_traits.json');

        // 直接写入新数据（覆盖模式）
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
        // 创建图片目录
        const imageDir = await createImageDir();

        console.log(`开始下载 ${servants.length} 个从者头像和窄幅立绘...`);

        let successCount = 0;
        let failCount = 0;
        let narrowFigureSuccessCount = 0;
        let narrowFigureFailCount = 0;

        const limit = config.dataUpdate.concurrencyLimit || 15;
        console.log(`图片并发限制数: ${limit}`);

        // 分块处理并发
        for (let i = 0; i < servants.length; i += limit) {
            const chunk = servants.slice(i, i + limit);
            
            await Promise.all(chunk.map(async (servant) => {
                try {
                    // 下载头像
                    const filename = `f_${servant.id}.png`;
                    const filepath = path.join(imageDir, filename);

                    // 检查文件是否已存在
                    try {
                        await fsp.access(filepath);
                        // console.log(`跳过 ${servant.name} 头像 (已存在)`); // Cleaned up spammy log
                        successCount++;
                    } catch {
                        // 文件不存在，继续下载
                        await downloadImage(servant.face, filepath);
                        // console.log(`已下载 ${servant.name} 头像`); // Cleaned up spammy log
                        successCount++;
                    }

                    // 下载窄幅立绘（第 1 阶段）- 从从者详细数据中获取 URL
                    const narrowFigureFilename = `nf_${servant.id}.png`;
                    const narrowFigureFilepath = path.join(imageDir, narrowFigureFilename);

                    // 检查窄幅立绘是否已存在
                    try {
                        await fsp.access(narrowFigureFilepath);
                        // console.log(`跳过 ${servant.name} 窄幅立绘 (已存在)`); // Cleaned up spammy log
                        narrowFigureSuccessCount++;
                    } catch {
                        // 文件不存在，需要从从者详细数据中读取 URL
                        const servantDetailPath = path.join(detailsDir, `${servant.id}.json`);

                        if (fs.existsSync(servantDetailPath)) {
                            const servantDetail = JSON.parse(fs.readFileSync(servantDetailPath, 'utf8'));

                            // 从 extraAssets.narrowFigure.ascension["1"] 获取第 1 阶段窄幅立绘 URL
                            const narrowFigureUrl = servantDetail.extraAssets?.narrowFigure?.ascension?.["1"];

                            if (narrowFigureUrl) {
                                try {
                                    await downloadImage(narrowFigureUrl, narrowFigureFilepath);
                                    // console.log(`已下载 ${servant.name} 窄幅立绘`); // Cleaned up spammy log
                                    narrowFigureSuccessCount++;
                                } catch (narrowFigErr) {
                                    console.warn(`下载 ${servant.name} 窄幅立绘失败：${narrowFigErr.message}`);
                                    narrowFigureFailCount++;
                                }
                            } else {
                                // console.warn(`${servant.name} 没有第 1 阶段窄幅立绘数据，跳过下载`); // Cleaned up spammy log
                                narrowFigureFailCount++;
                            }
                        } else {
                            console.warn(`${servant.name} 的详细数据文件不存在，无法获取窄幅立绘 URL`);
                            narrowFigureFailCount++;
                        }
                    }
                } catch (error) {
                    console.error(`下载 ${servant.name} 图片失败:`, error.message);
                    failCount++;
                    narrowFigureFailCount++;
                }
            }));
            
            // 每次拉完一个包含新请求的块也稍微休息一下以防频繁连接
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
    console.log('正在下载最新数据...');
    try {
        await checkAndUpdateBasicServantData();

        const servantData = loadBasicServantData();
        const servantIds = servantData.map(servant => servant.id);
        console.log(`找到 ${servantIds.length} 个从者，开始处理详细数据...`);

        // 基础数据下载完成
        if (onBasicDataComplete) onBasicDataComplete();

        // 在基础数据完成后，从配置的目录中查找并复制最新的 toplogin.json 文件
        await copyLatestToploginData();

        // 创建 extraTraits 对象用于累积额外特性数据
        const extraTraits = {};

        console.log('开始下载所有从者详细数据...');
        // 下载所有从者详细数据，extraTraits 作为参数传入
        await downloadAllServantDetails(servantIds, extraTraits);

        // 更新 extra_traits.json 文件
        await updateExtraTraitsFile(extraTraits);

        // 生成合并后的基础+特性数据，以便 API 快速读取
        await generateConsolidatedData(servantData, extraTraits);

        // 然后下载所有从者头像
        await downloadAllServantImages(servantData);
        console.log('所有下载任务完成！');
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
        const consolidatedData = [];

        for (const servant of basicServants) {
            const servantId = servant.id.toString();
            
            // 创建一个新的从者对象，避免修改原始的 basicServants 数组
            const mergedServant = { ...servant };
            
            // 1. 合并额外特性 (extraTraits)
            if (extraTraits[servantId]) {
                Object.assign(mergedServant, extraTraits[servantId]);
            }

            // 2. 读取并合并 bondGrowth (来自详细数据)
            const detailPath = path.join(detailsDir, `${servantId}.json`);
            try {
                if (fs.existsSync(detailPath)) {
                    const detailData = JSON.parse(await fsp.readFile(detailPath, 'utf8'));
                    mergedServant.bondGrowth = detailData.bondGrowth || [];
                } else {
                    mergedServant.bondGrowth = [];
                }
            } catch (err) {
                console.warn(`读取从者 ${servantId} 详细数据(获取bondGrowth)失败:`, err.message);
                mergedServant.bondGrowth = [];
            }
            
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