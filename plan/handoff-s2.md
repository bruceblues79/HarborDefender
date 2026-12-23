# S2 交接提示词（复制到新会话）

> 用途：接手 `plan/fire-control-refactor.md` 的 **S2 阶段**。
> 生成时间：2026-12-23，HEAD = `4da75e3`，分支 `feature/auto-attack` 已推送并部署。
> 本文件是**会话交接上下文**，设计真相源仍是 `plan/fire-control-refactor.md`，不要在执行会话里重新设计。

---

## 提示词正文（以下全部复制）

```
项目：C:/Users/bruce/Documents/WebProjects/HarborDefender
分支：feature/auto-attack（先 `git branch --show-current` 确认，不在就停）
任务：执行 plan/fire-control-refactor.md 的 **S2 阶段**。设计已定，不要重新设计。

## 你接手时的状态（已核实，不要重复侦察）

HEAD = 4da75e3，线上 https://svalbardpost.xyz/games/harbor-defender/ 跑的就是这个提交。

已完成并验收：
- S0 验收基础设施（dev-only 夹具 src/dev-fixture.ts、5 份行为基线、Q1/Q3 决策）
- S1 伤害归因（src/damage-attribution.ts + DamageAttribution 组件）
- S1R 玩法确定性（src/game-rng.ts 实体独立 RNG、src/entity-order.ts 稳定排序）
- 三方审核轮（commit af5e21f + 4da75e3）：守卫从"永不失败"改成 281 条可证伪断言，
  归因拆出"首次攻击者"槽、修掉跨局残留、run-s1r-checks 改用真实运行时证据

**自动攻击还没写。** 守方炮台仍是纯时间驱动（`src/cannon-fire-system.ts` 的 update：
cooldown 倒计时归零就 fire，没有任何"是否被允许开火"的判据）。
全项目 `FireControl` 只存在于 `src/dev-fixture.ts` 的「若存在则读取」探针里，不是实现。

## 开工前必须先定两件事（不要替他单选）

### 决策 1：Q2 —— 规则 2 锁 Boss 炮塔要不要脱锁兜底

`plan/fire-control-refactor.md` §1.1 的 Q2 选项对比 + §3.4 的对决数据。
数字（可用 `node plan/verify/07-rule2-duel.mjs` 复跑）：规则 2 锁 Boss 炮塔需要
142.5 s 击杀，期间挨 752 伤害，炮台先死。其余三个兵种炮台都赢。

- 选项 A：规则 2 加「目标不可击杀则脱锁」。要改规则层状态机，判据必须武器无关。
- 选项 B：接受纯亏作为设计意图（「逼玩家手动」），规则层零改动。

### 决策 2：S2 与 S3 是否合并成一个可玩里程碑

S2 落地后规则 1 生效（炮台平时哑火），但「锁定必中」要到 S3 才补上。
中间态会出现「锁定但打空」：现行弧线在轰炸机高度只到 6.52 m，填不满 7.5 m 射程球
（差 0.98 m，见 §3.3）。所以 **S2 单独部署会让线上比现在更难玩**。

- 合并：一次会话做完 S2+S3，部署即可玩。代价是验收 18 条压一次会话，失败定位变难。
- 拆分：每阶段可验证、可回滚。代价是 S2 落地后线上体验变差，要么不部署。

**每次只问他一个问题。** 决策 1 决定 S2 的状态机形态，决策 2 决定本会话范围，
所以两个都必须在写代码前定下来。

## S2 要做什么（设计见 plan/fire-control-refactor.md §4）

新增 `FireControl` 组件（经 `defineComponents()` 从 `src/components.ts` 导出）：
`state` / `targetIndex` / `range` / `pendingAttackerIndex`。射程 = 7.5 m（D4）。
实现规则 1/2/3 仲裁与 §4.2 的 8 条状态迁移。拖拽即接管（D5）。

红线（每条都有人踩过）：
- 锁定持有**活体实体引用**，不是位置快照 —— 敌人会移动
  （`src/ship-movement-system.ts`）。每帧对活体核心查询重新校验，
  照 `src/pirate-fire-system.ts` / `src/free-lock-target-system.ts` 的既有做法。
- 规则 3 的抢占是**无条件**的（Boss 战唯一出口，D2）。
- `CannonAimSystem` 每帧无条件把 `CannonAim` 写进 transform，自动跟踪也要写
  `CannonAim` —— 两者的所有权切换必须显式设计，不要靠"谁后写谁赢"。
- 本阶段落地后规则 1 生效、平衡未重标：分支处于"可玩但平衡已变"状态，
  **不可合并到主干**。这是已知中间态，不是缺陷。

### S2 能直接复用的地基（不要重写）

- **"谁打了我"已经有了**：`DamageAttribution.firstAttackerIndex` /
  `firstAttackerGeneration` / `firstSource` 就是规则 2 需要的"本局第一个有效攻击者"。
  后续命中不会覆盖它（新增回归 S1-6 守着）。跨局由 `restoreCannons()` 重置（S1-7 守着）。
- **解析攻击者**：`resolveAttacker(world, index, generation)`（`src/damage-attribution.ts`）。
  注意它目前**零调用点** —— S2 是第一个消费者。已知弱点：elics 的 generation 是 8 位回绕，
  长时间 ENDLESS 同 index 复用 256 次后可能别名到新实体，所以锁定必须每帧重新校验。
- **未归因检测**：`DamageAttribution.unattributed` 必须恒为 0。非 0 说明有伤害路径漏了归因，
  规则 2 会静默失效 —— 把它加进 S2 的验收 dump。

## 审核遗留债务（本轮**故意没修**，S2 需要决定是否顺手处理）

这些是三方审核发现、但本轮判断"改动成本 > 当下收益"或"会重录全部基线"而留下的。
**不要静默忽略，也不要顺手全修** —— 每条都要明确决定修 / 不修 / 延后，并说明理由。

1. **RNG 流被多用途共用**（MAJOR）。`src/free-lock-target-system.ts` 的 `rollTarget`
   与 `src/gun-cycle-system.ts` / `src/laser-cycle-system.ts` 的冷却抖动共用同一实体流；
   `rollTarget` 在无目标时**每帧**抽一次，抽数随帧数/帧率变化 → 下游取值漂移。
   `src/level-wave-system.ts` 泊位与 `src/endless-planner-system.ts` 兵种构成共用 director 流。
   `src/pirate-fire-system.ts` / `src/chief-death-light-system.ts` 同实体双用途。
   **S2 会新增随机用途（脱锁冷却、目标选择），所以这是修的最佳时机** ——
   但修了要重录全部 5 份基线。建议：给 `deriveStreamSeed` 加用途维度，在 S2 里一起做。

2. **运行期实体分配回流到 RNG 种子**（MAJOR，UNSURE 可达性）。
   `src/ballistic-system.ts` 未排序遍历里 `createTransformEntity(ripple)`，
   `src/splash-system.ts` 未排序遍历里 `dispose()`。elics 池是 LIFO，创建/释放顺序决定
   后续实体 index，而 index 是 `deriveStreamSeed` 的输入。
   `plan/s1r-order-dependencies.md:186` 把它判为「纯表现池」，**与事实不符，需要改**。
   作者的全查询反序实验未触发它（5 份基线仍 IDENTICAL），实际可达性未证实。

3. `src/game-rng.ts` 的 `setValue` 无 `active` 校验，对已 dispose 实体调用会写进复用槽位
   （当前无调用路径）。
4. `src/shell-hit-system.ts` 里 `this.sortedCores` 被两个调用点共用（`coresInOrder` 是别名），
   循环内再收集即静默损坏。
5. `src/cannon-aim-system.ts` 用 Set 取第一个决定拖拽炮台，多点触控下有顺序依赖（基线无输入）。
6. `src/game-rng.ts` 的 `stepState` 每次返回新对象（update 内分配）；
   `src/entity-order.ts` 每帧 `sort` 分配。
7. 三条伤害路径的 stamp 与 Health 写入顺序不一致：`shell-hit-system` 先 stamp 后扣血，
   `laser-cycle-system` / `chief-death-light-system` 反之。今天无害（死亡统一由
   ShellHitSystem 的死亡清扫接管），将来某路径同步 kill 就会出问题。
8. `plan/fixture/harness.mjs` 硬编码端口 8081；`playwright` 是传递依赖、未列入 package.json。
9. `plan/baseline/run-baseline.mjs` 会覆盖"改造前"基线；没有 pre-s1r 与当前基线的差异守卫
   （已知节奏已变，"玩法零变化"本来就不成立，守卫应该是差异报告而不是断言一致）。
10. S1R-3 / S1R-4（反序扰动实验）是一次性实验，未形成可复跑夹具开关。

## 我的工作方式（必须遵守）

- 先侦察、再动手。不猜行号、不凭记忆写代码位置。
- 有歧义就摊开讲，列出多种解读和各自代价，**不要沉默地替我单选**。
- 改动尽量小、可回滚；每阶段一个独立 commit，commit message 带阶段号。
- 说结论也说依据。错了当场认。
- 引入第三方依赖必须主动交代来源/版本/是否 patch。**本计划零新增依赖**，
  `solveIntercept`（`src/shell-launch.ts`）是项目内既有函数，直接复用。
- 所有结论要实证：给我可检验的证据（命令输出、脚本退出码、状态 dump），
  不要只说"已完成"。

## 验证纪律（本轮刚被强化，别退回旧习惯）

- **先 `npm run --if-present typecheck`**，再测任何东西。
- 跑全部守卫：`for f in plan/verify/*.mjs; do node "$f"; done`。
  01-08 现在有 **281 条断言**，任何几何/弹道参数漂移都会让它们 exit 非 0。
  **这些断言里的期望值是当前实算结果，改了参数就要同步更新文档表格与断言值**，
  不能只改一边。
- `node plan/verify/09-citation-check.mjs` 与 `node plan/verify/10-prompt-citation-check.mjs`
  守文档行号引用。**你改 `src/` 会让行号后移，必须同步更新文档引用与 09 的 anchors 清单**，
  否则守卫会 FAIL（这不是误报）。
- 写新守卫时：断言必须**可证伪**。做法是注入对应 bug，确认守卫 exit 非 0，再恢复。
  "脚本 PASS" 本身不是证据。
- 夹具必须 `import.meta.env.DEV` 门控；`npm run build` 后 grep 产物确认无残留
  （`__hdFixture` / `drawGameRandom` / `clearAllAttribution` / `previewGameStreamDetailed` /
  `S1RProbe` / `spawnAt` / `forceFire` / `bootBattle` 命中数必须全 0）。
- 行为基线：`HD_BASELINE_DIR=<临时目录> node plan/baseline/run-baseline.mjs` 与
  `run-s1-baselines.mjs` 可把基线录到别处，便于比对改动前后的 sha256。
  **S2 会大幅改变战斗行为，基线必然变化** —— 这是预期的，但要如实报告变了哪些字段。

## S2 验收（来自 plan/execute-prompt.md，逐条都要 dump 证据）

| # | 标准 | 检验 |
|---|---|---|
| S2-1 | V1 无敌人攻击 + 无操作 → 全程零开火 | 统计守方 `fire()` 调用次数 = 0 |
| S2-2 | V2 锁定第一个攻击者，被其他敌人打不换目标 | 两敌人先后命中同一炮台，`targetIndex` 只在首次变化 |
| S2-3 | V3 手动锁定无视后续挨打；目标死后规则 2 才恢复 | 锁 A → B 打炮台 → `targetIndex` 仍为 A；A 死后 B 再打才锁 B |
| S2-4 | V4 射程外不可锁 | 目标 > 7.5 m → `targetIndex === -1` |
| S2-5 | 8 条状态迁移逐条覆盖 | 每条一个场景，dump 迁移前后状态；缺一条即不通过 |
| S2-6 | 拖拽接管：拖拽期间自动攻击暂停 | 锁定状态下开始拖拽，dump 零开火；松手后按结果结算 |
| S2-7 | 目标移动时锁定跟随活体 | 目标移动后 `targetIndex` 仍指向同一实体，且每帧校验生效 |
| S2-8 | WP6 抽象校验：规则层能容纳区域型武器 | 代码走查：`targetIndex` 可退化为「无目标 + 指定空域」，**不实现散蛋炮** |
| S2-9 | `npm run typecheck` + 两个引用守卫通过 | 退出码 0 |

追加两条（来自本轮审核）：
| S2-10 | `DamageAttribution.unattributed` 全程为 0 | dump 全部核心，确认无漏归因的伤害路径 |
| S2-11 | 跨局重置后规则 2 重新生效 | 挨打 → 新一局 → 不挨打时 `targetIndex === -1`；挨打后能重新锁定 |

## 阶段纪律

- 一次会话只做一个阶段（除非决策 2 选了合并）。做完就停，报告验收结果，不要顺手做下一阶段。
- 验收不通过就**不要**进入下一阶段，也不要为了通过而放宽标准。失败就如实报告失败在哪一条。
- 每阶段结束：typecheck → 阶段验收 → 全部守卫（含更新后的行号引用）→ 追加
  `.workbuddy/memory/YYYY-MM-DD.md` → 报告。
- 部署用 `npm run deploy`（前台），部署后必须外网校验：新主包文件名、`firstAttackerIndex`
  等新标识符已上线、夹具标识符命中 0。
```
