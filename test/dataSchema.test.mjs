import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const schema = require('../server/dataSchema.js');
const bondCEs = require('../server/bondCEs.js');
const {getDataRevision} = require('../server/dataRevision.js');

function makeTempDir(prefix = 'fgo-schema-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('consolidated 数据新格式读写与旧数组格式兼容', () => {
    const doc = schema.buildConsolidatedDocument([{id: 1}, {id: 2}], {
        label: 'CN',
        generatedAt: '2026-01-02T03:04:05.000Z'
    });
    assert.equal(doc.schemaVersion, schema.CONSOLIDATED_SERVANTS_SCHEMA_VERSION);
    assert.equal(doc.generatedAt, '2026-01-02T03:04:05.000Z');
    assert.equal(doc.count, 2);
    assert.equal(schema.isConsolidatedServantsCurrent(doc), true);

    const parsedNew = schema.parseConsolidatedServants(JSON.stringify(doc));
    assert.deepEqual(parsedNew.servants, [{id: 1}, {id: 2}]);
    assert.equal(parsedNew.legacy, false);
    assert.equal(parsedNew.schemaVersion, schema.CONSOLIDATED_SERVANTS_SCHEMA_VERSION);

    const parsedLegacy = schema.parseConsolidatedServants(JSON.stringify([{id: 3}]));
    assert.deepEqual(parsedLegacy.servants, [{id: 3}]);
    assert.equal(parsedLegacy.legacy, true);
    assert.equal(schema.isConsolidatedServantsCurrent(parsedLegacy), false);

    assert.throws(() => schema.parseConsolidatedServants('{"foo":1}'));
});

test('bond_ces 旧目录（缺 schemaVersion）会自动从原始礼装数据重建', async () => {
    const dir = makeTempDir();
    const equip = [{
        id: 9403520,
        collectionNo: 910,
        name: '迦勒底午茶时光',
        cost: 12,
        rarity: 5,
        flag: 'svtEquipManaExchange',
        skills: [{
            detail: '羁绊增加5%（助战时增加15%）',
            functions: [{
                funcType: 'servantFriendshipUp',
                funcTargetType: 'ptFull',
                functvals: [],
                svals: [{RateCount: 50, AddCount: 0, EventId: 0}],
                followerVals: [{RateCount: 150}]
            }]
        }]
    }];
    fs.writeFileSync(path.join(dir, 'nice_equip_full.json'), JSON.stringify(equip), 'utf8');
    const catalogPath = path.join(dir, 'bond_ces.json');
    // 旧版目录：没有 schemaVersion，也没有 supportRate
    fs.writeFileSync(catalogPath, JSON.stringify({generatedAt: 'old', ces: [], types: []}), 'utf8');

    const catalog = await bondCEs.ensureBondCECatalog({dataDir: dir, catalogPath});
    assert.equal(catalog.schemaVersion, schema.BOND_CE_SCHEMA_VERSION);
    assert.equal(bondCEs.isBondCECatalogOutdated(catalog), false);
    assert.equal(catalog.ces.length, 1);
    assert.equal(catalog.ces[0].supportRate, 15);
    const onDisk = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    assert.equal(onDisk.schemaVersion, schema.BOND_CE_SCHEMA_VERSION);

    // 已是最新 schema 时不重复重建
    const again = await bondCEs.ensureBondCECatalog({dataDir: dir, catalogPath});
    assert.equal(again.generatedAt, catalog.generatedAt);
    fs.rmSync(dir, {recursive: true, force: true});
});

test('bond_ces 无原始数据且目录过旧时保留旧目录并报告过旧', async () => {
    const dir = makeTempDir();
    const catalogPath = path.join(dir, 'bond_ces.json');
    fs.writeFileSync(catalogPath, JSON.stringify({ces: [], types: []}), 'utf8');
    const catalog = await bondCEs.ensureBondCECatalog({dataDir: dir, catalogPath});
    assert.equal(catalog.schemaVersion, undefined);
    assert.equal(bondCEs.isBondCECatalogOutdated(catalog), true);
    fs.rmSync(dir, {recursive: true, force: true});
});

test('dataRevision 随数据文件变化而更新', () => {
    const dir = makeTempDir();
    const a = getDataRevision(dir);
    assert.match(a.dataRevision, /^[0-9a-f]{10}$/);
    assert.equal(a.dataUpdatedAt, null);
    fs.writeFileSync(path.join(dir, 'bond_ces.json'), '{"schemaVersion":1}', 'utf8');
    const b = getDataRevision(dir);
    assert.notEqual(a.dataRevision, b.dataRevision);
    assert.ok(b.dataUpdatedAt);
    fs.rmSync(dir, {recursive: true, force: true});
});
