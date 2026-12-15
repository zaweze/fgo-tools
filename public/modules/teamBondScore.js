// 牵绊点数的唯一口径
//
// 页面结算（bondMath）与优化器（optimal-bond-worker）都必须通过这里算分，
// 避免两处公式各自演化。公式（固定值在位次倍率之后，与早期参考实现的口径不同）：
//
//   points = (base + floor(base × percent / 100) + floor(base × 25 × P / 100)) × rowMultiplier
//            + direct
//
// 其中 percent 的单位是"百分点"（20 表示 +20%），P 是队内达到 15 绊的己方人数
// （每个提供者让「其他」收益者额外获得 base 的 25%，单独取整，不并入 percent；
// 16 绊上限下达到 15 绊且仍可升级的成员自身不享受自己的 25%，只享受其他 15+ 成员提供的）。
// 固定值礼装（英灵肖像 +50）在**位次倍率之后**结算：它不会被前排/助战的位次倍率放大。

export const RADIATION_PERCENT_PER_PROVIDER = 25;

/**
 * 单个收益者的羁绊点数
 * @param {{baseBond:number, percent?:number, direct?:number, radiationCount?:number, rowMultiplier?:number}} params
 * @returns {number}
 */
export function computeServantPoints({baseBond, percent = 0, direct = 0, radiationCount = 0, rowMultiplier = 1} = {}) {
    const base = Math.max(0, Number(baseBond) || 0);
    const percentPoints = Number(percent) || 0;
    const directPoints = Number(direct) || 0;
    const providers = Math.max(0, Number(radiationCount) || 0);
    const rowMult = Number(rowMultiplier);
    const multiplier = Number.isFinite(rowMult) ? rowMult : 1;

    const fromPercent = Math.floor(base * percentPoints / 100);
    const fromRadiation = Math.floor(base * RADIATION_PERCENT_PER_PROVIDER * providers / 100);

    // 固定值放在位次倍率之后：+50 不会被前排 1.2 / 位次 1.04 等倍率放大
    return (base + fromPercent + fromRadiation) * multiplier + directPoints;
}

/**
 * 把百分比换算成"百分点"（20 表示 +20%）
 * @param {number} fraction 小数百分比（0.2）
 * @returns {number}
 */
export function fractionToPercentPoints(fraction) {
    return (Number(fraction) || 0) * 100;
}
