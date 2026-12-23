# 守方火控改造计划

> 分支：`feature/auto-attack`
> 状态：**设计已定，未编码**。本文档是唯一的设计真相源；所有数字来自 `plan/verify/*.mjs`，可复跑。
> 文档约定：本文引用的每个代码位置都写明 `文件:行号`；行号对应本次侦察时的 HEAD。

---

## 0. 一句话目标

把守方炮台从**时间驱动的无脑开火**改成**事件驱动的火控状态机**：

- **规则 1**：炮台不再自动攻击，平时哑火。
- **规则 2（被动反击）**：挨打 → 锁定**第一个打中自己的敌人**，打到它死；期间再挨打不换目标；目标死后，下次挨打再锁新的。
- **规则 3（手动锁定）**：玩家拖拽瞄准，瞄准成立时松手 → 锁定该目标自动攻击，且**无视后续挨打**；目标死后才允许规则 2 重新介入。**手动锁定优先于被动反击。**

开火权从「时间驱动」改成「事件驱动」，手动从「瞄准手段」升格为「目标指定权」。

---

## 1. 已定决策（本计划的输入）

| # | 决策 | 依据 |
|---|---|---|
| D1 | **射击归因必做**，三条伤害路径都要接 | 玩法级改造的地基 |
| D2 | 规则 3 **可以主动换目标**（Boss 战有出口） | 用户确认 |
| D3 | **射程是显式的武器属性**，是锁定的准入条件，对规则 2/3 一视同仁 | 用户确认 |
| D4 | **加农炮射程 = 7.5 m** | 验算得出，见 §3.1 |
| D5 | **拖拽即接管**（方案 A）：拖拽期间自动攻击暂停 | 用户选择 |
| D6 | **射程是判定的唯一准入条件**（方案 A）：锁定即必中，弧线降级为演出 | 用户确认 |
| D7 | 规则层**武器无关**；瞄准方式与命中方式按武器分（加农炮抛物线、激光直线、未来散蛋炮区域） | 用户确认 |
| D8 | 散蛋炮（5 m 面杀伤、不锁敌、规则 3 = 指定空域）是**未来假设**，本计划只留接口位，不实现 | 用户确认 |

### 1.1 S0 决策定案（2026-12-23）

> 定案状态：**Q1 / Q3 已按文档建议预设**（bruce 当时不在电脑前；标注「按建议预设，bruce 可推翻」）。
> **Q2 未预设，阻塞 S2，bruce 必须定**（玩法级决策，影响 Boss 战可解性）。
> 规格冲突已判定：**旧「自动地板规格」作废**（见下）。

| # | 状态 | 定案 / 内容 | 依据 |
|---|---|---|---|
| Q1 | ✅ 已预设（bruce 可推翻） | **拖拽期间挨打：照常记录归因，不改变当前火控状态，松手后按结果结算。** 归因写入 `pendingAttackerIndex`（拖拽期间只记第一个有效攻击者，射程外/已死的不记）；期间不切 `retaliate`、不动 `targetIndex`。松手时：若手动瞄准成立 → `manual(T)` 抢占，丢弃 `pendingAttackerIndex`；若瞄准不成立 → 当前 `idle` 且该 pending 攻击者仍存活且在射程内则进入 `retaliate(pending)`，否则维持原状态；`retaliate`/`manual` 状态松手后不变。 | 防止玩家「按住不放」免疫规则 2 的锁定；拖拽是瞄准交互、不是防御姿态，与 D5（拖拽即接管、自动攻击暂停）自洽。 |
| Q2 | ⛔ **未预设 — 阻塞 S2，bruce 必须定** | 规则 2 锁 Boss 炮塔是纯亏（§3.4：单炮 142.5 s 击杀 / 期间挨 752 伤害 / 炮台先死）。两个选项的实现影响见下方 **Q2 选项对比**。 | 玩法级决策：影响 Boss 战可解性、ENDLESS 压力曲线与规则 3 的存在理由；不能在 bruce 缺席时替他单选。 |
| Q3 | ✅ 已预设（bruce 可推翻） | **锁定目标在炮弹飞行途中死亡：照激光先例，自然落空。** 守方壳不重定向、不二次索敌；飞行结束时目标已无血可扣，壳按未命中回收（落水/回收，不产生伤害事件）。**顺路经过的其他敌核不拦截、不结算**：壳只认锁定目标，避免杂兵「吸走」必中弹、破坏 D6 的锁定即必中契约。 | 与 `laser-cycle-system.ts:39-44, 238-267` 冻结轴、不重瞄的先例一致；`laser-cycle-system.ts:323-336` 的 collateral 仅作后续扩展参考，不用于守方壳。 |

#### Q2 选项对比（bruce 必须定，阻塞 S2）

**选项 A — 规则 2 加「目标不可击杀则脱锁」兜底**

- **要改什么（WP2 规则层，不是数据）**：
  - `FireControl` 状态机补一条迁移：`retaliate(T) --(不可击杀判定成立)--> idle`（或带脱锁冷却的 `idle`），并记录已脱锁目标以防下一帧立刻又被规则 2 锁回同一目标（否则每帧脱锁/重锁死循环）。
  - 判定必须**武器无关**（D7），不能写死「Boss 炮塔特判」。候选口径（S2 必须二选一写死）：(a) 时间口径：`TTK(T) = 目标剩余血量 / 本武器必中 DPS` > `炮台可存活时间 = 当前血量 / 当前来袭 DPS`（DPS 用 §3.4/§3.5 的必中表，Boss 炮塔 0.70/炮、散兵 7.02–8.77/炮）；(b) 承伤口径：锁定期间累计承受伤害 ≥ 炮台剩余生命 + 安全边际。两者在多敌 ENDLESS 中都需要「当前来袭 DPS」的估计输入，S2 要说明估计来源（只算已锁定炮台的敌人还是全部）。
  - 不涉及 WP1 归因字段；不改死亡所有权（仍在 `ShellHitSystem`）。
- **验收怎么测**：用 S0 夹具构造「单炮台 vs Boss 炮塔」场景（`spawnAt('boss_islewrath')` / `forceFire` 炮塔），断言不操作时炮台在阈值内脱锁且存活、不出现 142.5 s 原地对射；再构造「散兵海」确认不会误脱锁（散兵 TTK 11–14 s 远小于炮台可存活时间）。S2 迁移表增加该条并单独 dump 迁移前后状态；S4 补「不操作 vs 操作」对照。
- **对 Boss 战的后果**：炮台不再被炮塔白吃，Boss 战可解性不再强制依赖持续手动换目标；代价是「逼玩家手动」的压迫感下降，规则 3 在 Boss 战的价值被削弱，S4 必须用数据证明手动换目标仍有存在理由（S4-5）。
- **对 ENDLESS 的后果**：每 6 波的 Boss 波自动存活率上升，压力曲线需要按新模型重标；非 Boss 波影响取决于阈值松紧——判据太松会让炮台在散兵海中被提前脱锁、输出下降。

**选项 B — 接受纯亏作为设计选择（「逼玩家手动」），不加脱锁**

- **要改什么**：规则层零改动，按 §4.2 原 8 条迁移实现即可；只需在 §4.2 把「规则 2 锁 Boss 炮塔会送掉炮台、必须用规则 3 换目标」写成明确设计意图，并考虑新手提示/UI（否则玩家不知道炮台为何全灭）。
- **验收怎么测**：构造「单炮台 vs Boss 炮塔、全程不操作」场景，断言炮台按 §3.4 数值先死（约 142.5 s / 752 伤害）；构造「手动规则 3 换目标」场景，断言炮台可存活并击毁炮塔；S2 迁移表保持 8 条；S4 的数据必须证明纯规则 2 Boss 波必败、加规则 3 可通关（S4-5）。
- **对 Boss 战的后果**：不操作必败，D2（规则 3 可主动换目标）成为 Boss 战唯一出口，压迫设计成立；代价是挂机/新手惩罚极重，Boss 波成为硬门槛。
- **对 ENDLESS 的后果**：压力曲线可沿用现状；但纯自动玩家会在第一个 Boss 波（第 6 波）大概率团灭，最大波数受限；S4 的「不操作 vs 操作」对比会非常极端（不操作 Boss 波 0 胜率），需确认这正是设计目标。

#### 规格冲突判定：旧「自动地板规格」作废

- **旧规格**（`.workbuddy/memory/2026-12-23.md` 早上）：「自动地板规格：自动跟踪**弱于手动、有延迟**、只打默认目标」，验收三数为「手拿开能撑几层（≤3）/ 每波换目标次数（≥2）/ 自动 vs 手动命中率」。
- **冲突**：本计划规则 2 是「挨打即锁定第一个攻击者、**必中（D6）、无延迟**、锁定到死、期间挨打不换目标」。两者在命中模型（必中 vs 有延迟/弱化命中）、目标选择（事件锁定的攻击者 vs 默认目标）、决策变量上直接矛盾。
- **判定：旧规格作废。** 理由：规则 1/2/3 与 D2–D7 是 bruce 在本次改造中明确确认的设计；旧规格描述的是「持续跟瞄」模型，而新模型里自动不是跟踪而是**事件驱动的目标指定**，不存在「命中率低于手动」这一维度——必中模型下自动锁定与手动锁定的命中率恒等 100%，旧指标无法度量任何东西。若保留旧规格，S4 会按一个已不存在的模型调数。
- **验收三数改写**：
  1. 「手拿开能撑几层（≤3）」保留：全程零操作、只靠规则 2 的存活波数上限（Q2 定案后 Boss 波表现会受其影响，S4 按最终模型给数）。
  2. 「每波换目标次数（≥2）」保留：手动规则 3 的换目标频次指标。
  3. 「自动 vs 手动命中率」**作废**，替换为 **「规则 3 必要性 / 操作增益」**：同一关卡/波次在「零操作（只靠规则 2）」与「使用规则 3 手动换目标」两种策略下的可通关波数 / 存活率差；硬性判据为「纯规则 2 无法通关的波次必须存在（Boss 波或等效压力波），手动换目标后可通关」，对应 S4-4 / S4-5（具体数值门槛在 Q2 定案后写死）。

---

## 2. 现状侦察（**改造前**的客观事实 —— S2/S3 已落地，本节已过时）

> ⚠️ **本节是 2026-12-23 改造前的快照，保留作历史对照，不要当作当前事实读。**
> S2/S3 落地后，下面多行描述的行为已经不存在（炮台不再是「冷却归零就开火」、
> `hot` 不再是「沿弧线采样测半径」、守方壳命中不再是纯几何判定），而**行号指向的
> 已经是新代码**——引用仍然不越界，但说法不再成立。当前事实见 **§2.5**。

### 2.1 守方开火与瞄准

| 事实 | 位置 |
|---|---|
| 炮台**无目标概念**，冷却归零就朝炮口方向打 | `src/cannon-fire-system.ts:110-129` |
| 冷却 = `interval + [jitterMin, jitterMax]`，周期均值 2.85 s | `src/cannon-fire-system.ts:132-138`；`src/level-config.ts:538,545-546` |
| 守方壳 `drag = COMBAT.shellDrag = 1.0`，v0 = 16，g = 15 | `src/cannon-fire-system.ts:153-158`；`src/level-config.ts:563,571,554` |
| `CannonAim` 是瞄准的唯一真相，每帧无条件写进 transform | `src/cannon-aim-system.ts:171-181` |
| 拖拽会话标记 `AimDragging` 在手势两端写入/清除 | `src/cannon-aim-system.ts:197, 123, 229, 238, 250` |
| 已有「瞄准成立」信号 `hot`：沿真实弧线采样、逐点测敌核半径，0.15 s 防抖 | `src/trajectory-preview-system.ts:247-276`；`src/level-config.ts:843` |
| 守方壳命中是**几何判定**（线段到核心距离 ≤ `radius × 3/4`） | `src/shell-hit-system.ts:204-261`；`src/level-config.ts:631` |

### 2.2 敌方开火与归因（改造的难点）

| 事实 | 位置 |
|---|---|
| 敌方全部是**保证命中**拦截解算（真空弹道，drag 0） | `src/shell-launch.ts:19-37`；`src/pirate-fire-system.ts:230-239` |
| 敌方开火权限 = `position.z >= fireLineZ`，`fireLineZ = def.stopZMin` | `src/pirate-fire-system.ts:124-129`；`src/level-wave-system.ts:693` |
| 敌方选目标是**均匀随机重掷** | `src/free-lock-target-system.ts:70-90`；`src/pirate-fire-system.ts:160-180` |
| **`ShellFaction` 原本只有 `faction / unitType / damageMul`——炮弹身上没有射手身份**（S1 已补 `shooterIndex` + `shooterGeneration`，见 §4.1） | `src/components.ts:315-337` |
| 伤害有**三条路径**，其中两条直接写 `Health.current`、不经炮弹 | 炮弹 `src/shell-hit-system.ts:322-336`；激光 `src/laser-cycle-system.ts:340-348`；死光 `src/chief-death-light-system.ts:169-175, 311-317` |
| 死亡唯一真相在 `ShellHitSystem` 的死亡清扫 | `src/shell-hit-system.ts:305-314` |

### 2.3 既有范式（可直接复用，不必发明）

| 事实 | 位置 | 意义 |
|---|---|---|
| **Boss 激光已完整实现「锁定即必中」**：`lockedCoreIndex` 的核**跳过几何判定直接扣血**，原注释：*"that is the lock-on guarantee, and it holds no matter where the visible column drifts"* | `src/laser-cycle-system.ts:293-304, 311-338` | 方案 A 的范式已在项目里跑着 |
| 激光在充能前**冻结轴**（origin/dir/length/lockedCoreIndex），目标中途死了也不重瞄 | `src/laser-cycle-system.ts:39-44, 239-268` | 目标死亡的先例 |
| `LockTarget` 组件已做「目标实体索引 + 位置快照」 | `src/components.ts:662-668` | 规则层要的东西已有一半 |
| `DefenseUnitId = 'cannon'` 是单成员别名，`PLACEABLE_UNITS` / `ECONOMY.unitValues` / `DEFENDER_BAR_Y` 全是 `Record<DefenseUnitId, …>` | `src/level-config.ts:187, 208, 298-300, 852-854` | 多武器扩展点已在 |
| 组件名叫 `CannonAim` / `CannonFire`，不叫 `TurretAim` / `WeaponFire` | `src/components.ts:197, 231` | 命名已泄漏「只有一种炮」的假设 |

### 2.4 系统注册顺序（改造必须尊重）

`src/index.ts:120-183`：

| 优先级 | 系统 |
|---|---|
| 5 / 6 | LevelWave / EndlessPlanner |
| **7** | **FireControl（S2 新增，规则层）** |
| **8** | **CannonAim** |
| **9** | **TrajectoryPreview** |
| 10 | ShipMovement / PropellerSpin |
| **11** | CannonFire / PirateFire / FreeLockTarget / GunCycle / LaserCycle / BossChief / BossVengeance |
| 12 | LaserFx / SpawnFade |
| 13 | Ballistic / **ChiefDeathLight** |
| **14** | **ShellHit**（死亡清扫） |
| 15+ | 后坐、闪光、火花、Repair、UI、音频 |

三条伤害路径（11 / 13 / 14）都在死亡清扫（14）之前或同帧，改造不得破坏这个顺序。

**为什么规则层必须在 7（瞄准层 8 / 9 之前）**：`AimDragging` 的 XR 释放路径在
priority 8 拆 tag，瞄准层在 priority 9 会抢跑清掉 `FireControl` 的瞄准端口；规则层
在 priority 7 读端口、在下一帧的 release 边沿结算，才不会读到被清掉的值。规则层
因此**独占**端口的清除权，瞄准层只写不清（见 `src/trajectory-preview-system.ts:493-506`）。

### 2.5 S2/S3 落地后的现状（2026-12-24）

| 现状 | 位置 |
|---|---|
| 守方开火门 = `cooldown <= 0 ∧ mayFire()`；`mayFire` 要求有 `FireControl`、未拖拽、`state !== 'idle'`、`lockKind === 'entity'` | `src/cannon-fire-system.ts:171` |
| 规则层状态机（idle / retaliate / manual）+ 拖拽暂停 + 每帧活体与射程复验 | `src/fire-control-system.ts:111` |
| release 边沿结算（Q1）：有 designation 则无条件抢占，否则回落到 pending | `src/fire-control-system.ts:237` |
| 锁定持有活体实体：每帧 `revalidate` 复验活体 + 射程，目标消亡即回 idle | `src/fire-control-system.ts:264` |
| 自动跟踪把炮管摆到解算出的发射方向（限速 `autoAimDegPerSec`） | `src/fire-control-system.ts:283` |
| 三道准入：实体对仍活 ∧ 是活体攻击者核 ∧ 实时炮口 3D 距离 ≤ `range` | `src/fire-control-system.ts:338` |
| `hot` = 射程内 ∧ 射界包络内 ∧ 炮管大致指向**所需发射方向** | `src/trajectory-preview-system.ts:253` |
| 绑定弹命中：只测绑定的那一个核；几何命中 **或** `elapsed >= duration` 强制命中 | `src/shell-hit-system.ts:211` |
| 敌核节点解析与核心速度采样的唯一答案（Boss 部件自身无 `ShipMovement`，用有限差分） | `src/core-node.ts:24`、`src/core-node.ts:61` |
| 跨局重置：`restoreCannons` 调 `resetFireControl`；`removeDefenseUnit` 同时摘 `DamageAttribution` | `src/battle-setup.ts:228`、`src/battle-setup.ts:273` |
| 系统注册 | `src/index.ts:127` |

新增 knob（`src/level-config.ts`）：`cannonRange: 7.5`（`:635`，3D 球）、
`defenderInterceptSpeed: 10`（`:644`）、`aimLockToleranceDeg: 8`（`:653`）、
`autoAimDegPerSec: 240`（`:660`）。

新增组件字段：`FireControl`（`src/components.ts:444`）；
`ShellFaction.targetIndex / targetGeneration`（`src/components.ts:360`、`src/components.ts:362`）；
`BallisticFlight.elapsed / duration`（`src/components.ts:223`、`src/components.ts:234`）。

---

## 3. 验算证据（全部可复跑：`node plan/verify/0X-*.mjs`）

### 3.1 射程 7.5 m 的余量（`03-range-7p5-margin.mjs`）

炮口几何：`(±0.75 / 0, y=0.996, z=-1.5)`
= `battle-setup.ts:184` 的 `0.8 + DEFENSE_PAD.height` + `cannon.scene-asset` pivotY 0.156 + `battle-setup.ts:653` 的 muzzle z −0.2。

| 目标 | 开火线最坏距离 | 7.5 m 余量 |
|---|---|---|
| 海盗船 | 6.95 m | **0.55 m（8%）** |
| 轰炸机 | 5.78 m | 1.72 m（30%） |
| 扑翼机 | 5.94 m | 1.56 m（26%） |
| Boss 六核（最近炮） | 6.23 m | 1.27 m |

**关键阈值 6.95 m**：R ≥ 6.95 m 时，「任何敌人一旦能开火，就必然在你的射程内」——规则 2 永远不会遇到射程外的攻击者，不需要待锁定队列、不需要脱锁机制。

⚠️ 海盗船 0.55 m 是全项目最薄的余量。`SHIP_STOP_Z_MIN = OCEAN.centerZ - 1.5`（`level-config.ts:358`）配 `fireLineZ = stopZMin`（`level-wave-system.ts:693`）；而 `level-config.ts:348` 的注释明说这个 1.5 m 是 *"the knob to turn when attackers should close in / pull back"*——**将来把停泊带外推，7.5 m 立刻不够**。建议在 `COMBAT` 里把射程与停泊带外推量绑在一个注释块里，或加一条构建期断言。

### 3.2 射程 < 6.95 m 会发生什么（`02-range-feasibility.mjs`）

「永久打不到」= 三门炮**全部**超射程，而敌人停在这个泊位可以一直开火（它不会再靠近）。

| 射程 R | 海盗船 | 轰炸机 | 扑翼机 | Boss 可锁核心 |
|---|---|---|---|---|
| 4 m | **74.3%** | **92.3%** | **76.0%** | **0 / 6 ← Boss 战无解** |
| 5 m | 45.1% | 19.6% | 23.2% | 2 / 6 |
| 6 m | 16.1% | 0% | 0% | 4 / 6 |
| **7 m** | **0%** | **0%** | **0%** | **6 / 6** |

Boss 是硬约束：`fixedTarget` 停在 z=−7.0（`level-config.ts:938, 1234`）**永不靠近**，六核最近 4.90 m、最远 6.23 m。

### 3.3 方案 A 的射程球可解性（`04-vacuum-solve.mjs` + `05-near-field.mjs`）

守方改走真空解算（`drag: 0` + `solveIntercept`），水平速度取**新增的独立 knob** `COMBAT.defenderInterceptSpeed = 10`（`level-config.ts:644`）——值与 `pirateShellSpeed` 相同，但刻意不共用：敌方调速是平衡手段，不该连带改掉守方的射程球形状与仰角范围。

| 敌核高度 | 相对炮口高 | 真实可达水平域 | 仰角范围 |
|---|---|---|---|
| 海面/船核 y=1.04 | +0.04 m | 3.10–7.50 m | 13.9°–29.5° |
| 扑翼机核 y=2.30 | +1.30 m | 3.10–7.39 m | 32.0°–36.1° |
| 轰炸机核 y=3.30 | +2.30 m | 3.10–7.14 m | 39.7°–44.3° |
| Boss 激光核 | +1.66 m | 3.10–7.31 m | 35.2°–37.8° |

**真实可达域内越射界样本 = 0，最陡仰角 44.3°（上限 80°）。**

初次扫描有 3 个 81.2° 的越界样本，全部落在水平 d = 0.36 m（炮口正上方），而敌人最近泊位是 3.1 m（`SHIP_STOP_Z_MAX = -4.6`）——**几何上不可达，不是漏洞**。

对比现行弹道（v0=16 / drag=1.0）的可达上限：海面 8.46 m、扑翼机 7.48 m、**轰炸机 6.52 m**。也就是说现行弧线在轰炸机高度**填不满 7.5 m 射程球**（差 0.98 m）。走方案 A 后射程成为唯一判据，弧线必须重画成能覆盖射程球的形状，否则视觉骗人。

### 3.4 规则 2 的单目标对决（`07-rule2-duel.mjs`）

必中假设，单炮对单目标，炮台 100 血 / 敌人 100 血，周期 2.85 s：

| 敌人 | 击杀耗时 | 期间挨打 | 炮台剩余 | 结论 |
|---|---|---|---|---|
| 海盗船 | 14.3 s | 36.0 | 64.0 | 炮台赢 |
| 轰炸机 | 11.4 s | 30.0 | 70.0 | 炮台赢 |
| 扑翼机 | 11.4 s | 32.4 | 67.6 | 炮台赢 |
| **Boss 炮塔** | **142.5 s** | **752.0** | **−652** | **炮台先死** |

`cannon->islewrath-turret = 2`（`level-config.ts:881`）配 100 血池 = 50 发。规则 2 锁上去就是等死，只有规则 3 能救（见 Q2）。

### 3.5 火力预算（`06-dps-budget.mjs`）

| 敌人 | 单炮必中 DPS | 三炮集火必中 | 击杀 100 血 |
|---|---|---|---|
| 海盗船 | 7.02 | 21.05 | 4.8 s |
| 轰炸机 | 8.77 | 26.32 | 3.8 s |
| 扑翼机 | 8.77 | 26.32 | 3.8 s |
| Boss 炮塔 | 0.70 | 2.11 | 47.5 s |

敌方选目标均匀随机重掷：敌人 3 个时单炮被选 33.3%、三炮至少一门挨打 70.4%；敌人 12 个时降到 8.3% / 23.0%。

**这是平衡重标定的输入，不是结论**——「敌人不选它当目标它就零输出」意味着 `ENDLESS` 的压力曲线（`level-config.ts:440-446` 及 `EndlessPlannerSystem`）必须按新火力模型重标。

### 3.6 提前量（`04-vacuum-solve.mjs`）

飞行 0.31–0.75 s × 目标速度 0.4 m/s（`components.ts:79`）= 位移 0.124–0.300 m。

| 目标 | 有效命中半径（`radius × 3/4`） | 不打提前量 |
|---|---|---|
| 海盗船 / 轰炸机 / 扑翼机 | 0.375 m | 仍在命中圈内（余量约一半） |
| **Boss 炮塔** | **0.225 m** | **会脱靶 → 必须打提前量** |

S3 落地实现：目标速度由 `CoreMotionTracker` 每帧有限差分采样（`src/core-node.ts:61`），开火时做 **3 次定点迭代**——每次用上一轮解出的 `tau` 外推目标位置再重解，二阶项收敛到 ~1 mm（`src/cannon-fire-system.ts:226-252`）。速度用只读 `read()` 而非 `sample()`：`sample()` 会覆盖记录位置，用它读速度等于把当前帧的位置写进去。

实测（S3-5/S3-6）：目标横穿射程带 **5.2 m**、6 发绑定弹 **6 发全部命中**，必中率 1.0。

---

## 4. 目标架构：三层切分

规则层只认「锁定状态机」，**不认识抛物线**。加农炮的弧线采样和壳飞行沉到武器层；将来激光炮/散蛋炮换掉瞄准层与命中层即可，规则 1/2/3 一行不改。

```
┌─────────────────────────────────────────────────────────────┐
│ 规则层（武器无关）                                            │
│  FireControl 状态机：Idle / Retaliate(attacker) / ManualLock  │
│  仲裁：ManualLock 抢占 Retaliate；目标消亡后 Retaliate 恢复      │
│  输入：DamageEvent(victim, attackerEntity)  ← 归因链          │
│  准入：射程（武器属性） ∧ 射界包络                              │
└───────────────┬─────────────────────────┬───────────────────┘
                │                         │
    ┌───────────▼──────────┐  ┌───────────▼──────────┐
    │ 瞄准层（按武器）        │  │ 命中层（按武器）        │
    │ 加农炮：抛物线 + hot    │  │ 加农炮：锁定即必中       │
    │ 激光：  直线           │  │ 激光：  锁定即必中       │
    │ 散蛋炮：区域（未来）     │  │ 散蛋炮：面杀伤（未来）    │
    └──────────────────────┘  └──────────────────────┘
```

### 4.1 归因链（地基，WP1）

**每条伤害路径都要携带攻击者实体身份。** 在 `ShellFaction`（`components.ts:315-337`）加字段——规则 2 要「谁打的我」，规则 3 / 方案 A 要「我打的是谁」，**一个字段两处用**。S1 落地为**带 generation 的一对**（裸 index 不安全）：

```
shooterIndex:      { type: 'Int32', default: -1 }   // 开火实体的 entity index
shooterGeneration: { type: 'Int32', default: -1 }   // 同上，发射时的 generation
```

解析统一走 `src/damage-attribution.ts` 的 `resolveAttacker(world, index, generation)`（`getEntityByIndex` + `active` + `entity.generation === generation`）；受害核心上由 `stampDamageAttribution` 写 `DamageAttribution`（`components.ts:365-382`），`serial` 单调递增供消费者识别新命中。组件有**两个攻击者槽**：`attackerIndex / attackerGeneration / source` 是**最近一次**命中；`firstAttackerIndex / firstAttackerGeneration / firstSource` 是**本局第一个有效攻击者**（仅在槽空时写入，后续命中不覆盖）。`unattributed` 统计无 shooter 身份的伤害实例，**必须恒为 0**——非 0 说明有伤害路径漏了归因。

⚠️ **更正（2026-12-24，S2 落地时发现）**：本节初版写「`firstAttacker*` 是规则 2 的锁定对象」，**这是错的，规则 2 不读它**。`firstAttacker*` 每局只写一次、后续命中不覆盖，A 死后它仍指向 A（`resolveAttacker` 返回 null），于是规则 2 永远锁不到新敌人——「目标死后下次挨打再锁新的」直接失效。

规则 2 的真实输入是 **`serial` 单调边沿 + `attacker*`（最近一次命中）**：`serial > seenSerial` 才算一次新命中，此时读 `attacker*` 并把 `seenSerial` 推进（`src/fire-control-system.ts:173-207`）。这样「第一个打中我的敌人」的正确含义是「**上一次锁定结束之后**第一个打中我的敌人」，而不是「本局第一个」。`firstAttacker*` 保留为 S1-6 回归的观测字段（首次攻击者不被后续命中覆盖），规则层零消费者。

- **炮弹路径**：`ShellHitSystem` 命中时（`shell-hit-system.ts:243-257` 算伤害并快照 shooter 处；`ShellFaction` 在结算前被移除，故快照先于移除）把 `(shooterIndex, shooterGeneration)` 一并交给伤害结算（`applyDamage`，`:305-318`）。三处开火点都要写：`cannon-fire-system.ts:162-167`、`gun-cycle-system.ts:274-280`、`pirate-fire-system.ts:248-253`。
- **激光路径**：`laser-cycle-system.ts:340-348` 写血处补归因（攻击者 = 激光实体自身；`lockedCoreIndex` 已是同一范式）。
- **死光路径**：`chief-death-light-system.ts:169-175`（闪电）与 `:311-317`（扫射）写血处补归因（攻击者 = chief 实体）。

⚠️ **必须保持「死亡唯一真相在 `ShellHitSystem` 的死亡清扫」不变**（`shell-hit-system.ts:305-314`）。归因只加**输入**，不改写血与死亡的所有权。

⚠️ **池化壳的脏字段风险**：`ShellFaction` 在每条回收路径上被移除（`shell-hit-system.ts:268`、`cannon-fire-system.ts:242`），新增字段随组件一起消失——但要确认没有「只移除 `BallisticFlight` 而留着 `ShellFaction`」的路径。

⚠️ **实体 index 复用风险**：`removeDefenseUnit` 的注释（`battle-setup.ts:248`）说明守方 index 永不释放复用；攻击者 `dispose()` 后 index 是否会被新实体复用**必须实测**，否则规则 2 可能锁到一个「借尸还魂」的新敌人。锁定必须每帧对活体查询**重新校验**（照 `pirate-fire-system.ts:130-139` / `free-lock-target-system.ts:46-53` 的既有做法）——S0-3 已实测复用为真（`old 156/gen2 → new 156/gen3`），S1 因此采用 `(index, generation)` 对 + `resolveAttacker` 校验。

### 4.2 火控状态机（规则层，WP2）

新增组件（`src/components.ts`，必须经 `defineComponents()` 导出，`src/components.ts:1055`）：

| 字段 | 含义 |
|---|---|
| `state` | `'idle' \| 'retaliate' \| 'manual'` |
| `lockKind` | `'none' \| 'entity' \| 'airspace'`——D8 给散蛋炮留的接口位，规则层不实现空域锁 |
| `targetIndex` / `targetGeneration` | 锁定目标的实体 index + generation；−1 = 无 |
| `range` | 射程（m），武器属性；准入用**实时炮口**到敌核的 3D 距离 |
| `pendingAttackerIndex` / `pendingAttackerGeneration` | 拖拽期间记录的第一个攻击者（Q1） |
| `seenSerial` | 已消费的 `DamageAttribution.serial`；跨局必须归零，否则新局第一下命中会被当成「已消费」 |
| `aimHot` / `aimTargetIndex` / `aimTargetGeneration` | 瞄准层写入的 designation 端口；**规则层独占清除权** |

状态迁移：

| 当前 | 事件 | 下一状态 |
|---|---|---|
| idle | 挨打（attacker A） | retaliate(A) |
| retaliate(A) | A 死亡 | idle |
| retaliate(A) | 挨打（B ≠ A） | **不变**（继续打 A） |
| idle / retaliate | 手动瞄准成立并松手（T） | **manual(T)**（抢占） |
| manual(T) | 挨打（任意） | **不变**（无视） |
| manual(T) | T 死亡 | idle（此后规则 2 才可介入） |
| 任意 | 开始拖拽 | **自动攻击暂停**（D5）；归因照记不改状态 |
| 任意 | 射程外目标 | 不可锁（准入失败） |

**锁定持有活体实体引用，不是位置快照**——敌人会移动（`ship-movement-system.ts:103`）。每帧对活体核心查询重新校验，目标消亡即回 idle。

**规则 3 的抢占是无条件的**，理由不是手感而是**算术**：§3.4 已经算出规则 2 一旦锁上 Boss 炮塔就是等死——`cannon->islewrath-turret = 2` 配 100 血池要 50 发（142.5 s），期间挨打 752 点、炮台剩 **−652**。也就是说「规则 2 锁住不放」在 Boss 战里等于把炮台送掉，**手动换目标是唯一出口**（D2）。Q2 曾讨论过给规则 2 加脱锁兜底，最终定案为**零改动**：敌方选目标是均匀随机重掷、不看守方火控状态（`free-lock-target-system.ts:70`），脱锁不改变承伤，只会把规则层复杂度换成一个不解决任何问题的分支。

### 4.3 瞄准层（WP3）

`TrajectoryPreviewSystem` 的 `hot`（`src/trajectory-preview-system.ts:217-242`）**语义改变**：

- 旧：沿真实弹道弧线采样，逐点测敌核半径 → 弧线碰不到 = 打不到。
- 新：目标在射程内 ∧ 射界包络内 ∧ 炮管大致指向它 → `hot`；弧线降级为演出。

⚠️ **第三道门的基准是「所需发射方向」，不是直线视线**（`src/trajectory-preview-system.ts:288`，S3 验收时踩到）：锁定弹是抛物线，炮管必须抬仰角。实测 6.91 m 的海盗船核需要 **28.22°** 仰角而视线近乎水平，按视线算偏差 **28.6°** > 容差 8°，于是 `aimHot` 恒 false——规则 3 整条失效，炮台静默退化成规则 2。基准必须取第二道门已经解出的发射方向 `normalize(HS·ĥ + vy·ŷ)`。

⚠️ 弧线必须**重画成能覆盖 7.5 m 射程球的形状**（§3.3：现行弧线在轰炸机高度只到 6.52 m）。否则玩家会看到「射程圈内、线不变色」。S3 落地后：无 designation 时沿炮管方向画探针弧线并**裁剪到射程球**，点列因此永远伸到锁能伸到的最远处（`src/trajectory-preview-system.ts:367`）。

⚠️ 拖拽期间的瞄准手感要重调：`aimDegreesPerPixel: 0.4`（`level-config.ts:594`）、`aimDegreesPerMeterYaw: 100`、`aimDegreesPerMeterPitch: 200`（`:600-602`）是为「拧炮管算抛物线」标定的；瞄准降级为「指向」后，同样的灵敏度可能过冲。S3-8 实测浏览器真实指针事件：60 px → −24.000°，即 **0.40000 °/px**，与 knob 吻合，未做重标。

### 4.4 命中层（WP4）

守方壳改为**携带锁定目标引用**，命中判定绑定该目标（照激光先例 `laser-cycle-system.ts:319-349`）：

- 壳飞行走真空解算（`drag: 0` + `solveIntercept`），覆盖 7.5 m 射程球（§3.3 已验算）。
- **必须打提前量**：目标速度 0.4 m/s × 飞行 0.31–0.75 s；Boss 炮塔有效半径 0.225 m < 位移 0.300 m，不打提前量必脱靶（§3.6）。
- 目标飞行途中死亡：照激光先例——扣血时已无血可扣，自然落空（Q3 已按建议预设）。
- 顺路撞到的其他敌核：**不拦截、不结算**（Q3 已按建议预设）；只认锁定目标，避免杂兵吸走必中弹；`laser-cycle-system.ts:323-336` 的 collateral 仅作后续扩展参考。

S2/S3 落地实现：

- 绑定字段在 `ShellFaction.targetIndex / targetGeneration`（`src/components.ts:360`、`src/components.ts:362`）；−1 / −1 = 自由弹，走原「按 entity.index 序测第一个异阵营核」的逻辑。
- **必中不靠几何**：`BallisticFlight.duration` 写入解算出的 `tau`（`src/components.ts:234`），`ShellHitSystem` 里几何命中 **或** `duration > 0 ∧ elapsed >= duration` 都算命中（`src/shell-hit-system.ts:211`）。几何只是让命中发生在正确的视觉时刻，保底是期限。
- Q3 实测（S3-7）：目标中途死亡，那一发绑定弹 `targetGone: true / landed: false` 落水，锁当帧回 idle；账本里只有这一条记录，没有误伤别的核。
- 死亡清扫不再复用 `sortedCores`：新增独立的 `sortedDying`（`src/shell-hit-system.ts:137`），修掉「别名共用导致清扫读到已被换掉的数组」这个既有隐患。

---

## 5. 工作包与依赖

| WP | 内容 | 依赖 | 关键风险 |
|---|---|---|---|
| **WP1** | 射击归因：三条伤害路径都带攻击者实体身份 | — | 实体 index 复用；池化壳脏字段 |
| **WP2** | 火控状态机 + 规则 1/2/3 仲裁 + 射程准入 | WP1 | 锁定校验必须每帧走活体查询 |
| **WP3** | 瞄准层改造：`hot` 语义换成射程 ∧ 射界 ∧ 指向；弧线重画 | WP2 | 弧线与射程球不一致；拖拽手感 |
| **WP4** | 命中层改造：守方壳携带目标引用 + 真空解算 + 提前量 | WP2 | 提前量；目标中途死亡 |
| **WP5** | 平衡重标定：`DAMAGE_MATRIX`、敌方选目标、`ENDLESS` 压力曲线 | WP1-4 | 火力模型整体改变（§3.5） |
| **WP6** | 散蛋炮接口位（**不实现**，只保证规则层能容纳区域型武器） | WP2 | 过度设计 |

**建议顺序**：WP1 → WP2 →（WP3 ‖ WP4）→ WP5。WP3/WP4 可并行，因为它们只共享 `FireControl` 的接口。

---

## 6. 验收标准（可客观检验）

| # | 标准 | 检验方法 |
|---|---|---|
| V1 | 炮台在**没有任何敌人攻击它**、玩家也不操作时，全程零开火 | 无人操作跑一局，统计守方 `fire()` 调用次数 = 0 |
| V2 | 挨打后锁定**第一个**攻击者，且期间被其他敌人打**不换目标** | 构造两敌人先后命中同一炮台，检查 `targetIndex` 只在首次变化 |
| V3 | 手动锁定后**无视**后续挨打；目标死后规则 2 才恢复 | 手动锁 A，再让 B 打炮台，检查 `targetIndex` 仍为 A；A 死后 B 再打才锁 B |
| V4 | 射程外目标**不可锁**，`hot` 不变色 | 把目标放在 > 7.5 m，检查 `hot === false` 且 `targetIndex === -1` |
| V5 | 规则 2 锁定的目标**几何上必然可达**（R = 7.5 m） | 复跑 `03-range-7p5-margin.mjs`：所有开火线距离 < 7.5 m |
| V6 | 守方解算覆盖整个真实可达域，仰角不越 0–80° | 复跑 `05-near-field.mjs`：越射界样本 = 0 |
| V7 | 提前量生效：Boss 炮塔（有效半径 0.225 m）在最大飞行时间内不脱靶 | 复跑 `04-vacuum-solve.mjs` §2；实机观察 Boss 战命中 |
| V8 | 死亡仍由 `ShellHitSystem` 单点决定 | 激光/死光/炮弹三条路径各杀一个单位，检查无双重死亡、无零血幽灵 |
| V9 | 实体 index 复用不会造成错锁 | 击杀一个攻击者后立刻刷同类型新单位，检查旧锁失效（不锁到新单位） |
| V10 | `npm run typecheck` 通过 | `AGENTS.md` 的硬要求 |
| V11 | 平衡：规则 2 单炮对决散兵必胜（§3.4 已验算） | 实机跑 `ENDLESS`，记录胜率与波数 |

---

## 7. 未做的事（明确边界）

- **散蛋炮不实现**（D8）。只在规则层保证「目标指定」可以是实体（锁定型）也可以是空域（区域型）。
- **激光炮（守方）不实现**。`DefenseUnitId` 仍是单成员，但 `Record<DefenseUnitId, …>` 的扩展点已在（§2.3）。
- **不 fork、不重写**。第三方依赖零新增；`solveIntercept`（`src/shell-launch.ts`）是项目内既有函数，直接复用。

---

## 8. 验算脚本索引

| 脚本 | 验什么 | 关键结论 |
|---|---|---|
| `01-firing-arc.mjs` | 现行弹道的射界包络与各停泊带可达性 | 停泊带 / 开火走廊 / Boss 核心全部在 ±45°×0–80° 内 |
| `02-range-feasibility.mjs` | 不同射程下「永久打不到」的泊位比例 | R < 6.95 m 时 Boss 战或远端泊位无解 |
| `03-range-7p5-margin.mjs` | 7.5 m 余量 + 散蛋炮 5 m 可行性 | 最薄余量 0.55 m（海盗船） |
| `04-vacuum-solve.mjs` | 真空解算覆盖射程球 + 提前量 + 火力预算 | 3 个越界样本待 `05` 定位 |
| `05-near-field.mjs` | 越界样本是否真实可达 | 全部在 d = 0.36 m，不可达；真实域越界 = 0 |
| `06-dps-budget.mjs` | 必中后的确定火力与交换比 | 三炮集火海盗船 4.8 s |
| `07-rule2-duel.mjs` | 规则 2 单目标对决 | 散兵炮台赢；Boss 炮塔炮台先死 |
| `08-solve-paths.mjs` | 必中三条实现路径的数值 | 停泊带 6 个极值点全部可解 |
| `09-citation-check.mjs` | **本文档引用的每个 `文件:行号` 是否真实存在** | 39 处锚点 + 26 处引用，全部通过 |
| `10-prompt-citation-check.mjs` | **`plan/execute-prompt.md` 引用的行号与区间是否真实存在** | 24 处（单行 14 / 区间 10），全部通过 |

全部脚本 `node plan/verify/1X-*.mjs` 可直接复跑，无依赖。

**改动代码后请重跑 `09` 与 `10`**：行号会随改动漂移，文档引用必须跟着更新，否则本文档会变成误导。

---

## 9. 执行入口

`plan/execute-prompt.md` 是**执行提示词**（复制到新会话用），把本计划切成 6 个阶段：
S0 验收基础设施 → S1 归因链 → S2 火控状态机 → S3 武器层切换（WP3+WP4 合并）→
S4 平衡重标定 → S5 收口。每阶段带独立验收表。

**S0 是本计划没有的阶段**：§6 的 V2/V3/V4/V9 都要构造特定场景，而项目零调试入口、
零关卡注入点（`beginLevel()` 硬编码 `setActiveLevelList(endlessList)`，
`level-wave-system.ts:270`）。没有 S0，后面每个阶段的验收都退化成主观判断。

### S0 验收基础设施（已落地，2026-12-23）

- **dev-only 夹具**：`src/dev-fixture.ts`，仅由 `src/index.ts` 在
  `import.meta.env.DEV` 分支里动态加载，挂 `window.__hdFixture`；生产构建已
  grep 确认零残留（`__hdFixture` / `installDevFixture` / `DevFixture` /
  `dev-fixture` / `fixture:` 命中数均为 0）。
- **驱动脚本**（用本机 Playwright，未新增依赖）：
  - `node plan/fixture/run-s0-scenarios.mjs` → S0-1/S0-2/S0-3，落盘 `plan/baseline/s0-scenarios.json`；
  - `node plan/baseline/run-baseline.mjs` → S0-5 改造前基线，落盘 `plan/baseline/baseline.json`（两次独立运行字节一致）。
- **夹具 API**：`bootBattle()` / `freeze()` / `seed(n)` / `reset()` /
  `beginLevel(spec?, { pauseDirector }?)` / `spawnAt(type, { x, z, stopped, holdFire, fireLineZ })` /
  `forceFire(index, targetCoreIndex?)` / `setHealth(index, value)` / `holdGuns(index, hold)` /
  `step(frames, dt?)` / `distances()` / `getState()` / `getReport()` / `directorState()`。
  录制器每帧 diff 组件值，产出 `fire` / `hit` / `damage` / `death` / `state` 事件与
  守方火控状态序列；若未来实体携带 `FireControl` 组件会自动纳入 `state.fireControl`。
- **实测事实（S1/S2 必须尊重）**：攻击者 `dispose()` 后 entity index 会被下一次
  spawn 立刻复用 —— S0-3 实测 `old 156/gen2 → new 156/gen3`（见
  `plan/baseline/s0-scenarios.json`）。因此只按 `entity.index` 做锁会在旧目标死亡后
  锁到同 index 的新单位（V9 不是理论风险，是已复现事实）；锁定必须携带
  generation（`entityManager.packEntityRef` / `entity.generation`）或每帧活体校验。

### S1 射击归因链（已落地，2026-12-23）

- **事故修复（前置）**：`plan/fixture/harness.mjs` 原用 `spawnSync('npx.cmd', …)`，Node 22
  （CVE-2024-27980）下 spawn `.cmd` 抛 `EINVAL`；改为 `process.execPath` 直接跑
  `node_modules/@iwsdk/cli/bin/iwsdk.js dev up --headless --no-open`。停掉 dev server 后
  裸跑 `node plan/baseline/run-baseline.mjs` 能自行拉起服务并跑完（S1-0）。
- **新增四个基线**（改代码之前录制，`plan/baseline/`）：
  `baseline-bombardier.json`、`baseline-ornithopter.json`、`baseline-mixed.json`、
  `baseline-boss.json`（驱动脚本 `run-s1-baselines.mjs`）；连同 `baseline.json` 五个基线
  改代码前后逐字节一致（S1-1）。
- **归因设计**：`ShellFaction` 增加 `shooterIndex + shooterGeneration`（`components.ts:315-337`）；
  受害核心新增 `DamageAttribution{attackerIndex, attackerGeneration, serial, source}`
  （`components.ts:365-382`）；解析统一走 `src/damage-attribution.ts` 的
  `resolveAttacker`（index 命中 + `active` + `generation` 比对）。授权者三条路径在写血处
  stamp（炮弹/激光/死光），死亡仍只由 `ShellHitSystem` 死亡清扫（`:291-297`）决定。
- **验收**：`node plan/baseline/run-s1-verify.mjs` → `plan/baseline/s1-verification.json`，
  9 项全 PASS（报告原文见交付报告）。该验证文件含运行期实体 index/generation，非字节确定；
  五个基线文件才是字节确定的回归基准。
- **残余风险**：`entity.generation` 为 8-bit（`packEntityRef` 以 `& 0xff` 掩码），同一槽位
  复用 ≥256 次后回绕，`resolveAttacker` 理论上可误认旧引用；S1 未改引擎位宽，S2 锁定层
  需在每次目标死亡/重锁时刷新引用，不能无限期持有旧 (index, generation)。
