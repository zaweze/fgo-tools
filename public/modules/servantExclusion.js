// 同人物互斥规则：同一人物的不同版本不能同时进己方队伍（例如岸波白野 男/女）。
//
// 游戏数据（nice_servants_full.json）里没有专门的「不可同队」字段：两人的 traits、flags、svtChange
// 都各自独立，唯一的关联是共用同一套技能（skills[].skillSvts 里同时列出两人）。所以互斥关系
// 由 constants.js 的 SERVANT_EXCLUSIVE_GROUPS 维护，这里只做查询，不重复写表。

import { SERVANT_EXCLUSIVE_GROUPS } from './constants.js';

const groupBySvtId = new Map();
for (const group of SERVANT_EXCLUSIVE_GROUPS || []) {
    for (const id of group.ids || []) groupBySvtId.set(String(id), group);
}

/**
 * 取某个从者所属的互斥组
 * @param {string|number} servantId
 * @returns {{name: string, ids: string[]}|null}
 */
export function getExclusiveGroup(servantId) {
    if (servantId === undefined || servantId === null) return null;
    return groupBySvtId.get(String(servantId)) || null;
}

/**
 * 两个从者是否属于同一互斥组（不能同队）
 */
export function areServantsExclusive(a, b) {
    const groupA = getExclusiveGroup(a);
    return !!groupA && groupA === getExclusiveGroup(b);
}

/**
 * 检查一组从者 id 是否存在互斥冲突
 * @param {Array<string|number>} servantIds
 * @returns {{group: string, ids: string[]}|null} 冲突组与两个冲突 id；无冲突返回 null
 */
export function findExclusiveConflict(servantIds) {
    const seen = new Map();
    for (const id of servantIds || []) {
        const group = getExclusiveGroup(id);
        if (!group) continue;
        if (seen.has(group.name)) {
            return {group: group.name, ids: [seen.get(group.name), String(id)]};
        }
        seen.set(group.name, String(id));
    }
    return null;
}
