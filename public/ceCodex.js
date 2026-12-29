// 概念礼装图鉴页面：加载 /api/ces、筛选排序、分页与详情弹窗
import {
    CE_CATEGORY_DEFS,
    prepareCEs,
    filterCEs,
    ceComparator,
    getCECategoryLabel,
    formatCEEffectDetail,
    getCEPrimaryEffects,
    getCEEffectGroupLabel,
    getCEBondBonusText,
    getCEBondBonusTitle,
    getCEMaxState,
    getCELimitBreakState,
    getCELimitBreakCounts,
    getCELimitBreakBreakdownRows,
    formatCELimitBreakBreakdown
} from './modules/ceCodex.js';
import { DEFAULT_PAGE_SIZE, renderPagination } from './modules/pagination.js';

const CE_STATE_KEY = 'fgo-tools.ceCodexState.v1';
const CE_ITEMS_PER_PAGE = DEFAULT_PAGE_SIZE;
const CE_SORT_COLUMNS = new Set([
    'no', 'name', 'rarity', 'cost', 'lvMax', 'atk', 'hp',
    'inventoryLimit', 'inventoryLevel', 'inventoryCount',
    'storageLimit', 'storageLevel', 'storageCount',
    'totalLimit', 'totalLevel', 'totalCount'
]);
const CE_API_CACHE_KEY = (() => {
    try {
        return new URL(import.meta.url).searchParams.get('v') || '';
    } catch (err) {
        return '';
    }
})();
const CE_IMAGE_PLACEHOLDER = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80">' +
    '<rect width="100%" height="100%" fill="#e9ecef"/>' +
    '<text x="50%" y="50%" font-size="10" text-anchor="middle" dominant-baseline="middle" fill="#868e96">No Image</text>' +
    '</svg>'
);

const CE_FILTER_CONTAINER_KEYS = {
    'ce-rarity-filters': 'rarities',
    'ce-category-filters': 'categories',
    'ce-owned-filters': 'owned',
    'ce-limit-break-filters': 'limitBreak',
    'ce-location-filters': 'locations',
    'ce-bond-filters': 'bondBonus'
};

const ceView = document.getElementById('ce-codex-view');
const ceList = document.getElementById('ce-list');
const ceLoading = document.getElementById('ce-loading');
const cePageInfo = document.getElementById('ce-page-info');
const cePaginationTop = document.getElementById('ce-pagination-top');
const cePagination = document.getElementById('ce-pagination');
const ceError = document.getElementById('ce-error-message');
const ceFilterSummary = document.getElementById('ce-filter-summary');
const ceSearchInput = document.getElementById('ce-search');
const ceResetBtn = document.getElementById('ce-reset-filters');
const ceDetailModal = document.getElementById('ce-detail-modal');
const ceDetailTitle = document.getElementById('ce-detail-title');
const ceDetailImage = document.getElementById('ce-detail-image');
const ceDetailInfo = document.getElementById('ce-detail-info');

const ceFilters = {
    rarities: new Set(),
    categories: new Set(),
    owned: new Set(),
    limitBreak: new Set(),
    locations: new Set(),
    bondBonus: new Set(),
    search: ''
};

let allCEs = [];
let filteredCEs = [];
let currentPage = 1;
let sortColumn = 'no';
let sortDirection = 'desc';
let loadedServer = null;
let loadingServer = null;
let loadInFlight = false;
let dataLoaded = false;
let loadToken = 0;
let stateRestored = false;
let searchTimer = null;
let ceDetailImageRequestId = 0;
let limitBreakdownTooltip = null;
let limitBreakdownTrigger = null;

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[ch]));
}

function limitBreakStateLabel(state) {
    if (!state.upgradable) return '不可升级';
    if (state.lit >= state.stageCount) return '满破';
    return state.lit > 0 ? `突破 ${state.lit}/${state.stageCount}` : '未突破';
}

function serializeLimitBreakRows(rows) {
    return rows.map(row => `${row.lit}:${row.count}`).join(',');
}

function applyLimitBreakdownTrigger(el, rows) {
    if (!Array.isArray(rows) || rows.length === 0) return false;
    el.dataset.lbBreakdown = serializeLimitBreakRows(rows);
    el.classList.add('lb-breakdown-trigger');
    return true;
}

// 四角星由 CSS 绘制，这里只生成 4 个相连的图标节点
function createLimitBreakStars(ce, limitCount, breakdownRows = null) {
    const state = getCELimitBreakState(ce, limitCount);
    const wrap = document.createElement('span');
    const label = limitBreakStateLabel(state);
    if (!state.upgradable) {
        wrap.className = 'ce-limit-unupgradable';
        wrap.textContent = label;
        wrap.title = label;
        return wrap;
    }
    const hasBreakdown = applyLimitBreakdownTrigger(wrap, breakdownRows);
    wrap.className = hasBreakdown ? 'lb-stars lb-breakdown-trigger' : 'lb-stars';
    if (!hasBreakdown) wrap.title = label;
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', label);
    for (let i = 0; i < state.stageCount; i++) {
        const star = document.createElement('span');
        star.className = i < state.lit ? 'lb-star is-lit' : 'lb-star';
        wrap.appendChild(star);
    }
    return wrap;
}

function buildLimitBreakdownTooltip(encoded) {
    const fragment = document.createDocumentFragment();
    const rows = String(encoded || '').split(',').map(part => {
        const [litValue, countValue] = part.split(':');
        return {
            lit: Math.min(4, Math.max(0, Math.floor(Number(litValue) || 0))),
            count: Math.max(0, Math.floor(Number(countValue) || 0))
        };
    }).filter(row => row.count > 0);
    for (const row of rows) {
        const line = document.createElement('div');
        line.className = 'lb-breakdown-row';
        const stars = document.createElement('span');
        stars.className = 'lb-stars lb-breakdown-stars';
        stars.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < 4; i++) {
            const star = document.createElement('span');
            star.className = i < row.lit ? 'lb-star is-lit' : 'lb-star';
            stars.appendChild(star);
        }
        const multiplier = document.createElement('span');
        multiplier.className = 'lb-breakdown-multiplier';
        multiplier.textContent = `x${row.count}`;
        line.append(stars, multiplier);
        fragment.appendChild(line);
    }
    return fragment;
}

function ensureLimitBreakdownTooltip() {
    if (limitBreakdownTooltip) return limitBreakdownTooltip;
    const tooltip = document.createElement('div');
    tooltip.className = 'lb-breakdown-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    tooltip.hidden = true;
    document.body.appendChild(tooltip);
    limitBreakdownTooltip = tooltip;
    return tooltip;
}

function positionLimitBreakdownTooltip() {
    if (!limitBreakdownTooltip || !limitBreakdownTrigger || limitBreakdownTooltip.hidden) return;
    const rect = limitBreakdownTrigger.getBoundingClientRect();
    const tipRect = limitBreakdownTooltip.getBoundingClientRect();
    const margin = 8;
    const gap = 6;
    let left = rect.left + rect.width / 2 - tipRect.width / 2;
    left = Math.min(Math.max(left, margin), window.innerWidth - tipRect.width - margin);
    let top = rect.bottom + gap;
    if (top + tipRect.height > window.innerHeight - margin) {
        top = rect.top - tipRect.height - gap;
    }
    top = Math.max(margin, top);
    limitBreakdownTooltip.style.left = `${Math.round(left)}px`;
    limitBreakdownTooltip.style.top = `${Math.round(top)}px`;
}

function showLimitBreakdownTooltip(trigger) {
    const encoded = trigger && trigger.dataset ? trigger.dataset.lbBreakdown : '';
    if (!encoded) return;
    const tooltip = ensureLimitBreakdownTooltip();
    tooltip.replaceChildren(buildLimitBreakdownTooltip(encoded));
    tooltip.hidden = false;
    limitBreakdownTrigger = trigger;
    positionLimitBreakdownTooltip();
}

function hideLimitBreakdownTooltip() {
    if (!limitBreakdownTooltip) return;
    limitBreakdownTooltip.hidden = true;
    limitBreakdownTrigger = null;
}

function findLimitBreakdownTrigger(target) {
    if (!(target instanceof Element)) return null;
    return target.closest('[data-lb-breakdown]');
}

function saveCEState() {
    if (!ceView) return;
    try {
        const filters = {};
        for (const [key, value] of Object.entries(ceFilters)) {
            filters[key] = key === 'search' ? String(value || '') : [...value];
        }
        localStorage.setItem(CE_STATE_KEY, JSON.stringify({
            filters,
            sortColumn,
            sortDirection
        }));
    } catch (err) {
        // localStorage 不可用时不影响页面功能
    }
}

function restoreCEState() {
    try {
        const raw = localStorage.getItem(CE_STATE_KEY);
        if (!raw) return false;
        const state = JSON.parse(raw);
        if (!state || typeof state !== 'object') return false;
        if (state.filters && typeof state.filters === 'object') {
            for (const key of Object.keys(ceFilters)) {
                if (key === 'search') {
                    ceFilters.search = typeof state.filters.search === 'string' ? state.filters.search : '';
                    continue;
                }
                if (!Array.isArray(state.filters[key])) continue;
                ceFilters[key].clear();
                for (const value of state.filters[key]) {
                    if (value !== null && value !== undefined) ceFilters[key].add(String(value));
                }
            }
        }
        const restoredSortColumn = state.sortColumn === 'owned' ? 'totalCount' : state.sortColumn;
        if (typeof restoredSortColumn === 'string' && CE_SORT_COLUMNS.has(restoredSortColumn)) {
            sortColumn = restoredSortColumn;
        }
        if (state.sortDirection === 'asc' || state.sortDirection === 'desc') {
            sortDirection = state.sortDirection;
        }
        return true;
    } catch (err) {
        return false;
    }
}

function pruneUnavailableFilters() {
    const rarities = new Set(allCEs.map(ce => String(ce.rarity)));
    for (const value of [...ceFilters.rarities]) {
        if (!rarities.has(value)) ceFilters.rarities.delete(value);
    }
    // 旧版存储里的 other 等类别或已下线的类别选项直接清理，避免恢复后筛不出任何礼装
    const categoryKeys = new Set(CE_CATEGORY_DEFS.map(def => def.key));
    for (const value of [...ceFilters.categories]) {
        if (!categoryKeys.has(value)) ceFilters.categories.delete(value);
    }
    // 拥有状态旧值 not-owned 等价于「已开图鉴 + 未获得」；其余废弃值直接清理
    if (ceFilters.owned.has('not-owned')) {
        ceFilters.owned.delete('not-owned');
        ceFilters.owned.add('collected');
        ceFilters.owned.add('unobtained');
    }
    const ownedKeys = new Set(['owned', 'collected', 'unobtained']);
    for (const value of [...ceFilters.owned]) {
        if (!ownedKeys.has(value)) ceFilters.owned.delete(value);
    }
}

function renderOptions(containerId, items, filterKey) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.querySelectorAll('.ce-filter-option').forEach(option => option.remove());
    for (const item of items) {
        const option = document.createElement('div');
        option.className = 'ce-filter-option';
        option.dataset.value = String(item.value);
        option.textContent = item.label;
        container.appendChild(option);
    }
    syncFilterOptionSelection(filterKey);
}

function syncFilterOptionSelection(onlyKey) {
    if (!ceView) return;
    ceView.querySelectorAll('.ce-filter-option').forEach(option => {
        const container = option.closest('.filter-options');
        const key = CE_FILTER_CONTAINER_KEYS[container && container.id];
        if (!key || (onlyKey && key !== onlyKey)) return;
        option.classList.toggle('selected', ceFilters[key].has(option.dataset.value));
    });
}

function renderCategoryOptions() {
    renderOptions(
        'ce-category-filters',
        CE_CATEGORY_DEFS.map(def => ({value: def.key, label: def.label})),
        'categories'
    );
}

function formatOwnershipDetail(ce) {
    const status = String(ce.status || '0');
    if (status === '1') return '已开图鉴（未持有）';
    if (status !== '2') return '未获得';
    const count = Number(ce.ownedCount) || 0;
    const level = Number(ce.level) || 0;
    const parts = [count > 0 ? `持有 ${count} 张` : '已持有（图鉴收录）'];
    const inventoryCount = Number(ce.inventoryCount) || 0;
    const storageCount = Number(ce.storageCount) || 0;
    if (inventoryCount > 0 || storageCount > 0) {
        parts.push(`物品栏 ${inventoryCount} 张 / 保管室 ${storageCount} 张`);
    }
    if (level > 0) parts.push(`Lv.${level}`);
    return parts.join(' · ');
}

function starsText(rarity) {
    const count = Math.max(0, Number(rarity) || 0);
    return count > 0 ? '★'.repeat(count) : '☆';
}

function buildEffectSummary(ce) {
    const wrap = document.createElement('div');
    wrap.className = 'ce-effect-cell';
    const effects = Array.isArray(ce.effects) ? ce.effects : [];
    const primary = getCEPrimaryEffects(ce);
    const main = primary[0];
    if (!main) {
        wrap.textContent = '-';
        return wrap;
    }
    const base = formatCEEffectDetail(main.base);
    const max = formatCEEffectDetail(main.max);
    const hasMaxDifference = Boolean(max) && max !== base;
    const primaryLine = document.createElement('div');
    primaryLine.className = 'ce-effect-max';
    primaryLine.textContent = hasMaxDifference
        ? `满破：${max || '-'}`
        : ((base || max) || '-');
    wrap.appendChild(primaryLine);
    if (hasMaxDifference) {
        const baseLine = document.createElement('div');
        baseLine.className = 'ce-effect-main';
        baseLine.textContent = `基础：${base || '-'}`;
        wrap.appendChild(baseLine);
    }
    if (effects.length > 1) {
        const extraLine = document.createElement('div');
        extraLine.className = 'ce-effect-extra-count';
        extraLine.textContent = `另 ${effects.length - 1} 条效果`;
        wrap.appendChild(extraLine);
    }
    wrap.title = effects
        .map(effect => `${effect.name || ''}: ${formatCEEffectDetail(effect.base)}`)
        .join('\n');
    return wrap;
}

function buildEffectGroupsHTML(ce) {
    const effects = Array.isArray(ce.effects) ? ce.effects : [];
    if (effects.length === 0) return '<p class="ce-detail-empty">暂无效果说明</p>';
    const groups = new Map();
    for (const effect of effects) {
        const groupNo = Number(effect.group) || 1;
        if (!groups.has(groupNo)) groups.set(groupNo, []);
        groups.get(groupNo).push(effect);
    }
    const renderGroupBody = (groupEffects) => groupEffects.map(effect => {
        const base = formatCEEffectDetail(effect.base);
        const max = formatCEEffectDetail(effect.max);
        const name = groupEffects.length > 1 && effect.name
            ? `<div class="ce-detail-effect-name">${escapeHtml(effect.name)}</div>`
            : '';
        const hasMaxDifference = Boolean(max) && max !== base;
        const primaryClass = 'ce-detail-effect-line ce-detail-effect-line-max';
        const primaryTag = hasMaxDifference ? '<span class="ce-effect-tag ce-effect-tag-max">满破</span>' : '';
        const primaryLine = `<div class="${primaryClass}">${primaryTag}${escapeHtml(hasMaxDifference ? max : (base || max))}</div>`;
        const baseLine = hasMaxDifference
            ? `<div class="ce-detail-effect-line ce-detail-effect-line-base"><span class="ce-effect-tag">基础</span>${escapeHtml(base)}</div>`
            : '';
        return `<div class="ce-detail-effect-entry">${name}${primaryLine}${baseLine}</div>`;
    }).join('');

    const entries = [...groups.entries()].sort((a, b) => a[0] - b[0]);
    return entries.map(([groupNo, groupEffects], index) => {
        if (index === 0) {
            return `<div class="ce-effect-group"><div class="ce-effect-group-title">效果</div>${renderGroupBody(groupEffects)}</div>`;
        }
        const label = getCEEffectGroupLabel(groupEffects) || `效果组 ${groupNo}`;
        return `<details class="ce-effect-group ce-effect-extra"><summary>${escapeHtml(label)}（活动/其他效果）</summary>${renderGroupBody(groupEffects)}</details>`;
    }).join('');
}

function buildDetailInfoHTML(ce) {
    const rows = [
        ['No.', escapeHtml(ce.collectionNo)],
        ['ID', escapeHtml(ce.id)],
        ['稀有度', escapeHtml(starsText(ce.rarity))],
        ['Cost', escapeHtml(ce.cost)],
        ['类别', escapeHtml(getCECategoryLabel(ce))],
        ['等级上限', escapeHtml(ce.lvMax)],
        ['满级 ATK / HP', escapeHtml(`${ce.atkMax} / ${ce.hpMax}`)],
        ['持有', escapeHtml(formatOwnershipDetail(ce)), true]
    ];
    const inventoryCount = Number(ce.inventoryCount) || 0;
    const storageCount = Number(ce.storageCount) || 0;
    const totalCount = Math.max(Number(ce.ownedCount) || 0, inventoryCount + storageCount);
    const hasOwnedCopies = String(ce.status || '0') === '2' && totalCount > 0;
    if (hasOwnedCopies) {
        const breakdownRows = totalCount > 1
            ? getCELimitBreakBreakdownRows(getCELimitBreakCounts(ce, 'total'))
            : [];
        rows.push([
            '满破状态',
            createLimitBreakStars(ce, ce.maxLimitCount, breakdownRows).outerHTML,
            true
        ]);
    }
    if (ce.bondBonus) {
        rows.push(['羁绊加成', escapeHtml(getCEBondBonusTitle(ce))]);
    }
    const metaHtml = rows.map(([label, valueHtml, wide]) =>
        `<div class="ce-detail-meta-row${wide ? ' ce-detail-meta-row-wide' : ''}">` +
        `<span class="ce-detail-label">${escapeHtml(label)}</span>` +
        `<span>${valueHtml}</span></div>`
    ).join('');
    return `<div class="ce-detail-meta">${metaHtml}</div>` +
        `<div class="ce-detail-effects">${buildEffectGroupsHTML(ce)}</div>`;
}

function setCEDetailImageSource(src, fallbackSources, requestId) {
    let index = 0;
    const tryNext = () => {
        if (requestId !== ceDetailImageRequestId) return;
        if (index >= fallbackSources.length) {
            ceDetailImage.onerror = null;
            ceDetailImage.src = CE_IMAGE_PLACEHOLDER;
            return;
        }
        ceDetailImage.src = fallbackSources[index++];
    };
    ceDetailImage.onerror = tryNext;
    ceDetailImage.src = src;
}

function openCEDetail(id) {
    hideLimitBreakdownTooltip();
    const ce = allCEs.find(item => String(item.id) === String(id));
    if (!ce || !ceDetailModal) return;
    if (ceDetailTitle) ceDetailTitle.textContent = ce.name;
    if (ceDetailInfo) ceDetailInfo.innerHTML = buildDetailInfoHTML(ce);
    if (ceDetailImage) {
        const requestId = ++ceDetailImageRequestId;
        ceDetailImage.alt = ce.name;
        const fallbackSources = [ce.face, ce.faceLocal, ce.equipFaceLocal].filter(Boolean);
        const localUrl = ce.charaGraphLocal || `/images/ces/cg_${encodeURIComponent(String(ce.id))}.png`;
        if (ce.charaGraphCached) {
            // 已缓存的大图直接使用本地资源，不再请求 Atlas
            setCEDetailImageSource(
                localUrl,
                [ce.charaGraph, ...fallbackSources].filter(Boolean),
                requestId
            );
        } else if (ce.charaGraph) {
            // 首次显示 Atlas 大图；并行请求后台缓存，下载完成后切换到本地地址
            setCEDetailImageSource(ce.charaGraph, fallbackSources, requestId);
            const server = ce.server || loadedServer || window.currentGameServer || 'CN';
            fetch(
                `/api/ces/${encodeURIComponent(String(ce.id))}/chara-graph` +
                `?server=${encodeURIComponent(server)}`,
                {cache: 'no-store'}
            )
                .then(response => response.ok ? response.json() : null)
                .then(data => {
                    if (requestId !== ceDetailImageRequestId) return;
                    const cachedUrl = data && typeof data.url === 'string' ? data.url : '';
                    if (cachedUrl) {
                        ce.charaGraphCached = true;
                        ce.charaGraphLocal = cachedUrl;
                        setCEDetailImageSource(
                            cachedUrl,
                            [ce.charaGraph, ...fallbackSources].filter(Boolean),
                            requestId
                        );
                    }
                })
                .catch(() => {
                    // 缓存失败时保留 Atlas 地址或兜底图
                });
        } else {
            const initial = fallbackSources[0] || CE_IMAGE_PLACEHOLDER;
            setCEDetailImageSource(initial, fallbackSources.slice(1), requestId);
        }
    }
    ceDetailModal.classList.add('open');
    ceDetailModal.setAttribute('aria-hidden', 'false');
}

function closeCEDetail() {
    if (!ceDetailModal) return;
    ceDetailImageRequestId++;
    ceDetailModal.classList.remove('open');
    ceDetailModal.setAttribute('aria-hidden', 'true');
}

function updateCESummary() {
    if (!ceFilterSummary) return;
    const conditions = [];
    if (ceFilters.rarities.size > 0) {
        const list = [...ceFilters.rarities]
            .sort((a, b) => Number(a) - Number(b))
            .map(value => `${value}星`)
            .join(', ');
        conditions.push(`稀有度 (${list})`);
    }
    if (ceFilters.categories.size > 0) {
        const list = [...ceFilters.categories]
            .map(key => {
                const def = CE_CATEGORY_DEFS.find(item => item.key === key);
                return def ? def.label : key;
            })
            .join(', ');
        conditions.push(`类别 (${list})`);
    }
    if (ceFilters.owned.size > 0) {
        const labels = {owned: '持有', collected: '已开图鉴', unobtained: '未获得'};
        conditions.push(`拥有状态 (${[...ceFilters.owned].map(value => labels[value] || value).join(', ')})`);
    }
    if (ceFilters.limitBreak.size > 0) {
        conditions.push(`满破状态 (${[...ceFilters.limitBreak].map(value => value === 'max' ? '满破' : '未满破').join(', ')})`);
    }
    if (ceFilters.locations.size > 0) {
        conditions.push(`所在位置 (${[...ceFilters.locations].map(value => value === 'inventory' ? '物品栏' : '保管室').join(', ')})`);
    }
    if (ceFilters.bondBonus.size > 0) {
        conditions.push(`羁绊加成 (${[...ceFilters.bondBonus].map(value => value === 'yes' ? '有' : '无').join(', ')})`);
    }
    if (ceFilters.search) {
        conditions.push(`搜索 "${ceFilters.search}"`);
    }
    ceFilterSummary.textContent = `当前显示: ${conditions.length > 0 ? conditions.join('，') : '全部概念礼装'}`;
}

function buildOwnershipStatusCell(ce, locationCount, value, kind, limitCounts = null) {
    const cell = document.createElement('td');
    cell.className = 'ce-ownership-cell';
    if (String(ce.status || '0') !== '2' || locationCount <= 0) {
        cell.textContent = '-';
        return cell;
    }
    if (kind === 'limit') {
        const breakdownRows = locationCount > 1
            ? getCELimitBreakBreakdownRows(limitCounts)
            : [];
        cell.classList.add('ce-ownership-limit-cell');
        cell.appendChild(createLimitBreakStars(ce, value, breakdownRows));
        return cell;
    }
    const level = Number(value) || 0;
    if (level <= 0) {
        cell.textContent = '-';
        return cell;
    }
    cell.textContent = `Lv.${level}`;
    if (getCEMaxState(ce, 0, level).levelMax) cell.classList.add('ce-owned-level-max');
    return cell;
}

function buildOwnershipCountCell(ce, count, kind, limitCounts = null) {
    const cell = document.createElement('td');
    cell.className = 'ce-ownership-cell';
    const status = String(ce.status || '0');
    if (status === '1' && kind === 'total') {
        const text = document.createElement('span');
        text.className = 'ce-owned-collected';
        text.textContent = '已开图鉴';
        cell.appendChild(text);
        cell.title = '已开图鉴（未持有）';
        return cell;
    }
    if (status !== '2') {
        cell.textContent = '-';
        return cell;
    }
    const numericCount = Number(count) || 0;
    cell.textContent = String(numericCount);
    let hasBreakdown = false;
    if (numericCount > 1 && getCELimitBreakState(ce, 0).upgradable) {
        hasBreakdown = applyLimitBreakdownTrigger(
            cell,
            getCELimitBreakBreakdownRows(limitCounts)
        );
    }
    if (!hasBreakdown && numericCount > 1) {
        const fallbackTitle = formatCELimitBreakBreakdown(ce, limitCounts);
        if (fallbackTitle) cell.title = fallbackTitle;
    }
    if (!hasBreakdown && !cell.title && kind === 'total') {
        const inventoryCount = Number(ce.inventoryCount) || 0;
        const storageCount = Number(ce.storageCount) || 0;
        cell.title = `总持有 ${numericCount} 张：物品栏 ${inventoryCount} 张 / 保管室 ${storageCount} 张`;
    }
    return cell;
}

function buildOwnershipCells(ce) {
    const owned = String(ce.status || '0') === '2';
    const cells = [];
    const groups = [
        {
            kind: 'inventory',
            count: owned ? Number(ce.inventoryCount) || 0 : 0,
            limit: ce.inventoryMaxLimitCount,
            level: ce.inventoryLevel,
            limitCounts: getCELimitBreakCounts(ce, 'inventory')
        },
        {
            kind: 'storage',
            count: owned ? Number(ce.storageCount) || 0 : 0,
            limit: ce.storageMaxLimitCount,
            level: ce.storageLevel,
            limitCounts: getCELimitBreakCounts(ce, 'storage')
        },
        {
            kind: 'total',
            count: owned ? Number(ce.ownedCount) || 0 : 0,
            limit: ce.maxLimitCount,
            level: ce.level,
            limitCounts: getCELimitBreakCounts(ce, 'total')
        }
    ];
    for (const group of groups) {
        cells.push(buildOwnershipStatusCell(ce, group.count, group.limit, 'limit', group.limitCounts));
        cells.push(buildOwnershipStatusCell(ce, group.count, group.level, 'level'));
        cells.push(buildOwnershipCountCell(ce, group.count, group.kind, group.limitCounts));
    }
    return cells;
}

function buildCEStatCell(base, max) {
    const cell = document.createElement('td');
    cell.className = 'ce-stat-cell';
    const baseValue = Number(base) || 0;
    const maxValue = Number(max) || 0;
    if (baseValue === maxValue) {
        cell.textContent = String(maxValue);
        return cell;
    }
    const stack = document.createElement('div');
    stack.className = 'ce-stat-stack';
    const baseEl = document.createElement('span');
    baseEl.className = 'ce-stat-base';
    baseEl.textContent = String(baseValue);
    const maxEl = document.createElement('span');
    maxEl.className = 'ce-stat-max';
    maxEl.textContent = String(maxValue);
    stack.append(baseEl, maxEl);
    cell.appendChild(stack);
    return cell;
}

function renderCETable() {
    if (!ceList) return;
    hideLimitBreakdownTooltip();
    if (ceLoading) ceLoading.style.display = 'none';
    if (filteredCEs.length === 0) {
        ceList.innerHTML = '<p class="no-data">没有匹配的概念礼装</p>';
        if (cePageInfo) cePageInfo.textContent = '';
        return;
    }
    const totalPages = Math.max(1, Math.ceil(filteredCEs.length / CE_ITEMS_PER_PAGE));
    if (currentPage > totalPages) currentPage = totalPages;
    const startIndex = (currentPage - 1) * CE_ITEMS_PER_PAGE;
    const endIndex = Math.min(startIndex + CE_ITEMS_PER_PAGE, filteredCEs.length);

    const table = document.createElement('table');
    table.className = 'ce-table';
    table.innerHTML = `
        <thead>
            <tr>
                <th rowspan="3" data-ce-sort="no" class="sortable">No.<span class="sort-indicator"></span></th>
                <th rowspan="3">图片</th>
                <th rowspan="3" data-ce-sort="name" class="sortable">名称<span class="sort-indicator"></span></th>
                <th rowspan="3" data-ce-sort="rarity" class="sortable">稀有度<span class="sort-indicator"></span></th>
                <th rowspan="3" data-ce-sort="cost" class="sortable">Cost<span class="sort-indicator"></span></th>
                <th rowspan="3">类别</th>
                <th rowspan="3">效果</th>
                <th rowspan="3" data-ce-sort="lvMax" class="sortable">等级上限<span class="sort-indicator"></span></th>
                <th rowspan="3" data-ce-sort="atk" class="sortable">ATK<span class="sort-indicator"></span></th>
                <th rowspan="3" data-ce-sort="hp" class="sortable">HP<span class="sort-indicator"></span></th>
                <th colspan="9" class="ce-ownership-group">持有（栏位/保管）</th>
            </tr>
            <tr>
                <th colspan="3" class="ce-ownership-group ce-ownership-band-1">物品栏</th>
                <th colspan="3" class="ce-ownership-group ce-ownership-band-2">保管室</th>
                <th colspan="3" class="ce-ownership-group ce-ownership-band-3">总计</th>
            </tr>
            <tr>
                <th data-ce-sort="inventoryLimit" class="sortable ce-ownership-cell">满破<span class="sort-indicator"></span></th>
                <th data-ce-sort="inventoryLevel" class="sortable ce-ownership-cell">Lv<span class="sort-indicator"></span></th>
                <th data-ce-sort="inventoryCount" class="sortable ce-ownership-cell">数量<span class="sort-indicator"></span></th>
                <th data-ce-sort="storageLimit" class="sortable ce-ownership-cell">满破<span class="sort-indicator"></span></th>
                <th data-ce-sort="storageLevel" class="sortable ce-ownership-cell">Lv<span class="sort-indicator"></span></th>
                <th data-ce-sort="storageCount" class="sortable ce-ownership-cell">数量<span class="sort-indicator"></span></th>
                <th data-ce-sort="totalLimit" class="sortable ce-ownership-cell">满破<span class="sort-indicator"></span></th>
                <th data-ce-sort="totalLevel" class="sortable ce-ownership-cell">Lv<span class="sort-indicator"></span></th>
                <th data-ce-sort="totalCount" class="sortable ce-ownership-cell">数量<span class="sort-indicator"></span></th>
            </tr>
        </thead>
        <tbody></tbody>
    `;
    const tbody = table.querySelector('tbody');
    const fragment = document.createDocumentFragment();

    for (let i = startIndex; i < endIndex; i++) {
        const ce = filteredCEs[i];
        const row = document.createElement('tr');
        row.dataset.ceId = String(ce.id);
        row.title = '点击查看礼装详情';

        const noCell = document.createElement('td');
        noCell.textContent = String(ce.collectionNo);
        row.appendChild(noCell);

        const imageCell = document.createElement('td');
        const imageContainer = document.createElement('div');
        imageContainer.className = 'ce-image-container';
        const img = document.createElement('img');
        img.className = 'ce-image';
        img.alt = ce.name;
        img.loading = 'lazy';
        let triedRemote = !ce.faceLocal && !!ce.face;
        img.onerror = () => {
            if (!triedRemote && ce.face) {
                triedRemote = true;
                img.src = ce.face;
                return;
            }
            if (!img.dataset.triedStrip && ce.equipFaceLocal) {
                img.dataset.triedStrip = '1';
                img.src = ce.equipFaceLocal;
                return;
            }
            img.onerror = null;
            img.src = CE_IMAGE_PLACEHOLDER;
        };
        img.src = ce.faceLocal || ce.face || CE_IMAGE_PLACEHOLDER;
        imageContainer.appendChild(img);
        imageCell.appendChild(imageContainer);
        row.appendChild(imageCell);

        const nameCell = document.createElement('td');
        const nameWrap = document.createElement('div');
        nameWrap.className = 'ce-name-cell';
        const nameText = document.createElement('span');
        nameText.textContent = ce.name;
        nameWrap.appendChild(nameText);
        if (ce.bondBonus) {
            const badge = document.createElement('span');
            badge.className = 'ce-bond-badge';
            badge.textContent = `羁绊${getCEBondBonusText(ce)}`;
            badge.title = getCEBondBonusTitle(ce);
            nameWrap.appendChild(badge);
        }
        nameCell.appendChild(nameWrap);
        row.appendChild(nameCell);

        const rarityCell = document.createElement('td');
        rarityCell.className = `ce-rarity-cell rarity-${ce.rarity}`;
        rarityCell.textContent = starsText(ce.rarity);
        row.appendChild(rarityCell);

        const costCell = document.createElement('td');
        costCell.textContent = String(ce.cost);
        row.appendChild(costCell);

        const categoryCell = document.createElement('td');
        categoryCell.textContent = getCECategoryLabel(ce);
        row.appendChild(categoryCell);

        const effectCell = document.createElement('td');
        effectCell.appendChild(buildEffectSummary(ce));
        row.appendChild(effectCell);

        const lvCell = document.createElement('td');
        lvCell.textContent = String(ce.lvMax);
        row.appendChild(lvCell);

        row.appendChild(buildCEStatCell(ce.atkBase, ce.atkMax));
        row.appendChild(buildCEStatCell(ce.hpBase, ce.hpMax));

        for (const cell of buildOwnershipCells(ce)) row.appendChild(cell);
        fragment.appendChild(row);
    }
    tbody.appendChild(fragment);

    ceList.innerHTML = '';
    ceList.appendChild(table);
    table.querySelectorAll('th.sortable').forEach(th => {
        th.classList.toggle('sorted-asc', th.dataset.ceSort === sortColumn && sortDirection === 'asc');
        th.classList.toggle('sorted-desc', th.dataset.ceSort === sortColumn && sortDirection === 'desc');
    });
    if (cePageInfo) {
        cePageInfo.textContent = `第 ${currentPage} 页，共 ${totalPages} 页（总计 ${filteredCEs.length} 张概念礼装）`;
    }
}

function renderCEPagination() {
    for (const container of [cePaginationTop, cePagination]) {
        renderPagination(container, {
            totalPages: Math.ceil(filteredCEs.length / CE_ITEMS_PER_PAGE),
            currentPage,
            onPageChange: showCEPage
        });
    }
}

function applyCEFilters(keepPage = false) {
    filteredCEs = filterCEs(allCEs, ceFilters);
    if (sortColumn) {
        filteredCEs.sort((a, b) => ceComparator(a, b, sortColumn, sortDirection));
    }
    updateCESummary();
    if (!keepPage) {
        currentPage = 1;
    } else {
        const totalPages = Math.max(1, Math.ceil(filteredCEs.length / CE_ITEMS_PER_PAGE));
        if (currentPage > totalPages) currentPage = totalPages;
    }
    renderCETable();
    renderCEPagination();
    saveCEState();
}

function showCEPage(page) {
    const totalPages = Math.max(1, Math.ceil(filteredCEs.length / CE_ITEMS_PER_PAGE));
    currentPage = Math.min(Math.max(1, page), totalPages);
    renderCETable();
    renderCEPagination();
}

function sortCETable(column) {
    if (!CE_SORT_COLUMNS.has(column)) return;
    if (sortColumn === column) {
        sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        sortColumn = column;
    }
    applyCEFilters();
}

function resetCEFilters() {
    for (const key of Object.keys(ceFilters)) {
        if (key === 'search') ceFilters.search = '';
        else ceFilters[key].clear();
    }
    if (ceView) {
        ceView.querySelectorAll('.ce-filter-option.selected').forEach(option => option.classList.remove('selected'));
    }
    if (ceSearchInput) ceSearchInput.value = '';
    sortColumn = 'no';
    sortDirection = 'desc';
    applyCEFilters();
}

function handleCEFilterClick(event) {
    if (!ceView) return false;
    const option = event.target.closest('.ce-filter-option');
    if (option) {
        const container = option.closest('.filter-options');
        const key = CE_FILTER_CONTAINER_KEYS[container && container.id];
        if (!key) return true;
        const value = option.dataset.value;
        if (ceFilters[key].has(value)) {
            ceFilters[key].delete(value);
            option.classList.remove('selected');
        } else {
            ceFilters[key].add(value);
            option.classList.add('selected');
        }
        applyCEFilters();
        return true;
    }
    const action = event.target.closest('.ce-filter-action');
    if (action) {
        const container = action.closest('.filter-options');
        const key = CE_FILTER_CONTAINER_KEYS[container && container.id];
        if (!key) return true;
        const options = container.querySelectorAll('.ce-filter-option');
        const mode = action.dataset.action;
        options.forEach(opt => {
            const value = opt.dataset.value;
            if (mode === 'all') {
                ceFilters[key].add(value);
                opt.classList.add('selected');
            } else if (mode === 'invert') {
                if (ceFilters[key].has(value)) {
                    ceFilters[key].delete(value);
                    opt.classList.remove('selected');
                } else {
                    ceFilters[key].add(value);
                    opt.classList.add('selected');
                }
            } else if (mode === 'clear') {
                ceFilters[key].delete(value);
                opt.classList.remove('selected');
            }
        });
        applyCEFilters();
        return true;
    }
    return false;
}

function loadCEs(server) {
    const token = ++loadToken;
    loadInFlight = true;
    loadingServer = server;
    if (ceError) ceError.innerHTML = '';
    if (ceLoading) {
        ceLoading.style.display = '';
        ceLoading.textContent = '加载中...';
    }
    const cacheKey = CE_API_CACHE_KEY ? `&v=${encodeURIComponent(CE_API_CACHE_KEY)}` : '';
    fetch(`/api/ces?server=${encodeURIComponent(server)}${cacheKey}`, {cache: 'no-cache'})
        .then(async response => {
            if (!response.ok) {
                const body = await response.json().catch(() => ({}));
                throw new Error(body.error || `HTTP ${response.status}`);
            }
            return response.json();
        })
        .then(data => {
            if (token !== loadToken) return;
            if (!data || !Array.isArray(data.ces)) {
                throw new Error('返回的概念礼装数据格式不正确');
            }
            allCEs = prepareCEs(data.ces);
            loadedServer = server;
            dataLoaded = true;
            loadInFlight = false;
            loadingServer = null;
            if (!stateRestored) {
                if (!restoreCEState()) {
                    sortColumn = 'no';
                    sortDirection = 'desc';
                }
                stateRestored = true;
            }
            pruneUnavailableFilters();
            renderCategoryOptions();
            syncFilterOptionSelection();
            if (ceSearchInput) ceSearchInput.value = ceFilters.search;
            applyCEFilters();
        })
        .catch(error => {
            if (token !== loadToken) return;
            loadInFlight = false;
            loadingServer = null;
            dataLoaded = false;
            if (ceLoading) ceLoading.style.display = 'none';
            if (ceList) ceList.innerHTML = '';
            if (cePageInfo) cePageInfo.textContent = '';
            if (cePaginationTop) cePaginationTop.innerHTML = '';
            if (cePagination) cePagination.innerHTML = '';
            if (ceError) {
                ceError.innerHTML = `<p>无法加载概念礼装图鉴</p><p>错误详情：${escapeHtml(error.message)}</p>`;
            }
        });
}

function ensureCeCodexLoaded() {
    if (!ceView) return;
    const server = window.currentGameServer || 'CN';
    if (dataLoaded && loadedServer === server) return;
    if (loadInFlight && loadingServer === server) return;
    loadCEs(server);
}

function refreshCeCodexAfterGameServerChange() {
    if (!ceView) return;
    if (ceView.hidden) return;
    ensureCeCodexLoaded();
}

function bindCEEvents() {
    if (!ceView) return;
    ceView.addEventListener('click', event => {
        if (handleCEFilterClick(event)) return;
    });
    if (ceList) {
        ceList.addEventListener('click', event => {
            const sortHeader = event.target.closest('th[data-ce-sort]');
            if (sortHeader) {
                sortCETable(sortHeader.dataset.ceSort);
                return;
            }
            const row = event.target.closest('tr[data-ce-id]');
            if (row) openCEDetail(row.dataset.ceId);
        });
    }
    if (ceSearchInput) {
        ceSearchInput.addEventListener('input', () => {
            if (searchTimer) clearTimeout(searchTimer);
            searchTimer = setTimeout(() => {
                ceFilters.search = ceSearchInput.value.trim();
                applyCEFilters();
            }, 150);
        });
    }
    if (ceResetBtn) {
        ceResetBtn.addEventListener('click', resetCEFilters);
    }
    if (ceDetailModal) {
        ceDetailModal.querySelector('.capture-modal-overlay')
            ?.addEventListener('click', closeCEDetail);
        const closeButton = document.getElementById('ce-detail-close');
        if (closeButton) closeButton.addEventListener('click', closeCEDetail);
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && ceDetailModal.classList.contains('open')) {
                closeCEDetail();
            }
        });
    }
    window.addEventListener('pagehide', saveCEState);
    document.addEventListener('mouseover', event => {
        const trigger = findLimitBreakdownTrigger(event.target);
        if (trigger && trigger !== limitBreakdownTrigger) {
            showLimitBreakdownTooltip(trigger);
        }
    });
    document.addEventListener('mouseout', event => {
        if (!limitBreakdownTrigger) return;
        const related = event.relatedTarget;
        if (related instanceof Node && limitBreakdownTrigger.contains(related)) return;
        hideLimitBreakdownTooltip();
    });
    window.addEventListener('scroll', hideLimitBreakdownTooltip, true);
    window.addEventListener('resize', hideLimitBreakdownTooltip);
    renderCategoryOptions();
}

window.ensureCeCodexLoaded = ensureCeCodexLoaded;
window.refreshCeCodexAfterGameServerChange = refreshCeCodexAfterGameServerChange;

bindCEEvents();
