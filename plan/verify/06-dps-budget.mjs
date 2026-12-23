// 必中后的确定火力 vs 现行（带命中折扣）
//
// 守卫语义见 _guard.mjs。断言块在文件末尾，独立重算关键量。
import { expectInvariant, expectValue, finish } from './_guard.mjs';

const interval = 2.5, jmin = 0.2, jmax = 0.5;
const avg = interval + (jmin + jmax) / 2;
const DM = { 'pirate-ship': 20, 'bombardier': 25, 'ornithopter': 25, 'islewrath-turret': 2, 'islewrath-chief': 2 };
console.log(`单炮平均射击周期 = ${avg.toFixed(2)} s`);
console.log('\n=== 必中（命中率 100%）下的确定 DPS ===');
for (const [k, dmg] of Object.entries(DM)) {
  const one = dmg / avg;
  console.log(`${k.padEnd(18)} 单炮 ${one.toFixed(2)} DPS | 3 炮集火同目标 ${(one*3).toFixed(2)} DPS | 击杀 100 血耗时 ${(100/(one*3)).toFixed(1)} s`);
}
console.log('\n=== 命中率折扣对照（3 炮集火海盗船）===');
for (const hr of [1.0, 0.8, 0.6, 0.4]) {
  const dps = 3 * 20 / avg * hr;
  console.log(`命中率 ${(hr*100).toFixed(0)}% -> ${dps.toFixed(2)} DPS, 击杀一艘 ${(100/dps).toFixed(1)} s`);
}
console.log('\n=== 敌方单次攻击的伤害交换比（必中后）===');
const enemy = { 'pirate-ship': 9, 'bombardier': 6, 'ornithopter': 3.6, 'islewrath-turret': 16 };
const back = { 'pirate-ship': 20, 'bombardier': 25, 'ornithopter': 25, 'islewrath-turret': 2 };
for (const k of Object.keys(enemy)) {
  console.log(`${k.padEnd(18)} 敌打炮 ${enemy[k]}  vs  炮打敌 ${back[k]}  交换比 ${(back[k]/enemy[k]).toFixed(2)}`);
}

// ── 守卫断言（独立重算）──────────────────────────────────────────────

// 单炮周期是所有 DPS 数字的分母 —— 与 04-vacuum-solve.mjs / 07-rule2-duel.mjs 交叉。
expectValue('§3.5 单炮平均射击周期', avg, 2.85, 0.001);
expectValue('周期下界 interval+jmin', interval + jmin, 2.7, 0.001);
expectValue('周期上界 interval+jmax', interval + jmax, 3.0, 0.001);

// 文档 §3.5「火力预算」表。
const expectedDps = {
  'pirate-ship': { one: 7.02, focus: 21.05, kill: 4.8 },
  bombardier: { one: 8.77, focus: 26.32, kill: 3.8 },
  ornithopter: { one: 8.77, focus: 26.32, kill: 3.8 },
  'islewrath-turret': { one: 0.7, focus: 2.11, kill: 47.5 },
  'islewrath-chief': { one: 0.7, focus: 2.11, kill: 47.5 },
};
for (const [k, dmg] of Object.entries(DM)) {
  const one = dmg / avg;
  const e = expectedDps[k];
  expectValue(`§3.5 ${k} 单炮必中 DPS`, one, e.one, 0.006);
  expectValue(`§3.5 ${k} 三炮集火 DPS`, one * 3, e.focus, 0.006);
  expectValue(`§3.5 ${k} 击杀 100 血耗时`, 100 / (one * 3), e.kill, 0.06);
}

// 命中率折扣对照（文档未逐项引用，但 S4 平衡重标定要用）。
const expectedDiscount = [
  [1.0, 21.05, 4.8],
  [0.8, 16.84, 5.9],
  [0.6, 12.63, 7.9],
  [0.4, 8.42, 11.9],
];
for (const [hr, eDps, eKill] of expectedDiscount) {
  const dps = (3 * 20) / avg * hr;
  expectValue(`命中率 ${hr * 100}% 三炮集火 DPS`, dps, eDps, 0.006);
  expectValue(`命中率 ${hr * 100}% 击杀耗时`, 100 / dps, eKill, 0.06);
}

// 伤害交换比 —— Q2 依据：Boss 炮塔是唯一交换比 < 1 的目标。
const expectedRatio = {
  'pirate-ship': 2.22,
  bombardier: 4.17,
  ornithopter: 6.94,
  'islewrath-turret': 0.13,
};
for (const k of Object.keys(enemy)) {
  const ratio = back[k] / enemy[k];
  expectValue(`交换比 ${k}`, ratio, expectedRatio[k], 0.006);
  if (k === 'islewrath-turret') {
    expectInvariant('Q2 依据：Boss 炮塔交换比 < 1（规则 2 锁上去纯亏）', ratio < 1, `实际 ${ratio.toFixed(2)}`);
  } else {
    expectInvariant(`规则 2 锁 ${k} 交换比 > 1`, ratio > 1, `实际 ${ratio.toFixed(2)}`);
  }
}

// 不变量：必中 DPS 必须严格高于 60% 命中率的旧口径，否则 S3 的必中改造没有收益。
for (const [k, dmg] of Object.entries(DM)) {
  const one = dmg / avg;
  expectInvariant(`${k} 必中 DPS > 旧口径 60%`, one > one * 0.6);
}

finish('06-dps-budget');
