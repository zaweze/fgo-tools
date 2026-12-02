// 形态（再临/灵衣）读取工具
//
// 数据层已经在 consolidated_servants.json 里算好每个形态的完整特性与 Cost，
// 这里只负责读取与兜底：旧数据没有 forms 时退化为单形态，保证升级过程不中断。

export const DEFAULT_FORM_KEY = 'default';

/**
 * 取从者的形态列表
 * @param {Object} servant
 * @returns {Array<{k:string,n:string,c:number,t:string[]}>}
 */
export function getServantForms(servant) {
    if (servant && Array.isArray(servant.forms) && servant.forms.length > 0) {
        return servant.forms;
    }

    // 兜底：没有形态数据时按单形态处理（_cachedTraits 是图鉴侧预计算的特性并集）
    const traits = (servant && servant._cachedTraits)
        || ((servant && servant.traits) || []).map(trait => (typeof trait === 'string' ? trait : trait && trait.name))
        || [];

    return [{
        k: DEFAULT_FORM_KEY,
        n: '默认',
        c: Number(servant && servant.cost) || 0,
        t: traits.filter(Boolean)
    }];
}

/**
 * 按 key 找形态，找不到时回退到第一个
 * @param {Object} servant
 * @param {string} formKey
 */
export function findServantForm(servant, formKey) {
    const forms = getServantForms(servant);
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
