// 职阶约束与戴冠战职阶匹配的唯一实现。
// 页面（teamBondPlanner.js）与优化器 Worker（optimal-bond-worker.js）共用：
// 以前两边各写一份七骑集合/归一化/allowed 推导，改职阶键时漏改一处就会静默漂移
// （表现为候选从者莫名变少，或约束没生效），所以收敛到这里。

// 七骑士标准职阶；其余（Shielder/Ruler/Beast/…）一律归到 extra
export const SEVEN_CLASSES = new Set(['saber', 'archer', 'lancer', 'rider', 'caster', 'assassin', 'berserker']);

// 职阶约束的全部键（七骑 + extra），无约束时的默认允许集合就是这 8 个
export const ALL_CLASS_KEYS = ['saber', 'archer', 'lancer', 'rider', 'caster', 'assassin', 'berserker', 'extra'];

// 职阶约束归一化：七骑按各自职阶，其余全部归 extra
export function classKeyOf(svt) {
    const className = String(svt && svt.className || '');
    return SEVEN_CLASSES.has(className) ? className : 'extra';
}

// 必选职阶 = 只允许这些；排除职阶 = 从允许集合里去掉
export function buildAllowedClassKeys(classConstraints) {
    const required = new Set(((classConstraints && classConstraints.required) || []).map(String));
    const excluded = new Set(((classConstraints && classConstraints.excluded) || []).map(String));
    const allowed = required.size > 0 ? new Set(required) : new Set(ALL_CLASS_KEYS);
    for (const key of excluded) allowed.delete(key);
    return allowed;
}

// 戴冠战职阶分组：ExtraⅠ / ExtraⅡ 各包含多个职阶
export const GRAND_CLASS_GROUPS = {
    extra1: ['ruler', 'avenger', 'moonCancer', 'shielder'],
    extra2: ['alterEgo', 'foreigner', 'pretender', 'beast']
};

// 判断从者职阶是否匹配所选戴冠战职阶（支持 ExtraⅠ/ExtraⅡ 分组；
// beast 用包含匹配——职阶名含 beast 即算匹配）
export function matchGrandClassFor(className, grandClass) {
    const name = String(className || '');
    const group = GRAND_CLASS_GROUPS[grandClass];
    if (group) {
        return group.some(key => key === 'beast' ? name.toLowerCase().includes('beast') : name === key);
    }
    return name === grandClass;
}
