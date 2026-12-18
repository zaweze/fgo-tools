import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {createAppPaths, defaultFallbackRoot, ensureAppDirs} = require('../server/appPaths.js');
const fs = await import('node:fs');
const os = await import('node:os');

test('开发环境：APP_ROOT 为仓库根目录，数据与图片都在仓库内', () => {
    const repo = path.resolve('F:/DEV/repo');
    const paths = createAppPaths({
        env: {},
        platform: 'win32',
        repoRoot: repo,
        isSea: false,
        isWritable: () => true
    });
    assert.equal(paths.appRoot, repo);
    assert.equal(paths.storageRoot, repo);
    assert.equal(paths.dataDir, path.join(repo, 'data'));
    assert.equal(paths.servantDetailsDir, path.join(repo, 'data', 'servant_details'));
    assert.equal(paths.publicDir, path.join(repo, 'public'));
    assert.equal(paths.imagesRoot, path.join(repo, 'public', 'images'));
    assert.equal(paths.imagesDir, path.join(repo, 'public', 'images', 'servants'));
    assert.equal(paths.cesImagesDir, path.join(repo, 'public', 'images', 'ces'));
    assert.equal(paths.configLocalPath, path.join(repo, 'config.local.json'));
    assert.equal(paths.isPackaged, false);
});

test('SEA 单 exe：APP_ROOT 为 exe 目录，不可写时回退到用户数据目录', () => {
    const env = {LOCALAPPDATA: path.resolve('C:/Users/tester/AppData/Local')};
    const paths = createAppPaths({
        env,
        platform: 'win32',
        execPath: path.resolve('C:/Program Files/fgo-tools/fgo-tools.exe'),
        repoRoot: path.resolve('C:/somewhere/else'),
        isSea: true,
        isWritable: () => false
    });
    const expectedAppRoot = path.dirname(path.resolve('C:/Program Files/fgo-tools/fgo-tools.exe'));
    const expectedStorage = path.join(env.LOCALAPPDATA, 'fgo-tools');
    assert.equal(paths.appRoot, expectedAppRoot);
    assert.equal(paths.storageRoot, expectedStorage);
    assert.equal(paths.publicDir, path.join(expectedAppRoot, 'public'));
    assert.equal(paths.dataDir, path.join(expectedStorage, 'data'));
    assert.equal(paths.imagesRoot, path.join(expectedStorage, 'public', 'images'));
    assert.equal(paths.configLocalPath, path.join(expectedStorage, 'config.local.json'));
    assert.equal(paths.isPackaged, true);
    assert.equal(paths.isSea, true);
});

test('便携包：APP_ROOT 环境变量决定程序目录，可写时数据目录跟随程序目录', () => {
    const appRoot = path.resolve('D:/games/fgo-tools');
    const paths = createAppPaths({
        env: {APP_ROOT: appRoot},
        platform: 'win32',
        repoRoot: path.resolve('C:/repo'),
        isSea: false,
        isWritable: () => true
    });
    assert.equal(paths.appRoot, appRoot);
    assert.equal(paths.storageRoot, appRoot);
    assert.equal(paths.dataDir, path.join(appRoot, 'data'));
    assert.equal(paths.isPackaged, true);
});

test('FGO_DATA_DIR 可自定义可写数据根目录（相对 APP_ROOT 解析）', () => {
    const appRoot = path.resolve('D:/games/fgo-tools');
    const paths = createAppPaths({
        env: {APP_ROOT: appRoot, FGO_DATA_DIR: 'userdata'},
        platform: 'win32',
        isSea: false,
        isWritable: () => true
    });
    assert.equal(paths.appRoot, appRoot);
    assert.equal(paths.storageRoot, path.join(appRoot, 'userdata'));
    assert.equal(paths.dataDir, path.join(appRoot, 'userdata', 'data'));
    assert.equal(paths.publicDir, path.join(appRoot, 'public'));
});

test('各平台默认回退目录位于用户目录下', () => {
    assert.equal(
        defaultFallbackRoot({LOCALAPPDATA: 'C:/Users/u/AppData/Local'}, 'win32'),
        path.join('C:/Users/u/AppData/Local', 'fgo-tools')
    );
    assert.equal(
        defaultFallbackRoot({HOME: '/home/u'}, 'darwin'),
        path.join('/home/u', 'Library', 'Application Support', 'fgo-tools')
    );
    assert.equal(
        defaultFallbackRoot({HOME: '/home/u', XDG_DATA_HOME: '/data/u'}, 'linux'),
        path.join('/data/u', 'fgo-tools')
    );
});

test('ensureAppDirs 为干净机器创建数据与图片目录', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fgo-appdirs-'));
    const paths = createAppPaths({
        env: {APP_ROOT: root},
        platform: 'win32',
        isSea: false,
        isWritable: () => true
    });
    try {
        assert.equal(fs.existsSync(paths.dataDir), false);
        ensureAppDirs(paths);
        for (const dir of [paths.storageRoot, paths.dataDir, paths.imagesDir, paths.cesImagesDir]) {
            assert.equal(fs.existsSync(dir), true, dir);
        }
    } finally {
        fs.rmSync(root, {recursive: true, force: true});
    }
});
