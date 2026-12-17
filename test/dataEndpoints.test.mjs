import test from 'node:test';
import assert from 'node:assert/strict';

import config from '../config.js';
import downloader from '../server/downloadServantData.js';

test('CN/JP 从者与活动数据端点及更新函数已配置', () => {
    assert.equal(config.api.endpoints.basicServantJp, '/export/JP/basic_servant.json');
    assert.equal(config.api.endpoints.basicEventJp, '/export/JP/basic_event.json');
    assert.equal(config.api.endpoints.niceServantJp, '/export/JP/nice_servant.json');
    assert.equal(config.api.endpoints.niceEventJp, '/export/JP/nice_event.json');
    assert.equal(typeof downloader.checkAndUpdateBasicServantJpData, 'function');
    assert.equal(typeof downloader.checkAndUpdateBasicEventJpData, 'function');
    assert.equal(typeof downloader.checkAndUpdateNiceServantJpData, 'function');
    assert.equal(typeof downloader.checkAndUpdateNiceEventJpData, 'function');
    assert.equal(typeof downloader.downloadAllBondCEImages, 'function');
    assert.equal(config.paths.cesImagesDir, '../public/images/ces');
});
