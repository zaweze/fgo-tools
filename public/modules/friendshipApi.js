// 标记牵绊的 HTTP 封装
//
// 「标记升满 / 撤销」在图鉴列表与组队面板各有一个入口，但请求、错误文案与
// 两段式确认协议必须完全一致，因此统一收在这里，调用方只关心"确认后做什么"。

const MARK_ENDPOINT = '/api/mark-friendship';

async function send(method, body, endpoint = MARK_ENDPOINT) {
    const response = await fetch(endpoint, {
        method,
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body)
    });

    // 服务端校验失败会返回 4xx + { error }，统一转成可直接展示的文案
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) {
        throw new Error(result.error || `请求失败（HTTP ${response.status}）`);
    }
    return result;
}

/**
 * 把从者标记到指定等级与经验
 * @param {string|number} svtId
 * @param {number} friendshipRank
 * @param {number} friendship 达到该等级所需的累计经验
 */
export function markServantBond(svtId, friendshipRank, friendship) {
    return send('POST', {svtId: String(svtId), friendshipRank, friendship});
}

export function openBondLevel(server, svtId, rank) {
    return send('POST', {server, svtId, rank}, '/api/open-bond-level');
}

export function saveTeamBond(server, updates) {
    return send('POST', {server, updates}, '/api/team-friendship');
}

/**
 * 撤销从者的标记
 * @param {string|number} svtId
 */
export function unmarkServantBond(svtId) {
    return send('DELETE', {svtId: String(svtId)});
}

/**
 * 两段式确认：第一次点击进入待确认态（超时自动复位），第二次点击才真正执行。
 * 同一时刻只允许一个按钮处于待确认态，避免误触到相邻按钮。
 * @param {HTMLElement} button 触发按钮
 * @param {{idleText:string, confirmText:string, timeoutMs?:number, run:()=>Promise<any>}} options
 * @returns {Promise<any>|undefined} 第二次点击时返回 run() 的结果，第一次点击返回 undefined
 */
export function confirmThenRun(button, {idleText, confirmText, timeoutMs = 3000, run}) {
    button._idleText = idleText;

    if (!button.classList.contains('pending-confirm')) {
        document.querySelectorAll('.pending-confirm').forEach(other => {
            if (other === button) return;
            other.classList.remove('pending-confirm');
            if (other._confirmTimeout) clearTimeout(other._confirmTimeout);
            if (other._idleText) other.textContent = other._idleText;
        });

        button.classList.add('pending-confirm');
        button.textContent = confirmText;
        button._confirmActivatedTime = Date.now();
        button._confirmTimeout = setTimeout(() => {
            button.classList.remove('pending-confirm');
            button.textContent = idleText;
        }, timeoutMs);
        return undefined;
    }

    // 确认态至少存在 300ms：防止重复分发的点击直接击穿
    if (Date.now() - (button._confirmActivatedTime || 0) < 300) return undefined;

    if (button._confirmTimeout) clearTimeout(button._confirmTimeout);
    button.classList.remove('pending-confirm');
    return run();
}
