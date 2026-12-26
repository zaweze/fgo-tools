import { BOND_CE_TRAIT_MAP, traitNameMap } from './modules/constants.js';
import { filterServantsByCriteria, servantComparator, getAllServantTraits, getTraitDisplayName, getTraitTooltipHTML, getValidCostumes, getBondMarkTarget } from './modules/utils.js';
import { bondDisplay } from './modules/bondDisplay.js';
import { cacheBondCETraits, getTraitCEChoices } from './modules/bondMath.js';
import { markServantBond, unmarkServantBond, confirmThenRun, openBondLevel } from './modules/friendshipApi.js';
import { calculateCoinPlanning, calculateShopCoinSuggestion, calculateAfterLevel120, getFullBuildCoinCost } from './modules/servantCoinPlanning.js';

// 全局变量
export let allServants = [];
window.allServants = allServants;
let currentGameServer = 'CN';
window.currentGameServer = currentGameServer;
let appDataReady = false;
let serverSwitchToken = 0;
let eventsLoadToken = 0;
let catalogLoadToken = 0;
let servantCoinPlanningData = null;
let servantCoinPlanningLoadToken = 0;
let servantCoinPlanningPriority = 'append';
let servantCoinPlanningAppendTarget = 5;
let servantCoinPlanningLevelTarget = 120;
let servantCoinPlanningAssumeMaxBond = true;
let servantCoinPlanningApplyCodexFilter = true;
let servantCoinPlanningAppendApplyCodexSort = true;
let servantCoinAdviceTab = 'shop';
const APP_STATE_KEY = 'fgo-tools.codexState.v1';
let appStateRestoring = false;

function loadPersistedAppState() {
    try {
        const raw = localStorage.getItem(APP_STATE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (err) {
        return null;
    }
}

function savePersistedAppState() {
    if (appStateRestoring) return;
    try {
        const state = {
            filters: {},
            sortColumn: currentSortColumn,
            sortDirection: currentSortDirection,
            bondOnly: !!document.getElementById('filter-bond-only')?.checked
        };
        Object.entries(filters).forEach(([key, value]) => {
            if (key === 'search') state.filters.search = String(value || '');
            else state.filters[key] = [...value];
        });
        localStorage.setItem(APP_STATE_KEY, JSON.stringify(state));
    } catch (err) {
        // localStorage 不可用时不影响页面功能
    }
}

function restorePersistedAppState() {
    const state = loadPersistedAppState();
    if (!state || typeof state !== 'object') return false;
    appStateRestoring = true;
    try {
        if (state.filters && typeof state.filters === 'object') {
            Object.keys(filters).forEach(key => {
                if (key === 'search') {
                    filters.search = typeof state.filters.search === 'string' ? state.filters.search : '';
                    return;
                }
                if (!Array.isArray(state.filters[key])) return;
                filters[key].clear();
                state.filters[key].forEach(value => {
                    if (value !== null && value !== undefined) filters[key].add(String(value));
                });
            });
        }
        if (state.sortColumn === null || typeof state.sortColumn === 'string') currentSortColumn = state.sortColumn;
        if (state.sortDirection === 'asc' || state.sortDirection === 'desc') currentSortDirection = state.sortDirection;
        const bondOnlyCheckbox = document.getElementById('filter-bond-only');
        if (bondOnlyCheckbox && typeof state.bondOnly === 'boolean') bondOnlyCheckbox.checked = state.bondOnly;
        if (servantSearchInput && typeof filters.search === 'string') servantSearchInput.value = filters.search;
        return true;
    } finally {
        appStateRestoring = false;
    }
}

function serverQuery(server = currentGameServer) {
    return `?server=${encodeURIComponent(server)}`;
}

function prepareServantList(servants) {
    return servants.map(servant => {
        const extractedTraits = getAllServantTraits(servant);
        servant._cachedTraits = extractedTraits.traits;
        servant._cachedTraitSources = extractedTraits.traitSources;
        servant._searchString = `${servant.id}|${servant.collectionNo}|${servant.name}`.toLowerCase();
        return servant;
    });
}

let filteredServants = [];
let currentPage = 1;
const itemsPerPage = 50;
let startPage = 1;
let traitsMap = new Map(); // 存储所有特性

// 牵绊礼装特性映射表已移至 modules/constants.js

// 排序相关变量
let currentSortColumn = null;
let currentSortDirection = 'asc'; // 'asc' 或 'desc'

// 排序相关逻辑已移至 modules/utils.js

// 特性名称映射表已移至 modules/constants.js

// 筛选条件
const filters = {
    classes: new Set(),
    rarities: new Set(),
    genders: new Set(),
    chaoticAlignments: new Set(), // 秩序/混沌/中立阵营
    otherAlignments: new Set(),   // 其他阵营属性
    attributes: new Set(),        // 副属性
    otherTraits: new Set(),       // 其他特性
    bondCe: new Set(),            // 牵绊礼装特性
    owned: new Set(),             // 拥有状态
    friendshipUpgrade: new Set(), // 牵绊是否可升级
    search: ''                    // 搜索关键词
};
window.filters = filters;

// 特性相关工具函数已移至 modules/utils.js

// DOM 元素
const classFiltersContainer = document.getElementById('class-filters');
const rarityFiltersContainer = document.getElementById('rarity-filters');
const genderFiltersContainer = document.getElementById('gender-filters');
const chaoticAlignmentsFiltersContainer = document.getElementById('chaotic-alignments-filters');
const otherAlignmentsFiltersContainer = document.getElementById('other-alignments-filters');
const attributesFiltersContainer = document.getElementById('attributes-filters');
const otherTraitsFiltersContainer = document.getElementById('other-traits-filters');
const bondCeFiltersContainer = document.getElementById('bond-ce-filters');
const ownedFiltersContainer = document.getElementById('owned-filters');
const friendshipUpgradeFiltersContainer = document.getElementById('friendship-upgrade-filters');
const resetFiltersBtn = document.getElementById('reset-filters');
const filterSummary = document.getElementById('filter-summary');
const servantSearchInput = document.getElementById('servant-search');

// 暴露函数到全局作用域供 HTML 中的 onclick 等事件调用
window.sortTable = sortTable;
window.showPage = showPage;

// 页面加载完成后初始化
function initApp() {
    // 加载从者数据和用户数据
    Promise.all([
        fetch(`/api/servants${serverQuery(currentGameServer)}`).then(response => response.json()),
        fetch('/api/user').then(response => (response.ok ? response.json() : null)).catch(err => {
            console.warn('加载用户数据失败:', err.message);
            return null; // 返回 null 表示用户数据加载失败
        })
    ])
        .then(([servants, user]) => {
            if (servants && Array.isArray(servants)) {
                // 预计算和缓存数据，提升筛选和搜索性能
                allServants = prepareServantList(servants);
                window.allServants = allServants;
                filteredServants = [...allServants]; // 初始时显示所有从者

                const restoredAppState = restorePersistedAppState();

                // 没有持久化状态时使用默认排序：按 No.倒序
                if (!restoredAppState) {
                    currentSortColumn = 'no';
                    currentSortDirection = 'desc';
                }

                collectTraits(); // 收集所有特性
                populateFilters(); // 填充筛选选项
                bindFilterEvents(); // 绑定筛选事件
                bindSelectAllEvents(); // 绑定全选/反选事件
                bindFilterSectionEvents(); // 绑定筛选分组折叠展开事件

                // 没有持久化状态时使用默认筛选：选中"拥有"选项
                if (!restoredAppState) {
                    filters.owned.add('owned');
                }
                restoreFilterSelectionUI();

                // 应用筛选
                applyFilters();

                // 自动缓存牵绊礼装特性条件的每一项
                if (typeof cacheBondCETraits === 'function') {
                    cacheBondCETraits(allServants);
                }

                // 如果有用户数据，存储到全局变量供后续使用
                if (user) {
                    window.masterUser = user;
                    if (typeof window.updateMasterLevelDisplay === 'function') {
                        window.updateMasterLevelDisplay();
                    }
                }

                appDataReady = true;
                updateServerSwitchButtons();

                // 加载礼装目录与活动后，再恢复规划器的持久化状态
                Promise.all([
                    loadBondCECatalog(currentGameServer),
                    loadCurrentEvents(currentGameServer)
                ]).then(() => {
                    if (typeof window.restorePlannerPersistedState === 'function') {
                        window.restorePlannerPersistedState();
                    }
                });
            } else {
                const errorMsg = (servants && servants.error) ? servants.error : '返回的从者数据格式不正确';
                throw new Error(errorMsg);
            }
        })
        .catch(error => {
            console.error('加载从者数据时出错:', error);
            const errorMessage = document.getElementById('error-message');
            errorMessage.innerHTML = `
                    <p>无法加载从者数据</p>
                    <p>错误详情：${error.message}</p>
                `;
        });

    // 绑定重置按钮事件
    if (resetFiltersBtn) {
        resetFiltersBtn.addEventListener('click', resetFilters);
    }

    // 绑定主标签页切换
    document.querySelectorAll('.page-tab').forEach(tab => {
        tab.addEventListener('click', () => switchMainPage(tab.dataset.page));
    });
    const servantCoinPanel = document.getElementById('servant-coin-panel');
    if (servantCoinPanel) {
        servantCoinPanel.addEventListener('change', (event) => {
            if (event.target && event.target.id === 'coin-planning-assume-max-bond') {
                servantCoinPlanningAssumeMaxBond = event.target.checked;
                renderServantCoinPlanning();
            } else if (event.target && event.target.name === 'coin-planning-priority') {
                servantCoinPlanningPriority = event.target.value === 'level' ? 'level' : 'append';
                renderServantCoinPlanning();
            } else if (event.target && event.target.id === 'coin-planning-target') {
                const target = Number(event.target.value);
                if (servantCoinPlanningPriority === 'level') {
                    servantCoinPlanningLevelTarget = target;
                } else {
                    servantCoinPlanningAppendTarget = target;
                }
                renderServantCoinPlanning();
            } else if (event.target && event.target.id === 'coin-planning-apply-filter') {
                servantCoinPlanningApplyCodexFilter = event.target.checked;
                renderServantCoinPlanning();
            } else if (event.target && event.target.id === 'coin-planning-append-apply-sort') {
                servantCoinPlanningAppendApplyCodexSort = event.target.checked;
                renderServantCoinPlanning();
            }
        });
        servantCoinPanel.addEventListener('click', (event) => {
            const tab = event.target && event.target.closest
                ? event.target.closest('.coin-advice-tab')
                : null;
            if (tab) setServantCoinAdviceTab(tab.dataset.adviceTab);
        });
    }
    syncPageTabsStickyOffset();
    syncEventsDockTop();
    window.addEventListener('resize', syncPageTabsStickyOffset);
    window.addEventListener('resize', syncEventsDockTop);

    initServerSwitches();

    // 新增：为从者列表容器绑定“标记升满”与“撤销”的事件委托
    const servantListContainer = document.getElementById('servant-list');
    if (servantListContainer && !servantListContainer._isEventBound) {
        servantListContainer._isEventBound = true;
        servantListContainer.addEventListener('click', async (e) => {
            const target = e.target;

            if (target.classList.contains('open-bond-btn')) {
                target.disabled = true;
                try {
                    await openBondLevel(currentGameServer, target.dataset.svtId, Number(target.dataset.rank));
                    await refreshServantsData();
                } catch (err) {
                    target.disabled = false;
                    alert(err.message);
                }
                return;
            }

            // 1. 响应“标记升满”点击交互（两段式确认协议见 modules/friendshipApi.js）
            if (target.classList.contains('mark-upgrade-btn')) {
                try {
                    await confirmThenRun(target, {
                        idleText: '标记升满',
                        confirmText: '确认升满？',
                        run: async () => {
                            target.disabled = true;
                            target.textContent = '⏱️ 处理中...';
                            await markServantBond(
                                target.dataset.svtId,
                                Number(target.dataset.nextRank),
                                Number(target.dataset.nextExp)
                            );
                            await refreshServantsData();
                        }
                    });
                } catch (err) {
                    console.error('标记失败:', err);
                    alert('标记失败: ' + err.message);
                    target.disabled = false;
                    target.classList.remove('pending-confirm');
                    target.textContent = '标记升满';
                }
            }

            // 2. 响应“撤销”点击交互
            if (target.classList.contains('cancel-mark-btn')) {
                target.disabled = true;
                target.textContent = '⏱️ 撤销中...';

                try {
                    await unmarkServantBond(target.dataset.svtId);
                    await refreshServantsData();
                } catch (err) {
                    console.error('撤销失败:', err);
                    alert('撤销失败: ' + err.message);
                    target.disabled = false;
                    target.textContent = '撤销';
                }
            }
        });
    }

    // 绑定边栏勾选事件
    const filterBondOnlyCheckbox = document.getElementById('filter-bond-only');
    if (filterBondOnlyCheckbox) {
        filterBondOnlyCheckbox.addEventListener('change', () => {
            refreshEventVisibility();
            savePersistedAppState();
        });
    }

    // 右侧活动停靠栏：默认向右折叠，鼠标移上手柄/面板时展开，离开后合上
    const eventsDock = document.getElementById('events-dock');
    const eventsDockToggle = document.getElementById('events-dock-toggle');
    if (eventsDock && eventsDockToggle) {
        const setEventsDockOpen = (open) => {
            eventsDock.dataset.open = String(open);
            eventsDockToggle.setAttribute('aria-expanded', String(open));
        };
        let closeTimer = null;
        const openEventsDock = () => {
            if (closeTimer) {
                clearTimeout(closeTimer);
                closeTimer = null;
            }
            setEventsDockOpen(true);
        };
        const closeEventsDock = () => {
            if (closeTimer) clearTimeout(closeTimer);
            // 留一点延迟，鼠标从手柄移向刚展开的面板时不会闪烁
            closeTimer = setTimeout(() => {
                closeTimer = null;
                // 指针已落入刚滑出的面板时保持展开
                if (eventsDock.matches(':hover')) return;
                setEventsDockOpen(false);
            }, 250);
        };
        eventsDock.addEventListener('mouseenter', openEventsDock);
        eventsDock.addEventListener('mouseleave', closeEventsDock);
    }

    window.addEventListener('pagehide', savePersistedAppState);
}

function updateServerSwitchButtons() {
    document.querySelectorAll('.server-switch .server-tab').forEach(button => {
        button.classList.toggle('active', button.dataset.server === currentGameServer);
        button.disabled = !appDataReady;
    });
}

function initServerSwitches() {
    document.querySelectorAll('.server-switch').forEach(container => {
        if (container._serverSwitchBound) return;
        container._serverSwitchBound = true;
        container.querySelectorAll('.server-tab').forEach(button => {
            button.addEventListener('click', () => {
                switchGameServer(button.dataset.server);
            });
        });
    });
    updateServerSwitchButtons();
}

const FILTER_CONTAINER_KEYS = {
    'class-filters': 'classes',
    'rarity-filters': 'rarities',
    'gender-filters': 'genders',
    'chaotic-alignments-filters': 'chaoticAlignments',
    'other-alignments-filters': 'otherAlignments',
    'attributes-filters': 'attributes',
    'other-traits-filters': 'otherTraits',
    'bond-ce-filters': 'bondCe',
    'owned-filters': 'owned',
    'friendship-upgrade-filters': 'friendshipUpgrade'
};

function restoreFilterSelectionUI() {
    document.querySelectorAll('.filter-options').forEach(container => {
        const key = FILTER_CONTAINER_KEYS[container.id];
        if (!key || !filters[key]) return;
        container.querySelectorAll('.filter-option').forEach(option => {
            option.classList.toggle('selected', filters[key].has(option.dataset.value));
        });
    });
}

// 图鉴「牵绊礼装特性」筛选项随当前服务器礼装目录更新（日服新增中立/剑阶/杀阶/狂阶等）
function syncBondCEFilterOptions() {
    const container = document.getElementById('bond-ce-filters');
    if (!container) return;
    const actions = container.querySelector('.filter-actions-inline');
    const choices = getTraitCEChoices();
    const available = new Set(choices.map(choice => choice.key));
    for (const selectedKey of [...filters.bondCe]) {
        if (!available.has(selectedKey)) filters.bondCe.delete(selectedKey);
    }
    container.innerHTML = '';
    if (actions) container.appendChild(actions);
    choices.forEach(choice => {
        const option = document.createElement('div');
        option.className = 'filter-option';
        option.dataset.value = choice.key;
        option.textContent = choice.name;
        if (filters.bondCe.has(choice.key)) option.classList.add('selected');
        container.appendChild(option);
    });
    bindFilterEventsForContainer(container, 'bondCe');
}

async function switchGameServer(requestedServer) {
    const nextServer = requestedServer === 'JP' ? 'JP' : 'CN';
    if (!appDataReady || nextServer === currentGameServer) return;
    const previousServer = currentGameServer;
    currentGameServer = nextServer;
    window.currentGameServer = nextServer;
    updateServerSwitchButtons();
    const token = ++serverSwitchToken;
    try {
        const response = await fetch(`/api/servants${serverQuery(nextServer)}`, {cache: 'no-cache'});
        if (!response.ok) {
            const errorBody = await response.json().catch(() => ({}));
            throw new Error(errorBody.error || `HTTP ${response.status}`);
        }
        const servants = await response.json();
        if (token !== serverSwitchToken) return;
        if (!Array.isArray(servants)) throw new Error('返回的从者数据格式不正确');

        allServants = prepareServantList(servants);
        window.allServants = allServants;
        filteredServants = [...allServants];
        collectTraits();
        populateFilters();
        bindFilterEventsForContainer(classFiltersContainer, 'classes');
        bindFilterEventsForContainer(otherTraitsFiltersContainer, 'otherTraits');
        restoreFilterSelectionUI();
        cacheBondCETraits(allServants);
        applyFilters();

        await Promise.all([
            loadBondCECatalog(nextServer),
            loadCurrentEvents(nextServer)
        ]);
        if (token !== serverSwitchToken) return;
        if (typeof window.refreshPlannerAfterGameServerChange === 'function') {
            window.refreshPlannerAfterGameServerChange();
        }
        if (document.getElementById('personal-data-panel')?.classList.contains('active')) {
            loadServantCoinPlanning();
        }
    } catch (err) {
        if (token !== serverSwitchToken) return;
        console.error('切换服务器数据失败:', err);
        currentGameServer = previousServer;
        window.currentGameServer = previousServer;
        updateServerSwitchButtons();
        alert(`切换服务器数据失败：${err.message}`);
    }
}

// 加载完整羁绊礼装目录（助战礼装池使用，失败时保留内置回退池）
function loadBondCECatalog(server = currentGameServer) {
    const token = ++catalogLoadToken;
    return fetch(`/api/bond-ces${serverQuery(server)}`)
        .then(res => res.ok ? res.json() : null)
        .then(catalog => {
            if (token !== catalogLoadToken || currentGameServer !== server) return;
            if (catalog && Array.isArray(catalog.types)) {
                window.bondCECatalog = catalog;
                cacheBondCETraits(allServants);
                syncBondCEFilterOptions();
                if (typeof window.initPlannerTraitCEOptions === 'function') {
                    window.initPlannerTraitCEOptions();
                }
            }
        })
        .catch(() => {
            // 目录尚未生成时使用页面内置礼装池
        });
}

// 异步获取当前进行的活动并渲染到左侧边栏并加载加成从者
// 异步获取当前进行的活动并渲染到左侧边栏并加载加成从者
function loadCurrentEvents(server = currentGameServer) {
    const eventsList = document.getElementById('events-list');
    if (!eventsList) return;
    const token = ++eventsLoadToken;

    // 显示整体加载中状态
    eventsList.innerHTML = '<div class="no-events">⏱️ 正在加载活动及加成...</div>';

    return fetch(`/api/current-events${serverQuery(server)}`)
        .then(res => res.json())
        .then(events => {
            if (token !== eventsLoadToken || currentGameServer !== server) return;
            if (events && events.length > 0) {
                // 从者 id → 从者：活动加成名单解析时复用，避免对全表反复 find
                const servantById = new Map(allServants.map(servant => [String(servant.id), servant]));
                const now = Math.floor(Date.now() / 1000);
                const allowedTypes = ['eventQuest', 'warBoard', 'questCampaign', 'combineCampaign'];

                // 在前端对活动类型进行过滤，并规避常驻永久项目
                const filteredEvents = events.filter(event => {
                    if (!allowedTypes.includes(event.type)) {
                        return false;
                    }

                    let start = event.startedAt;
                    let end = event.endedAt;

                    // 规避常驻/永久活动
                    const oneYearInSeconds = 365 * 24 * 60 * 60;
                    const tenDaysInSeconds = 10 * 24 * 60 * 60;
                    const neverEndTime = 2145888000;

                    if (end >= neverEndTime || (end - start) > oneYearInSeconds) {
                        end = start + tenDaysInSeconds;
                        event.isPermanent = true;
                        event.virtualEndedAt = end;
                    } else {
                        event.isPermanent = false;
                        event.virtualEndedAt = end;
                    }

                    const filterRange = 10 * 24 * 60 * 60;
                    return start <= now + filterRange && event.virtualEndedAt >= now - filterRange;
                });

                // 多级排序：一级排序（状态，进行中(1) > 已结束(2) > 待开始(3)）；二级排序（开始时间升序）；三级排序（结束时间升序）
                const getStatusPriority = (e) => {
                    if (e.isPermanent) return 1; // 进行中
                    if (now < e.startedAt) return 3; // 待开始
                    if (now > e.endedAt) return 2; // 已结束
                    return 1; // 进行中
                };

                filteredEvents.sort((a, b) => {
                    const priorityA = getStatusPriority(a);
                    const priorityB = getStatusPriority(b);
                    if (priorityA !== priorityB) {
                        return priorityA - priorityB;
                    }
                    if (a.startedAt !== b.startedAt) {
                        return a.startedAt - b.startedAt;
                    }
                    return a.endedAt - b.endedAt;
                });

                if (filteredEvents.length > 0) {
                    // 并发获取所有过滤出活动的详细加成信息
                    const fetchPromises = filteredEvents.map(event => {
                        return fetch(`/api/event-detail/${event.id}${serverQuery(server)}`)
                            .then(res => {
                                if (!res.ok) throw new Error('API request failed');
                                return res.json();
                            })
                            .then(detail => {
                                // 解析该活动的加成详情，并将解析结果挂载在 event 对象上
                                event.campaigns = detail.campaigns || [];
                                // 全队型 provider 加成（如玛修在部分活动的 +5%）由 event-detail 返回，
                                // 必须随事件对象带入 window.currentEvents，供 planner 与结算逻辑使用。
                                event.partyBonus = Array.isArray(detail.partyBonus) ? detail.partyBonus : [];
                                const parsedResult = parseEventDetail(event, detail, servantById);
                                event.isBond = parsedResult.isBond;
                                event.bonusHtml = parsedResult.html;
                            })
                            .catch(err => {
                                console.warn(`获取活动 ${event.id} 加成失败:`, err);
                                // 失败时退化为无加成信息
                                event.isBond = (event.type === 'eventQuest' || event.type === 'warBoard');
                                event.bonusHtml = '<div class="bonus-error">加载加成失败</div>';
                            });
                    });

                    // 等待所有详情请求均完成后一次性进行渲染
                    return Promise.all(fetchPromises).then(() => {
                        if (token !== eventsLoadToken || currentGameServer !== server) return;
                        eventsList.innerHTML = '';

                        // 插入“暂无符合条件活动”的提示节点，初始隐藏
                        const noFilteredMsg = document.createElement('div');
                        noFilteredMsg.id = 'no-filtered-events-msg';
                        noFilteredMsg.className = 'no-events';
                        noFilteredMsg.style.display = 'none';
                        noFilteredMsg.textContent = '当前无符合条件的活动';
                        eventsList.appendChild(noFilteredMsg);

                        filteredEvents.forEach(event => {
                            const item = document.createElement('div');
                            
                            // 计算活动状态
                            let statusText = '';
                            let statusClass = '';
                            let itemExtraClass = '';
                            if (event.isPermanent) {
                                statusText = '进行中';
                                statusClass = 'event-status-active';
                            } else {
                                if (now < event.startedAt) {
                                    statusText = '待开始';
                                    statusClass = 'event-status-upcoming';
                                } else if (now > event.endedAt) {
                                    statusText = '已结束';
                                    statusClass = 'event-status-ended';
                                    itemExtraClass = 'event-item-ended';
                                } else {
                                    statusText = '进行中';
                                    statusClass = 'event-status-active';
                                }
                            }

                            item.className = `event-item ${itemExtraClass}`;
                            item.dataset.isBond = event.isBond ? "true" : "false";

                            // 格式化起止时间
                            const formatTime = (ts) => {
                                const date = new Date(ts * 1000);
                                return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
                            };

                            const endTimeText = event.isPermanent ? '常驻' : formatTime(event.endedAt);

                            // 活动类别标签
                            let typeText = '活动';
                            let typeClass = 'event-tag-default';
                            if (event.type === 'questCampaign' || event.type === 'combineCampaign') {
                                typeText = '加成';
                                typeClass = 'event-tag-campaign';
                            } else if (event.type === 'eventQuest' || event.type === 'warBoard') {
                                typeText = '限时';
                                typeClass = 'event-tag-quest';
                            }

                            item.innerHTML = `
                                <div class="event-item-header">
                                    <span class="event-tag ${typeClass}">${typeText}</span>
                                    <span class="event-status ${statusClass}">${statusText}</span>
                                    <span class="event-title">${event.name}</span>
                                </div>
                                <div class="event-time">${formatTime(event.startedAt)} - ${endTimeText}</div>
                                <div class="event-bonuses">
                                    ${event.bonusHtml}
                                </div>
                            `;
                            eventsList.appendChild(item);
                        });

                        // 渲染完毕后应用可见性过滤
                        refreshEventVisibility();
                        window.currentEvents = filteredEvents;
                        if (typeof window.initPlannerEventsUI === 'function') {
                            window.initPlannerEventsUI();
                        }
                    });
                } else {
                    eventsList.innerHTML = '<div class="no-events">当前暂无进行中的活动</div>';
                    window.currentEvents = [];
                    if (typeof window.initPlannerEventsUI === 'function') window.initPlannerEventsUI();
                }
            } else {
                eventsList.innerHTML = '<div class="no-events">当前暂无进行中的活动</div>';
                window.currentEvents = [];
                if (typeof window.initPlannerEventsUI === 'function') window.initPlannerEventsUI();
            }
        })
        .catch(err => {
            if (token !== eventsLoadToken || currentGameServer !== server) return;
            console.error('获取活动数据失败:', err);
            eventsList.innerHTML = '<div class="no-events">加载活动数据失败</div>';
        });
}

// 辅助函数：解析活动详细数据并组装加成与排除关卡 HTML
function parseEventDetail(event, detail, servantById) {
    const bonuses = [];
    let isBondBonus = false;

    // 1. 从 campaigns 字段解析
    if (detail.campaigns && detail.campaigns.length > 0) {
        detail.campaigns.forEach(camp => {
            if (camp.targetIds && camp.targetIds.length > 0) {
                // 过滤出在此配置中真正属于从者的 ID
                const names = [];
                camp.targetIds.forEach(id => {
                    const svt = servantById.get(String(id));
                    if (svt) {
                        names.push(svt.name);
                    }
                });

                // 如果该 campaign 没有匹配到任何有效从者，说明是关卡或道具，直接跳过
                if (names.length === 0) {
                    return;
                }

                let typeName = '';
                if (camp.target === 'questFriendship') {
                    typeName = '羁绊';
                    isBondBonus = true; // 确定包含有效的羁绊加成属性
                } else if (camp.target === 'friendship') {
                    typeName = '羁绊';
                    isBondBonus = true;
                } else if (camp.target === 'atk' || camp.target === 'attack') {
                    typeName = '攻击力';
                } else if (camp.target === 'exp') {
                    typeName = '经验';
                } else {
                    typeName = camp.target || '加成';
                }

                let valStr = '';
                if (camp.value) {
                    if (camp.calcType === 'multiplication' && camp.value > 100) {
                        valStr = `+${Math.round((camp.value / 10) - 100)}%`;
                    } else {
                        valStr = `+${camp.value}%`;
                    }
                }

                bonuses.push({
                    type: typeName,
                    val: valStr,
                    servants: names
                });
            }
        });
    }

    // 2. 从 svts 字段解析限时加入从者
    if (detail.svts && detail.svts.length > 0) {
        const joinSvts = detail.svts.filter(s => s.type === 'join').map(s => {
            const svt = servantById.get(String(s.svtId));
            return svt ? svt.name : `从者 ${s.svtId}`;
        });
        if (joinSvts.length > 0) {
            bonuses.push({
                type: '限时加入',
                val: '',
                servants: joinSvts
            });
        }
    }

    // 3. 全队型 provider 加成（例如玛修在部分活动的全队 +5%）
    if (Array.isArray(detail.partyBonus) && detail.partyBonus.length > 0) {
        const partyPercentBySvt = new Map();
        for (const item of detail.partyBonus) {
            if (!item || item.svtId === undefined) continue;
            const id = String(item.svtId);
            if (!servantById.has(id)) continue;
            partyPercentBySvt.set(id, (partyPercentBySvt.get(id) || 0) + (Number(item.value) || 0));
        }
        for (const [id, value] of partyPercentBySvt) {
            bonuses.push({
                type: '全队羁绊',
                val: `+${value}%`,
                servants: [servantById.get(id).name]
            });
            isBondBonus = true;
        }
    }

    // 4. 处理排除关卡
    let exceptedQuestsHtml = '';
    if (detail.exceptedQuestNames && Object.keys(detail.exceptedQuestNames).length > 0) {
        const qNames = Object.values(detail.exceptedQuestNames);
        let qNamesText = '';
        if (qNames.length > 3) {
            qNamesText = qNames.slice(0, 2).join('、') + ` 等${qNames.length}个关卡`;
        } else {
            qNamesText = qNames.join('、');
        }
        exceptedQuestsHtml = `
            <div class="excepted-quests" title="${qNames.join('、')}" style="font-size: 10px; color: #868e96; margin-top: 4px; border-top: 1px dotted #dee2e6; padding-top: 4px; cursor: help; word-break: break-all; white-space: normal;">
                ⚠️ 排除: ${qNamesText}
            </div>
        `;
    }

    let finalHtml = '';
    if (bonuses.length === 0) {
        finalHtml = '<div class="bonus-none">无从者加成信息</div>' + exceptedQuestsHtml;
    } else {
        bonuses.forEach(b => {
            const sList = b.servants;
            let namesText = '';
            if (sList.length > 5) {
                namesText = sList.slice(0, 4).join('、') + ` 等${sList.length}名从者`;
            } else {
                namesText = sList.join('、');
            }

            finalHtml += `
                <div class="bonus-row">
                    <span class="bonus-tag">${b.type}${b.val ? ' ' + b.val : ''}</span>
                    <span class="bonus-names" title="${sList.join('、')}">${namesText}</span>
                </div>
            `;
        });
        finalHtml += exceptedQuestsHtml;
    }

    // 只有确实存在羁绊加成时才将其归为羁绊加成活动
    const isBond = isBondBonus;

    return {
        isBond: isBond,
        html: finalHtml
    };
}

// 控制活动卡片可见性刷新
function refreshEventVisibility() {
    const filterBondOnly = document.getElementById('filter-bond-only')?.checked || false;
    const items = document.querySelectorAll('#events-list .event-item');
    let visibleCount = 0;
    
    items.forEach(item => {
        const isBond = item.dataset.isBond === 'true';
        if (filterBondOnly && !isBond) {
            item.style.display = 'none';
        } else {
            item.style.display = 'block';
            visibleCount++;
        }
    });
    
    const noFilteredMsg = document.getElementById('no-filtered-events-msg');
    if (noFilteredMsg) {
        noFilteredMsg.style.display = (items.length > 0 && visibleCount === 0) ? 'block' : 'none';
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}

// 新增：重载并重新对齐从者数据以进行表格与加成状态重绘
async function refreshServantsData(keepPage = true) {
    try {
        const response = await fetch(`/api/servants${serverQuery(currentGameServer)}`, {cache: 'no-cache'});
        const servants = await response.json();
        if (servants && Array.isArray(servants)) {
            allServants = prepareServantList(servants);
            window.allServants = allServants;
            filteredServants = [...allServants];
            
            if (typeof cacheBondCETraits === 'function') {
                cacheBondCETraits(allServants);
            }
            applyFilters(keepPage);
            window.refreshPlannerBonds?.();
            if (document.getElementById('personal-data-panel')?.classList.contains('active')) {
                loadServantCoinPlanning();
            }
        }
    } catch (err) {
        console.error('重载从者池数据出错:', err);
        alert('无法加载最新数据，请手动刷新页面');
    }
}

// 收集所有特性
function collectTraits() {
    traitsMap.clear();

    allServants.forEach(servant => {
        // 使用预缓存的特性
        const traits = servant._cachedTraits || getAllServantTraits(servant).traits;

        // 统计每个特性的数量
        traits.forEach(traitName => {
            if (traitsMap.has(traitName)) {
                traitsMap.set(traitName, traitsMap.get(traitName) + 1);
            } else {
                traitsMap.set(traitName, 1);
            }
        });
    });
}

// 填充筛选选项
function populateFilters() {
    // 填充职阶筛选选项（按指定顺序排序，其余职阶合并为Beast）
    const classOrder = [
        'saber', 'archer', 'lancer', 'rider', 'caster',
        'assassin', 'berserker', 'shielder', 'ruler', 'avenger',
        'moonCancer', 'alterEgo', 'foreigner', 'pretender'
    ];

    // 获取所有职阶
    const allClasses = [...new Set(allServants.map(s => s.className))];

    // 分离指定职阶和其他职阶
    const orderedClasses = classOrder.filter(cls => allClasses.includes(cls));
    const otherClasses = allClasses.filter(cls => !classOrder.includes(cls));

    // 保存已有的按钮元素
    const classActions = classFiltersContainer.querySelector('.filter-actions-inline');
    classFiltersContainer.innerHTML = '';
    if (classActions) {
        classFiltersContainer.appendChild(classActions);
    }

    // 添加指定顺序的职阶
    const classFragment = document.createDocumentFragment();
    orderedClasses.forEach(cls => {
        const option = document.createElement('div');
        option.className = 'filter-option';
        option.dataset.value = cls;
        // 将职阶名首字母大写
        option.textContent = cls.charAt(0).toUpperCase() + cls.slice(1);
        classFragment.appendChild(option);
    });

    // 如果有其他职阶，合并为Beast
    if (otherClasses.length > 0) {
        const option = document.createElement('div');
        option.className = 'filter-option';
        option.dataset.value = 'beast';
        option.textContent = 'Beast';
        classFragment.appendChild(option);
    }
    classFiltersContainer.appendChild(classFragment);

    // 填充其他特性筛选选项（排除性别和阵营属性以及以"class"开头的特性）
    const excludedTraits = [
        'genderMale', 'genderFemale', 'genderUnknown',
        'alignmentLawful', 'alignmentChaotic', 'alignmentNeutral',
        'alignmentGood', 'alignmentEvil', 'alignmentBalanced', 'alignmentMadness', 'alignmentSummer',
        'attributeSky', 'attributeEarth', 'attributeHuman', 'attributeStar', 'attributeBeast'
    ];

    const otherTraitsArray = Array.from(traitsMap.entries())
        .filter(([traitName]) => !excludedTraits.includes(traitName) && !traitName.startsWith('class') && traitNameMap.hasOwnProperty(traitName))
        .sort((a, b) => a[0].localeCompare(b[0]));

    // 保存已有的按钮元素
    const otherTraitsActions = otherTraitsFiltersContainer.querySelector('.filter-actions-inline');
    otherTraitsFiltersContainer.innerHTML = '';
    if (otherTraitsActions) {
        otherTraitsFiltersContainer.appendChild(otherTraitsActions);
    }
    const traitsFragment = document.createDocumentFragment();
    otherTraitsArray.forEach(([traitName, count]) => {
        const option = document.createElement('div');
        option.className = 'filter-option';
        option.dataset.value = traitName;
        // 使用映射表获取中文名称，优先完整匹配，否则尝试前缀匹配，如果都找不到则使用英文名称
        let chineseName = traitNameMap[traitName];
        if (!chineseName) {
            // 尝试前缀匹配（确保 traitName 是字符串）
            if (typeof traitName === 'string') {
                const prefixMatch = Object.keys(traitNameMap).find(key => traitName.startsWith(key));
                if (prefixMatch) {
                    chineseName = traitNameMap[prefixMatch];
                }
            }
            if (!chineseName) {
                chineseName = traitName; // 如果找不到匹配项，使用原始名称
            }
        }
        option.textContent = `${chineseName} (${count})`;
        traitsFragment.appendChild(option);
    });
    otherTraitsFiltersContainer.appendChild(traitsFragment);
}

// 绑定筛选事件
function bindFilterEvents() {
    // 职阶筛选（静态选项）
    bindFilterEventsForContainer(classFiltersContainer, 'classes');

    // 稀有度筛选
    rarityFiltersContainer.querySelectorAll('.filter-option').forEach(option => {
        option.addEventListener('click', function () {
            const value = this.dataset.value;
            if (filters.rarities.has(value)) {
                filters.rarities.delete(value);
                this.classList.remove('selected');
            } else {
                filters.rarities.add(value);
                this.classList.add('selected');
            }
            applyFilters();
        });
    });

    // 性别筛选
    genderFiltersContainer.querySelectorAll('.filter-option').forEach(option => {
        option.addEventListener('click', function () {
            const value = this.dataset.value;
            if (filters.genders.has(value)) {
                filters.genders.delete(value);
                this.classList.remove('selected');
            } else {
                filters.genders.add(value);
                this.classList.add('selected');
            }
            applyFilters();
        });
    });

    // 属性1筛选
    chaoticAlignmentsFiltersContainer.querySelectorAll('.filter-option').forEach(option => {
        option.addEventListener('click', function () {
            const value = this.dataset.value;
            if (filters.chaoticAlignments.has(value)) {
                filters.chaoticAlignments.delete(value);
                this.classList.remove('selected');
            } else {
                filters.chaoticAlignments.add(value);
                this.classList.add('selected');
            }
            applyFilters();
        });
    });

    // 属性2筛选
    otherAlignmentsFiltersContainer.querySelectorAll('.filter-option').forEach(option => {
        option.addEventListener('click', function () {
            const value = this.dataset.value;
            if (filters.otherAlignments.has(value)) {
                filters.otherAlignments.delete(value);
                this.classList.remove('selected');
            } else {
                filters.otherAlignments.add(value);
                this.classList.add('selected');
            }
            applyFilters();
        });
    });

    // 副属性筛选
    attributesFiltersContainer.querySelectorAll('.filter-option').forEach(option => {
        option.addEventListener('click', function () {
            const value = this.dataset.value;
            if (filters.attributes.has(value)) {
                filters.attributes.delete(value);
                this.classList.remove('selected');
            } else {
                filters.attributes.add(value);
                this.classList.add('selected');
            }
            applyFilters();
        });
    });

    // 其他特性筛选（静态选项）
    bindFilterEventsForContainer(otherTraitsFiltersContainer, 'otherTraits');

    // 牵绊礼装特性筛选（静态选项）
    bindFilterEventsForContainer(bondCeFiltersContainer, 'bondCe');

    // 拥有状态筛选（静态选项）
    bindFilterEventsForContainer(ownedFiltersContainer, 'owned');

    // 牵绊是否可升级筛选（静态选项）
    bindFilterEventsForContainer(friendshipUpgradeFiltersContainer, 'friendshipUpgrade');

    // 搜索筛选：输入防抖，避免每敲一个字符就重建整页表格
    let searchTimer = null;
    servantSearchInput.addEventListener('input', function () {
        const value = this.value.trim();
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            filters.search = value;
            applyFilters();
        }, 150);
    });
}

// 绑定筛选分组的折叠展开事件
function bindFilterSectionEvents() {
    // 获取所有筛选分组的标题
    const filterSectionHeaders = document.querySelectorAll('.filter-section h2');

    filterSectionHeaders.forEach(header => {
        header.addEventListener('click', function (e) {
            // 立即停止同名或冒泡事件，防止重复触发
            e.stopImmediatePropagation();
            
            // 如果点击的是提示框内部，不触发折叠
            if (e.target.closest('.filter-tooltip')) return;

            // 检查冷却时间，防止过于频繁的连击
            const now = Date.now();
            if (this._lastToggle && now - this._lastToggle < 200) return;
            this._lastToggle = now;

            const section = this.closest('.filter-section');
            if (section) {
                section.classList.toggle('collapsed');
            }
        });
    });
}

// 为特定容器绑定筛选事件
function bindFilterEventsForContainer(container, filterType) {
    container.querySelectorAll('.filter-option').forEach(option => {
        option.addEventListener('click', function () {
            const value = this.dataset.value;
            if (filters[filterType].has(value)) {
                filters[filterType].delete(value);
                this.classList.remove('selected');
            } else {
                filters[filterType].add(value);
                this.classList.add('selected');
            }
            applyFilters();
        });
    });
}

// 绑定全选/反选事件
function bindSelectAllEvents() {
    document.querySelectorAll('.select-all-btn').forEach(button => {
        button.addEventListener('click', function () {
            const filterType = this.dataset.filterType;
            const filterContainer = getFilterContainer(filterType);
            const options = filterContainer.querySelectorAll('.filter-option');

            // 选择所有选项
            options.forEach(option => {
                const value = option.dataset.value;
                if (!filters[filterType].has(value)) {
                    filters[filterType].add(value);
                    option.classList.add('selected');
                }
            });

            applyFilters();
        });
    });

    document.querySelectorAll('.invert-selection-btn').forEach(button => {
        button.addEventListener('click', function () {
            const filterType = this.dataset.filterType;
            const filterContainer = getFilterContainer(filterType);
            const options = filterContainer.querySelectorAll('.filter-option');

            // 反选所有选项
            options.forEach(option => {
                const value = option.dataset.value;
                if (filters[filterType].has(value)) {
                    filters[filterType].delete(value);
                    option.classList.remove('selected');
                } else {
                    filters[filterType].add(value);
                    option.classList.add('selected');
                }
            });

            applyFilters();
        });
    });

    document.querySelectorAll('.clear-selection-btn').forEach(button => {
        button.addEventListener('click', function () {
            const filterType = this.dataset.filterType;
            const filterContainer = getFilterContainer(filterType);
            const options = filterContainer.querySelectorAll('.filter-option');

            // 清除所有选项
            options.forEach(option => {
                const value = option.dataset.value;
                if (filters[filterType].has(value)) {
                    filters[filterType].delete(value);
                    option.classList.remove('selected');
                }
            });

            applyFilters();
        });
    });
}

// 根据筛选类型获取对应的容器元素
function getFilterContainer(filterType) {
    switch (filterType) {
        case 'classes':
            return classFiltersContainer;
        case 'rarities':
            return rarityFiltersContainer;
        case 'genders':
            return genderFiltersContainer;
        case 'chaoticAlignments':
            return chaoticAlignmentsFiltersContainer;
        case 'otherAlignments':
            return otherAlignmentsFiltersContainer;
        case 'attributes':
            return attributesFiltersContainer;
        case 'otherTraits':
            return otherTraitsFiltersContainer;
        case 'bondCe':
            return bondCeFiltersContainer;
        case 'owned':
            return ownedFiltersContainer;
        case 'friendshipUpgrade':
            return friendshipUpgradeFiltersContainer;
        default:
            return null;
    }
}

// filterServantsByCriteria 已移至 modules/utils.js

// 应用筛选条件
function applyFilters(keepPage = false) {
    // 根据筛选条件过滤从者
    filteredServants = filterServantsByCriteria(allServants, filters);

    // 更新筛选摘要
    updateFilterSummary();

    // 根据参数重置或保留页码
    if (!keepPage) {
        currentPage = 1;
    } else {
        const totalPages = Math.ceil(filteredServants.length / itemsPerPage);
        if (currentPage > totalPages) {
            currentPage = Math.max(1, totalPages);
        }
    }

    // 应用当前排序
    if (currentSortColumn) {
        // 重新排序
        filteredServants.sort((a, b) => {
            return servantComparator(a, b, currentSortColumn, currentSortDirection);
        });
    }

    showPage(currentPage);
    setupPagination();
    savePersistedAppState();
}

function sortTable(column) {
    // 如果点击的是同一个列，则切换排序方向，否则使用当前设置的方向
    if (currentSortColumn === column) {
        currentSortDirection = currentSortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        currentSortColumn = column;
        // 不重置为asc，而是保持当前设置的排序方向
        // currentSortDirection = 'asc';
    }

    // 根据列进行排序
    filteredServants.sort((a, b) => {
        return servantComparator(a, b, column, currentSortDirection);
    });

    // 更新排序指示器
    updateSortIndicators(column);

    // 重置到第一页并重新显示
    currentPage = 1;
    showPage(currentPage);
    setupPagination();
    savePersistedAppState();
}

// getValidCostumes 已移至 modules/utils.js

// 重置筛选条件
function resetFilters() {
    // 清空所有筛选条件
    filters.classes.clear();
    filters.rarities.clear();
    filters.genders.clear();
    filters.chaoticAlignments.clear();
    filters.otherAlignments.clear();
    filters.attributes.clear();
    filters.otherTraits.clear();
    filters.bondCe.clear();
    filters.owned.clear();
    filters.friendshipUpgrade.clear();
    filters.search = '';

    // 移除所有选中状态
    document.querySelectorAll('.filter-option.selected').forEach(option => {
        option.classList.remove('selected');
    });

    // 重置搜索框
    if (servantSearchInput) {
        servantSearchInput.value = '';
    }

    // 恢复初始状态：默认只显示已拥有，并按 No. 降序（与首次进入页面一致）
    filters.owned.add('owned');
    document.querySelector('#owned-filters .filter-option[data-value="owned"]')?.classList.add('selected');

    currentSortColumn = 'no';
    currentSortDirection = 'desc';

    const bondOnlyCheckbox = document.getElementById('filter-bond-only');
    if (bondOnlyCheckbox) {
        bondOnlyCheckbox.checked = false;
        refreshEventVisibility();
    }

    // applyFilters 内部会重新筛选、排序并刷新排序指示器，这里不再维护第二份排序逻辑
    applyFilters();
}

// 更新筛选摘要
function updateFilterSummary() {
    let summary = '当前显示: ';
    const conditions = [];

    if (filters.classes.size > 0) {
        const classList = Array.from(filters.classes).map(cls => {
            if (cls === 'beast') {
                return 'Beast';
            }
            // 将职阶名首字母大写
            return cls.charAt(0).toUpperCase() + cls.slice(1);
        }).join(', ');
        conditions.push(`职阶(${classList})`);
    }

    if (filters.rarities.size > 0) {
        const rarityList = Array.from(filters.rarities).map(r => r + '星').join(', ');
        conditions.push(`稀有度(${rarityList})`);
    }

    if (filters.genders.size > 0) {
        const genderMap = {
            'genderMale': '男性',
            'genderFemale': '女性',
            'genderUnknown': '其他'
        };
        const genderList = Array.from(filters.genders).map(g => genderMap[g] || g).join(', ');
        conditions.push(`性别(${genderList})`);
    }

    if (filters.chaoticAlignments.size > 0) {
        const alignmentMap = {
            'alignmentLawful': '秩序',
            'alignmentChaotic': '混沌',
            'alignmentNeutral': '中立'
        };
        const alignmentList = Array.from(filters.chaoticAlignments).map(a => alignmentMap[a] || a).join(', ');
        conditions.push(`属性1(${alignmentList})`);
    }

    if (filters.otherAlignments.size > 0) {
        const alignmentMap = {
            'alignmentGood': '善',
            'alignmentEvil': '恶',
            'alignmentBalanced': '中庸',
            'alignmentMadness': '狂',
            'alignmentSummer': '夏'
        };
        const alignmentList = Array.from(filters.otherAlignments).map(a => alignmentMap[a] || a).join(', ');
        conditions.push(`属性2(${alignmentList})`);
    }

    if (filters.attributes.size > 0) {
        const attributeMap = {
            'attributeSky': '天',
            'attributeEarth': '地',
            'attributeHuman': '人',
            'attributeStar': '星',
            'attributeBeast': '兽'
        };
        const attributeList = Array.from(filters.attributes).map(a => attributeMap[a] || a).join(', ');
        conditions.push(`副属性(${attributeList})`);
    }

    if (filters.otherTraits.size > 0) {
        const traitList = Array.from(filters.otherTraits).map(trait => {
            // 使用映射表获取中文名称，优先完整匹配，否则尝试前缀匹配，如果都找不到则使用英文名称
            let chineseName = traitNameMap[trait];
            if (!chineseName) {
                // 尝试前缀匹配
                const prefixMatch = Object.keys(traitNameMap).find(key => trait.startsWith(key));
                if (prefixMatch) {
                    chineseName = traitNameMap[prefixMatch];
                } else {
                    chineseName = trait; // 如果找不到匹配项，使用原始名称
                }
            }
            return chineseName;
        }).join(', ');
        conditions.push(`特性 (${traitList})`);
    }

    if (filters.bondCe.size > 0) {
        const bondCeList = Array.from(filters.bondCe).map(b => {
            const config = BOND_CE_TRAIT_MAP[b];
            return (typeof config === 'object' ? config.name : config) || b;
        }).join(' 且 ');
        conditions.push(`牵绊礼装特性 (${bondCeList})`);
    }

    if (filters.owned.size > 0) {
        const ownedMap = {
            'owned': '拥有',
            'not-owned': '未拥有'
        };
        const ownedList = Array.from(filters.owned).map(o => ownedMap[o] || o).join(', ');
        conditions.push(`拥有状态 (${ownedList})`);
    }

    if (filters.friendshipUpgrade.size > 0) {
        const upgradeMap = {
            'yes': '可升级',
            'no': '不可升级'
        };
        const upgradeList = Array.from(filters.friendshipUpgrade).map(u => upgradeMap[u] || u).join(', ');
        conditions.push(`牵绊升级 (${upgradeList})`);
    }

    // 搜索筛选
    if (filters.search) {
        conditions.push(`搜索(${filters.search})`);
    }

    if (conditions.length === 0) {
        summary += '全部从者';
    } else {
        summary += conditions.join(' 且 ');
    }

    summary += ` (共${filteredServants.length}个从者)`;
    filterSummary.textContent = summary;
}

// 技能单元格：上行 3 个主动技能等级（恒为 1~10，如 1/10/5），下行 5 个追加技能
// （需从者币解锁，未解锁显示 -，如 -/1/5/-/10）；数据来自 toplogin 的 profile 字段
function formatSkillLevel(value) {
    if (value == null) return '<span class="skill-slot skill-empty">-</span>';
    const level = Number(value);
    const cls = level === 10 ? 'skill-slot skill-value skill-max'
        : level === 9 ? 'skill-slot skill-value skill-high'
            : 'skill-slot skill-value';
    return `<span class="${cls}">${value}</span>`;
}

function buildSkillCellHTML(servant, isOwned) {
    if (!isOwned || !servant.profile) return '-';
    const {skills, appends} = servant.profile;
    const activeRow = Array.isArray(skills) && skills.every(v => v != null)
        ? skills.map(formatSkillLevel).join('/')
        : '-';
    const appendRow = Array.isArray(appends)
        ? appends.map(formatSkillLevel).join('/')
        : '-';
    return `<div class="skill-line skill-active" title="主动技能等级">${activeRow}</div>`
        + `<div class="skill-line skill-append" title="追加技能等级（未解锁为 -）">${appendRow}</div>`;
}

// 从者等级：当前等级/等级上限
function buildLevelCellText(profile, isOwned) {
    if (!isOwned || !profile || profile.level == null) return '-';
    const current = `<span class="svt-current-value">${profile.level}</span>`;
    return profile.levelCap != null ? `${current}/${profile.levelCap}` : current;
}

// 宝具等级：宝具等级/5
function buildNpCellText(profile, isOwned) {
    if (!isOwned || !profile || profile.np == null) return '-';
    return `<span class="svt-current-value">${profile.np}</span>/5`;
}

// 显示指定页的数据
function showPage(page) {
    const loadingElement = document.getElementById('loading');
    const pageInfoElement = document.getElementById('page-info');
    const container = document.getElementById('servant-list');

    // 如果没有数据则返回
    if (filteredServants.length === 0) {
        container.innerHTML = '<p class="no-data">没有匹配的从者</p>';
        pageInfoElement.textContent = '';
        loadingElement.style.display = 'none';
        return;
    }

    // 计算起始和结束索引
    const startIndex = (page - 1) * itemsPerPage;
    const endIndex = Math.min(startIndex + itemsPerPage, filteredServants.length);

    // 创建表格
    const table = document.createElement('table');
    table.className = 'servant-table';

    // 创建表头
    table.innerHTML = `
                <thead>
                    <tr>
                        <th onclick="sortTable('no')" id="sort-header-no" class="sortable">No.<span class="sort-indicator"></span></th>
                        <th>头像</th>
                        <th onclick="sortTable('name')" id="sort-header-name" class="sortable">名称<span class="sort-indicator"></span></th>
                        <th onclick="sortTable('className')" id="sort-header-className" class="sortable">职阶<span class="sort-indicator"></span></th>
                        <th onclick="sortTable('rarity')" id="sort-header-rarity" class="sortable">稀有度<span class="sort-indicator"></span></th>
                        <th>灵衣</th>
                        <th onclick="sortTable('level')" id="sort-header-level" class="sortable">从者等级<span class="sort-indicator"></span></th>
                        <th onclick="sortTable('np')" id="sort-header-np" class="sortable">宝具等级<span class="sort-indicator"></span></th>
                        <th>技能</th>
                        <th onclick="sortTable('friendshipRank')" id="sort-header-friendshipRank" class="sortable" colspan="3">牵绊等级<span class="sort-indicator"></span></th>
                    </tr>
                </thead>
                <tbody></tbody>
            `;

    const tbody = table.querySelector('tbody');
    const fragment = document.createDocumentFragment();

    // 显示当前页数据
    for (let i = startIndex; i < endIndex; i++) {
        const servant = filteredServants[i];
        const row = document.createElement('tr');

        // 为行添加隐藏的 data 属性，存储从者的所有特性（用于测试查看）
        const traits = servant._cachedTraits || getAllServantTraits(servant).traits;
        const traitSources = servant._cachedTraitSources || getAllServantTraits(servant).traitSources;
        if (traits.length > 0) {
            // 为每个特性添加来源标记
            const markedTraits = [];
            traits.forEach(traitName => {
                const sources = traitSources.get(traitName) || [];
                // 只显示非 base 和 traitAdd 的来源
                const markedSources = sources.filter(source =>
                    source !== 'base' && source !== 'traitAdd'
                );
                markedSources.forEach(source => {
                    markedTraits.push(getTraitDisplayName(traitName, source, true));
                });
            });
            row.dataset.traits = markedTraits.join(',');
        }

        // 生成特性来源提示 HTML
        const traitTooltip = getTraitTooltipHTML(servant, filters);
        const hasTraitTooltip = traitTooltip.length > 0;

        // 构造本地图片路径
        const localImagePath = `/images/servants/f_${servant.id}.png`;

        // 获取有效灵衣列表
        const validCostumes = getValidCostumes(servant);

        // 构造灵衣列表（截断过多内容并添加悬停显示完整列表）
        let costumeList = '';
        const maxVisibleCostumes = 2; // 最多显示2个灵衣，超出的截断

        if (validCostumes.length > 0) {
            if (validCostumes.length > maxVisibleCostumes) {
                // 灵衣数量超过限制，显示截断的列表
                const visibleCostumes = validCostumes.slice(0, maxVisibleCostumes);

                // 显示前3个灵衣
                let visibleList = '';
                visibleCostumes.forEach(costume => {
                    visibleList += `<div>${costume.shortName}</div>`;
                });

                // 创建完整列表作为悬停提示
                let fullList = '';
                validCostumes.forEach(costume => {
                    fullList += `<div>${costume.shortName}</div>`;
                });

                // 构造包含截断列表和悬停提示的HTML
                const remainingCount = validCostumes.length - maxVisibleCostumes;
                costumeList = `
                            <div class="costume-list-truncated">
                                ${visibleList}
                                <div>+${remainingCount} more</div>
                                <div class="costume-tooltip">
                                    <strong>完整灵衣列表:</strong>
                                    ${fullList}
                                </div>
                            </div>
                        `;
            } else {
                // 灵衣数量未超过限制，正常显示
                validCostumes.forEach(costume => {
                    costumeList += `<div>${costume.shortName}</div>`;
                });
            }
        } else {
            costumeList = '-';
        }

        const isOwned = servant.status === '2';
        const bond = isOwned ? bondDisplay(servant) : null;
        let bondAction = '-';
        if (isOwned) {
            const rank = Number(servant.friendshipRank);
            const target = getBondMarkTarget(servant);
            if (rank >= 10 && rank < 15 && !target && servant.bondGrowth?.length > rank) {
                bondAction = `<button class="open-bond-btn" data-svt-id="${servant.id}" data-rank="${rank}">羁绊突破</button>`;
            } else if (target) {
                bondAction = `NEXT: ${bond.remaining}`;
                if (!servant.isMarkedUpgrade) {
                    bondAction += ` <button class="mark-upgrade-btn" data-svt-id="${servant.id}" data-next-rank="${target.targetRank}" data-next-exp="${target.targetExp}">标记升满</button>`;
                }
            }
            if (servant.isMarkedUpgrade || servant.isMarkedExceed) {
                bondAction += ` <button class="cancel-mark-btn" data-svt-id="${servant.id}">撤销</button>`;
            }
        }

        if (servant.isGrandSvt) {
            row.classList.add('grand-svt-row');
        }

        row.innerHTML = `
                    <td>${servant.collectionNo}</td>
                    <td></td>
                    <td>${servant.name}</td>
                    <td>${servant.className}${servant.isGrandSvt ? ' <span class="grand-svt-badge">（冠位从者）</span>' : ''}</td>
                    <td class="rarity-${servant.rarity}">${servant.rarity === 0 ? '☆' : (() => {
                let stars = '';
                for (let i = 0; i < servant.rarity; i++) {
                    stars += '★';
                }
                return stars;
            })()}</td>
                    <td><div class="costume-list">${costumeList}</div></td>
                    <td class="svt-level-cell">${buildLevelCellText(servant.profile, isOwned)}</td>
                    <td class="svt-level-cell">${buildNpCellText(servant.profile, isOwned)}</td>
                    <td class="svt-skill-cell">${buildSkillCellHTML(servant, isOwned)}</td>
                    <td>${isOwned ? `${bond.level}<br>${bond.status}${servant.isMarkedUpgrade ? '<br><span class="marked-badge">已标记</span>' : ''}${servant.isMarkedExceed ? '<br><span class="marked-badge" title="本地标记的羁绊上限突破">已突破</span>' : ''}` : '-'}</td>
                    <td>${isOwned ? bond.diamonds : '-'}</td>
                    <td style="white-space: nowrap;">${bondAction}</td>
                `;

        // 创建图像元素并设置错误处理
        const img = document.createElement('img');
        img.className = 'servant-image';
        img.src = localImagePath;
        img.alt = servant.name;
        img.loading = 'lazy'; // 延迟加载图像
        let avatarFallbackTried = false;
        img.onerror = function (event) {
            if (!avatarFallbackTried && servant.face) {
                avatarFallbackTried = true;
                event.target.src = servant.face;
                return;
            }
            event.target.onerror = null;
            event.target.src = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTAwIiBoZWlnaHQ9IjEwMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjZGRkIi8+PHRleHQgeD0iNTAlIiB5PSI1MCUiIGZvbnQtc2l6ZT0iMTIiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGRvbWluYW50LWJhc2VsaW5lPSJtaWRkbGUiPk5vIEltYWdlPC90ZXh0Pjwvc3ZnPg==';
        };

        // 创建头像容器
        const imgContainer = document.createElement('div');
        imgContainer.className = 'servant-image-container';
        imgContainer.appendChild(img);

        // 将图像添加到第二个单元格
        row.cells[1].appendChild(imgContainer);

        // 如果有特性来源提示，添加问号标记到头像右上角
        if (hasTraitTooltip) {
            const traitMark = document.createElement('span');
            traitMark.className = 'trait-mark';
            traitMark.title = '该从者有特殊来源的特性';
            traitMark.textContent = '?';
            imgContainer.appendChild(traitMark); // 添加到容器内，而不是单元格
        }

        // 添加提示框到头像单元格
        if (hasTraitTooltip) {
            // getTraitTooltipHTML 已经返回了完整的 container div
            const tooltipDiv = document.createElement('div');
            tooltipDiv.innerHTML = traitTooltip; // 直接设置 innerHTML
            // 将内部的 container 提取出来
            const tooltipContainer = tooltipDiv.firstElementChild;
            if (tooltipContainer) {
                tooltipContainer.className = 'servant-trait-tooltip-container';
                imgContainer.appendChild(tooltipContainer); // 添加到容器内
            }
        }

        fragment.appendChild(row);
    }

    tbody.appendChild(fragment);

    // 清空容器并添加表格
    container.innerHTML = '';
    container.appendChild(table);

    // 更新排序指示器
    updateSortIndicators(currentSortColumn);

    // 更新页面信息
    pageInfoElement.textContent = `第 ${page} 页，共 ${Math.ceil(filteredServants.length / itemsPerPage)} 页（总计 ${filteredServants.length} 个从者）`;

    // 隐藏加载提示
    loadingElement.style.display = 'none';

    // 更新当前页
    currentPage = page;

    // 更新分页按钮状态
    updatePaginationButtons();
}

// 设置分页按钮
function setupPagination() {
    // 如果没有数据则返回
    if (filteredServants.length === 0) {
        document.getElementById('pagination').innerHTML = '';
        return;
    }

    const totalPages = Math.ceil(filteredServants.length / itemsPerPage);
    const paginationContainer = document.getElementById('pagination');

    // 清空分页容器
    paginationContainer.innerHTML = '';

    // 添加上一页按钮
    const prevButton = document.createElement('button');
    prevButton.textContent = '上一页';
    prevButton.addEventListener('click', () => {
        if (currentPage > 1) {
            showPage(currentPage - 1);
        }
    });
    paginationContainer.appendChild(prevButton);

    // 计算页码范围
    startPage = Math.max(1, currentPage - 4);
    let endPage = Math.min(totalPages, startPage + 9);

    if (endPage - startPage < 9) {
        startPage = Math.max(1, endPage - 9);
    }

    // 添加页码按钮
    for (let i = startPage; i <= endPage; i++) {
        const pageButton = document.createElement('button');
        pageButton.textContent = i;
        pageButton.addEventListener('click', (e) => {
            const pageNum = parseInt(e.target.textContent);
            showPage(pageNum);
        });
        paginationContainer.appendChild(pageButton);
    }

    // 添加下一页按钮
    const nextButton = document.createElement('button');
    nextButton.textContent = '下一页';
    nextButton.addEventListener('click', () => {
        if (currentPage < totalPages) {
            showPage(currentPage + 1);
        }
    });
    paginationContainer.appendChild(nextButton);

    // 更新按钮状态
    updatePaginationButtons();
}

// 更新分页按钮状态
function updatePaginationButtons() {
    // 如果没有数据则返回
    if (filteredServants.length === 0) return;

    const totalPages = Math.ceil(filteredServants.length / itemsPerPage);
    const buttons = document.querySelectorAll('#pagination button');

    // 确保按钮存在后再操作
    if (buttons.length === 0) return;

    // 上一页按钮
    buttons[0].disabled = currentPage === 1;

    // 下一页按钮
    buttons[buttons.length - 1].disabled = currentPage === totalPages;

    // 页码按钮激活状态
    const pageButtons = Array.from(buttons).slice(1, -1); // 排除第一个和最后一个按钮
    for (let i = 0; i < pageButtons.length; i++) {
        const pageNumber = startPage + i;
        pageButtons[i].classList.toggle('active', pageNumber === currentPage);
    }
}

// 更新排序指示器
function updateSortIndicators(sortedColumn) {
    // 移除所有排序类
    const headers = document.querySelectorAll('.servant-table th');
    headers.forEach(header => {
        header.classList.remove('sorted-asc', 'sorted-desc');
    });

    // 为当前排序列添加类
    const currentHeader = document.getElementById(`sort-header-${sortedColumn}`);
    if (currentHeader) {
        currentHeader.classList.add(`sorted-${currentSortDirection}`);
    }
}

// 主标签页：FGO从者图鉴 / 组队牵绊规划 / 个人数据规划
function switchMainPage(page) {
    const target = page === 'planner' ? 'planner' : page === 'personal' ? 'personal' : 'codex';
    document.querySelectorAll('.page-tab').forEach(tab => {
        const active = tab.dataset.page === target;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const codexView = document.getElementById('codex-view');
    const plannerPanel = document.getElementById('team-bond-panel');
    const personalPanel = document.getElementById('personal-data-panel');
    if (codexView) codexView.hidden = target !== 'codex';
    if (plannerPanel) plannerPanel.classList.toggle('active', target === 'planner');
    if (personalPanel) personalPanel.classList.toggle('active', target === 'personal');
    if (target === 'personal') loadServantCoinPlanning();
}

function escapeCoinPlanningHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[ch]));
}

function formatCoinPlanningNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString('zh-CN') : '-';
}

function renderServantCoinPlanningMessage(message, isError = false) {
    const panel = document.getElementById('servant-coin-panel');
    if (!panel) return;
    panel.innerHTML = `<div class="coin-planning-message${isError ? ' is-error' : ''}">${escapeCoinPlanningHtml(message)}</div>`;
}

function setServantCoinAdviceTab(tab) {
    servantCoinAdviceTab = tab === 'append' ? 'append' : 'shop';
    const panel = document.getElementById('servant-coin-panel');
    if (!panel) return;
    panel.querySelectorAll('.coin-advice-tab').forEach(button => {
        const active = button.dataset.adviceTab === servantCoinAdviceTab;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    panel.querySelectorAll('.coin-advice-panel').forEach(section => {
        section.hidden = section.dataset.advicePanel !== servantCoinAdviceTab;
    });
}

async function loadServantCoinPlanning() {
    const panel = document.getElementById('servant-coin-panel');
    if (!panel) return;
    const token = ++servantCoinPlanningLoadToken;
    const server = currentGameServer;
    const hasCurrentData = servantCoinPlanningData && servantCoinPlanningData.server === server;
    if (!hasCurrentData) renderServantCoinPlanningMessage('加载从者币数据中...');
    try {
        const response = await fetch(`/api/servant-coins${serverQuery(server)}`, {cache: 'no-cache'});
        if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw new Error(body.error || `HTTP ${response.status}`);
        }
        const data = await response.json();
        if (token !== servantCoinPlanningLoadToken || currentGameServer !== server) return;
        servantCoinPlanningData = {server, data};
        renderServantCoinPlanning();
    } catch (err) {
        if (token !== servantCoinPlanningLoadToken || currentGameServer !== server) return;
        console.error('加载从者币规划数据失败:', err);
        renderServantCoinPlanningMessage(`加载失败：${err.message}`, true);
    }
}

function renderServantCoinPlanning() {
    const panel = document.getElementById('servant-coin-panel');
    if (!panel) return;
    if (!servantCoinPlanningData || servantCoinPlanningData.server !== currentGameServer) return;

    const {rules, user} = servantCoinPlanningData.data;
    const isLevelMode = servantCoinPlanningPriority === 'level';
    const currentTarget = isLevelMode
        ? servantCoinPlanningLevelTarget
        : servantCoinPlanningAppendTarget;
    const targetValues = isLevelMode
        ? [120, 118, 116, 114, 112, 110, 108, 106, 104, 102]
        : [5, 4, 3, 2, 1];
    const targetOptionsHtml = targetValues.map(value =>
        `<option value="${value}"${value === currentTarget ? ' selected' : ''}>${value}</option>`).join('');
    const targetUnit = isLevelMode ? '级' : '个追加技能';
    const infoById = new Map((allServants || []).map(servant => [String(servant.id), servant]));
    const rows = Object.values(user.servants || {})
        .filter(servant => servant.owned)
        .map(servant => {
            const info = infoById.get(String(servant.svtId)) || null;
            const plan = calculateCoinPlanning(servant, rules, {
                priority: servantCoinPlanningPriority,
                appendTarget: servantCoinPlanningAppendTarget,
                levelTarget: servantCoinPlanningLevelTarget,
                assumeMaxBond: servantCoinPlanningAssumeMaxBond
            });
            return {
                state: servant,
                info,
                plan,
                suggestion: calculateShopCoinSuggestion(servant, rules, plan),
                after120: calculateAfterLevel120(servant, rules, {
                    assumeMaxBond: servantCoinPlanningAssumeMaxBond
                })
            };
        })
        .filter(row => row.plan)
        .sort((a, b) => {
            const noA = Number(a.info?.collectionNo) || 0;
            const noB = Number(b.info?.collectionNo) || 0;
            return noA - noB || String(a.state.svtId).localeCompare(String(b.state.svtId));
        });
    let displayRows = rows;
    if (servantCoinPlanningApplyCodexFilter) {
        const rowById = new Map(rows.map(row => [String(row.state.svtId), row]));
        displayRows = (Array.isArray(filteredServants) ? filteredServants : [])
            .map(servant => rowById.get(String(servant.id)))
            .filter(Boolean);
    }

    const futureBondTotal = rows.reduce((sum, row) => sum + row.plan.futureBondCoins, 0);
    const listCountSuffix = servantCoinPlanningApplyCodexFilter && displayRows.length !== rows.length
        ? `（列表显示 ${displayRows.length} 位）`
        : '';
    const priorityLabel = isLevelMode
        ? `追求开放等级上限（目标 Lv.${currentTarget}）`
        : `追求追加技能解锁数量（目标 ${currentTarget} 个）`;
    const appendCost = Number(rules.appendUnlockCoinCost) || 120;
    const grailCost = Number(rules.grailCoinCost) || 30;
    const maxBondLevel = rules.maxBondLevel || 15;
    const fullBuildCoinCost = getFullBuildCoinCost(rules);
    const leafBalance = Math.max(0, Number(user.leafBalance) || 0);

    const bodyHtml = displayRows.map(({state, info, plan}) => {
        const displayName = escapeCoinPlanningHtml(info?.name || state.name || state.svtId);
        const collectionNo = escapeCoinPlanningHtml(info?.collectionNo ?? '');
        const grailStepsSpent = grailCost > 0 ? Math.floor(plan.grailCoinSpent / grailCost) : 0;
        const usedTitle = `追加技能 ${state.appendUnlocked} 个 × ${appendCost} + 100级后圣杯 ${grailStepsSpent} 次 × ${grailCost}`;
        const bondTitle = servantCoinPlanningAssumeMaxBond
            ? `当前羁绊 Lv.${state.bondRank} → Lv.${maxBondLevel} 预计获得`
            : '未预设满羁绊，不适用';
        const capTitle = `当前等级上限 Lv.${state.levelCap} → 预计 Lv.${plan.finalLevelCap}（${priorityLabel}）`;
        const appendTitle = `当前已开放 ${state.appendUnlocked} 个 → 预计 ${plan.finalAppendUnlocked} 个（${priorityLabel}）`;
        return `
            <tr>
                <td><span class="coin-planning-collection">No.${collectionNo}</span> ${displayName}</td>
                <td title="${usedTitle}">${formatCoinPlanningNumber(plan.usedCoins)}</td>
                <td>${formatCoinPlanningNumber(plan.currentCoins)}</td>
                <td title="${bondTitle}">${servantCoinPlanningAssumeMaxBond ? formatCoinPlanningNumber(plan.futureBondCoins) : '不适用'}</td>
                <td class="coin-planning-result" title="${capTitle}">${plan.finalLevelCap}</td>
                <td class="coin-planning-result" title="${appendTitle}">${plan.finalAppendUnlocked}</td>
            </tr>`;
    }).join('');

    const suggestionRows = rows.filter(row => row.suggestion);
    const suggestedCoinsTotal = suggestionRows.reduce((sum, row) => sum + row.suggestion.suggestedCoins, 0);
    const suggestedLeafTotal = suggestionRows.reduce((sum, row) => sum + row.suggestion.suggestedLeafCost, 0);
    const suggestedRemainingShortfall = suggestionRows.reduce((sum, row) => sum + row.suggestion.remainingShortfall, 0);
    const remainingLeaf = leafBalance - suggestedLeafTotal;
    const leafSummary = remainingLeaf < 0
        ? `当前巡灵之叶：${formatCoinPlanningNumber(leafBalance)} · 建议兑换：${formatCoinPlanningNumber(suggestedCoinsTotal)} 币（总消耗 ${formatCoinPlanningNumber(suggestedLeafTotal)} 叶，不足 ${formatCoinPlanningNumber(-remainingLeaf)} 叶）`
        : `当前巡灵之叶：${formatCoinPlanningNumber(leafBalance)} · 建议兑换：${formatCoinPlanningNumber(suggestedCoinsTotal)} 币（总消耗 ${formatCoinPlanningNumber(suggestedLeafTotal)} 叶，兑换后剩余 ${formatCoinPlanningNumber(remainingLeaf)} 叶）`;
    const suggestionBodyHtml = suggestionRows.map(({state, info, suggestion}) => {
        const displayName = escapeCoinPlanningHtml(info?.name || state.name || state.svtId);
        const collectionNo = escapeCoinPlanningHtml(info?.collectionNo ?? '');
        const stockNote = suggestion.remainingShortfall > 0
            ? `，兑换后仍缺 ${formatCoinPlanningNumber(suggestion.remainingShortfall)} 币`
            : '';
        return `
            <tr>
                <td><span class="coin-planning-collection">No.${collectionNo}</span> ${displayName}</td>
                <td>${formatCoinPlanningNumber(suggestion.shortfall)}</td>
                <td title="需兑换 ${suggestion.purchases} 次${stockNote}">${formatCoinPlanningNumber(suggestion.suggestedCoins)}</td>
                <td>${suggestion.purchases}</td>
                <td>${formatCoinPlanningNumber(suggestion.suggestedLeafCost)}</td>
            </tr>`;
    }).join('');
    const suggestionTableBody = suggestionBodyHtml ||
        '<tr><td colspan="5" class="coin-planning-empty">当前没有需要从巡灵之叶商店补足的从者</td></tr>';

    const suggestedCurrentOpenCount = (after120) => Math.min(
        Math.floor(after120.currentCoins / appendCost),
        after120.newAppendSlots
    );
    const after120Rows = rows.filter(row => row.after120 && suggestedCurrentOpenCount(row.after120) > 0);
    if (servantCoinPlanningAppendApplyCodexSort && currentSortColumn) {
        const codexOrder = new Map();
        [...allServants]
            .sort((a, b) => servantComparator(a, b, currentSortColumn, currentSortDirection))
            .forEach((servant, index) => codexOrder.set(String(servant.id), index));
        after120Rows.sort((a, b) => {
            const orderA = codexOrder.get(String(a.state.svtId));
            const orderB = codexOrder.get(String(b.state.svtId));
            if (orderA === undefined && orderB === undefined) return 0;
            if (orderA === undefined) return 1;
            if (orderB === undefined) return -1;
            return orderA - orderB;
        });
    }
    const after120TotalNewAppends = after120Rows.reduce((sum, row) => sum + row.after120.newAppendSlots, 0);
    const after120BodyHtml = after120Rows.map(({state, info, after120}) => {
        const displayName = escapeCoinPlanningHtml(info?.name || state.name || state.svtId);
        const collectionNo = escapeCoinPlanningHtml(info?.collectionNo ?? '');
        const remainingTitle = servantCoinPlanningAssumeMaxBond
            ? `当前从者币 ${formatCoinPlanningNumber(after120.currentCoins)} + 满绊新增 ${formatCoinPlanningNumber(after120.futureBondCoins)} - 升到120级消耗 ${formatCoinPlanningNumber(after120.coinCostTo120)}`
            : `当前从者币 ${formatCoinPlanningNumber(after120.currentCoins)} - 升到120级消耗 ${formatCoinPlanningNumber(after120.coinCostTo120)}`;
        const finalAppendTitle = `当前解锁 ${after120.currentAppend} 个 → 最终可新开 ${after120.newAppendSlots} 个，合计 ${after120.finalAppendUnlocked} 个`;
        const rawCurrentOpen = Math.floor(after120.currentCoins / appendCost);
        const suggestedCurrentOpen = Math.min(rawCurrentOpen, after120.newAppendSlots);
        const currentAppendTitle = `当前从者币 ${formatCoinPlanningNumber(after120.currentCoins)} ÷ 单个追加技能解锁所需数量 ${formatCoinPlanningNumber(appendCost)} = ${rawCurrentOpen} 个，不超过最终可新开 ${after120.newAppendSlots} 个，建议当前开放 ${suggestedCurrentOpen} 个`;
        return `
            <tr>
                <td><span class="coin-planning-collection">No.${collectionNo}</span> ${displayName}</td>
                <td>${after120.currentAppend}</td>
                <td title="${remainingTitle}">${formatCoinPlanningNumber(after120.remainingAfter120)}</td>
                <td class="coin-planning-result" title="${finalAppendTitle}">+${after120.newAppendSlots}</td>
                <td class="coin-planning-result coin-planning-suggested-open" title="${currentAppendTitle}">+${suggestedCurrentOpen}</td>
            </tr>`;
    }).join('');
    const after120TableBody = after120BodyHtml ||
        '<tr><td colspan="5" class="coin-planning-empty">当前没有建议继续开放追加技能的从者</td></tr>';

    const tableBody = bodyHtml ||
        `<tr><td colspan="6" class="coin-planning-empty">${servantCoinPlanningApplyCodexFilter ? '图鉴筛选条件下暂无匹配的已持有从者' : '暂无已持有从者'}</td></tr>`;
    panel.innerHTML = `
        <label class="coin-planning-assume-max-bond"><input type="checkbox" id="coin-planning-assume-max-bond"${servantCoinPlanningAssumeMaxBond ? ' checked' : ''}>预设满羁绊</label>
        <div class="coin-advice">
            <div class="coin-advice-intro">QP、素材溢出没处用？看看下方的处理建议：</div>
            <div class="coin-advice-tabs" role="tablist" aria-label="从者币处理建议">
                <button type="button" class="coin-advice-tab" id="coin-advice-tab-shop"
                        role="tab" aria-selected="false" aria-controls="coin-advice-panel-shop"
                        data-advice-tab="shop">巡灵之叶补足建议</button>
                <button type="button" class="coin-advice-tab" id="coin-advice-tab-append"
                        role="tab" aria-selected="false" aria-controls="coin-advice-panel-append"
                        data-advice-tab="append">新开追加技能建议</button>
            </div>
            <div class="coin-advice-panel coin-advice-shop" id="coin-advice-panel-shop"
                 role="tabpanel" aria-labelledby="coin-advice-tab-shop" data-advice-panel="shop">
                <div class="coin-advice-panel-head">
                    <span class="${remainingLeaf < 0 ? 'is-short' : ''}">${leafSummary}</span>
                </div>
                <div class="coin-advice-note">
                    按「${servantCoinPlanningAssumeMaxBond ? '已用 + 当前 + 满绊新增' : '已用 + 当前'}」与 120 级 + 5 追加（${formatCoinPlanningNumber(fullBuildCoinCost)} 币）比对；仅列出仍有缺口且巡灵之叶商店有剩余从者币的从者。${suggestedRemainingShortfall > 0 ? `建议兑换后仍缺 ${formatCoinPlanningNumber(suggestedRemainingShortfall)} 币。` : ''}
                </div>
                <div class="coin-advice-table-wrap">
                    <table class="coin-planning-table">
                        <thead>
                            <tr>
                                <th>从者</th>
                                <th>距 120+5 缺口</th>
                                <th>建议兑换从者币</th>
                                <th>兑换次数</th>
                                <th>巡灵之叶消耗</th>
                            </tr>
                        </thead>
                        <tbody>${suggestionTableBody}</tbody>
                    </table>
                </div>
            </div>
            <div class="coin-advice-panel coin-advice-append" id="coin-advice-panel-append"
                 role="tabpanel" aria-labelledby="coin-advice-tab-append" data-advice-panel="append" hidden>
                <div class="coin-advice-panel-head">
                    <span class="coin-advice-warning">${servantCoinPlanningAssumeMaxBond ? '以满羁绊为前提' : '以当前持有从者币为前提'}</span>
                    <span>共 ${after120Rows.length} 位 · 最终可新开 ${after120TotalNewAppends} 个追加技能</span>
                </div>
                <div class="coin-advice-note">
                    在保留升至 120 级所需的从者币后，最终可新开按当前预设计算；建议当前开放按当前从者币数量除以单个追加技能解锁所需数量（${formatCoinPlanningNumber(appendCost)}）计算，且不超过最终可新开数；列表仅显示建议当前开放追加技能数大于 0 的从者。
                </div>
                <label class="coin-advice-apply-sort" title="按图鉴当前排序列与方向排序，不改变筛选范围"><input type="checkbox" id="coin-planning-append-apply-sort"${servantCoinPlanningAppendApplyCodexSort ? ' checked' : ''}>应用图鉴排序</label>
                <div class="coin-advice-table-wrap">
                    <table class="coin-planning-table">
                        <thead>
                            <tr>
                                <th>从者</th>
                                <th>当前解锁追加技能数</th>
                                <th>升到120级后剩余从者币</th>
                                <th>最终可新开追加技能数</th>
                                <th class="coin-planning-suggested-open">建议当前开放追加技能数</th>
                            </tr>
                        </thead>
                        <tbody>${after120TableBody}</tbody>
                    </table>
                </div>
            </div>
        </div>
        <div class="coin-planning-toolbar">
            <div class="coin-planning-priority">
                <span>规划优先级：</span>
                <label><input type="radio" name="coin-planning-priority" value="append"${servantCoinPlanningPriority === 'append' ? ' checked' : ''}>追求追加技能解锁数量</label>
                <label><input type="radio" name="coin-planning-priority" value="level"${servantCoinPlanningPriority === 'level' ? ' checked' : ''}>追求开放等级上限</label>
                <span class="coin-planning-target-wrap">
                    目标
                    <select id="coin-planning-target" class="coin-planning-target" aria-label="规划目标">${targetOptionsHtml}</select>
                    <span class="coin-planning-target-unit">${targetUnit}</span>
                </span>
            </div>
            <div class="coin-planning-summary">
                持有从者 ${rows.length} 位${listCountSuffix} · 当前从者币合计 ${formatCoinPlanningNumber(user.totalCoins)} · ${servantCoinPlanningAssumeMaxBond ? `满绊预计新增 ${formatCoinPlanningNumber(futureBondTotal)}` : '满绊新增不适用'}
            </div>
        </div>
        <div class="coin-planning-note">
            已用从者币按当前等级上限与追加技能开放情况倒推；等级上限估算按可补足 100 级所需圣杯计算，只计入 100 级后每次圣杯转临 ${grailCost} 币、追加技能每槽 ${appendCost} 币。
        </div>
        <label class="coin-planning-apply-filter" title="应用图鉴页的筛选和排序结果"><input type="checkbox" id="coin-planning-apply-filter"${servantCoinPlanningApplyCodexFilter ? ' checked' : ''}>应用图鉴筛选和排序</label>
        <div class="coin-planning-table-wrap">
            <table class="coin-planning-table">
                <thead>
                    <tr>
                        <th>从者</th>
                        <th>已用从者币</th>
                        <th>当前从者币</th>
                        <th>满绊新增</th>
                        <th>预计等级上限</th>
                        <th>预计解锁追加技能数</th>
                    </tr>
                </thead>
                <tbody>${tableBody}</tbody>
            </table>
        </div>`;
    setServantCoinAdviceTab(servantCoinAdviceTab);
}

// 让规划页标题栏悬停在「顶部固定 header + 大标签页」下方，标签换行时也能同步高度
function syncPageTabsStickyOffset() {
    const header = document.querySelector('.codex-header');
    const tabs = document.querySelector('.page-tabs');
    if (!tabs) return;
    const headerHeight = header ? header.getBoundingClientRect().height : 0;
    const height = Math.ceil(headerHeight + tabs.getBoundingClientRect().height);
    document.documentElement.style.setProperty('--page-tabs-sticky-height', `${height}px`);
}

// 活动停靠栏固定在 codex-header 正下方并撑满剩余视口高度
function syncEventsDockTop() {
    const header = document.querySelector('.codex-header');
    if (!header) return;
    const top = Math.ceil(header.getBoundingClientRect().height);
    document.documentElement.style.setProperty('--events-dock-top', `${top}px`);
}

// 暴露刷新数据方法至全局，供组队规划器同步使用
window.refreshServantsData = refreshServantsData;

// ==================== 本地配置（config.local.json） ====================
let localConfigState = {topLoginDir: '', adbPath: '', initialSetupDone: false};
let localConfigLoaded = false;

function setLocalConfigNotice(message, isError = false) {
    const notice = document.getElementById('local-config-notice');
    if (!notice) return;
    notice.textContent = message;
    notice.style.color = isError ? '#b02a37' : '#495057';
}

async function loadLocalConfig(force = false) {
    if (localConfigLoaded && !force) return localConfigState;
    const response = await fetch('/api/local-config', {cache: 'no-store'});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `加载本地配置失败（${response.status}）`);
    localConfigState = {
        topLoginDir: typeof data.topLoginDir === 'string' ? data.topLoginDir : '',
        adbPath: typeof data.adbPath === 'string' ? data.adbPath : '',
        initialSetupDone: data.initialSetupDone === true
    };
    localConfigLoaded = true;
    return localConfigState;
}

async function openLocalConfigModal(options = {}) {
    const modal = document.getElementById('local-config-modal');
    if (!modal) return;
    let config = options.config || null;
    if (!config) {
        try {
            config = await loadLocalConfig(true);
        } catch (err) {
            config = localConfigState;
            console.warn('加载本地配置失败:', err.message);
        }
    }
    const topLoginInput = document.getElementById('local-config-toplogin');
    const adbInput = document.getElementById('local-config-adb');
    if (topLoginInput) topLoginInput.value = config.topLoginDir || '';
    if (adbInput) adbInput.value = config.adbPath || '';
    if (options.notice) {
        setLocalConfigNotice(options.notice, true);
    } else if (!config.initialSetupDone) {
        setLocalConfigNotice('首次使用提示：以下配置均为可选，仅保存在本机 config.local.json 中。');
    } else {
        setLocalConfigNotice('以下配置仅保存在本机 config.local.json 中；均为可选，未配置时相关功能会提示。');
    }
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    const focusId = options.focusField === 'adbPath'
        ? 'local-config-pick-adb'
        : (options.focusField === 'topLoginDir' ? 'local-config-pick-toplogin' : null);
    if (focusId) {
        setTimeout(() => {
            const input = document.getElementById(focusId);
            if (input) input.focus();
        }, 0);
    }
}

function hideLocalConfigModal() {
    const modal = document.getElementById('local-config-modal');
    if (!modal) return;
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
}

async function closeLocalConfigModal() {
    hideLocalConfigModal();
    // 首次配置弹窗被关闭/稍后配置时也写入 initialSetupDone，避免每次打开页面都自动弹出
    if (!localConfigState.initialSetupDone) {
        try {
            const response = await fetch('/api/local-config', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({})
            });
            const data = await response.json().catch(() => ({}));
            if (response.ok) {
                localConfigState = {
                    topLoginDir: typeof data.topLoginDir === 'string' ? data.topLoginDir : localConfigState.topLoginDir,
                    adbPath: typeof data.adbPath === 'string' ? data.adbPath : localConfigState.adbPath,
                    initialSetupDone: true
                };
                localConfigLoaded = true;
            }
        } catch (err) {
            console.warn('标记本地配置已关闭失败:', err.message);
        }
    }
}

async function saveLocalConfig() {
    const saveButton = document.getElementById('local-config-save');
    const topLoginInput = document.getElementById('local-config-toplogin');
    const adbInput = document.getElementById('local-config-adb');
    const topLoginDir = topLoginInput ? topLoginInput.value.trim() : '';
    const adbPath = adbInput ? adbInput.value.trim() : '';
    if (saveButton) saveButton.disabled = true;
    try {
        const response = await fetch('/api/local-config', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({topLoginDir, adbPath})
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `保存失败（${response.status}）`);
        localConfigState = {
            topLoginDir: typeof data.topLoginDir === 'string' ? data.topLoginDir : topLoginDir,
            adbPath: typeof data.adbPath === 'string' ? data.adbPath : adbPath,
            initialSetupDone: true
        };
        localConfigLoaded = true;
        hideLocalConfigModal();
        if (data.userDataUpdated) {
            alert('本地配置已保存，账号数据已更新，页面将刷新以加载新数据');
            location.reload();
        }
    } catch (err) {
        setLocalConfigNotice(`保存失败：${err.message}`, true);
    } finally {
        if (saveButton) saveButton.disabled = false;
    }
}

async function pickLocalConfigPath(type) {
    const isDirectory = type === 'directory';
    const input = document.getElementById(isDirectory ? 'local-config-toplogin' : 'local-config-adb');
    const button = document.getElementById(isDirectory ? 'local-config-pick-toplogin' : 'local-config-pick-adb');
    const pickButtons = ['local-config-pick-toplogin', 'local-config-pick-adb']
        .map(id => document.getElementById(id))
        .filter(Boolean);
    const originalText = button ? button.textContent : '';
    pickButtons.forEach(item => { item.disabled = true; });
    if (button) button.textContent = '选择中...';
    setLocalConfigNotice('请在弹出的系统窗口中选择；若未看到窗口，请查看运行本服务的电脑桌面。');
    try {
        const response = await fetch('/api/local-config/pick', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({type})
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `打开选择窗口失败（${response.status}）`);
        if (data.path) {
            if (input) input.value = data.path;
            setLocalConfigNotice('已选择路径，点击「保存」后生效。');
        } else {
            setLocalConfigNotice('已取消选择。');
        }
    } catch (err) {
        setLocalConfigNotice(`选择路径失败：${err.message}`, true);
    } finally {
        pickButtons.forEach(item => { item.disabled = false; });
        if (button) button.textContent = originalText;
    }
}

function clearLocalConfigPath(field) {
    const input = document.getElementById(field === 'topLoginDir' ? 'local-config-toplogin' : 'local-config-adb');
    if (input) input.value = '';
    setLocalConfigNotice('已清除，点击「保存」后生效。');
}

function initLocalConfigModalEvents() {
    const modal = document.getElementById('local-config-modal');
    if (!modal) return;
    document.getElementById('local-config-btn')?.addEventListener('click', () => {
        void openLocalConfigModal();
    });
    document.getElementById('local-config-close')?.addEventListener('click', () => {
        void closeLocalConfigModal();
    });
    document.getElementById('local-config-cancel')?.addEventListener('click', () => {
        void closeLocalConfigModal();
    });
    document.getElementById('local-config-save')?.addEventListener('click', () => {
        void saveLocalConfig();
    });
    document.getElementById('local-config-pick-toplogin')?.addEventListener('click', () => {
        void pickLocalConfigPath('directory');
    });
    document.getElementById('local-config-pick-adb')?.addEventListener('click', () => {
        void pickLocalConfigPath('file');
    });
    document.getElementById('local-config-clear-toplogin')?.addEventListener('click', () => {
        clearLocalConfigPath('topLoginDir');
    });
    document.getElementById('local-config-clear-adb')?.addEventListener('click', () => {
        clearLocalConfigPath('adbPath');
    });
    document.getElementById('local-config-toplogin')?.addEventListener('click', () => {
        void pickLocalConfigPath('directory');
    });
    document.getElementById('local-config-adb')?.addEventListener('click', () => {
        void pickLocalConfigPath('file');
    });
    modal.querySelector('.capture-modal-overlay')?.addEventListener('click', () => {
        void closeLocalConfigModal();
    });
}

async function initLocalConfig() {
    initLocalConfigModalEvents();
    try {
        const config = await loadLocalConfig(true);
        if (!config.initialSetupDone) {
            await openLocalConfigModal({config});
        }
    } catch (err) {
        console.warn('初始化本地配置失败:', err.message);
    }
}

function handleCaptureConfigError(err, actionName) {
    if (!err || err.code !== 'CONFIG_MISSING') return false;
    captureLog(`${actionName}需要先配置 ADB 路径。`);
    void openLocalConfigModal({
        focusField: 'adbPath',
        notice: `${err.message || '请先在本地配置中选择 adb 文件。'}（保存后请重新操作）`
    });
    return true;
}

// ==================== 用户数据导入 / 抓包 ====================
let captureSerial = null;
let captureTimer = null;
let captureShownLog = 0;

function captureLog(message) {
    const pre = document.getElementById('capture-log');
    if (!pre) return;
    const time = new Date().toLocaleTimeString('zh-CN', {hour12: false});
    pre.textContent += `[${time}] ${message}\n`;
    pre.scrollTop = pre.scrollHeight;
}

function setCaptureBusy(busy) {
    ['capture-detect-btn', 'capture-cert-btn', 'capture-start-btn'].forEach(id => {
        const button = document.getElementById(id);
        if (button) button.disabled = busy;
    });
}

async function captureApi(url, options) {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error || `请求失败（${response.status}）`);
        error.code = data.code || null;
        throw error;
    }
    return data;
}

function stopCapturePolling() {
    if (captureTimer) {
        clearInterval(captureTimer);
        captureTimer = null;
    }
}

function pollCaptureStatus() {
    stopCapturePolling();
    captureTimer = setInterval(async () => {
        try {
            const status = await captureApi('/api/capture/status');
            const logLines = status.log || [];
            for (let i = captureShownLog; i < logLines.length; i++) {
                captureLog(logLines[i].replace(/^\[[^\]]*\]\s*/, ''));
            }
            captureShownLog = logLines.length;
            if (status.lastError) {
                captureLog(`错误：${status.lastError}`);
            }
            if (status.captured) {
                stopCapturePolling();
                captureLog('抓包完成，用户数据已保存，正在停止抓包...');
                try { await captureApi('/api/capture/stop', {method: 'POST'}); } catch (err) { /* 忽略 */ }
                const stopButton = document.getElementById('capture-stop-btn');
                if (stopButton) stopButton.style.display = 'none';
                alert('用户数据抓包成功，页面将刷新以加载新数据');
                location.reload();
            }
        } catch (err) {
            captureLog(`状态查询失败：${err.message}`);
        }
    }, 1500);
}

function setCaptureCertStatus(cert) {
    const el = document.getElementById('capture-cert-status');
    if (!el) return;
    el.className = 'capture-cert-status';
    el.textContent = '';
    if (!cert) return;
    if (cert.installed) {
        el.textContent = '证书：已安装';
        el.classList.add('ok');
    } else {
        el.textContent = cert.error ? '证书：检测失败' : '证书：未安装';
        el.classList.add('warn');
    }
}

async function detectCaptureDevice() {
    setCaptureBusy(true);
    captureLog('正在检测设备...');
    try {
        const data = await captureApi('/api/capture/device');
        const devices = data.devices || [];
        if (devices.length === 0) {
            captureSerial = null;
            document.getElementById('capture-device-info').textContent = '未检测到已授权设备';
            setCaptureCertStatus(null);
            captureLog('未检测到设备，请检查 USB 调试与授权弹窗');
            return;
        }
        const device = devices[0];
        captureSerial = device.serial;
        document.getElementById('capture-device-info').textContent =
            `${device.serial}${device.model ? ` / ${device.model}` : ''}`;
        setCaptureCertStatus(device.cert);
        const certText = device.cert && device.cert.installed
            ? `证书已安装（${device.cert.path || device.cert.hash}）`
            : (device.cert && device.cert.error ? `证书检测失败：${device.cert.error}` : '证书未安装');
        captureLog(`检测到 ${devices.length} 台设备，使用 ${captureSerial}；${certText}`);
    } catch (err) {
        if (!handleCaptureConfigError(err, '检测设备')) {
            captureLog(`检测失败：${err.message}`);
            setCaptureCertStatus(null);
        }
    } finally {
        setCaptureBusy(false);
    }
}

async function openCaptureModal() {
    const modal = document.getElementById('capture-modal');
    if (!modal) return;
    modal.classList.add('open');
    document.getElementById('capture-log').textContent = '';
    captureShownLog = 0;
    captureSerial = null;
    document.getElementById('capture-device-info').textContent = '未检测';
    document.getElementById('capture-stop-btn').style.display = 'none';
    setCaptureCertStatus(null);
    captureLog('打开弹窗，自动检测设备...');
    detectCaptureDevice();
}

async function closeCaptureModal() {
    const modal = document.getElementById('capture-modal');
    if (!modal) return;
    const stopButton = document.getElementById('capture-stop-btn');
    const running = stopButton && stopButton.style.display !== 'none';
    if (running && !window.confirm('抓包仍在进行，关闭弹窗会停止抓包，确定？')) return;
    stopCapturePolling();
    if (running) {
        try { await captureApi('/api/capture/stop', {method: 'POST'}); } catch (err) { /* 忽略 */ }
    }
    modal.classList.remove('open');
}

function initUserDataTools() {
    const importButton = document.getElementById('import-user-data-btn');
    const fileInput = document.getElementById('import-user-file');
    const captureButton = document.getElementById('capture-user-data-btn');
    if (!importButton || !fileInput || !captureButton) return;

    importButton.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        importButton.disabled = true;
        importButton.textContent = '导入中...';
        try {
            const content = await file.text();
            const postImport = (confirm) => fetch('/api/user/import', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({content, filename: file.name, confirm})
            });
            let response = await postImport(false);
            let data = await response.json().catch(() => ({}));
            if (response.status === 409 && data.requiresConfirmation) {
                const confirmed = window.confirm(
                    `文件内数据时间：${data.incomingTimeText}\n` +
                    `本地数据时间：${data.localTimeText}\n\n` +
                    '该文件比本地数据更早，确定要用它覆盖本地数据吗？'
                );
                if (!confirmed) return;
                response = await postImport(true);
                data = await response.json().catch(() => ({}));
            }
            if (!response.ok) {
                throw new Error(data.error || `请求失败（${response.status}）`);
            }
            alert(`用户数据导入成功（数据时间：${data.dataTimeText || '未知'}），页面将刷新以加载新数据`);
            location.reload();
        } catch (err) {
            alert(`导入失败：${err.message}`);
        } finally {
            importButton.disabled = false;
            importButton.textContent = '导入用户数据';
            fileInput.value = '';
        }
    });

    captureButton.addEventListener('click', openCaptureModal);

    const modal = document.getElementById('capture-modal');
    if (modal) {
        modal.querySelector('.capture-modal-overlay').addEventListener('click', closeCaptureModal);
        document.getElementById('capture-modal-close').addEventListener('click', closeCaptureModal);
    }

    document.getElementById('capture-detect-btn')?.addEventListener('click', detectCaptureDevice);

    document.getElementById('capture-cert-btn')?.addEventListener('click', async () => {
        if (!captureSerial) {
            captureLog('请先检测设备');
            return;
        }
        setCaptureBusy(true);
        captureLog('正在生成并安装证书...');
        try {
            const data = await captureApi('/api/capture/cert', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({serial: captureSerial})
            });
            captureLog(`证书安装完成：${data.hash}`);
            setCaptureCertStatus(data.cert || {installed: true, hash: data.hash});
        } catch (err) {
            if (!handleCaptureConfigError(err, '安装证书')) {
                captureLog(`安装证书失败：${err.message}`);
            }
        } finally {
            setCaptureBusy(false);
        }
    });

    document.getElementById('capture-start-btn')?.addEventListener('click', async () => {
        if (!captureSerial) {
            captureLog('请先检测设备');
            return;
        }
        setCaptureBusy(true);
        captureLog('正在启动抓包代理...');
        try {
            await captureApi('/api/capture/start', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({serial: captureSerial})
            });
            captureShownLog = 0;
            document.getElementById('capture-stop-btn').style.display = 'inline-block';
            captureLog('抓包已启动，请在设备上打开游戏并登录');
            pollCaptureStatus();
        } catch (err) {
            if (!handleCaptureConfigError(err, '启动抓包')) {
                captureLog(`启动抓包失败：${err.message}`);
            }
        } finally {
            setCaptureBusy(false);
        }
    });

    document.getElementById('capture-stop-btn')?.addEventListener('click', async () => {
        stopCapturePolling();
        try {
            await captureApi('/api/capture/stop', {method: 'POST'});
            captureLog('抓包已停止');
        } catch (err) {
            captureLog(`停止抓包失败：${err.message}`);
        }
        document.getElementById('capture-stop-btn').style.display = 'none';
    });
}

function renderAppVersion(info, dataStatus) {
    const versionEl = document.getElementById('app-version');
    const dataEl = document.getElementById('app-data-time');
    const badge = document.getElementById('app-version-badge');
    if (versionEl) {
        const commit = info && info.commit && info.commit !== 'unknown'
            ? ` (${info.commit}${info.dirty ? '-dirty' : ''})`
            : '';
        versionEl.textContent = `v${(info && info.version) || window.__APP_VERSION__ || '?'}${commit}`;
    }
    const dataTime = dataStatus && dataStatus.dataUpdatedAt;
    if (dataEl) {
        dataEl.textContent = dataTime
            ? `数据更新于 ${new Date(dataTime).toLocaleString('zh-CN', {hour12: false})}`
            : '';
    }
    if (badge) {
        badge.title = [
            info && info.buildTime ? `构建时间：${new Date(info.buildTime).toLocaleString('zh-CN', {hour12: false})}` : '',
            window.__ASSET_VERSION__ ? `资源版本：${window.__ASSET_VERSION__}` : ''
        ].filter(Boolean).join('\n');
    }
}

async function initAppVersion() {
    let info = {
        version: window.__APP_VERSION__,
        commit: window.__BUILD_COMMIT__,
        buildTime: window.__BUILD_TIME__,
        dirty: false
    };
    let status = null;
    try {
        const response = await fetch('/api/version', {cache: 'no-store'});
        if (response.ok) info = await response.json();
    } catch (err) {
        // 使用 index.html 注入的版本信息兜底
    }
    try {
        const response = await fetch('/api/data-status', {cache: 'no-store'});
        if (response.ok) status = await response.json();
    } catch (err) {
        // 数据时间不可用时只显示版本
    }
    renderAppVersion(info, status);
}

initAppVersion();
initUserDataTools();
initLocalConfig();
