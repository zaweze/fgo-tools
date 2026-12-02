// 启动后自动打开浏览器的命令构造测试：只验证各平台命令，不真的拉起浏览器
import test from 'node:test';
import assert from 'node:assert/strict';

import openBrowser from '../server/openBrowser.js';

const {buildCommand} = openBrowser;

test('buildCommand：Windows 用 cmd start，首个参数留空作窗口标题', () => {
    assert.deepEqual(buildCommand('http://localhost:3001', 'win32'), {
        command: 'cmd',
        args: ['/c', 'start', '', 'http://localhost:3001']
    });
});

test('buildCommand：macOS 用 open', () => {
    assert.deepEqual(buildCommand('http://localhost:3001', 'darwin'), {
        command: 'open',
        args: ['http://localhost:3001']
    });
});

test('buildCommand：其它平台回退到 xdg-open', () => {
    assert.deepEqual(buildCommand('http://localhost:3001', 'linux'), {
        command: 'xdg-open',
        args: ['http://localhost:3001']
    });
});
