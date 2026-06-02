import { BOND_CE_TRAIT_MAP, traitNameMap } from './modules/constants.js';
import { filterServantsByCriteria, servantComparator, getAllServantTraits, getTraitDisplayName, getTraitTooltipHTML, getValidCostumes } from './modules/utils.js';
import { cacheBondCETraits } from './modules/bondMath.js';

// 全局变量
export let allServants = [];
window.allServants = allServants;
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
        fetch(`/api/servants?t=${Date.now()}`).then(response => response.json()),
        fetch(`/api/user?t=${Date.now()}`).then(response => response.json()).catch(err => {
            console.warn('加载用户数据失败:', err.message);
            return null; // 返回 null 表示用户数据加载失败
        })
    ])
        .then(([servants, user]) => {
            if (servants && Array.isArray(servants)) {
                // 预计算和缓存数据，提升筛选和搜索性能
                allServants = servants.map(servant => {
                    const extractedTraits = getAllServantTraits(servant);
                    servant._cachedTraits = extractedTraits.traits;
                    servant._cachedTraitSources = extractedTraits.traitSources;
                    servant._searchString = `${servant.id}|${servant.collectionNo}|${servant.name}`.toLowerCase();
                    return servant;
                });
                window.allServants = allServants;
                filteredServants = [...allServants]; // 初始时显示所有从者

                // 设置默认排序：按 No.倒序
                currentSortColumn = 'no';
                currentSortDirection = 'desc';

                collectTraits(); // 收集所有特性
                populateFilters(); // 填充筛选选项
                bindFilterEvents(); // 绑定筛选事件
                bindSelectAllEvents(); // 绑定全选/反选事件
                bindFilterSectionEvents(); // 绑定筛选分组折叠展开事件

                // 设置默认筛选：选中"拥有"选项
                filters.owned.add('owned');
                // 找到"拥有"选项并添加 selected 类
                const ownedOption = document.querySelector('#owned-filters .filter-option[data-value="owned"]');
                if (ownedOption) {
                    ownedOption.classList.add('selected');
                }

                // 应用筛选
                applyFilters();

                // 自动缓存牵绊礼装特性条件的每一项
                if (typeof cacheBondCETraits === 'function') {
                    cacheBondCETraits(allServants);
                }

                // 如果有用户数据，存储到全局变量供后续使用
                if (user) {
                    window.masterUser = user;
                }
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

    // 绑定组队牵绊规划按钮事件
    const teamBondPlannerBtn = document.getElementById('team-bond-planner-btn');
    if (teamBondPlannerBtn) {
        teamBondPlannerBtn.addEventListener('click', openTeamBondPanel);
    }

    // 绑定组队面板切换按钮事件
    const teamBondPanelToggleBtn = document.getElementById('team-bond-panel-toggle');
    if (teamBondPanelToggleBtn) {
        teamBondPanelToggleBtn.addEventListener('click', toggleTeamBondPanel);
    }

    // 新增：为从者列表容器绑定“标记升满”与“撤销”的事件委托
    const servantListContainer = document.getElementById('servant-list');
    if (servantListContainer && !servantListContainer._isEventBound) {
        servantListContainer._isEventBound = true;
        servantListContainer.addEventListener('click', async (e) => {
            const target = e.target;

            // 1. 响应“标记升满”点击交互 (二次确认免弹窗逻辑)
            if (target.classList.contains('mark-upgrade-btn')) {
                const svtId = target.dataset.svtId;
                const nextRank = Number(target.dataset.nextRank);
                const nextExp = Number(target.dataset.nextExp);

                if (!target.classList.contains('pending-confirm')) {
                    // 复位全表格所有其他处于待确认状态的标记按钮以防冲突
                    document.querySelectorAll('.mark-upgrade-btn.pending-confirm').forEach(btn => {
                        if (btn !== target) {
                            btn.classList.remove('pending-confirm');
                            btn.textContent = '标记升满';
                            if (btn._confirmTimeout) clearTimeout(btn._confirmTimeout);
                        }
                    });

                    target.classList.add('pending-confirm');
                    target.textContent = '确认升满？';
                    // 记录标记为待确认状态的时间戳以作防抖
                    target._confirmActivatedTime = Date.now();

                    // 开启 3 秒重置保护机制
                    target._confirmTimeout = setTimeout(() => {
                        target.classList.remove('pending-confirm');
                        target.textContent = '标记升满';
                    }, 3000);
                } else {
                    // 二次确认，必须间隔至少 300 毫秒以防止连击/重复分发的事件直接击穿
                    const activatedTime = target._confirmActivatedTime || 0;
                    if (Date.now() - activatedTime < 300) {
                        return;
                    }

                    if (target._confirmTimeout) clearTimeout(target._confirmTimeout);
                    target.disabled = true;
                    target.textContent = '⏱️ 处理中...';

                    try {
                        const response = await fetch('/api/mark-friendship', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                svtId: svtId,
                                friendshipRank: nextRank,
                                friendship: nextExp
                            })
                        });

                        const result = await response.json();
                        if (result.success) {
                            await refreshServantsData();
                        } else {
                            alert('标记失败: ' + (result.error || '未知错误'));
                            target.disabled = false;
                            target.classList.remove('pending-confirm');
                            target.textContent = '标记升满';
                        }
                    } catch (err) {
                        console.error('标记网络请求失败:', err);
                        alert('网络请求失败，请稍后重试');
                        target.disabled = false;
                        target.classList.remove('pending-confirm');
                        target.textContent = '标记升满';
                    }
                }
            }

            // 2. 响应“撤销”点击交互
            if (target.classList.contains('cancel-mark-btn')) {
                const svtId = target.dataset.svtId;
                target.disabled = true;
                target.textContent = '⏱️ 撤销中...';

                try {
                    const response = await fetch('/api/mark-friendship', {
                        method: 'DELETE',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ svtId: svtId })
                    });

                    const result = await response.json();
                    if (result.success) {
                        await refreshServantsData();
                    } else {
                        alert('撤销失败: ' + (result.error || '未知错误'));
                        target.disabled = false;
                        target.textContent = '撤销';
                    }
                } catch (err) {
                    console.error('撤销网络请求失败:', err);
                    alert('网络请求失败，请稍后重试');
                    target.disabled = false;
                    target.textContent = '撤销';
                }
            }
        });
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
        const response = await fetch(`/api/servants?t=${Date.now()}`);
        const servants = await response.json();
        if (servants && Array.isArray(servants)) {
            allServants = servants.map(servant => {
                const extractedTraits = getAllServantTraits(servant);
                servant._cachedTraits = extractedTraits.traits;
                servant._cachedTraitSources = extractedTraits.traitSources;
                servant._searchString = `${servant.id}|${servant.collectionNo}|${servant.name}`.toLowerCase();
                return servant;
            });
            window.allServants = allServants;
            filteredServants = [...allServants];
            
            if (typeof cacheBondCETraits === 'function') {
                cacheBondCETraits(allServants);
            }
            applyFilters(keepPage);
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

    // 搜索筛选
    servantSearchInput.addEventListener('input', function () {
        filters.search = this.value.trim();
        applyFilters();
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

    // 重置数据并应用默认排序（按序号倒序）
    filteredServants = [...allServants];
    // 应用默认排序：按 collectionNo 倒序
    filteredServants.sort((a, b) => {
        const valueA = a.collectionNo;
        const valueB = b.collectionNo;
        let comparison;
        if (valueA < valueB) comparison = -1;
        else if (valueA > valueB) comparison = 1;
        else comparison = 0;
        // 由于是倒序，返回 -comparison
        return -comparison;
    });
    filterSummary.textContent = '当前显示: 全部从者';
    currentPage = 1;
    showPage(currentPage);
    setupPagination();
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
                        <th onclick="sortTable('friendshipRank')" id="sort-header-friendshipRank" class="sortable" colspan="2">牵绊等级<span class="sort-indicator"></span></th>
                        <th onclick="sortTable('nextFriendship')" id="sort-header-nextFriendship" class="sortable">下一级所需牵绊<span class="sort-indicator"></span></th>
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

        // 获取从者的牵绊值、牵绊等级、牵绊等级开放次数和升级至下一级所需牵绊
        const friendship = servant.friendship || 0;
        const friendshipRank = servant.friendshipRank || 0;
        const friendshipExceedCount = servant.friendshipExceedCount || 0;
        const status = servant.status || '0'; // 获取从者状态

        // 检查从者是否已拥有（status为2表示拥有）
        const isOwned = status === '2';

        // 计算升级至下一级所需牵绊值
        const bondGrowth = servant.bondGrowth || [];
        let nextFriendship = '-';

        // 确定牵绊等级显示文本
        let friendshipRankDisplay = '-';

        // 初始化diamonds变量
        let diamonds = '';

        // 检查是否存在未开放的等级
        const rankDiff = friendshipRank - friendshipExceedCount;

        if (isOwned) {
            // 从者已拥有，显示正常的牵绊信息

            // 检查是否存在未开放的等级
            const rankDiff = friendshipRank - friendshipExceedCount;

            // 只有当尚未达到绝对满级（15级）时，才能触发“待开放”锁等级状态
            if (rankDiff >= 10 && (bondGrowth.length === 0 || friendshipRank < bondGrowth.length)) {
                // 牵绊等级已达到但未开放下一级成长，显示为 "当前等级/当前等级" 格式
                const denominator = friendshipRank; // 斜线后的数字
                diamonds = '';
                if (denominator <= 10) {
                    // 对于y<=10的，菱形总数为y，分成两行显示，每行最多5个，左对齐
                    const firstRowDiamonds = Math.min(denominator, 5);
                    const secondRowDiamonds = Math.max(0, denominator - 5);

                    diamonds = '<div class="friendship-rank-10-container">';

                    // 第一行
                    diamonds += '<div class="diamond-rank-row">';
                    for (let i = 0; i < firstRowDiamonds; i++) {
                        if (i < friendshipRank) {
                            const levelClass = i < 10 ? `level-${i + 1}` : '';
                            diamonds += `<span class="diamond-rank filled ${levelClass}"></span>`;
                        } else {
                            diamonds += '<span class="diamond-rank"></span>';
                        }
                    }
                    diamonds += '</div>';

                    // 第二行
                    if (secondRowDiamonds > 0) {
                        diamonds += '<div class="diamond-rank-row">';
                        for (let i = 0; i < secondRowDiamonds; i++) {
                            const diamondIndex = 5 + i; // 第二行的索引从5开始
                            if (diamondIndex < friendshipRank) {
                                const levelClass = diamondIndex < 10 ? `level-${diamondIndex + 1}` : '';
                                diamonds += `<span class="diamond-rank filled ${levelClass}"></span>`;
                            } else {
                                diamonds += '<span class="diamond-rank"></span>';
                            }
                        }
                        diamonds += '</div>';
                    }

                    diamonds += '</div>';
                } else {
                    // 对于y大于10的，用一个大菱形表示10级，后面再跟y-10个小菱形，放在一行
                    diamonds = '<div class="diamond-rank-container">';
                    diamonds += '<div class="diamond-rank-row">';

                    // 大菱形代表前10级，如果当前等级>=10则上色，否则不上色
                    if (friendshipRank >= 10) {
                        diamonds += '<span class="diamond-rank large filled level-10"></span>';
                    } else {
                        const levelClass = friendshipRank > 0 ? `level-${friendshipRank}` : '';
                        diamonds += `<span class="diamond-rank large filled ${levelClass}"></span>`;
                    }

                    // 小菱形代表10级之后的等级，如果当前等级>=10+i则上色，否则不上色
                    for (let i = 0; i < denominator - 10; i++) {
                        if (friendshipRank >= 10 + i) {
                            const levelClass = `level-${(i % 10) + 1}`; // 循环使用1-10的等级
                            diamonds += `<span class="diamond-rank filled ${levelClass}"></span>`;
                        } else {
                            diamonds += '<span class="diamond-rank"></span>';
                        }
                    }

                    diamonds += '</div></div>';
                }

                friendshipRankDisplay = `<span class="current-rank">${friendshipRank}</span>/${friendshipRank} <span class="pending-indicator">待开放</span> ${diamonds}`;
            } else {
                // 牵绊等级未达到需要开放的等级或已开放，使用文字显示
                let rankText = '';
                let denominator = 0; // 斜线后的数字

                if (bondGrowth.length > 0 && friendshipRank >= bondGrowth.length) {
                    // 如果牵绊等级已达到最高等级，则显示为"数字/数字"格式并附加MAX标识
                    denominator = bondGrowth.length;
                    rankText = `<span class="current-rank">${friendshipRank}</span>/${denominator} <span class="max-indicator">MAX</span>`;
                } else if (bondGrowth.length > 0 && friendshipRank < bondGrowth.length) {
                    // 根据当前等级决定显示格式：10级以下显示"当前/10"，10级以上显示"当前/下一级"
                    if (friendshipRank < 10) {
                        denominator = 10;
                    } else {
                        denominator = friendshipRank + 1;
                    }
                    rankText = `<span class="current-rank">${friendshipRank}</span>/${denominator}`;
                } else {
                    // 其他情况显示当前等级数字
                    rankText = friendshipRank;
                    denominator = 0;
                }

                // 计算进度百分比
                let progressPercent = 0;
                let isOneAwayFromNext = false;
                if (bondGrowth.length > 0 && friendshipRank < bondGrowth.length && rankDiff < 10) {
                    // 下一等级需要的总牵绊值
                    const nextLevelTotal = bondGrowth[friendshipRank] || 0;

                    // 升级至下一级还需要的牵绊值
                    const remainingFriendship = Math.max(0, nextLevelTotal - friendship);

                    // 计算进度百分比
                    // 分母是下一级的累加值减去当前等级的累加值
                    const currentLevelTotal = friendshipRank > 0 ? bondGrowth[friendshipRank - 1] || 0 : 0;
                    const levelRange = nextLevelTotal - currentLevelTotal;
                    // 分子是当前牵绊值减去当前等级的累加值
                    const currentProgress = friendship - currentLevelTotal;

                    if (remainingFriendship > 0 && levelRange > 0) {
                        // 计算当前进度百分比，确保不超过100%
                        progressPercent = Math.min(100, Math.max(0, parseFloat((currentProgress / levelRange * 100).toFixed(2))));

                        // 只显示数值，不显示进度条
                        nextFriendship = `${remainingFriendship}`;
                    } else {
                        nextFriendship = `${remainingFriendship}`;
                    }

                    // 检查是否还有下一级可以提升（即friendshipRank < bondGrowth.length）
                    isOneAwayFromNext = (friendshipRank < bondGrowth.length);
                } else {
                    nextFriendship = `-`;
                }

                // 生成菱形显示
                diamonds = '';
                if (denominator > 0) {
                    let hasPartiallyFilled = false;

                    if (denominator <= 10) {
                        // 对于y<=10的，菱形总数为y，分成两行显示，每行最多5个，左对齐
                        const firstRowDiamonds = Math.min(denominator, 5);
                        const secondRowDiamonds = Math.max(0, denominator - 5);

                        diamonds = '<div class="friendship-rank-10-container">';

                        // 第一行
                        diamonds += '<div class="diamond-rank-row">';
                        for (let i = 0; i < firstRowDiamonds; i++) {
                            if (i < friendshipRank) {
                                const levelClass = i < 10 ? `level-${i + 1}` : '';
                                diamonds += `<span class="diamond-rank filled ${levelClass}"></span>`;
                            } else {
                                // 检查是否需要部分填充这个菱形
                                if (isOneAwayFromNext && !hasPartiallyFilled) {
                                    // 部分填充第一个未填充的菱形，使用对应等级的颜色和实际进度百分比
                                    const levelClass = (i < 10) ? `level-${i + 1}` : '';
                                    diamonds += `<span class="diamond-rank partially-filled ${levelClass}" style="background: linear-gradient(225deg, #666666 0%, #666666 calc(${100 - progressPercent}%), transparent calc(${100 - progressPercent}%), transparent 100%), radial-gradient(circle, #FFFFFF, var(--level-color, #666666));"></span>`;
                                    hasPartiallyFilled = true;
                                } else {
                                    diamonds += '<span class="diamond-rank"></span>';
                                }
                            }
                        }
                        diamonds += '</div>';

                        // 第二行
                        if (secondRowDiamonds > 0) {
                            diamonds += '<div class="diamond-rank-row">';
                            for (let i = 0; i < secondRowDiamonds; i++) {
                                const diamondIndex = 5 + i; // 第二行的索引从5开始
                                if (diamondIndex < friendshipRank) {
                                    const levelClass = diamondIndex < 10 ? `level-${diamondIndex + 1}` : '';
                                    diamonds += `<span class="diamond-rank filled ${levelClass}"></span>`;
                                } else {
                                    // 检查是否需要部分填充这个菱形
                                    if (isOneAwayFromNext && !hasPartiallyFilled) {
                                        // 部分填充第一个未填充的菱形，使用对应等级的颜色和实际进度百分比
                                        const levelClass = (diamondIndex < 10) ? `level-${diamondIndex + 1}` : '';
                                        diamonds += `<span class="diamond-rank partially-filled ${levelClass}" style="background: linear-gradient(225deg, #666666 0%, #666666 calc(${100 - progressPercent}%), transparent calc(${100 - progressPercent}%), transparent 100%), radial-gradient(circle, #FFFFFF, var(--level-color, #666666));"></span>`;
                                        hasPartiallyFilled = true;
                                    } else {
                                        diamonds += '<span class="diamond-rank"></span>';
                                    }
                                }
                            }
                            diamonds += '</div>';
                        }

                        diamonds += '</div>';
                    } else {
                        // 对于y大于10的，用一个大菱形表示10级，后面再跟y-10个小菱形，放在一行
                        diamonds = '<div class="diamond-rank-container">';
                        diamonds += '<div class="diamond-rank-row">';

                        // 大菱形代表前10级，如果当前等级>=10则上色，否则不上色
                        if (friendshipRank >= 10) {
                            // 前10级使用特定颜色
                            diamonds += '<span class="diamond-rank large filled level-10"></span>';
                        } else {
                            const levelClass = friendshipRank > 0 ? `level-${friendshipRank}` : '';
                            diamonds += `<span class="diamond-rank large filled ${levelClass}"></span>`;
                        }

                        // 小菱形代表10级后的等级，逐个判断是否需要上色
                        for (let i = 0; i < denominator - 10; i++) {
                            const diamondIndex = 10 + i; // 小菱形的索引从10开始
                            if (diamondIndex < friendshipRank) {
                                // 根据等级数设置不同的颜色
                                const levelClass = `level-${(i % 10) + 1}`; // 循环使用1-10的等级
                                diamonds += `<span class="diamond-rank filled ${levelClass}"></span>`;
                            } else {
                                // 检查是否需要部分填充这个菱形
                                if (isOneAwayFromNext && !hasPartiallyFilled) {
                                    // 部分填充第一个未填充的菱形，使用对应等级的颜色和实际进度百分比
                                    const levelClass = `level-${(i % 10) + 1}`; // 循环使用1-10的等级
                                    diamonds += `<span class="diamond-rank partially-filled ${levelClass}" style="background: linear-gradient(225deg, #666666 0%, #666666 calc(${100 - progressPercent}%), transparent calc(${100 - progressPercent}%), transparent 100%), radial-gradient(circle, #FFFFFF, var(--level-color, #666666));"></span>`;
                                    hasPartiallyFilled = true;
                                } else {
                                    diamonds += '<span class="diamond-rank"></span>';
                                }
                            }
                        }
                        diamonds += '</div>';
                        diamonds += '</div>';
                    }
                }
            }
        } else {
            // 从者未拥有，牵绊相关显示都不适用
            nextFriendship = '-';
            friendshipRankDisplay = '-';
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
                    <td>${isOwned ? `${(() => {
                let denominator;
                if (bondGrowth.length > 0 && friendshipRank >= bondGrowth.length) {
                    denominator = bondGrowth.length;
                } else if (rankDiff >= 10) {
                    denominator = friendshipRank;
                } else if (bondGrowth.length > 0 && friendshipRank < 10) {
                    denominator = 10;
                } else if (bondGrowth.length > 0) {
                    denominator = friendshipRank + 1;
                } else {
                    denominator = friendshipRank;
                }
                return `<span class="current-rank">${friendshipRank}</span>/${denominator}`;
            })()}<br>${((bondGrowth.length > 0 && friendshipRank >= bondGrowth.length) ? '<span class="max-indicator">MAX</span>' : (rankDiff >= 10 ? '<span class="pending-indicator">待开放</span>' : ''))}${servant.isMarkedUpgrade ? '<br><span class="marked-badge">已标记</span>' : ''}` : '-'}</td>
                    <td>${isOwned ? diamonds : '-'}</td>
                    <td style="white-space: nowrap;">${isOwned ? (servant.isMarkedUpgrade ? `<span style="color: #fa8c16; font-weight: bold;">已标记</span> <button class="cancel-mark-btn" data-svt-id="${servant.id}">撤销</button>` : `${nextFriendship}${(() => {
                if (bondGrowth.length > 0 && friendshipRank < bondGrowth.length && rankDiff < 10) {
                    const targetRank = friendshipRank < 10 ? 10 : friendshipRank + 1;
                    const targetExp = bondGrowth[targetRank - 1] || 0;
                    return ` <button class="mark-upgrade-btn" data-svt-id="${servant.id}" data-next-rank="${targetRank}" data-next-exp="${targetExp}">标记升满</button>`;
                }
                return '';
            })()}`) : '-'}</td>
                `;

        // 创建图像元素并设置错误处理
        const img = document.createElement('img');
        img.className = 'servant-image';
        img.src = localImagePath;
        img.alt = servant.name;
        img.loading = 'lazy'; // 延迟加载图像
        img.onerror = function (event) {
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

// 组队牵绊规划面板相关函数
let teamBondPanelOpen = false;

// 打开组队牵绊规划面板
function openTeamBondPanel() {
    const panel = document.getElementById('team-bond-panel');
    if (panel) {
        panel.classList.add('active');
        teamBondPanelOpen = true;
    }
}

// 关闭组队牵绊规划面板
function closeTeamBondPanel() {
    const panel = document.getElementById('team-bond-panel');
    if (panel) {
        panel.classList.remove('active');
        teamBondPanelOpen = false;
    }
}

// 切换组队牵绊规划面板
function toggleTeamBondPanel() {
    const panel = document.getElementById('team-bond-panel');
    if (panel) {
        if (teamBondPanelOpen) {
            closeTeamBondPanel();
        } else {
            openTeamBondPanel();
        }
    }
}

// 点击遮罩层关闭面板
function handleTeamBondPanelOverlayClick(event) {
    if (event.target.classList.contains('team-bond-panel-overlay')) {
        closeTeamBondPanel();
    }
}

// 添加遮罩层点击事件监听
const teamBondPanel = document.getElementById('team-bond-panel');
if (teamBondPanel) {
    teamBondPanel.addEventListener('click', handleTeamBondPanelOverlayClick);
}

// 暴露刷新数据方法至全局，供组队规划器同步使用
window.refreshServantsData = refreshServantsData;

