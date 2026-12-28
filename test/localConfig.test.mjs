import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {createLocalConfigStore, defaults, normalizeLocalConfig} = require('../server/localConfig.js');

test('本地配置：默认为空、保存合并字段且写入文件', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgo-local-config-'));
    const filePath = path.join(dir, 'config.local.json');
    try {
        const store = createLocalConfigStore(filePath);
        assert.deepEqual(store.get(), {
            topLoginDir: '',
            adbPath: '',
            proxyUrl: '',
            initialSetupDone: false
        }, '首次读取（文件不存在）时配置项应为空');
        assert.deepEqual(defaults, {
            topLoginDir: '',
            adbPath: '',
            proxyUrl: '',
            initialSetupDone: false
        });
        assert.equal(fs.existsSync(filePath), false, 'GET 不应提前创建配置文件');

        const first = await store.save({
            topLoginDir: '  \\\\server\\fgo-toplogin  ',
            adbPath: '  C:\\platform-tools\\adb.exe  ',
            proxyUrl: '  http://127.0.0.1:10808  '
        });
        assert.deepEqual(first, {
            topLoginDir: '\\\\server\\fgo-toplogin',
            adbPath: 'C:\\platform-tools\\adb.exe',
            proxyUrl: 'http://127.0.0.1:10808',
            initialSetupDone: true
        });
        assert.equal(fs.existsSync(filePath), true);
        assert.equal(fs.existsSync(`${filePath}.tmp`), false, '临时文件应已改名');

        // 新实例从磁盘读取，验证持久化
        const reloaded = createLocalConfigStore(filePath);
        assert.deepEqual(reloaded.get(), first);

        // 只更新一个字段时保留另一个字段
        const second = await reloaded.save({adbPath: ''});
        assert.deepEqual(second, {
            topLoginDir: '\\\\server\\fgo-toplogin',
            adbPath: '',
            proxyUrl: 'http://127.0.0.1:10808',
            initialSetupDone: true
        });

        // 关闭首次弹窗时的空保存也会标记初始化完成
        await reloaded.save({});
        assert.equal(reloaded.get().initialSetupDone, true);
        assert.equal(reloaded.get().topLoginDir, '\\\\server\\fgo-toplogin');
        assert.equal(reloaded.get().proxyUrl, 'http://127.0.0.1:10808');
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});

test('本地配置：非字符串/未知字段被安全归一化', () => {
    assert.deepEqual(normalizeLocalConfig({
        topLoginDir: 123,
        adbPath: null,
        proxyUrl: 456,
        initialSetupDone: 'yes',
        unknownField: 'ignored'
    }), {
        topLoginDir: '',
        adbPath: '',
        proxyUrl: '',
        initialSetupDone: false
    });
    assert.deepEqual(normalizeLocalConfig({
        topLoginDir: ' a ',
        adbPath: ' b ',
        proxyUrl: ' c ',
        initialSetupDone: true
    }), {
        topLoginDir: 'a',
        adbPath: 'b',
        proxyUrl: 'c',
        initialSetupDone: true
    });
});
