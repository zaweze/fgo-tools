import {getBondOpenCap, isBondPendingOpen} from './utils.js';

// 图鉴与组队卡共用：前十级每排五颗，突破后用一颗大菱形代表前十级。
export function bondDisplay(servant) {
    const rank = Number(servant.friendshipRank) || 0;
    const total = Number(servant.friendship) || 0;
    const growth = servant.bondGrowth || [];
    const max = growth.length > 0 && rank >= growth.length;
    const pending = isBondPendingOpen(servant);
    const limit = max ? growth.length : pending || !growth.length ? rank
        : Math.min(getBondOpenCap(servant), rank < 10 ? 10 : rank + 1);
    const status = max ? '<span class="max-indicator">MAX</span>'
        : pending ? '<span class="pending-indicator">待开放</span>' : '';
    const level = `<span class="current-rank">${rank}</span>/${limit}`;
    const remaining = rank < limit ? Math.max(0, growth[rank] - total) : null;
    const large = limit > 10;
    let diamonds = '';
    if (growth.length && limit > 0) {
        diamonds = `<div class="${large ? 'diamond-rank-container' : 'friendship-rank-10-container'}"><div class="diamond-rank-row">`;
        if (large) diamonds += '<span class="diamond-rank large filled level-10"></span>';
        for (let i = large ? 10 : 0; i < limit; i++) {
            if (i === 5) diamonds += '</div><div class="diamond-rank-row">';
            const color = `level-${i % 10 + 1}`;
            if (i < rank) {
                diamonds += `<span class="diamond-rank filled ${color}"></span>`;
            } else if (i === rank) {
                const range = growth[i] - (growth[i - 1] || 0);
                const empty = range > 0 ? Math.min(100, Number((100 * remaining / range).toFixed(2))) : 100;
                diamonds += `<span class="diamond-rank partially-filled ${color}" style="--bond-empty:${empty}%"></span>`;
            } else {
                diamonds += '<span class="diamond-rank"></span>';
            }
        }
        diamonds += '</div></div>';
    }
    return {diamonds, level, status, remaining, total};
}
