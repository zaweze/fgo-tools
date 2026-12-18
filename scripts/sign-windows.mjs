// Windows Authenticode 代码签名（signtool）
//
// 证书配置（环境变量，任选其一）：
//   WINDOWS_CERT_PFX              证书 .pfx 文件路径
//   WINDOWS_CERT_PFX_BASE64       .pfx 的 base64 内容（适合 CI Secret）
//   WINDOWS_CERT_THUMBPRINT       当前用户证书存储中的证书指纹
//   WINDOWS_CERT_PASSWORD         .pfx 密码
//   WINDOWS_TIMESTAMP_URL         时间戳服务（默认 http://timestamp.digicert.com；设为 none/off 关闭时间戳）
//   WINDOWS_DISABLE_TIMESTAMP=1   关闭时间戳签名（本地测试可用）
//   WINDOWS_REQUIRE_TIMESTAMP=1   时间戳失败时直接报错，不退回无时间戳签名
//   SIGNTOOL_PATH                 指定 signtool.exe 路径
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const DEFAULT_TIMESTAMP_URL = 'http://timestamp.digicert.com';
const FALLBACK_TIMESTAMP_URLS = ['http://timestamp.sectigo.com', 'http://timestamp.digicert.com'];

export function getSigningConfig(env = process.env) {
    const pfxPath = env.WINDOWS_CERT_PFX || '';
    const pfxBase64 = env.WINDOWS_CERT_PFX_BASE64 || '';
    const thumbprint = env.WINDOWS_CERT_THUMBPRINT || '';
    // 注意：GitHub Actions 中未配置的 vars/WINDOWS_TIMESTAMP_URL 会传入空字符串，
    // 空值必须按默认时间戳处理，不能误当作关闭时间戳。
    const rawTimestamp = String(env.WINDOWS_TIMESTAMP_URL || '').trim();
    const disableTimestamp = env.WINDOWS_DISABLE_TIMESTAMP === '1' || ['none', 'off'].includes(rawTimestamp.toLowerCase());
    const timestampUrl = disableTimestamp ? '' : (rawTimestamp || DEFAULT_TIMESTAMP_URL);
    return {
        enabled: !!(pfxPath || pfxBase64 || thumbprint),
        pfxPath,
        pfxBase64,
        thumbprint,
        password: env.WINDOWS_CERT_PASSWORD || '',
        timestampUrl,
        description: env.WINDOWS_SIGN_DESCRIPTION || 'FGO 羁绊计算器',
        requireTimestamp: env.WINDOWS_REQUIRE_TIMESTAMP === '1',
        signtoolPath: env.SIGNTOOL_PATH || ''
    };
}

export function findSigntool(env = process.env) {
    const candidates = [];
    if (env.SIGNTOOL_PATH) candidates.push(env.SIGNTOOL_PATH);
    if (process.platform === 'win32') {
        const where = spawnSync('where', ['signtool.exe'], {encoding: 'utf8', windowsHide: true});
        if (where.status === 0) {
            for (const line of String(where.stdout || '').split(/\r?\n/)) {
                if (line.trim()) candidates.push(line.trim());
            }
        }
    }
    const roots = [env['ProgramFiles(x86)'], env.ProgramFiles]
        .filter(Boolean)
        .map((root) => path.join(root, 'Windows Kits', '10', 'bin'));
    for (const root of roots) {
        let versions = [];
        try {
            versions = fs.readdirSync(root).sort().reverse();
        } catch (err) {
            continue;
        }
        for (const version of versions) {
            for (const arch of ['x64', 'x86', 'arm64']) {
                candidates.push(path.join(root, version, arch, 'signtool.exe'));
            }
        }
    }
    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
        } catch (err) {
            // 继续找下一个
        }
    }
    return '';
}

/**
 * 构造 signtool sign 参数
 */
export function buildSignArgs(exePath, config, options = {}) {
    const args = ['sign', '/fd', 'sha256'];
    if (config.description) args.push('/d', config.description);
    const pfxPath = options.pfxPath || config.pfxPath;
    if (pfxPath) {
        args.push('/f', pfxPath);
        if (config.password) args.push('/p', config.password);
    } else if (config.thumbprint) {
        args.push('/sha1', config.thumbprint);
    } else if (config.pfxBase64) {
        throw new Error('base64 证书需先写入临时 PFX 文件');
    } else {
        throw new Error('未提供 PFX 文件或证书指纹');
    }
    const timestampUrl = options.timestampUrl !== undefined ? options.timestampUrl : config.timestampUrl;
    if (timestampUrl) {
        args.push('/tr', timestampUrl, '/td', 'sha256');
    }
    args.push(exePath);
    return args;
}

function runSigntool(signtool, args) {
    const result = spawnSync(signtool, args, {
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024
    });
    return {
        ok: result.status === 0,
        status: result.status,
        stdout: String(result.stdout || ''),
        stderr: String(result.stderr || result.error?.message || '')
    };
}

function preparePfxFile(config) {
    if (config.pfxPath) return {pfxPath: config.pfxPath, tempPath: null};
    if (config.pfxBase64) {
        const raw = config.pfxBase64.replace(/\s+/g, '');
        const buffer = Buffer.from(raw, 'base64');
        if (buffer.length === 0) throw new Error('WINDOWS_CERT_PFX_BASE64 不是有效的 base64 内容');
        const tempPath = path.join(os.tmpdir(), `fgo-tools-sign-${process.pid}-${Date.now()}.pfx`);
        fs.writeFileSync(tempPath, buffer, {mode: 0o600});
        return {pfxPath: tempPath, tempPath};
    }
    return {pfxPath: '', tempPath: null};
}

export function verifySignature(exePath, options = {}) {
    if (process.platform !== 'win32') return {status: 'Unsupported', subject: '', thumbprint: ''};
    const escaped = String(exePath).replace(/'/g, "''");
    const script = [
        "$ErrorActionPreference = 'Stop'",
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        `$s = Get-AuthenticodeSignature -LiteralPath '${escaped}'`,
        "$subject = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { '' }",
        "$thumb = if ($s.SignerCertificate) { $s.SignerCertificate.Thumbprint } else { '' }",
        '[pscustomobject]@{ Status = [string]$s.Status; Subject = $subject; Thumbprint = $thumb } | ConvertTo-Json -Compress'
    ].join('\n');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const result = spawnSync(options.powershellPath || 'powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        encoding: 'utf8',
        windowsHide: true
    });
    if (result.status !== 0) {
        throw new Error(`读取签名状态失败：${String(result.stderr || result.error?.message || '').trim()}`);
    }
    try {
        const parsed = JSON.parse(String(result.stdout || '').trim().replace(/^\uFEFF/, ''));
        return {
            status: parsed.Status || '',
            subject: parsed.Subject || '',
            thumbprint: parsed.Thumbprint || ''
        };
    } catch (err) {
        throw new Error(`解析签名状态失败：${err.message}`);
    }
}

/**
 * 对 exe 签名。未配置证书时返回 {signed:false}，不视为错误。
 */
export async function signWindowsFile(exePath, options = {}) {
    const config = {...getSigningConfig(options.env), ...options, env: undefined};
    if (!config.enabled) return {signed: false, reason: '未配置签名证书'};
    if (process.platform !== 'win32') {
        throw new Error('代码签名仅支持在 Windows 上执行');
    }
    if (!fs.existsSync(exePath)) throw new Error(`找不到要签名的文件：${exePath}`);
    const signtool = findSigntool({...process.env, ...(options.env || {}), SIGNTOOL_PATH: config.signtoolPath});
    if (!signtool) {
        throw new Error('未找到 signtool.exe，请安装 Windows SDK 或设置 SIGNTOOL_PATH');
    }

    const {pfxPath, tempPath} = preparePfxFile(config);
    const signConfig = {...config, pfxPath};
    const timestampUrls = [];
    if (config.timestampUrl) {
        timestampUrls.push(config.timestampUrl);
        for (const url of FALLBACK_TIMESTAMP_URLS) {
            if (!timestampUrls.includes(url)) timestampUrls.push(url);
        }
    }
    // 时间戳设为空字符串时直接不加时间戳
    if (!config.timestampUrl) timestampUrls.push('');

    let lastError = '';
    let timestamped = false;
    let usedTimestampUrl = '';
    try {
        for (const timestampUrl of timestampUrls) {
            const args = buildSignArgs(exePath, signConfig, {timestampUrl, pfxPath});
            const result = runSigntool(signtool, args);
            if (result.ok) {
                timestamped = !!timestampUrl;
                usedTimestampUrl = timestampUrl;
                lastError = '';
                break;
            }
            lastError = `${result.stderr.trim() || result.stdout.trim() || `signtool 退出码 ${result.status}`}`;
        }
        if (lastError && config.timestampUrl && !config.requireTimestamp) {
            console.warn('时间戳签名失败，尝试不带时间戳签名（仍可通过 Authenticode 校验）:', lastError.split(/\r?\n/).slice(-3).join(' '));
            const args = buildSignArgs(exePath, signConfig, {timestampUrl: '', pfxPath});
            const result = runSigntool(signtool, args);
            if (result.ok) {
                timestamped = false;
                usedTimestampUrl = '';
                lastError = '';
            } else {
                lastError = `${result.stderr.trim() || result.stdout.trim() || `signtool 退出码 ${result.status}`}`;
            }
        }
        if (lastError) {
            throw new Error(`signtool 签名失败：${lastError.split(/\r?\n/).slice(-6).join('\n')}`);
        }
        const verification = verifySignature(exePath);
        if (!verification.thumbprint) {
            throw new Error('签名后未检测到 Authenticode 签名');
        }
        if (!['Valid', 'UnknownError'].includes(verification.status)) {
            throw new Error(`签名校验未通过：${verification.status}`);
        }
        return {
            signed: true,
            timestamped,
            timestampUrl: usedTimestampUrl,
            verify: verification,
            signtool
        };
    } finally {
        if (tempPath) {
            try {
                fs.unlinkSync(tempPath);
            } catch (err) {
                // 忽略临时文件清理失败
            }
        }
    }
}
