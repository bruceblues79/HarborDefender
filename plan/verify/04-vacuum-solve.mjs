// 方案 A 落地前的最后验算：守方改走真空解算（drag 0 + solveIntercept）
// 能否覆盖整个 R = 7.5 m 射程球，且仰角落在 0-80° 射界内。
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
