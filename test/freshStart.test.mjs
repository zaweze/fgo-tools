import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import net from 'node:net';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function getFreePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const port = server.address().port;
            server.close(() => resolve(port));
        });
    });
}

async function waitForServer(baseUrl, timeoutMs = 15000) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
        try {
            const response = await fetch(`${baseUrl}/api/version`);
            if (response.ok) return;
        } catch (err) {
            // 还没启动
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('服务器未在预期时间内启动');
}

test('干净数据目录首次启动：自动创建目录、缺少账号数据不崩溃、加载页等待数据就绪', async () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fgo-fresh-'));
    const port = await getFreePort();
    const child = spawn(process.execPath, ['server/server.js'], {
        cwd: repoRoot,
        env: {
            ...process.env,
            PORT: String(port),
            BIND_HOST: '127.0.0.1',
            OPEN_BROWSER: '0',
            SKIP_DATA_UPDATE: '1',
            FGO_DATA_DIR: dataRoot,
            SINGLE_INSTANCE: '0',
            APP_ROOT: ''
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });

    const baseUrl = `http://127.0.0.1:${port}`;
    try {
        await waitForServer(baseUrl);

        // 干净机器上 data/ 与 images 目录被自动创建
        assert.equal(fs.existsSync(path.join(dataRoot, 'data')), true);
        assert.equal(fs.existsSync(path.join(dataRoot, 'public', 'images', 'servants')), true);
        assert.equal(fs.existsSync(path.join(dataRoot, 'public', 'images', 'ces')), true);

        // 没有 topLogin 时 /api/user 返回 null，且不能导致进程崩溃
        const userResponse = await fetch(`${baseUrl}/api/user`);
        assert.equal(userResponse.status, 200);
        assert.equal(await userResponse.json(), null);

        const statusResponse = await fetch(`${baseUrl}/api/data-status`);
        const status = await statusResponse.json();
        assert.equal(status.isUpdating, false);
        assert.equal(status.dataReady, false);

        // 数据未就绪时首页仍是加载页，并已注入版本信息
        const html = await (await fetch(`${baseUrl}/`)).text();
        assert.ok(html.includes('正在加载最新数据'));

        // 进程仍然存活
        assert.equal(child.exitCode, null, output);
        assert.equal(child.signalCode, null, output);

        // 再次请求 /api/user 也不会崩溃（验证流未创建）
        const again = await fetch(`${baseUrl}/api/user`);
        assert.equal(again.status, 200);
        assert.equal(await again.json(), null);
        assert.equal(child.exitCode, null, output);
    } finally {
        if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
            await new Promise((resolve) => {
                const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3000);
                child.once('exit', () => { clearTimeout(timer); resolve(); });
            });
        }
        fs.rmSync(dataRoot, {recursive: true, force: true});
    }
});
