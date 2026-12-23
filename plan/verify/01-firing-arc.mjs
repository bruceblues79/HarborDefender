// 守方火控可达性验算。
// 弹道闭环与 ballistic-system.ts / trajectory-preview-system.ts 同式：
//   x(t) = (vx/k)(1-e^{-kt})，y(t) = ((vy+g/k)/k)(1-e^{-kt}) - (g/k)t
//   v0 = COMBAT.shellSpeed = 16，k = COMBAT.shellDrag = 1.0，g = COMBAT.gravity = 15
//
// 守卫语义见 _guard.mjs：越射界/不可达是设计不变量，
// 具体数值是文档 §3 引用的数字，漂移即文档失真。
import { expectInvariant, expectValue, expectCount, finish } from './_guard.mjs';

const V0 = 16;
const K = 1.0;
const G = 15;
const PITCH_MIN = 0;
const PITCH_MAX = 80;
const YAW_MAX = 45;

const pivotY = 0.8 + 0.04 + 0.156; // battle-setup 0.84 + cannon DIM.pivotY 0.156
const WALL_Z = -1.3; // WALL_CENTER_Z
const slots = [-0.75, 0, 0.75]; // DEFENSE_SLOTS

/** 炮弹在水平距离 d 处的高度（相对炮口），仰角 deg；射程不足返回 null。 */
function heightAt(d, deg) {
  const r = (deg * Math.PI) / 180;
  const vx = V0 * Math.cos(r);
  const vy = V0 * Math.sin(r);
  const arg = 1 - (d * K) / vx;
  if (arg <= 0) return null;
  const t = -Math.log(arg) / K;
  return ((vy + G / K) / K) * (1 - Math.exp(-K * t)) - (G / K) * t;
}

/**
 * 水平距离 d、目标高度差 h -> [PITCH_MIN, PITCH_MAX] 内的仰角解（低伸解优先）。
 * 无解返回 null。注意可达性对 d 非单调：太近仰角超上限，太远射程不够。
 */
function solvePitch(d, h) {
  let prev = null;
  for (let deg = PITCH_MIN; deg <= PITCH_MAX + 1e-9; deg += 0.05) {
    const y = heightAt(d, deg);
    if (y === null) break; // 再高仰角水平速度更小，更到不了
    const err = y - h;
    if (prev && Math.sign(prev.err) !== Math.sign(err)) {
      return prev.deg + ((0 - prev.err) / (err - prev.err)) * (deg - prev.deg);
    }
    prev = { err, deg };
  }
  return null;
}

console.log('=== 1. 可达距离区间（给定高度差 h，扫描全部 d，不提前 break）===');
for (const h of [-0.4, 0, 0.044, 0.5, 0.67, 1.3, 1.66, 2.3, 2.304, 3.3]) {
  let dMin = null;
  let dMax = null;
  for (let d = 0.1; d <= 16; d += 0.05) {
    if (solvePitch(d, h) !== null) {
      if (dMin === null) dMin = d;
      dMax = d;
    }
  }
  console.log(
    `h=${h.toFixed(3).padStart(6)}m  可达水平距离 = ${
      dMin === null ? '完全不可达' : `[${dMin.toFixed(2)}, ${dMax.toFixed(2)}] m`
    }`,
  );
}

console.log('\n=== 2. 停泊带（敌人停稳后的位置，3 slot x 全网格）===');
const bands = [
  { n: 'pirate-ship', zMin: -8.0, zMax: -4.6, y: 0.66 + 0.38, xHalf: 1.7 },
  { n: 'bombardier', zMin: -6.2, zMax: -4.65, y: 3.3, xHalf: 1.7 },
  { n: 'ornithopter', zMin: -6.75, zMax: -4.8, y: 2.3, xHalf: 1.7 },
];
const bandResults = [];
for (const b of bands) {
  let worstYaw = 0;
  let pMin = 999;
  let pMax = -999;
  let noReach = 0;
  let outEnv = 0;
  let total = 0;
  let firstBad = '';
  for (const sx of slots) {
    for (let z = b.zMin; z <= b.zMax + 1e-9; z += 0.05) {
      for (let x = -b.xHalf; x <= b.xHalf + 1e-9; x += 0.05) {
        total++;
        const dx = x - sx;
        const dz = z - WALL_Z;
        const d = Math.hypot(dx, dz);
        const yaw = Math.abs(Math.atan2(-dx, -dz)) * (180 / Math.PI);
        worstYaw = Math.max(worstYaw, yaw);
        const p = solvePitch(d, b.y - pivotY);
        if (p === null) {
          noReach++;
          if (!firstBad) firstBad = `slot${sx} 目标(${x.toFixed(2)},${z.toFixed(2)}) d=${d.toFixed(2)}`;
          continue;
        }
        pMin = Math.min(pMin, p);
        pMax = Math.max(pMax, p);
        if (yaw > YAW_MAX || p < PITCH_MIN || p > PITCH_MAX) outEnv++;
      }
    }
  }
  console.log(
    `${b.n.padEnd(12)} 样本=${String(total).padStart(5)} 最大yaw=${worstYaw.toFixed(1)} 仰角=[${pMin.toFixed(1)},${pMax.toFixed(1)}] 不可达=${noReach} 越包络=${outEnv}${firstBad ? '  首个: ' + firstBad : ''}`,
  );
  bandResults.push({ n: b.n, total, noReach, outEnv, worstYaw, pMin, pMax });
}

console.log('\n=== 3. 开火走廊最坏点（敌人越过 fireLineZ 即可开火，此时仍在航行）===');
// 航线 (laneX, -11.4) -> (targetX, targetZ)。只需验 fireLineZ 处的极值点：
// 该处 f = (fireLineZ - SPAWN_Z)/(targetZ - SPAWN_Z)，x = laneX + (targetX-laneX)*f
const SPAWN_Z = -11.4;
const corridors = [
  { n: 'pirate-ship', fireLineZ: -8.0, zMin: -8.0, zMax: -4.6, y: 0.66 + 0.38 },
  { n: 'bombardier', fireLineZ: -6.2, zMin: -6.2, zMax: -4.65, y: 3.3 },
  { n: 'ornithopter', fireLineZ: -6.75, zMin: -6.75, zMax: -4.8, y: 2.3 },
];
const corridorResults = [];
for (const c of corridors) {
  let worstYaw = 0;
  let worstD = 0;
  let noReach = 0;
  let outEnv = 0;
  let total = 0;
  let firstBad = '';
  for (const sx of slots) {
    for (let laneX = -3.0; laneX <= 3.0 + 1e-9; laneX += 0.05) {
      for (let targetX = -1.7; targetX <= 1.7 + 1e-9; targetX += 0.05) {
        for (let targetZ = c.zMin; targetZ <= c.zMax + 1e-9; targetZ += 0.1) {
          const f = (c.fireLineZ - SPAWN_Z) / (targetZ - SPAWN_Z);
          const x = laneX + (targetX - laneX) * f;
          const z = c.fireLineZ;
          total++;
          const dx = x - sx;
          const dz = z - WALL_Z;
          const d = Math.hypot(dx, dz);
          const yaw = Math.abs(Math.atan2(-dx, -dz)) * (180 / Math.PI);
          worstYaw = Math.max(worstYaw, yaw);
          worstD = Math.max(worstD, d);
          const p = solvePitch(d, c.y - pivotY);
          if (p === null) {
            noReach++;
            if (!firstBad) firstBad = `slot${sx} 目标(${x.toFixed(2)},${z.toFixed(2)}) d=${d.toFixed(2)}`;
            continue;
          }
          if (yaw > YAW_MAX || p < PITCH_MIN || p > PITCH_MAX) outEnv++;
        }
      }
    }
  }
  console.log(
    `${c.n.padEnd(12)} 样本=${String(total).padStart(6)} 最大yaw=${worstYaw.toFixed(1)} 最大d=${worstD.toFixed(2)}m 不可达=${noReach} 越包络=${outEnv}${firstBad ? '  首个: ' + firstBad : ''}`,
  );
  corridorResults.push({ n: c.n, total, noReach, outEnv, worstYaw, worstD });
}

console.log('\n=== 4. Boss 部件核心（scale 1.5，hull 原点 x=0 y=0.675 z=-7.0）===');
const bossCores = [
  { n: 'gun_t1', x: -0.62, y: 0.66, z: -0.46 },
  { n: 'gun_t2', x: 0.62, y: 0.66, z: -0.46 },
  { n: 'gun_t3', x: 0.6, y: 0.94, z: 0.48 },
  { n: 'gun_t4', x: -0.6, y: 0.94, z: 0.48 },
  { n: 'laser', x: 0, y: 1.32, z: 0.05 },
  { n: 'chief', x: 0, y: 1.32 - 0.16, z: 0.05 },
];
const bossResults = [];
for (const c of bossCores) {
  const wx = c.x * 1.5;
  const wy = 0.675 + c.y * 1.5;
  const wz = -7.0 + c.z * 1.5;
  let worstYaw = 0;
  const ps = [];
  for (const sx of slots) {
    const dx = wx - sx;
    const dz = wz - WALL_Z;
    worstYaw = Math.max(worstYaw, Math.abs(Math.atan2(-dx, -dz)) * (180 / Math.PI));
    const p = solvePitch(Math.hypot(dx, dz), wy - pivotY);
    ps.push(p === null ? '不可达' : p.toFixed(1));
  }
  console.log(
    `${c.n.padEnd(8)} world=(${wx.toFixed(2)},${wy.toFixed(2)},${wz.toFixed(2)}) 最大yaw=${worstYaw.toFixed(1)} 仰角=[${ps.join(', ')}]`,
  );
  bossResults.push({
    n: c.n,
    worstYaw,
    allReachable: !ps.includes('不可达'),
    allInEnvelope: worstYaw <= YAW_MAX,
  });
}

console.log('\n=== 5. 规则 2 的最坏情形：被「射程外」的敌人攻击 ===');
// 逐个停泊带算「开火线到城墙的最大距离」是否超出该高度的可达上限
const marginResults = [];
for (const c of corridors) {
  const h = c.y - pivotY;
  let dMax = 0;
  for (let d = 0.1; d <= 16; d += 0.05) if (solvePitch(d, h) !== null) dMax = d;
  const dz = Math.abs(c.fireLineZ - WALL_Z);
  console.log(
    `${c.n.padEnd(12)} h=${h.toFixed(2)}m 可达上限=${dMax.toFixed(2)}m 开火线直线距离=${dz.toFixed(2)}m 余量=${(dMax - dz).toFixed(2)}m`,
  );
  marginResults.push({ n: c.n, h, dMax, dz, margin: dMax - dz });
}

// ── 守卫断言 ────────────────────────────────────────────────────────
// 不变量：停泊带与开火走廊内，每个可开火的敌人都必须可解且在射界包络内。
// 数值：文档 §3.1 / §3.3 引用的可达上限与余量，漂移即文档失真。
for (const r of bandResults) {
  expectInvariant(`停泊带 ${r.n} 全部可达`, r.noReach === 0, `不可达 ${r.noReach}`);
  expectInvariant(`停泊带 ${r.n} 无越射界`, r.outEnv === 0, `越包络 ${r.outEnv}`);
}
for (const r of corridorResults) {
  expectInvariant(`开火走廊 ${r.n} 全部可达`, r.noReach === 0, `不可达 ${r.noReach}`);
  expectInvariant(`开火走廊 ${r.n} 无越射界`, r.outEnv === 0, `越包络 ${r.outEnv}`);
}
for (const r of bossResults) {
  expectInvariant(`Boss ${r.n} 三炮全可达`, r.allReachable);
  expectInvariant(`Boss ${r.n} yaw 在 ±45° 内`, r.allInEnvelope, `最大 ${r.worstYaw.toFixed(1)}°`);
}
for (const r of marginResults) {
  expectInvariant(`规则 2 ${r.n} 开火线在可达上限内`, r.margin > 0, `余量 ${r.margin.toFixed(2)} m`);
}

// 文档 §3.3「对比现行弹道可达上限」与 §3.1「开火线直线距离」引用的数字。
const expectedReach = { 'pirate-ship': 8.45, 'ornithopter': 7.45, 'bombardier': 6.5 };
const expectedFireLine = { 'pirate-ship': 6.7, 'ornithopter': 5.45, 'bombardier': 4.9 };
const expectedMargin = { 'pirate-ship': 1.75, 'ornithopter': 2.0, 'bombardier': 1.6 };
for (const r of marginResults) {
  expectValue(`§3.3 现行可达上限 ${r.n}`, r.dMax, expectedReach[r.n], 0.02);
  expectValue(`§3.1 开火线直线距离 ${r.n}`, r.dz, expectedFireLine[r.n], 0.02);
  expectValue(`§3.1 规则 2 余量 ${r.n}`, r.margin, expectedMargin[r.n], 0.02);
}

// 停泊带仰角包络（文档未直接引用，但决定射界 0-80° 是否需要放宽）。
const expectedBand = {
  'pirate-ship': { total: 14283, pMin: 7.3, pMax: 19.8, worstYaw: 36.6 },
  bombardier: { total: 6624, pMin: 38.3, pMax: 42.3, worstYaw: 36.2 },
  ornithopter: { total: 8280, pMin: 26.6, pMax: 28.3, worstYaw: 35.0 },
};
for (const r of bandResults) {
  const e = expectedBand[r.n];
  expectCount(`停泊带样本数 ${r.n}`, r.total, e.total);
  expectValue(`停泊带最小仰角 ${r.n}`, r.pMin, e.pMin, 0.06);
  expectValue(`停泊带最大仰角 ${r.n}`, r.pMax, e.pMax, 0.06);
  expectValue(`停泊带最大 yaw ${r.n}`, r.worstYaw, e.worstYaw, 0.06);
}

finish('01-firing-arc');
