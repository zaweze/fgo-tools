// Team Bond Planner - FGO 从者组队牵绊规划工具

import { UNIVERSAL_BOND_CES, MIN_COST_LIMIT } from './modules/constants.js';
// 职阶约束/戴冠战职阶匹配的唯一实现，优化器 Worker 共用（见 modules/classConstraint.js）
import { SEVEN_CLASSES, ALL_CLASS_KEYS, classKeyOf, buildAllowedClassKeys, matchGrandClassFor } from './modules/classConstraint.js';
import { getBondCECost, getBondCEBonusRate, calculateTeamCost, validateTeam, calculateTeamBondGain, buildOwnCEPool, buildSupportCEPool, filterServantsByUserOptions, readUserOptions, bondCEFilterCache, isServantUpgradable, getTeamMemberCost, isNpcOnlyServant, isServantAllowedInMode, getTraitCEChoices } from './modules/bondMath.js';
import { getBondMarkTarget } from './modules/utils.js';
import { bondDisplay } from './modules/bondDisplay.js';
import { bondForecast, planBondRuns } from './modules/bondRuns.js';
import { pillarBondFilter, excludedByPillarBond } from './modules/bondMath.js';
import { getServantForms } from './modules/servantForms.js';
import { getExclusiveGroup } from './modules/servantExclusion.js';
import { getCEBonusValue, getUniversalCEBonusValue, getTraitCEBonusRate, getTraitCEName, getCEDirectValue, sortCEsByBonusValue } from './modules/bondBonusRules.js';
import { markServantBond, unmarkServantBond, confirmThenRun, saveTeamBond } from './modules/friendshipApi.js';

function renderSlotBond(index, servant, isSupport = false) {
    const box = document.querySelector('.team-bonds').children[index];
    const role = slotPlans[index].role;
    if (isSupport || role === 'support' || role === 'system') {
        box.textContent = '助战从者无羁绊';
        return;
    }
    if (role === 'disabled' || !servant || String(servant.status) !== '2') {
        box.textContent = role === 'disabled' ? '禁用' : servant ? '未持有' : '未设置';
        return;
    }
    const {diamonds, level, status, remaining, total} = bondDisplay(servant);
    box.innerHTML = `<div class="team-bond-icons" aria-hidden="true">${diamonds}</div>
        <div>羁绊 ${level}</div><div>累计 ${total.toLocaleString('zh-CN')}</div>
        <div class="team-bond-next">${status || (remaining === null ? '—' : `还差 ${remaining.toLocaleString('zh-CN')}`)}</div>`;
}

// 组队面板槽位只显示礼装效果/名称，不重复显示加成倍率
function getCETeamLabel(ce) {
    if (ce && ce.custom) return '自定义礼装';
    if (!ce) return '概念礼装';
    if (ce.directBonus || ce.universalType === 'hero_portrait') return '英灵肖像';
    if (ce.trait) return getTraitCEName(ce.trait);
    if (ce.universalType === 'chaldea_teatime') return '迦勒底午茶时光';
    if (ce.universalType === 'chaldea_lunchtime') return '迦勒底午餐时光';
    if (ce.universalType === 'bond_2_ce') return '英灵极点';
    const config = ce.universalType ? UNIVERSAL_BOND_CES[ce.universalType] : null;
    const rate = config?.bonusRate ?? config?.ownBonusRate ?? ce.bonusRate;
    if (typeof rate === 'number' && rate > 0) {
        return `通用${Math.round(rate * 1000) / 10}%加成礼装`;
    }
    return '通用礼装';
}

// 组队面板上只对午餐、午茶以及单张卡的特性礼装显示横条小图；其余礼装保持文字名称。
// 返回图片候选顺序：本地静态文件优先，尚未下载完成时回退到 Atlas 远程图。
function getCETeamImageUrls(ce) {
    if (!ce || ce.custom) return [];
    if (ce.universalType === 'chaldea_lunchtime' || ce.universalType === 'chaldea_teatime') {
        return [ce.equipFaceLocal, ce.equipFace].filter(Boolean);
    }
    if (ce.type === 'trait') return [ce.equipFaceLocal, ce.equipFace].filter(Boolean);
    return [];
}

function hideCESlotNameTip(placeholder) {
    if (!placeholder) return;
    const teamSlot = placeholder.closest('.team-slot');
    const tip = teamSlot && teamSlot.querySelector('.slot-ce-name-tip');
    if (tip) tip.classList.remove('is-visible');
}

function showCESlotNameTip(placeholder, label) {
    const teamSlot = placeholder && placeholder.closest('.team-slot');
    if (!teamSlot) return;
    let tip = teamSlot.querySelector('.slot-ce-name-tip');
    if (!tip) {
        tip = document.createElement('div');
        tip.className = 'slot-ce-name-tip';
        teamSlot.appendChild(tip);
    }
    tip.textContent = label;
    tip.classList.add('is-visible');
    const teamRect = teamSlot.getBoundingClientRect();
    const imageRect = placeholder.getBoundingClientRect();
    tip.style.left = `${imageRect.left - teamRect.left + imageRect.width / 2}px`;
    tip.style.top = `${imageRect.top - teamRect.top + 2}px`;
}

function setCESlotPlaceholder(placeholder, ce) {
    if (!placeholder) return;
    const ceBox = placeholder.closest('.slot-ce');
    if (ceBox) {
        ceBox.onmouseenter = null;
        ceBox.onmouseleave = null;
    }
    hideCESlotNameTip(placeholder);
    placeholder.classList.remove('has-ce-strip', 'has-ce-text');
    if (ceBox) ceBox.classList.remove('has-ce-strip');
    placeholder.style.color = '';
    if (!ce) {
        placeholder.textContent = '未设置';
        placeholder.style.color = '#999';
        placeholder.title = '';
        return;
    }
    const label = ce.custom ? '自定义礼装' : getCETeamLabel(ce);
    const imageUrls = getCETeamImageUrls(ce);
    placeholder.title = label;
    if (imageUrls.length === 0) {
        placeholder.classList.add('has-ce-text');
        placeholder.textContent = label;
        return;
    }
    placeholder.classList.add('has-ce-strip');
    if (ceBox) ceBox.classList.add('has-ce-strip');
    if (ceBox) {
        ceBox.onmouseenter = () => showCESlotNameTip(placeholder, label);
        ceBox.onmouseleave = () => hideCESlotNameTip(placeholder);
    }
    placeholder.textContent = '';
    const img = document.createElement('img');
    img.className = 'slot-ce-strip';
    img.alt = label;
    img.draggable = false;
    let imageIndex = 0;
    img.addEventListener('error', () => {
        imageIndex++;
        if (imageIndex < imageUrls.length) {
            img.src = imageUrls[imageIndex];
            return;
        }
        placeholder.classList.remove('has-ce-strip');
        placeholder.classList.add('has-ce-text');
        if (ceBox) ceBox.classList.remove('has-ce-strip');
        if (ceBox) {
            ceBox.onmouseenter = null;
            ceBox.onmouseleave = null;
        }
        hideCESlotNameTip(placeholder);
        placeholder.textContent = label;
    });
    img.src = imageUrls[0];
    placeholder.appendChild(img);
}

// 为主礼装槽/额外礼装槽补齐悬停操作按钮并绑定事件。
function ensureCESlotActions(ceArea, index, field = 'ce') {
    if (!ceArea) return null;
    ceArea.querySelectorAll('.slot-ce-action-btn').forEach(button => button.remove());
    let actions = ceArea.querySelector('.slot-ce-hover-actions');
    if (!actions) {
        actions = document.createElement('div');
        actions.className = 'slot-ce-hover-actions';
        actions.innerHTML = `<button type="button" class="slot-ce-btn-set">指定</button><button type="button" class="slot-ce-btn-clear">清除</button>`;
        ceArea.appendChild(actions);
    }
    if (actions.dataset.bound !== '1') {
        actions.dataset.bound = '1';
        actions.addEventListener('click', event => {
            event.stopPropagation();
            if (event.target.closest('.slot-ce-btn-set')) openSlotCEPicker(index, field);
            else if (event.target.closest('.slot-ce-btn-clear')) clearSlotCE(index, field);
        });
    }
    return actions;
}

// 页面先按「效果」显示礼装，只有午餐/午茶保留礼装名
function getCEDisplayName(ce) {
    if (ce && ce.custom) return '自定义礼装';
    if (!ce) return '概念礼装';
    if (ce.directBonus || ce.universalType === 'hero_portrait') {
        const direct = ce.directBonus ?? UNIVERSAL_BOND_CES.hero_portrait?.directBonus ?? 50;
        return `英灵肖像（+${direct}点）`;
    }
    if (ce.trait) {
        const label = getTraitCEName(ce.trait);
        const rate = Math.round(getTraitCEBonusRate(ce.trait) * 1000) / 10;
        return `${label}（+${rate}%）`;
    }
    const universalType = ce.universalType;
    const config = universalType ? UNIVERSAL_BOND_CES[universalType] : null;
    if (universalType === 'chaldea_teatime') {
        const rate = Math.round((config?.supportBonusRate ?? 0.15) * 1000) / 10;
        return `迦勒底午茶时光（助战 +${rate}%）`;
    }
    if (universalType === 'chaldea_lunchtime') {
        const rate = Math.round((config?.bonusRate ?? ce.bonusRate ?? 0.1) * 1000) / 10;
        return `迦勒底午餐时光（+${rate}%）`;
    }
    if (universalType === 'bond_2_ce') {
        const rate = Math.round((config?.bonusRate ?? ce.bonusRate ?? 0.02) * 1000) / 10;
        return `英灵极点（+${rate}%）`;
    }
    if (config) {
        const rate = config.bonusRate ?? config.ownBonusRate ?? ce.bonusRate ?? 0;
        return `通用 +${Math.round(rate * 1000) / 10}%`;
    }
    if (typeof ce.bonusRate === 'number') {
        return `通用 +${Math.round(ce.bonusRate * 1000) / 10}%`;
    }
    return '概念礼装';
}

// 礼装加成文本：固定值礼装（英灵肖像）显示 +50 点，百分比礼装显示 +x%
function formatCEBonus(ce, isSupport = false) {
    const direct = getCEDirectValue(ce);
    if (direct > 0) return `+${direct}`;
    return `${(getCEBonusValue(ce, isSupport) * 100).toFixed(0)}%`;
}

// 随机选人时遵守同人物互斥（岸波白野 男/女 不能同时进己方队伍）
function pickServantsRespectingExclusion(pool, count, preselected = []) {
    const usedGroups = new Set();
    for (const svt of preselected) {
        const group = getExclusiveGroup(svt && svt.id);
        if (group) usedGroups.add(group.name);
    }
    const picked = [];
    for (const svt of pool) {
        if (picked.length >= count) break;
        const group = getExclusiveGroup(svt.id);
        if (group) {
            if (usedGroups.has(group.name)) continue;
            usedGroups.add(group.name);
        }
        picked.push(svt);
    }
    return picked;
}

// 移除对 './app.js' 的直接导入以防止模块被浏览器二次实例化导致两套隔离状态副本的 Bug
// 使用 Proxy 动态代理到共享的全局 window.allServants
const allServants = new Proxy([], {
    get(target, prop) {
        const actualArr = window.allServants || [];
        const value = actualArr[prop];
        if (typeof value === 'function') {
            return value.bind(actualArr);
        }
        return value;
    }
});

window.calculateOptimalBond = calculateOptimalBond;

// 状态管理：当前组队牵绊规划器模式 ('normal' 或 'grand')
let currentTeamMode = 'normal';
window.currentTeamMode = currentTeamMode;

// 状态管理：当前冠位戴冠战选中的职阶，初始状态默认选择第一个 ('saber')
let currentGrandClass = 'saber';
window.currentGrandClass = currentGrandClass;

// 职阶显示名称映射
const GRAND_CLASS_NAMES = {
    saber: 'Saber', archer: 'Archer', lancer: 'Lancer', rider: 'Rider',
    caster: 'Caster', assassin: 'Assassin', berserker: 'Berserker',
    extra1: 'ExtraⅠ', extra2: 'ExtraⅡ'
};

/**
 * 判断从者职阶是否匹配当前戴冠战所选职阶（支持 ExtraⅠ/ExtraⅡ 多职阶分组，
 * beast 用包含匹配）——分组规则见 modules/classConstraint.js
 */
function matchGrandClass(className) {
    return matchGrandClassFor(className, currentGrandClass);
}

console.log('Team Bond Planner loaded');

// ==================== 组队面板显示相关函数 ====================

// 状态管理：当前组队面板的数据缓存
let currentTeamData = null;

// 6 个队伍槽位的锁定状态：role = normal / support / system / disabled
const slotPlans = Array.from({length: 6}, () => ({
    role: 'normal',
    servantId: null,
    formKey: null,
    ce: null
}));

// 面板选项 localStorage 持久化状态
const PLANNER_STATE_KEY = 'fgo-tools.plannerState.v1';
const PLANNER_STATE_VERSION = 2;
const PLANNER_STATE_SECTION_IDS = [
    'grand-class-section',
    'global-constraint-section',
    'constraint-section',
    'activity-section',
    'quest-section'
];
const PLANNER_NUMBER_INPUT_IDS = [
    'own-bond5-max',
    'own-universal-2_5-max',
    'own-bond-2-max'
];
let plannerStateRestored = false;
let plannerPersistenceReady = false;
let plannerStateRestoring = false;
let plannerSaveTimer = null;

function getServantVerticalImageCandidates(servant, {formKey = null, formImg = null, formRemoteImg = null} = {}) {
    if (!servant) return [];
    const forms = Array.isArray(servant.forms) ? servant.forms : [];
    const selected = forms.find(form => form.k === formKey) || forms[0] || {};
    const defaultLocal = `/images/servants/nf_${servant.id}.png`;
    const selectedLocal = formImg || selected.img || '';
    const selectedRemote = formRemoteImg || selected.remoteImg || '';
    const anyRemote = (forms.find(form => form.remoteImg) || {}).remoteImg || '';
    // 本地静态资源优先；同一形态本地未下载时先用 Atlas 远程图，最后再退回默认本地立绘/其他形态远端图。
    return [...new Set([selectedLocal, selectedRemote, defaultLocal, anyRemote].filter(Boolean))];
}

function cancelTeamSlotServantImage(slotServant) {
    if (!slotServant) return;
    slotServant.dataset.imageToken = String((Number(slotServant.dataset.imageToken) || 0) + 1);
}

function setTeamSlotServantImage(slotServant, servant, options = {}) {
    if (!slotServant || !servant) return;
    const candidates = getServantVerticalImageCandidates(servant, options);
    const token = String((Number(slotServant.dataset.imageToken) || 0) + 1);
    slotServant.dataset.imageToken = token;
    const isCurrent = () => slotServant.dataset.imageToken === token;
    const showFallback = () => {
        if (!isCurrent()) return;
        slotServant.style.backgroundImage = 'none';
        slotServant.style.backgroundColor = '#ccc';
        slotServant.setAttribute('data-no-image', '?');
    };
    if (candidates.length === 0) {
        showFallback();
        return;
    }
    const tryCandidate = index => {
        if (!isCurrent()) return;
        if (index >= candidates.length) {
            showFallback();
            return;
        }
        const candidate = candidates[index];
        const probe = new Image();
        probe.onload = () => {
            if (!isCurrent()) return;
            slotServant.style.backgroundImage = `url('${candidate}')`;
            slotServant.style.backgroundColor = '';
            slotServant.removeAttribute('data-no-image');
        };
        probe.onerror = () => tryCandidate(index + 1);
        probe.src = candidate;
    };
    tryCandidate(0);
}

/**
 * 更新组队面板显示
 * @param {Array} team - 队伍数组，每个元素结构：{ servant: {...}, ce: {...}, isSupport: boolean }
 */
function updateTeamDisplay(team) {
    if (!team || !Array.isArray(team)) {
        console.warn('updateTeamDisplay: 无效的队伍数据');
        return;
    }
    const isNewTeam = team !== currentTeamData;
    currentTeamData = team;
    if (isNewTeam) {
        // 新一轮结果套用后，上一轮手动清空的字段重新允许显示新结果
        slotPlans.forEach(plan => {
            delete plan.servantCleared;
            delete plan.ceCleared;
            delete plan.ce2Cleared;
        });
    }

    const userOptions = readUserOptions();
    const bondResult = calculateTeamBondGain(team, userOptions);
    const forecasts = document.querySelector('.team-bond-forecasts');
    forecasts.hidden = !window.__topResults;
    for (let i = 0; i < 6; i++) {
        const slotElement = document.querySelector(`.team-slot[data-slot="${i + 1}"]`);
        if (!slotElement) continue;

        const teamMember = team[i];
        const isSupport = teamMember && teamMember.isSupport;
        slotElement.dataset.calcSupport = isSupport ? '1' : '';
        renderSlotBond(i, teamMember?.servant, isSupport);
        const detail = bondResult.details.find(d => d.index === i + 1);
        forecasts.children[i].textContent = bondForecast(teamMember, detail?.points);

        // 更新 header 标签（显示前后排）
        const labelElement = slotElement.querySelector('.slot-label');
        if (labelElement) {
            const positionName = i < 3 ? '前排' : '后排';
            labelElement.textContent = `${positionName} ${i + 1}`;
        }

        // 更新从者区域
        const servantPlaceholder = slotElement.querySelector('.slot-servant .slot-placeholder');
        const slotServant = slotElement.querySelector('.slot-servant');

        if (servantPlaceholder && slotServant) {
            if (teamMember && teamMember.servant) {
                // 有从者时显示头像和名字
                if (!teamMember.isSupport) {
                    setTeamSlotServantImage(slotServant, teamMember.servant, {
                        formKey: teamMember.formKey || null,
                        formImg: teamMember.formImg || null,
                        formRemoteImg: teamMember.formRemoteImg || null
                    });
                } else if (teamMember.isSupport) {
                    // 助战从者 - 水蓝色背景
                    cancelTeamSlotServantImage(slotServant);
                    slotServant.style.backgroundImage = 'none';
                    slotServant.style.backgroundColor = '#87CEEB'; // 水蓝色
            if (currentTeamMode === 'grand' || currentTeamMode === 'pillar') {
                let supportGrand = slotServant.querySelector('.grand-badge');
                if (!supportGrand) {
                    supportGrand = document.createElement('div');
                    supportGrand.className = 'grand-badge';
                    supportGrand.textContent = '冠位从者';
                    slotServant.appendChild(supportGrand);
                }
                supportGrand.style.display = 'block';
            }
                    slotServant.removeAttribute('data-no-image'); // 清除问号标记
                } else {
                    // 其他情况清除背景
                    cancelTeamSlotServantImage(slotServant);
                    slotServant.style.backgroundImage = 'none';
                    slotServant.style.backgroundColor = '';
                    slotServant.removeAttribute('data-no-image'); // 清除问号标记
                }

                // 显示从者名字
                let svtName = teamMember.servant.name || `从者${i + 1}`;
                servantPlaceholder.textContent = svtName;
                servantPlaceholder.style.setProperty('display', 'flex', 'important');
                servantPlaceholder.style.color = ''; // 使用默认颜色

                // 新增：在名称下方渲染“冠位从者”标识
                let grandBadge = slotServant.querySelector('.grand-badge');
                const isGrand = teamMember.servant.isGrandSvt === true || teamMember.servant.isGrandSvt === 'true' || teamMember.servant.isGrandSvt === 1 || teamMember.servant.isGrandSvt === '1';
                
                if (isGrand) {
                    if (!grandBadge) {
                        grandBadge = document.createElement('div');
                        grandBadge.className = 'grand-badge';
                        grandBadge.textContent = '冠位从者';
                        slotServant.appendChild(grandBadge);
                    }
                    grandBadge.style.display = 'block';
                } else {
                    if (grandBadge) {
                        grandBadge.style.display = 'none';
                    }
                }

                // 形态标识：仅当该从者存在多个形态（再临/灵衣）时才显示，单形态不占空间
                let formBadge = slotServant.querySelector('.form-badge');
                const servantForms = Array.isArray(teamMember.servant.forms) ? teamMember.servant.forms : [];
                const lockedFormKey = slotPlans[i]?.formKey;
                const lockedForm = lockedFormKey && !teamMember.isSupport
                    ? getServantForms(teamMember.servant).find(form => form.k === lockedFormKey)
                    : null;
                const formName = lockedForm?.n
                    || teamMember.formName
                    || (servantForms.length > 1 ? servantForms[0].n : '');
                const showFormBadge = !teamMember.isSupport
                    && servantForms.length > 1
                    && !!formName
                    && formName !== '默认'
                    && (teamMember.formMatters === true || !!lockedForm);
                if (showFormBadge) {
                    if (!formBadge) {
                        formBadge = document.createElement('div');
                        formBadge.className = 'form-badge';
                        slotServant.appendChild(formBadge);
                    }
                    formBadge.textContent = formName;
                    formBadge.style.display = 'block';
                } else if (formBadge) {
                    formBadge.style.display = 'none';
                }

                // 新增：在右上角渲染“标记升满”或“撤销”动作按钮
                let plannerMarkBtn = slotServant.querySelector('.planner-mark-btn');
                // 可升级判定统一走 bondMath；目标等级统一走 getBondMarkTarget，两处不再各算一份
                const markTarget = teamMember.isSupport ? null : getBondMarkTarget(teamMember.servant);
                const isUpgradable = !teamMember.isSupport && isServantUpgradable(teamMember.servant) && !!markTarget;

                if (isUpgradable || teamMember.servant.isMarkedUpgrade) {
                    if (!plannerMarkBtn) {
                        plannerMarkBtn = document.createElement('button');
                        plannerMarkBtn.className = 'planner-mark-btn';
                        slotServant.appendChild(plannerMarkBtn);
                    }
                    plannerMarkBtn.style.display = 'block';
                    plannerMarkBtn.disabled = false;

                    if (teamMember.servant.isMarkedUpgrade) {
                        plannerMarkBtn.textContent = '撤销';
                        plannerMarkBtn.className = 'planner-mark-btn cancel-mark';
                        plannerMarkBtn.dataset.action = 'cancel';
                    } else {
                        plannerMarkBtn.textContent = '标记升满';
                        plannerMarkBtn.className = 'planner-mark-btn mark-full';
                        plannerMarkBtn.dataset.action = 'mark';
                        plannerMarkBtn.dataset.nextRank = markTarget.targetRank;
                        plannerMarkBtn.dataset.nextExp = markTarget.targetExp;
                    }
                    plannerMarkBtn.dataset.svtId = teamMember.servant.id;
                } else {
                    if (plannerMarkBtn) {
                        plannerMarkBtn.style.display = 'none';
                    }
                }
            } else {
                // 没有从者（空位），显示占位符 - 灰色背景
                const emptySlotRole = slotPlans[i]?.role;
                servantPlaceholder.textContent = emptySlotRole === 'system' ? '系统助战' : (emptySlotRole === 'disabled' ? '禁用' : (emptySlotRole === 'support' ? '好友助战' : '未设置'));
                servantPlaceholder.style.setProperty('display', 'flex', 'important');
                servantPlaceholder.style.color = '#999'; // 灰色文字
                cancelTeamSlotServantImage(slotServant);
                slotServant.style.backgroundImage = 'none';
                slotServant.style.backgroundColor = '#666'; // 深灰色背景
                slotServant.removeAttribute('data-no-image'); // 清除问号标记
                
                // 清除可能存在的冠位从者标识
                const grandBadge = slotServant.querySelector('.grand-badge');
                if (grandBadge) grandBadge.remove();

                // 清除可能存在的形态标识
                const formBadge = slotServant.querySelector('.form-badge');
                if (formBadge) formBadge.remove();

                // 清除可能存在的规划器标记动作按钮
                const plannerMarkBtn = slotServant.querySelector('.planner-mark-btn');
                if (plannerMarkBtn) plannerMarkBtn.remove();
            }
        }

        // 更新从者 cost
        const servantCost = slotElement.querySelector('.slot-servant .slot-cost');
        if (servantCost) {
            if (teamMember && teamMember.servant) {
                servantCost.textContent = isSupport ? '0' : String(getTeamMemberCost(teamMember) || '0');
            } else {
                servantCost.textContent = '0';
            }
        }

        // 更新助战标识显示
        const supportBadge = slotElement.querySelector('.support-badge');
        if (supportBadge) {
            supportBadge.style.display = isSupport ? 'block' : 'none';
        }

        // 更新概念礼装区域 (仅展示主礼装)
        const cePlaceholder = slotElement.querySelector('.slot-ce .slot-placeholder');
        if (cePlaceholder) {
            setCESlotPlaceholder(cePlaceholder, teamMember && teamMember.ce);
        }

        // 新增：渲染额外无 Cost 礼装槽 (单独的分栏卡框展示)
        let ceExtraElement = slotElement.querySelector('.slot-ce-extra');
        if (teamMember && teamMember.extraCE) {
            if (!ceExtraElement) {
                ceExtraElement = document.createElement('div');
                ceExtraElement.className = 'slot-ce slot-ce-extra';
                ceExtraElement.style.marginTop = '4px';
                ceExtraElement.innerHTML = `
                    <div class="slot-placeholder">未设置</div>
                    <div class="slot-cost">0</div>
                    <div class="slot-bonus-rate">0%</div>
                `;
                // 插入在常规的 slot-ce 元素后面
                const regularCE = slotElement.querySelector('.slot-ce');
                if (regularCE) {
                    regularCE.after(ceExtraElement);
                } else {
                    slotElement.appendChild(ceExtraElement);
                }
            }
            ensureCESlotActions(ceExtraElement, i, 'ce2');
            
            // 填充内容
            const extraCePlaceholder = ceExtraElement.querySelector('.slot-placeholder');
            if (extraCePlaceholder) {
                setCESlotPlaceholder(extraCePlaceholder, teamMember.extraCE);
            }
            
            const extraCeCost = ceExtraElement.querySelector('.slot-cost');
            if (extraCeCost) {
                extraCeCost.textContent = '0'; // 始终是 0 Cost
            }
            
            const extraCeRate = ceExtraElement.querySelector('.slot-bonus-rate');
            if (extraCeRate) {
                // 加成率取自共享规则模块：午茶按携带方取 5% / 15%，固定值礼装显示点数
                extraCeRate.textContent = formatCEBonus(teamMember.extraCE, isSupport);
            }
            // .slot-ce 使用 flex 布局；文字礼装依赖 align-self: stretch 撑满槽位，
            // 不能用 block 覆盖，否则黄色底块会收缩成一行文字高度。
            ceExtraElement.style.removeProperty('display');
        } else {
            if (ceExtraElement) {
                ceExtraElement.remove();
            }
        }

        // 更新礼装 cost
        const ceCost = slotElement.querySelector('.slot-ce .slot-cost');
        if (ceCost) {
            if (teamMember && teamMember.ce) {
                ceCost.textContent = isSupport ? '0' : (teamMember.ce.cost || '0');
            } else {
                ceCost.textContent = '0';
            }
        }

        // 更新加成区域（显示该从者吃到的所有礼装加成）
        const bonusDetails = slotElement.querySelector('.bonus-details');
        if (bonusDetails && teamMember && !teamMember.isSupport && teamMember.servant) {

            if (detail) {
                let html = '';

                // 显示特性加成礼装
                if (detail.traitCEBonusList && detail.traitCEBonusList.length > 0) {
                    detail.traitCEBonusList.forEach(ce => {
                        const traitName = getTraitCEName(ce.trait);
                        html += `<span class="bonus-detail-item ce-bonus-item">${traitName}: ${(ce.bonus * 100).toFixed(0)}%</span>`;
                    });
                }

                // 显示通用加成礼装
                if (detail.universalCEBonusList && detail.universalCEBonusList.length > 0) {
                    detail.universalCEBonusList.forEach(ce => {
                        let ceName;
                        if (ce.universalType === 'chaldea_lunchtime') {
                            ceName = '迦勒底午餐时光';
                        } else if (ce.universalType === 'chaldea_teatime') {
                            ceName = '迦勒底午茶时光';
                        } else if (ce.universalType === 'bond_2_ce') {
                            ceName = '英灵极点';
                        } else {
                            ceName = `通用 +${(ce.bonus * 100).toFixed(0)}%`;
                        }
                        const showRate = ce.universalType === 'chaldea_lunchtime'
                            || ce.universalType === 'chaldea_teatime'
                            || ce.universalType === 'bond_2_ce';
                        html += `<span class="bonus-detail-item ce-bonus-item">${ceName}${showRate ? `: ${(ce.bonus * 100).toFixed(0)}%` : ''}</span>`;
                    });
                }

                // 固定值礼装（英灵肖像）：直接加点数，不参与百分比乘区
                if (detail.directBonusList && detail.directBonusList.length > 0) {
                    detail.directBonusList.forEach(ce => {
                        html += `<span class="bonus-detail-item ce-bonus-item">英灵肖像（+${ce.direct}点）</span>`;
                    });
                }

                // 新增：如果吃到了队伍中 15 级工具人的辐射加成
                if (detail.bond15Bonus && detail.bond15Bonus > 0) {
                    html += `<span class="bonus-detail-item ce-bonus-item" style="background-color: #ffc107; color: #212529; border-color: #ffc107; font-weight: bold;">满级15辐射加成: +${(detail.bond15Bonus * 100).toFixed(0)}%</span>`;
                }

                // 新增：如果吃到了活动/被动加成
                if (detail.eventBonus && detail.eventBonus > 0) {
                    html += `<span class="bonus-detail-item ce-bonus-item" style="background-color: #28a745; color: #fff; border-color: #28a745; font-weight: bold;">活动加成: +${(detail.eventBonus * 100).toFixed(0)}%</span>`;
                }
                if (detail.mainStoryBonus && detail.mainStoryBonus > 0) {
                    html += `<span class="bonus-detail-item ce-bonus-item" style="background-color: #6f42c1; color: #fff; border-color: #6f42c1; font-weight: bold;">玛修主线加成: +${(detail.mainStoryBonus * 100).toFixed(0)}%</span>`;
                }

                // 显示总加成（公式化展示）
                const isFrontRow = detail.index <= 3;
                const basePosBonus = isFrontRow ? "20%" : "0%";
                const isSupportInFront = bondResult.summary.frontRowBonusInfo.includes('助战在前排');
                const extraPosBonus = isSupportInFront ? " + 4%" : "";
                const basePosBonusStr = `<span>${basePosBonus}</span>`;
                const extraPosBonusStr = isSupportInFront ? ` + <span>4%</span>` : "";
                
                const ceBonusParts = detail.ceBonusList.map(ce => `<span class="ce-bonus-item">${(ce.bonus * 100).toFixed(0)}%</span>`);
                if (detail.bond15Bonus && detail.bond15Bonus > 0) {
                    ceBonusParts.push(`<span class="ce-bonus-item" style="background-color: #ffc107; color: #212529; border-radius: 3px; padding: 1px 3px; font-weight: bold;">+${(detail.bond15Bonus * 100).toFixed(0)}%</span>`);
                }
                if (detail.eventBonus && detail.eventBonus > 0) {
                    ceBonusParts.push(`<span class="ce-bonus-item" style="background-color: #28a745; color: #fff; border-radius: 3px; padding: 1px 3px; font-weight: bold;">+${(detail.eventBonus * 100).toFixed(0)}%</span>`);
                }
                if (detail.mainStoryBonus && detail.mainStoryBonus > 0) {
                    ceBonusParts.push(`<span class="ce-bonus-item" style="background-color: #6f42c1; color: #fff; border-radius: 3px; padding: 1px 3px; font-weight: bold;">+${(detail.mainStoryBonus * 100).toFixed(0)}%</span>`);
                }
                const ceBonusStr = ceBonusParts.length > 0 ? ` + ${ceBonusParts.join(' + ')}` : "";

                const pointMultiplier = Number(detail.pointMultiplier) || 1;
                const teaPotStr = pointMultiplier > 1 ? ` × ${pointMultiplier}` : '';
                const formulaStr = `(1 + ${basePosBonusStr}${extraPosBonusStr}) * (1${ceBonusStr})${teaPotStr}`;
                // 使用底层 bondMath 计算所得的 finalBondGain，它已将 15 级辐射加成与归零完美结合
                const finalMultiplier = detail.finalBondGain !== undefined ? detail.finalBondGain : ((1 + detail.totalCeBonus) * detail.frontRowBonus);
                const finalPercent = (finalMultiplier * 100).toFixed(1);

                html += `<div class="bonus-total">加成倍率：${finalPercent}%</div>`;
                html += `<div class="bonus-formula">= ${formulaStr}</div>`;

                // 固定值礼装（英灵肖像）不进入百分比乘区，也不被位次倍率放大：
                // 放在计算式之后，先看百分比构成、再看末尾的固定加点
                const directPoints = Number(detail.directPoints) || 0;
                if (directPoints > 0 && detail.points > 0) {
                    const fixedPoints = pointMultiplier > 1
                        ? `+${directPoints}点 × ${pointMultiplier}`
                        : `+${directPoints}点`;
                    html += `<div class="bonus-fixed">固定加成：${fixedPoints}（不受位次倍率放大）</div>`;
                }
                const slotPoints = Math.round(Number(detail.points) || 0);
                if (slotPoints > 0) {
                    const baseBondPoints = Math.round(Number(bondResult.baseBond ?? userOptions.baseBond) || 0);
                    const increasedPoints = slotPoints - baseBondPoints;
                    html += `<div class="slot-base-bond">${baseBondPoints.toLocaleString('zh-CN')}(+${increasedPoints.toLocaleString('zh-CN')})</div>`;
                }

                bonusDetails.innerHTML = html;
            } else {
                bonusDetails.innerHTML = '<span style="color: #999;">无加成</span>';
            }
        } else if (bonusDetails) {
            bonusDetails.innerHTML = '<span style="color: #999;">无加成</span>';
        }

        // 更新主概念礼装加成比率 (使用 :not(.slot-ce-extra) 与额外礼装位完全脱耦)
        const ceBonusRate = slotElement.querySelector('.slot-ce:not(.slot-ce-extra) .slot-bonus-rate');
        if (ceBonusRate) {
            // 与额外礼装位共用同一份口径，助战携带的午茶在这里同样显示 +15%，固定值礼装显示点数
            ceBonusRate.textContent = teamMember && teamMember.ce
                ? formatCEBonus(teamMember.ce, isSupport)
                : '0%';
        }

        // --- 新增：更新可替换从者列表 ---
        const bonusBox = slotElement.querySelector('.slot-bonus');
        let alternativesContainer = slotElement.querySelector('.slot-alternatives');
        if (!alternativesContainer) {
            alternativesContainer = document.createElement('div');
            alternativesContainer.className = 'slot-alternatives';
        }
        // 可替换从者列表属于该槽位的加成信息区域，放进去后所有 slot-bonus 会在网格拉伸下等高并底部对齐
        if (bonusBox && alternativesContainer.parentElement !== bonusBox) {
            bonusBox.appendChild(alternativesContainer);
        } else if (!bonusBox && alternativesContainer.parentElement !== slotElement) {
            slotElement.appendChild(alternativesContainer);
        }

        if (teamMember && teamMember.alternatives && teamMember.alternatives.length > 0) {
            const listHtml = teamMember.alternatives.map(name => `<span class="alternative-item">${name}</span>`).join('');
            alternativesContainer.innerHTML = `
                <div class="alternatives-label">
                    <svg t="1710214000000" viewBox="0 0 1024 1024" version="1.1" xmlns="http://www.w3.org/2000/svg" p-id="4256" width="12" height="12"><path d="M512 0a512 512 0 1 0 512 512A512 512 0 0 0 512 0z m0 928a416 416 0 1 1 416-416 416 416 0 0 1-416 416z" fill="#666666" p-id="4257"></path><path d="M544 256h-64v288h224v-64H544V256z" fill="#666666" p-id="4258"></path></svg>
                    <span>同加成可选:</span>
                </div>
                <div class="alternatives-list">${listHtml}</div>
            `;
            alternativesContainer.style.display = 'block';
        } else {
            alternativesContainer.innerHTML = '';
            alternativesContainer.style.display = 'none';
        }
    }

    // 调试断言：队伍结构不合法时给出提示（正常流程由优化器/随机组队保证）
    const validation = validateTeam(team, currentTeamMode, currentGrandClass, matchGrandClass);
    if (!validation.valid) {
        console.warn('[Team Planner] 队伍结构校验未通过:', validation.error);
    }

    renderSlotPlanBadges();
    renderSlotLockMarks();
    updateTeamStats(team, bondResult);
}

/**
 * Cost 预算统一口径：所有地方都走这里，不再各自兜底。
 * 抓到账号的 costMax 就用它；costMax 缺失或异常时按 MIN_COST_LIMIT(56) 兜底——
 * 御主 1 级的上限就是 56，不存在比它更小的合法预算，故取两者较大值而不是把 0 当「不限制」。
 */
function getCostLimit() {
    const masterUser = window.masterUser || null;
    const costMax = Number(masterUser && masterUser.costMax) || 0;
    return Math.max(costMax, MIN_COST_LIMIT);
}

function updateMasterLevelDisplay() {
    const levelElement = document.getElementById('master-level');
    if (!levelElement) return;
    const masterUser = window.masterUser || null;
    const level = Number(masterUser && masterUser.lv) || 0;
    const costLimit = getCostLimit();
    if (level > 0) {
        levelElement.textContent = `Lv.${level}`;
        levelElement.title = `当前御主等级 ${level}，决定当前 Cost 上限 ${costLimit}`;
    } else {
        levelElement.textContent = '—';
        levelElement.title = `尚未导入账号数据，Cost 上限按最低值 ${MIN_COST_LIMIT} 兜底`;
    }
}
window.updateMasterLevelDisplay = updateMasterLevelDisplay;

/**
 * 更新队伍统计信息显示
 */
function updateTeamStats(team, bondResult = calculateTeamBondGain(team)) {
    if (!team || !Array.isArray(team)) return;

    updateMasterLevelDisplay();
    const costResult = calculateTeamCost(team);
    const totalCostElement = document.getElementById('team-total-cost');
    if (totalCostElement) {
        const costLimit = getCostLimit();
        totalCostElement.textContent = `${costResult.totalCost} / ${costLimit}`;
        if (costResult.totalCost > costLimit) {
            totalCostElement.classList.add('cost-exceeded');
            totalCostElement.title = `超出 Cost 上限 ${costResult.totalCost - costLimit} 点`;
        } else {
            totalCostElement.classList.remove('cost-exceeded');
            totalCostElement.title = '';
        }
    }

    // 固定值礼装（英灵肖像）只加点数、不加百分比、也不乘位次倍率：它在倍率里天然看不出来，
    // 这里按「每名收益者 +50」汇总，单独标在倍率旁边并写进总点数说明
    const pointMultiplier = Number(bondResult.pointMultiplier) || 1;
    const teaPotNote = pointMultiplier > 1 ? `；已启用占星茶壶，最终羁绊点数 ×${pointMultiplier}` : '';
    const fixedTotal = (bondResult.details || []).reduce((sum, detail) => {
        if (!detail || detail.isSupport || !(detail.points > 0)) return sum;
        return sum + (Number(detail.directPoints) || 0) * pointMultiplier;
    }, 0);
    const roundedFixed = Math.round(fixedTotal);

    const bondGainElement = document.getElementById('team-bond-gain');
    if (bondGainElement) {
        bondGainElement.innerHTML = roundedFixed > 0
            ? `${bondResult.summary.bondGainPercentage} <span class="stat-fixed">+${roundedFixed}点</span>`
            : bondResult.summary.bondGainPercentage;
        bondGainElement.title = roundedFixed > 0
            ? `仅统计百分比礼装加成；英灵肖像等固定值礼装每名收益者 +50 点${pointMultiplier > 1 ? `，占星茶壶后 ×${pointMultiplier}` : ''}，合计 +${roundedFixed} 点（不受位次倍率放大），已计入预计羁绊点数${teaPotNote}`
            : (pointMultiplier > 1 ? `已启用占星茶壶，最终羁绊点数 ×${pointMultiplier}` : '');
    }
    const pointsElement = document.getElementById('team-total-points');
    if (pointsElement) {
        const totalPoints = Math.round(bondResult.totalPoints || 0);
        pointsElement.textContent = totalPoints.toLocaleString('zh-CN');
        pointsElement.title = roundedFixed > 0
            ? `含固定值加成 +${roundedFixed} 点（百分比部分 ${(totalPoints - roundedFixed).toLocaleString('zh-CN')} 点）${teaPotNote}`
            : (pointMultiplier > 1 ? `已启用占星茶壶，最终羁绊点数 ×${pointMultiplier}` : '');
    }
}

/**
 * 从当前勾选的活动里收集"全队型"加成提供者（该从者入队时全队生效）
 * @param {Array<string>} activeEventIds
 * @returns {Array<{svtId:string, percent:number}>}
 */
function collectPartyProviders(activeEventIds) {
    const active = new Set((activeEventIds || []).map(String));
    const totals = new Map();
    for (const evt of window.currentEvents || []) {
        if (!active.has(String(evt.id)) || !Array.isArray(evt.partyBonus)) continue;
        for (const item of evt.partyBonus) {
            const id = String(item.svtId);
            totals.set(id, (totals.get(id) || 0) + Number(item.value || 0));
        }
    }
    return [...totals.entries()].map(([svtId, percent]) => ({svtId, percent}));
}


// ==================== 优化器任务生命周期 ====================
// 同一时刻只允许一批 Worker 在跑：重复计算或切换模式时先终止旧任务，
// 避免旧结果在切换后被写回面板，也避免按钮一直卡在禁用态
let activeWorkers = [];
let calculateButtonState = null;
// 跨多次计算复用 Worker，保持 V8/JIT 已编译代码与模块缓存热起来，
// 避免普通模式每次重新加载/重新优化大量优化器函数造成的秒级抖动。
const calcWorkerPool = new Map();
const MAX_CALC_WORKERS_PER_URL = 2;

function acquireCalcWorker(workerUrl) {
    const list = calcWorkerPool.get(workerUrl);
    if (list && list.length > 0) {
        const worker = list.pop();
        worker.onmessage = null;
        worker.onerror = null;
        return worker;
    }
    return new Worker(workerUrl, { type: 'module' });
}

function releaseCalcWorker(worker, workerUrl) {
    if (!worker || !workerUrl) return;
    let list = calcWorkerPool.get(workerUrl);
    if (!list) {
        list = [];
        calcWorkerPool.set(workerUrl, list);
    }
    if (list.length >= MAX_CALC_WORKERS_PER_URL) {
        try { worker.terminate(); } catch (err) { /* 已结束 */ }
        return;
    }
    worker.onmessage = null;
    worker.onerror = null;
    list.push(worker);
}

function stopActiveCalc() {
    for (const worker of activeWorkers) {
        try { worker.terminate(); } catch (err) { /* 已结束 */ }
    }
    activeWorkers = [];
    if (calculateButtonState) {
        const {button, text} = calculateButtonState;
        button.disabled = false;
        button.innerHTML = text;
        button.style.backgroundColor = '';
        calculateButtonState = null;
    }
}

function clearTopResults() {
    window.__topResults = null;
    document.querySelector('.team-bond-forecasts').hidden = true;
    const container = document.getElementById('top-result-buttons');
    if (container) container.innerHTML = '';
}

/**
 * 计算当前最优牵绊配置
 */
function calculateOptimalBond() {
    if (typeof allServants === 'undefined' || !allServants || allServants.length === 0) {
        const btnCalculate = document.getElementById('btn-calculate-optimal');
        if (btnCalculate) {
            const originalText = btnCalculate.innerHTML;
            btnCalculate.disabled = true;
            btnCalculate.innerHTML = '⏳ 数据加载中...';
            const checkInterval = setInterval(() => {
                if (typeof allServants !== 'undefined' && allServants && allServants.length > 0) {
                    clearInterval(checkInterval);
                    btnCalculate.disabled = false;
                    btnCalculate.innerHTML = originalText;
                    calculateOptimalBond();
                }
            }, 500);
            return null;
        }
    }

    const userOptions = readUserOptions();
    const constraints = collectSearchConstraints();

    // 槽位锁定与搜索约束联动：指定从者/礼装进入必选集合
    const lockedServantIds = [];
    const lockedFormOverrides = {};
    const lockedOwnCEs = [];
    const lockedSupportCEs = [];
    const customCEs = [];
    let customOwnCECount = 0;
    const ceFromKey = (key) => {
        const [kind, id] = String(key || '').split(':');
        if (kind === 'universal') return {type: 'universal', universalType: id};
        if (kind === 'trait') return {type: 'trait', trait: id};
        return null;
    };
    slotPlans.forEach((plan, index) => {
        if (plan.servantId && plan.role !== 'support' && plan.role !== 'system' && plan.role !== 'disabled') {
            lockedServantIds.push(String(plan.servantId));
            if (plan.formKey) lockedFormOverrides[String(plan.servantId)] = plan.formKey;
        }
        for (const field of ['ce', 'ce2']) {
            const lock = plan[field];
            if (!lock || plan.role === 'system' || plan.role === 'disabled') continue;
            if (lock.kind === 'bond') {
                const ce = ceFromKey(lock.key);
                if (ce) (plan.role === 'support' ? lockedSupportCEs : lockedOwnCEs).push(ce);
            } else if (lock.kind === 'custom') {
                customCEs.push({
                    type: 'none',
                    name: `自定义礼装 ${index + 1}` ,
                    bonusRate: 0,
                    cost: Number(lock.cost) || 0,
                    custom: true
                });
                if (plan.role !== 'support') customOwnCECount++;
            }
        }
    });
    constraints.requiredServantIds = [...new Set([...(constraints.requiredServantIds || []), ...lockedServantIds])];
    Object.assign(constraints.formOverrides, lockedFormOverrides);
    // 必选礼装张数合并：搜索约束 chip 的语义是「至少 1 张」，槽位锁定的语义是「这些槽各自固定一张」。
    // ce 锁会自动生成 required chip（syncSlotConstraintChips），所以两边必须逐 key 取 max——
    // 相加会把每张 ce 锁都算成 2 张（5%/2.5% 的去重上限是 4，重复项不会被丢掉，会真的传给 Worker）；
    // ce2 锁不生成 chip，取 max 后仍按锁定张数计入。
    // 张数上限不在这里截断：与池子（全局约束）不符时在建池之后统一报错。
    const countCEByKey = (list) => {
        const counts = new Map();
        for (const ce of list || []) {
            const key = ceConstraintKeyOf(ce);
            if (!key) continue;
            const entry = counts.get(key);
            if (entry) entry.count++;
            else counts.set(key, {count: 1, sample: ce});
        }
        return counts;
    };
    const mergeRequiredCEs = (chipList, lockList) => {
        const chips = countCEByKey(chipList);
        const locks = countCEByKey(lockList);
        const merged = [];
        for (const key of new Set([...chips.keys(), ...locks.keys()])) {
            const chip = chips.get(key);
            const lock = locks.get(key);
            const need = Math.max(chip?.count || 0, lock?.count || 0);
            const sample = lock?.sample || chip.sample;
            for (let i = 0; i < need; i++) merged.push(sample);
        }
        return merged;
    };
    constraints.ownCE.required = mergeRequiredCEs(constraints.ownCE.required, lockedOwnCEs);
    constraints.supportCE.required = mergeRequiredCEs(constraints.supportCE.required, lockedSupportCEs);
    // 与 Worker 口径一致：必选优先于排除。页面侧的礼装池不做排除过滤（Worker 会先剔除排除项、
    // 再把必选键从排除集合里删掉），所以这里不用也不能动 excluded 列表。
    // 先终止可能还在跑的上一轮任务，避免两份结果互相覆盖
    stopActiveCalc();
    clearTopResults();

    const partyProviders = collectPartyProviders(userOptions.activeEventIds);
    let filteredServants = filterServantsByUserOptions(allServants, userOptions, currentTeamMode);

    // 职阶约束：必选职阶 = 只允许这些；排除职阶 = 从允许集合里去掉
    const allowedClassKeys = buildAllowedClassKeys(constraints.classConstraints);
    if (allowedClassKeys.size === 0) {
        alert('职阶约束排除了所有职阶，无法组队');
        return null;
    }
    // 必选从者与职阶约束冲突时先给出明确提示
    for (const svtId of constraints.requiredServantIds) {
        const svt = allServants.find(s => String(s.id) === String(svtId));
        if (svt && currentTeamMode === 'pillar' && excludedByPillarBond(svt, userOptions)) {
            alert(`「${svt.name || svt.id}」当前为羁绊 ${svt.friendshipRank} 级，请取消必选或锁定，或调整羁绊筛选。`);
            return null;
        }
        if (svt && !allowedClassKeys.has(classKeyOf(svt))) {
            alert(`必选从者「${svt.name || svt.id}」的职阶被职阶约束排除，请调整职阶约束或从者约束`);
            return null;
        }
    }

    // 排除从者/职阶外的从者直接移出候选池；必选从者即使被「拥有/可升级」筛选排除也要补回来，
    // 否则 Worker 收到一个池子里没有的必选 ID 只能判定无解。
    const excludedConstraintIds = new Set(constraints.excludedServantIds.map(String));
    filteredServants = filteredServants
        .filter(s => !excludedConstraintIds.has(String(s.id)))
        .filter(s => allowedClassKeys.has(classKeyOf(s)));
    const addRequiredServant = (svt) => {
        if (!svt) return;
        if (currentTeamMode === 'grand' && !matchGrandClass(svt.className)) return;
        if (!filteredServants.some(item => String(item.id) === String(svt.id))) filteredServants.push(svt);
    };

    let grandServants = [];
    if (currentTeamMode === 'grand') {
        // 戴冠战模式下，己方出战的所有从者都必须是该职阶！
        filteredServants = filteredServants.filter(s => matchGrandClass(s.className));

        for (const svtId of constraints.requiredServantIds) {
            addRequiredServant(allServants.find(s => String(s.id) === String(svtId)));
        }

        grandServants = filteredServants.filter(s => s.isGrandSvt === true || s.isGrandSvt === 'true' || s.isGrandSvt === 1 || s.isGrandSvt === '1');
        if (grandServants.length === 0) {
            const chName = GRAND_CLASS_NAMES[currentGrandClass] || currentGrandClass;
            alert(`⚠️ 未找到已拥有或符合筛选条件的 [${chName}] 职阶的己方冠位从者！\n根据戴冠战规则，队伍中必须包含且只能有1个所选职阶的己方冠位从者。请先调整筛选条件。`);
            return null;
        }
    } else {
        for (const svtId of constraints.requiredServantIds) {
            addRequiredServant(allServants.find(s => String(s.id) === String(svtId)));
        }
    }

    const costLimit = getCostLimit();
    const customCECostTotal = customCEs.reduce((sum, ce) => sum + (Number(ce.cost) || 0), 0);
    const effectiveCostLimit = Math.max(0, costLimit - customCECostTotal);
    // 己方可用从者位 = 6 − 不可用位（系统助战/禁用）− 好友助战位（0 或 1）
    // 己方礼装位   = 己方从者位 + 每个己方冠位从者的额外礼装位（取上限）
    //                戴冠战固定 1；柱子战 = 己方从者位数（全员冠位时每人都多 1 位）
    const inactiveSlotCount = slotPlans.filter(plan => plan.role === 'system' || plan.role === 'disabled').length;
    const supportSlotCount = userOptions.disableFriendSupport ? 0 : 1;
    const ownServantSlots = Math.max(0, 6 - inactiveSlotCount - supportSlotCount);
    const grandOwnCount = currentTeamMode === 'grand' ? 1 : (currentTeamMode === 'pillar' ? ownServantSlots : 0);
    const ceSlotLimit = Math.max(0, ownServantSlots + grandOwnCount - customOwnCECount);
    const cePool = buildOwnCEPool(userOptions, currentTeamMode);
    const supportCEPool = buildSupportCEPool(userOptions, currentTeamMode);
    for (const supportKey of ['universal:bond_5_ce', 'universal:universal_2_5', 'universal:bond_2_ce']) {
        const base = supportCEPool.find(ce => ceConstraintKeyOf(ce) === supportKey);
        if (base) supportCEPool.push({...base});
    }

    // 传给 Worker 前先把「排除」应用到礼装池：必选/槽位锁定优先（与 Worker 同口径），
    // 后面的可行性校验和 payload 用的都是同一份已应用约束的池子。
    const requiredOwnKeys = countCEByKey(constraints.ownCE.required);
    const requiredSupportKeys = countCEByKey(constraints.supportCE.required);
    constraints.ownCE.excluded = (constraints.ownCE.excluded || []).filter(ce => !requiredOwnKeys.has(ceConstraintKeyOf(ce)));
    constraints.supportCE.excluded = (constraints.supportCE.excluded || []).filter(ce => !requiredSupportKeys.has(ceConstraintKeyOf(ce)));
    const excludedOwnKeys = new Set((constraints.ownCE.excluded || []).map(ceConstraintKeyOf).filter(Boolean));
    const excludedSupportKeys = new Set((constraints.supportCE.excluded || []).map(ceConstraintKeyOf).filter(Boolean));
    const effectiveCePool = cePool.filter(ce => !excludedOwnKeys.has(ceConstraintKeyOf(ce)));
    const effectiveSupportCEPool = supportCEPool.filter(ce => !excludedSupportKeys.has(ceConstraintKeyOf(ce)));

    // 必选礼装必须真的在池子里：池子由全局约束（勾选 + 张数）决定。约束无解时在这里就报错，
    // 不要等 Worker 抛「不在当前礼装池中」，更不能像旧版那样按硬编码上限静默丢弃必选项。
    const validateRequiredCEs = (requiredList, poolList, sideLabel) => {
        const required = countCEByKey(requiredList);
        const pool = countCEByKey(poolList);
        let total = 0;
        for (const [key, info] of required) {
            total += info.count;
            const poolInfo = pool.get(key);
            const have = poolInfo?.count || 0;
            if (have >= info.count) continue;
            const name = getCEDisplayName(poolInfo?.sample || info.sample);
            alert(have === 0
                ? `${sideLabel}必选礼装「${name}」当前未启用（全局约束里未勾选或张数为 0），无法满足必选要求`
                : `${sideLabel}必选礼装「${name}」需要 ${info.count} 张，但当前全局约束最多允许 ${have} 张`);
            return null;
        }
        return total;
    };
    const requiredOwnTotal = validateRequiredCEs(constraints.ownCE.required, effectiveCePool, '己方');
    if (requiredOwnTotal === null) return null;
    if (requiredOwnTotal > ceSlotLimit) {
        alert(`必选己方礼装共 ${requiredOwnTotal} 张，超过礼装位上限 ${ceSlotLimit} 张`);
        return null;
    }
    // 助战按冠位处理时多 1 个礼装位（戴冠战 / 柱子战：柱子战的助战也设定为冠位）
    const supportSlots = currentTeamMode === 'grand' || currentTeamMode === 'pillar' ? 2 : 1;
    const requiredSupportTotal = validateRequiredCEs(constraints.supportCE.required, effectiveSupportCEPool, '助战');
    if (requiredSupportTotal === null) return null;
    if (requiredSupportTotal > supportSlots) {
        alert(`必选助战礼装共 ${requiredSupportTotal} 张，超过助战礼装位 ${supportSlots} 个`);
        return null;
    }
    const btnCalculate = document.getElementById('btn-calculate-optimal');
    const originalText = btnCalculate ? btnCalculate.innerHTML : '';
    if (btnCalculate) {
        btnCalculate.disabled = true;
        btnCalculate.innerHTML = '⚙️ 后台高性能计算中...';
        btnCalculate.style.backgroundColor = '#17a2b8';
    }
    calculateButtonState = btnCalculate ? {button: btnCalculate, text: originalText} : null;

    // 自适应并行 + 批次协调：准备 Worker 按批次编码礼装组合，页面只向空闲 Worker 派发下一批，
    // 每批完成后合并结果并把全局 top5 阈值下发给后续批次（共享全局阈值剪枝）。
    const BATCH_SIZE = 512;
    const hardwareWorkers = Math.max(1, navigator.hardwareConcurrency || 4);
    const calcStartedAt = performance.now();
    let totalBatches = 0;
    let nextBatchIndex = 0;
    let completedBatches = 0;
    let activeWorkerCount = 0;
    let activeJobs = 0;
    let calcFinalized = false;
    let calcConstraintError = null;
    let batches = [];
    const idleSlots = [];
    const bySignature = new Map();
    const globalTop = [];
    const metrics = {
        evaluationCount: 0,
        dupSkipped: 0,
        cePruned: 0,
        crossPruned: 0,
        contextPruned: 0,
        comboPruned: 0,
        bucketCacheHits: 0,
        bucketCacheMisses: 0,
        bucketCacheEvicted: 0
    };

    const mergeBatchMetrics = (data) => {
        metrics.evaluationCount += data.evaluationCount || 0;
        metrics.dupSkipped += data.dupSkipped || 0;
        metrics.cePruned += data.cePruned || 0;
        metrics.crossPruned += data.crossPruned || 0;
        metrics.contextPruned += data.contextPruned || 0;
        metrics.comboPruned += data.comboPruned || 0;
        metrics.bucketCacheHits += data.bucketCacheHits || 0;
        metrics.bucketCacheMisses += data.bucketCacheMisses || 0;
        metrics.bucketCacheEvicted += data.bucketCacheEvicted || 0;
    };

    // 全局 top5 仅按 Worker 精确分（totalScore）维护，用于给后续批次下发剪枝阈值；
    // 同一 signature 只保留最高分，避免跨批次重复方案影响第 5 名阈值。
    const insertGlobalTop = (item, signature) => {
        let existing = -1;
        for (let i = 0; i < globalTop.length; i++) {
            if (globalTop[i].sig === signature) {
                existing = i;
                break;
            }
        }
        if (existing >= 0) {
            if (item.totalScore <= globalTop[existing].totalScore) return;
            globalTop.splice(existing, 1);
        }
        if (globalTop.length >= 5 && item.totalScore <= globalTop[4].totalScore) return;
        let i = 0;
        while (i < globalTop.length && globalTop[i].totalScore >= item.totalScore) i++;
        globalTop.splice(i, 0, {sig: signature, totalScore: item.totalScore});
        if (globalTop.length > 5) globalTop.length = 5;
    };

    const mergeBatchResult = (data) => {
        mergeBatchMetrics(data);
        if (data.constraintError) calcConstraintError = data.constraintError;
        for (const item of data.topResults || []) {
            const signature = item.sig || `${item.totalScore}`;
            const previous = bySignature.get(signature);
            if (previous && previous.totalScore >= item.totalScore) continue;
            bySignature.set(signature, item);
            insertGlobalTop(item, signature);
        }
    };

    const finalizeCalc = () => {
        if (calcFinalized) return;
        calcFinalized = true;
        // 页面最终展示/排序以页面结算函数为准：Worker 的 total 只用于候选生成，
        // 避免戴冠战人数/站位差异导致 Worker 分数高于页面实际结算。
        // 页面重算只针对 Worker 分数最高的候选，避免批次很多时对所有 top5 重复重算
        const candidates = [...bySignature.values()]
            .sort((a, b) => b.totalScore - a.totalScore)
            .slice(0, 20);
        for (const item of candidates) {
            item.workerScore = item.totalScore;
            item.team = optimizeTeamSlotPositions(item.team, userOptions);
            const pageResult = calculateTeamBondGain(item.team, userOptions);
            // Worker 内部分数不含统一倍率（占星茶壶），最终一致性校验按页面口径换算
            item.workerScore *= pageResult.pointMultiplier || 1;
            item.totalScore = pageResult.totalPoints;
        }
        const topResults = candidates
            .sort((a, b) => b.totalScore - a.totalScore)
            .slice(0, 5);
        const elapsedMs = Math.round(performance.now() - calcStartedAt);
        window.__lastCalcMs = elapsedMs;
        console.log(`[Team Planner] 计算完成：保留 ${topResults.length} 个不同方案，去重丢弃 ${metrics.dupSkipped} 次等价枚举，礼装支配剪枝 ${metrics.cePruned} 组，交叉剪枝 ${metrics.crossPruned} 组，上界剪枝 ${metrics.comboPruned} 个礼装组合 / ${metrics.contextPruned} 个上下文，Cost 桶缓存命中 ${metrics.bucketCacheHits} / 未命中 ${metrics.bucketCacheMisses} / 淘汰 ${metrics.bucketCacheEvicted}，共评估 ${metrics.evaluationCount} 次，${activeWorkerCount} 个 Worker / ${totalBatches} 批，用时 ${elapsedMs}ms`);
        if (topResults.length > 0) {
            // 一致性检查：优化器分数与页面结算函数必须给出同一个数，否则说明两处公式已经漂移
            const mismatches = topResults.map((result, index) => ({
                index: index,
                workerScore: result.workerScore,
                pageScore: result.totalScore
            })).filter(item => Math.abs(item.workerScore - item.pageScore) > 1e-6);

            window.__scoreMismatch = mismatches.length > 0 ? mismatches : null;
            if (mismatches.length > 0) {
                console.warn('[Team Planner] 优化器与页面结算口径不一致:', mismatches);
            }

            window.__topResults = topResults;
            renderTopResultButtons(topResults.length);
            showTopResult(0); // 默认显示最优
        } else {
            alert(calcConstraintError || '未能计算出最优牵绊配置，请调整筛选条件后重试');
        }
        // 成功完成后把空闲 Worker 放回池中复用；按钮状态仍由 stopActiveCalc 恢复
        const workersToRelease = activeWorkers.splice(0);
        for (const worker of workersToRelease) {
            releaseCalcWorker(worker, workerUrl);
        }
        stopActiveCalc();
    };

    const failCalc = (message) => {
        if (calcFinalized) return;
        calcFinalized = true;
        alert(message);
        stopActiveCalc();
    };

    const fixedSupportSlot = userOptions.disableFriendSupport ? -1 : slotPlans.findIndex(plan => plan.role === 'support');
    const inactiveSlots = slotPlans
        .map((plan, index) => plan.role === 'system' || plan.role === 'disabled' ? index : -1)
        .filter(index => index >= 0);
    const servantSlotLocks = {};
    const ceSlotLocks = {};
    slotPlans.forEach((plan, index) => {
        if (plan.servantId && plan.role !== 'support') servantSlotLocks[index] = {svtId: String(plan.servantId), formKey: plan.formKey || null};
        const svt = plan.servantId ? allServants.find(item => String(item.id) === String(plan.servantId)) : null;
        const isGrandSvt = !!svt && (svt.isGrandSvt === true || svt.isGrandSvt === 'true' || svt.isGrandSvt === 1 || svt.isGrandSvt === '1');
        // 未固定从者但锁了第二张礼装时，第二礼装槽位本身已经隐含「该位必须是冠位从者」。
        // 不能因为还没固定具体冠位就丢掉 ce2 锁，交给 Worker 按冠位槽位约束处理。
        const canUseExtraCE = (currentTeamMode === 'grand' || currentTeamMode === 'pillar')
            && (plan.role === 'support'
                || ((plan.role === 'normal' || !plan.role) && (!plan.servantId || isGrandSvt)));
        const ceLock = {...(plan.ce || {}), ...(canUseExtraCE && plan.ce2 ? {extra: plan.ce2} : {})};
        if (Object.keys(ceLock).length > 0) ceSlotLocks[index] = ceLock;
    });
    const basePayload = {
        costLimit: effectiveCostLimit,
        ceSlotLimit,
        supportSlot: fixedSupportSlot >= 0 ? fixedSupportSlot : null,
        disableFriendSupport: !!userOptions.disableFriendSupport,
        inactiveSlots,
        servantSlotLocks,
        ceSlotLocks,
        supportCEPool: [...effectiveSupportCEPool], // 已应用排除的助战礼装池
        servantPool: filteredServants,     // 从者带上 forms，由 Worker 按形态建候选
        cePool: effectiveCePool,           // 已应用排除的己方礼装池
        baseBond: userOptions.baseBond,
        mode: currentTeamMode,
        selectedClass: currentGrandClass,
        grandServants: grandServants,
        currentEvents: window.currentEvents || [],
        partyProviders,
        constraints,
        userOptions,
        algorithm: 'dp'
    };

    // 准备 Worker：共享预处理只算一次（entries/剪枝/supportCombos/partyStates/礼装组合枚举），
    // 完成后按分片下发紧凑数据，DP Worker 只做自己那一份组合的选人 DP。
    // Worker 与页面资源共用 config.js 的 assetVersion（由 index.html 注入 window.__ASSET_VERSION__）
    const workerUrl = `/optimal-bond-worker.js?v=${window.__ASSET_VERSION__ || '0'}`;
    const dispatchNextBatch = () => {
        while (idleSlots.length > 0 && nextBatchIndex < totalBatches) {
            const slot = idleSlots.pop();
            const batchId = nextBatchIndex;
            const batch = batches[nextBatchIndex++];
            // 共享全局 top5 阈值：仅当全局已有 5 个不同方案时下发第 5 名分数
            const threshold = globalTop.length >= 5 ? globalTop[4].totalScore : null;
            slot.busy = true;
            activeJobs++;
            slot.worker.postMessage({
                action: 'calculateBatch',
                batchId,
                payload: {shardCombos: batch, initialThreshold: threshold}
            });
        }
        if (activeJobs === 0 && nextBatchIndex >= totalBatches) finalizeCalc();
    };

    const spawnBatchWorkers = (prepared) => {
        const base = prepared.base;
        batches = prepared.batches || [];
        totalBatches = batches.length;
        if (totalBatches === 0) {
            finalizeCalc();
            return;
        }
        // 自适应分片：小任务（普通/戴冠/小约束）只开 1 个 Worker，避免启动与重复固定开销；
        // 柱子战等大任务才启用多核。估算量只用于 Worker 数量，不改变搜索完整性。
        const comboCount = Number(base.comboCount) || 0;
        const supportCount = (base.supportCombos && base.supportCombos.length) || 1;
        const partyCount = (base.partyStates && base.partyStates.length) || 1;
        const assignCount = (base.requiredAssignments && base.requiredAssignments.length) || 1;
        const workEstimate = Number(base.workEstimate) || comboCount * supportCount * partyCount * assignCount;
        let desiredWorkers = 1;
        if (workEstimate >= 200000) desiredWorkers = hardwareWorkers;
        else if (workEstimate >= 80000) desiredWorkers = Math.min(hardwareWorkers, 2);
        // 精确前后排 DP 的每 Worker 状态表/带宽开销更大；柱子战实测 4 Worker 过度争用，
        // 限制为 2 个 Worker 可显著低于 4 Worker 的墙钟时间。
        if (base.objective === 'exactT') desiredWorkers = Math.min(desiredWorkers, 2);
        desiredWorkers = Math.max(1, Math.min(desiredWorkers, totalBatches));
        activeWorkerCount = desiredWorkers;
        try {
            for (let i = 0; i < desiredWorkers; i++) {
                const worker = acquireCalcWorker(workerUrl);
                activeWorkers.push(worker);
                const slot = {worker, busy: false};
                worker.onmessage = (e) => {
                    const data = e.data || {};
                    if (data.status === 'done') {
                        mergeBatchResult(data.data || {});
                        slot.busy = false;
                        activeJobs--;
                        completedBatches++;
                        idleSlots.push(slot);
                        if (btnCalculate) {
                            btnCalculate.innerHTML = `⚙️ 计算中 (${completedBatches}/${totalBatches} 批)...`;
                        }
                        dispatchNextBatch();
                    } else if (data.status === 'error') {
                        failCalc('高性能计算过程中发生错误: ' + data.error);
                    }
                };
                worker.onerror = () => failCalc('计算模块加载失败，请刷新页面后重试');
                worker.postMessage({action: 'init', payload: {prepared: base}});
                idleSlots.push(slot);
            }
            dispatchNextBatch();
        } catch (err) {
            console.error('创建优化器 Worker 失败:', err);
            failCalc('计算模块加载失败，请刷新页面后重试');
        }
    };

    try {
        const prepWorker = acquireCalcWorker(workerUrl);
        activeWorkers.push(prepWorker);
        prepWorker.onmessage = (e) => {
            const data = e.data || {};
            if (data.status === 'error') {
                failCalc('高性能计算过程中发生错误: ' + data.error);
                return;
            }
            if (data.status !== 'prepared') return;
            // 准备阶段完成：回收准备 Worker（错误路径也先清掉，避免 stopActiveCalc 重复清理）
            const prepIndex = activeWorkers.indexOf(prepWorker);
            if (prepIndex >= 0) activeWorkers.splice(prepIndex, 1);
            // 准备 Worker 放回池中，随后可直接作为本轮的 DP Worker 复用
            releaseCalcWorker(prepWorker, workerUrl);
            const prepared = data.data || {};
            if (prepared.constraintError) {
                failCalc(prepared.constraintError);
                return;
            }
            if (prepared.earlyResult) {
                mergeBatchResult(prepared.earlyResult);
                activeWorkerCount = 0;
                totalBatches = 0;
                finalizeCalc();
                return;
            }
            spawnBatchWorkers(prepared);
        };
        prepWorker.onerror = () => failCalc('计算模块加载失败，请刷新页面后重试');
        prepWorker.postMessage({action: 'prepare', payload: basePayload, batchSize: BATCH_SIZE});
    } catch (err) {
        console.error('创建优化器 Worker 失败:', err);
        failCalc('计算模块加载失败，请刷新页面后重试');
        return null;
    }

}

/**
 * 渲染前五最优方案切换按钮
 */
function renderTopResultButtons(count) {
    const container = document.getElementById('top-result-buttons');
    if (!container) return;
    container.innerHTML = '';
    for (let i = 0; i < count; i++) {
        const btn = document.createElement('button');
        btn.textContent = `方案 ${i + 1}`;
        btn.dataset.index = i;
        btn.onclick = () => showTopResult(i);
        container.appendChild(btn);
    }
    const add = document.createElement('button');
    add.textContent = '按场次增加羁绊';
    add.onclick = openBondRuns;
    container.appendChild(add);
}

/**
 * 显示指定索引的最优方案
 */
function showTopResult(index) {
    const results = window.__topResults;
    if (!results || !results[index]) return;
    updateTeamDisplay(results[index].team);
    // 高亮当前按钮
    document.querySelectorAll('#top-result-buttons button[data-index]').forEach((btn, i) => {
        btn.classList.toggle('active', i === index);
    });
}

function openBondRuns() {
    const dialog = document.getElementById('bond-runs-dialog');
    const form = document.getElementById('bond-runs-form');
    const input = document.getElementById('bond-runs');
    const preview = document.getElementById('bond-runs-preview');
    const submit = form.querySelector('[type="submit"]');
    const cancel = document.getElementById('bond-runs-cancel');
    const team = currentTeamData;
    const server = getPersistedServerKey();
    const {details, pointMultiplier} = calculateTeamBondGain(team, readUserOptions());
    let updates;
    input.value = '1';
    function previewRuns() {
        updates = input.validity.valid ? planBondRuns(team, details, input.valueAsNumber) : [];
        submit.disabled = updates.length === 0;
        const lines = updates.map(row =>
            `${row.name}：${row.points.toLocaleString()} × ${input.value}，实加 ${(row.friendship - row.before).toLocaleString()}（${row.beforeRank} → ${row.friendshipRank} 绊）`
        );
        if (lines.length > 0 && pointMultiplier > 1) {
            lines.unshift(`占星茶壶：单场羁绊点数 ×${pointMultiplier}`);
        }
        preview.textContent = !input.validity.valid ? '请输入正整数场次' : (lines.join('\n') || '没有可增加羁绊的己方从者');
    }
    input.oninput = previewRuns;
    cancel.onclick = () => dialog.close();
    dialog.oncancel = event => { if (input.disabled) event.preventDefault(); };
    form.onsubmit = async event => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = input.disabled = cancel.disabled = true;
        try {
            await saveTeamBond(server, updates);
            await window.refreshServantsData();
            dialog.close();
        } catch (err) {
            preview.textContent = err.message;
        } finally {
            input.disabled = cancel.disabled = false;
        }
    };
    previewRuns();
    dialog.showModal();
    input.select();
}

/**
 * 初始化特性礼装选择选项
 */
function initTraitCEOptions() {
    const container = document.getElementById('trait-ce-options');
    if (!container) return;

    const previousChecked = new Map();
    container.querySelectorAll('input[type="checkbox"]').forEach(checkbox => {
        previousChecked.set(checkbox.value, checkbox.checked);
    });
    container.innerHTML = '';
    getTraitCEChoices().forEach(choice => {
        const traitName = choice.name;
        const bonusRate = choice.bonusRate * 100;

        const label = document.createElement('label');
        label.className = 'checkbox-label';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.id = `trait-${choice.key}`;
        checkbox.value = choice.key;
        checkbox.checked = previousChecked.has(choice.key) ? previousChecked.get(choice.key) : true;

        const text = document.createElement('span');
        text.textContent = `${traitName} (+${bonusRate}%)`;

        label.appendChild(checkbox);
        label.appendChild(text);
        container.appendChild(label);
    });
}
window.initPlannerTraitCEOptions = initTraitCEOptions;

function initConfigSectionCollapse() {
    document.querySelectorAll('.config-section.collapsible > .config-label').forEach(label => {
        if (label.dataset.collapseBound === '1') return;
        label.dataset.collapseBound = '1';
        label.addEventListener('click', event => {
            if (event.target.closest('.tooltip-icon, .filter-tooltip')) return;
            const section = label.closest('.config-section');
            if (section) section.classList.toggle('collapsed');
        });
    });
}

/**
 * 初始化模式切换滑动胶囊及双面板显示切换
 */
function initModeToggle() {
    const toggleContainer = document.getElementById('team-mode-toggle');
    if (!toggleContainer) {
        // DOM可能尚未加载完毕，稍后重试
        setTimeout(initModeToggle, 100);
        return;
    }

    const tabs = toggleContainer.querySelectorAll('.mode-tab');
    const grandClassSection = document.getElementById('grand-class-section');
    const excludeTen = document.getElementById('exclude-bond-ten');
    const includeCapped = document.getElementById('include-capped-bond');
    document.getElementById('pillar-bond-filter').addEventListener('change', ({target}) => {
        if (target === excludeTen && target.checked) includeCapped.checked = false;
        if (target === includeCapped && target.checked) excludeTen.checked = false;
        stopActiveCalc();
        clearTopResults();
    });
    const pillarRuleTip = document.getElementById('pillar-servant-rule-tip');
    const pillarRuleTooltip = document.getElementById('pillar-servant-rule-tooltip');
    const teamSlotsContainer = document.querySelector('.team-slots');
    if (teamSlotsContainer) teamSlotsContainer.dataset.teamMode = currentTeamMode;

    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            const selectedMode = tab.getAttribute('data-mode');
            if (selectedMode === currentTeamMode) return;

            currentTeamMode = selectedMode;
            window.currentTeamMode = currentTeamMode;
            if (teamSlotsContainer) teamSlotsContainer.dataset.teamMode = currentTeamMode;
            if (pillarRuleTip) pillarRuleTip.style.display = currentTeamMode === 'pillar' ? 'inline-flex' : 'none';
            document.getElementById('pillar-bond-filter').style.display = currentTeamMode === 'pillar' ? 'inline-flex' : 'none';
            if (pillarRuleTooltip) pillarRuleTooltip.style.display = currentTeamMode === 'pillar' ? '' : 'none';

            // 模式变了，上一轮算出的队伍不再适用：终止在算任务并清掉旧方案
            stopActiveCalc();
            clearTopResults();

            // 切换标签高亮
            tabs.forEach(t => t.classList.remove('active'));
            tab.classList.add('active');

            // 根据选中的模式显示/隐藏戴冠战出战职阶设定行，保留其它面板区域一致共用
            const ownBond5MaxInput = document.getElementById('own-bond5-max');
            const ownBond2MaxInput = document.getElementById('own-bond-2-max');
            if (currentTeamMode === 'grand') {
                toggleContainer.classList.add('grand-active');
                if (grandClassSection) grandClassSection.style.display = 'block';
                if (ownBond5MaxInput) {
                    // 5% 通用礼装上限普通/戴冠战统一为 5 张（游戏里也只有 5 张）
                    ownBond5MaxInput.max = 5;
                    ownBond5MaxInput.value = 5;
                }
                // 2% 通用礼装：戴冠战 = 6 从者位 + 1 额外礼装位，上限 7
                if (ownBond2MaxInput) {
                    ownBond2MaxInput.max = 7;
                    if (parseInt(ownBond2MaxInput.value) > 7) {
                        ownBond2MaxInput.value = 7;
                    }
                }
            } else {
                toggleContainer.classList.remove('grand-active');
                if (grandClassSection) grandClassSection.style.display = 'none';
                if (ownBond5MaxInput) {
                    ownBond5MaxInput.max = 5;
                    if (parseInt(ownBond5MaxInput.value) > 5) {
                        ownBond5MaxInput.value = 5;
                    }
                }
                // 2% 通用礼装上限：普通 6；柱子战 12（6 从者位 × 2 个礼装位）
                const bond2Max = currentTeamMode === 'pillar' ? 12 : 6;
                if (ownBond2MaxInput) {
                    ownBond2MaxInput.max = bond2Max;
                    if (parseInt(ownBond2MaxInput.value) > bond2Max) {
                        ownBond2MaxInput.value = bond2Max;
                    }
                }
            }

            console.log(`[Team Planner] 模式切换成功，当前模式为: ${currentTeamMode}`);
            syncClassConstraintWithMode();
            applyQuestPresetForMode(currentTeamMode);
        });
    });
}

function applyQuestPresetForMode(mode) {
    const presetToValue = {
        normal: '3797',
        grand: '4748',
        pillar: '5436'
    };
    const preset = document.getElementById('base-bond-preset');
    const input = document.getElementById('base-bond');
    const value = presetToValue[mode];
    if (!preset || !input || !value) return;
    preset.value = value;
    input.value = value;
    if (currentTeamData) updateTeamDisplay(currentTeamData);
}

function initBaseBondPreset() {
    const preset = document.getElementById('base-bond-preset');
    const input = document.getElementById('base-bond');
    if (!preset || !input || preset.dataset.bound === '1') return;
    preset.dataset.bound = '1';
    preset.addEventListener('change', () => {
        if (!preset.value) return;
        input.value = preset.value;
        if (currentTeamData) updateTeamDisplay(currentTeamData);
    });
    input.addEventListener('input', () => {
        preset.value = '';
    });
}

/**
 * 初始化冠位戴冠战专属职阶选择按钮组 (单选交互)
 */
function initGrandClassSelector() {
    const selectorContainer = document.getElementById('grand-class-selector');
    if (!selectorContainer) {
        // 延迟重试，保证 DOM 加载完毕
        setTimeout(initGrandClassSelector, 100);
        return;
    }

    const classBtns = selectorContainer.querySelectorAll('.class-selector-btn');

    classBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const selectedClass = btn.getAttribute('data-class');
            if (selectedClass === currentGrandClass) return;

            currentGrandClass = selectedClass;
            window.currentGrandClass = currentGrandClass;

            // 清除其他按钮的激活态，激活当前按钮
            classBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            console.log(`[Grand Planner] 戴冠战出战职阶设定更改为: ${currentGrandClass}`);
            syncClassConstraintWithMode();
        });
    });
}

// ==================== 搜索约束 UI ====================
const CONSTRAINT_CE_OPTION_IDS = ['own-lunch', 'own-bond5', 'own-universal-2_5', 'own-bond-2', 'own-portrait',
    'support-tea', 'support-lunch', 'support-bond5', 'support-universal-2_5', 'support-bond-2', 'support-portrait'];

// 从者候选池：默认只列已拥有从者；未勾选「只选择已拥有从者」时列全部。
// 图鉴 NPC 不可编入队伍，始终排除。
function getConstraintCandidates() {
    const all = allServants.filter(svt => svt && !isNpcOnlyServant(svt));
    const userOptions = readUserOptions();
    const modeAllowed = currentTeamMode === 'pillar'
        ? all.filter(svt => isServantAllowedInMode(svt, currentTeamMode))
        : all;
    if (!userOptions.servantOwned) return modeAllowed;
    const owned = modeAllowed.filter(svt => svt.status === '2');
    return owned.length > 0 ? owned : modeAllowed;
}

// 职阶筛选只给 7 骑 + Extra 8 项；所有非七骑（Shielder/Ruler/…/Beast）都归到 Extra
// 职阶键与归一化（七骑/extra、allowed 集合推导）统一在 modules/classConstraint.js，
// 这里只保留按钮 UI 用的显示名
const CLASS_FILTER_LABELS = {
    saber: 'Saber', archer: 'Archer', lancer: 'Lancer', rider: 'Rider',
    caster: 'Caster', assassin: 'Assassin', berserker: 'Berserker', extra: 'Extra'
};
const CONSTRAINT_CLASS_FILTERS = ALL_CLASS_KEYS.map(key => ({key, label: CLASS_FILTER_LABELS[key] || key}));

function matchesConstraintClassFilter(svt, key) {
    return classKeyOf(svt) === key;
}

function setClassConstraintButtonState(button, state) {
    button.dataset.state = state;
    button.classList.toggle('is-required', state === 'required');
    button.classList.toggle('is-excluded', state === 'excluded');
    const icon = button.querySelector('.class-state-icon');
    if (icon) icon.innerHTML = state === 'required' ? CONSTRAINT_ICON_REQUIRED : (state === 'excluded' ? CONSTRAINT_ICON_EXCLUDED : '');
    button.title = state === 'required' ? '必选：只允许该职阶' : (state === 'excluded' ? '排除该职阶' : '不限制');
}

function cycleClassConstraintButton(button) {
    if (button.disabled) return;
    const order = ['', 'required', 'excluded'];
    const current = button.dataset.state || '';
    setClassConstraintButtonState(button, order[(order.indexOf(current) + 1) % order.length]);
}

// 戴冠战只能选所选职阶：进入时自动把该职阶设为必选、其余锁成排除；退出时还原手选状态
const classConstraintBackup = new Map();

function getGrandConstraintClassKey() {
    return SEVEN_CLASSES.has(currentGrandClass) ? currentGrandClass : 'extra';
}

function syncClassConstraintWithMode() {
    const buttons = [...document.querySelectorAll('#constraint-class-row .constraint-class-btn')];
    if (buttons.length === 0) return;
    const hint = document.querySelector('#constraint-section .constraint-hint');

    if (currentTeamMode === 'grand') {
        if (classConstraintBackup.size === 0) {
            buttons.forEach(button => classConstraintBackup.set(button.dataset.classKey, button.dataset.state || ''));
        }
        const forcedKey = getGrandConstraintClassKey();
        const forcedLabel = CONSTRAINT_CLASS_FILTERS.find(filter => filter.key === forcedKey)?.label || forcedKey;
        buttons.forEach(button => {
            const forced = button.dataset.classKey === forcedKey;
            setClassConstraintButtonState(button, forced ? 'required' : 'excluded');
            button.disabled = true;
            button.classList.add('is-locked');
        });
        if (hint) hint.textContent = `戴冠战：强制必选 ${forcedLabel}，其余职阶不可选`;
    } else {
        buttons.forEach(button => {
            button.disabled = false;
            button.classList.remove('is-locked');
            setClassConstraintButtonState(button, classConstraintBackup.get(button.dataset.classKey) || '');
        });
        classConstraintBackup.clear();
        if (hint) hint.textContent = '单击循环：必选（只允许该职阶）→ 排除 → 不限制';
    }
}

// chip / 头像角标用图案区分必选与排除：锁 = 必选，禁用 = 排除
const CONSTRAINT_ICON_REQUIRED = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><rect x="3.5" y="7" width="9" height="7" rx="1.5" fill="currentColor"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const CONSTRAINT_ICON_EXCLUDED = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.6"/><line x1="3.9" y1="12.1" x2="12.1" y2="3.9" stroke="currentColor" stroke-width="1.6"/></svg>';
const CONSTRAINT_FACE_FALLBACK = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTAwIiBoZWlnaHQ9IjEwMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjZGRkIi8+PC9zdmc+';
const constraintPickerState = {classes: new Set(), rarities: new Set()};

function getConstraintServantChips() {
    return [...(document.getElementById('constraint-servant-box')?.querySelectorAll('.constraint-servant-chip') || [])];
}

function getConstraintFaceUrl(svt) {
    return svt.faceLocal || `/images/servants/f_${svt.id}.png`;
}

// 从者约束 chip：必选在前、排除在后；同一从者只能在一个状态里
function sortConstraintServantChips() {
    const box = document.getElementById('constraint-servant-box');
    const input = document.getElementById('constraint-servant-input');
    if (!box || !input) return;
    const chips = getConstraintServantChips();
    const ordered = [
        ...chips.filter(chip => chip.dataset.state === 'required'),
        ...chips.filter(chip => chip.dataset.state !== 'required')
    ];
    for (const chip of ordered) box.insertBefore(chip, input);
}

function setConstraintServantChipState(chip, state) {
    chip.dataset.state = state;
    chip.classList.toggle('is-required', state === 'required');
    chip.classList.toggle('is-excluded', state === 'excluded');
    const mark = chip.querySelector('.constraint-chip-mark');
    if (mark) mark.innerHTML = state === 'required' ? CONSTRAINT_ICON_REQUIRED : CONSTRAINT_ICON_EXCLUDED;
    const name = chip.querySelector('.constraint-chip-name')?.textContent || '';
    chip.title = `${state === 'required' ? '必选' : '排除'}：${name}`;
    onSlotChipExcluded(chip, state);
}

function addConstraintServantChip(state, svt) {
    const box = document.getElementById('constraint-servant-box');
    const input = document.getElementById('constraint-servant-input');
    if (!box || !input || !svt) return;
    const svtId = String(svt.id);
    const existing = getConstraintServantChips().find(chip => chip.dataset.svtId === svtId);
    if (existing) {
        if (existing.dataset.state !== state) {
            setConstraintServantChipState(existing, state);
            sortConstraintServantChips();
            renderConstraintPicker();
        }
        return;
    }
    const chip = document.createElement('span');
    chip.className = 'constraint-chip constraint-servant-chip';
    chip.dataset.svtId = svtId;
    chip.innerHTML = `<span class="constraint-chip-mark"></span><span class="constraint-chip-name">${svt.name || svtId}</span>
        <button type="button" class="constraint-chip-remove" title="移除">×</button>`;
    setConstraintServantChipState(chip, state);
    box.insertBefore(chip, input);
    sortConstraintServantChips();
    renderConstraintPicker();
}

// ==================== 从者头像选择下拉 ====================
function ensureConstraintPicker() {
    const picker = document.getElementById('constraint-servant-picker');
    if (!picker || picker.dataset.bound === '1') return;
    picker.dataset.bound = '1';
    picker.addEventListener('click', event => {
        event.stopPropagation();
        const classButton = event.target.closest('[data-class-filter]');
        if (classButton) {
            toggleConstraintFilter('classes', classButton.dataset.classFilter);
            return;
        }
        const rarityButton = event.target.closest('[data-rarity-filter]');
        if (rarityButton) {
            toggleConstraintFilter('rarities', rarityButton.dataset.rarityFilter);
            return;
        }
        const action = event.target.closest('[data-pick-action]');
        if (action) {
            const card = action.closest('.picker-servant');
            const svt = allServants.find(item => String(item.id) === String(card?.dataset.svtId));
            if (svt) { addConstraintServantChip(action.dataset.pickAction, svt); reconcileSlotPlansWithConstraints(); }
        }
    });
}

// 职阶/星级都是单选：再点一次当前项则回到「全部」
function toggleConstraintFilter(dimension, value) {
    const target = constraintPickerState[dimension];
    if (!target) return;
    const wasActive = target.has(value);
    target.clear();
    if (value !== 'all' && !wasActive) target.add(value);
    renderConstraintPicker();
}

function renderConstraintPicker() {
    const grid = document.getElementById('constraint-picker-grid');
    if (!grid) return;
    const basePool = getConstraintCandidates();
    const classRow = document.getElementById('constraint-filter-class');
    const rarityRow = document.getElementById('constraint-filter-rarity');
    const input = document.getElementById('constraint-servant-input');
    const query = String(input?.value || '').trim().toLowerCase();
    const states = new Map(getConstraintServantChips().map(chip => [chip.dataset.svtId, chip.dataset.state]));

    const raritiesPresent = [...new Set(basePool.map(svt => String(svt.rarity ?? 0)))]
        .sort((a, b) => Number(b) - Number(a));

    if (classRow) {
        classRow.innerHTML = [
            `<button type="button" class="constraint-filter-btn${constraintPickerState.classes.size === 0 ? ' active' : ''}" data-class-filter="all">全部职阶</button>`,
            ...CONSTRAINT_CLASS_FILTERS.map(filter => `<button type="button" class="constraint-filter-btn${constraintPickerState.classes.has(filter.key) ? ' active' : ''}" data-class-filter="${filter.key}">${filter.label}</button>`)
        ].join('');
    }
    if (rarityRow) {
        rarityRow.innerHTML = [
            `<button type="button" class="constraint-filter-btn${constraintPickerState.rarities.size === 0 ? ' active' : ''}" data-rarity-filter="all">全部星级</button>`,
            ...raritiesPresent.map(rarity => `<button type="button" class="constraint-filter-btn${constraintPickerState.rarities.has(rarity) ? ' active' : ''}" data-rarity-filter="${rarity}">${rarity}★</button>`)
        ].join('');
    }

    const filtered = basePool
        .filter(svt => constraintPickerState.classes.size === 0
            || CONSTRAINT_CLASS_FILTERS.some(filter => constraintPickerState.classes.has(filter.key) && matchesConstraintClassFilter(svt, filter.key)))
        .filter(svt => constraintPickerState.rarities.size === 0 || constraintPickerState.rarities.has(String(svt.rarity ?? 0)))
        .filter(svt => {
            if (!query) return true;
            return String(svt.name || '').toLowerCase().includes(query)
                || String(svt.collectionNo ?? '').includes(query)
                || String(svt.id).includes(query);
        })
        .sort((a, b) => (Number(b.rarity ?? 0) - Number(a.rarity ?? 0))
            || (Number(a.collectionNo ?? 0) - Number(b.collectionNo ?? 0)));

    grid.innerHTML = filtered.length === 0
        ? '<div class="picker-empty">没有符合条件的从者</div>'
        : filtered.map(svt => {
            const state = states.get(String(svt.id));
            const stateClass = state === 'required' ? ' is-required' : (state === 'excluded' ? ' is-excluded' : '');
            const mark = state === 'required' ? CONSTRAINT_ICON_REQUIRED : (state === 'excluded' ? CONSTRAINT_ICON_EXCLUDED : '');
            return `<div class="picker-servant${stateClass}" data-svt-id="${svt.id}" title="${svt.name || ''}">
                <img src="${getConstraintFaceUrl(svt)}" data-fallback="${svt.face || ''}" data-placeholder="${CONSTRAINT_FACE_FALLBACK}" alt="${svt.name || ''}" loading="lazy" onerror="if(this.dataset.fallback&&!this.dataset.fallbackTried){this.dataset.fallbackTried='1';this.src=this.dataset.fallback;}else{this.onerror=null;this.src=this.dataset.placeholder;}">
                <div class="picker-servant-name">${svt.name || svt.id}</div>
                ${mark ? `<span class="picker-state-mark">${mark}</span>` : ''}
                <div class="picker-actions">
                    <button type="button" data-pick-action="required">必选</button>
                    <button type="button" data-pick-action="excluded">排除</button>
                </div>
            </div>`;
        }).join('');
}

function openConstraintPicker() {
    ensureConstraintPicker();
    closeConstraintFormPicker();
    closeCEConstraintPicker('own');
    closeCEConstraintPicker('support');
    renderConstraintPicker();
    document.getElementById('constraint-servant-picker')?.classList.add('open');
}

function closeConstraintPicker() {
    document.getElementById('constraint-servant-picker')?.classList.remove('open');
}

// ==================== 指定形态：chip 输入框 + 头像下拉 ====================
const constraintFormPickerState = {classes: new Set(), rarities: new Set()};

// 只有存在多个形态（再临/灵衣）的从者才需要指定形态
function getConstraintFormCandidates() {
    return getConstraintCandidates().filter(svt => getServantForms(svt).length > 1);
}

function getConstraintFormChips() {
    return [...(document.getElementById('constraint-form-box')?.querySelectorAll('.constraint-form-chip') || [])];
}

function addConstraintFormChip(svt, formKey) {
    const box = document.getElementById('constraint-form-box');
    const input = document.getElementById('constraint-form-input');
    if (!box || !input || !svt) return;
    const forms = getServantForms(svt);
    if (!forms || forms.length <= 1) return;
    const key = formKey || forms[0].k;
    if (!forms.some(form => form.k === key)) return;

    const svtId = String(svt.id);
    const existing = getConstraintFormChips().find(chip => chip.dataset.svtId === svtId);
    if (existing) {
        existing.dataset.formKey = key;
        const select = existing.querySelector('select');
        if (select) select.value = key;
        renderConstraintFormPicker();
        return;
    }

    const options = forms.map(form => `<option value="${form.k}"${form.k === key ? ' selected' : ''}>${form.n}</option>`).join('');
    const chip = document.createElement('span');
    chip.className = 'constraint-chip constraint-form-chip';
    chip.dataset.svtId = svtId;
    chip.dataset.formKey = key;
    chip.innerHTML = `<span class="constraint-chip-name">${svt.name || svtId}</span>
        <select class="constraint-form-select">${options}</select>
        <button type="button" class="constraint-chip-remove" title="移除">×</button>`;
    box.insertBefore(chip, input);
    renderConstraintFormPicker();
}

function ensureConstraintFormPicker() {
    const picker = document.getElementById('constraint-form-picker');
    if (!picker || picker.dataset.bound === '1') return;
    picker.dataset.bound = '1';
    picker.addEventListener('click', event => {
        event.stopPropagation();
        const classButton = event.target.closest('[data-form-class-filter]');
        if (classButton) {
            toggleConstraintFormFilter('classes', classButton.dataset.formClassFilter);
            return;
        }
        const rarityButton = event.target.closest('[data-form-rarity-filter]');
        if (rarityButton) {
            toggleConstraintFormFilter('rarities', rarityButton.dataset.formRarityFilter);
            return;
        }
        const formButton = event.target.closest('button[data-form-key]');
        if (formButton) {
            const card = formButton.closest('.picker-servant');
            const svt = allServants.find(item => String(item.id) === String(card?.dataset.svtId));
            if (svt) { addConstraintFormChip(svt, formButton.dataset.formKey); reconcileSlotPlansWithConstraints(); }
        }
    });
}

// 职阶/星级都是单选：再点一次当前项则回到「全部」
function toggleConstraintFormFilter(dimension, value) {
    const target = constraintFormPickerState[dimension];
    if (!target) return;
    const wasActive = target.has(value);
    target.clear();
    if (value !== 'all' && !wasActive) target.add(value);
    renderConstraintFormPicker();
}

function renderConstraintFormPicker() {
    const grid = document.getElementById('constraint-form-picker-grid');
    if (!grid) return;
    const basePool = getConstraintFormCandidates();
    const state = constraintFormPickerState;
    const classRow = document.getElementById('constraint-form-filter-class');
    const rarityRow = document.getElementById('constraint-form-filter-rarity');
    const input = document.getElementById('constraint-form-input');
    const query = String(input?.value || '').trim().toLowerCase();
    const selected = new Map(getConstraintFormChips().map(chip => [chip.dataset.svtId, chip.dataset.formKey]));

    if (classRow) {
        classRow.innerHTML = [
            `<button type="button" class="constraint-filter-btn${state.classes.size === 0 ? ' active' : ''}" data-form-class-filter="all">全部职阶</button>`,
            ...CONSTRAINT_CLASS_FILTERS.map(filter => `<button type="button" class="constraint-filter-btn${state.classes.has(filter.key) ? ' active' : ''}" data-form-class-filter="${filter.key}">${filter.label}</button>`)
        ].join('');
    }
    const raritiesPresent = [...new Set(basePool.map(svt => String(svt.rarity ?? 0)))]
        .sort((a, b) => Number(b) - Number(a));
    if (rarityRow) {
        rarityRow.innerHTML = [
            `<button type="button" class="constraint-filter-btn${state.rarities.size === 0 ? ' active' : ''}" data-form-rarity-filter="all">全部星级</button>`,
            ...raritiesPresent.map(rarity => `<button type="button" class="constraint-filter-btn${state.rarities.has(rarity) ? ' active' : ''}" data-form-rarity-filter="${rarity}">${rarity}★</button>`)
        ].join('');
    }

    const filtered = basePool
        .filter(svt => state.classes.size === 0
            || CONSTRAINT_CLASS_FILTERS.some(filter => state.classes.has(filter.key) && matchesConstraintClassFilter(svt, filter.key)))
        .filter(svt => state.rarities.size === 0 || state.rarities.has(String(svt.rarity ?? 0)))
        .filter(svt => {
            if (!query) return true;
            return String(svt.name || '').toLowerCase().includes(query)
                || String(svt.collectionNo ?? '').includes(query)
                || String(svt.id).includes(query);
        })
        .sort((a, b) => (Number(b.rarity ?? 0) - Number(a.rarity ?? 0))
            || (Number(a.collectionNo ?? 0) - Number(b.collectionNo ?? 0)));

    grid.innerHTML = filtered.length === 0
        ? '<div class="picker-empty">没有需要指定形态的从者</div>'
        : filtered.map(svt => {
            const forms = getServantForms(svt);
            const chosenKey = selected.get(String(svt.id));
            const chosenName = chosenKey ? (forms.find(form => form.k === chosenKey)?.n || '') : '';
            return `<div class="picker-servant picker-form-servant${chosenKey ? ' is-required' : ''}" data-svt-id="${svt.id}" title="${svt.name || ''}">
                <img src="${getConstraintFaceUrl(svt)}" data-fallback="${svt.face || ''}" data-placeholder="${CONSTRAINT_FACE_FALLBACK}" alt="${svt.name || ''}" loading="lazy" onerror="if(this.dataset.fallback&&!this.dataset.fallbackTried){this.dataset.fallbackTried='1';this.src=this.dataset.fallback;}else{this.onerror=null;this.src=this.dataset.placeholder;}">
                <div class="picker-servant-name">${svt.name || svt.id}</div>
                ${chosenName ? `<span class="picker-state-mark picker-form-mark">${chosenName}</span>` : ''}
                <div class="picker-form-actions">
                    ${forms.map(form => `<button type="button" data-form-key="${form.k}">${form.n}</button>`).join('')}
                </div>
            </div>`;
        }).join('');
}

function openConstraintFormPicker() {
    ensureConstraintFormPicker();
    closeConstraintPicker();
    closeCEConstraintPicker('own');
    closeCEConstraintPicker('support');
    renderConstraintFormPicker();
    document.getElementById('constraint-form-picker')?.classList.add('open');
}

function closeConstraintFormPicker() {
    document.getElementById('constraint-form-picker')?.classList.remove('open');
}

function ceConstraintKeyOf(ce) {
    if (!ce) return null;
    if (ce.type === 'universal' && ce.universalType) return `universal:${ce.universalType}`;
    if (ce.type === 'trait' && ce.trait) return `trait:${ce.trait}`;
    return null;
}

// ==================== 礼装约束：chip 输入框 + 下拉 ====================
function getCEConstraintPool(side) {
    const userOptions = readUserOptions();
    const pool = side === 'support' ? buildSupportCEPool(userOptions, currentTeamMode) : buildOwnCEPool(userOptions, currentTeamMode);
    const seen = new Set();
    const result = [];
    for (const ce of pool) {
        const key = ceConstraintKeyOf(ce);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        result.push(ce);
    }
    return result;
}

function getCEConstraintChips(side) {
    return [...(document.getElementById(`constraint-${side}-ce-box`)?.querySelectorAll('.constraint-ce-chip') || [])];
}

function ceChipKey(chip) {
    return `${chip.dataset.ceKind}:${chip.dataset.ceId}`;
}

function setCEConstraintChipState(chip, state, side) {
    chip.dataset.state = state;
    chip.classList.toggle('is-required', state === 'required');
    chip.classList.toggle('is-excluded', state === 'excluded');
    const mark = chip.querySelector('.constraint-chip-mark');
    if (mark) mark.innerHTML = state === 'required' ? CONSTRAINT_ICON_REQUIRED : CONSTRAINT_ICON_EXCLUDED;
    const name = chip.querySelector('.constraint-chip-name')?.textContent || '';
    chip.title = `${state === 'required' ? '必选' : '排除'}：${name}`;
    onSlotChipExcluded(chip, state, side);
}

// 助战侧「必选」礼装最多 2 张（助战主礼装位 + 冠位战/柱子战的额外礼装位）；
// 超出时从最先加入的必选开始替换，避免出现助战位装不下的无解约束。
const SUPPORT_REQUIRED_CE_MAX = 2;

// 移除一个礼装 chip，并同步解除该侧槽位上同 key 的固定礼装锁定
function removeCEConstraintChip(chip) {
    if (!chip) return;
    const side = chip.closest('#constraint-own-ce-box') ? 'own' : 'support';
    const key = ceChipKey(chip);
    const wasRequired = chip.dataset.state === 'required';
    chip.remove();
    if (wasRequired) {
        let anyChanged = false;
        slotPlans.forEach((plan, index) => {
            const planSide = plan.role === 'support' ? 'support' : 'own';
            if (planSide !== side) return;
            let slotChanged = false;
            if (plan.ce && plan.ce.kind === 'bond' && plan.ce.key === key) {
                plan.ce = null;
                slotChanged = true;
            }
            if (plan.ce2 && plan.ce2.kind === 'bond' && plan.ce2.key === key) {
                plan.ce2 = null;
                slotChanged = true;
            }
            if (slotChanged) {
                anyChanged = true;
                renderSlotPreview(index);
            }
        });
        if (anyChanged) {
            cancelSlotCalculation();
            renderSlotPlanBadges();
        }
    }
    reconcileSlotPlansWithConstraints();
    renderConstraintPicker();
    renderConstraintFormPicker();
    renderCEConstraintPicker('own');
    renderCEConstraintPicker('support');
}

// 保证助战侧必选不超过 2 张：keepKey 是正在加入/升级为必选的那张，其余按加入顺序保留最新 2 张
function enforceSupportRequiredCECap(keepKey) {
    const required = getCEConstraintChips('support').filter(chip =>
        chip.dataset.state === 'required' && ceChipKey(chip) !== keepKey);
    while (required.length >= SUPPORT_REQUIRED_CE_MAX) {
        removeCEConstraintChip(required.shift());
    }
}

// 礼装 chip：必选在前、排除在后
function sortCEConstraintChips(side) {
    const box = document.getElementById(`constraint-${side}-ce-box`);
    const input = document.getElementById(`constraint-${side}-ce-input`);
    if (!box || !input) return;
    const chips = getCEConstraintChips(side);
    const ordered = [
        ...chips.filter(chip => chip.dataset.state === 'required'),
        ...chips.filter(chip => chip.dataset.state !== 'required')
    ];
    for (const chip of ordered) box.insertBefore(chip, input);
}

function addCEConstraintChip(side, ce, state, source = 'user') {
    const box = document.getElementById(`constraint-${side}-ce-box`);
    const input = document.getElementById(`constraint-${side}-ce-input`);
    if (!box || !input || !ce) return;
    const kind = ce.type;
    const id = ce.universalType || ce.trait;
    if (!kind || !id) return;
    const key = `${kind}:${id}`;
    const existing = getCEConstraintChips(side).find(chip => ceChipKey(chip) === key);
    if (existing) {
        if (source === 'user') existing.dataset.userConstraint = '1';
        if (existing.dataset.state !== state) {
            if (side === 'support' && state === 'required') enforceSupportRequiredCECap(key);
            setCEConstraintChipState(existing, state, side);
            sortCEConstraintChips(side);
            renderCEConstraintPicker(side);
        }
        return;
    }
    if (side === 'support' && state === 'required') enforceSupportRequiredCECap(key);
    const resolvedCE = getCEConstraintPool(side).find(item => ceConstraintKeyOf(item) === key) || ce;
    const name = getCEDisplayName(resolvedCE);
    const chip = document.createElement('span');
    chip.className = 'constraint-chip constraint-ce-chip';
    chip.dataset.ceKind = kind;
    chip.dataset.ceId = id;
    if (source === 'user') chip.dataset.userConstraint = '1';
    chip.innerHTML = `<span class="constraint-chip-mark"></span><span class="constraint-chip-name">${name}</span>
        <button type="button" class="constraint-chip-remove" title="移除">×</button>`;
    setCEConstraintChipState(chip, state, side);
    box.insertBefore(chip, input);
    sortCEConstraintChips(side);
    renderCEConstraintPicker(side);
}

function ensureCEConstraintPicker(side) {
    const picker = document.getElementById(`constraint-${side}-ce-picker`);
    if (!picker || picker.dataset.bound === '1') return;
    picker.dataset.bound = '1';
    picker.addEventListener('click', event => {
        event.stopPropagation();
        const action = event.target.closest('[data-ce-action]');
        if (!action) return;
        const row = action.closest('.constraint-ce-option');
        if (!row) return;
        const kind = row.dataset.ceKind;
        const ce = kind === 'universal'
            ? {type: 'universal', universalType: row.dataset.ceId}
            : {type: 'trait', trait: row.dataset.ceId};
        addCEConstraintChip(side, ce, action.dataset.ceAction); reconcileSlotPlansWithConstraints();
    });
}

function renderCEConstraintPicker(side) {
    const list = document.getElementById(`constraint-${side}-ce-picker-list`);
    if (!list) return;
    const pool = getCEConstraintPool(side);
    const states = new Map(getCEConstraintChips(side).map(chip => [ceChipKey(chip), chip.dataset.state]));
    list.innerHTML = pool.length === 0
        ? '<div class="picker-empty">当前礼装池为空</div>'
        : pool.map(ce => {
            const kind = ce.type;
            const id = ce.universalType || ce.trait;
            const key = ceConstraintKeyOf(ce);
            const name = getCEDisplayName(ce);
            const state = states.get(key);
            const stateClass = state === 'required' ? ' is-required' : (state === 'excluded' ? ' is-excluded' : '');
            const mark = state === 'required' ? CONSTRAINT_ICON_REQUIRED : (state === 'excluded' ? CONSTRAINT_ICON_EXCLUDED : '');
            return `<div class="constraint-ce-option${stateClass}" data-ce-kind="${kind}" data-ce-id="${id}">
                <span class="constraint-ce-option-name">${name}</span>
                ${mark ? `<span class="constraint-ce-option-mark">${mark}</span>` : ''}
                <span class="constraint-ce-option-actions">
                    <button type="button" data-ce-action="required">必选</button>
                    <button type="button" data-ce-action="excluded">排除</button>
                </span>
            </div>`;
        }).join('');
}

function openCEConstraintPicker(side) {
    ensureCEConstraintPicker(side);
    closeConstraintPicker();
    closeConstraintFormPicker();
    closeCEConstraintPicker(side === 'own' ? 'support' : 'own');
    renderCEConstraintPicker(side);
    document.getElementById(`constraint-${side}-ce-picker`)?.classList.add('open');
}

function closeCEConstraintPicker(side) {
    document.getElementById(`constraint-${side}-ce-picker`)?.classList.remove('open');
}

// 礼装池变化后重建下拉，并清掉已不在池里的 chip
function renderConstraintCEs() {
    for (const side of ['own', 'support']) {
        const poolKeys = new Set(getCEConstraintPool(side).map(ceConstraintKeyOf));
        for (const chip of getCEConstraintChips(side)) {
            if (!poolKeys.has(ceChipKey(chip))) chip.remove();
        }
        renderCEConstraintPicker(side);
    }
}

function initConstraintUI() {
    const box = document.getElementById('constraint-servant-box');
    if (!box || box.dataset.constraintInit === '1') return;
    box.dataset.constraintInit = '1';

    // 职阶约束：8 个按钮循环切换「不限制 → 必选（只允许）→ 排除」
    const classRow = document.getElementById('constraint-class-row');
    if (classRow) {
        classRow.innerHTML = CONSTRAINT_CLASS_FILTERS.map(filter =>
            `<button type="button" class="constraint-class-btn" data-class-key="${filter.key}" data-state="" title="不限制"><span class="class-filter-label">${filter.label}</span><span class="class-state-icon"></span></button>`
        ).join('');
        classRow.addEventListener('click', event => {
            const button = event.target.closest('.constraint-class-btn');
            if (button) cycleClassConstraintButton(button);
        });
    }

    const input = document.getElementById('constraint-servant-input');
    ensureConstraintPicker();

    // 点击框内任何位置（chip 的删除按钮除外）→ 光标落到输入框并打开头像下拉
    box.addEventListener('mousedown', event => {
        if (event.target.closest('.constraint-chip-remove')) return;
        if (event.target.closest('.constraint-picker')) return;
        input?.focus();
        openConstraintPicker();
    });
    input?.addEventListener('focus', openConstraintPicker);
    input?.addEventListener('input', openConstraintPicker);
    input?.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            closeConstraintPicker();
            input.blur();
        }
    });
    document.addEventListener('mousedown', event => {
        if (!event.target.closest('#constraint-servant-box')) closeConstraintPicker();
    });

    // 指定形态：同样的 chip 输入框 + 头像下拉，候选只包含多形态从者
    const formBox = document.getElementById('constraint-form-box');
    const formInput = document.getElementById('constraint-form-input');
    ensureConstraintFormPicker();
    formBox?.addEventListener('mousedown', event => {
        if (event.target.closest('.constraint-chip-remove')) return;
        if (event.target.closest('.constraint-form-select')) return;
        if (event.target.closest('.constraint-picker')) return;
        formInput?.focus();
        openConstraintFormPicker();
    });
    formInput?.addEventListener('focus', openConstraintFormPicker);
    formInput?.addEventListener('input', openConstraintFormPicker);
    formInput?.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            closeConstraintFormPicker();
            formInput.blur();
        }
    });
    formBox?.addEventListener('change', event => {
        if (!event.target.matches('.constraint-form-select')) return;
        const chip = event.target.closest('.constraint-form-chip');
        if (chip) chip.dataset.formKey = event.target.value;
        renderConstraintFormPicker();
        reconcileSlotPlansWithConstraints();
    });
    document.addEventListener('mousedown', event => {
        if (!event.target.closest('#constraint-form-box')) closeConstraintFormPicker();
    });

    // 礼装约束：己方/助战各一个 chip 输入框 + 下拉列表
    for (const side of ['own', 'support']) {
        const ceBox = document.getElementById(`constraint-${side}-ce-box`);
        const ceInput = document.getElementById(`constraint-${side}-ce-input`);
        ensureCEConstraintPicker(side);
        ceBox?.addEventListener('mousedown', event => {
            if (event.target.closest('.constraint-chip-remove')) return;
            if (event.target.closest('.constraint-picker')) return;
            ceInput?.focus();
            openCEConstraintPicker(side);
        });
        ceInput?.addEventListener('focus', () => openCEConstraintPicker(side));
        ceInput?.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                closeCEConstraintPicker(side);
                ceInput.blur();
            }
        });
        document.addEventListener('mousedown', event => {
            if (!event.target.closest(`#constraint-${side}-ce-box`)) closeCEConstraintPicker(side);
        });
    }

    const panel = document.getElementById('team-bond-panel');
    if (panel) {
        panel.addEventListener('click', event => {
            const remove = event.target.closest('.constraint-chip-remove');
            if (!remove) return;
            const chip = remove.closest('.constraint-chip');
            if (!chip) return;
            // 礼装 chip 统一走 removeCEConstraintChip：解除槽位锁定 + 重绘约束下拉
            if (chip.classList.contains('constraint-ce-chip')) {
                removeCEConstraintChip(chip);
                return;
            }
            const slotSource = chip?.dataset.slotSource;
            chip?.remove();
            if (slotSource !== undefined) {
                cancelSlotCalculation();
                const plan = slotPlans[Number(slotSource)];
                if (plan) {
                    if (chip.classList.contains('constraint-servant-chip')) {
                        plan.servantId = null;
                        plan.formKey = null;
                    } else if (chip.classList.contains('constraint-form-chip')) {
                        plan.formKey = null;
                    }
                    renderSlotPlanBadges();
                    renderSlotPreview(Number(slotSource));
                }
            }
            reconcileSlotPlansWithConstraints();
            renderConstraintPicker();
            renderConstraintFormPicker();
            renderCEConstraintPicker('own');
            renderCEConstraintPicker('support');
        });

        panel.addEventListener('change', event => {
            const target = event.target;
            if (!(target instanceof HTMLInputElement) || target.type !== 'checkbox') return;
            // 礼装池本身变了（取消勾选通用/特性礼装）时，重建约束下拉并清掉已无效的 chip
            const isCEPoolOption = CONSTRAINT_CE_OPTION_IDS.includes(target.id) || !!target.closest('#trait-ce-options');
            if (isCEPoolOption) renderConstraintCEs();
        });
    }

    renderConstraintCEs();
    syncClassConstraintWithMode();
}

function collectSearchConstraints() {
    const chips = getConstraintServantChips();
    const classButtons = [...document.querySelectorAll('#constraint-class-row .constraint-class-btn')];

    const formOverrides = {};
    getConstraintFormChips().forEach(chip => {
        const select = chip.querySelector('select');
        const formKey = select?.value || chip.dataset.formKey;
        if (formKey) formOverrides[String(chip.dataset.svtId)] = formKey;
    });

    const readCE = (side) => {
        const result = {required: [], excluded: []};
        for (const chip of getCEConstraintChips(side)) {
            const kind = chip.dataset.ceKind;
            const ce = kind === 'universal'
                ? {type: 'universal', universalType: chip.dataset.ceId}
                : {type: 'trait', trait: chip.dataset.ceId};
            (chip.dataset.state === 'required' ? result.required : result.excluded).push(ce);
        }
        return result;
    };

    return {
        requiredServantIds: chips.filter(chip => chip.dataset.state === 'required').map(chip => String(chip.dataset.svtId)),
        excludedServantIds: chips.filter(chip => chip.dataset.state === 'excluded').map(chip => String(chip.dataset.svtId)),
        classConstraints: {
            required: classButtons.filter(button => button.dataset.state === 'required').map(button => button.dataset.classKey),
            excluded: classButtons.filter(button => button.dataset.state === 'excluded').map(button => button.dataset.classKey)
        },
        formOverrides,
        ownCE: readCE('own'),
        supportCE: readCE('support')
    };
}

// ==================== 面板选项 localStorage 持久化 ====================
function loadPlannerPersistedState() {
    try {
        const raw = localStorage.getItem(PLANNER_STATE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (err) {
        return null;
    }
}

function writePlannerPersistedState(state) {
    try {
        localStorage.setItem(PLANNER_STATE_KEY, JSON.stringify(state));
    } catch (err) {
        // localStorage 不可用时不影响功能
    }
}

function getPersistedServerKey() {
    return (typeof window !== 'undefined' && window.currentGameServer === 'JP') ? 'JP' : 'CN';
}

function readCurrentEventSelection() {
    return {
        limit: [...document.querySelectorAll('.limit-event-chk:checked')].map(chk => String(chk.dataset.eventId)),
        campaign: [...document.querySelectorAll('.campaign-event-chk:checked')].map(chk => String(chk.dataset.eventId))
    };
}

function saveCurrentEventSelectionForServer() {
    const state = loadPlannerPersistedState() || {version: PLANNER_STATE_VERSION};
    const eventsByServer = {...(state.eventsByServer || {})};
    eventsByServer[getPersistedServerKey()] = readCurrentEventSelection();
    writePlannerPersistedState({...state, eventsByServer});
}

function readPersistedClassConstraints() {
    const states = {};
    if (currentTeamMode === 'grand' && classConstraintBackup.size > 0) {
        // 戴冠战下按钮被强制改写成「当前职阶必选、其余排除」，
        // 持久化保存用户进入戴冠战前的手动选择，避免恢复正常模式后污染约束。
        classConstraintBackup.forEach((state, classKey) => {
            if (state) states[classKey] = state;
        });
        return states;
    }
    document.querySelectorAll('#constraint-class-row .constraint-class-btn').forEach(button => {
        if (button.dataset.state) states[button.dataset.classKey] = button.dataset.state;
    });
    return states;
}

function savePlannerPersistedStateNow() {
    if (!plannerPersistenceReady || plannerStateRestoring) return;
    const previous = loadPlannerPersistedState() || {};
    const eventsByServer = {...(previous.eventsByServer || {})};

    const globalChecks = {};
    (typeof CONSTRAINT_CE_OPTION_IDS !== 'undefined' ? CONSTRAINT_CE_OPTION_IDS : []).forEach(id => {
        const checkbox = document.getElementById(id);
        if (checkbox) globalChecks[id] = !!checkbox.checked;
    });
    const traitChecks = {};
    document.querySelectorAll('#trait-ce-options input[type="checkbox"]').forEach(checkbox => {
        if (checkbox.value) traitChecks[checkbox.value] = !!checkbox.checked;
    });
    const numberInputs = {};
    PLANNER_NUMBER_INPUT_IDS.forEach(id => {
        const input = document.getElementById(id);
        if (input) numberInputs[id] = input.value;
    });
    const sections = {};
    PLANNER_STATE_SECTION_IDS.forEach(id => {
        const section = document.getElementById(id);
        if (section) sections[id] = section.classList.contains('collapsed');
    });

    // 只保存用户手动添加的礼装约束；来自槽位固定的礼装由 slots 负责恢复和重建，
    // 以免刷新后变成普通必选约束、无法随槽位清除。
    const readCEChips = side => getCEConstraintChips(side)
        .filter(chip => chip.dataset.userConstraint === '1')
        .map(chip => ({
            kind: chip.dataset.ceKind,
            id: chip.dataset.ceId,
            state: chip.dataset.state
        }));
    const state = {
        version: PLANNER_STATE_VERSION,
        globalChecks,
        numberInputs,
        traitChecks,
        baseBondPreset: document.getElementById('base-bond-preset')?.value ?? '',
        baseBond: document.getElementById('base-bond')?.value ?? '',
        disableFriendSupport: !!document.getElementById('disable-friend-support')?.checked,
        useTeaPot: !!document.getElementById('use-tea-pot')?.checked,
        servantFilter: document.getElementById('servant-filter-select')?.value || 'ownedUpgradable',
        excludeBondNine: document.getElementById('exclude-bond-nine').checked,
        pillarBondFilter: pillarBondFilter(),
        grandClass: currentGrandClass,
        sections,
        constraints: {
            servantChips: getConstraintServantChips().map(chip => ({
                svtId: String(chip.dataset.svtId),
                state: chip.dataset.state
            })),
            formChips: getConstraintFormChips().map(chip => ({
                svtId: String(chip.dataset.svtId),
                formKey: chip.querySelector('select')?.value || chip.dataset.formKey || null
            })),
            classConstraints: readPersistedClassConstraints(),
            ownCE: readCEChips('own'),
            supportCE: readCEChips('support')
        },
        slots: slotPlans.map(plan => ({
            role: plan.role,
            servantId: plan.servantId,
            formKey: plan.formKey,
            ce: plan.ce ? {...plan.ce} : null,
            ce2: plan.ce2 ? {...plan.ce2} : null
        })),
        eventsByServer
    };
    writePlannerPersistedState(state);
}

function schedulePlannerStateSave() {
    if (!plannerPersistenceReady || plannerStateRestoring) return;
    if (plannerSaveTimer) clearTimeout(plannerSaveTimer);
    plannerSaveTimer = setTimeout(() => {
        plannerSaveTimer = null;
        savePlannerPersistedStateNow();
    }, 180);
}

function applyPersistedEventSelections() {
    const state = loadPlannerPersistedState();
    const server = getPersistedServerKey();
    const saved = state?.eventsByServer?.[server];
    if (!saved) return;
    const selected = new Set([...(saved.limit || []), ...(saved.campaign || [])].map(String));
    const eventsById = new Map((window.currentEvents || []).map(evt => [String(evt.id), evt]));
    const now = Math.floor(Date.now() / 1000);
    document.querySelectorAll('.limit-event-chk, .campaign-event-chk').forEach(checkbox => {
        const id = String(checkbox.dataset.eventId);
        const evt = eventsById.get(id);
        const stillValid = !!evt && (evt.isPermanent || now <= Number(evt.endedAt));
        checkbox.checked = selected.has(id) && stillValid;
    });
    // 已结束/已不在当前活动列表中的勾选项从持久化记录里清掉
    const nextState = {...state, eventsByServer: {...(state.eventsByServer || {})}};
    nextState.eventsByServer[server] = readCurrentEventSelection();
    writePlannerPersistedState(nextState);
}

function normalizeSavedCELock(lock, side) {
    if (!lock || typeof lock !== 'object') return null;
    if (lock.kind === 'custom') return {kind: 'custom', cost: Math.max(0, Number(lock.cost) || 0)};
    if (lock.kind === 'bond' && typeof lock.key === 'string') {
        const pool = getCEConstraintPool(side);
        return pool.some(ce => ceConstraintKeyOf(ce) === lock.key)
            ? {kind: 'bond', key: lock.key}
            : null;
    }
    return null;
}

function normalizeSavedSlotPlan(saved) {
    const plan = {role: 'normal', servantId: null, formKey: null, ce: null, ce2: null};
    if (!saved || typeof saved !== 'object') return plan;
    const role = ['normal', 'support', 'system', 'disabled'].includes(saved.role) ? saved.role : 'normal';
    plan.role = role;
    if (role === 'normal') {
        const svt = saved.servantId
            ? allServants.find(servant => String(servant.id) === String(saved.servantId))
            : null;
        if (svt) {
            plan.servantId = String(svt.id);
            if (saved.formKey && getServantForms(svt).some(form => form.k === saved.formKey)) {
                plan.formKey = saved.formKey;
            }
        }
        plan.ce = normalizeSavedCELock(saved.ce, 'own');
        const isGrand = svt && (svt.isGrandSvt === true || svt.isGrandSvt === 'true' || svt.isGrandSvt === 1 || svt.isGrandSvt === '1');
        // 未固定从者时第二张礼装锁仍然有效：计算时会要求该位置由冠位从者占据。
        if (!plan.servantId || isGrand) plan.ce2 = normalizeSavedCELock(saved.ce2, 'own');
    } else if (role === 'support') {
        plan.ce = normalizeSavedCELock(saved.ce, 'support');
        plan.ce2 = normalizeSavedCELock(saved.ce2, 'support');
    }
    return plan;
}

// v1 状态曾把槽位固定礼装一并写入礼装约束；恢复时排除这些条目，由槽位计划重建。
function collectSavedSlotCEKeys(state, side) {
    const keys = new Set();
    for (const saved of (Array.isArray(state?.slots) ? state.slots : [])) {
        const planSide = saved?.role === 'support' ? 'support' : 'own';
        if (planSide !== side) continue;
        for (const field of ['ce', 'ce2']) {
            const lock = saved?.[field];
            if (lock && lock.kind === 'bond' && typeof lock.key === 'string' && lock.key) {
                keys.add(lock.key);
            }
        }
    }
    return keys;
}

function initPlannerPersistence() {
    if (window.__plannerPersistenceBound) return;
    window.__plannerPersistenceBound = true;
    ['click', 'change', 'input', 'drop', 'dragend'].forEach(type => {
        document.addEventListener(type, schedulePlannerStateSave, true);
    });
    window.addEventListener('pagehide', () => {
        if (!plannerPersistenceReady) return;
        if (plannerSaveTimer) {
            clearTimeout(plannerSaveTimer);
            plannerSaveTimer = null;
        }
        savePlannerPersistedStateNow();
    });
}

window.restorePlannerPersistedState = function() {
    if (plannerStateRestored) return;
    plannerStateRestored = true;
    const state = loadPlannerPersistedState();
    plannerStateRestoring = true;
    try {
        if (!state || typeof state !== 'object') return;

        PLANNER_STATE_SECTION_IDS.forEach(id => {
            const section = document.getElementById(id);
            if (!section || typeof state.sections?.[id] !== 'boolean') return;
            section.classList.toggle('collapsed', state.sections[id]);
        });

        Object.entries(state.globalChecks || {}).forEach(([id, checked]) => {
            const checkbox = document.getElementById(id);
            if (checkbox) checkbox.checked = !!checked;
        });
        Object.entries(state.numberInputs || {}).forEach(([id, value]) => {
            const input = document.getElementById(id);
            if (!input) return;
            const numeric = Number(value);
            if (!Number.isFinite(numeric)) return;
            const min = Number(input.min) || 1;
            const max = Number(input.max) || numeric;
            input.value = String(Math.max(min, Math.min(max, numeric)));
        });
        Object.entries(state.traitChecks || {}).forEach(([traitKey, checked]) => {
            const checkbox = document.getElementById(`trait-${traitKey}`);
            if (checkbox) checkbox.checked = !!checked;
        });
        const baseBondPreset = document.getElementById('base-bond-preset');
        if (baseBondPreset && typeof state.baseBondPreset === 'string'
            && [...baseBondPreset.options].some(option => option.value === state.baseBondPreset)) {
            baseBondPreset.value = state.baseBondPreset;
        }
        const baseBondInput = document.getElementById('base-bond');
        if (baseBondInput && state.baseBond !== undefined && state.baseBond !== null && state.baseBond !== '') {
            baseBondInput.value = String(state.baseBond);
        }
        const disableSupport = document.getElementById('disable-friend-support');
        if (disableSupport && typeof state.disableFriendSupport === 'boolean') {
            disableSupport.checked = state.disableFriendSupport;
        }
        const useTeaPot = document.getElementById('use-tea-pot');
        if (useTeaPot && typeof state.useTeaPot === 'boolean') {
            useTeaPot.checked = state.useTeaPot;
        }
        const servantFilter = document.getElementById('servant-filter-select');
        if (servantFilter && typeof state.servantFilter === 'string'
            && [...servantFilter.options].some(option => option.value === state.servantFilter)) {
            servantFilter.value = state.servantFilter;
        }
        document.getElementById('exclude-bond-nine').checked = !!state.excludeBondNine;
        document.getElementById('exclude-bond-ten').checked = state.pillarBondFilter === 'excludeTen';
        document.getElementById('include-capped-bond').checked = state.pillarBondFilter === 'includeCapped';
        if (typeof state.grandClass === 'string') {
            const buttons = [...document.querySelectorAll('#grand-class-selector .class-selector-btn')];
            if (buttons.some(button => button.dataset.class === state.grandClass)) {
                currentGrandClass = state.grandClass;
                window.currentGrandClass = currentGrandClass;
                buttons.forEach(button => button.classList.toggle('active', button.dataset.class === currentGrandClass));
            }
        }

        // 职阶约束
        const savedClassStates = state.constraints?.classConstraints || {};
        document.querySelectorAll('#constraint-class-row .constraint-class-btn').forEach(button => {
            const savedState = savedClassStates[button.dataset.classKey];
            if (savedState === 'required' || savedState === 'excluded' || savedState === '') {
                setClassConstraintButtonState(button, savedState);
            }
        });

        // 从者/形态/礼装约束 chip
        for (const entry of (state.constraints?.servantChips || [])) {
            const svt = allServants.find(servant => String(servant.id) === String(entry.svtId));
            if (svt && (entry.state === 'required' || entry.state === 'excluded')) {
                addConstraintServantChip(entry.state, svt);
            }
        }
        for (const entry of (state.constraints?.formChips || [])) {
            const svt = allServants.find(servant => String(servant.id) === String(entry.svtId));
            if (svt && entry.formKey) addConstraintFormChip(svt, entry.formKey);
        }
        const addSavedCEChips = (side, entries) => {
            // 旧版本没有区分用户约束与槽位固定礼装，恢复时按槽位计划去重；
            // 新版本只保存用户约束，即使同 key 同时被槽位固定也必须保留用户约束属性。
            const legacySlotKeys = !(Number(state.version) >= PLANNER_STATE_VERSION)
                ? collectSavedSlotCEKeys(state, side)
                : new Set();
            for (const entry of (entries || [])) {
                if (!entry || (entry.state !== 'required' && entry.state !== 'excluded')) continue;
                const key = `${entry.kind}:${entry.id}`;
                if (entry.state === 'required' && legacySlotKeys.has(key)) continue;
                const ce = entry.kind === 'universal'
                    ? {type: 'universal', universalType: entry.id}
                    : {type: 'trait', trait: entry.id};
                addCEConstraintChip(side, ce, entry.state, 'user');
            }
        };
        addSavedCEChips('own', state.constraints?.ownCE);
        addSavedCEChips('support', state.constraints?.supportCE);

        // 槽位锁定
        const savedSlots = Array.isArray(state.slots) ? state.slots : [];
        let supportSeen = false;
        for (let i = 0; i < 6; i++) {
            const plan = normalizeSavedSlotPlan(savedSlots[i]);
            if (plan.role === 'support') {
                if (supportSeen) {
                    slotPlans[i] = {role: 'normal', servantId: null, formKey: null, ce: null, ce2: null};
                } else {
                    supportSeen = true;
                    slotPlans[i] = plan;
                }
            } else {
                slotPlans[i] = plan;
            }
        }
        renderSlotPlanBadges();
        for (let i = 0; i < 6; i++) {
            renderSlotPreview(i);
            syncSlotConstraintChips(i);
        }
    } finally {
        plannerStateRestoring = false;
        plannerPersistenceReady = true;
    }
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        initTraitCEOptions();
        initConfigSectionCollapse();
        initModeToggle();
        initBaseBondPreset();
        initGrandClassSelector();
        initPlannerMarkBtnEvents();
        initConstraintUI();
        initSlotActions();
        initPlannerPersistence();
        updateMasterLevelDisplay();
    });
} else {
    initTraitCEOptions();
    initConfigSectionCollapse();
    initModeToggle();
    initBaseBondPreset();
    initGrandClassSelector();
    initPlannerMarkBtnEvents();
    initConstraintUI();
    initSlotActions();
    initPlannerPersistence();
    updateMasterLevelDisplay();
}

// 图鉴和组队面板修改进度后，所有可切换的方案使用同一份最新数据。
window.refreshPlannerBonds = function () {
    if (!currentTeamData || !window.__topResults) {
        slotPlans.forEach((plan, i) => {
            if (plan.servantId || currentTeamData?.[i]?.servant) renderSlotPreview(i);
        });
        return;
    }
    const latest = new Map(allServants.map(s => [String(s.id), s]));
    const teams = new Set([currentTeamData, ...(window.__topResults || []).map(r => r.team)]);
    for (const team of teams) {
        for (const member of team) {
            if (!member?.servant || member.isSupport) continue;
            const svt = latest.get(String(member.servant.id));
            if (svt) member.servant = {...member.servant, ...svt};
        }
    }
    updateTeamDisplay(currentTeamData);
};

/**
 * 初始化组队卡槽中标记按钮的事件绑定 (使用事件委托绑定在大容器上，并开启双重防连击防重绑保护)
 */
function initPlannerMarkBtnEvents() {
    const teamSlotsContainer = document.querySelector('.team-slots');
    if (!teamSlotsContainer) {
        // 延迟重试以确保 DOM 已加载
        setTimeout(initPlannerMarkBtnEvents, 100);
        return;
    }

    if (teamSlotsContainer._isEventBound) return;
    teamSlotsContainer._isEventBound = true;

    teamSlotsContainer.addEventListener('click', async (e) => {
        const target = e.target;
        if (!target.classList.contains('planner-mark-btn')) return;

        e.stopPropagation(); // 阻止事件冒泡，避免触发选中从者面板的行为

        const svtId = target.dataset.svtId;
        const action = target.dataset.action;
        const actionLabel = action === 'cancel' ? '撤销' : '标记';

        try {
            if (action === 'mark') {
                await confirmThenRun(target, {
                    idleText: '标记升满',
                    confirmText: '确认升满？',
                    run: async () => {
                        target.disabled = true;
                        target.textContent = '⏱️...';
                        await markServantBond(svtId, Number(target.dataset.nextRank), Number(target.dataset.nextExp));
                        await window.refreshServantsData();
                    }
                });
            } else if (action === 'cancel') {
                target.disabled = true;
                target.textContent = '⏱️...';
                await unmarkServantBond(svtId);
                await window.refreshServantsData();
            }
        } catch (err) {
            console.error(actionLabel + '失败:', err);
            alert(actionLabel + '失败: ' + err.message);
            target.disabled = false;
            target.classList.remove('pending-confirm');
            target.textContent = action === 'cancel' ? '撤销' : '标记升满';
        }
    });
}

window.initPlannerEventsUI = function() {
    const limitContainer = document.getElementById('limit-time-events-container');
    const campaignContainer = document.getElementById('campaign-events-container');
    if (!limitContainer || !campaignContainer) return;

    const currentEvents = window.currentEvents || [];
    const now = Math.floor(Date.now() / 1000);

    limitContainer.innerHTML = '';
    campaignContainer.innerHTML = '';

    // 过滤出有从者羁绊加成的活动；仅有全队型 provider 加成（如玛修活动 +5%）的活动也要显示
    const bondEvents = currentEvents.filter(evt => {
        const hasCampaignBond = evt.campaigns && evt.campaigns.some(camp => {
            const isFriendship = camp.target === 'questFriendship' || camp.target === 'friendship';
            return isFriendship && camp.targetIds && camp.targetIds.length > 0;
        });
        const hasPartyBonus = Array.isArray(evt.partyBonus) && evt.partyBonus.some(item => item && item.svtId !== undefined);
        return hasCampaignBond || hasPartyBonus;
    });

    if (bondEvents.length === 0) {
        limitContainer.innerHTML = '<div style="font-size: 12px; color: #999;">暂无加成活动</div>';
        campaignContainer.innerHTML = '<div style="font-size: 12px; color: #999;">暂无加成活动</div>';
        applyPersistedEventSelections();
        return;
    }

    let limitCount = 0;
    let campaignCount = 0;

    const formatTime = (ts) => {
        const date = new Date(ts * 1000);
        return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
    };

    bondEvents.forEach(evt => {
        const isLimitTime = evt.type === 'eventQuest' || evt.type === 'warBoard';
        const isCampaign = evt.type === 'questCampaign' || evt.type === 'combineCampaign';
        
        const isOngoing = evt.isPermanent || (evt.startedAt <= now && evt.endedAt >= now);

        // 创建复选框元素
        const label = document.createElement('label');
        label.className = 'checkbox-label';
        label.style.fontSize = '12px';
        label.style.display = 'inline-flex';
        label.style.alignItems = 'center';
        label.style.gap = '4px';
        label.style.cursor = 'pointer';

        let prefix = '';
        if (!evt.isPermanent) {
            if (now < evt.startedAt) {
                prefix = '【未开始】';
                label.style.opacity = '0.6';
            } else if (now > evt.endedAt) {
                prefix = '【已结束】';
                label.style.opacity = '0.5';
            }
        }

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.eventId = evt.id;

        if (isLimitTime) {
            checkbox.className = 'limit-event-chk';
            // 限时活动全部默认不选
            checkbox.checked = false;
        } else if (isCampaign) {
            checkbox.className = 'campaign-event-chk';
            // 正在进行的加成活动默认勾选，其他（即将开始或刚刚结束的）默认不勾选
            checkbox.checked = isOngoing;
        }

        const timeText = evt.isPermanent ? '(常驻)' : `(${formatTime(evt.startedAt)} - ${formatTime(evt.endedAt)})`;
        const span = document.createElement('span');
        span.textContent = `${prefix}${evt.name} ${timeText}`;

        label.appendChild(checkbox);
        label.appendChild(span);

        // 绑定事件
        checkbox.addEventListener('change', () => {
            if (isLimitTime && checkbox.checked) {
                // 限时活动单选互斥
                document.querySelectorAll('.limit-event-chk').forEach(chk => {
                    if (chk !== checkbox) chk.checked = false;
                });
            }
            // 触发队伍重绘
            if (currentTeamData) {
                updateTeamDisplay(currentTeamData);
            }
            saveCurrentEventSelectionForServer();
        });

        if (isLimitTime) {
            limitContainer.appendChild(label);
            limitCount++;
        } else if (isCampaign) {
            campaignContainer.appendChild(label);
            campaignCount++;
        }
    });

    if (limitCount === 0) {
        limitContainer.innerHTML = '<div style="font-size: 12px; color: #999;">暂无加成活动</div>';
    }
    if (campaignCount === 0) {
        campaignContainer.innerHTML = '<div style="font-size: 12px; color: #999;">暂无加成活动</div>';
    }
    applyPersistedEventSelections();
};

// ==================== 槽位操作：指定从者/好友助战/系统助战/禁用/指定礼装 ====================
function slotPlanLabel(plan) {
    if (!plan) return '';
    if (plan.role === 'support') return '好友助战';
    if (plan.role === 'system') return '系统助战';
    if (plan.role === 'disabled') return '禁用';
    if (plan.servantId) return '指定从者';
    if (plan.ce || plan.ce2) return '指定礼装';
    return '';
}

// CN/JP 数据切换后由 app.js 调用：终止旧计算、清掉旧结果，再用新服务器的从者/礼装/活动重绘面板
window.refreshPlannerAfterGameServerChange = function() {
    if (typeof stopActiveCalc === 'function') stopActiveCalc();
    if (typeof clearTopResults === 'function') clearTopResults();
    currentTeamData = null;
    slotPlans.forEach((plan, index) => {
        const servantStillExists = !plan.servantId || allServants.some(servant => String(servant.id) === String(plan.servantId));
        if (!servantStillExists) {
            slotPlans[index] = {role: 'normal', servantId: null, formKey: null, ce: null, ce2: null};
        }
    });
    renderSlotPlanBadges();
    for (let i = 0; i < 6; i++) {
        renderSlotPreview(i);
        syncSlotConstraintChips(i);
    }
    if (typeof window.initPlannerEventsUI === 'function') {
        window.initPlannerEventsUI();
    }
};

function validateSlotPlans() {
    const disabled = slotPlans.map((plan, index) => plan.role === 'disabled' ? index : -1).filter(index => index >= 0);
    if (disabled.length === 6) return '不能把 6 个位置全部禁用';
    if (disabled.length > 0) {
        const first = Math.min(...disabled);
        for (let i = first; i < 6; i++) {
            if (slotPlans[i].role !== 'disabled') return '禁用位只能从后往前连续占用';
        }
    }
    const supportCount = slotPlans.filter(plan => plan.role === 'support').length;
    if (supportCount > 1) return '好友助战位只能有一个';
    return '';
}

function onSlotChipExcluded(chip, state, side) {
    if (state !== 'excluded') return;
    // 礼装：排除以「用户最后选择」为准，该侧所有槽位上锁定的同 key 主/第二礼装一并解除
    if (chip.classList.contains('constraint-ce-chip')) {
        const key = ceChipKey(chip);
        const chipSide = side || (chip.closest('#constraint-own-ce-box') ? 'own' : 'support');
        let anyChanged = false;
        slotPlans.forEach((plan, index) => {
            const planSide = plan.role === 'support' ? 'support' : 'own';
            if (planSide !== chipSide) return;
            let slotChanged = false;
            if (plan.ce && plan.ce.kind === 'bond' && plan.ce.key === key) {
                plan.ce = null;
                slotChanged = true;
            }
            if (plan.ce2 && plan.ce2.kind === 'bond' && plan.ce2.key === key) {
                plan.ce2 = null;
                slotChanged = true;
            }
            if (slotChanged) {
                anyChanged = true;
                renderSlotPreview(index);
            }
        });
        chip.classList.remove('slot-source-chip');
        delete chip.dataset.slotSource;
        if (anyChanged) {
            cancelSlotCalculation();
            renderSlotPlanBadges();
        }
        return;
    }
    if (chip.dataset.slotSource === undefined) return;
    const index = Number(chip.dataset.slotSource);
    const plan = slotPlans[index];
    if (!plan) return;
    cancelSlotCalculation();
    if (chip.classList.contains('constraint-servant-chip')) {
        plan.servantId = null;
        plan.formKey = null;
        document.querySelectorAll('.constraint-form-chip').forEach(formChip => {
            if (formChip.dataset.slotSource === String(index)) formChip.remove();
        });
    }
    chip.classList.remove('slot-source-chip');
    delete chip.dataset.slotSource;
    renderSlotPlanBadges();
    renderSlotPreview(index);
}


function getSlotCEMaxCount(ce, side) {
    if (!ce || ce.custom) return Infinity;
    if (ce.type === 'trait') return 1;
    const config = ce.universalType ? UNIVERSAL_BOND_CES[ce.universalType] : null;
    if (ce.universalType === 'bond_5_ce') {
        return side === 'support' ? 2 : (readUserOptions().ownBond5Max || 5);
    }
    if (ce.universalType === 'universal_2_5') {
        return side === 'support' ? 2 : (readUserOptions().ownUniversal25Max || 3);
    }
    if (ce.universalType === 'bond_2_ce') {
        return side === 'support' ? 2 : (readUserOptions().ownBond2Max || 6);
    }
    return config?.maxCount || 1;
}

function enforceSlotCEMax(index, field = 'ce', previousCE = null) {
    const plan = slotPlans[index];
    if (!plan || !plan[field]) return;
    const side = plan.role === 'support' ? 'support' : 'own';
    const current = slotCEFromPlan(index, field);
    if (!current) return;
    const key = ceConstraintKeyOf(current);
    if (!key) return;
    const max = getSlotCEMaxCount(current, side);
    if (!Number.isFinite(max)) return;
    const entries = [];
    slotPlans.forEach((other, otherIndex) => {
        for (const otherField of ['ce', 'ce2']) {
            if (!other[otherField]) continue;
            const otherSide = other.role === 'support' ? 'support' : 'own';
            if (otherSide !== side) continue;
            const otherCE = slotCEFromPlan(otherIndex, otherField);
            if (!otherCE || ceConstraintKeyOf(otherCE) !== key) continue;
            if (otherIndex === index && otherField === field) continue;
            entries.push({index: otherIndex, field: otherField});
        }
    });
    let count = entries.length + 1;
    for (const entry of entries) {
        if (count <= max) break;
        const previousKey = previousCE ? (previousCE.key || ceConstraintKeyOf(previousCE)) : null;
        slotPlans[entry.index][entry.field] = (previousKey && previousKey !== key) ? previousCE : null;
        renderSlotPreview(entry.index);
        syncSlotConstraintChips(entry.index);
        count--;
    }
}

function reconcileSlotPlansWithConstraints() {
    const servantChips = getConstraintServantChips();
    const servantState = new Map(servantChips.map(chip => [String(chip.dataset.svtId), chip.dataset.state]));
    const formChips = getConstraintFormChips();
    const formBySvt = new Map(formChips.map(chip => {
        const select = chip.querySelector('select');
        return [String(chip.dataset.svtId), select?.value || chip.dataset.formKey || null];
    }));
    const ceState = (side) => {
        const map = new Map();
        for (const chip of getCEConstraintChips(side)) map.set(ceChipKey(chip), chip.dataset.state);
        return map;
    };
    const ownCE = ceState('own');
    const supportCE = ceState('support');
    let changed = false;

    slotPlans.forEach((plan, index) => {
        if (plan.servantId) {
            const sid = String(plan.servantId);
            if (servantState.get(sid) !== 'required') {
                plan.servantId = null;
                plan.formKey = null;
                document.querySelectorAll('.constraint-form-chip').forEach(chip => {
                    if (String(chip.dataset.svtId) === sid && chip.dataset.slotSource === String(index)) chip.remove();
                });
                changed = true;
            } else {
                const nextForm = formBySvt.get(sid) || null;
                if (plan.formKey !== nextForm) {
                    plan.formKey = nextForm;
                    changed = true;
                }
            }
        }
        const ceSide = plan.role === 'support' ? 'support' : 'own';
        const ceStateMap = ceSide === 'support' ? supportCE : ownCE;
        let ceChanged = false;
        if (plan.ce && plan.ce.kind === 'bond' && ceStateMap.get(plan.ce.key) !== 'required') {
            plan.ce = null;
            ceChanged = true;
        }
        if (plan.ce2 && plan.ce2.kind === 'bond' && ceStateMap.get(plan.ce2.key) !== 'required') {
            plan.ce2 = null;
            ceChanged = true;
        }
        if (ceChanged) changed = true;
        if (changed) renderSlotPreview(index);
    });

    if (changed) {
        cancelSlotCalculation();
        renderSlotPlanBadges();
    }
}

function renderSlotPlanBadges() {
    for (let i = 0; i < 6; i++) {
        const slot = document.querySelector(`.team-slot[data-slot="${i + 1}"]`);
        if (!slot) continue;
        // 位置状态不再显示在操作按钮后：禁用/助战显示在从者标题，固定项用锁标记
        slot.querySelector('.slot-lock-badge')?.remove();
        const plan = slotPlans[i];
        slot.classList.toggle('slot-locked', !!(plan.servantId || plan.ce || plan.ce2 || plan.role !== 'normal'));
        slot.classList.toggle('slot-disabled', plan.role === 'disabled');
        slot.classList.toggle('slot-system', plan.role === 'system');
        slot.classList.toggle('slot-support', plan.role === 'support' || slot.dataset.calcSupport === '1');
        slot.classList.toggle('slot-support-locked', plan.role === 'support');
        slot.classList.toggle('slot-servant-locked', !!plan.servantId);
        slot.classList.toggle('slot-ce-locked', !!plan.ce);
        slot.classList.toggle('slot-ce2-locked', !!plan.ce2);
        slot.draggable = plan.role !== 'disabled';
        const ceActions = slot.querySelector('.slot-ce-hover-actions');
        if (ceActions) ceActions.hidden = plan.role === 'system' || plan.role === 'disabled';
        const clearCEButton = slot.querySelector('.slot-ce:not(.slot-ce-extra) .slot-ce-btn-clear');
        if (clearCEButton) clearCEButton.disabled = !plan.ce;
        const clearCE2Button = slot.querySelector('.slot-ce-extra .slot-ce-btn-clear');
        if (clearCE2Button) clearCE2Button.disabled = !plan.ce2;
        const supportQuickAction = slot.querySelector('[data-slot-quick-action="support"]');
        if (supportQuickAction) supportQuickAction.disabled = !!readUserOptions().disableFriendSupport;
        const servantQuickAction = slot.querySelector('[data-slot-quick-action="servant"]');
        if (servantQuickAction) servantQuickAction.disabled = plan.role === 'support' || plan.role === 'system' || plan.role === 'disabled';
        const resetServantAction = slot.querySelector('[data-slot-quick-action="reset-servant"]');
        if (resetServantAction) resetServantAction.hidden = !plan.servantId;
        const lockRow = slot.querySelector('.slot-lock-row');
        if (lockRow) {
            const lockState = getQuickLockState(i);
            lockRow.hidden = !lockState.show;
            const lockServantBtn = lockRow.querySelector('[data-slot-quick-action="lock-servant"]');
            if (lockServantBtn) lockServantBtn.disabled = lockState.servantLocked;
            const lockCEBtn = lockRow.querySelector('[data-slot-quick-action="lock-ce"]');
            if (lockCEBtn) lockCEBtn.disabled = lockState.ceLocked;
        }
    }
    renderSlotLockMarks();
}

function cancelSlotCalculation() {
    if (typeof stopActiveCalc === 'function') stopActiveCalc();
    if (typeof clearTopResults === 'function') clearTopResults();
    // 不清 currentTeamData：它是锁定行的数据源（getQuickLockState / lockCurrentCalculatedSlot 都读它）。
    // 一旦置空，点过一次锁定后本槽与其他槽的锁定行会全部消失，同一份结果上剩下的部分也没法继续锁；
    // 它只在下次套用新计算结果时被 updateTeamDisplay 覆盖。
}

// 助战位重置时，把该槽固定礼装对应的「必选助战礼装」一并清除；
// 若同 key 仍被其他助战位固定则保留（当前只允许一个助战位，这里保守处理）。
function clearSupportFixedRequiredCE(previousPlan, resetIndex) {
    if (!previousPlan || previousPlan.role !== 'support') return;
    const keys = new Set();
    for (const field of ['ce', 'ce2']) {
        const lock = previousPlan[field];
        if (lock && lock.kind === 'bond') keys.add(lock.key);
    }
    if (keys.size === 0) return;
    slotPlans.forEach((plan, otherIndex) => {
        if (otherIndex === resetIndex || plan.role !== 'support') return;
        for (const field of ['ce', 'ce2']) {
            const lock = plan[field];
            if (lock && lock.kind === 'bond') keys.delete(lock.key);
        }
    });
    if (keys.size === 0) return;
    for (const chip of getCEConstraintChips('support')) {
        if (chip.dataset.state === 'required' && keys.has(ceChipKey(chip))) {
            removeCEConstraintChip(chip);
        }
    }
}

function resetSlotPlan(index) {
    cancelSlotCalculation();
    const previousPlan = slotPlans[index];
    slotPlans[index] = {role: 'normal', servantId: null, formKey: null, ce: null, ce2: null};
    // 清空该槽在本次计算结果中的缓存，否则未锁定字段会继续从旧结果回填
    if (Array.isArray(currentTeamData)) currentTeamData[index] = null;
    clearSupportFixedRequiredCE(previousPlan, index);
    renderSlotPlanBadges();
    renderSlotPreview(index);
    syncSlotConstraintChips(index);
    if (Array.isArray(currentTeamData)) updateTeamStats(currentTeamData);
}

function setSlotRole(index, role) {
    cancelSlotCalculation();
    const plan = slotPlans[index];
    if (role === 'support' && readUserOptions().disableFriendSupport) return false;
    if (role === 'support' && plan.role === 'support') return true;
    let movedSupportCE = null;
    let movedSupportCE2 = null;
    let hadOldSupport = false;
    if (role === 'support') {
        slotPlans.forEach((other, i) => {
            if (i !== index && other.role === 'support') {
                movedSupportCE = other.ce;
                movedSupportCE2 = other.ce2 || null;
                hadOldSupport = true;
                resetSlotPlan(i);
            }
        });
    }
    plan.role = role;
    if (role === 'system' || role === 'disabled') {
        plan.servantId = null;
        plan.formKey = null;
        plan.ce = null;
        plan.ce2 = null;
    } else if (role === 'support') {
        plan.servantId = null;
        plan.formKey = null;
        plan.ce = hadOldSupport ? movedSupportCE : null;
        plan.ce2 = hadOldSupport ? movedSupportCE2 : null;
    }
    const error = validateSlotPlans();
    if (error) {
        alert(error);
        plan.role = 'normal';
        renderSlotPlanBadges();
        return false;
    }
    renderSlotPlanBadges();
    renderSlotPreview(index);
    syncSlotConstraintChips(index);
    return true;
}

function clearSameServantOtherSlots(index, svtId) {
    let moved = {found: false, ce: null, ce2: null};
    slotPlans.forEach((plan, i) => {
        if (i !== index && plan.servantId && String(plan.servantId) === String(svtId)) {
            if (!moved.found) moved = {found: true, ce: plan.ce, ce2: plan.ce2 || null};
            resetSlotPlan(i);
        }
    });
    return moved;
}

function ensureSlotActionMenu() {
    let menu = document.getElementById('slot-action-menu');
    if (!menu) {
        menu = document.createElement('div');
        menu.id = 'slot-action-menu';
        menu.className = 'slot-action-menu';
        menu.style.display = 'none';
        document.body.appendChild(menu);
    }
    return menu;
}

function closeSlotActionMenu() {
    const menu = document.getElementById('slot-action-menu');
    if (menu) menu.style.display = 'none';
}

function openSlotMenu(index, anchor) {
    const menu = ensureSlotActionMenu();
    const plan = slotPlans[index];
    const role = plan.role;
    const canLockCE = role !== 'system' && role !== 'disabled';
    const canLockServant = canLockCE && role !== 'support';
    menu.innerHTML = `
        <div class="slot-menu-title">位置 ${index + 1}</div>
        <button type="button" data-slot-action="servant" ${canLockServant ? '' : 'disabled'}>指定从者…</button>
        <button type="button" data-slot-action="support">设为好友助战位</button>
        <button type="button" data-slot-action="system">设为系统助战位</button>
        <button type="button" data-slot-action="disabled">禁用该位置</button>
        <button type="button" data-slot-action="clear">重置当前位置</button>
    `;
    const rect = anchor.getBoundingClientRect();
    menu.style.display = 'block';
    menu.style.left = `${Math.min(window.innerWidth - 210, rect.left)}px`;
    menu.style.top = `${rect.bottom + 4}px`;
    menu.onclick = (event) => {
        const action = event.target.closest('[data-slot-action]')?.dataset.slotAction;
        if (!action) return;
        closeSlotActionMenu();
        if (action === 'support') setSlotRole(index, 'support');
        else if (action === 'system') setSlotRole(index, 'system');
        else if (action === 'disabled') setSlotRole(index, 'disabled');
        else if (action === 'clear') resetSlotPlan(index);
        else if (action === 'servant') openSlotServantPicker(index);
        else if (action === 'ce') openSlotCEPicker(index);
    };
}

function openSlotServantPicker(index) {
    const modal = document.createElement('div');
    modal.className = 'slot-picker-overlay';
    const pool = (typeof getConstraintCandidates === 'function' ? getConstraintCandidates() : allServants || [])
        .filter(svt => svt && !isNpcOnlyServant(svt));
    modal.innerHTML = `
        <div class="slot-picker-panel slot-servant-picker-panel">
            <div class="slot-picker-title">指定从者 · 位置 ${index + 1}</div>
            <input type="text" id="slot-picker-search" class="constraint-inline-input" placeholder="搜索从者名称/ID" autocomplete="off">
            <div class="constraint-picker-filters">
                <div class="constraint-filter-row" id="slot-filter-class"></div>
                <div class="constraint-filter-row" id="slot-filter-rarity"></div>
            </div>
            <div class="constraint-picker-grid" id="slot-picker-grid"></div>
            <div class="slot-picker-actions">
                <button type="button" data-picker-cancel>取消</button>
                <button type="button" data-picker-confirm>确定</button>
            </div>
        </div>`;
    document.body.appendChild(modal);
    const search = modal.querySelector('#slot-picker-search');
    const grid = modal.querySelector('#slot-picker-grid');
    const classRow = modal.querySelector('#slot-filter-class');
    const rarityRow = modal.querySelector('#slot-filter-rarity');
    let selectedClass = 'all';
    let selectedRarity = 'all';
    let selectedSvt = null;
    let selectedFormKey = null;

    const renderFilters = () => {
        classRow.innerHTML = [
            `<button type="button" class="constraint-filter-btn${selectedClass === 'all' ? ' active' : ''}" data-class-filter="all">全部职阶</button>`,
            ...CONSTRAINT_CLASS_FILTERS.map(filter => `<button type="button" class="constraint-filter-btn${selectedClass === filter.key ? ' active' : ''}" data-class-filter="${filter.key}">${filter.label}</button>`)
        ].join('');
        const present = [...new Set(pool.map(svt => String(svt.rarity ?? 0)))].sort((a, b) => Number(b) - Number(a));
        rarityRow.innerHTML = [
            `<button type="button" class="constraint-filter-btn${selectedRarity === 'all' ? ' active' : ''}" data-rarity-filter="all">全部星级</button>`,
            ...present.map(rarity => `<button type="button" class="constraint-filter-btn${selectedRarity === rarity ? ' active' : ''}" data-rarity-filter="${rarity}">${rarity}★</button>`)
        ].join('');
    };

    const renderGrid = () => {
        const query = String(search.value || '').trim().toLowerCase();
        const filtered = pool
            .filter(svt => selectedClass === 'all' || matchesConstraintClassFilter(svt, selectedClass))
            .filter(svt => selectedRarity === 'all' || selectedRarity === String(svt.rarity ?? 0))
            .filter(svt => !query
                || String(svt.name || '').toLowerCase().includes(query)
                || String(svt.id).includes(query)
                || String(svt.collectionNo ?? '').includes(query));
        grid.innerHTML = filtered.length === 0
            ? '<div class="picker-empty">没有符合条件的从者</div>'
            : filtered.map(svt => {
                const forms = getServantForms(svt);
                const selected = selectedSvt && String(selectedSvt.id) === String(svt.id);
                const formButtons = forms.length > 1
                    ? `<div class="slot-form-choices"><button type="button" data-form-key="" class="slot-form-choice${selected && !selectedFormKey ? ' active' : ''}">不限形态</button>${forms.map(form => `<button type="button" data-form-key="${form.k}" class="slot-form-choice${selected && selectedFormKey === form.k ? ' active' : ''}">${form.n}</button>`).join('')}</div>`
                    : '';
                return `<div class="picker-servant${selected ? ' is-required' : ''}" data-svt-id="${svt.id}" title="${svt.name || ''}">
                    <img src="${getConstraintFaceUrl(svt)}" data-fallback="${svt.face || ''}" data-placeholder="${CONSTRAINT_FACE_FALLBACK}" alt="${svt.name || ''}" loading="lazy" onerror="if(this.dataset.fallback&&!this.dataset.fallbackTried){this.dataset.fallbackTried='1';this.src=this.dataset.fallback;}else{this.onerror=null;this.src=this.dataset.placeholder;}">
                    <div class="picker-servant-name">${svt.name || svt.id}</div>
                    ${formButtons}
                </div>`;
            }).join('');
    };

    const selectServant = (svt, formKey = null) => {
        selectedSvt = svt;
        const forms = getServantForms(svt);
        selectedFormKey = formKey || null;
        renderGrid();
    };

    classRow.addEventListener('click', event => {
        const button = event.target.closest('[data-class-filter]');
        if (!button) return;
        const value = button.dataset.classFilter;
        selectedClass = value;
        renderFilters();
        renderGrid();
    });
    rarityRow.addEventListener('click', event => {
        const button = event.target.closest('[data-rarity-filter]');
        if (!button) return;
        const value = button.dataset.rarityFilter;
        selectedRarity = value;
        renderFilters();
        renderGrid();
    });
    search.addEventListener('input', renderGrid);
    grid.addEventListener('click', event => {
        const formButton = event.target.closest('[data-form-key]');
        const card = event.target.closest('.picker-servant');
        if (!card) return;
        const svt = pool.find(item => String(item.id) === String(card.dataset.svtId));
        if (!svt) return;
        if (formButton) {
            event.stopPropagation();
            selectServant(svt, formButton.dataset.formKey);
            return;
        }
        selectServant(svt);
    });
    modal.addEventListener('click', event => {
        if (event.target === modal || event.target.closest('[data-picker-cancel]')) {
            modal.remove();
            return;
        }
        if (!event.target.closest('[data-picker-confirm]')) return;
        if (!selectedSvt) return;
        cancelSlotCalculation();
        const movedServantLock = clearSameServantOtherSlots(index, selectedSvt.id);
        const previousPlan = slotPlans[index];
        const selectedIsGrand = (currentTeamMode === 'grand' || currentTeamMode === 'pillar')
            && (selectedSvt.isGrandSvt === true || selectedSvt.isGrandSvt === 'true' || selectedSvt.isGrandSvt === 1 || selectedSvt.isGrandSvt === '1');
        const preservedCE2 = (movedServantLock.found ? movedServantLock.ce2 : previousPlan.ce2);
        slotPlans[index] = {
            role: 'normal',
            servantId: String(selectedSvt.id),
            formKey: selectedFormKey,
            ce: movedServantLock.found ? movedServantLock.ce : previousPlan.ce,
            // 普通从者没有额外礼装位；换成非冠位时不要继承旧冠位的第二礼装锁
            ce2: selectedIsGrand ? preservedCE2 : null,
            ...(previousPlan.ceCleared ? {ceCleared: true} : {}),
            ...(previousPlan.ce2Cleared ? {ce2Cleared: true} : {})
        };
        renderSlotPlanBadges();
        renderSlotPreview(index);
        syncSlotConstraintChips(index);
        modal.remove();
    });
    renderFilters();
    renderGrid();
}

function openSlotCEPicker(index, field = 'ce') {
    const side = slotPlans[index].role === 'support' ? 'support' : 'own';
    const pool = getCEConstraintPool(side);
    const modal = document.createElement('div');
    modal.className = 'slot-picker-overlay';
    modal.innerHTML = `
        <div class="slot-picker-panel">
            <div class="slot-picker-title">指定礼装 · 位置 ${index + 1}</div>
            <select id="slot-picker-ce">
                <option value="">不指定羁绊加成礼装</option>
                ${pool.map(ce => {
                    const key = ceConstraintKeyOf(ce);
                    return `<option value="${key}">${getCEDisplayName(ce)}</option>`;
                }).join('')}
            </select>
            <div class="slot-picker-custom">
                <span>非羁绊礼装 Cost：</span>
                <input id="slot-picker-ce-cost" type="number" min="0" max="99" placeholder="留空表示不指定">
            </div>
            <div class="slot-picker-actions">
                <button type="button" data-picker-cancel>取消</button>
                <button type="button" data-picker-confirm>确定</button>
            </div>
        </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', event => {
        if (event.target === modal || event.target.closest('[data-picker-cancel]')) {
            modal.remove();
            return;
        }
        if (!event.target.closest('[data-picker-confirm]')) return;
        const key = modal.querySelector('#slot-picker-ce').value;
        const customCost = parseInt(modal.querySelector('#slot-picker-ce-cost').value, 10);
        cancelSlotCalculation();
        const plan = slotPlans[index];
        const otherField = field === 'ce' ? 'ce2' : 'ce';
        const previousCE = plan[field] || null;
        if (key && plan[otherField]?.kind === 'bond' && plan[otherField].key === key) {
            const otherCE = slotCEFromPlan(index, otherField);
            const otherMax = otherCE ? getSlotCEMaxCount(otherCE, plan.role === 'support' ? 'support' : 'own') : 1;
            if (otherMax <= 1) {
                plan[otherField] = null;
                if (otherField === 'ce') plan.ceCleared = true;
                else plan.ce2Cleared = true;
            }
        }
        plan[field] = key
            ? {kind: 'bond', key}
            : (Number.isFinite(customCost) ? {kind: 'custom', cost: customCost} : null);
        if (plan[field]) delete plan[field === 'ce' ? 'ceCleared' : 'ce2Cleared'];
        else if (field === 'ce') plan.ceCleared = true;
        else plan.ce2Cleared = true;
        enforceSlotCEMax(index, field, previousCE);
        modal.remove();
        renderSlotPlanBadges();
        renderSlotPreview(index);
        syncSlotConstraintChips(index);
    });
}

function refreshSlotsAfterSwap(indices) {
    cancelSlotCalculation();
    for (const index of new Set(indices)) {
        renderSlotPreview(index);
        syncSlotConstraintChips(index);
    }
    renderSlotPlanBadges();
}

function bindCEsForSlot(slot, index) {
    const ceAreas = [
        {element: slot.querySelector('.slot-ce:not(.slot-ce-extra)'), field: 'ce'},
        {element: slot.querySelector('.slot-ce-extra'), field: 'ce2'}
    ].filter(item => item.element);
    for (const {element, field} of ceAreas) {
        if (element.dataset.ceDragBound === '1') continue;
        element.dataset.ceDragBound = '1';
        element.draggable = true;
        element.addEventListener('dragstart', event => {
            event.stopPropagation();
            if (!slotPlans[index][field]) {
                event.preventDefault();
                return;
            }
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', JSON.stringify({kind: 'ce', index, field}));
            element.classList.add('slot-ce-dragging');
        });
        element.addEventListener('dragend', () => element.classList.remove('slot-ce-dragging'));
        element.addEventListener('dragover', event => {
            event.preventDefault();
            event.stopPropagation();
            element.classList.add('slot-drag-over');
        });
        element.addEventListener('dragleave', () => element.classList.remove('slot-drag-over'));
        element.addEventListener('drop', event => {
            event.preventDefault();
            event.stopPropagation();
            element.classList.remove('slot-drag-over');
            let payload;
            try { payload = JSON.parse(event.dataTransfer.getData('text/plain')); } catch { return; }
            if (!payload || payload.kind !== 'ce') return;
            const sourcePlan = slotPlans[payload.index];
            const targetPlan = slotPlans[index];
            if (!sourcePlan || !targetPlan) return;
            if (sourcePlan.role === 'disabled' || targetPlan.role === 'disabled') return;
            const sourceSupport = sourcePlan.role === 'support';
            const targetSupport = targetPlan.role === 'support';
            if (sourceSupport !== targetSupport) return;
            if (!sourceSupport && (!targetPlan.servantId || targetPlan.role !== 'normal')) return;
            if (!sourcePlan[payload.field]) return;
            const sourceCE = sourcePlan[payload.field];
            const targetCE = targetPlan[field];
            sourcePlan[payload.field] = targetCE;
            targetPlan[field] = sourceCE;
            refreshSlotsAfterSwap([payload.index, index]);
        });
    }
}

function initSlotDrag() {
    document.querySelectorAll('.team-slot').forEach(slot => {
        const index = Number(slot.dataset.slot) - 1;
        const plan = slotPlans[index];
        bindCEsForSlot(slot, index);
        if (plan.role === 'disabled') {
            slot.draggable = false;
            return;
        }
        slot.draggable = true;
        if (slot.dataset.slotDragBound === '1') return;
        slot.dataset.slotDragBound = '1';
        slot.addEventListener('dragstart', event => {
            if (slotPlans[index].role === 'disabled') {
                event.preventDefault();
                return;
            }
            if (event.target.closest('.slot-ce')) {
                event.preventDefault();
                return;
            }
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', JSON.stringify({kind: 'slot', index}));
            slot.classList.add('slot-dragging');
        });
        slot.addEventListener('dragend', () => slot.classList.remove('slot-dragging'));
        slot.addEventListener('dragover', event => {
            if (event.target.closest('.slot-ce')) return;
            if (slotPlans[index].role === 'disabled') return;
            event.preventDefault();
            slot.classList.add('slot-drag-over');
        });
        slot.addEventListener('dragleave', () => slot.classList.remove('slot-drag-over'));
        slot.addEventListener('drop', event => {
            slot.classList.remove('slot-drag-over');
            if (event.target.closest('.slot-ce')) return;
            event.preventDefault();
            let payload;
            try { payload = JSON.parse(event.dataTransfer.getData('text/plain')); } catch { return; }
            if (!payload || payload.kind !== 'slot') return;
            if (payload.index === index) return;
            if (slotPlans[payload.index].role === 'disabled' || slotPlans[index].role === 'disabled') return;
            const sourcePlan = slotPlans[payload.index];
            slotPlans[payload.index] = slotPlans[index];
            slotPlans[index] = sourcePlan;
            refreshSlotsAfterSwap([payload.index, index]);
        });

        const ceAreas = [
            {element: slot.querySelector('.slot-ce:not(.slot-ce-extra)'), field: 'ce'},
            {element: slot.querySelector('.slot-ce-extra'), field: 'ce2'}
        ].filter(item => item.element);
        for (const {element, field} of ceAreas) {
            if (element.dataset.ceDragBound === '1') continue;
            element.dataset.ceDragBound = '1';
            element.draggable = true;
            element.addEventListener('dragstart', event => {
                event.stopPropagation();
                if (!slotPlans[index][field]) {
                    event.preventDefault();
                    return;
                }
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', JSON.stringify({kind: 'ce', index, field}));
                element.classList.add('slot-ce-dragging');
            });
            element.addEventListener('dragend', () => element.classList.remove('slot-ce-dragging'));
            element.addEventListener('dragover', event => {
                event.preventDefault();
                event.stopPropagation();
                element.classList.add('slot-drag-over');
            });
            element.addEventListener('dragleave', () => element.classList.remove('slot-drag-over'));
            element.addEventListener('drop', event => {
                event.preventDefault();
                event.stopPropagation();
                element.classList.remove('slot-drag-over');
                let payload;
                try { payload = JSON.parse(event.dataTransfer.getData('text/plain')); } catch { return; }
                if (!payload || payload.kind !== 'ce') return;
                const sourcePlan = slotPlans[payload.index];
                const targetPlan = slotPlans[index];
                if (!sourcePlan || !targetPlan) return;
                if (sourcePlan.role === 'disabled' || targetPlan.role === 'disabled') return;
                const sourceSupport = sourcePlan.role === 'support';
                const targetSupport = targetPlan.role === 'support';
                if (sourceSupport !== targetSupport) return;
                if (!sourceSupport && (!targetPlan.servantId || targetPlan.role !== 'normal')) return;
                if (!sourcePlan[payload.field]) return;
                const sourceCE = sourcePlan[payload.field];
                const targetCE = targetPlan[field];
                sourcePlan[payload.field] = targetCE;
                targetPlan[field] = sourceCE;
                refreshSlotsAfterSwap([payload.index, index]);
            });
        }
    });
}

function ceToPlanLock(ce) {
    if (!ce) return null;
    if (ce.custom) return {kind: 'custom', cost: Number(ce.cost) || 0};
    const key = ceConstraintKeyOf(ce);
    return key ? {kind: 'bond', key} : null;
}

function getQuickLockState(index) {
    if (!Array.isArray(currentTeamData)) return {show: false, support: false, servantLocked: true, ceLocked: true};
    const member = currentTeamData[index];
    if (!member) return {show: false, support: false, servantLocked: true, ceLocked: true};
    const plan = slotPlans[index];
    const servantMatchesCalc = !plan.servantId
        || (member.servant && String(plan.servantId) === String(member.servant.id));
    // 礼装是否已固定：计算结果里有该侧礼装而槽位上还没有，就还没锁
    const ceLocked = !servantMatchesCalc || (!(member.ce && !plan.ce) && !(member.extraCE && !plan.ce2));
    if (member.isSupport) {
        // 好友助战位没有「从者」，锁从者 = 把该位设为助战位
        const servantLocked = plan.role === 'support';
        return {show: !servantLocked || !ceLocked, support: true, servantLocked, ceLocked};
    }
    if (plan.role === 'system' || plan.role === 'disabled') return {show: false, support: false, servantLocked: true, ceLocked: true};
    // 只要槽位上已经明确指定了从者，就从者这一项视为已锁定（形态不指定不等于未锁定）
    const servantLocked = !!plan.servantId;
    return {show: !servantLocked || !ceLocked, support: false, servantLocked, ceLocked};
}

// scope: 'servant' 只锁从者（好友助战位则只锁助战位身份）、'ce' 只锁礼装、'all' 两者都锁
function lockCurrentCalculatedSlot(index, scope = 'all') {
    if (!Array.isArray(currentTeamData)) return;
    const member = currentTeamData[index];
    if (!member) return;
    const plan = slotPlans[index];
    const lockServant = scope === 'servant' || scope === 'all';
    const lockCE = scope === 'ce' || scope === 'all';
    // 从者已经被手动换掉时，旧结果的礼装（尤其是旧冠位的第二礼装）不能套到新从者身上
    const servantMatchesCalc = !plan.servantId
        || (member.servant && String(plan.servantId) === String(member.servant.id));
    let nextCE = plan.ce;
    let nextCE2 = plan.ce2;
    if (lockCE) {
        // 用户已经手动换了礼装时，锁定动作不能再用旧计算结果把它覆盖回去
        if (!nextCE && !plan.ceCleared && servantMatchesCalc) nextCE = ceToPlanLock(member.ce);
        if (!nextCE2 && !plan.ce2Cleared && servantMatchesCalc) nextCE2 = ceToPlanLock(member.extraCE);
        if (nextCE?.key && nextCE2?.key === nextCE.key && (nextCE.key.startsWith('trait:') || nextCE.key.includes('chaldea_lunchtime') || nextCE.key.includes('chaldea_teatime') || nextCE.key.includes('hero_portrait'))) {
            nextCE2 = null;
        }
    }
    cancelSlotCalculation();
    if (member.isSupport && !plan.servantId) {
        // 助战礼装只能挂在助战位上，所以只锁礼装也要先确立助战位
        if (lockServant || lockCE) {
            slotPlans.forEach((other, i) => {
                if (i !== index && other.role === 'support') resetSlotPlan(i);
            });
            plan.role = 'support';
            plan.servantId = null;
            plan.formKey = null;
        }
        if (lockCE) { plan.ce = nextCE; plan.ce2 = nextCE2; }
    } else {
        if (lockServant) {
            // 用户已手动指定其他从者时保留该选择，不覆盖回旧计算结果
            if (!plan.servantId && !plan.servantCleared) {
                plan.role = 'normal';
                plan.servantId = String(member.servant.id);
                plan.formKey = member.formKey || null;
            }
        }
        if (lockCE) { plan.ce = nextCE; plan.ce2 = nextCE2; }
    }
    renderSlotPlanBadges();
    renderSlotPreview(index);
    syncSlotConstraintChips(index);
}

// 只清掉固定从者，保留该位已锁的礼装
function clearSlotServant(index) {
    cancelSlotCalculation();
    const plan = slotPlans[index];
    plan.servantId = null;
    plan.formKey = null;
    plan.servantCleared = true;
    renderSlotPlanBadges();
    renderSlotPreview(index);
    syncSlotConstraintChips(index);
}

function initSlotActions() {
    document.querySelectorAll('.team-slot').forEach(slot => {
        const index = Number(slot.dataset.slot) - 1;
        const servant = slot.querySelector('.slot-servant');
        if (!servant) return;
        slot.querySelectorAll('.slot-action-btn').forEach(button => button.remove());
        let hoverMenu = servant.querySelector('.slot-hover-menu');
        if (!hoverMenu) {
            hoverMenu = document.createElement('div');
            hoverMenu.className = 'slot-hover-menu';
            hoverMenu.innerHTML = `
                <div class="slot-lock-row">
                    <span class="slot-lock-label">锁定</span>
                    <button type="button" data-slot-quick-action="lock-servant">从者</button>
                    <button type="button" data-slot-quick-action="lock-ce">礼装</button>
                    <button type="button" data-slot-quick-action="lock-current">全部</button>
                </div>
                <button type="button" data-slot-quick-action="servant">指定从者…</button>
                <button type="button" data-slot-quick-action="reset-servant" hidden>重置从者</button>
                <button type="button" data-slot-quick-action="support">设为好友助战位</button>
                <button type="button" data-slot-quick-action="system">设为系统助战位</button>
                <button type="button" data-slot-quick-action="disabled">禁用该位置</button>
                <button type="button" data-slot-quick-action="clear">重置当前位置</button>
            `;
            servant.appendChild(hoverMenu);
        }
        if (hoverMenu.dataset.bound !== '1') {
            hoverMenu.dataset.bound = '1';
            hoverMenu.addEventListener('click', event => {
                const action = event.target.closest('[data-slot-quick-action]')?.dataset.slotQuickAction;
                if (!action) return;
                event.stopPropagation();
                if (action === 'lock-servant') lockCurrentCalculatedSlot(index, 'servant');
                else if (action === 'lock-ce') lockCurrentCalculatedSlot(index, 'ce');
                else if (action === 'lock-current') lockCurrentCalculatedSlot(index, 'all');
                else if (action === 'servant') openSlotServantPicker(index);
                else if (action === 'reset-servant') clearSlotServant(index);
                else if (action === 'clear') resetSlotPlan(index);
                else setSlotRole(index, action);
            });
        }
        const ceArea = slot.querySelector('.slot-ce:not(.slot-ce-extra)');
        ensureCESlotActions(ceArea, index, 'ce');
        ensureCESlotActions(slot.querySelector('.slot-ce-extra'), index, 'ce2');
    });
    const disableFriendSupportChk = document.getElementById('disable-friend-support');
    if (disableFriendSupportChk && disableFriendSupportChk.dataset.bound !== '1') {
        disableFriendSupportChk.dataset.bound = '1';
        disableFriendSupportChk.addEventListener('change', () => {
            cancelSlotCalculation();
            if (disableFriendSupportChk.checked) {
                slotPlans.forEach((plan, i) => { if (plan.role === 'support') resetSlotPlan(i); });
                document.querySelectorAll('.team-slot').forEach(slot => slot.removeAttribute('data-calc-support'));
            }
            renderSlotPlanBadges();
        });
    }
    const useTeaPotChk = document.getElementById('use-tea-pot');
    if (useTeaPotChk && useTeaPotChk.dataset.bound !== '1') {
        useTeaPotChk.dataset.bound = '1';
        useTeaPotChk.addEventListener('change', () => {
            stopActiveCalc();
            if (Array.isArray(currentTeamData)) updateTeamDisplay(currentTeamData);
        });
    }
    initSlotDrag();
    renderSlotPlanBadges();
    for (let i = 0; i < 6; i++) renderSlotPreview(i);
}


function removeSlotSourceChips(index) {
    const source = String(index);
    document.querySelectorAll(`[data-slot-source="${source}"]`).forEach(chip => {
        // 礼装 chip 每个 key 只有一个、可能被多个槽共享，交给 rebuildSlotCEChips 统一重建
        if (chip.classList.contains('constraint-ce-chip')) return;
        chip.remove();
    });
}

// 礼装 chip 每 (side, key) 只有一个，可能同时被多个槽的 ce 与 ce2 锁定：
// 按当前全部槽位重建「来自槽位固定」的必选 chip，避免清掉一个槽时把另一个槽仍在用的 chip 一起删掉。
function rebuildSlotCEChips() {
    document.querySelectorAll('.constraint-ce-chip.slot-source-chip').forEach(chip => {
        if (chip.dataset.userConstraint === '1') {
            // 用户自己在约束里加的必选：解除槽位来源标记，但保留 chip 本身
            chip.classList.remove('slot-source-chip');
            delete chip.dataset.slotSource;
            const name = chip.querySelector('.constraint-chip-name')?.textContent || '';
            chip.title = `必选：${name}`;
            return;
        }
        chip.remove();
    });
    slotPlans.forEach((plan, index) => {
        for (const field of ['ce', 'ce2']) {
            const lock = plan[field];
            if (!lock || lock.kind !== 'bond') continue;
            const side = plan.role === 'support' ? 'support' : 'own';
            const ce = slotCEFromPlan(index, field);
            if (!ce) continue;
            const key = ceConstraintKeyOf(ce);
            if (!key) continue;
            addCEConstraintChip(side, ce, 'required', 'slot');
            const chip = getCEConstraintChips(side).find(item => ceChipKey(item) === key);
            if (chip) {
                chip.dataset.slotSource = String(index);
                chip.classList.add('slot-source-chip');
                chip.title = '来自组队槽位固定';
            }
        }
    });
}
function syncSlotConstraintChips(index) {
    const plan = slotPlans[index];
    const source = String(index);
    removeSlotSourceChips(index);
    const markChip = (chip) => {
        if (!chip) return;
        chip.dataset.slotSource = source;
        chip.classList.add('slot-source-chip');
        chip.title = '来自组队槽位固定';
    };
    if (plan.servantId && plan.role !== 'support' && plan.role !== 'system' && plan.role !== 'disabled') {
        const svt = allServants.find(item => String(item.id) === String(plan.servantId));
        if (svt) {
            addConstraintServantChip('required', svt);
            markChip(getConstraintServantChips().find(chip => chip.dataset.svtId === String(svt.id)));
            if (plan.formKey && getServantForms(svt).length > 1) {
                addConstraintFormChip(svt, plan.formKey);
                markChip(getConstraintFormChips().find(chip => chip.dataset.svtId === String(svt.id)));
            }
        }
    }
    // ce 与 ce2 统一在这里按全部槽位重建（单个槽的同步函数只负责从者/形态 chip）
    rebuildSlotCEChips();
    renderConstraintPicker();
    renderConstraintFormPicker();
    renderCEConstraintPicker('own');
    renderCEConstraintPicker('support');
}


function optimizeTeamSlotPositions(team, userOptions) {
    if (!team || !Array.isArray(team)) return team;
    const slots = new Array(6).fill(null);
    const fixedSlots = new Set();
    const inactive = new Set();
    const lockedBySvt = new Map();
    slotPlans.forEach((plan, index) => {
        if (plan.role === 'system' || plan.role === 'disabled') {
            inactive.add(index);
            fixedSlots.add(index);
        }
        if (plan.role === 'support') fixedSlots.add(index);
        if (plan.servantId) lockedBySvt.set(String(plan.servantId), index);
        if (plan.ce || plan.ce2) fixedSlots.add(index);
    });

    const supportMember = team.find(member => member && member.isSupport) || null;
    const supportIndex = slotPlans.findIndex(plan => plan.role === 'support') >= 0
        ? slotPlans.findIndex(plan => plan.role === 'support')
        : team.findIndex(member => member && member.isSupport);
    if (supportMember && supportIndex >= 0) {
        slots[supportIndex] = supportMember;
        fixedSlots.add(supportIndex);
    }

    const ownMembers = team.filter(member => member && !member.isSupport);
    const remainingMembers = [];
    for (const member of ownMembers) {
        const lockIndex = lockedBySvt.get(String(member.servant.id));
        if (lockIndex !== undefined && !inactive.has(lockIndex) && slots[lockIndex] === null) {
            slots[lockIndex] = member;
            fixedSlots.add(lockIndex);
        } else {
            remainingMembers.push(member);
        }
    }
    // 指定礼装绑定位置时，该位置的从者也固定；若尚未固定则用当前队伍成员补位
    slotPlans.forEach((plan, index) => {
        if ((!plan.ce && !plan.ce2) || fixedSlots.has(index) || inactive.has(index)) return;
        if (slots[index] === null && team[index] && !team[index].isSupport) {
            slots[index] = team[index];
            const idx = remainingMembers.indexOf(team[index]);
            if (idx >= 0) remainingMembers.splice(idx, 1);
            fixedSlots.add(index);
        }
    });

    const freeSlots = [0, 1, 2, 3, 4, 5].filter(index => !fixedSlots.has(index) && !inactive.has(index));
    if (remainingMembers.length !== freeSlots.length) {
        // 数量不匹配时保持原队伍，避免生成非法排列
        return team;
    }

    let bestTeam = team;
    let bestScore = calculateTeamBondGain(team, userOptions).totalPoints;
    const permute = (position, remaining) => {
        if (position >= freeSlots.length) {
            const candidate = slots.slice();
            const score = calculateTeamBondGain(candidate, userOptions).totalPoints;
            if (score > bestScore) {
                bestScore = score;
                bestTeam = candidate;
            }
            return;
        }
        for (let i = 0; i < remaining.length; i++) {
            slots[freeSlots[position]] = remaining[i];
            permute(position + 1, [...remaining.slice(0, i), ...remaining.slice(i + 1)]);
        }
        slots[freeSlots[position]] = null;
    };
    permute(0, remainingMembers);
    return bestTeam;
}

function slotCEFromPlan(index, field = 'ce', planOverride = null) {
    const plan = planOverride || slotPlans[index];
    const value = plan && plan[field];
    if (!value) return null;
    if (value.kind === 'custom') {
        return {type: 'none', name: '自定义礼装', cost: Number(value.cost) || 0, custom: true};
    }
    const side = plan.role === 'support' ? 'support' : 'own';
    const pool = getCEConstraintPool(side);
    return pool.find(ce => ceConstraintKeyOf(ce) === value.key) || null;
}

function renderSlotLockMarks() {
    for (let i = 0; i < 6; i++) {
        const slot = document.querySelector(`.team-slot[data-slot="${i + 1}"]`);
        if (!slot) continue;
        const plan = slotPlans[i];
        const servantArea = slot.querySelector('.slot-servant');
        const ceArea = slot.querySelector('.slot-ce:not(.slot-ce-extra)');
        const ceExtraArea = slot.querySelector('.slot-ce-extra');
        const servantHasLock = plan.role === 'support' || !!(plan.servantId && plan.role !== 'support');
        const ceHasLock = !!plan.ce;
        const ce2HasLock = !!plan.ce2;
        for (const [area, active] of [[servantArea, servantHasLock], [ceArea, ceHasLock], [ceExtraArea, ce2HasLock]]) {
            if (!area) continue;
            let mark = area.querySelector('.slot-lock-mark');
            if (active) {
                if (!mark) {
                    mark = document.createElement('span');
                    mark.className = 'slot-lock-mark';
                    mark.textContent = '🔒';
                    area.appendChild(mark);
                }
            } else if (mark) {
                mark.remove();
            }
        }
    }
}

function clearSlotCE(index, field = 'ce') {
    const plan = slotPlans[index];
    if (!plan) return;
    cancelSlotCalculation();
    plan[field] = null;
    if (field === 'ce') plan.ceCleared = true;
    else plan.ce2Cleared = true;
    renderSlotPlanBadges();
    renderSlotPreview(index);
    syncSlotConstraintChips(index);
}

function ensureGrandSupportExtraCE(index, planOverride = null) {
    const plan = planOverride || slotPlans[index];
    // 柱子战同样按「冠位从者/助战冠位」多一个额外礼装位
    if ((currentTeamMode !== 'grand' && currentTeamMode !== 'pillar') || !plan) return;
    const svt = plan.servantId ? allServants.find(item => String(item.id) === String(plan.servantId)) : null;
    const isGrand = plan.role === 'support' || (svt && (svt.isGrandSvt === true || svt.isGrandSvt === 'true' || svt.isGrandSvt === 1 || svt.isGrandSvt === '1'));
    if (!isGrand) return;
    const slot = document.querySelector(`.team-slot[data-slot="${index + 1}"]`);
    if (!slot) return;
    const mainCE = slot.querySelector('.slot-ce:not(.slot-ce-extra)');
    if (!mainCE) return;
    let extra = slot.querySelector('.slot-ce-extra');
    if (!extra) {
        extra = document.createElement('div');
        extra.className = 'slot-ce slot-ce-extra';
        extra.style.marginTop = '4px';
        extra.innerHTML = `
            <div class="slot-placeholder">未设置</div>
            <div class="slot-cost">0</div>
            <div class="slot-bonus-rate">+0%</div>`;
        mainCE.after(extra);
        initSlotDrag();
    }
    ensureCESlotActions(extra, index, 'ce2');
    const ce2 = slotCEFromPlan(index, 'ce2', plan);
    const ph = extra.querySelector('.slot-placeholder');
    if (ph) {
        setCESlotPlaceholder(ph, ce2);
    }
    const cost = extra.querySelector('.slot-cost');
    if (cost) cost.textContent = ce2 ? String(ce2.cost || 0) : '0';
    const rate = extra.querySelector('.slot-bonus-rate');
    if (rate) rate.textContent = ce2 ? formatCEBonus(ce2, plan.role === 'support') : '+0%';
    const clear = extra.querySelector('.slot-ce-btn-clear');
    if (clear) clear.disabled = !ce2;
}

function renderSlotPreview(index) {
    const slot = document.querySelector(`.team-slot[data-slot="${index + 1}"]`);
    if (!slot) return;
    const rawPlan = slotPlans[index];
    // 未锁定的从者/礼装回退到已套用的计算结果：锁定其中一项不应把槽位上其余内容清空，
    // 也才能在同一份结果上继续锁下一项。锁标记仍按 rawPlan 判定（renderSlotLockMarks 直接读 slotPlans）。
    const calcMember = Array.isArray(currentTeamData) ? currentTeamData[index] : null;
    const plan = {...rawPlan};
    const servantMatchesCalc = !plan.servantId
        || (calcMember && calcMember.servant && String(plan.servantId) === String(calcMember.servant.id));
    if (calcMember && plan.role !== 'system' && plan.role !== 'disabled'
        && (plan.role === 'support' ? !!calcMember.isSupport : !calcMember.isSupport)) {
        if (plan.role === 'normal' && !plan.servantId && calcMember.servant && !plan.servantCleared) {
            plan.servantId = String(calcMember.servant.id);
            plan.formKey = calcMember.formKey || null;
        }
        if (!plan.ce && calcMember.ce && !plan.ceCleared && servantMatchesCalc) plan.ce = ceToPlanLock(calcMember.ce);
        if (!plan.ce2 && calcMember.extraCE && !plan.ce2Cleared && servantMatchesCalc) plan.ce2 = ceToPlanLock(calcMember.extraCE);
    }
    slot.removeAttribute('data-calc-support');
    const servantPlaceholder = slot.querySelector('.slot-servant .slot-placeholder');
    const slotServant = slot.querySelector('.slot-servant');
    const cePlaceholder = slot.querySelector('.slot-ce .slot-placeholder');
    const bonusDetails = slot.querySelector('.bonus-details');
    const bonusRate = slot.querySelector('.slot-bonus-rate');
    if (bonusRate) bonusRate.textContent = '+0%';
    if (bonusDetails) bonusDetails.innerHTML = '';
    // 任何操作都先回到最初始空槽，再按锁定角色/从者/礼装重新显示
    if (slotServant) {
        slotServant.style.backgroundImage = 'none';
        slotServant.style.backgroundColor = '#666';
        slotServant.removeAttribute('data-no-image');
    }
    if (servantPlaceholder) {
        servantPlaceholder.textContent = '未设置';
        servantPlaceholder.style.setProperty('display', 'flex', 'important');
        servantPlaceholder.style.color = '#999';
    }
    const previewServant = plan.role === 'normal' && plan.servantId
        ? allServants.find(item => String(item.id) === String(plan.servantId)) : null;
    renderSlotBond(index, previewServant);
    const resetServantCost = slot.querySelector('.slot-servant .slot-cost');
    if (resetServantCost) resetServantCost.textContent = '0';
    slotServant?.querySelectorAll('.grand-badge, .form-badge, .planner-mark-btn, .slot-lock-mark').forEach(el => el.remove());

    const resetCE = slot.querySelector('.slot-ce:not(.slot-ce-extra)');
    if (resetCE) {
        const resetCEPlaceholder = resetCE.querySelector('.slot-placeholder');
        if (resetCEPlaceholder) resetCEPlaceholder.textContent = '未设置';
        const cePh = resetCE.querySelector('.slot-placeholder');
        if (cePh) cePh.style.color = '#999';
        const resetCECost = resetCE.querySelector('.slot-cost');
        if (resetCECost) resetCECost.textContent = '0';
        const resetCERate = resetCE.querySelector('.slot-bonus-rate');
        if (resetCERate) resetCERate.textContent = '+0%';
        resetCE.querySelector('.slot-lock-mark')?.remove();
    }
    slot.querySelector('.slot-ce-extra')?.remove();
    const alternatives = slot.querySelector('.slot-alternatives');
    if (alternatives) {
        alternatives.innerHTML = '';
        alternatives.style.display = 'none';
    }
    const supportBadge = slot.querySelector('.support-badge');
    if (supportBadge) supportBadge.style.display = 'none';

    if (bonusDetails) bonusDetails.innerHTML = '';
    if (bonusRate) bonusRate.textContent = '+0%';

    if (plan.role === 'system' || plan.role === 'disabled') {
        if (servantPlaceholder) {
            servantPlaceholder.textContent = plan.role === 'system' ? '系统助战位' : '禁用';
            servantPlaceholder.style.setProperty('display', 'flex', 'important');
            servantPlaceholder.style.color = '#999';
        }
        if (slotServant) {
            cancelTeamSlotServantImage(slotServant);
            slotServant.style.backgroundImage = 'none';
            slotServant.style.backgroundColor = '#666';
        }
        if (cePlaceholder) {
            cePlaceholder.textContent = '—';
            cePlaceholder.style.color = '#999';
        }
        renderSlotLockMarks();
        return;
    }

    if (plan.role === 'support') {
        if (servantPlaceholder) {
            servantPlaceholder.textContent = '好友助战';
            servantPlaceholder.style.setProperty('display', 'flex', 'important');
            servantPlaceholder.style.color = '';
        }
        if (slotServant) {
            cancelTeamSlotServantImage(slotServant);
            slotServant.style.backgroundImage = 'none';
            slotServant.style.backgroundColor = '#87CEEB';
            if (currentTeamMode === 'grand' || currentTeamMode === 'pillar') {
                let previewGrand = slotServant.querySelector('.grand-badge');
                if (!previewGrand) {
                    previewGrand = document.createElement('div');
                    previewGrand.className = 'grand-badge';
                    previewGrand.textContent = '冠位从者';
                    slotServant.appendChild(previewGrand);
                }
                previewGrand.style.display = 'block';
            }
        }
    } else if (plan.servantId) {
        const svt = previewServant;
        if (svt) {
            if (servantPlaceholder) {
                servantPlaceholder.textContent = svt.name || svt.id;
                servantPlaceholder.style.setProperty('display', 'flex', 'important');
                servantPlaceholder.style.color = '';
            }
            if (slotServant) {
                const forms = getServantForms(svt);
                const form = forms.find(item => item.k === plan.formKey) || forms[0];
                setTeamSlotServantImage(slotServant, svt, {
                    formKey: plan.formKey || null,
                    formImg: form?.img || null,
                    formRemoteImg: form?.remoteImg || null
                });
            }
            const cost = slot.querySelector('.slot-servant .slot-cost');
            if (cost) {
                const forms = getServantForms(svt);
                const form = forms.find(item => item.k === plan.formKey) || forms[0];
                cost.textContent = String(form?.c ?? svt.cost ?? 0);
            }
            const previewForms = getServantForms(svt);
            let previewFormBadge = slotServant.querySelector('.form-badge');
            if (plan.formKey && previewForms.length > 1) {
                const previewForm = previewForms.find(item => item.k === plan.formKey);
                if (!previewFormBadge) {
                    previewFormBadge = document.createElement('div');
                    previewFormBadge.className = 'form-badge';
                    slotServant.appendChild(previewFormBadge);
                }
                previewFormBadge.textContent = previewForm?.n || plan.formKey;
                previewFormBadge.style.display = 'block';
            } else if (previewFormBadge) {
                previewFormBadge.remove();
            }
            const previewGrand = (currentTeamMode === 'grand' || currentTeamMode === 'pillar')
                && (svt.isGrandSvt === true || svt.isGrandSvt === 'true' || svt.isGrandSvt === 1 || svt.isGrandSvt === '1');
            let previewGrandBadge = slotServant.querySelector('.grand-badge');
            if (previewGrand) {
                if (!previewGrandBadge) {
                    previewGrandBadge = document.createElement('div');
                    previewGrandBadge.className = 'grand-badge';
                    previewGrandBadge.textContent = '冠位从者';
                    slotServant.appendChild(previewGrandBadge);
                }
                previewGrandBadge.style.display = 'block';
            } else if (previewGrandBadge) {
                previewGrandBadge.remove();
            }
        }
    } else {
        if (servantPlaceholder) {
            servantPlaceholder.textContent = '未设置';
            servantPlaceholder.style.setProperty('display', 'flex', 'important');
            servantPlaceholder.style.color = '#999';
        }
        if (slotServant) {
            slotServant.style.backgroundImage = 'none';
            slotServant.style.backgroundColor = '#666';
        }
        const emptyCost = slot.querySelector('.slot-servant .slot-cost');
        if (emptyCost) emptyCost.textContent = '0';
    }

    const ce = slotCEFromPlan(index, 'ce', plan);
    if (cePlaceholder) {
        setCESlotPlaceholder(cePlaceholder, ce);
    }
    const ceCost = slot.querySelector('.slot-ce .slot-cost');
    if (ceCost) ceCost.textContent = ce ? String(ce.cost ?? 0) : '0';
    // 开头把加成率重置成了 +0%，这里按实际显示的礼装还原，否则锁定后加成率会归零
    const mainCERate = slot.querySelector('.slot-ce:not(.slot-ce-extra) .slot-bonus-rate');
    if (mainCERate) mainCERate.textContent = ce ? formatCEBonus(ce, plan.role === 'support') : '+0%';
    ensureGrandSupportExtraCE(index, plan);
    const finalSupportBadge = slot.querySelector('.support-badge');
    if (finalSupportBadge) finalSupportBadge.style.display = plan.role === 'support' ? 'block' : 'none';
    renderSlotLockMarks();
}
