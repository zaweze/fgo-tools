// 形态（再临/灵衣）构建与读取测试
import test from 'node:test';
import assert from 'node:assert/strict';

import downloader from '../server/downloadServantData.js';
import { getServantForms, findServantForm } from '../public/modules/servantForms.js';

const { buildServantForms } = downloader;

function basic(overrides = {}) {
    return {
        id: 100100,
        traits: [{ name: 'genderFemale' }, { name: 'attributeEarth' }],
        costume: {},
        ...overrides
    };
}

function full(overrides = {}) {
    return {
        id: 100100,
        cost: 12,
        traits: [{ name: 'genderFemale' }, { name: 'attributeEarth' }],
        ascensionAdd: {},
        ...overrides
    };
}

test('buildServantForms：没有再临/灵衣差异时只保留一个形态', () => {
    const forms = buildServantForms(basic(), full());
    assert.equal(forms.length, 1);
    assert.equal(forms[0].c, 12);
    assert.deepEqual(forms[0].t.sort(), ['attributeEarth', 'genderFemale']);
});

test('buildServantForms：再临特性按形态生效，不同形态各自成组', () => {
    const forms = buildServantForms(basic(), full({
        ascensionAdd: { individuality: { ascension: { '3': [{ name: 'divine' }] } } }
    }));
    const asc3 = forms.find(form => form.k === 'asc3');
    assert.ok(asc3, '应存在 asc3 形态');
    assert.ok(asc3.t.includes('divine'));
    assert.equal(forms.filter(form => form.t.includes('divine')).length, 1, '其他形态不应带 divine');
});

test('buildServantForms：attribute 覆盖会替换基础属性', () => {
    const forms = buildServantForms(basic(), full({
        ascensionAdd: {
            individuality: { ascension: {} },
            attribute: { ascension: { '0': 'human' } }
        }
    }));
    const asc0 = forms.find(form => form.k === 'asc0');
    assert.ok(asc0.t.includes('attributeHuman'));
    assert.ok(!asc0.t.includes('attributeEarth'));
});

test('buildServantForms：灵衣特性 + Cost 覆盖（玛修场景）', () => {
    const forms = buildServantForms(
        basic({
            id: 800100,
            traits: [{ name: 'genderFemale' }, { name: 'attributeEarth' }],
            costume: { '800190': { id: 17, shortName: '奥特瑙斯' } }
        }),
        full({
            id: 800100,
            cost: 0,
            ascensionAdd: {
                individuality: { costume: { '800190': [{ name: 'attributeEarth' }, { name: 'defender' }] } },
                attribute: { costume: { '800190': 'human' } },
                overwriteCost: { costume: { '17': 16 } }
            }
        })
    );
    const costumeForm = forms.find(form => form.k === 'cos:800190');
    assert.ok(costumeForm, '应存在灵衣形态');
    assert.equal(costumeForm.n, '奥特瑙斯');
    assert.equal(costumeForm.c, 16);
    assert.ok(costumeForm.t.includes('attributeHuman'));
    assert.ok(!costumeForm.t.includes('attributeEarth'));
    assert.ok(costumeForm.t.includes('defender'));
});

test('buildServantForms：与基础完全相同的灵衣形态被去重', () => {
    const forms = buildServantForms(
        basic({ costume: { '800130': { id: 11, shortName: '重复灵衣' } } }),
        full({
            ascensionAdd: {
                individuality: { costume: { '800130': [{ name: 'genderFemale' }, { name: 'attributeEarth' }] } }
            }
        })
    );
    assert.equal(forms.length, 1);
});

test('buildServantForms：已过期的 traitAdd 不计入', () => {
    const now = 1000;
    const forms = buildServantForms(basic(), full({
        traitAdd: [
            { eventId: 0, endedAt: 500, trait: [{ name: 'expiredTrait' }] },
            { eventId: 0, endedAt: 2000, trait: [{ name: 'activeTrait' }] },
            { eventId: 123, trait: [{ name: 'eventOnlyTrait' }] }
        ]
    }), now);
    assert.ok(!forms[0].t.includes('expiredTrait'));
    assert.ok(forms[0].t.includes('activeTrait'));
    assert.ok(!forms[0].t.includes('eventOnlyTrait'));
});

test('buildServantForms：按 3 套战斗形象命名（第N阶段），4 次再临的相邻状态合并', () => {
    const forms = buildServantForms(basic(), full({
        ascensionAdd: {individuality: {ascension: {
            '1': [{name: 'traitB'}],
            '2': [{name: 'traitB'}],
            '3': [{name: 'traitC'}],
            '4': [{name: 'traitC'}]
        }}}
    }));
    assert.deepEqual(forms.map(form => [form.k, form.n]), [
        ['asc0', '第一阶段'],
        ['asc1', '第二阶段'],
        ['asc3', '第三阶段']
    ]);
    assert.ok(forms[1].t.includes('traitB'));
    assert.ok(forms[2].t.includes('traitC'));
});

test('buildServantForms：特性只在最后一套形象变化时，前两套形象合并', () => {
    const forms = buildServantForms(basic(), full({
        ascensionAdd: {individuality: {ascension: {'3': [{name: 'alignmentEvil'}], '4': [{name: 'alignmentEvil'}]}}}
    }));
    assert.deepEqual(forms.map(form => [form.k, form.n]), [
        ['asc0', '第一阶段'],
        ['asc3', '第三阶段']
    ]);
});

test('buildServantForms：形态立绘路径按形态键生成，缺失资源时省略', () => {
    const forms = buildServantForms(
        basic({id: 800100, costume: {}}),
        full({
            id: 800100,
            ascensionAdd: {
                individuality: {ascension: {'1': [{name: 'traitA'}], '2': [{name: 'traitB'}], '3': [{name: 'traitC'}]}}
            },
            extraAssets: {
                narrowFigure: {
                    ascension: {'1': 'https://x/nf1.png', '2': 'https://x/nf2.png', '4': 'https://x/nf4.png'},
                    costume: {}
                }
            }
        })
    );
    const byKey = new Map(forms.map(form => [form.k, form]));
    assert.equal(byKey.get('asc0').img, '/images/servants/nf_800100_asc0.png');
    assert.equal(byKey.get('asc0').remoteImg, 'https://x/nf1.png');
    assert.equal(byKey.get('asc1').img, '/images/servants/nf_800100_asc1.png');
    // 第二套形象代表状态 1（ascension["2"]），第三套代表状态 3（ascension["4"]）
    assert.equal(byKey.get('asc3').img, '/images/servants/nf_800100_asc3.png');
    assert.equal(byKey.get('asc2'), undefined);
});

test('buildServantForms：窄幅立绘优先使用 narrowFigureChange 并提供独立本地文件名', () => {
    const forms = buildServantForms(
        basic({id: 403800}),
        full({
            id: 403800,
            ascensionAdd: {
                individuality: {ascension: {'1': [{name: 'traitA'}], '2': [{name: 'traitB'}], '3': [{name: 'traitC'}]}}
            },
            extraAssets: {
                narrowFigure: {
                    ascension: {'1': 'https://x/nf1.png', '2': 'https://x/nf2.png', '4': 'https://x/nf4.png'},
                    costume: {}
                },
                narrowFigureChange: {
                    ascension: {'2': 'https://x/nf2d.png'},
                    costume: {}
                }
            }
        })
    );
    const byKey = new Map(forms.map(form => [form.k, form]));
    assert.equal(byKey.get('asc0').img, '/images/servants/nf_403800_asc0.png');
    assert.equal(byKey.get('asc0').remoteImg, 'https://x/nf1.png');
    assert.equal(byKey.get('asc1').img, '/images/servants/nf_403800_asc1_change.png');
    assert.equal(byKey.get('asc1').remoteImg, 'https://x/nf2d.png');
    assert.equal(byKey.get('asc3').img, '/images/servants/nf_403800_asc3.png');
    assert.equal(byKey.get('asc3').remoteImg, 'https://x/nf4.png');

    assert.deepEqual(downloader.resolveServantNarrowFigureAsset({
        extraAssets: {
            narrowFigure: {ascension: {}, costume: {'800190': 'https://x/c.png'}},
            narrowFigureChange: {ascension: {}, costume: {'800190': 'https://x/cd.png'}}
        }
    }, 'cos:800190'), {url: 'https://x/cd.png', changed: true});
});

test('buildServantForms：同特性同 Cost 时优先保留带变化后立绘的形态', () => {
    const forms = buildServantForms(
        basic({id: 403800}),
        full({
            id: 403800,
            extraAssets: {
                narrowFigure: {
                    ascension: {'1': 'https://x/nf1.png', '2': 'https://x/nf2.png'},
                    costume: {}
                },
                narrowFigureChange: {
                    ascension: {'2': 'https://x/nf2d.png'},
                    costume: {}
                }
            }
        })
    );
    assert.equal(forms.length, 1);
    assert.equal(forms[0].k, 'asc1');
    assert.equal(forms[0].img, '/images/servants/nf_403800_asc1_change.png');
    assert.equal(forms[0].remoteImg, 'https://x/nf2d.png');
});

test('resolveServantFaceAsset：有 facesChange 时使用变化后头像', () => {
    const changed = downloader.resolveServantFaceAsset(
        {id: 403800, face: 'https://x/f1.png'},
        {
            id: 403800,
            extraAssets: {
                faces: {ascension: {'1': 'https://x/f1.png', '2': 'https://x/f2.png'}, costume: {}},
                facesChange: {ascension: {'2': 'https://x/f2d.png'}, costume: {}}
            }
        }
    );
    assert.deepEqual(changed, {
        url: 'https://x/f2d.png',
        localPath: '/images/servants/f_403800_change.png',
        fileName: 'f_403800_change.png',
        changed: true
    });

    const stageMatched = downloader.resolveServantFaceAsset(
        {id: 1, face: 'https://x/f1.png'},
        {
            id: 1,
            extraAssets: {
                faces: {ascension: {'1': 'https://x/f1.png', '2': 'https://x/f2.png'}, costume: {}},
                facesChange: {ascension: {'1': 'https://x/f1d.png', '2': 'https://x/f2d.png'}, costume: {}}
            }
        }
    );
    assert.equal(stageMatched.url, 'https://x/f1d.png');

    const costumeOnly = downloader.resolveServantFaceAsset(
        {id: 2, face: 'https://x/f1.png'},
        {
            id: 2,
            extraAssets: {
                faces: {ascension: {'1': 'https://x/f1.png'}, costume: {}},
                facesChange: {ascension: {}, costume: {'100': 'https://x/fc.png'}}
            }
        }
    );
    assert.equal(costumeOnly.url, 'https://x/fc.png');

    const normal = downloader.resolveServantFaceAsset(
        {id: 3, face: 'https://x/f.png'},
        {id: 3, extraAssets: {faces: {ascension: {'1': 'https://x/f.png'}, costume: {}}, facesChange: {}}}
    );
    assert.deepEqual(normal, {
        url: 'https://x/f.png',
        localPath: '/images/servants/f_3.png',
        fileName: 'f_3.png',
        changed: false
    });
});

test('getServantForms：有 forms 时直接返回，没有时兜底为单形态', () => {
    const withForms = { forms: [{ k: 'asc0', n: '第一阶段', c: 12, t: ['a'] }] };
    assert.equal(getServantForms(withForms), withForms.forms);

    const fallback = getServantForms({ cost: 7, _cachedTraits: ['a', 'b'] });
    assert.equal(fallback.length, 1);
    assert.equal(fallback[0].c, 7);
    assert.deepEqual(fallback[0].t, ['a', 'b']);
    assert.equal(findServantForm(withForms, 'missing').k, 'asc0');
});
