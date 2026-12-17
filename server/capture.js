// 安卓设备抓包：adb 设备检测、系统证书安装、MITM 代理抓取 top login 请求
const {execFile} = require('child_process');
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const zlib = require('zlib');
const {Proxy} = require('http-mitm-proxy');
const forge = require('node-forge');
const config = require('../config');
const localConfig = require('./localConfig');

const captureConfig = config.capture || {};
const PROXY_PORT = Number(captureConfig.proxyPort) || 8899;
const DATA_DIR = path.join(__dirname, '../data');
const CAPTURE_DIR = path.join(DATA_DIR, 'capture');
const CA_DIR = path.join(CAPTURE_DIR, 'ca');
const CA_CERT_PATH = path.join(CA_DIR, 'certs', 'ca.pem');
const TOPLOGIN_PATH = path.join(DATA_DIR, 'toplogin.json');

const state = {
    running: false,
    serial: null,
    startedAt: null,
    captured: false,
    capturedHost: null,
    capturedAt: null,
    lastError: null,
    log: []
};
let activeProxy = null;
let activeOnCaptured = null;

function log(message) {
    const line = `[${new Date().toLocaleTimeString('zh-CN', {hour12: false})}] ${message}`;
    state.log.push(line);
    if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
    console.log(`[Capture] ${message}`);
}

function getStatus() {
    return {
        running: state.running,
        serial: state.serial,
        startedAt: state.startedAt,
        captured: state.captured,
        capturedHost: state.capturedHost,
        capturedAt: state.capturedAt,
        lastError: state.lastError,
        log: state.log.slice(-80)
    };
}

function resetLog() {
    state.log = [];
}

function configMissingError(message) {
    const error = new Error(message);
    error.code = 'CONFIG_MISSING';
    return error;
}

function getAdbPath() {
    return localConfig.get().adbPath || '';
}

function requireAdbPath() {
    const adbPath = getAdbPath();
    if (!adbPath) {
        throw configMissingError('尚未配置 ADB 路径，请先在「本地配置」中选择 adb 文件');
    }
    if (!fs.existsSync(adbPath)) {
        throw configMissingError(`ADB 路径不存在：${adbPath}，请检查「本地配置」`);
    }
    return adbPath;
}

function adb(args, options = {}) {
    return new Promise((resolve, reject) => {
        let adbPath;
        try {
            adbPath = requireAdbPath();
        } catch (error) {
            reject(error);
            return;
        }
        execFile(adbPath, args, {
            timeout: options.timeout || 30000,
            windowsHide: true,
            maxBuffer: 32 * 1024 * 1024,
            encoding: 'utf8'
        }, (error, stdout, stderr) => {
            if (error) {
                const detail = (stderr || stdout || error.message || '').trim();
                reject(new Error(detail || 'adb 命令执行失败'));
                return;
            }
            resolve({stdout: stdout || '', stderr: stderr || ''});
        });
    });
}

async function detectDevices() {
    const adbPath = requireAdbPath();
    const {stdout} = await adb(['devices', '-l']);
    const devices = stdout
        .split(/\r?\n/)
        .slice(1)
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => {
            const parts = line.split(/\s+/);
            const serial = parts[0];
            const deviceState = parts[1] || 'unknown';
            const detail = {};
            for (const item of parts.slice(2)) {
                const idx = item.indexOf(':');
                if (idx > 0) detail[item.slice(0, idx)] = item.slice(idx + 1);
            }
            return {serial, state: deviceState, model: detail.model || '', product: detail.product || ''};
        });
    const onlineDevices = devices.filter(device => device.state === 'device');
    // 连接上后立即检查系统里是否已有我们生成的根证书
    await Promise.all(onlineDevices.map(async device => {
        device.cert = await checkCertificateInstalled(device.serial);
    }));
    return {
        adbPath,
        devices: onlineDevices,
        all: devices
    };
}

function requireDevice(devices, serial) {
    const online = devices || [];
    if (online.length === 0) {
        throw new Error('没有检测到已授权的安卓设备（请连接设备并允许 USB 调试）');
    }
    const device = serial ? online.find(item => item.serial === serial) : online[0];
    if (!device) throw new Error(`设备 ${serial} 不在线`);
    return device;
}

// 用与 Android 系统一致的 subject_hash_old（X509_NAME DER 的 MD5 前 4 字节小端）生成文件名
function androidCertHash(certPem) {
    const cert = forge.pki.certificateFromPem(certPem);
    const asn1 = forge.pki.certificateToAsn1(cert);
    const tbs = asn1.value[0];
    // version, serialNumber, signature, issuer, validity, subject, subjectPublicKeyInfo, ...
    const subject = tbs.value[5];
    const der = forge.asn1.toDer(subject).getBytes();
    const digest = forge.md.md5.create().update(der).digest().getBytes();
    const value = (digest.charCodeAt(0)
        | (digest.charCodeAt(1) << 8)
        | (digest.charCodeAt(2) << 16)
        | (digest.charCodeAt(3) << 24)) >>> 0;
    return value.toString(16).padStart(8, '0');
}

let cachedCaHash = null;

async function getCaHash() {
    await ensureCa();
    if (!cachedCaHash) {
        const pem = await fsp.readFile(CA_CERT_PATH, 'utf8');
        cachedCaHash = androidCertHash(pem);
    }
    return cachedCaHash;
}

// 检查设备系统信任区里是否已经有我们生成的根证书（system + Android 14 APEX 两处）
async function checkCertificateInstalled(serial) {
    try {
        const hash = await getCaHash();
        const fileName = `${hash}.0`;
        const paths = [
            `/system/etc/security/cacerts/${fileName}`,
            `/apex/com.android.conscrypt/cacerts/${fileName}`
        ];
        const {stdout} = await adb(['-s', serial, 'shell', `ls ${paths.join(' ')} 2>/dev/null; true`]);
        const installedPath = stdout
            .split(/\r?\n/)
            .map(line => line.trim())
            .find(line => line.endsWith(fileName)) || '';
        return {installed: !!installedPath, hash: fileName, path: installedPath};
    } catch (error) {
        return {installed: false, hash: '', error: error.message};
    }
}

function closeProxy(proxy) {
    try {
        proxy.close();
    } catch (err) {
        // 忽略
    }
    // http-mitm-proxy 的 close() 不带回调，server.close 是异步的，留一点时间释放端口
    return new Promise(resolve => setTimeout(resolve, 80));
}

// http-mitm-proxy 会为每个被代理的域名即时签发一张临时证书；
// 抓包结束后只保留根证书，避免 certs/ 里堆积几十张域名证书。
async function cleanupHostCerts() {
    const keep = {
        certs: new Set(['ca.pem']),
        keys: new Set(['ca.private.key', 'ca.public.key'])
    };
    let removed = 0;
    for (const folder of Object.keys(keep)) {
        const dir = path.join(CA_DIR, folder);
        let files = [];
        try {
            files = await fsp.readdir(dir);
        } catch (err) {
            continue;
        }
        for (const file of files) {
            if (keep[folder].has(file)) continue;
            try {
                await fsp.unlink(path.join(dir, file));
                removed++;
            } catch (err) {
                // 文件可能正被占用，下次启动再清
            }
        }
    }
    if (removed > 0) log(`已清理 ${removed} 个抓包过程中生成的临时域名证书`);
}

async function ensureCa() {
    if (fs.existsSync(CA_CERT_PATH)) return CA_CERT_PATH;
    log('正在生成根证书...');
    const proxy = new Proxy();
    await new Promise((resolve, reject) => {
        proxy.listen({port: 0, host: '127.0.0.1', sslCaDir: CA_DIR}, err => {
            if (err) reject(err);
            else resolve();
        });
    });
    await closeProxy(proxy);
    if (!fs.existsSync(CA_CERT_PATH)) {
        throw new Error('根证书生成失败（未找到 ca.pem）');
    }
    return CA_CERT_PATH;
}

async function installCertificate(serial) {
    resetLog();
    state.lastError = null;
    const device = requireDevice((await detectDevices()).devices, serial);
    log(`设备：${device.serial}${device.model ? `（${device.model}）` : ''}`);

    await ensureCa();
    const certPem = await fsp.readFile(CA_CERT_PATH, 'utf8');
    const hash = androidCertHash(certPem);
    const remoteName = `${hash}.0`;
    const remoteTemp = '/data/local/tmp/fgo-tools-ca.pem';
    log(`证书哈希：${remoteName}`);

    await adb(['-s', device.serial, 'push', CA_CERT_PATH, remoteTemp]);
    log('证书已推送到设备 /data/local/tmp');

    // 需要 root：把证书放到系统信任区（Android 7+ 应用默认只信任系统证书）
    let rootOk = false;
    try {
        const {stdout} = await adb(['-s', device.serial, 'shell', 'su -c id']);
        rootOk = /uid=0/.test(stdout);
    } catch (err) {
        rootOk = false;
    }
    if (!rootOk) {
        throw new Error('设备未授权 root（su 不可用），无法安装系统证书。请先 root 或手动把 ca.pem 安装为系统证书。');
    }
    log('root 权限可用，开始写入系统证书目录...');

    const command = [
        'mount -o rw,remount /system 2>/dev/null || mount -o rw,remount / 2>/dev/null || true',
        `cp ${remoteTemp} /system/etc/security/cacerts/${remoteName}`,
        `chmod 644 /system/etc/security/cacerts/${remoteName}`,
        `ls -l /system/etc/security/cacerts/${remoteName}`
    ].join('; ');
    let result;
    try {
        result = await adb(['-s', device.serial, 'shell', `su -c "${command}"`]);
    } catch (err) {
        throw new Error(`写入系统证书失败：${err.message}（部分新机型 /system 只读，需要用 Magisk 模块挂载证书）`);
    }
    const output = `${result.stdout}\n${result.stderr}`.trim();
    if (!output.includes(remoteName)) {
        throw new Error(`写入系统证书失败：${output || '系统分区不可写，需要用 Magisk 模块挂载证书'}`);
    }
    log('系统证书安装完成');
    log('若游戏仍未信任代理证书，请重启设备后再试');
    const cert = await checkCertificateInstalled(device.serial);
    return {hash: remoteName, serial: device.serial, output, cert};
}

function isTopLoginRequest(url) {
    return typeof url === 'string' && url.includes('/ac.php') && url.includes('_key=toplogin');
}

function decodeTopLoginBody(buffer, headers = {}) {
    let body = buffer;
    const encoding = String(headers['content-encoding'] || '').toLowerCase();
    const gzipMagic = body.length > 2 && body[0] === 0x1f && body[1] === 0x8b;
    const zlibMagic = body.length > 2 && body[0] === 0x78 && (body[1] === 0x01 || body[1] === 0x9c || body[1] === 0xda);
    try {
        if (gzipMagic || encoding.includes('gzip')) body = zlib.gunzipSync(body);
        else if (zlibMagic || encoding.includes('deflate')) body = zlib.inflateSync(body);
        else if (encoding.includes('br')) body = zlib.brotliDecompressSync(body);
    } catch (err) {
        log(`响应解压失败：${err.message}`);
    }
    // 用 fatal 解码：如果响应里混入了二进制/截断字节，直接报错而不是写入一堆 U+FFFD
    let text;
    try {
        text = new TextDecoder('utf-8', {fatal: true}).decode(body).trim();
    } catch (err) {
        throw new Error('响应不是有效的 UTF-8（可能被截断或混入了其他连接的数据）');
    }
    if (text.startsWith('{')) return text;
    // 游戏返回的可能是 base64(JSON)，而且部分版本会再套一层 URL 编码（%2B / %2F / %3D）
    let base64Text = text;
    if (/%[0-9A-Fa-f]{2}/.test(base64Text)) {
        base64Text = base64Text.replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    }
    try {
        const decoded = Buffer.from(base64Text, 'base64').toString('utf8').trim();
        if (decoded.startsWith('{')) {
            JSON.parse(decoded);
            return decoded;
        }
    } catch (err) {
        // 不是 base64(JSON)，按原文本返回
    }
    return text;
}

async function saveTopLogin(bodyText) {
    // 用唯一临时文件，避免两次 top login 并发时写同一个文件互相覆盖
    const tempPath = `${TOPLOGIN_PATH}.${process.pid}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.capture.tmp`;
    await fsp.writeFile(tempPath, bodyText, 'utf8');
    for (let attempt = 0; attempt < 6; attempt++) {
        try {
            await fsp.rename(tempPath, TOPLOGIN_PATH);
            return;
        } catch (err) {
            if (attempt === 5) {
                // Windows 上目标文件可能正被服务器读取，rename 会 EPERM；退化为直接覆盖
                await fsp.writeFile(TOPLOGIN_PATH, bodyText, 'utf8');
                try { await fsp.unlink(tempPath); } catch (cleanupError) { /* 忽略 */ }
                return;
            }
            await new Promise(resolve => setTimeout(resolve, 200));
        }
    }
}

async function startCapture(serial, onCaptured) {
    if (state.running) throw new Error('抓包已在进行中');
    resetLog();
    state.lastError = null;
    state.captured = false;
    state.capturedHost = null;
    state.capturedAt = null;

    const device = requireDevice((await detectDevices()).devices, serial);
    log(`设备：${device.serial}${device.model ? `（${device.model}）` : ''}`);
    await ensureCa();
    await cleanupHostCerts();
    const caPem = await fsp.readFile(CA_CERT_PATH, 'utf8');
    log(`根证书已就绪：${CA_CERT_PATH}（哈希 ${androidCertHash(caPem)}.0）`);

    const proxy = new Proxy();
    proxy.onError((ctx, err) => {
        log(`代理错误：${err && err.message ? err.message : err}`);
    });
    proxy.onRequest((ctx, callback) => {
        const req = ctx.clientToProxyRequest;
        const host = req.headers.host || '';
        const url = req.url || '';
        if (!isTopLoginRequest(url)) return callback();

        log(`命中 top login：${host}${url.split('?')[0]}?_key=toplogin`);
        const chunks = [];
        ctx.onResponseData((ctx2, chunk, cb) => {
            chunks.push(Buffer.from(chunk));
            return cb(null, chunk);
        });
        ctx.onResponseEnd(async (ctx2, cb) => {
            try {
                const headers = (ctx2.serverToProxyResponse && ctx2.serverToProxyResponse.headers) || {};
                const raw = Buffer.concat(chunks);
                log(`响应：${raw.length} 字节，chunks=${chunks.length}，encoding=${headers['content-encoding'] || '-'}，content-length=${headers['content-length'] || '-'}，transfer=${headers['transfer-encoding'] || '-'}`);
                try {
                    await fsp.writeFile(path.join(CAPTURE_DIR, 'last-toplogin.bin'), raw);
                } catch (err) {
                    // 诊断文件写入失败不影响主流程
                }
                const text = decodeTopLoginBody(raw, headers);
                if (!text.startsWith('{')) throw new Error('响应不是 JSON');
                log(`响应解析完成：${text.length} 字符`);
                await saveTopLogin(text);
                state.captured = true;
                state.capturedHost = host;
                state.capturedAt = Date.now();
                log(`已保存用户数据：${TOPLOGIN_PATH}（${text.length} 字节）`);
                if (typeof onCaptured === 'function') onCaptured();
            } catch (err) {
                state.lastError = err.message;
                log(`保存用户数据失败：${err.message}`);
            }
            cb();
        });
        return callback();
    });

    await new Promise((resolve, reject) => {
        proxy.listen({port: PROXY_PORT, host: '0.0.0.0', sslCaDir: CA_DIR, keepAlive: true}, err => {
            if (err) reject(err);
            else resolve();
        });
    });
    log(`代理已启动：0.0.0.0:${PROXY_PORT}`);

    try {
        await adb(['-s', device.serial, 'reverse', `tcp:${PROXY_PORT}`, `tcp:${PROXY_PORT}`]);
        log(`adb reverse tcp:${PROXY_PORT} 已建立`);
        await adb(['-s', device.serial, 'shell', 'settings', 'put', 'global', 'http_proxy', `127.0.0.1:${PROXY_PORT}`]);
        log('设备全局代理已指向本机抓包端口');
    } catch (err) {
        log(`设置设备代理失败：${err.message}`);
        await closeProxy(proxy);
        throw err;
    }

    activeProxy = proxy;
    activeOnCaptured = onCaptured;
    state.running = true;
    state.serial = device.serial;
    state.startedAt = Date.now();
    log('开始抓包：请在设备上打开游戏并登录，等待 /ac.php?_key=toplogin 请求');
    return getStatus();
}

async function stopCapture() {
    const serial = state.serial;
    if (serial) {
        try {
            await adb(['-s', serial, 'shell', 'settings', 'put', 'global', 'http_proxy', ':0']);
            log('已清除设备全局代理');
        } catch (err) {
            log(`清除设备代理失败：${err.message}`);
        }
        try {
            await adb(['-s', serial, 'reverse', '--remove', `tcp:${PROXY_PORT}`]);
            log('已移除 adb reverse');
        } catch (err) {
            // 忽略
        }
    }
    if (activeProxy) {
        await closeProxy(activeProxy);
        activeProxy = null;
    }
    await cleanupHostCerts();
    activeOnCaptured = null;
    state.running = false;
    log('抓包已停止');
    return getStatus();
}

module.exports = {
    detectDevices,
    installCertificate,
    startCapture,
    stopCapture,
    getStatus,
    ensureCa,
    androidCertHash,
    decodeTopLoginBody,
    CA_CERT_PATH,
    PROXY_PORT
};
