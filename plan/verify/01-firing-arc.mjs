// 守方火控可达性验算（一次性，验完即删）。
// 弹道闭环与 ballistic-system.ts / trajectory-preview-system.ts 同式：
//   x(t) = (vx/k)(1-e^{-kt})，y(t) = ((vy+g/k)/k)(1-e^{-kt}) - (g/k)t
//   v0 = COMBAT.shellSpeed = 16，k = COMBAT.shellDrag = 1.0，g = COMBAT.gravity = 15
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
}

console.log('\n=== 5. 规则 2 的最坏情形：被「射程外」的敌人攻击 ===');
// 逐个停泊带算「开火线到城墙的最大距离」是否超出该高度的可达上限
for (const c of corridors) {
  const h = c.y - pivotY;
  let dMax = 0;
  for (let d = 0.1; d <= 16; d += 0.05) if (solvePitch(d, h) !== null) dMax = d;
  const dz = Math.abs(c.fireLineZ - WALL_Z);
  console.log(
    `${c.n.padEnd(12)} h=${h.toFixed(2)}m 可达上限=${dMax.toFixed(2)}m 开火线直线距离=${dz.toFixed(2)}m 余量=${(dMax - dz).toFixed(2)}m`,
  );
}
