// 牵绊礼装特性判定测试：覆盖新增的「混沌且七骑士」并回归既有组合规则
import test from 'node:test';
import assert from 'node:assert/strict';

import { matchesBondCETrait, getTraitCEBonusRate, getCEDirectValue, getCEBonusValue } from '../public/modules/bondBonusRules.js';
import { BOND_CE_TRAIT_MAP, UNIVERSAL_BOND_CES } from '../public/modules/constants.js';

test('混沌且七骑士：必须同时满足混沌与七骑士', () => {
    assert.equal(matchesBondCETrait('chaoticAndSevenKnights', ['alignmentChaotic', 'standardClassServant'], 'saber'), true);
    // 只有混沌
    assert.equal(matchesBondCETrait('chaoticAndSevenKnights', ['alignmentChaotic'], 'saber'), false);
    // 只有七骑士
    assert.equal(matchesBondCETrait('chaoticAndSevenKnights', ['standardClassServant'], 'saber'), false);
    // 秩序 + 七骑士
    assert.equal(matchesBondCETrait('chaoticAndSevenKnights', ['alignmentLawful', 'standardClassServant'], 'saber'), false);
    // 混沌 + 非七骑士（例如额外职阶的兽）
    assert.equal(matchesBondCETrait('chaoticAndSevenKnights', ['alignmentChaotic', 'classBeast'], 'beast'), false);
    assert.equal(matchesBondCETrait('chaoticAndSevenKnights', [], 'saber'), false);
});

test('混沌且七骑士：所罗门按 overwriteTvals 的编号条件组额外生效，其他混沌 Pretender 不生效', () => {
    const solomonTraits = ['alignmentChaotic', 'alignmentEvil', 'classPretender'];
    // 所罗门（2801200）没有 standardClassServant，但在「迦勒底之人」的额外生效名单里
    assert.equal(matchesBondCETrait('chaoticAndSevenKnights', solomonTraits, 'pretender', 2801200), true);
    // Worker 侧编号可能是字符串
    assert.equal(matchesBondCETrait('chaoticAndSevenKnights', solomonTraits, 'pretender', '2801200'), true);
    // 不传编号时保持原有判定
    assert.equal(matchesBondCETrait('chaoticAndSevenKnights', solomonTraits, 'pretender'), false);
    // 其他混沌 Pretender 没有七骑士特性，也没有编号豁免
    assert.equal(matchesBondCETrait('chaoticAndSevenKnights', solomonTraits, 'pretender', 2800100), false);
    // 豁免只针对「混沌且七骑士」，不影响其他特性礼装
    assert.equal(matchesBondCETrait('lawfulAndGood', solomonTraits, 'pretender', 2801200), false);
});

test('混沌且七骑士：已登记礼装表，加成 20%、Cost 12', () => {
    const config = BOND_CE_TRAIT_MAP.chaoticAndSevenKnights;
    assert.equal(config.name, '混沌且七骑士');
    assert.equal(getTraitCEBonusRate('chaoticAndSevenKnights'), 0.2);
    assert.equal(config.cost, 12);
});

test('既有组合规则不回归', () => {
    assert.equal(matchesBondCETrait('lawfulAndGood', ['alignmentLawful', 'alignmentGood'], 'saber'), true);
    assert.equal(matchesBondCETrait('lawfulAndGood', ['alignmentLawful'], 'saber'), false);
    assert.equal(matchesBondCETrait('lawfulAndFemale', ['alignmentLawful', 'genderFemale'], 'saber'), true);
    assert.equal(matchesBondCETrait('starOrEvil', ['alignmentEvil'], 'archer'), true);
    assert.equal(matchesBondCETrait('starOrEvil', ['alignmentGood'], 'archer'), false);
    assert.equal(matchesBondCETrait('casterClass', [], 'caster'), true);
    assert.equal(matchesBondCETrait('casterClass', [], 'saber'), false);
    assert.equal(matchesBondCETrait('havingAnimalsCharacteristics', ['havingAnimalsCharacteristics'], 'saber'), true);
});

test('英灵肖像：固定 +50 羁绊点，Cost 5，最多 1 张，不产生百分比加成', () => {
    const config = UNIVERSAL_BOND_CES.hero_portrait;
    assert.equal(config.name, '英灵肖像');
    assert.equal(config.directBonus, 50);
    assert.equal(config.cost, 5);
    assert.equal(config.maxCount, 1);

    // 礼装对象形态（池子里的写法）
    const ce = {type: 'universal', universalType: 'hero_portrait', directBonus: 50, cost: 5};
    assert.equal(getCEDirectValue(ce), 50);
    assert.equal(getCEBonusValue(ce), 0, '固定值礼装没有百分比加成');

    // 只有 universalType 的写法也能取到
    assert.equal(getCEDirectValue({type: 'universal', universalType: 'hero_portrait'}), 50);
    // 非固定值礼装返回 0
    assert.equal(getCEDirectValue({type: 'universal', universalType: 'chaldea_lunchtime'}), 0);
    assert.equal(getCEDirectValue(null), 0);
});
