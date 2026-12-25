import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import config from '../config.js';
import downloader from '../server/downloadServantData.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('CN/JP 从者与活动数据端点及更新函数已配置', () => {
    assert.equal(config.api.endpoints.basicServantJp, '/export/JP/basic_servant.json');
    assert.equal(config.api.endpoints.basicEventJp, '/export/JP/basic_event.json');
    assert.equal(config.api.endpoints.niceServantJp, '/export/JP/nice_servant.json');
    assert.equal(config.api.endpoints.niceEventJp, '/export/JP/nice_event.json');
    assert.equal(config.api.endpoints.revivalShops, '/nice/CN/shop/search?type=revivalItem&limit=2000');
    assert.equal(config.api.endpoints.revivalShopsJp, '/nice/JP/shop/search?type=revivalItem&limit=2000');
    assert.equal(typeof downloader.checkAndUpdateBasicServantJpData, 'function');
    assert.equal(typeof downloader.checkAndUpdateBasicEventJpData, 'function');
    assert.equal(typeof downloader.checkAndUpdateNiceServantJpData, 'function');
    assert.equal(typeof downloader.checkAndUpdateNiceEventJpData, 'function');
    assert.equal(typeof downloader.checkAndUpdateRevivalShopsData, 'function');
    assert.equal(typeof downloader.checkAndUpdateRevivalShopsJpData, 'function');
    assert.equal(typeof downloader.downloadAllBondCEImages, 'function');
    assert.equal(config.paths.cesImagesDir, path.join(repoRoot, 'public', 'images', 'ces'));
    assert.equal(config.paths.dataDir, path.join(repoRoot, 'data'));
    assert.equal(config.paths.publicDir, path.join(repoRoot, 'public'));
});
