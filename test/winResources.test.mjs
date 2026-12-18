import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const {semverToQuad, buildResourceOptions, stripEmbeddedSignature} = await import('../scripts/win-resources.mjs');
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

function makeSyntheticPe({certOffset, certSize, trailing}) {
    const buffer = Buffer.alloc(trailing);
    buffer.write('MZ', 0, 'ascii');
    const peOffset = 0x80;
    buffer.writeUInt32LE(peOffset, 0x3C);
    buffer.write('PE\0\0', peOffset, 'ascii');
    const fileHeader = peOffset + 4;
    buffer.writeUInt16LE(1, fileHeader + 2); // NumberOfSections
    buffer.writeUInt16LE(0xF0, fileHeader + 16); // SizeOfOptionalHeader
    const optional = fileHeader + 20;
    buffer.writeUInt16LE(0x20B, optional); // PE32+
    const dataDirectory = optional + 112;
    const securityDir = dataDirectory + 4 * 8;
    buffer.writeUInt32LE(certOffset, securityDir);
    buffer.writeUInt32LE(certSize, securityDir + 4);
    const section = optional + 0xF0;
    buffer.writeUInt32LE(0x100, section + 16); // SizeOfRawData
    buffer.writeUInt32LE(0x200, section + 20); // PointerToRawData
    return {buffer, securityDir, lastSectionEnd: 0x300};
}

test('stripEmbeddedSignature 清除 Security Directory 并裁掉尾部旧证书表', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgo-pe-'));
    try {
        const file = path.join(dir, 'sea.exe');
        const {buffer, securityDir} = makeSyntheticPe({certOffset: 0x200, certSize: 0x40, trailing: 0x340});
        fs.writeFileSync(file, buffer);
        assert.equal(stripEmbeddedSignature(file), true);
        const cleaned = fs.readFileSync(file);
        assert.equal(cleaned.readUInt32LE(securityDir), 0);
        assert.equal(cleaned.readUInt32LE(securityDir + 4), 0);
        assert.equal(cleaned.length, 0x300, '尾部旧证书表应被裁掉');

        // 没有证书目录时不做修改
        assert.equal(stripEmbeddedSignature(file), false);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});
