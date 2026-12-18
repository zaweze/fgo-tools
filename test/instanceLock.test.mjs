import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {acquireInstanceLock, releaseInstanceLock} = require('../server/instanceLock.js');

test('单实例锁：存活进程占用时返回已有实例信息，释放后可重新获取', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgo-lock-'));
    const lockPath = path.join(dir, 'fgo-tools.lock');
    const first = acquireInstanceLock(lockPath, {pid: 4242, port: 3001, isAlive: (pid) => pid === 4242});
    assert.equal(first.acquired, true);
    const second = acquireInstanceLock(lockPath, {pid: 4343, port: 3002, isAlive: (pid) => pid === 4242});
    assert.equal(second.acquired, false);
    assert.equal(second.pid, 4242);
    assert.equal(second.port, 3001);

    releaseInstanceLock(lockPath, 4242);
    assert.equal(fs.existsSync(lockPath), false);
    const third = acquireInstanceLock(lockPath, {pid: 5555, port: 3003, isAlive: () => false});
    assert.equal(third.acquired, true);
    assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, 5555);
    fs.rmSync(dir, {recursive: true, force: true});
});

test('单实例锁：进程已死亡的旧锁会被覆盖', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgo-lock-'));
    const lockPath = path.join(dir, 'fgo-tools.lock');
    fs.writeFileSync(lockPath, JSON.stringify({pid: 999999, port: 3001}), 'utf8');
    const result = acquireInstanceLock(lockPath, {pid: 1234, port: 3005, isAlive: () => false});
    assert.equal(result.acquired, true);
    assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, 1234);
    fs.rmSync(dir, {recursive: true, force: true});
});
