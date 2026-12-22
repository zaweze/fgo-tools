import {getBondOpenCap} from './utils.js';

export function bondForecast(member, points) {
    const svt = member?.servant;
    if (!svt || member.isSupport || svt.status !== '2' || !(points > 0)) return '';
    const rank = Number(svt.friendshipRank);
    const target = rank < 9 ? 9 : rank >= 10 && rank < 15 ? rank + 1 : null;
    if (!target || (target === 9 && getBondOpenCap(svt) < 9)) return '';
    const remaining = svt.bondGrowth?.[target - 1] - svt.friendship;
    const pending = rank >= getBondOpenCap(svt);
    return remaining > 0
        ? `${pending ? '(需突破) ' : ''}还有${Math.ceil(remaining / points)}场到达${target}羁绊`
        : '';
}

// details.index 与界面槽位一样从 1 起算；空位和助战可能不在明细中。
export function planBondRuns(team, details, runs) {
    if (!Number.isSafeInteger(runs) || runs < 1) return [];
    const updates = [];
    for (const {index, points, isSupport} of details) {
        const member = team[index - 1];
        const svt = member?.servant;
        if (!svt || isSupport || member.isSupport || String(svt.status) !== '2' || !(points > 0)) continue;
        const growth = svt.bondGrowth;
        const beforeRank = Number(svt.friendshipRank);
        const before = Number(svt.friendship);
        const cap = getBondOpenCap(svt);
        if (!growth?.length || beforeRank >= cap) continue;
        const friendship = Math.min(growth[cap - 1], before + points * runs);
        if (!(friendship > before)) continue;
        let friendshipRank = beforeRank;
        while (friendshipRank < cap && friendship >= growth[friendshipRank]) friendshipRank++;
        updates.push({svtId: String(svt.id), name: svt.name, points, before, beforeRank, friendship, friendshipRank});
    }
    return updates;
}
