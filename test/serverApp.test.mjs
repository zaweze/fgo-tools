import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {app} = require('../server/server.js');
const {getBuildInfo} = require('../server/buildInfo.js');

let server;
let baseUrl;

test.before(async () => {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    await new Promise((resolve) => server.close(resolve));
});

test('/api/version 返回构建信息与应用版本一致', async () => {
    const response = await fetch(`${baseUrl}/api/version`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') || '', /no-store/);
    const info = await response.json();
    assert.equal(info.version, getBuildInfo().version);
    assert.match(info.version, /^\d+\.\d+\.\d+/);
    assert.equal(info.assetVersion, getBuildInfo().assetVersion);
    assert.match(info.assetVersion, /^[0-9A-Za-z.+-]+$/);
    assert.equal(typeof info.commit, 'string');
    assert.equal(typeof info.buildTime, 'string');
});

test('/api/data-status 包含 appVersion 与 dataRevision', async () => {
    const response = await fetch(`${baseUrl}/api/data-status`);
    assert.equal(response.status, 200);
    const status = await response.json();
    assert.equal(typeof status.isUpdating, 'boolean');
    assert.equal(status.appVersion, getBuildInfo().version);
    assert.match(status.dataRevision, /^[0-9a-f]{10}$/);
    assert.ok(status.dataUpdatedAt === null || typeof status.dataUpdatedAt === 'string');
});

test('HTML 占位符被替换，入口脚本带资源版本', async () => {
    const info = getBuildInfo();
    const response = await fetch(`${baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.equal(/\{\{(v|appVersion|commit|buildTime)\}\}/.test(html), false);
    assert.ok(html.includes(`window.__ASSET_VERSION__ = '${info.assetVersion}'`));
    assert.ok(html.includes(`window.__APP_VERSION__ = '${info.version}'`));
    // 数据未更新时返回加载页，也应已注入版本
    assert.ok(html.includes(info.assetVersion));
});

test('入口脚本与子模块、Worker 的 import 使用同一资源版本', async () => {
    const info = getBuildInfo();
    const expected = `?v=${encodeURIComponent(info.assetVersion)}`;
    for (const [url, pattern] of [
        ['/app.js', /from '\.\/modules\/constants\.js\?v=/],
        ['/modules/bondMath.js', /from '\.\/constants\.js\?v=/],
        ['/optimal-bond-worker.js', /from '\.\/modules\/bondBonusRules\.js\?v=/]
    ]) {
        const response = await fetch(`${baseUrl}${url}`);
        assert.equal(response.status, 200, url);
        assert.match(response.headers.get('cache-control') || '', /no-cache/);
        const source = await response.text();
        assert.match(source, pattern, url);
        assert.ok(source.includes(expected), `${url} 应包含资源版本 ${expected}`);
    }
});
