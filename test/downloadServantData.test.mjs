import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const downloader = require('../server/downloadServantData.js');

function makeTempDir(prefix = 'fgo-download-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('normalizeEquipImageLinks 保留独占礼装 /CN/ 图片，共享礼装仍替换为 /JP/', () => {
    const input = [
        {
            id: 1001,
            collectionNo: 100,
            extraAssets: {
                faces: {equip: {1001: 'https://static.atlasacademy.io/CN/Faces/f_1001.png'}},
                equipFace: {equip: {1001: 'https://static.atlasacademy.io/CN/EquipFaces/f_1001.png'}}
            },
            skills: [{icon: 'https://static.atlasacademy.io/CN/SkillIcons/skill_1.png'}]
        },
        {
            id: 90086001,
            collectionNo: 102022,
            name: '简中版6周年纪念',
            extraAssets: {
                faces: {equip: {90086001: 'https://static.atlasacademy.io/CN/Faces/f_900860010.png'}},
                charaGraph: {equip: {90086001: 'https://static.atlasacademy.io/CN/CharaGraph/90086001/90086001a.png'}},
                equipFace: {equip: {90086001: 'https://static.atlasacademy.io/CN/EquipFaces/f_900860010.png'}}
            },
            skills: [{icon: 'https://static.atlasacademy.io/CN/SkillIcons/skill_00202.png'}]
        }
    ];

    const result = downloader.normalizeEquipImageLinks(input);
    assert.equal(result[0].extraAssets.faces.equip['1001'], 'https://static.atlasacademy.io/JP/Faces/f_1001.png');
    assert.equal(result[0].extraAssets.equipFace.equip['1001'], 'https://static.atlasacademy.io/JP/EquipFaces/f_1001.png');
    assert.equal(result[0].skills[0].icon, 'https://static.atlasacademy.io/JP/SkillIcons/skill_1.png');

    assert.equal(result[1].extraAssets.faces.equip['90086001'], 'https://static.atlasacademy.io/CN/Faces/f_900860010.png');
    assert.equal(result[1].extraAssets.charaGraph.equip['90086001'], 'https://static.atlasacademy.io/CN/CharaGraph/90086001/90086001a.png');
    assert.equal(result[1].extraAssets.equipFace.equip['90086001'], 'https://static.atlasacademy.io/CN/EquipFaces/f_900860010.png');
    assert.equal(result[1].skills[0].icon, 'https://static.atlasacademy.io/CN/SkillIcons/skill_00202.png');
    // 原数据不被修改
    assert.equal(input[1].extraAssets.faces.equip['90086001'], 'https://static.atlasacademy.io/CN/Faces/f_900860010.png');
});

test('normalizeEquipImageLinks 可修正已被错误替换成 /JP/ 的独占礼装，且重复执行幂等', () => {
    const polluted = [{
        id: 90086002,
        collectionNo: 102019,
        extraAssets: {
            faces: {equip: {90086002: 'https://static.atlasacademy.io/JP/Faces/f_900860020.png'}},
            charaGraph: {equip: {90086002: 'https://static.atlasacademy.io/JP/CharaGraph/90086002/90086002a.png'}},
            equipFace: {equip: {90086002: 'https://static.atlasacademy.io/JP/EquipFaces/f_900860020.png'}}
        },
        skills: [{icon: 'https://static.atlasacademy.io/JP/SkillIcons/skill_00202.png'}]
    }];

    const once = downloader.normalizeEquipImageLinks(polluted);
    assert.equal(once[0].extraAssets.faces.equip['90086002'], 'https://static.atlasacademy.io/CN/Faces/f_900860020.png');
    assert.equal(once[0].extraAssets.charaGraph.equip['90086002'], 'https://static.atlasacademy.io/CN/CharaGraph/90086002/90086002a.png');
    assert.equal(once[0].extraAssets.equipFace.equip['90086002'], 'https://static.atlasacademy.io/CN/EquipFaces/f_900860020.png');
    assert.equal(once[0].skills[0].icon, 'https://static.atlasacademy.io/CN/SkillIcons/skill_00202.png');

    const twice = downloader.normalizeEquipImageLinks(once);
    assert.deepEqual(twice, once);
});

test('replaceImageLinks 对概念礼装文件按 collectionNo 分别处理', async () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, 'nice_equip_full.json');
    const data = [
        {
            id: 1,
            collectionNo: 99999,
            extraAssets: {faces: {equip: {1: 'https://static.atlasacademy.io/CN/Faces/f_1.png'}}}
        },
        {
            id: 2,
            collectionNo: 100000,
            extraAssets: {faces: {equip: {2: 'https://static.atlasacademy.io/CN/Faces/f_2.png'}}}
        }
    ];
    fs.writeFileSync(filePath, `\uFEFF${JSON.stringify(data)}`, 'utf8');

    await downloader.replaceImageLinks(filePath);
    const result = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.equal(result[0].extraAssets.faces.equip['1'], 'https://static.atlasacademy.io/JP/Faces/f_1.png');
    assert.equal(result[1].extraAssets.faces.equip['2'], 'https://static.atlasacademy.io/CN/Faces/f_2.png');
    assert.equal(fs.readFileSync(filePath, 'utf8').startsWith('\uFEFF'), false);
    fs.rmSync(dir, {recursive: true, force: true});
});

test('buildConditionalHeaders 在本地文件不存在时不发送 If-Modified-Since', () => {
    const dir = makeTempDir();
    const filePath = path.join(dir, 'missing.json');
    const cacheMeta = {
        'missing.json': {lastModified: 'Mon, 28 Dec 2026 09:04:26 GMT'}
    };

    assert.deepEqual(downloader.buildConditionalHeaders('missing.json', filePath, {cacheMeta}), {});

    fs.writeFileSync(filePath, '[]', 'utf8');
    assert.deepEqual(downloader.buildConditionalHeaders('missing.json', filePath, {cacheMeta}), {
        'If-Modified-Since': cacheMeta['missing.json'].lastModified
    });
    fs.rmSync(dir, {recursive: true, force: true});
});
