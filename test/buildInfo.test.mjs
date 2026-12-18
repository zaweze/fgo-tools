import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const buildInfo = require('../server/buildInfo.js');
const {renderHtml} = require('../server/htmlRenderer.js');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempPublic(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgo-buildinfo-'));
    for (const [rel, content] of Object.entries(files)) {
        const full = path.join(dir, rel);
        fs.mkdirSync(path.dirname(full), {recursive: true});
        fs.writeFileSync(full, content, 'utf8');
    }
    return dir;
}

test('assetVersion 随前端文件内容变化而变化', () => {
    const dir = makeTempPublic({
        'index.html': '<script src="/app.js?v={{v}}"></script>',
        'app.js': "import './modules/a.js';\n",
        'modules/a.js': 'export const a = 1;\n'
    });
    const before = buildInfo.computeAssetHash(dir);
    fs.writeFileSync(path.join(dir, 'modules/a.js'), 'export const a = 2;\n', 'utf8');
    const after = buildInfo.computeAssetHash(dir);
    assert.notEqual(before, after);

    // 追加另一个模块也会影响哈希
    fs.writeFileSync(path.join(dir, 'modules/b.js'), 'export const b = 1;\n', 'utf8');
    assert.notEqual(after, buildInfo.computeAssetHash(dir));
    fs.rmSync(dir, {recursive: true, force: true});
});

test('computeBuildInfo 汇总版本、commit、dirty 与资源版本', () => {
    const dir = makeTempPublic({
        'app.js': 'console.log(1);\n',
        'build-info.json': JSON.stringify({buildTime: '2026-01-02T03:04:05.000Z'})
    });
    const info = buildInfo.computeBuildInfo({
        appRoot: dir,
        publicDir: dir,
        version: '2.3.4',
        gitInfo: {commit: 'abc1234', dirty: true},
        now: '2026-05-06T07:08:09.000Z'
    });
    assert.equal(info.version, '2.3.4');
    assert.equal(info.commit, 'abc1234');
    assert.equal(info.dirty, true);
    assert.equal(info.buildTime, '2026-01-02T03:04:05.000Z');
    assert.match(info.assetVersion, /^2\.3\.4-[0-9a-f]{8}$/);
    assert.equal(info.assetVersion, `2.3.4-${buildInfo.computeAssetHash(dir).slice(0, 8)}`);
    fs.rmSync(dir, {recursive: true, force: true});
});

test('package.json 版本与仓库一致，资源版本由内容生成', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const info = buildInfo.computeBuildInfo({
        appRoot: repoRoot,
        publicDir: path.join(repoRoot, 'public'),
        gitInfo: null
    });
    assert.equal(info.version, pkg.version);
    assert.match(info.assetVersion, new RegExp(`^${pkg.version.replace(/[.+]/g, '\\$&')}-[0-9a-f]{8}$`));
});

test('renderHtml 注入资源版本、应用版本、commit 与构建时间', () => {
    const template = `url="/app.js?v={{v}}" version="{{appVersion}}" commit="{{commit}}" time="{{buildTime}}"`;
    const html = renderHtml(template, {
        assetVersion: '1.2.0-abcd1234',
        version: '1.2.0',
        commit: 'abc1234',
        buildTime: '2026-01-02T03:04:05.000Z',
        dirty: false
    });
    assert.equal(
        html,
        'url="/app.js?v=1.2.0-abcd1234" version="1.2.0" commit="abc1234" time="2026-01-02T03:04:05.000Z"'
    );
    // 非法字符被剔除，不能破坏 HTML/JS 上下文
    const escaped = renderHtml(`'{{commit}}'`, {commit: "x';alert(1);//"});
    assert.equal(escaped, "'xalert1'");
});

test('build-info 生成时显式 buildTime 优先于旧 build-info.json', () => {
    const dir = makeTempPublic({
        'app.js': 'console.log(1);\n',
        'build-info.json': JSON.stringify({buildTime: '2026-01-02T03:04:05.000Z'})
    });
    const info = buildInfo.computeBuildInfo({
        appRoot: dir,
        publicDir: dir,
        version: '2.3.4',
        gitInfo: null,
        buildTime: '2026-06-07T08:09:10.000Z'
    });
    assert.equal(info.buildTime, '2026-06-07T08:09:10.000Z');
    fs.rmSync(dir, {recursive: true, force: true});
});
