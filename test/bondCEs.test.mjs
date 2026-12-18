import test from 'node:test';
import assert from 'node:assert/strict';
import bondCEs from '../server/bondCEs.js';
import {buildSupportCEPool} from '../public/modules/bondMath.js';

const {extractBondCEs} = bondCEs;

function equip(id, name, skills, extra = {}) {
    return {id, name, cost: 12, rarity: 5, flag: 'svtEquipManaExchange', skills, ...extra};
}

function skill(detail, funcs) {
    return {detail, functions: funcs};
}

function bondFunc({rate = 0, add = 0, traits = [], eventId = 0, target = 'ptFull', followerRate = 0}) {
    return {
        funcType: 'servantFriendshipUp',
        funcTargetType: target,
        functvals: traits.map(name => ({name})),
        svals: [{RateCount: rate, AddCount: add, EventId: eventId}],
        ...(followerRate > 0 ? {followerVals: [{Individuality: 0, RateCount: followerRate}]} : {})
    };
}

test('extractBondCEs picks max effect, excludes event/self-only', () => {
    const list = [
        // 活动限定：应排除
        equip(1, '活动礼装', [skill('活动', [bondFunc({rate: 1000, eventId: 12345})])]),
        // 特性礼装：基础 4%、满破 20%，取 20
        equip(2, '秘密任务', [skill('基础', [bondFunc({rate: 40, traits: ['classRider']})]), skill('满破', [bondFunc({rate: 200, traits: ['classRider']})])], {
            collectionNo: 2517,
            extraAssets: {equipFace: {equip: {'2': 'https://example.test/f_2.png'}}}
        }),
        // 固定 +50
        equip(3, '英灵肖像', [skill('+50', [bondFunc({add: 50})])]),
        // 仅自身生效：应排除
        equip(4, '自身礼装', [skill('self', [bondFunc({rate: 200, target: 'self'})])]),
        // 2.5% 通用
        equip(5, '狼的故事', [skill('2.5', [bondFunc({rate: 25})])]),
        // 午茶：自己 5%、助战 15%
        equip(6, '迦勒底午茶时光', [skill('自己 5%（助战时增加15%）', [bondFunc({rate: 50})])])
    ];
    const result = extractBondCEs(list, 'CN');
    assert.equal(result.length, 4);
    const byId = new Map(result.map(ce => [ce.id, ce]));
    assert.equal(byId.has(1), false);
    assert.equal(byId.has(4), false);
    assert.equal(byId.get(2).rate, 20);
    assert.equal(byId.get(2).collectionNo, 2517);
    assert.equal(byId.get(2).equipFace, 'https://example.test/f_2.png');
    assert.equal(byId.get(2).equipFaceLocal, '/images/ces/ef_2.png');
    assert.deepEqual(byId.get(2).traits, ['riderClass']);
    assert.equal(byId.get(3).direct, 50);
    assert.equal(byId.get(5).rate, 2.5);
    assert.equal(byId.get(6).supportRate, 15);
});

test('extractBondCEs reads supportRate from followerVals for JP text', () => {
    // 日服说明不含中文「助战时增加」，助战档位应从 followerVals 读取
    const jpTea = equip(9403520, 'カルデア・ティータイム', [
        skill('クエストクリア時に得られる絆を1%増やす(サポート時は3%増やす)', [bondFunc({rate: 10, followerRate: 30})]),
        skill('クエストクリア時に得られる絆を5%増やす(サポート時は15%増やす)[最大解放]', [bondFunc({rate: 50, followerRate: 150})])
    ]);
    const result = extractBondCEs([jpTea], 'JP');
    assert.equal(result.length, 1);
    assert.equal(result[0].rate, 5);
    assert.equal(result[0].supportRate, 15);
});

test('extractBondCEs supports overwriteTvals and OR traits', () => {
    const lawful = equip(11, '检查报告', [skill('秩序且善 20%', [{
        funcType: 'servantFriendshipUp',
        funcTargetType: 'ptFull',
        functvals: [],
        svals: [{RateCount: 200, EventId: 0}],
        script: {overwriteTvals: [[{name: 'alignmentLawful'}, {name: 'alignmentGood'}]]}
    }])]);
    const starOrEvil = equip(12, '异星之神', [skill('星或恶 20%', [{
        funcType: 'servantFriendshipUp',
        funcTargetType: 'ptFull',
        functvals: [{name: 'alignmentEvil'}, {name: 'attributeStar'}],
        svals: [{RateCount: 200, EventId: 0}],
        script: {}
    }])]);
    const result = extractBondCEs([lawful, starOrEvil], 'CN');
    const byId = new Map(result.map(ce => [ce.id, ce]));
    assert.equal(byId.get(11).traitKey, 'lawfulAndGood');
    assert.equal(byId.get(11).matchMode, 'and');
    assert.equal(byId.get(12).traitKey, 'starOrEvil');
    assert.equal(byId.get(12).matchMode, 'or');
});

test('extractBondCEs keeps all overwriteTvals groups (Solomon servant id group)', () => {
    // 迦勒底之人：第一组是「混沌且七骑士」，第二组是额外生效的从者编号 2801200（所罗门）
    const solomon = equip(9408990, '迦勒底之人', [skill('混沌且七骑士 20%', [{
        funcType: 'servantFriendshipUp',
        funcTargetType: 'ptFull',
        functvals: [],
        svals: [{RateCount: 200, EventId: 0}],
        script: {overwriteTvals: [
            [{id: 301, name: 'alignmentChaotic'}, {id: 2858, name: 'standardClassServant'}],
            [{id: 2801200, name: 'unknown'}]
        ]}
    }])], {collectionNo: 2509});
    const result = extractBondCEs([solomon], 'CN');
    assert.equal(result.length, 1);
    assert.equal(result[0].traitKey, 'chaoticAndSevenKnights');
    assert.equal(result[0].matchMode, 'and');
    assert.equal(result[0].rate, 20);
    assert.deepEqual(result[0].traits, ['alignmentChaotic', 'standardClassServant']);
    assert.deepEqual(result[0].servantIds, [2801200]);

    // 单组 overwriteTvals（检查报告）不应凭空带出 servantIds
    const lawful = equip(11, '检查报告', [skill('秩序且善 20%', [{
        funcType: 'servantFriendshipUp',
        funcTargetType: 'ptFull',
        functvals: [],
        svals: [{RateCount: 200, EventId: 0}],
        script: {overwriteTvals: [[{id: 300, name: 'alignmentLawful'}, {id: 303, name: 'alignmentGood'}]]}
    }])]);
    const lawfulResult = extractBondCEs([lawful], 'CN');
    assert.equal(lawfulResult[0].servantIds, undefined);
});

test('buildSupportCEPool keeps teatime even when catalog entry lacks supportRate', () => {
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    try {
        globalThis.window = {
            currentGameServer: 'JP',
            bondCECatalog: {
                ces: [
                    // 旧版数据：日服条目缺 supportRate 字段
                    {id: 9403520, server: 'JP', collectionNo: 910, name: 'カルデア・ティータイム', rate: 5}
                ],
                types: [
                    {server: 'JP', kind: 'percent', rate: 5, direct: 0, cost: 12, traits: [], traitKey: '', matchMode: 'single',
                        ids: [9403520, 9403990], names: ['カルデア・ティータイム', '名探偵フォウムズ'], collectionNos: [910, 917]}
                ]
            }
        };
        globalThis.document = {getElementById: () => null};
        const pool = buildSupportCEPool({supportTea: true}, 'normal');
        assert.ok(pool.some(ce => ce.universalType === 'chaldea_teatime'), '助战池应包含午茶');
        assert.ok(pool.some(ce => ce.universalType === 'bond_5_ce'), '普通 5% 通用礼装也应保留');
    } finally {
        globalThis.window = prevWindow;
        globalThis.document = prevDocument;
    }
});

test('buildSupportCEPool respects supportTea=false', () => {
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    try {
        globalThis.window = {
            currentGameServer: 'CN',
            bondCECatalog: {
                ces: [{id: 9403520, server: 'CN', collectionNo: 910, supportRate: 15}],
                types: [
                    {server: 'CN', kind: 'percent', rate: 5, direct: 0, cost: 12, traits: [], traitKey: '', matchMode: 'single', ids: [9403520]}
                ]
            }
        };
        globalThis.document = {getElementById: () => null};
        const pool = buildSupportCEPool({supportTea: false}, 'normal');
        assert.ok(!pool.some(ce => ce.universalType === 'chaldea_teatime'), '取消勾选午茶后不应再出现在助战池');
    } finally {
        globalThis.window = prevWindow;
        globalThis.document = prevDocument;
    }
});
