// 规则2 的单目标对决：必中假设下，一门炮 vs 一个敌人
//
// 守卫语义见 _guard.mjs。本脚本是文档 §3.4 与 Q2 决策的直接依据。
// 与 04-vacuum-solve.mjs §3 段互为交叉验证（两者用同一组常量但独立计算）。
import { expectInvariant, expectValue, expectCount, finish } from './_guard.mjs';

const cannonPeriod = 2.5 + (0.2+0.5)/2;      // 2.85 s
const DM_OUT = { 'pirate-ship':20, 'bombardier':25, 'ornithopter':25, 'islewrath-turret':2 };
const DM_IN  = { 'pirate-ship':9,  'bombardier':6,  'ornithopter':3.6,'islewrath-turret':16 };
const ENEMY_PERIOD = { 'pirate-ship':3.0, 'bombardier':2.0, 'ornithopter':1.2, 'islewrath-turret':3.0 };
console.log('=== 规则2 单炮单目标对决（必中，敌人已在开火线上）===');
console.log('炮台 100 血, 敌人 100 血\n');
for (const k of Object.keys(DM_OUT)) {
  const shotsToKillEnemy = Math.ceil(100 / DM_OUT[k]);
  const tKillEnemy = shotsToKillEnemy * cannonPeriod;
  const enemyShots = Math.floor(tKillEnemy / ENEMY_PERIOD[k]);
  const dmgTaken = enemyShots * DM_IN[k];
  console.log(`${k.padEnd(18)} 炮 ${shotsToKillEnemy} 发 / ${tKillEnemy.toFixed(1)}s 击杀 | 期间挨 ${enemyShots} 发 = ${dmgTaken.toFixed(1)} 伤害 | 炮台剩余 ${(100-dmgTaken).toFixed(1)} | ${dmgTaken>=100?'炮台先死':'炮台赢'}`);
}
console.log('\n=== 敌方目标选择是均匀随机重掷（free-lock-target-system）===');
console.log('3 门炮 / N 个敌人：每门炮被选中的期望概率 = 1/N');
for (const n of [3,5,8,12]) {
  console.log(`N=${String(n).padStart(2)}  单炮被选概率 ${(100/n).toFixed(1)}%  三炮至少一门被打概率 ${(100*(1-Math.pow(1-1/n,3))).toFixed(1)}%`);
}

// ── 守卫断言（独立重算）──────────────────────────────────────────────

expectValue('§3.4 单炮射击周期', cannonPeriod, 2.85, 0.001);

// 文档 §3.4 规则 2 单目标对决表。
const expectedDuel = {
  'pirate-ship': { shots: 5, t: 14.3, enemyShots: 4, taken: 36.0, left: 64.0 },
  bombardier: { shots: 4, t: 11.4, enemyShots: 5, taken: 30.0, left: 70.0 },
  ornithopter: { shots: 4, t: 11.4, enemyShots: 9, taken: 32.4, left: 67.6 },
  'islewrath-turret': { shots: 50, t: 142.5, enemyShots: 47, taken: 752.0, left: -652.0 },
};
for (const k of Object.keys(DM_OUT)) {
  const shots = Math.ceil(100 / DM_OUT[k]);
  const t = shots * cannonPeriod;
  const enemyShots = Math.floor(t / ENEMY_PERIOD[k]);
  const taken = enemyShots * DM_IN[k];
  const e = expectedDuel[k];
  expectCount(`§3.4 ${k} 击杀所需发数`, shots, e.shots);
  expectValue(`§3.4 ${k} 击杀耗时`, t, e.t, 0.06);
  expectCount(`§3.4 ${k} 期间敌人开火次数`, enemyShots, e.enemyShots);
  expectValue(`§3.4 ${k} 期间承受伤害`, taken, e.taken, 0.06);
  expectValue(`§3.4 ${k} 炮台剩余`, 100 - taken, e.left, 0.06);
}

// Q2 依据：只有 Boss 炮塔会让炮台先死。
for (const k of Object.keys(DM_OUT)) {
  const t = Math.ceil(100 / DM_OUT[k]) * cannonPeriod;
  const taken = Math.floor(t / ENEMY_PERIOD[k]) * DM_IN[k];
  if (k === 'islewrath-turret') {
    expectInvariant('Q2 依据：规则 2 锁 Boss 炮塔 → 炮台先死', taken >= 100, `承受 ${taken.toFixed(1)}`);
  } else {
    expectInvariant(`§3.4 规则 2 锁 ${k} → 炮台赢`, taken < 100, `承受 ${taken.toFixed(1)}`);
  }
}

// 文档 §3.5 末段：敌方选目标均匀随机重掷。
const expectedPick = { 3: [33.3, 70.4], 5: [20.0, 48.8], 8: [12.5, 33.0], 12: [8.3, 23.0] };
for (const n of [3, 5, 8, 12]) {
  const [eOne, eAny] = expectedPick[n];
  expectValue(`§3.5 N=${n} 单炮被选概率`, 100 / n, eOne, 0.06);
  expectValue(`§3.5 N=${n} 三炮至少一门挨打`, 100 * (1 - Math.pow(1 - 1 / n, 3)), eAny, 0.06);
}

// 不变量：敌人越多，单炮被选概率越低 —— ENDLESS 压力曲线的形状前提。
let prev = Infinity;
for (const n of [3, 5, 8, 12]) {
  const p = 100 / n;
  expectInvariant(`N=${n} 单炮被选概率随敌人数单调下降`, p < prev, `${prev.toFixed(1)}% → ${p.toFixed(1)}%`);
  prev = p;
}

finish('07-rule2-duel');
