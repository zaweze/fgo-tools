# 优化器性能记录

> 关联文档：[计算器设计文档](calculator-design.md)、[TODO](TODO.md)。

## 当前基线

环境：4 核测试机、Node `test/bench-optimizer.mjs`；`calcMs` 含准备/批次调度，存在波动。默认目标已是 `exactT`，`objective:'unweighted'` 为 k-best 回退。

| 场景 | 默认 exactT | k-best 回退 |
|---|---:|---:|
| 普通（单分片） | 0.34–0.41s | 0.16–0.23s |
| 戴冠（单分片） | 0.31–0.38s | 0.09–0.10s |
| 柱子战（单分片） | 约 14.7–17.4s（移除静态预筛后；此前约 9–12s） | 待重新测量（此前约 4.0–4.4s） |
| 柱子战 batched 2 Worker | 待重新测量（此前约 11.3s） | — |
| 柱子战 batched 4 Worker | 待重新测量（此前约 18–20s，存在争用退化） | — |

复现命令：

```text
node test/bench-optimizer.mjs --mode normal --objective exactT
node test/bench-optimizer.mjs --mode pillar --objective unweighted
node test/bench-optimizer.mjs --mode pillar --batched --batchsize 512 --workers 2 --objective exactT
```

## 已实施优化

- **上界剪枝 + 种子阈值**：准备阶段/上下文级乐观上界；低于当前 top5 阈值才剪，等于保留。上界覆盖位次倍率、`direct`、15 绊辐射、活动加成、柱子战玛修 +20% 与 floor 误差。
- **DP 可达 Cost 位图**：每状态行维护 31 位/字位图，只遍历可达 Cost；`costBitmap:false` 保留稠密对照路径，测试断言两者一致。
- **固定开销优化**：预存特性下标、复用速率向量/前缀缓冲/CE 元数据；交叉剪枝使用 CE 元数据缓存。
- **容量感知 15 绊辐射上界**：provider 占位会减少收益位，上界按 `q` 枚举容量；修复了取消「只选可升级」柱子战超过 60 秒的问题（历史：单分片 11.9s、4 分片约 7.7s）。
- **共享全局 top5 阈值 + 自适应分片**：页面合并批次 top5，把全局第 5 名作为后续批次的下发阈值；小任务 1 个 Worker，大任务按工作量自适应。批次编码按连续组合切分，并支持全局排序后的上界下发。
- **Cost 桶缓存**：已实现但默认关闭；默认数据命中率仅 4.9%–8.8%，实测净收益为负。`bucketCache:true` 可开启。
- **精确前后排 DP（exactT，默认）**：状态增加 `frontUsed`，按 `supportPos` 分别 DP；前排增量按真实双层 floor/direct 计算，必选/provider 槽锁作为常数项。可达前排只遍历 `frontUsed <= 必选前排数 + 已选收益位`；精确模式跳过未加权前缀。
- **Worker 数控制**：exactT 状态表较大，页面在 exactT 模式下最多使用 2 个 DP Worker；柱子战实测 4 Worker 明显更慢。
- **跨计算 Worker 池**：页面最多保留 2 个同版本 Worker 复用，避免每次计算新建 Worker 触发模块重新解析与 V8 JIT 重新编译造成的偶发长耗时；连续 12 次普通模式浏览器实测 `__lastCalcMs` 约 225–456ms，未再出现 7–8s 抖动。
- **DP 热循环拆分**：将单行状态转移提取为 `evolveRow`，消除巨型闭包在冷 Worker 首次计算时的反复 OSR 反优化；详见下文「普通模式首次计算卡顿（V8 OSR 反优化，已修复）」。

## 普通模式首次计算卡顿（V8 OSR 反优化，已修复）

**现象**：刷新页面或新建 Worker 后首次在普通模式点击计算时，若候选池包含 15 绊 provider（如 `ownedUpgradableOr15`）且礼装组合较多，可能持续数十秒不出结果；此时切到戴冠战算一次再切回普通模式，普通模式就很快完成。热 Worker 复算同一配置约 0.6s，说明不是数据规模导致。

**定位**：

- 全新 Chrome profile 实测，普通模式首次计算曾持续 34–60s+。
- 在带 15 绊 provider 的账号场景下，用 V8 `--trace-opt --trace-deopt` 跑普通模式基准，`runDPOptimize` 单次计算触发 **145,461 次** `exit from OSR'd inner loop`。
- 根因是 `runDPOptimize` 巨型闭包（字节码约 2.1 万字节）中的可达 Cost 内层循环依赖 V8 OSR；循环每次退出/重新进入都会触发反优化和再次优化，冷 Worker 首次计算因此异常慢。热 Worker 复用优化后的代码后恢复正常，所以此前 Worker 池修复能掩盖问题、刷新页面后又复发。

**修复**：在 `public/optimal-bond-worker.js` 中将单行 DP 转移（Cost 循环、take 与 rank 插入）提取为辅助函数 `evolveRow`，让热循环由小函数执行并正常进入 JIT，避免巨型函数反复 OSR 优化/反优化。

**效果**（同一普通模式 provider 场景）：

- `runDPOptimize` deopt：145,461 → 1,127；`evolveRow` 仅 1 次。
- Node 基准 `calcMs`：冷算 25,014ms → 3,871ms；热算约 10.5s → 587ms；`topScores` 保持不变。
- 两个全新 Chrome profile 普通模式首次计算：34–60s+ → **1,066ms / 1,431ms**，页面正常返回 top5。
- 全量测试 208 项通过。

> 说明：上述基准额外启用了带 15 绊 provider 的候选筛选并关闭 `FSNServant` 特性礼装，以复现该账号场景；与上文默认基准场景（无 15 绊 provider）不同。

## 正确性与验证

- 全量 `node --test "test/**/*.test.mjs"`：**208 项通过**。
- 小规模随机 120 组配置与独立暴力枚举 `T` 一致，覆盖 `baseBond=1/10/100/999/1000/4748`、肖像 `direct`、15 绊辐射、位次倍率、位图/稠密路径。
- 默认数据普通/戴冠/柱子战 top5 与 k-best 版本一致；浏览器普通模式验证 `__scoreMismatch` 为空。
- 必选从者、必选/provider 槽锁场景已覆盖；页面槽位锁定会进入 `requiredServantIds`。
- 当前限制：纯 API 传入且未设为必选的可选从者槽锁、以及 CE 锁，不在 exactT 的 Worker 内层 DP 状态内；活动全队型 provider 当前 CN/JP 数据中只有玛修（CN 35 / JP 39 个活动 +5%）。
- 柱子战静态桶预筛已移除：移除前单分片基准 `calcMs` 约 9.16–11.75s、Top1 为 11922；移除后约 14.72–17.37s、Top1 提升到 12090。耗时约增加 50–60%，但不再因预筛丢失最优解。

## 混合方案评估（已否决）

为验证「k-best 先筛、只补算部分 exactT」：

1. **按上下文上界过滤**：普通 107/107、柱子战 23,197/30,542 个已评估上下文仍高于最终阈值；Stage1 已完整跑过，补算集合没有缩小，总成本反而更高。
2. **top-K 未加权 S 间隙证书**：宽松 T 上界下，普通 `relevant` 上下文证书通过 0/107；柱子战通过 11,662/23,197，仍有 11,535 个需 exactT；加上 k-best 首遍无净收益。K=4 也未能解决普通模式的近似平局。

结论：保留 **exactT 默认**；k-best 仅作为 `objective:'unweighted'` 性能回退，不声称正确性保证。

## 剩余性能项

- 暂无须处理的性能待办；上界剪枝、位图、共享阈值已覆盖主要瓶颈。
- 进一步降低 exactT 成本的方向是逐状态上界/分支定界，而不是完整 k-best 首遍加补算；需先验证普通/柱战收益。
- 其他候选（礼装流式枚举、Cost 前缀、效果等价类、上下文 DP 缓存）目前必要性低；Cost 桶缓存维持默认关闭。
