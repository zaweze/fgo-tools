// 写入 Windows PE 文件版本资源（VersionInfo）与图标（rcedit）
import fs from 'node:fs';
import path from 'node:path';
import {repoRoot} from './build-server.mjs';

/**
 * SemVer → Windows 四段数字版本：1.2.3 / 1.2.3-beta.1 → 1.2.3.0
 */
export function semverToQuad(version) {
    const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''));
    if (!match) return '0.0.0.0';
    return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}.0`;
}

export function defaultIconPath(options = {}) {
    const explicit = options.iconPath || process.env.APP_ICON;
    if (explicit) return path.resolve(explicit);
    const generated = path.join(repoRoot, 'assets', 'fgo-tools.ico');
    if (fs.existsSync(generated)) return generated;
    return path.join(repoRoot, 'public', 'favicon.ico');
}

export function buildResourceOptions(buildInfo, options = {}) {
    const icon = defaultIconPath(options);
    const quad = semverToQuad(buildInfo.version);
    return {
        icon,
        'file-version': quad,
        'product-version': quad,
        'version-string': {
            FileDescription: 'FGO 羁绊计算器',
            CompanyName: 'fgo-tools contributors',
            LegalCopyright: 'Copyright © 2026 fgo-tools contributors. AGPL-3.0-or-later',
            OriginalFilename: 'fgo-tools.exe',
            ProductName: 'FGO Bond Calculator',
            InternalName: 'fgo-tools',
            Comments: `v${buildInfo.version} (${buildInfo.commit}${buildInfo.dirty ? '-dirty' : ''}), built ${buildInfo.buildTime}`
        }
    };
}

/**
 * 清除 PE 中已有的 Authenticode 签名目录（证书表）。
 *
 * Node 26 的 `--build-sea` 会在原 node.exe 的证书表位置插入新的 .rsrc 节，
 * 但 PE 可选头里的 Security Directory 仍指向旧偏移/旧大小，导致 signtool 报
 * 0x800700C1（bad exe format）无法签名；rcedit 之后该目录也可能残留。
 * 这里把 Security Directory 清零，并在文件末尾恰好是旧证书表时裁掉旧签名数据。
 */
export function stripEmbeddedSignature(exePath) {
    const buffer = fs.readFileSync(exePath);
    if (buffer.length < 64 || buffer.readUInt16LE(0) !== 0x5A4D) return false;
    const peOffset = buffer.readUInt32LE(0x3C);
    if (peOffset + 24 > buffer.length || buffer.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') return false;
    const fileHeader = peOffset + 4;
    const numberOfSections = buffer.readUInt16LE(fileHeader + 2);
    const sizeOfOptionalHeader = buffer.readUInt16LE(fileHeader + 16);
    const optional = fileHeader + 20;
    const magic = buffer.readUInt16LE(optional);
    const dataDirectory = optional + (magic === 0x20B ? 112 : 96);
    const securityDirOffset = dataDirectory + 4 * 8;
    if (securityDirOffset + 8 > buffer.length) return false;
    const certOffset = buffer.readUInt32LE(securityDirOffset);
    const certSize = buffer.readUInt32LE(securityDirOffset + 4);
    if (certOffset === 0 && certSize === 0) return false;

    const sectionTable = optional + sizeOfOptionalHeader;
    let lastSectionEnd = 0;
    for (let i = 0; i < numberOfSections; i++) {
        const entry = sectionTable + i * 40;
        if (entry + 40 > buffer.length) break;
        const rawSize = buffer.readUInt32LE(entry + 16);
        const rawPtr = buffer.readUInt32LE(entry + 20);
        if (rawSize > 0) lastSectionEnd = Math.max(lastSectionEnd, rawPtr + rawSize);
    }

    buffer.writeUInt32LE(0, securityDirOffset);
    buffer.writeUInt32LE(0, securityDirOffset + 4);

    let output = buffer;
    // 旧签名正好作为尾部 overlay 残留（build-sea 的输出就是这样）时一并裁掉
    if (certSize > 0 && lastSectionEnd > 0 && buffer.length - lastSectionEnd === certSize) {
        output = buffer.subarray(0, lastSectionEnd);
    }
    fs.writeFileSync(exePath, output);
    return true;
}

export async function applyWindowsResources(exePath, buildInfo, options = {}) {
    if (process.platform !== 'win32') {
        console.warn('非 Windows 平台，跳过 PE 资源写入');
        return false;
    }
    if (!fs.existsSync(exePath)) {
        throw new Error(`找不到要写入资源的可执行文件：${exePath}`);
    }
    // 先清理 build-sea 遗留的旧证书表指向/残留签名，rcedit 之后再做一次兜底
    stripEmbeddedSignature(exePath);
    let rcedit;
    try {
        ({rcedit} = await import('rcedit'));
    } catch (err) {
        throw new Error(`无法加载 rcedit，请先运行 npm install（${err.message}）`);
    }
    const resourceOptions = buildResourceOptions(buildInfo, options);
    if (!fs.existsSync(resourceOptions.icon)) {
        throw new Error(`图标文件不存在：${resourceOptions.icon}`);
    }
    await rcedit(exePath, resourceOptions);
    stripEmbeddedSignature(exePath);
    return true;
}
