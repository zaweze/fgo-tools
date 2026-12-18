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
 * rcedit 写 ICO 图标组时，会把每个条目的 dwBytesInRes 按 16 位截断；
 * 若某个尺寸的 PNG 超过 65535 字节，Windows 放大图标视图可能无法加载新图标。
 * 构建前校验并在超限时明确报错。
 */
export function validateIconEntrySizes(iconPath) {
    const buffer = fs.readFileSync(iconPath);
    if (buffer.length < 6 || buffer.readUInt16LE(0) !== 0 || buffer.readUInt16LE(2) !== 1) {
        throw new Error(`无效的 ICO 图标文件：${iconPath}`);
    }
    const count = buffer.readUInt16LE(4);
    const tooLarge = [];
    for (let i = 0; i < count; i++) {
        const entry = 6 + i * 16;
        const width = buffer[entry] === 0 ? 256 : buffer[entry];
        const bytes = buffer.readUInt32LE(entry + 8);
        if (bytes > 65535) tooLarge.push(`${width}px（${bytes} 字节）`);
    }
    if (tooLarge.length > 0) {
        throw new Error(
            `图标 ${iconPath} 的条目超过 65535 字节：${tooLarge.join('、')}。` +
            'rcedit 会把图标组中的大小字段截断为 16 位，导致 Windows 大图标视图显示旧图标；' +
            '请压缩对应尺寸的 PNG 或移除该尺寸后重试'
        );
    }
}

export async function applyWindowsResources(exePath, buildInfo, options = {}) {
    if (process.platform !== 'win32') {
        console.warn('非 Windows 平台，跳过 PE 资源写入');
        return false;
    }
    if (!fs.existsSync(exePath)) {
        throw new Error(`找不到要写入资源的可执行文件：${exePath}`);
    }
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
    validateIconEntrySizes(resourceOptions.icon);
    await rcedit(exePath, resourceOptions);
    return true;
}
