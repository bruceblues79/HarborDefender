// 必中的三条实现路径 —— 数值可行性
//
// 守卫语义见 _guard.mjs。路径 B 的「现有射程上限」原本是**硬编码打印字符串**，
// 与实算脱钩；本文件末尾改为实算复核，防止路径 B 的数字静默漂移。
import { expectInvariant, expectValue, finish } from './_guard.mjs';

const G = 15;
// 停泊带距离范围（炮口 z=-1.3，目标 z -8.0..-4.6，高度 1.04 / 2.3 / 3.3）
const pivotY = 0.996;
const cases = [
  { n:'海盗船近停', d:3.30, h:1.04-pivotY },
  { n:'海盗船远停', d:6.70, h:1.04-pivotY },
  { n:'扑翼机近停', d:3.50, h:2.30-pivotY },
  { n:'扑翼机远停', d:5.45, h:2.30-pivotY },
  { n:'轰炸机近停', d:3.35, h:3.30-pivotY },
  { n:'轰炸机远停', d:4.90, h:3.30-pivotY },
];
console.log('=== 路径A：守方改用敌方同款 solveIntercept（drag 0，水平速度固定）===');
console.log('水平速度 = COMBAT.pirateShellSpeed = 10 m/s\n');
for (const hs of [10]) {
  for (const c of cases) {
    const tau = c.d / hs;
    const vy = c.h / tau + 0.5 * G * tau;
    const v0 = Math.hypot(hs, vy);
    const elev = Math.atan2(vy, hs) * 180 / Math.PI;
    console.log(`${c.n.padEnd(12)} d=${c.d.toFixed(2)} h=${c.h.toFixed(2)} 飞行 ${tau.toFixed(2)}s  vy=${vy.toFixed(2)}  实际初速 ${v0.toFixed(2)} m/s  仰角 ${elev.toFixed(1)}°`);
  }
}
console.log('\n=== 路径B：保持 v0=16 + drag 1.0（现行），改写带阻力解算器 ===');
console.log('现有射程上限（我上一轮验算）：海面 8.45 / 扑翼机高度 7.45 / 轰炸机高度 6.50 m');
console.log('停泊带最远需求：6.70 / 5.45 / 4.90 m —— 全部在上限内，余量 1.75 / 2.00 / 1.60 m');
console.log('\n=== 路径C：判定式必中（开火即结算，弧线纯装饰）===');
console.log('射程必须显式定义 —— 现在没有 maxRange 常量（已 grep 全项目，无 range 字段）');
console.log('现射程是弹道的隐式结果：v0=16, drag=1.0, g=15 + 射界 ±45°/0-80°');

// ── 守卫断言 ────────────────────────────────────────────────────────

// 路径 A：真空解算六个典型泊位的飞行时间 / 实际初速 / 仰角。
const expectedPathA = {
  '海盗船近停': { tau: 0.33, v0: 10.33, elev: 14.6 },
  '海盗船远停': { tau: 0.67, v0: 11.22, elev: 27.0 },
  '扑翼机近停': { tau: 0.35, v0: 11.85, elev: 32.4 },
  '扑翼机远停': { tau: 0.55, v0: 11.92, elev: 32.9 },
  '轰炸机近停': { tau: 0.34, v0: 13.72, elev: 43.2 },
  '轰炸机远停': { tau: 0.49, v0: 13.05, elev: 40.0 },
};
const HS = 10;
for (const c of cases) {
  const tau = c.d / HS;
  const vy = c.h / tau + 0.5 * G * tau;
  const v0 = Math.hypot(HS, vy);
  const elev = (Math.atan2(vy, HS) * 180) / Math.PI;
  const e = expectedPathA[c.n];
  expectValue(`路径A ${c.n} 飞行时间`, tau, e.tau, 0.006);
  expectValue(`路径A ${c.n} 实际初速`, v0, e.v0, 0.006);
  expectValue(`路径A ${c.n} 仰角`, elev, e.elev, 0.06);
  expectInvariant(`路径A ${c.n} 仰角在 0-80° 射界内`, elev >= 0 && elev <= 80, `${elev.toFixed(1)}°`);
}

// 路径 B：现行带阻力弹道的可达上限 —— **实算复核**（原本只是硬编码字符串）。
// 与 01-firing-arc.mjs 段 5、03-range-7p5-margin.mjs 段 2 同式。
const V0 = 16;
const K = 1.0;
const G_DRAG = 15;
function reachAtHeight(h) {
  let best = 0;
  for (let deg = 0; deg <= 80; deg += 0.1) {
    const r = (deg * Math.PI) / 180;
    const vx = V0 * Math.cos(r);
    const vy = V0 * Math.sin(r);
    if (vx <= 0) continue;
    let lastX = -1;
    for (let t = 0; t <= 6; t += 0.002) {
      const e = Math.exp(-K * t);
      const x = (vx / K) * (1 - e);
      const y = ((vy + G_DRAG / K) / K) * (1 - e) - (G_DRAG / K) * t;
      if (y >= h) lastX = x;
      else if (lastX >= 0 && t > 0.2) break;
    }
    if (lastX > best) best = lastX;
  }
  return best;
}

// 路径 B 打印的三个可达上限与三个余量。
const pathB = [
  { n: '海面', h: 1.04 - pivotY, reach: 8.45, need: 6.7, margin: 1.75 },
  { n: '扑翼机高度', h: 2.3 - pivotY, reach: 7.45, need: 5.45, margin: 2.0 },
  { n: '轰炸机高度', h: 3.3 - pivotY, reach: 6.5, need: 4.9, margin: 1.6 },
];
for (const row of pathB) {
  const actual = reachAtHeight(row.h);
  expectValue(`路径B ${row.n} 现行可达上限（实算）`, actual, row.reach, 0.03);
  expectValue(`路径B ${row.n} 余量（实算）`, actual - row.need, row.margin, 0.03);
  expectInvariant(
    `路径B ${row.n} 停泊带最远需求在可达上限内`,
    actual > row.need,
    `可达 ${actual.toFixed(2)} m > 需求 ${row.need.toFixed(2)} m`,
  );
}

// 路径 C（已选定的 D6 方案）的前置事实：射程目前是弹道的隐式结果，没有显式常量。
// S2 必须新增显式射程属性 —— 这里断言「射程球 7.5 m 高于现行轰炸机可达上限」，
// 提醒 S3 必须重画弧线，否则 7.5 m 射程球在轰炸机高度是假的。
const bombardierReach = reachAtHeight(3.3 - pivotY);
expectInvariant(
  '路径C 前置：7.5 m 射程球在轰炸机高度超出现行弧线（S3 必须重画）',
  bombardierReach < 7.5,
  `现行 ${bombardierReach.toFixed(2)} m，缺口 ${(7.5 - bombardierReach).toFixed(2)} m`,
);

finish('08-solve-paths');
