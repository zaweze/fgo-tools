// 从 toplogin 的 cache.replaced 数据组装从者个体档案：
// 从者等级与等级上限 / 宝具等级 / 3 个主动技能 / 5 个追加技能（从者币解锁，未解锁为 null）
//   等级/宝具/主动技能只取实例（userSvt + userSvtStorage），不做图鉴记录兜底；
//   追加技能解锁按 svtId，等级表只查该实例自己的表，解锁无等级记录 = 1 级；
//   多副本择优：等级降 → 主动技能和降 → 创建时间升 → id 降。
// 纯函数：api.js 负责读文件与下发，这里只做数据组装，方便单测。

const APPEND_SLOT_BASE = 100; // unlockNums 取值 100~104 对应 5 个追加技能槽
const APPEND_SLOT_COUNT = 5;

// 圣杯转临每次提升的等级上限（按稀有度；前几级可能 +5/+10，之后每次 +2）
const GRAIL_ADD_LVS = new Map([
    [0, [5, 5, 5, 5, 5]],
    [1, [10, 5, 5, 5, 5]],
    [2, [5, 5, 5, 5, 5]],
    [3, [5, 5, 5, 5]],
    [4, [5, 5]],
    [5, []]
]);
for (const adds of GRAIL_ADD_LVS.values()) {
    adds.push(...new Array(15).fill(2));
}

function toInt(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

/**
 * 计算实例当前的等级上限：再临阶段上限 + 圣杯转临加算。
 * @param {object|null} meta consolidated_servants.json 中的从者基础数据（含 lvMax / ascensionLvMax / grailRarity）
 * @param {object} inst userSvt 实例（含 limitCount / exceedCount）
 * @returns {number|null} 等级上限；缺少基础数据时返回 null
 */
function computeLevelCap(meta, inst) {
    if (!meta || !inst) return null;
    const limitCount = toInt(inst.limitCount);
    let base = null;
    if (meta.ascensionLvMax && limitCount != null) {
        base = toInt(meta.ascensionLvMax[String(limitCount)]);
    }
    if (base == null) base = toInt(meta.lvMax);
    if (base == null) return null;

    const rarity = toInt(meta.grailRarity) ?? toInt(meta.rarity);
    const adds = GRAIL_ADD_LVS.get(rarity);
    if (!adds) return base;

    const exceedCount = Math.max(0, toInt(inst.exceedCount) || 0);
    return base + adds.slice(0, exceedCount).reduce((sum, add) => sum + add, 0);
}

function skillSum(rec) {
    return [rec.skillLv1, rec.skillLv2, rec.skillLv3].reduce((sum, v) => sum + (toInt(v) || 0), 0);
}

// 多副本排序
// 等级降 → 主动技能和降 → 创建时间升 → id 降；返回负数表示 a 应排在前
function compareCopies(a, b) {
    const lv = (toInt(b.lv) || 0) - (toInt(a.lv) || 0);
    if (lv !== 0) return lv;
    const skillsA = skillSum(a);
    const skillsB = skillSum(b);
    if (skillsA !== skillsB) return skillsB - skillsA;
    const createdA = Number(a.createdAt) || 0;
    const createdB = Number(b.createdAt) || 0;
    if (createdA !== createdB) return createdA - createdB;
    return (Number(b.id) || 0) - (Number(a.id) || 0);
}

/**
 * 组装从者个体档案 Map（key 为 svtId 字符串）
 * @param {object} replaced toplogin 的 cache.replaced 对象
 * @param {Map<string, object>|object} [servantMeta] svtId → 从者基础数据（用于计算等级上限）
 * @returns {Map<string, object>}
 *   level=从者等级，levelCap=当前等级上限，np=宝具等级，skills=3 主动技能等级，appends=5 追加技能（null=未解锁）；
 *   coins=当前持有从者币，limitCount=再临阶段，exceedCount=已使用圣杯数
 */
function buildServantProfiles(replaced, servantMeta) {
    const profileMap = new Map();
    if (!replaced || typeof replaced !== 'object') return profileMap;

    // 实例：主仓库 + 第二仓库合并，同 svtId 取一份
    const best = new Map();
    for (const rec of [...(replaced.userSvt || []), ...(replaced.userSvtStorage || [])]) {
        const key = String(rec.svtId);
        const prev = best.get(key);
        if (!prev || compareCopies(rec, prev) < 0) best.set(key, rec);
    }

    // 追加技能解锁按 svtId 记账（unlockNums 取值 100~104）
    const unlocks = new Map();
    for (const rec of replaced.userSvtAppendPassiveSkill || []) {
        unlocks.set(String(rec.svtId), new Set((rec.unlockNums || []).map(Number)));
    }

    // 当前持有的从者币按 svtId 记账（userSvtCoin 每个从者一条）
    const coinBalances = new Map();
    for (const rec of replaced.userSvtCoin || []) {
        const key = String(rec.svtId);
        coinBalances.set(key, (coinBalances.get(key) || 0) + (toInt(rec.num) || 0));
    }

    // 追加技能等级表按实例 userSvtId 记账（只查实例自己的表）
    const lvTables = new Map();
    for (const rec of replaced.userSvtAppendPassiveSkillLv || []) {
        const table = new Map();
        const nums = rec.appendPassiveSkillNums || [];
        const lvs = rec.appendPassiveSkillLvs || [];
        nums.forEach((num, i) => table.set(Number(num), Number(lvs[i])));
        lvTables.set(String(rec.userSvtId), table);
    }

    for (const [svtId, inst] of best) {
        const unlock = unlocks.get(svtId);
        const ownTable = lvTables.get(String(inst.id)) || null;
        const meta = servantMeta instanceof Map ? servantMeta.get(svtId) : servantMeta?.[svtId];

        // 追加技能：未解锁 null；已解锁但本实例无等级记录 = 刚解锁的 1 级
        const appends = [];
        for (let slot = 0; slot < APPEND_SLOT_COUNT; slot++) {
            const num = APPEND_SLOT_BASE + slot;
            if (!unlock || !unlock.has(num)) {
                appends.push(null);
                continue;
            }
            appends.push(ownTable && ownTable.has(num) ? ownTable.get(num) : 1);
        }

        profileMap.set(svtId, {
            level: toInt(inst.lv),
            levelCap: computeLevelCap(meta, inst),
            np: toInt(inst.treasureDeviceLv1),
            skills: [toInt(inst.skillLv1), toInt(inst.skillLv2), toInt(inst.skillLv3)],
            appends,
            coins: coinBalances.get(svtId) ?? 0,
            limitCount: toInt(inst.limitCount),
            exceedCount: toInt(inst.exceedCount)
        });
    }
    return profileMap;
}

module.exports = {buildServantProfiles, computeLevelCap, APPEND_SLOT_BASE, APPEND_SLOT_COUNT};
