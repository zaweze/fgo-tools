// 牵绊礼装特性判定测试：覆盖新增的「混沌且七骑士」并回归既有组合规则
import test from 'node:test';
import assert from 'node:assert/strict';

import { matchesBondCETrait, getTraitCEBonusRate } from '../public/modules/bondBonusRules.js';
import { BOND_CE_TRAIT_MAP } from '../public/modules/constants.js';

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
