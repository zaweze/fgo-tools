import { traitNameMap, DEFAULT_BOND_INITIAL_CAP, BOND_INITIAL_CAP_OVERRIDES } from './constants.js';
import { matchesBondCETrait } from './bondBonusRules.js';

// ==================== 牵绊等级上限计算 ====================

/**
 * 获取从者当前已开放的牵绊等级上限
 * 常规从者初始上限为 10 级，每「突破」一次上限 +1；初始上限低于 10 级的从者（如玛修）
 * 其突破次数从各自的初始上限起算（见 BOND_INITIAL_CAP_OVERRIDES）
 * @param {Object} servant - 从者数据
 * @returns {number} 已开放的牵绊等级上限
 */
export function getBondOpenCap(servant) {
    if (!servant) return 0;

    const exceedCount = Number(servant.friendshipExceedCount) || 0;
    const initialCap = BOND_INITIAL_CAP_OVERRIDES[String(servant.id)] ?? DEFAULT_BOND_INITIAL_CAP;
    const cap = initialCap + exceedCount;

    // 不超过数据中存在的最高牵绊等级（无 bondGrowth 数据时不做裁剪）
    const bondGrowth = servant.bondGrowth || [];
    return bondGrowth.length > 0 ? Math.min(cap, bondGrowth.length) : cap;
}

/**
 * 判断从者是否处于「待开放」状态：已达当前开放上限，但更高的牵绊等级尚未开放
 * @param {Object} servant - 从者数据
 * @returns {boolean}
 */
export function isBondPendingOpen(servant) {
    if (!servant) return false;

    const friendshipRank = Number(servant.friendshipRank) || 0;
    const bondGrowth = servant.bondGrowth || [];

    // 已达到绝对满级时属于 MAX，而不是待开放
    if (bondGrowth.length > 0 && friendshipRank >= bondGrowth.length) return false;

    return friendshipRank >= getBondOpenCap(servant);
}

/**
 * 「标记升满」的目标等级与目标经验（图鉴列表与组队面板共用）
 *
 * 目标必须严格高于当前等级：标记值不大于游戏数据时会在服务端被判为失效并清理，
 * 所以不可升级 / 待开放 / 已满级一律返回 null，调用方据此隐藏入口。
 * @param {Object} servant - 从者数据
 * @returns {{targetRank:number, targetExp:number}|null}
 */
export function getBondMarkTarget(servant) {
    if (!servant) return null;

    const bondGrowth = servant.bondGrowth || [];
    const friendshipRank = Number(servant.friendshipRank) || 0;

    if (bondGrowth.length === 0 || friendshipRank >= bondGrowth.length) return null;
    if (isBondPendingOpen(servant)) return null;

    // 首次标记一律推到 10 级，之后每次只推高一级，且不超过已开放上限
    const targetRank = Math.min(getBondOpenCap(servant), friendshipRank < 10 ? 10 : friendshipRank + 1);
    if (targetRank <= friendshipRank) return null;

    return {
        targetRank: targetRank,
        // bondGrowth 为累计经验，达到 targetRank 所需即第 targetRank 项的累计值
        targetExp: bondGrowth[targetRank - 1] || 0
    };
}

// ==================== 从者特性解析与显示工具 ====================

// 获取从者的所有特性（包括 traits、traitAdd、costume、ascension）
// 返回对象包含：traits 数组（特性名列表）和 traitSources Map（特性来源映射，支持多个来源）
export function getAllServantTraits(servant) {
    const allTraits = [];
    const traitSources = new Map(); // 使用 Map 记录每个特性的所有来源

    // 1. 收集基础 traits 字段
    if (servant.traits && Array.isArray(servant.traits)) {
        servant.traits.forEach(trait => {
            if (trait.name) {
                allTraits.push(trait.name);
                if (!traitSources.has(trait.name)) {
                    traitSources.set(trait.name, []);
                }
                traitSources.get(trait.name).push('base'); // 基础特性
            }
        });
    }

    // 2. 收集 traitAdd 字段（只包含 eventId === 0 的项）
    if (servant.traitAdd && Array.isArray(servant.traitAdd)) {
        servant.traitAdd.forEach(item => {
            if (item.eventId === 0 && item.trait && Array.isArray(item.trait)) {
                item.trait.forEach(traitObj => {
                    if (traitObj && typeof traitObj.name === 'string') {
                        allTraits.push(traitObj.name);
                        if (!traitSources.has(traitObj.name)) {
                            traitSources.set(traitObj.name, []);
                        }
                        traitSources.get(traitObj.name).push('traitAdd'); // traitAdd 特性
                    }
                });
            }
        });
    }

    // 3. 收集 individuality/costume 中的特性
    if (servant.ascensionAdd && servant.ascensionAdd.individuality &&
        servant.ascensionAdd.individuality.costume) {
        const costumeData = servant.ascensionAdd.individuality.costume;
        Object.entries(costumeData).forEach(([costumeId, traits]) => {
            if (traits && Array.isArray(traits)) {
                traits.forEach(trait => {
                    const traitName = typeof trait === 'string' ? trait : (trait && trait.name);
                    if (traitName) {
                        allTraits.push(traitName);
                        // 灵衣名取自 servant.costume[costumeId].shortName，部分从者（如 Ｕ－奥尔加玛丽）该字段为空，
                        // 此时只能给个空标识让展示层降级描述，不能回退成 costume id（那串数字对用户毫无意义）
                        const costume = servant.costume && servant.costume[costumeId];
                        const costumeName = costume && costume.shortName ? costume.shortName.trim() : '';
                        // 只有当该特性在 base 和 traitAdd 中都没有时，才标记为 costume 特性
                        const sources = traitSources.get(traitName) || [];
                        const hasBaseOrTraitAdd = sources.includes('base') || sources.includes('traitAdd');
                        if (!hasBaseOrTraitAdd) {
                            if (!traitSources.has(traitName)) {
                                traitSources.set(traitName, []);
                            }
                            traitSources.get(traitName).push({ type: 'costume', name: costumeName });
                        }
                    }
                });
            }
        });
    }

    // 4. 收集 individuality/ascension 中的特性
    if (servant.ascensionAdd && servant.ascensionAdd.individuality &&
        servant.ascensionAdd.individuality.ascension) {
        const ascensionData = servant.ascensionAdd.individuality.ascension;
        Object.entries(ascensionData).forEach(([stage, traits]) => {
            if (traits && Array.isArray(traits)) {
                traits.forEach(trait => {
                    const traitName = typeof trait === 'string' ? trait : (trait && trait.name);
                    if (traitName) {
                        allTraits.push(traitName);
                        // 只有当该特性在 base 和 traitAdd 中都没有时，才标记为 ascension 特性
                        const sources = traitSources.get(traitName) || [];
                        const hasBaseOrTraitAdd = sources.includes('base') || sources.includes('traitAdd');
                        if (!hasBaseOrTraitAdd) {
                            if (!traitSources.has(traitName)) {
                                traitSources.set(traitName, []);
                            }
                            traitSources.get(traitName).push({ type: 'ascension', stage: stage });
                        }
                    }
                });
            }
        });
    }

    // 去重后返回
    return {
        traits: [...new Set(allTraits)],
        traitSources: traitSources
    };
}

// 生成带标记的特性显示文本
export function getTraitDisplayName(traitName, traitSource, useChinese = true) {
    // 如果没有来源信息或是基础特性，直接返回特性名
    if (!traitSource || traitSource === 'base') {
        return useChinese ? (traitNameMap[traitName] || traitName) : traitName;
    }

    // 如果是 traitAdd
    if (traitSource === 'traitAdd') {
        return useChinese ? (traitNameMap[traitName] || traitName) : traitName;
    }

    // 如果是 costume 特性
    if (typeof traitSource === 'object' && traitSource.type === 'costume') {
        const chineseName = useChinese ? (traitNameMap[traitName] || traitName) : traitName;
        // 数据里没有灵衣名时不要漏出内部 id，改用不带编号的描述
        return traitSource.name
            ? `${chineseName} [仅在灵衣${traitSource.name}下具有]`
            : `${chineseName} [仅在未命名灵衣形态下具有]`;
    }

    // 如果是 ascension 特性
    if (typeof traitSource === 'object' && traitSource.type === 'ascension') {
        const chineseName = useChinese ? (traitNameMap[traitName] || traitName) : traitName;
        const stage = parseInt(traitSource.stage);

        // 根据阶段返回不同的描述
        let stageDesc;
        if (stage === 0) {
            stageDesc = '第 1 阶段战斗形象';
        } else if (stage >= 1 && stage <= 2) {
            stageDesc = '第 2 阶段战斗形象';
        } else if (stage >= 3 && stage <= 4) {
            stageDesc = '第 3 阶段战斗形象';
        } else {
            // 其他阶段（如果有）使用通用描述
            stageDesc = `第${stage + 1}阶段战斗形象`;
        }

        return `${chineseName} [仅在${stageDesc}下具有]`;
    }

    // 默认返回
    return useChinese ? (traitNameMap[traitName] || traitName) : traitName;
}

// 生成特性来源提示 HTML
export function getTraitTooltipHTML(servant, filters) {
    const { traits, traitSources } = getAllServantTraits(servant);

    // 检查特性筛选分组是否有选择任何条件（不包括一般筛选分组）
    const hasTraitFilterSelected =
        filters.genders.size > 0 ||           // 性别
        filters.chaoticAlignments.size > 0 || // 阵营 1（秩序/混沌/中立）
        filters.otherAlignments.size > 0 ||   // 阵营 2（善/恶/中庸等）
        filters.attributes.size > 0 ||        // 副属性
        filters.otherTraits.size > 0 ||       // 其他特性
        filters.bondCe.size > 0;              // 牵绊礼装特性

    // 如果没有选择任何特性筛选条件，不显示提示
    if (!hasTraitFilterSelected) {
        return '';
    }

    // 收集所有选中的特性筛选条件
    const selectedTraits = new Set();
    filters.genders.forEach(trait => selectedTraits.add(trait));
    filters.chaoticAlignments.forEach(trait => selectedTraits.add(trait));
    filters.otherAlignments.forEach(trait => selectedTraits.add(trait));
    filters.attributes.forEach(trait => selectedTraits.add(trait));
    filters.otherTraits.forEach(trait => selectedTraits.add(trait));

    // 如果选择了牵绊礼装特性，也需要收集相关的特性
    if (filters.bondCe.size > 0) {
        // 对于牵绊礼装特性，我们需要检查它关联的特性
        if (filters.bondCe.has('hasCostume')) {
            selectedTraits.add('hasCostume');
        }
        if (filters.bondCe.has('havingAnimalsCharacteristics')) {
            selectedTraits.add('havingAnimalsCharacteristics');
        }
        if (filters.bondCe.has('livingHuman')) {
            selectedTraits.add('livingHuman');
        }
        if (filters.bondCe.has('lawfulAndGood')) {
            selectedTraits.add('alignmentLawful');
            selectedTraits.add('alignmentGood');
        }
        if (filters.bondCe.has('lawfulAndFemale')) {
            selectedTraits.add('alignmentLawful');
            selectedTraits.add('genderFemale');
        }
        if (filters.bondCe.has('starOrEvil')) {
            selectedTraits.add('attributeStar');
            selectedTraits.add('alignmentEvil');
        }
        if (filters.bondCe.has('chaoticAndSevenKnights')) {
            selectedTraits.add('alignmentChaotic');
            selectedTraits.add('standardClassServant');
        }
        // 术阶和骑阶是职阶筛选，不直接关联特性，所以不需要添加
    }

    // 筛选出有来源标记的特性（仅来自 costume 或 ascension 的特性）
    let markedTraits = traits.filter(traitName => {
        const sources = traitSources.get(traitName) || [];
        return sources.some(source =>
            source !== 'base' && source !== 'traitAdd'
        );
    });

    // 如果选择了特性筛选条件，则只显示选中的特性的特殊来源
    if (selectedTraits.size > 0) {
        markedTraits = markedTraits.filter(traitName => selectedTraits.has(traitName));
    } else {
        // 如果没有选中任何特定特性（如只选了术阶、骑阶、持有灵衣），则不显示提示
        return '';
    }

    // 如果没有标记的特性，返回空字符串
    if (markedTraits.length === 0) {
        return '';
    }

    // 生成提示 HTML（带容器类名）
    let tooltipHTML = '<div class="servant-trait-tooltip-container"><strong>特殊特性来源：</strong><ul>';
    markedTraits.forEach(traitName => {
        const sources = traitSources.get(traitName) || [];
        // 过滤出 costume 和 ascension 来源
        const markedSources = sources.filter(source =>
            source !== 'base' && source !== 'traitAdd'
        );

        // 为每个来源生成一行，并去重
        const displayedSources = new Set(); // 用于去重
        markedSources.forEach(source => {
            const displayName = getTraitDisplayName(traitName, source, true);
            // 只有当该显示文本未出现过才添加
            if (!displayedSources.has(displayName)) {
                tooltipHTML += `<li>${displayName}</li>`;
                displayedSources.add(displayName);
            }
        });
    });
    tooltipHTML += '</ul></div>';

    return tooltipHTML;
}

// ==================== 排序相关 ====================

// 通用排序函数
export function getSortValue(servant, column) {
    switch (column) {
        case 'no':
            return servant.collectionNo;
        case 'name':
            return servant.name.toLowerCase();
        case 'className':
            // 职阶排序：按照筛选条件上的顺序（正序）
            const classOrder = [
                'saber', 'archer', 'lancer', 'rider', 'caster',
                'assassin', 'berserker', 'shielder', 'ruler', 'avenger',
                'mooncancer', 'alterego', 'foreigner', 'pretender'
            ];
            const className = servant.className ? servant.className.toLowerCase() : '';
            const index = classOrder.indexOf(className);
            // 如果在指定顺序中，返回索引；否则返回一个较大的数，排在最后
            return index >= 0 ? index : classOrder.length;
        case 'rarity':
            return servant.rarity;
        case 'level':
        case 'np': {
            // 从者等级/宝具等级：未拥有或没有档案的从者不参与排序，始终排在最后
            if (String(servant.status || '0') !== '2' || !servant.profile) return Infinity;
            const value = column === 'level' ? servant.profile.level : servant.profile.np;
            return value == null ? Infinity : value;
        }
        case 'friendship':
            return servant.friendship || 0;
        case 'friendshipRank':
            return servant.friendshipRank || 0;
        case 'nextFriendship':
            // 获取从者状态
            const status = servant.status || '0';
            const isOwned = status === '2';

            if (isOwned) {
                // 从者已拥有，计算正常牵绊值
                const friendship = servant.friendship || 0;
                const currentRank = servant.friendshipRank || 0;
                const bondGrowth = servant.bondGrowth || [];

                if (bondGrowth.length > 0 && currentRank < bondGrowth.length) {
                    // 检查是否存在未开放的等级
                    if (!isBondPendingOpen(servant)) {
                        // 下一等级需要的总牵绊值
                        const nextLevelTotal = bondGrowth[currentRank] || 0;

                        // 升级至下一级还需要的牵绊值
                        return Math.max(0, nextLevelTotal - friendship);
                    } else {
                        // 处于待开放状态，使用无穷大表示不适用
                        return Infinity; // 使用无穷大表示不适用，确保在排序时排在最后
                    }
                } else if (bondGrowth.length > 0 && currentRank >= bondGrowth.length) {
                    // 如果牵绊等级已达到最高等级，则返回一个大数，表示已完成最高等级
                    return Infinity; // 使用无穷大表示已完成最高等级
                } else {
                    // 其他情况，如数据不完整
                    return Infinity; // 使用无穷大表示不适用，确保在排序时排在最后
                }
            } else {
                // 从者未拥有，牵绊相关显示都不适用
                return Infinity; // 使用无穷大表示不适用，确保在排序时排在最后
            }
        default:
            return 0;
    }
}

// 通用比较函数
export function compareValues(valueA, valueB, column) {
    // 特殊处理 nextFriendship 列，确保 Infinity 值（不适用）总是在最后
    if (column === 'nextFriendship') {
        if (valueA === Infinity && valueB === Infinity) {
            return 0; // 两个都是不适用，相等
        } else if (valueA === Infinity) {
            return 1; // A 是不适用，始终排在最后
        } else if (valueB === Infinity) {
            return -1; // B 是不适用，始终排在最后
        } else {
            // 两个都不是不适用，按正常逻辑比较
            if (typeof valueA === 'string' && typeof valueB === 'string') {
                return valueA.localeCompare(valueB);
            } else {
                if (valueA < valueB) return -1;
                else if (valueA > valueB) return 1;
                else return 0;
            }
        }
    } else if (column === 'className') {
        // 职阶列使用数字比较（因为 getSortValue 返回的是索引）
        if (valueA < valueB) return -1;
        else if (valueA > valueB) return 1;
        else return 0;
    } else {
        // 其他列的正常比较逻辑
        if (typeof valueA === 'string' && typeof valueB === 'string') {
            return valueA.localeCompare(valueB);
        } else {
            if (valueA < valueB) return -1;
            else if (valueA > valueB) return 1;
            else return 0;
        }
    }
}

// 牵绊等级排序（正序）：
// 1. 羁绊等级小 → 大
// 2. 同级时「待开放」优先
// 3. 同开放状态时，下一级所需牵绊值大的优先
// 不适用（Infinity/NaN，如未拥有或已满级）始终排在最后，不受方向影响。
function compareFriendshipRank(a, b, direction) {
    const rankA = Number(a?.friendshipRank) || 0;
    const rankB = Number(b?.friendshipRank) || 0;
    if (rankA !== rankB) {
        return direction === 'asc' ? rankA - rankB : rankB - rankA;
    }

    const pendingA = isBondPendingOpen(a);
    const pendingB = isBondPendingOpen(b);
    if (pendingA !== pendingB) {
        const comparison = pendingA ? -1 : 1;
        return direction === 'asc' ? comparison : -comparison;
    }

    const nextA = getSortValue(a, 'nextFriendship');
    const nextB = getSortValue(b, 'nextFriendship');
    const invalidA = nextA === Infinity || Number.isNaN(nextA);
    const invalidB = nextB === Infinity || Number.isNaN(nextB);
    if (invalidA || invalidB) {
        if (invalidA && invalidB) return 0;
        return invalidA ? 1 : -1;
    }

    const comparison = nextB - nextA; // 较大者在前
    return direction === 'asc' ? comparison : -comparison;
}

// 通用排序比较器
export function servantComparator(a, b, column, direction) {
    if (column === 'friendshipRank') {
        return compareFriendshipRank(a, b, direction);
    }

    const valueA = getSortValue(a, column);
    const valueB = getSortValue(b, column);

    // 「不适用」用 Infinity/NaN 表示，必须无视排序方向恒排最后：
    // 若先比较再按方向取反，降序会把它们翻到最前面
    const isNotApplicableA = valueA === Infinity || Number.isNaN(valueA);
    const isNotApplicableB = valueB === Infinity || Number.isNaN(valueB);
    if (isNotApplicableA || isNotApplicableB) {
        if (isNotApplicableA && isNotApplicableB) return 0;
        return isNotApplicableA ? 1 : -1;
    }

    let comparison = compareValues(valueA, valueB, column);

    return direction === 'asc' ? comparison : -comparison;
}

// 获取从者的有效灵衣列表（过滤掉名称为空的灵衣）
export function getValidCostumes(servant) {
    if (!servant.costume) return [];

    return Object.values(servant.costume).filter(costume =>
        costume.shortName && costume.shortName.trim() !== ''
    );
}

/**
 * 通用的从者筛选函数
 * @param {Array} servants - 待筛选的从者数组
 * @param {Object} filters - 筛选条件对象
 * @returns {Array} - 符合筛选条件的从者数组
 */
export function filterServantsByCriteria(servants, filters) {
    if (!servants || !Array.isArray(servants)) return [];

    return servants.filter(servant => {
        // 使用预计算并缓存的所有特性（如果有的话，否则回退到即时计算）
        const allServantTraits = servant._cachedTraits || getAllServantTraits(servant).traits;

        // 职阶筛选 (任一满足)
        if (filters.classes && filters.classes.size > 0) {
            // 特殊处理 beast 职阶（代表所有未明确列出的职阶）
            if (filters.classes.has('beast')) {
                const classOrder = [
                    'saber', 'archer', 'lancer', 'rider', 'caster',
                    'assassin', 'berserker', 'shielder', 'ruler', 'avenger',
                    'moonCancer', 'alterEgo', 'foreigner', 'pretender'
                ];
                // 如果从者的职阶不在指定列表中，则匹配 beast 条件
                if (!classOrder.includes(servant.className) &&
                    !filters.classes.has(servant.className)) {
                    // 通过 beast 条件
                } else if (!filters.classes.has(servant.className)) {
                    // 如果从者的职阶不在筛选条件中，则不匹配
                    return false;
                }
            } else {
                // 正常职阶筛选
                if (!filters.classes.has(servant.className)) {
                    return false;
                }
            }
        }

        // 稀有度筛选 (任一满足)
        if (filters.rarities && filters.rarities.size > 0 && !filters.rarities.has(String(servant.rarity))) {
            return false;
        }

        // 性别筛选 (任一满足)
        if (filters.genders && filters.genders.size > 0) {
            const hasMatchingGender = allServantTraits.some(trait => filters.genders.has(trait));
            if (!hasMatchingGender) {
                return false;
            }
        }

        // 属性 1 筛选 (任一满足)
        if (filters.chaoticAlignments && filters.chaoticAlignments.size > 0) {
            const hasMatchingAlignment = allServantTraits.some(trait => filters.chaoticAlignments.has(trait));
            if (!hasMatchingAlignment) {
                return false;
            }
        }

        // 属性 2 筛选 (任一满足)
        if (filters.otherAlignments && filters.otherAlignments.size > 0) {
            const hasMatchingAlignment = allServantTraits.some(trait => filters.otherAlignments.has(trait));
            if (!hasMatchingAlignment) {
                return false;
            }
        }

        // 副属性筛选 (任一满足)
        if (filters.attributes && filters.attributes.size > 0) {
            // 将属性值转换为对应的特性名称格式
            const attributeMap = {
                'attributeSky': 'attributeSky',
                'attributeEarth': 'attributeEarth',
                'attributeHuman': 'attributeHuman',
                'attributeStar': 'attributeStar',
                'attributeBeast': 'attributeBeast'
            };

            const attributeNames = Array.from(filters.attributes).map(attr => attributeMap[attr]);
            const hasMatchingAttribute = attributeNames.some(attrName =>
                allServantTraits.some(trait => trait === attrName));

            if (!hasMatchingAttribute) {
                return false;
            }
        }

        // 其他特性筛选 (任一满足)
        if (filters.otherTraits && filters.otherTraits.size > 0) {
            const hasMatchingTrait = allServantTraits.some(trait => filters.otherTraits.has(trait));
            if (!hasMatchingTrait) {
                return false;
            }
        }

        // 牵绊礼装特性筛选：命中判定一律走共享规则模块，与优化器、随机组队共用同一份实现
        if (filters.bondCe && filters.bondCe.size > 0) {
            for (const trait of filters.bondCe) {
                if (!matchesBondCETrait(trait, allServantTraits, servant.className, servant.id)) {
                    return false;
                }
            }
        }

        // 拥有状态筛选 (任一满足)
        if (filters.owned && filters.owned.size > 0) {
            const hasStatus = servant.status === '2'; // 根据 status 字段判断是否拥有，'2'表示拥有
            const isOwned = filters.owned.has('owned');
            const isNotOwned = filters.owned.has('not-owned');

            // 如果同时选择了"拥有"和"未拥有"，则不过滤（显示所有）
            if (filters.owned.size === 2) {
                // do nothing - show all
            }
            // 如果只选择了"拥有"，但该从者未拥有，则过滤掉
            else if (isOwned && !hasStatus) {
                return false;
            }
            // 如果只选择了"未拥有"，但该从者已拥有，则过滤掉
            else if (isNotOwned && hasStatus) {
                return false;
            }
        }

        // 牵绊是否可升级筛选
        if (filters.friendshipUpgrade && filters.friendshipUpgrade.size > 0) {
            const status = servant.status || '0';
            const isOwned = status === '2';

            // 判断是否可升级
            let canUpgrade = false;

            if (isOwned) {
                // 已拥有从者，检查是否可以升级
                const friendshipRank = servant.friendshipRank || 0;
                const bondGrowth = servant.bondGrowth || [];

                // 可升级条件：
                // 1. 牵绊等级未达到最高等级
                // 2. 不是待开放状态
                if (bondGrowth.length > 0 && friendshipRank < bondGrowth.length && !isBondPendingOpen(servant)) {
                    canUpgrade = true;
                }
            }
            // 未拥有从者，不可升级

            const isYes = filters.friendshipUpgrade.has('yes');
            const isNo = filters.friendshipUpgrade.has('no');

            // 如果同时选择了"是"和"否"，则不过滤（显示所有）
            if (filters.friendshipUpgrade.size === 2) {
                // do nothing - show all
            }
            // 如果只选择了"是"，但不可升级，则过滤掉
            else if (isYes && !canUpgrade) {
                return false;
            }
            // 如果只选择了"否"，但可以升级，则过滤掉
            else if (isNo && canUpgrade) {
                return false;
            }
        }

        // 搜索筛选
        if (filters.search) {
            const searchTerm = filters.search.toLowerCase();
            if (servant._searchString) {
                if (!servant._searchString.includes(searchTerm)) {
                    return false;
                }
            } else {
                const matchesId = String(servant.id).includes(searchTerm);
                const matchesCollectionNo = String(servant.collectionNo).includes(searchTerm);
                const matchesName = servant.name.toLowerCase().includes(searchTerm);

                if (!matchesId && !matchesCollectionNo && !matchesName) {
                    return false;
                }
            }
        }

        return true;
    });
}
