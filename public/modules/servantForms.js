// 形态（再临/灵衣）读取工具
//
// 数据层已经在 consolidated_servants.json 里算好每个形态的完整特性与 Cost，
// 这里只负责读取与兜底：旧数据没有 forms 时退化为单形态，保证升级过程不中断。

import { MASH_SERVANT_ID, MASH_PILLAR_FORM_KEY } from './constants.js';

export const DEFAULT_FORM_KEY = 'default';

/** 终章柱子战强制灵衣形态：玛修固定为圣骑士（帕拉丁） */
export function getPillarForcedFormKey(servantOrId, mode) {
    const id = servantOrId && typeof servantOrId === 'object' ? servantOrId.id : servantOrId;
    return mode === 'pillar' && String(id) === MASH_SERVANT_ID ? MASH_PILLAR_FORM_KEY : null;
}

/**
 * 取从者的形态列表
 * @param {Object} servant
 * @param {string} [mode] 队伍模式；不传时页面侧回退 window.currentTeamMode
 * @returns {Array<{k:string,n:string,c:number,t:string[]}>}
 */
export function getServantForms(servant, mode) {
    const effectiveMode = mode !== undefined ? mode : (typeof window !== 'undefined' ? window.currentTeamMode : 'normal');
    let forms;
    if (servant && Array.isArray(servant.forms) && servant.forms.length > 0) {
        forms = servant.forms;
    } else {
        // 兜底：没有形态数据时按单形态处理（_cachedTraits 是图鉴侧预计算的特性并集）
        const traits = (servant && servant._cachedTraits)
            || ((servant && servant.traits) || []).map(trait => (typeof trait === 'string' ? trait : trait && trait.name))
            || [];

        forms = [{
            k: DEFAULT_FORM_KEY,
            n: '默认',
            c: Number(servant && servant.cost) || 0,
            t: traits.filter(Boolean)
        }];
    }

    const forcedKey = getPillarForcedFormKey(servant, effectiveMode);
    if (forcedKey) {
        const forced = forms.find(form => form.k === forcedKey)
            || forms.find(form => typeof form.n === 'string' && /圣骑士|帕拉丁|パラディン|Paladin/i.test(form.n));
        if (forced) return [forced];
    }
    return forms;
}

/**
 * 按 key 找形态，找不到时回退到第一个
 * @param {Object} servant
 * @param {string} formKey
 * @param {string} [mode]
 */
export function findServantForm(servant, formKey, mode) {
    const forms = getServantForms(servant, mode);
    return forms.find(form => form.k === formKey) || forms[0];
}

/**
 * 形态 Cost
 * @param {Object} form
 * @returns {number}
 */
export function getFormCost(form) {
    return Number(form && form.c) || 0;
}
