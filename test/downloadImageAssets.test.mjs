import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import imageAssets from '../server/downloadImageAssets.js';

const {buildServantImageTasks, buildEquipImageTasks, runDownloadBatch} = imageAssets;

test('buildServantImageTasks：下载灵基/灵衣与变化后图片，但不含剧情和其他类型', () => {
    const imageRoot = path.join('virtual', 'servants');
    const tasks = buildServantImageTasks([{
        label: 'CN',
        servants: [{
            id: 100100,
            extraAssets: {
                charaGraph: {
                    ascension: {'1': 'https://x/cg-a1.png'},
                    costume: {'100130': 'https://x/cg-c.png'}
                },
                charaGraphEx: {ascension: {'4': 'https://x/cg-ex.png'}},
                charaGraphChange: {ascension: {'2': 'https://x/cg-a2-change.png'}},
                faces: {
                    ascension: {'1': 'https://x/f-a1.png'},
                    costume: {'100130': 'https://x/f-c.png'}
                },
                facesChange: {ascension: {'2': 'https://x/f-a2-change.png'}},
                narrowFigure: {
                    ascension: {'1': 'https://x/nf-a1.png'},
                    costume: {'100130': 'https://x/nf-c.png'}
                },
                narrowFigureChange: {ascension: {'2': 'https://x/nf-a2-change.png'}},
                charaFigure: {
                    ascension: {'1': 'https://x/cf-a1.png'},
                    costume: {'100130': 'https://x/cf-c.png'},
                    story: {'98060000': 'https://x/cf-story.png'}
                },
                charaFigureChange: {
                    ascension: {'2': 'https://x/cf-a2-change.png'},
                    costume: {'100130': 'https://x/cf-c-change.png'},
                    story: {'98060000': 'https://x/cf-story-change.png'}
                },
                commands: {ascension: {'1': 'https://x/commands.png'}}
            }
        }]
    }], imageRoot);

    const byPath = new Map(tasks.map(task => [task.filePath, task]));
    assert.equal(byPath.get(path.join(imageRoot, 'charaGraph', '100100_ascension_1.png')).url, 'https://x/cg-a1.png');
    assert.equal(byPath.get(path.join(imageRoot, 'charaGraph', '100100_costume_100130.png')).url, 'https://x/cg-c.png');
    assert.equal(byPath.get(path.join(imageRoot, 'charaGraph', '100100_ascension_2_change.png')).url, 'https://x/cg-a2-change.png');
    assert.equal(byPath.get(path.join(imageRoot, 'faces', '100100_ascension_2_change.png')).url, 'https://x/f-a2-change.png');
    assert.equal(byPath.get(path.join(imageRoot, 'narrowFigure', '100100_ascension_1.png')).url, 'https://x/nf-a1.png');
    assert.equal(byPath.get(path.join(imageRoot, 'charaFigure', '100100_costume_100130.png')).url, 'https://x/cf-c.png');
    assert.equal(byPath.get(path.join(imageRoot, 'charaFigure', '100100_ascension_2_change.png')).url, 'https://x/cf-a2-change.png');
    assert.equal(byPath.get(path.join(imageRoot, 'charaFigure', '100100_costume_100130_change.png')).url, 'https://x/cf-c-change.png');
    assert.equal(byPath.get(path.join(imageRoot, 'charaGraph', '100100_ascension_2_change.png')).category, 'servant:charaGraphChange');
    assert.equal(tasks.length, 13);
    assert.ok(!tasks.some(task => task.url.includes('story')));
    assert.ok(!tasks.some(task => task.url === 'https://x/cg-ex.png'));
    assert.ok(!tasks.some(task => task.url === 'https://x/commands.png'));
});

test('buildServantImageTasks：按数据源顺序去重，并保留另一服务器独有的资源', () => {
    const imageRoot = path.join('virtual', 'servants');
    const tasks = buildServantImageTasks([
        {
            label: 'CN',
            servants: [{id: 1, extraAssets: {faces: {ascension: {'1': 'https://x/cn.png'}}}}]
        },
        {
            label: 'JP',
            servants: [
                {id: 1, extraAssets: {faces: {ascension: {'1': 'https://x/jp.png'}, costume: {'5': 'https://x/jp-costume.png'}}}},
                {id: 2, extraAssets: {faces: {ascension: {'1': 'https://x/id2.png'}}}}
            ]
        }
    ], imageRoot);
    const byPath = new Map(tasks.map(task => [task.filePath, task]));
    assert.equal(byPath.get(path.join(imageRoot, 'faces', '1_ascension_1.png')).url, 'https://x/cn.png');
    assert.equal(byPath.get(path.join(imageRoot, 'faces', '1_costume_5.png')).url, 'https://x/jp-costume.png');
    assert.equal(byPath.get(path.join(imageRoot, 'faces', '2_ascension_1.png')).url, 'https://x/id2.png');
    assert.equal(tasks.length, 3);
});

test('buildEquipImageTasks：礼装头像与卡面大图按 ID 去重', () => {
    const imageRoot = path.join('virtual', 'ces');
    const tasks = buildEquipImageTasks({
        ces: [
            {
                id: 100,
                server: 'CN',
                face: 'https://x/cn-face.png',
                faceLocal: '/images/ces/f_100.png',
                charaGraph: 'https://x/cn-cg.png'
            },
            {
                id: 100,
                server: 'JP',
                face: 'https://x/jp-face.png',
                faceLocal: '/images/ces/f_100.png',
                charaGraph: 'https://x/jp-cg.png'
            },
            {id: 200, server: 'JP', face: 'https://x/f-200.png'},
            {id: 300, server: 'CN', charaGraph: 'https://x/cg-300.png'}
        ]
    }, imageRoot);
    const byPath = new Map(tasks.map(task => [task.filePath, task]));
    assert.equal(byPath.get(path.join(imageRoot, 'f_100.png')).url, 'https://x/cn-face.png');
    assert.equal(byPath.get(path.join(imageRoot, 'cg_100.png')).url, 'https://x/cn-cg.png');
    assert.equal(byPath.get(path.join(imageRoot, 'f_200.png')).url, 'https://x/f-200.png');
    assert.equal(byPath.get(path.join(imageRoot, 'cg_300.png')).url, 'https://x/cg-300.png');
    assert.equal(tasks.length, 4);
});

test('runDownloadBatch：限制并发并跳过已存在文件', async () => {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fgo-image-download-test-'));
    try {
        await fsp.writeFile(path.join(tempDir, 'exists.png'), 'exists');
        const tasks = ['exists.png', 'a.png', 'b.png', 'c.png'].map(name => ({
            url: `https://x/${name}`,
            filePath: path.join(tempDir, name)
        }));
        let active = 0;
        let maxActive = 0;
        let downloaded = 0;
        const fakeDownload = async (url, filePath) => {
            active++;
            maxActive = Math.max(maxActive, active);
            downloaded++;
            await new Promise(resolve => setTimeout(resolve, 10));
            await fsp.writeFile(filePath, url);
            active--;
        };

        const summary = await runDownloadBatch(tasks, {
            concurrency: 2,
            delay: 0,
            downloadImage: fakeDownload
        });

        assert.equal(summary.total, 4);
        assert.equal(summary.successCount, 3);
        assert.equal(summary.skippedCount, 1);
        assert.equal(summary.failCount, 0);
        assert.equal(downloaded, 3);
        assert.ok(maxActive <= 2);
    } finally {
        await fsp.rm(tempDir, {recursive: true, force: true});
    }
});
