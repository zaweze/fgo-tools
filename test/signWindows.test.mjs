import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const {getSigningConfig, buildSignArgs, findSigntool} = await import('../scripts/sign-windows.mjs');

test('未配置证书时签名功能保持关闭', () => {
    const config = getSigningConfig({});
    assert.equal(config.enabled, false);
    assert.equal(config.timestampUrl, 'http://timestamp.digicert.com');
    // CI 中未配置的 vars 会传空字符串，应保持默认时间戳而不是关闭
    assert.equal(getSigningConfig({WINDOWS_TIMESTAMP_URL: ''}).timestampUrl, 'http://timestamp.digicert.com');
    assert.equal(getSigningConfig({WINDOWS_TIMESTAMP_URL: 'none'}).timestampUrl, '');
    assert.equal(getSigningConfig({WINDOWS_DISABLE_TIMESTAMP: '1'}).timestampUrl, '');
    assert.equal(getSigningConfig({WINDOWS_CERT_PFX: 'a.pfx'}).enabled, true);
    assert.equal(getSigningConfig({WINDOWS_CERT_PFX_BASE64: 'AAAA'}).enabled, true);
    assert.equal(getSigningConfig({WINDOWS_CERT_THUMBPRINT: 'ABC'}).enabled, true);
});

test('buildSignArgs 生成 PFX 与证书指纹两类签名参数', () => {
    const pfxConfig = {
        enabled: true,
        pfxPath: 'C:/certs/code.pfx',
        pfxBase64: '',
        password: 'secret',
        thumbprint: '',
        timestampUrl: 'http://timestamp.example.test',
        description: 'FGO 羁绊计算器',
        requireTimestamp: false
    };
    const args = buildSignArgs('C:/dist/app.exe', pfxConfig);
    assert.deepEqual(args.slice(0, 5), ['sign', '/fd', 'sha256', '/d', 'FGO 羁绊计算器']);
    assert.deepEqual(args.slice(args.indexOf('/f'), args.indexOf('/f') + 4), ['/f', 'C:/certs/code.pfx', '/p', 'secret']);
    assert.deepEqual(args.slice(args.indexOf('/tr'), args.indexOf('/tr') + 4), ['/tr', 'http://timestamp.example.test', '/td', 'sha256']);
    assert.equal(args.at(-1), 'C:/dist/app.exe');

    const thumbConfig = {...pfxConfig, pfxPath: '', thumbprint: 'ABCDEF'};
    const thumbArgs = buildSignArgs('C:/dist/app.exe', thumbConfig);
    assert.deepEqual(thumbArgs.slice(thumbArgs.indexOf('/sha1'), thumbArgs.indexOf('/sha1') + 2), ['/sha1', 'ABCDEF']);
    assert.equal(thumbArgs.includes('/f'), false);

    const noTimestamp = buildSignArgs('C:/dist/app.exe', thumbConfig, {timestampUrl: ''});
    assert.equal(noTimestamp.includes('/tr'), false);
});

test('findSigntool 优先使用 SIGNTOOL_PATH', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgo-sign-'));
    try {
        const fake = path.join(dir, 'signtool.exe');
        fs.writeFileSync(fake, '');
        assert.equal(findSigntool({SIGNTOOL_PATH: fake}), fake);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});
