// 方案 A 落地前的最后验算：守方改走真空解算（drag 0 + solveIntercept）
// 能否覆盖整个 R = 7.5 m 射程球，且仰角落在 0-80° 射界内。
//
// 守卫语义见 _guard.mjs。断言块在文件末尾，独立重算关键量。
import { expectInvariant, expectValue, expectCount, finish } from './_guard.mjs';

const G = 15; // level-config.ts:554
const HS = 10; // 复用 COMBAT.pirateShellSpeed（level-config.ts:665）
const R = 7.5;
const PITCH_MIN = 0;
const PITCH_MAX = 80;
const MUZZLE_Y = 0.8 + 0.04 + 0.156; // 0.996
const MUZZLE_Z = -1.3 - 0.2; // -1.5
const SLOT_X = [-0.75, 0, 0.75];

// 目标高度（敌核世界 y）
const HEIGHTS = [
  { n: '海面/船核', y: 1.04 },
  { n: '扑翼机核', y: 2.3 },
  { n: '轰炸机核', y: 3.3 },
  { n: 'Boss 激光核', y: 0.675 + 1.32 * 1.5 },
];

console.log('=== 1. 射程球内最坏点：仰角是否落在 0-80° ===');
console.log(`水平速度固定 ${HS} m/s（solveIntercept 的 horizontalSpeed），g=${G}\n`);
let globalWorst = { elev: 0 };
let failures = 0;
for (const h of HEIGHTS) {
  let worstElev = -Infinity;
  let minElev = Infinity;
  let worstTau = 0;
  let minTau = Infinity;
  let n = 0;
  for (const sx of SLOT_X) {
    // 在射程球与该高度平面的交圆上取最坏点（最远水平距离）
    const dy = h.y - MUZZLE_Y;
    const horizMax = Math.sqrt(Math.max(0, R * R - dy * dy));
    if (horizMax <= 0) {
      console.log(`${h.n.padEnd(12)} 高度差 ${dy.toFixed(2)} m 超出射程球 —— 不可达`);
      failures++;
      continue;
    }
    for (let frac = 0.05; frac <= 1.0001; frac += 0.05) {
      const d = horizMax * frac;
      const tau = d / HS;
      const vy = dy / tau + 0.5 * G * tau;
      const elev = (Math.atan2(vy, HS) * 180) / Math.PI;
      const v0 = Math.hypot(HS, vy);
      n++;
      if (elev > worstElev) worstElev = elev;
      if (elev < minElev) minElev = elev;
      if (tau > worstTau) worstTau = tau;
      if (tau < minTau) minTau = tau;
      if (elev > globalWorst.elev) globalWorst = { elev, h: h.n, d, v0 };
      if (elev < PITCH_MIN || elev > PITCH_MAX) failures++;
    }
  }
  console.log(
    `${h.n.padEnd(12)} dy=${(h.y - MUZZLE_Y).toFixed(2).padStart(6)} m | 水平可达 ${Math.sqrt(Math.max(0, R * R - (h.y - MUZZLE_Y) ** 2)).toFixed(2)} m | 仰角 ${minElev.toFixed(1)}°–${worstElev.toFixed(1)}° | 飞行 ${minTau.toFixed(2)}–${worstTau.toFixed(2)} s | 样本 ${n}`,
  );
}
console.log(
  `\n全局最陡仰角 ${globalWorst.elev.toFixed(1)}°（${globalWorst.h}，水平 ${globalWorst.d.toFixed(2)} m，实际初速 ${globalWorst.v0.toFixed(2)} m/s）`,
);
console.log(`越射界样本数 = ${failures}  ${failures === 0 ? '→ 全射程球可解' : '→ 有不可解点'}`);

console.log('\n=== 2. 提前量：目标在飞行时间内走多远 ===');
const SPEED = 0.4; // components.ts:79
const CORES = [
  { n: '海盗船', r: 0.5 * 0.75 },
  { n: '轰炸机', r: 0.5 * 0.75 },
  { n: '扑翼机', r: 0.5 * 0.75 },
  { n: 'Boss 炮塔', r: 0.3 * 0.75 },
];
for (const c of CORES) {
  const tauMax = 7.5 / HS;
  const tauMin = 3.1 / HS;
  console.log(
    `${c.n.padEnd(8)} 有效命中半径 ${c.r.toFixed(3)} m | 飞行 ${tauMin.toFixed(2)}–${tauMax.toFixed(2)} s | 不打提前量的位移 ${(SPEED * tauMin).toFixed(3)}–${(SPEED * tauMax).toFixed(3)} m | ${SPEED * tauMax > c.r ? '会脱靶 → 必须打提前量' : '仍在命中圈内'}`,
  );
}

console.log('\n=== 3. 规则 2 单目标对决（必中，R=7.5 覆盖全部开火线）===');
const PERIOD = 2.5 + (0.2 + 0.5) / 2; // 2.85 s
const OUT = { 'pirate-ship': 20, bombardier: 25, ornithopter: 25, 'islewrath-turret': 2 };
const IN = { 'pirate-ship': 9, bombardier: 6, ornithopter: 3.6, 'islewrath-turret': 16 };
const EINT = { 'pirate-ship': 3.0, bombardier: 2.0, ornithopter: 1.2, 'islewrath-turret': 3.0 };
console.log('炮台 100 血 / 敌人 100 血，单炮对单目标\n');
for (const k of Object.keys(OUT)) {
  const shots = Math.ceil(100 / OUT[k]);
  const t = shots * PERIOD;
  const taken = Math.floor(t / EINT[k]) * IN[k];
  console.log(
    `${k.padEnd(18)} ${String(shots).padStart(3)} 发 / ${t.toFixed(1).padStart(6)} s 击杀 | 期间挨 ${Math.floor(t / EINT[k])} 发 = ${taken.toFixed(1)} 伤害 | 炮台剩 ${(100 - taken).toFixed(1)} | ${taken >= 100 ? '炮台先死' : '炮台赢'}`,
  );
}

console.log('\n=== 4. 火力预算：旧（无条件开火）vs 新（事件驱动）===');
const OLD_HIT = 0.6; // 12-21 笔记里的手动/自动命中率量级，仅作对照
console.log(`单炮周期 ${PERIOD.toFixed(2)} s`);
for (const [k, dmg] of Object.entries(OUT)) {
  const perGun = dmg / PERIOD;
  console.log(
    `${k.padEnd(18)} 单炮必中 ${perGun.toFixed(2)} DPS | 旧口径(命中率 ${(OLD_HIT * 100).toFixed(0)}%) ${(perGun * OLD_HIT).toFixed(2)} DPS | 三炮集火必中 ${(perGun * 3).toFixed(2)} DPS → 击杀 100 血 ${(100 / (perGun * 3)).toFixed(1)} s`,
  );
}
console.log('\n敌方选目标是均匀随机重掷（free-lock-target-system.ts:62-86）');
for (const n of [3, 5, 8, 12]) {
  console.log(
    `  敌人 ${String(n).padStart(2)} 个 → 单炮被选 ${(100 / n).toFixed(1)}% | 三炮至少一门挨打 ${(100 * (1 - Math.pow(1 - 1 / n, 3))).toFixed(1)}%`,
  );
}

// ── 守卫断言（独立重算）──────────────────────────────────────────────

/** 扫描射程球内每个采样点，返回越射界样本数与最陡仰角。 */
function scanRangeSphere() {
  let out = 0;
  let steepest = { elev: -Infinity };
  for (const h of HEIGHTS) {
    const dy = h.y - MUZZLE_Y;
    const horizMax = Math.sqrt(Math.max(0, R * R - dy * dy));
    for (const sx of SLOT_X) {
      for (let frac = 0.05; frac <= 1.0001; frac += 0.05) {
        const d = horizMax * frac;
        const tau = d / HS;
        const vy = dy / tau + 0.5 * G * tau;
        const elev = (Math.atan2(vy, HS) * 180) / Math.PI;
        if (elev > steepest.elev) steepest = { elev, h: h.n, d, v0: Math.hypot(HS, vy) };
        if (elev < PITCH_MIN || elev > PITCH_MAX) out++;
      }
    }
  }
  return { out, steepest };
}

// 文档 §3.3：初次扫描有 3 个 81.2° 的越界样本，全部落在水平 d = 0.36 m，
// 敌人最近泊位 3.1 m —— 几何不可达，不是漏洞（05-near-field.mjs 排除后为 0）。
const scan = scanRangeSphere();
expectCount('§3.3 全射程球扫描越射界样本数', scan.out, 3);
expectValue('§3.3 全局最陡仰角', scan.steepest.elev, 81.2, 0.06);
expectValue('§3.3 最陡样本水平距离', scan.steepest.d, 0.36, 0.02);
expectValue('§3.3 最陡样本实际初速', scan.steepest.v0, 65.6, 0.06);
expectInvariant(
  '§3.3 越射界样本全在近场不可达域（d < 3.1 m）',
  scan.steepest.d < 3.1,
  `实际 ${scan.steepest.d.toFixed(2)} m`,
);

// 文档 §3.6 提前量：飞行 0.31–0.75 s × 0.4 m/s = 位移 0.124–0.300 m。
const tauMin = 3.1 / HS;
const tauMax = R / HS;
expectValue('§3.6 最短飞行时间', tauMin, 0.31, 0.006);
expectValue('§3.6 最长飞行时间', tauMax, 0.75, 0.006);
expectValue('§3.6 最小位移', SPEED * tauMin, 0.124, 0.002);
expectValue('§3.6 最大位移', SPEED * tauMax, 0.3, 0.002);

// S3-5 的依据：Boss 炮塔有效半径 0.225 m < 最大位移 0.300 m → 必须打提前量。
const bossTurretRadius = 0.3 * 0.75;
const commonRadius = 0.5 * 0.75;
expectValue('§3.6 Boss 炮塔有效命中半径', bossTurretRadius, 0.225, 0.001);
expectValue('§3.6 普通敌核有效命中半径', commonRadius, 0.375, 0.001);
expectInvariant(
  'S3-5 依据：Boss 炮塔不打提前量会脱靶',
  SPEED * tauMax > bossTurretRadius,
  `位移 ${(SPEED * tauMax).toFixed(3)} m vs 半径 ${bossTurretRadius.toFixed(3)} m`,
);
expectInvariant(
  '§3.6 普通敌核不打提前量仍在命中圈内',
  SPEED * tauMax <= commonRadius,
  `位移 ${(SPEED * tauMax).toFixed(3)} m vs 半径 ${commonRadius.toFixed(3)} m`,
);

// 文档 §3.4 规则 2 单目标对决 —— Q2 的直接依据。
const expectedDuel = {
  'pirate-ship': { shots: 5, t: 14.3, taken: 36.0, left: 64.0 },
  bombardier: { shots: 4, t: 11.4, taken: 30.0, left: 70.0 },
  ornithopter: { shots: 4, t: 11.4, taken: 32.4, left: 67.6 },
  'islewrath-turret': { shots: 50, t: 142.5, taken: 752.0, left: -652.0 },
};
for (const k of Object.keys(OUT)) {
  const shots = Math.ceil(100 / OUT[k]);
  const t = shots * PERIOD;
  const taken = Math.floor(t / EINT[k]) * IN[k];
  const e = expectedDuel[k];
  expectCount(`§3.4 ${k} 击杀所需发数`, shots, e.shots);
  expectValue(`§3.4 ${k} 击杀耗时`, t, e.t, 0.06);
  expectValue(`§3.4 ${k} 期间承受伤害`, taken, e.taken, 0.06);
  expectValue(`§3.4 ${k} 炮台剩余`, 100 - taken, e.left, 0.06);
}

// Q2 依据：Boss 炮塔是唯一「规则 2 锁上去必输」的目标。
for (const k of Object.keys(OUT)) {
  const t = Math.ceil(100 / OUT[k]) * PERIOD;
  const taken = Math.floor(t / EINT[k]) * IN[k];
  const wins = taken < 100;
  if (k === 'islewrath-turret') {
    expectInvariant('Q2 依据：规则 2 锁 Boss 炮塔必输', !wins, `承受 ${taken.toFixed(1)} 伤害`);
  } else {
    expectInvariant(`§3.4 规则 2 锁 ${k} 炮台赢`, wins, `承受 ${taken.toFixed(1)} 伤害`);
  }
}

// 文档 §3.5 火力预算。
const expectedDps = {
  'pirate-ship': { perGun: 7.02, focus: 21.05, kill: 4.8 },
  bombardier: { perGun: 8.77, focus: 26.32, kill: 3.8 },
  ornithopter: { perGun: 8.77, focus: 26.32, kill: 3.8 },
  'islewrath-turret': { perGun: 0.7, focus: 2.11, kill: 47.5 },
};
for (const [k, dmg] of Object.entries(OUT)) {
  const perGun = dmg / PERIOD;
  const e = expectedDps[k];
  expectValue(`§3.5 ${k} 单炮必中 DPS`, perGun, e.perGun, 0.006);
  expectValue(`§3.5 ${k} 三炮集火 DPS`, perGun * 3, e.focus, 0.006);
  expectValue(`§3.5 ${k} 击杀 100 血耗时`, 100 / (perGun * 3), e.kill, 0.06);
}
expectValue('§3.4 单炮射击周期', PERIOD, 2.85, 0.001);

finish('04-vacuum-solve');
