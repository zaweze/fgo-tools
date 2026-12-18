import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const {semverToQuad, buildResourceOptions, validateIconEntrySizes} = await import('../scripts/win-resources.mjs');
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('semverToQuad 把 SemVer 转为 Windows 四段数字版本', () => {
    assert.equal(semverToQuad('1.2.3'), '1.2.3.0');
    assert.equal(semverToQuad('v2.10.0-beta.1'), '2.10.0.0');
    assert.equal(semverToQuad('0.0.1'), '0.0.1.0');
    assert.equal(semverToQuad('not-a-version'), '0.0.0.0');
});

test('文件版本资源字段与图标路径正确', () => {
    const info = {
        version: '1.1.0',
        commit: 'abc1234',
        dirty: false,
        buildTime: '2026-01-02T03:04:05.000Z'
    };
    const options = buildResourceOptions(info);
    assert.equal(options['file-version'], '1.1.0.0');
    assert.equal(options['product-version'], '1.1.0.0');
    assert.equal(options['version-string'].ProductName, 'FGO Bond Calculator');
    assert.equal(options['version-string'].OriginalFilename, 'fgo-tools.exe');
    assert.equal(options['version-string'].FileDescription, 'FGO 羁绊计算器');
    assert.match(options['version-string'].Comments, /v1\.1\.0 \(abc1234\)/);
    assert.equal(fs.existsSync(options.icon), true, `图标不存在：${options.icon}`);
    assert.equal(options.icon, path.join(repoRoot, 'assets', 'fgo-tools.ico'));
});

test('应用图标与 favicon 是包含多尺寸的合法 ICO', () => {
    for (const rel of ['assets/fgo-tools.ico', 'public/favicon.ico']) {
        const buffer = fs.readFileSync(path.join(repoRoot, rel));
        assert.equal(buffer.readUInt16LE(0), 0);
        assert.equal(buffer.readUInt16LE(2), 1);
        const count = buffer.readUInt16LE(4);
        const sizes = [];
        for (let i = 0; i < count; i++) {
            const entry = 6 + i * 16;
            sizes.push(buffer[entry] === 0 ? 256 : buffer[entry]);
            const offset = buffer.readUInt32LE(entry + 12);
            const length = buffer.readUInt32LE(entry + 8);
            assert.ok(offset + length <= buffer.length, `${rel} 图标数据越界`);
        }
        assert.ok(sizes.includes(16), `${rel} 缺少 16x16`);
    }
    const appIcon = fs.readFileSync(path.join(repoRoot, 'assets/fgo-tools.ico'));
    const appSizes = [];
    for (let i = 0; i < appIcon.readUInt16LE(4); i++) {
        const entry = 6 + i * 16;
        appSizes.push(appIcon[entry] === 0 ? 256 : appIcon[entry]);
    }
    assert.ok(appSizes.includes(256), '应用图标缺少 256x256');
});

test('图标条目大小不超过 rcedit 的 65535 字节上限', () => {
    assert.doesNotThrow(() => validateIconEntrySizes(path.join(repoRoot, 'assets/fgo-tools.ico')));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgo-ico-'));
    try {
        const tooLarge = path.join(dir, 'big.ico');
        // 一个最小 ICO：头部 + 1 个条目，声明 256px 条目 65536 字节
        const header = Buffer.alloc(6 + 16 + 1);
        header.writeUInt16LE(0, 0);
        header.writeUInt16LE(1, 2);
        header.writeUInt16LE(1, 4);
        header.writeUInt8(0, 6);
        header.writeUInt8(0, 7);
        header.writeUInt16LE(1, 10);
        header.writeUInt16LE(32, 12);
        header.writeUInt32LE(65536, 14);
        header.writeUInt32LE(22, 18);
        fs.writeFileSync(tooLarge, header);
        assert.throws(() => validateIconEntrySizes(tooLarge), /65535/);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});
