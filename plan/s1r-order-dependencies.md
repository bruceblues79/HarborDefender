# S1R 顺序依赖清单（枚举 + 改造/保留判定）

> 生成基线：`9e10881`（S1 交付态）+ S1R 工作树改动。文件内行号均为**当前工作树**行号；`HEAD:xx` 指 S1R 改造前（`9e10881`）行号。
> 配套代码：`src/game-rng.ts`（玩法 RNG 派生流）、`src/entity-order.ts`（`byEntityIndex` / `collectSortedEntities`）。

## 0. 结论摘要

| 类别 | 9e10881 实测 | S1R 后实测 | 处置 |
|---|---|---|---|
| `Math.random` 出现次数（grep 行数） | 56 | 46 | 玩法 15 处调用全部脱离；表现 37 处保留；夹具 4 行保留；注释新增/保留 5 行 |
| 玩法层 `Math.random()` 调用 | 15 | **0** | 全部改为 `nextGameRandom(entity)` 实体派生流 |
| `for (const … of this.queries.…)` 查询遍历 | 145 | 120 | 22 处改 `collectSortedEntities` + 3 处改「收集后排序取下标」+ 120 处保留（逐项见 §3.3） |
| `collectSortedEntities(` 调用点 | 0 | 22 | §3.1 |
| `.entities` 引用总行数 | — | 174 | 分区对账见 §3.4（120 直接遍历 + 22 排序调用 + 9 size + 16 夹具 + 4 音频普通数组 + 3 池辅助传参 = 174） |

顺序依赖根因有两层，本清单两层都覆盖：

1. **全局 RNG 流顺序依赖**：玩法与表现共用 `Math.random`，且玩法取值依赖调用顺序 → 任何新增/删除 `Math.random()` 调用都会让整场战斗漂移。⇒ 玩法改实体派生流（§2）。
2. **查询集合遍历顺序依赖**：elics `Query.entities` 是 `Set`，`addComponent/removeComponent` 会改变集合的迭代顺序；「取第一个 / 取第 N 个 / 共享资源按序分配 / 浮点累加 / 相互读位置」都会漂移。⇒ 影响玩法可观测状态的遍历改为按 `entity.index` 稳定排序（§3）。

## 1. 完整性的枚举方法（可复现）

在仓库根目录执行（Git Bash / PowerShell 均可）：

```bash
# A. 全部 Math.random
grep -rn "Math\.random" src --include="*.ts"
# B. 全部 this.queries.<x>.entities 的直接 for-of 遍历
grep -rnE "for \(const .* of this\.queries\." src --include="*.ts"
# C. 全部 collectSortedEntities 改造点
grep -rn "collectSortedEntities(" src --include="*.ts" | grep -v "export function"
# D. 全部 .entities 引用（穷举查询集合被触碰的每一行，用于证明 B/C 之外没有遗漏形式）
grep -rn "\.entities" src --include="*.ts"
```

对账结果（脚本 `plan/baseline/` 外的临时统计，2026-12-23 实测）：

- A = **46** 行（§2 逐行归类）。
- B = **120** 行（§3.3 逐行归类，无一行缺省）。
- C = **22** 行（§3.1 逐行归类）。
- D = **174** 行，分区：
  - B 的直接 `for-of this.queries`：120
  - C 的 `collectSortedEntities` 参数行：22
  - `.entities.size` 存在性/计数判断：9 行（全部与顺序无关，逐行见 §3.4）
  - `dev-fixture.ts` 夹具遍历/展开：16 行（§3.4）
  - `audio-system.ts` 普通数组 `slot.entities`（非查询，音频实例槽）：4 行
  - 池辅助传参（`freeMuzzleFlashes.entities` → `spawnMuzzleFlash`）：3 行（src/cannon-fire-system.ts:169; src/gun-cycle-system.ts:282; src/pirate-fire-system.ts:255，纯表现池，见 §3.4）

> 说明：`grep` 的 B 模式要求 `for (const … of this.queries.` 在同一行，因此**多行写法的 `collectSortedEntities` 调用**由 C 覆盖；`D` 用来证明没有第三种写法（如 `Array.from` / `[...queries.x.entities]` / `.forEach`）在玩法层漏网——实测 `[...this.coresQuery.entities]` 仅存在于 `dev-fixture.ts` 输出层。

另有 55 处 `queries.<x>.subscribe("qualify"/"disqualify", cb)` 回调（`grep -rnE "queries\.[A-Za-z0-9_]+\.subscribe\(" src --include="*.ts"` = 55；全项目 `.subscribe(` 共 56 行，另一行是 `xr-button.ts` 的 `visibilityState.subscribe`，与查询无关）：它们不是集合迭代，而是 elics 在实体进入/离开查询时逐事件触发；单个实体加组件只会为自己的 qualify/disqualify 触发自己的回调，不会重排其他实体。本清单把它们列在 §3.5 并用 grep 证明没有遗漏的「事件顺序依赖」。

## 2. `Math.random` 全量清单

### 2.1 玩法 RNG（9e10881 的 15 处调用 → S1R 全部改造）

全部改为 `nextGameRandom(entity)`：状态存 `GameRng{state:Int32, seedVersion:Int32}` 组件，按 `(rootSeed, entity.index, entity.generation)` 派生独立 mulberry32 流（见 `src/game-rng.ts`；实体 `dispose()` 时组件随之消失，新实体用新 generation 得新流）。

| # | 9e10881 行 | 当前行 | 文件 | 调用语义 | 绑定实体流 |
|---|---|---|---|---|---|
| 1 | 128 | 136 | `src/cannon-fire-system.ts` | rollInterval(cannon) 初始/续期冷却抖动 | cannon 实体流 |
| 2 | 157 | 169 | `src/pirate-fire-system.ts` | acquireTarget(ship) 选守方核心 | ship 实体流 |
| 3 | 264 | 269 | `src/pirate-fire-system.ts` | rollInterval(ship) 开火冷却抖动 | ship 实体流 |
| 4 | 283 | 295 | `src/gun-cycle-system.ts` | rollJitter(gun) 开火冷却抖动 | gun（炮塔子实体）流 |
| 5 | 345 | 356 | `src/laser-cycle-system.ts` | rollJitter(laser) 开火冷却抖动 | laser（激光子实体）流 |
| 6 | 68 | 79 | `src/free-lock-target-system.ts` | rollTarget(gun) 选守方核心 | gun 实体流 |
| 7 | 148 | 159 | `src/chief-death-light-system.ts` | fireBolt(chief) 选守方核心 | chief 实体流 |
| 8 | 185 | 189 | `src/chief-death-light-system.ts` | beginSweep(chief) 决定扫射方向 leftFirst | chief 实体流 |
| 9 | 435 | 453 | `src/level-wave-system.ts` | rollSpawnX 出怪横向 x | director 实体流 |
| 10 | 440 | 458 | `src/level-wave-system.ts` | rollStopX 停泊位横向 x | director 实体流 |
| 11 | 479 | 498 | `src/level-wave-system.ts` | rollZ 停泊 z 坐标 | director 实体流 |
| 12 | 765 | 790 | `src/level-wave-system.ts` | boss 炮塔初始冷却 stagger | 炮塔 part（子实体）流 |
| 13 | 799 | 825 | `src/level-wave-system.ts` | boss 激光初始冷却 stagger | 激光 part（子实体）流 |
| 14 | 73 | 78 | `src/endless-planner-system.ts` | composeWave 抽 boss 原型 | director 实体流 |
| 15 | 103 | 108 | `src/endless-planner-system.ts` | composeWave 抽可负担单位 | director 实体流 |

当前 `nextGameRandom(` 调用点共 15 处（即上表「当前行」），另有 1 处定义在 `src/game-rng.ts`；`grep -rn "nextGameRandom(" src --include="*.ts" | grep -v "export function"` = 15 行，与上表逐行对应。

绑定流创建点（`addComponent(GameRng)` 显式装配 + 惰性兜底）：

| 文件:行 | 实体 |
|---|---|
| `src/battle-setup.ts:195` | `unitEntity.addComponent(GameRng);` |
| `src/boss-chief-system.ts:160` | `entity.addComponent(GameRng);` |
| `src/game-rng.ts:135` | `if (!entity.hasComponent(GameRng)) entity.addComponent(GameRng);` |
| `src/level-wave-system.ts:221` | `director.addComponent(GameRng);` |
| `src/level-wave-system.ts:623` | `entity.addComponent(GameRng);` |
| `src/level-wave-system.ts:769` | `part.addComponent(GameRng);` |

> 注：`src/game-rng.ts:135` 是 `nextGameRandom` 的惰性 `addComponent` 兜底；其余 5 处为显式装配（守方炮台、boss 头、director、攻击者、boss 炮塔/激光 part）。

### 2.2 表现层 RNG（37 处调用，保持不动）

| 文件 | 行号（当前） | 处数 | 用途 | 类别 | 保留理由 |
|---|---|---|---|---|---|
| `src/audio-engine.ts` | 58, 644 | 2 | 程序化音频噪声采样（白噪声缓冲/白噪调制） | RNG-表现 | 只决定粒子/噪声视觉样本，不写任何玩法组件字段；玩法 RNG 脱离全局流后，这些调用无论增加多少次，都不再影响玩法状态与基线 sha256（S1R-3 实证） |
| `src/audio-music.ts` | 340 | 1 | 程序化音频噪声采样（白噪声缓冲） | RNG-表现 | 只决定粒子/噪声视觉样本，不写任何玩法组件字段；玩法 RNG 脱离全局流后，这些调用无论增加多少次，都不再影响玩法状态与基线 sha256（S1R-3 实证） |
| `src/chief-death-light-fx-system.ts` | 300, 301 | 2 | 死光闪电折线抖动 | RNG-表现 | 只决定粒子/噪声视觉样本，不写任何玩法组件字段；玩法 RNG 脱离全局流后，这些调用无论增加多少次，都不再影响玩法状态与基线 sha256（S1R-3 实证） |
| `src/die-burst-system.ts` | 137, 140, 144, 149, 154, 158, 165, 166, 167, 169, 177 | 11 | 死亡碎片粒子初始速度/旋转/尺寸/偏移/颜色 | RNG-表现 | 只决定粒子/噪声视觉样本，不写任何玩法组件字段；玩法 RNG 脱离全局流后，这些调用无论增加多少次，都不再影响玩法状态与基线 sha256（S1R-3 实证） |
| `src/laser-fx-system.ts` | 235, 236, 241, 242, 243 | 5 | 激光粒子球面分布/半径/相位/混色 | RNG-表现 | 只决定粒子/噪声视觉样本，不写任何玩法组件字段；玩法 RNG 脱离全局流后，这些调用无论增加多少次，都不再影响玩法状态与基线 sha256（S1R-3 实证） |
| `src/spark-burst-system.ts` | 124, 127, 128, 130, 135, 138, 140, 141, 142 | 9 | 命中火花粒子初始方向/速度/寿命/尺寸/偏移 | RNG-表现 | 只决定粒子/噪声视觉样本，不写任何玩法组件字段；玩法 RNG 脱离全局流后，这些调用无论增加多少次，都不再影响玩法状态与基线 sha256（S1R-3 实证） |
| `src/wreck-fire-system.ts` | 108, 126, 129, 133, 134, 135, 136 | 7 | 残骸火焰粒子寿命/尺寸/上升速度/相位/偏移 | RNG-表现 | 只决定粒子/噪声视觉样本，不写任何玩法组件字段；玩法 RNG 脱离全局流后，这些调用无论增加多少次，都不再影响玩法状态与基线 sha256（S1R-3 实证） |

表现层调用合计 **37** 处。

### 2.3 夹具层（4 行，保留）

| 文件:行 | 内容 | 类别 | 处置 |
|---|---|---|---|
| `src/dev-fixture.ts:392` | * - presentation/legacy: `Math.random` is replaced with a seeded generator | 夹具（测试替身） | 保留：`seed()`/`unseed()` 对全局 `Math.random` 的保存/替换/恢复，服务表现层可复现与旧夹具兼容；玩法 RNG 已由 `setGameplaySeed()` / `randomizeGameplaySeed()` 独立接管 |
| `src/dev-fixture.ts:398` | this.originalRandom = Math.random; | 夹具（测试替身） | 保留：`seed()`/`unseed()` 对全局 `Math.random` 的保存/替换/恢复，服务表现层可复现与旧夹具兼容；玩法 RNG 已由 `setGameplaySeed()` / `randomizeGameplaySeed()` 独立接管 |
| `src/dev-fixture.ts:402` | Math.random = mulberry32(this.seedValue); | 夹具（测试替身） | 保留：`seed()`/`unseed()` 对全局 `Math.random` 的保存/替换/恢复，服务表现层可复现与旧夹具兼容；玩法 RNG 已由 `setGameplaySeed()` / `randomizeGameplaySeed()` 独立接管 |
| `src/dev-fixture.ts:407` | if (this.originalRandom) Math.random = this.originalRandom; | 夹具（测试替身） | 保留：`seed()`/`unseed()` 对全局 `Math.random` 的保存/替换/恢复，服务表现层可复现与旧夹具兼容；玩法 RNG 已由 `setGameplaySeed()` / `randomizeGameplaySeed()` 独立接管 |

### 2.4 注释（5 行，非调用）

| 文件:行 | 说明 |
|---|---|
| `src/components.ts:366` | * in the global `Math.random` stream shared with presentation. The state is |
| `src/game-rng.ts:13` | * presentation RNG (global `Math.random`). |
| `src/game-rng.ts:15` | * Why this exists: gameplay used to draw from the same global `Math.random` |
| `src/game-rng.ts:36` | *   fixture overrides it for deterministic replays. No `Math.random` is ever |
| `src/game-rng.ts:60` | // Non-browser fallback (never Math.random): time-derived entropy. |

### 2.5 数量对账（与任务书口径的差异）

| 口径 | 任务书 | 9e10881 实测 | 说明 |
|---|---|---|---|
| `Math.random` 总出现 | 52 | **56 行**（52 行调用 + 4 行夹具） | 实测 grep 56 行；`52` = 调用行数，与任务书「52 处」一致（任务书未计夹具 4 行） |
| 玩法层调用 | 16 | **15 处** | grep + 逐行分类见 §2.1；8 个玩法文件 15 个 `Math.random()` 调用，无第 16 处；任务书的 16 应该是把某一处表现层调用（如 `chief-death-light-fx` 的 2 处之一）或夹具行归入了玩法 |
| 表现层调用 | 36 | **37 处** | 7 个表现文件 37 个调用（2+1+2+11+5+9+7）；与上一条互为镜像（15+37=52） |
| S1R 后 `Math.random` 总出现 | — | **46 行** | 37 表现调用 + 4 夹具 + 5 注释；玩法层调用 **0** |

## 3. 查询遍历全量清单

### 3.1 改造点 A：`collectSortedEntities`（22 处，按 `entity.index` 升序）

`collectSortedEntities(source, buffer)`：把 `source`（Set/Iterable）收集进复用数组 `buffer`，`buffer.sort((a,b)=>a.index-b.index)` 后返回。等价于「先排序再按原逻辑遍历」。

| # | 当前 文件:行 | 被遍历 query | 类别 | 是否影响基线可观测字段 | 改造方式与理由 | 9e10881 原位置 |
|---|---|---|---|---|---|---|
| 1 | `src/cannon-fire-system.ts:117` | `cannons` | 遍历-取第N个（共享池分配顺序） | 是（shellIndex / 开火顺序） | 按 entity.index 升序逐炮 tick；开火顺序决定谁先拿到空闲壳 | `HEAD:cannon-fire-system.ts:112` |
| 2 | `src/cannon-fire-system.ts:192` | `freeShells` | 遍历-取第一个 | 是（shellIndex） | firstFreeShell：空闲壳按 entity.index 升序，第一个未被 claimed 的 | `HEAD:cannon-fire-system.ts:184` |
| 3 | `src/chief-death-light-system.ts:89` | `chiefs` | 遍历-逐实体独立（保守排序） | 否（当前仅 1 个 chief） | 逐 chief 驱动死光状态机，统一按 entity.index 排序 | `HEAD:chief-death-light-system.ts:84` |
| 4 | `src/chief-death-light-system.ts:302` | `cores` | 遍历-逐实体写（保守排序） | 否（每核心独立扣血） | 扫射命中核心按 entity.index 排序；扣血/归因逐核心独立，统一顺序使表现池与事件序列稳定 | `HEAD:chief-death-light-system.ts:299` |
| 5 | `src/endless-planner-system.ts:128` | `cores` | 遍历-聚合（浮点累加） | 是（浮点加法非结合 → capacity 尾数差 → 可负担列表差） | estimateCapacity：cores 按 entity.index 排序后累加 capacity | `HEAD:endless-planner-system.ts:123` |
| 6 | `src/free-lock-target-system.ts:46` | `guns` | 遍历-逐实体（保守排序） | 否（各 gun 独立流） | 逐 gun 校验/重掷目标；排序保证任何未来共享状态也不随 Set 顺序变 | `HEAD:free-lock-target-system.ts:41` |
| 7 | `src/gun-cycle-system.ts:83` | `guns` | 遍历-取第N个（共享池分配顺序） | 是（shellIndex / 开火顺序） | 逐炮塔 tick；fire() 从共享壳/石池取实体，顺序决定分配 | `HEAD:gun-cycle-system.ts:77` |
| 8 | `src/gun-cycle-system.ts:232` | `freeStones` | 遍历-取第一个 | 是（shellIndex） | firstFreeStone：空闲石按 entity.index 升序取第一个未 claimed | `HEAD:gun-cycle-system.ts:224` |
| 9 | `src/gun-cycle-system.ts:306` | `freeShells` | 遍历-取第一个 | 是（shellIndex） | firstFreeShell：空闲壳按 entity.index 升序取第一个未 claimed | `HEAD:gun-cycle-system.ts:295` |
| 10 | `src/laser-cycle-system.ts:90` | `lasers` | 遍历-逐实体（保守排序） | 是（共享冷却/发射顺序） | 逐激光 tick；发射与伤害同帧次序统一 | `HEAD:laser-cycle-system.ts:85` |
| 11 | `src/laser-cycle-system.ts:319` | `cores` | 遍历-逐实体写（保守排序） | 否（每核心独立扣血；表现池次序稳定） | applyBeamDamage：核心按 entity.index 排序处理，扣血与 stampDamageAttribution 逐核心独立 | `HEAD:laser-cycle-system.ts:311` |
| 12 | `src/level-wave-system.ts:353` | `chiefs` | 遍历-销毁顺序 | 是（dispose 顺序 → 实体复用/事件顺序） | disposeAttackers：chiefs 按 entity.index 排序销毁 | `HEAD:level-wave-system.ts:344` |
| 13 | `src/level-wave-system.ts:359` | `bossTurrets` | 遍历-销毁顺序 | 是（dispose 顺序） | disposeAttackers：bossTurrets 按 entity.index 排序销毁 | `HEAD:level-wave-system.ts:347` |
| 14 | `src/level-wave-system.ts:365` | `attackers` | 遍历-销毁顺序 | 是（dispose 顺序） | disposeAttackers：attackers 按 entity.index 排序销毁 | `HEAD:level-wave-system.ts:350` |
| 15 | `src/pirate-fire-system.ts:117` | `ships` | 遍历-取第N个（共享池分配顺序） | 是（shellIndex / 开火顺序） | 逐船 tick；开火从共享壳/石池取实体并消耗自身流 | `HEAD:pirate-fire-system.ts:110` |
| 16 | `src/pirate-fire-system.ts:275` | `freeShells` | 遍历-取第一个 | 是（shellIndex） | firstFreeShell：按 entity.index 升序取第一个未 claimed | `HEAD:pirate-fire-system.ts:270` |
| 17 | `src/pirate-fire-system.ts:290` | `freeStones` | 遍历-取第一个 | 是（shellIndex） | firstFreeStone：按 entity.index 升序取第一个未 claimed | `HEAD:pirate-fire-system.ts:282` |
| 18 | `src/repair-system.ts:68` | `repairing` | 遍历-取第N个（共享钱包消耗顺序） | 潜在（仅修复交互路径；基线未触发） | repairing 按 entity.index 升序消耗钱包；钱不够时谁先被修、谁被摘 Repairing 不再取决于 Set 顺序 | `HEAD:repair-system.ts:65` |
| 19 | `src/shell-hit-system.ts:189` | `cores` | 遍历-取第N个（命中归属/结算顺序） | 是（hitCores/hitDamages 顺序 → 击杀与奖励顺序） | 核心按 entity.index 升序快照，命中判定按此序推进 | `HEAD:shell-hit-system.ts:182` |
| 20 | `src/shell-hit-system.ts:193` | `shells` | 遍历-取第N个（结算顺序） | 是（命中处理与死亡结算顺序） | 壳按 entity.index 升序处理 | `HEAD:shell-hit-system.ts:195` |
| 21 | `src/shell-hit-system.ts:306` | `cores` | 遍历-取第N个（死亡快照顺序） | 是（kill() 顺序） | 死亡清扫：核心按 entity.index 升序快照后 kill | `HEAD:shell-hit-system.ts:292` |
| 22 | `src/ship-movement-system.ts:53` | `movers` | 遍历-取第N个（相互读位置） | 是（避让判定读到前序 mover 已更新的位置） | movers 按 entity.index 升序推进 | `HEAD:ship-movement-system.ts:49` |

### 3.2 改造点 B：收集后排序再取下标（3 处，从「两遍遍历 + 第 N 个」改为「一遍收集 + 排序 + 下标」）

这三处原来都是 `Math.random() * defenderCount` 选第 N 个守方核心；S1R 改为 `nextGameRandom(owner)` 选下标，因此候选数组的顺序**必须**与 Set 顺序无关。

| 文件:行（当前） | 所有者实体（随机流） | 改造 | 9e10881 原位置 |
|---|---|---|---|
| `src/free-lock-target-system.ts:73` | gun | 收集 defender cores → `byEntityIndex` 排序 → `pick = floor(nextGameRandom(gun) * n)` | `free-lock-target-system.ts:64,69`（两遍遍历） |
| `src/pirate-fire-system.ts:163` | ship | 同上（`nextGameRandom(ship)`） | `pirate-fire-system.ts:153,158`（两遍遍历） |
| `src/chief-death-light-system.ts:153` | chief | 同上（`nextGameRandom(chief)`）；原「第二遍遍历找到就 return」的循环一并删除 | `chief-death-light-system.ts:149,151`（两遍遍历） |

### 3.3 保留的 `for (const … of this.queries.…)`（120 处，逐行）

判定标准：「是否影响基线可观测字段」= 该遍历是否可能改变基线 JSON 里的 `events / summary / finalState / stateSequence` 字段。判「否」的每一行都在「保留理由」给出顺序无关的论证（逐实体独立 / 可交换聚合 / 存在性布尔 / 唯一实体 / 纯表现）。

| # | 文件:行（当前） | 遍历的 query | 类别 | 是否影响基线可观测字段 | 保留理由 / 改造方式 |
|---|---|---|---|---|---|
| 1 | `src/audio-system.ts:561` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 2 | `src/audio-system.ts:586` | `units` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 3 | `src/audio-system.ts:593` | `lasers` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 4 | `src/audio-system.ts:604` | `deathLights` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 5 | `src/audio-system.ts:631` | `units` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 6 | `src/ballistic-system.ts:42` | `flying` | 遍历-逐实体独立 | 否 | 保留：每发弹丸只更新自身 BallisticFlight 与位置；landed 仅用于推进后按序生成水花（纯表现池） |
| 7 | `src/ballistic-system.ts:89` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 8 | `src/billboard-system.ts:27` | `billboards` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 9 | `src/boss-chief-system.ts:87` | `pending` | 遍历-逐实体独立（当前至多 1 个） | 否（潜在仅多 boss） | 保留：逐 boss 扣自身 ChiefPending.timer 并在到点 mount；当前玩法同时至多 1 个 pending（单 boss 船体） |
| 10 | `src/boss-chief-system.ts:112` | `bosses` | 遍历-取第一个（类型过滤） | 否（boss 唯一） | 保留：全图仅 1 艘 boss 船体（unitType 过滤后唯一），命中即 return |
| 11 | `src/boss-chief-system.ts:196` | `rising` | 遍历-逐实体独立 | 否 | 保留：逐 chief 写自身 ChiefRise/位置 |
| 12 | `src/boss-chief-system.ts:253` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 13 | `src/boss-chief-system.ts:263` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 14 | `src/boss-chief-system.ts:271` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 15 | `src/boss-vengeance-system.ts:52` | `guns` | 遍历-逐实体独立（同值写） | 否 | 保留：把同一个 damageMul 写给每门炮，写入值不依赖顺序或实体本身 |
| 16 | `src/boss-vengeance-system.ts:59` | `lasers` | 遍历-逐实体独立（同值写） | 否 | 保留：把同一个 cooldownSec 写给每门激光 |
| 17 | `src/boss-vengeance-system.ts:71` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 18 | `src/boss-vengeance-system.ts:81` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 19 | `src/boss-vengeance-system.ts:89` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 20 | `src/build-panel-system.ts:187` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 21 | `src/camera-orbit-system.ts:333` | `cannons` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 22 | `src/camera-orbit-system.ts:341` | `blockers` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 23 | `src/cannon-aim-system.ts:130` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 24 | `src/cannon-aim-system.ts:138` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 25 | `src/cannon-aim-system.ts:148` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 26 | `src/cannon-aim-system.ts:171` | `cannons` | 遍历-纯表现/输入 | 否（瞄准表现 + 指针输入） | 保留：默认分支——逐炮把自身 yawDeg/pitchDeg 写回自身 object3D 旋转（逐炮独立）；hovered/pressed 为鼠标/XR 指针拾取（同一时刻至多一个候选）；基线无指针输入 |
| 27 | `src/cannon-aim-system.ts:290` | `hovered` | 遍历-纯表现/输入 | 否（瞄准表现 + 指针输入） | 保留：默认分支——逐炮把自身 yawDeg/pitchDeg 写回自身 object3D 旋转（逐炮独立）；hovered/pressed 为鼠标/XR 指针拾取（同一时刻至多一个候选）；基线无指针输入 |
| 28 | `src/cannon-aim-system.ts:297` | `pressed` | 遍历-纯表现/输入 | 否（瞄准表现 + 指针输入） | 保留：默认分支——逐炮把自身 yawDeg/pitchDeg 写回自身 object3D 旋转（逐炮独立）；hovered/pressed 为鼠标/XR 指针拾取（同一时刻至多一个候选）；基线无指针输入 |
| 29 | `src/cannon-aim-system.ts:302` | `cannons` | 遍历-纯表现/输入 | 否（瞄准表现 + 指针输入） | 保留：默认分支——逐炮把自身 yawDeg/pitchDeg 写回自身 object3D 旋转（逐炮独立）；hovered/pressed 为鼠标/XR 指针拾取（同一时刻至多一个候选）；基线无指针输入 |
| 30 | `src/cannon-fire-system.ts:206` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 31 | `src/cannon-fire-system.ts:216` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 32 | `src/cannon-fire-system.ts:224` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 33 | `src/cannon-fire-system.ts:237` | `airborne` | 遍历-逐实体独立（回收） | 否（复跑/重置路径） | 保留：把 airborne 壳逐条回收（移除 BallisticFlight/ShellFaction、隐藏对象），每条 shell 互不依赖；回收顺序不写共享计数，选壳顺序已由 firstFreeShell 排序消除 |
| 34 | `src/cannon-recoil-system.ts:58` | `recoils` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 35 | `src/chief-death-light-fx-system.ts:234` | `chiefs` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 36 | `src/chief-death-light-fx-system.ts:406` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 37 | `src/chief-death-light-fx-system.ts:414` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 38 | `src/chief-death-light-system.ts:153` | `cores` | 遍历-收集后排序（§3.2） | 否（顺序已无关） | 保留收集循环：收集 defender 候选后 byEntityIndex 排序，pick = floor(nextGameRandom(chief)*n) → 与收集顺序无关 |
| 39 | `src/chief-death-light-system.ts:351` | `freeFlashes` | 纯表现（池分配） | 否 | 保留：仅从空闲命中闪光池取一个实体 |
| 40 | `src/chief-death-light-system.ts:372` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 41 | `src/chief-death-light-system.ts:382` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 42 | `src/chief-death-light-system.ts:390` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 43 | `src/defense-pad-input-system.ts:57` | `pads` | 输入/UI（逐 pad 独立） | 否（交互输入） | 保留：逐建造台独立处理悬停/按下；基线无交互输入 |
| 44 | `src/defense-pad-input-system.ts:74` | `directors` | 输入/UI（逐 pad 独立） | 否（交互输入） | 保留：逐建造台独立处理悬停/按下；基线无交互输入 |
| 45 | `src/die-burst-system.ts:214` | `bursts` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 46 | `src/die-burst-system.ts:309` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 47 | `src/die-burst-system.ts:318` | `bursts` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 48 | `src/free-lock-target-system.ts:58` | `cores` | 遍历-存在性/查找 | 否（布尔/查找结果） | 保留：只按 index/类型判断存在或早退，结果与顺序无关 |
| 49 | `src/free-lock-target-system.ts:73` | `cores` | 遍历-收集后排序（§3.2） | 否（顺序已无关） | 保留收集循环：收集 defender 候选后 byEntityIndex 排序，pick = floor(nextGameRandom(gun)*n) |
| 50 | `src/free-lock-target-system.ts:94` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 51 | `src/free-lock-target-system.ts:104` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 52 | `src/free-lock-target-system.ts:112` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 53 | `src/gun-cycle-system.ts:156` | `carriers` | 遍历-按 index 查找 | 否 | 保留：carrierStopped 按 carrierIndex 找唯一船体，找到即 return |
| 54 | `src/gun-cycle-system.ts:318` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 55 | `src/gun-cycle-system.ts:328` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 56 | `src/gun-cycle-system.ts:336` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 57 | `src/health-bar-system.ts:188` | `units` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 58 | `src/health-bar-system.ts:216` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 59 | `src/hit-flash-system.ts:99` | `flashes` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 60 | `src/hit-flash-system.ts:125` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 61 | `src/hit-flash-system.ts:134` | `flashes` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 62 | `src/laser-cycle-system.ts:184` | `carriers` | 遍历-按 index 查找 | 否 | 保留：carrierStopped 按 carrierIndex 找唯一船体，找到即 return |
| 63 | `src/laser-cycle-system.ts:362` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 64 | `src/laser-cycle-system.ts:372` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 65 | `src/laser-cycle-system.ts:380` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 66 | `src/laser-fx-system.ts:285` | `lasers` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 67 | `src/laser-fx-system.ts:371` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 68 | `src/laser-fx-system.ts:379` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 69 | `src/level-wave-system.ts:488` | `attackers` | 遍历-聚合（min） | 否（可交换） | 保留：spawnClearance 取所有 attacker 的 |Δx| 最小值；min 可交换，与顺序无关 |
| 70 | `src/level-wave-system.ts:553` | `attackers` | 遍历-聚合（min） | 否（可交换） | 保留：roominess 取候选点到所有夹占据点的归一化最小距离；min 可交换 |
| 71 | `src/level-wave-system.ts:924` | `attackers` | 遍历-聚合（计数） | 否（计数） | 保留：attackerCount 只计数 |
| 72 | `src/level-wave-system.ts:933` | `attackers` | 遍历-聚合（计数） | 否（计数） | 保留：layerCount 只计数 |
| 73 | `src/level-wave-system.ts:965` | `cores` | 遍历-聚合（计数） | 否（计数） | 保留：checkOutcome 只统计守方核心数量判定胜负 |
| 74 | `src/menu-system.ts:266` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 75 | `src/muzzle-flash-system.ts:118` | `flashes` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 76 | `src/muzzle-flash-system.ts:145` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 77 | `src/muzzle-flash-system.ts:154` | `flashes` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 78 | `src/ocean-system.ts:53` | `wakes` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 79 | `src/ocean-system.ts:74` | `oceans` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 80 | `src/ocean-system.ts:91` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 81 | `src/panel-scale-system.ts:20` | `panels` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 82 | `src/pirate-fire-system.ts:163` | `cores` | 遍历-收集后排序（§3.2） | 否（顺序已无关） | 保留收集循环：收集 defender 候选后 byEntityIndex 排序，pick = floor(nextGameRandom(ship)*n) |
| 83 | `src/pirate-fire-system.ts:190` | `cores` | 遍历-存在性/查找 | 否（布尔/查找结果） | 保留：只按 index/类型判断存在或早退，结果与顺序无关 |
| 84 | `src/pirate-fire-system.ts:304` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 85 | `src/pirate-fire-system.ts:314` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 86 | `src/pirate-fire-system.ts:322` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 87 | `src/propeller-spin-system.ts:46` | `rotors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 88 | `src/propeller-spin-system.ts:58` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 89 | `src/propeller-spin-system.ts:66` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 90 | `src/repair-button-system.ts:115` | `units` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 91 | `src/repair-button-system.ts:197` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 92 | `src/repair-button-system.ts:204` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 93 | `src/repair-button-system.ts:211` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 94 | `src/repair-system.ts:55` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 95 | `src/result-panel-system.ts:105` | `over` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 96 | `src/scene-fade-system.ts:33` | `fades` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 97 | `src/shell-hit-system.ts:162` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 98 | `src/shell-hit-system.ts:371` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 99 | `src/shell-hit-system.ts:447` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 100 | `src/shell-hit-system.ts:472` | `freeBursts` | 纯表现（池分配） | 否 | 保留：从空闲碎片爆发池取实体，只写特效实体 |
| 101 | `src/shell-hit-system.ts:499` | `freeFlashes` | 纯表现（池分配） | 否 | 保留：从空闲命中闪光池取实体 |
| 102 | `src/shell-hit-system.ts:530` | `freeSparks` | 纯表现（池分配） | 否 | 保留：从空闲火花池取实体 |
| 103 | `src/shell-hit-system.ts:555` | `freeWreckFires` | 纯表现（池分配） | 否 | 保留：从空闲残骸火焰池取实体 |
| 104 | `src/ship-movement-system.ts:67` | `directors` | 遍历-唯一实体 | 否（director 唯一） | 保留：director 每局唯一；这些是 paused()/over()/gameRunning()/钱包查找的早退语义，结果与集合顺序无关 |
| 105 | `src/ship-movement-system.ts:137` | `movers` | 遍历-存在性/短路 | 否（布尔） | 保留：blockedAhead 只判断「是否有同型船在前方阻挡」，任意命中即 true |
| 106 | `src/sky-dome-system.ts:79` | `domes` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 107 | `src/spark-burst-system.ts:172` | `bursts` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 108 | `src/spark-burst-system.ts:228` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 109 | `src/spark-burst-system.ts:237` | `bursts` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 110 | `src/spawn-fade-system.ts:34` | `fading` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 111 | `src/spawn-fade-system.ts:64` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 112 | `src/splash-system.ts:31` | `splashes` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 113 | `src/splash-system.ts:50` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 114 | `src/splash-system.ts:62` | `splashes` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 115 | `src/trajectory-preview-system.ts:182` | `aiming` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 116 | `src/trajectory-preview-system.ts:330` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 117 | `src/trajectory-preview-system.ts:338` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 118 | `src/wreck-fire-system.ts:171` | `emitters` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 119 | `src/wreck-fire-system.ts:212` | `directors` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |
| 120 | `src/wreck-fire-system.ts:221` | `emitters` | 遍历-纯表现/UI | 否（纯表现/输入） | 保留：只读玩法状态驱动视觉/音频/输入反馈，不写任何玩法字段 |

保留合计 **120** 处。

### 3.4 `.entities` 其他形式（证明无遗漏写法）

1) `.size` 判断（9 行，全部顺序无关）：`audio-system.ts:580`、`audio-system.ts:629`、`boss-chief-system.ts:110`、`boss-chief-system.ts:111`、`boss-vengeance-system.ts:48`、`boss-vengeance-system.ts:56`、`intermission-panel-system.ts:85`、`menu-system.ts:166`、`wreck-fire-system.ts:207`。
2) `dev-fixture.ts` 夹具遍历/展开（16 行）：

| 文件:行 | 代码 | 说明 |
|---|---|---|
| `src/dev-fixture.ts:440` | `for (const entity of source.entities) out.push(entity.index);` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:569` | `for (const gun of this.gunsQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:576` | `for (const laser of this.lasersQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:593` | `for (const gun of this.gunsQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:597` | `for (const laser of this.lasersQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:607` | `for (const core of this.coresQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:827` | `for (const core of this.coresQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:881` | `for (const unit of this.unitsQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:910` | `for (const gun of this.gunsQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:922` | `for (const laser of this.lasersQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:935` | `for (const shell of this.shellsQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:1015` | `for (const shell of this.shellPoolQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:1031` | `for (const core of this.coresQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:1089` | `for (const shell of this.shellPoolQuery.entities) {` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:1492` | `const defenders = [...this.coresQuery.entities]` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |
| `src/dev-fixture.ts:1499` | `const targets = [...this.coresQuery.entities]` | 夹具读取/查询顺序探针；`1492-1501` 已按 `index` 排序，`getState()` 状态序列的 defenders 也已改为按 `index` 排序输出，`queryOrder()`（436-450）专用于观测 Set 原始顺序 |

3) `audio-system.ts` 的 `slot.entities`（4 行，普通数组，非查询集合）：`200`、`319`、`324`、`325`。

4) 池辅助函数的集合传参（3 行）：`src/cannon-fire-system.ts:169`、`src/gun-cycle-system.ts:282`、`src/pirate-fire-system.ts:255`。
   这三行都是把 `queries.freeMuzzleFlashes.entities` 作为实参传给 `spawnMuzzleFlash(freeFlashes, …)`（`src/muzzle-flash-system.ts:171`）；该函数内部 `for (const flash of freeFlashes)`（`src/muzzle-flash-system.ts:180`）取第一个未持有 `MuzzleFlash` 的空闲闪光实体，只是「哪块广告牌来播这次火光」的**纯表现池分配**，不写玩法字段、不进基线事件，顺序无关。

### 3.5 事件订阅（`subscribe`）边界

`grep -rnE "queries\.[A-Za-z0-9_]+\.subscribe\(" src --include="*.ts"` 共 55 处（全项目 `.subscribe(` 56 行，余下 1 行是 `xr-button.ts` 的 `visibilityState`），全部是 elics 查询的 `qualify`/`disqualify` 回调：由实体组件增删逐事件触发，不是对 `Set` 的迭代。逐项检查后，回调体内对玩法状态的写入都是「针对触发事件的那个实体自身」或「单例 director」：

- 玩法相关：`cannon-fire:102`（新炮台首冷却，写自身流）、`pirate-fire:95`（新船首冷却，写自身流）、`pirate-fire:104` / `shell-hit:138/154`（维护 key=index 的 Map）、`endless-planner:55`（命令单例触发）、`repair-system:45`（满血立即摘自身 Repairing）、`trajectory-preview:136/144/164`（索引 Map）、`health-bar:126/167`、`laser-fx:181/193`、`chief-death-light-fx:141/148`、`die-burst/spark-burst/wreck-fire/cannon-recoil/shell-hit` 的池 `qualify`（**每个回调只给刚 qualify 的池实体挂 `NextFree`/清零，写自身**）。
- 表现/音频/输入/UI：`audio-system`、`menu`、`build-panel`、`intermission-panel`、`result-panel`、`defense-pad-input`、`repair-button`、`propeller-spin`、`cannon-aim` 的订阅，不写玩法字段。
- 结论：订阅回调不构成「集合迭代顺序依赖」。

### 3.6 查询之外的顺序依赖（补充核查）

- **实体创建顺序**：所有 gameplay 实体的创建/销毁入口都已有序化——`disposeAttackers`（§3.1 #12-14）按 index 销毁；守方在 `mountDefenseUnit` 按槽位顺序创建；出怪每帧最多 1 个（`spawnUnit`），由固定节拍驱动；boss 炮塔/激光在 `attachBossTurrets` 按 seat 顺序创建。⇒ `entity.index` 分配稳定，`byEntityIndex` 的 key 在两次独立运行中一致。
- **`collectSortedEntities` 缓冲区复用**：`buffer.length = 0` 后填充并排序，不持有跨帧引用；`shell-hit` 的 `coresInOrder` 在内层循环前先收集一次，内层只读它。
- **随排序结果派生的数组**：`shell-hit` 的 `dying`（来自排序后的 cores）、`claimed`（Set 仅做成员判断）、`cannon-fire`/`pirate-fire`/`gun-cycle` 的 `retiring`（来自排序后的 query）；`ballistic` 的 `landed`（按 `Queries.flying` 原序 -> 只影响水花表现池分配）。
- **非 `Math.random` 的熵源**：`grep -rnE "Date\.now|performance\.now|crypto\.|getRandomValues|setTimeout|setInterval" src --include="*.ts"` 的命中只有：`battle-setup.ts:591`（加载页最短展示时长，不进仿真）、`dev-fixture.ts:363/364/372`（夹具等待）、`game-rng.ts:53-62`（根种子熵源，夹具 `seed()` 会 pin 住）。仿真系统内无墙钟依赖。

## 4. 前后对账

| 项 | 9e10881 | S1R 工作树 | 恒等式 |
|---|---|---|---|
| `for (… of this.queries.…)` | 145 | 120 | 145 = 120 + 22（§3.1）+ 3（§3.2 两遍并一遍） |
| `Math.random` 行 | 56 | 46 | 56 = 52 调用 + 4 夹具；46 = 37 表现 + 4 夹具 + 5 注释 |
| 玩法 `Math.random()` | 15 | 0 | 15 = §2.1 行数 |

## 5. 结论与残余风险

- S1R-1：清单由 grep 直接生成并逐行归类，`§2`/`§3` 表中行号与当前工作树一一对应；`§1` 给出 4 条复现命令与 174 行的 `.entities` 分区对账。
- 保留的 120 处遍历均有「不影响基线可观测字段」的逐行论证；§3.1 中标「潜在」的 `repair-system` 仅指其影响面在修复交互路径（基线未录制该输入），改造方式同样是按 index 排序。
- 残余风险：① `entity.generation` 为 8-bit 回绕，超过 256 次复用同一 index 后 seeds 可能重合（`src/game-rng.ts` 派生已混入 generation；回绕后由新 rootSeed/运行隔离兜底，S1R-7 覆盖单次复用）；② `DamageAttribution` 在 `reset()` 后不清零（S1 已知语义，S1R 未改）；③ S1R-3/S1R-4 的扰动实验属一次性验证，代码未留在仓库（`grep -rn "S1RProbe\|reverseQueryOrderForTest" src` 应为空）。
