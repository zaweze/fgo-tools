// ==================== 共享配置常量 ====================

// 队伍规模
export const TEAM_SIZE = 6;
export const OWN_SERVANT_COUNT = 5;

// 终章柱子战：玛修算作第二部主线，系统强制固定为圣骑士（帕拉丁）灵衣，
// 「占星的旅途」被动给己方全队 +20% 羁绊（只有己方编成里真有玛修才生效）。
export const MASH_SERVANT_ID = '800100';
export const MASH_PILLAR_FORM_KEY = 'cos:800190';
export const MASH_PILLAR_MAIN_STORY_PERCENT = 20;

// 第二部终章柱子战系统限制：按从者/概念礼装 collectionNo（序号）截止。
// 从者截止到所罗门（No.459）；概念礼装截止到「英灵极点（2%）」系列最后一张
// （No.2532，「混沌且七骑士」为 No.2509）。
export const PILLAR_MAX_SERVANT_COLLECTION_NO = 459;
export const PILLAR_MAX_CE_COLLECTION_NO = 2532;

// 迦勒底午茶时光：5% 档位里唯一「自己 5%、助战 15%」的礼装。
// 目录数据缺失 supportRate 时用 id / collectionNo 兜底识别，避免助战池漏掉午茶。
export const CHALDEA_TEATIME_CE_ID = 9403520;
export const CHALDEA_TEATIME_COLLECTION_NO = 910;

// 队伍 Cost 预算下限：御主 1 级的 Cost 上限就是 56，账号数据不可能低于这个值，
// 因此 costMax 缺失或异常偏小时统一按它兜底
export const MIN_COST_LIMIT = 56;

// 关卡基础羁绊点数：固定值羁绊礼装（如 +50）与取整都基于它；
// 纯百分比场景下取值不影响排名
export const DEFAULT_BASE_BOND = 1000;

// 从者初始牵绊等级上限（即尚未做任何等级突破时可开放到的最高牵绊等级）
export const DEFAULT_BOND_INITIAL_CAP = 10;

// 个别从者的初始牵绊上限特例：游戏账号数据中的 friendshipExceedCount 记录的是「上限开放次数」，
// 对绝大多数从者而言是从 10 级起算，而玛修·基列莱特的上限由剧情从 5 级逐次开放，
// 因此她的开放等级上限须按 5 + exceedCount 计算，否则标记到 10 级会被误判为可继续升到 11 级。
export const BOND_INITIAL_CAP_OVERRIDES = {
    '800100': 5
};

// 牵绊礼装特性映射表
export const BOND_CE_TRAIT_MAP = {    'FSNServant': {name: 'Fate/stay night 从者', bonusRate: 0.1, cost: 9},
    'havingAnimalsCharacteristics': {name: '兽科从者', bonusRate: 0.2, cost: 12},
    'livingHuman': {name: '活在当下的人类', bonusRate: 0.2, cost: 12},
    'lawfulAndGood': {name: '秩序且善', bonusRate: 0.2, cost: 12},
    'casterClass': {name: '术阶', bonusRate: 0.2, cost: 12},
    'riderClass': {name: '骑阶', bonusRate: 0.2, cost: 12},
    'hasCostume': {name: '持有灵衣', bonusRate: 0.2, cost: 12},
    'lawfulAndFemale': {name: '秩序且女性', bonusRate: 0.2, cost: 12},
    'starOrEvil': {name: '星或恶', bonusRate: 0.2, cost: 12},
    'chaoticAndSevenKnights': {name: '混沌且七骑士', bonusRate: 0.2, cost: 12}
};

// 通用加成礼装配置
export const UNIVERSAL_BOND_CES = {
    'chaldea_lunchtime': {
        id: 'universal_chaldea_lunchtime',
        name: '迦勒底午餐时光',
        bonusRate: 0.1,  // 10% 加成
        cost: 12,
        maxCount: 1,  // 最多使用 1 张
        description: '所有从者无条件加成 10%'
    },
    'chaldea_teatime': {
        id: 'universal_chaldea_teatime',
        name: '迦勒底午茶时光',
        ownBonusRate: 0.05,  // 自己装备时 5% 加成
        supportBonusRate: 0.15,  // 助战装备时 15% 加成
        cost: 12,
        maxCount: 1,  // 最多使用 1 张
        description: '自己装备时所有从者 +5%，助战装备时所有从者 +15%'
    },
    'bond_5_ce': {
        id: 'universal_bond_5_ce',
        name: '牵绊 5% 通用加成礼装',
        bonusRate: 0.05,  // 5% 加成
        cost: 12,
        maxCount: 5,  // 最多使用 5 张（游戏里 5% 通用礼装一共就 5 张）
        description: '所有从者无条件加成 5%'
    },
    // 2.5% 通用礼装（狼的故事/迎向碧空/梦想衣橱），最多 3 张
    'universal_2_5': {
        id: 'universal_bond_2_5',
        name: '牵绊 2.5% 通用加成礼装',
        bonusRate: 0.025,
        cost: 12,
        maxCount: 3,
        description: '所有从者无条件加成 2.5%'
    },
    // 2% 通用礼装（英灵极点系列，国服已实装 21 张、Cost 9）：可重复获得；
    // 上限按模式取值——普通 6 张、戴冠战 12 张（6 槽 × 2），maxCount 存的是上限 12
    'bond_2_ce': {
        id: 'universal_bond_2_ce',
        name: '英灵极点',
        bonusRate: 0.02,
        cost: 9,
        maxCount: 12,
        description: '所有从者无条件加成 2%'
    },
    // 英灵肖像：固定值羁绊礼装，直接加羁绊点数而不是百分比（4★，Cost 5，最多只能获得 1 张）
    'hero_portrait': {
        id: 'universal_hero_portrait',
        name: '英灵肖像',
        directBonus: 50,  // 固定 +50 羁绊点
        cost: 5,
        maxCount: 1,
        description: '关卡通关时所有从者固定 +50 羁绊点'
    }
};

// 特性名称映射表 - 将英文特性名映射为中文名称
export const traitNameMap = {
    'rider': 'Rider',
    'caster': 'Caster',
    'assassin': 'Assassin',
    'berserker': 'Berserker',
    'shielder': 'Shielder',
    'ruler': 'Ruler',
    'avenger': 'Avenger',
    'moonCancer': 'MoonCancer',
    'alterEgo': 'AlterEgo',
    'foreigner': 'Foreigner',
    'pretender': 'Pretender',
    'beast': 'Beast',
    'servant': '从者',
    'genderMale': '男性',
    'genderFemale': '女性',
    'genderUnknown': '其他',
    'alignmentLawful': '秩序',
    'alignmentChaotic': '混沌',
    'alignmentNeutral': '中立',
    'alignmentGood': '善',
    'alignmentBalanced': '中庸',
    'alignmentEvil': '恶',
    'alignmentMadness': '狂',
    'alignmentSummer': '夏',
    'attributeSky': '天',
    'attributeEarth': '地',
    'attributeHuman': '人',
    'attributeStar': '星',
    'attributeBeast': '兽',
    'extra': 'EXTRA',
    'roman': '罗马',
    'dragon': '龙',
    'giant': '巨人',
    'superGiant': '超巨大',
    'threatToHumanity': '人类的威胁',
    'divine': '神性',
    'divineSpirit': '神灵',
    'humanoid': '人型',
    'greekMythologyMales': '希腊神话系男性',
    'childServant': '孩童从者',
    'summerModeServant': '夏日模式从者',
    'valkyrie': '瓦尔基里',
    'saberClassServant': 'Saber职阶从者',
    'skyOrEarthServant': '拥有天或地之力的从者',
    'arthur': '亚瑟',
    'associatedToTheArgo': '阿耳戈船相关人员',
    'brynhildsBeloved': '所爱之人',
    'bunnyServant': '兔女郎系从者',
    'canFlyInSpace': '能宇宙飞行的从者',
    'demonBeast': '魔兽',
    'demonic': '魔性',
    'demonicBeastServant': '魔兽型从者',
    'divineOrDemonOrUndead': '神性或恶魔或死灵',
    'dragonSlayer': '屠龙者',
    'existenceOutsideTheDomain': '领域外生命',
    'fae': '妖精',
    'feminineLookingServant': '女性长相的从者',
    'fairyTaleServant': '童话特性从者',
    'FSNServant': 'Fate/stay night从者',
    'genji': '源氏',
    'groupServant': '多人构成一骑的从者',
    'hasCostume': '持有灵衣',
    'hasGoddessMetamorphosis': '持有女神变生',
    'havingAnimalsCharacteristics': '兽科从者',
    'hominidaeServant': '人科从者',
    'immuneToPigify': '猪化无效',
    'king': '王',
    'knightsOfTheRound': '圆桌骑士',
    'lamia': '蛇',
    'levitating': '浮游着的',
    'livingHuman': '活在当下的人类',
    'mechanical': '机械',
    'moon': '月',
    'nobunaga': '信长',
    'notBasedOnServant': '非从者',
    'riding': '骑乘',
    'ryozanpaku': '梁山泊',
    'illya': '伊莉雅',
    'oni': '鬼',
    'saberface': '阿尔托莉雅脸',
    'sakuraSeries': '樱系列系',
    'shuten': '酒吞童子',
    'servantsWithSkyAttribute': '拥有天之力的从者',
    'shinsengumiServant': '新选组从者',
    'skyOrEarthExceptPseudoAndDemiServant': '天地从者(拟似从者和亚从者除外)',
    'standardClassServant': '七骑士从者',
    'weakToEnumaElish': '被EA特攻',
    'wildbeast': '猛兽',
    'yuMeiren': '虞美人'
};

// 同一人物的不同版本不能同时进己方队伍（游戏限制）。目前只有岸波白野（男/女）。
// 游戏数据里没有对应字段（两人只是共用同一套技能），所以在这里维护。
export const SERVANT_EXCLUSIVE_GROUPS = [
    {name: '岸波白野', ids: ['2300700', '2300800']}
];
