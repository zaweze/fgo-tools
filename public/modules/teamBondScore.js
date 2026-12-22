// 牵绊点数的唯一口径
//
// 页面结算（bondMath）与优化器（optimal-bond-worker）都必须通过这里算分，
// 避免两处公式各自演化。游戏实测口径（固定值在位次倍率之后）：
//
//   points = floor(floor(base × rowMultiplier) × (1 + (percent + 25 × P) / 100)) + direct
//
// 其中 percent 的单位是"百分点"（20 表示 +20%），P 是队内达到 15 绊的己方人数
// （每个提供者让每名收益者额外获得 base 的 25%，与 percent 同属一个加法桶；
// 16 绊上限下达到 15 绊且仍可升级的成员也享受自己这份 25%——游戏实测口径）。
// 固定值礼装（英灵肖像 +50）在**位次倍率之后**结算：它不会被前排/助战的位次倍率放大。

export const RADIATION_PERCENT_PER_PROVIDER = 25;

/**
 * 单个收益者的羁绊点数
 * @param {{baseBond:number, percent?:number, direct?:number, radiationCount?:number, rowMultiplier?:number, pointMultiplier?:number}} params
 * @returns {number}
 */
export function computeServantPoints({baseBond, percent = 0, direct = 0, radiationCount = 0, rowMultiplier = 1, pointMultiplier = 1} = {}) {
    const base = Math.max(0, Number(baseBond) || 0);
    const percentPoints = Number(percent) || 0;
    const directPoints = Number(direct) || 0;
    const providers = Math.max(0, Number(radiationCount) || 0);
    const rowMult = Number(rowMultiplier);
    const multiplier = Number.isFinite(rowMult) ? rowMult : 1;

    // 先对基础×位次倍率向下取整，再乘全部百分比加成后向下取整。
    const totalPercentPoints = percentPoints + RADIATION_PERCENT_PER_PROVIDER * providers;
    const withRowMultiplier = Math.floor(base * multiplier + 1e-9);
    const withPercent = Math.floor(withRowMultiplier * (1 + totalPercentPoints / 100) + 1e-9);

    // 固定值放在位次倍率之后：+50 不会被前排 1.2 / 位次 1.04 等倍率放大
    const finalMultiplier = Number.isFinite(Number(pointMultiplier))
        ? Math.max(0, Number(pointMultiplier))
        : 1;
    return Math.floor((withPercent + Math.floor(directPoints + 1e-9)) * finalMultiplier + 1e-9);
}

/**
 * 把百分比换算成"百分点"（20 表示 +20%）
 * @param {number} fraction 小数百分比（0.2）
 * @returns {number}
 */
export function fractionToPercentPoints(fraction) {
    return (Number(fraction) || 0) * 100;
}
