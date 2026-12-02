// 牵绊点数的唯一口径
//
// 页面结算（bondMath）与优化器（optimal-bond-worker）都必须通过这里算分，
// 避免两处公式各自演化。公式与参考实现一致：
//
//   points = base + floor(base × percent / 100) + direct + floor(base × 25 × P / 100)
//
// 其中 percent 的单位是"百分点"（20 表示 +20%），P 是队内已满 15 绊的人数
// （每个提供者让每名收益者额外获得 base 的 25%，单独取整，不并入 percent）。
// 位次倍率不在这里处理，由调用方在汇总时乘到 points 上。

export const RADIATION_PERCENT_PER_PROVIDER = 25;

/**
 * 单个收益者的羁绊点数
 * @param {{baseBond:number, percent?:number, direct?:number, radiationCount?:number}} params
 * @returns {number}
 */
export function computeServantPoints({baseBond, percent = 0, direct = 0, radiationCount = 0} = {}) {
    const base = Math.max(0, Number(baseBond) || 0);
    const percentPoints = Number(percent) || 0;
    const directPoints = Number(direct) || 0;
    const providers = Math.max(0, Number(radiationCount) || 0);

    const fromPercent = Math.floor(base * percentPoints / 100);
    const fromRadiation = Math.floor(base * RADIATION_PERCENT_PER_PROVIDER * providers / 100);

    return base + fromPercent + directPoints + fromRadiation;
}

/**
 * 把百分比换算成"百分点"（20 表示 +20%）
 * @param {number} fraction 小数百分比（0.2）
 * @returns {number}
 */
export function fractionToPercentPoints(fraction) {
    return (Number(fraction) || 0) * 100;
}
