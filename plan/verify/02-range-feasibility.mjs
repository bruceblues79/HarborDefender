// 射程可行性验算：给定守方射程 R，规则 2/3 能否锁上「正在打我的敌人」？
// 几何全部取自 src/level-config.ts 与 src/battle-setup.ts（见每行注释）。
//
// 守卫语义见 _guard.mjs。断言块在文件末尾，**独立重算**关键量，
// 与上方打印互为交叉验证 —— 打印逻辑被改动而数字没变也会被抓到。
import { expectInvariant, expectValue, expectCount, finish } from './_guard.mjs';

const WALL_CENTER_Z = -1.3; // level-config.ts:174
const WALL_DEPTH_Z = 0.4; // level-config.ts:177
const WALL_SEA_FACE_Z = WALL_CENTER_Z - WALL_DEPTH_Z / 2; // = -1.5
const WALL_WIDTH = 3.4; // level-config.ts:176
const OCEAN_CENTER_Z = -6.5; // level-config.ts:153
const OCEAN_SURFACE_Y = 0.675; // level-config.ts:155
const SHIP_LENGTH = 1.2; // level-config.ts:343
const SHIP_HALF_LENGTH = SHIP_LENGTH / 2;
const SHIP_STOP_MARGIN = SHIP_LENGTH + 1.3; // level-config.ts:350 = 2.5
const SHIP_STOP_Z_MIN = OCEAN_CENTER_Z - 1.5; // level-config.ts:358 = -8.0
const SHIP_STOP_Z_MAX = WALL_SEA_FACE_Z - SHIP_HALF_LENGTH - SHIP_STOP_MARGIN; // = -4.6
const FLYER_STOP_Z_MIN = -6.2; // level-config.ts:905
const FLYER_STOP_Z_MAX = -4.65; // level-config.ts:906
const ORN_STOP_Z_MIN = -6.75; // level-config.ts:919
const ORN_STOP_Z_MAX = -4.8; // level-config.ts:920
const BOSS_TARGET_Z = OCEAN_CENTER_Z - 0.5; // level-config.ts:938 = -7.0
const STOP_HALF_WIDTH = WALL_WIDTH / 2; // level-config.ts:273 = 1.7
const SHIP_SPEED = 0.4; // components.ts:79

// 守方炮口：battle-setup.ts:181 unit.position.set(slot.x, 0.8 + 0.04, WALL_CENTER_Z)
// + cannon.scene-asset gun_rotate pivotY 0.156 + battle-setup.ts:644 decorateCombatPrototype(proto, 0, -0.2)
const SLOT_X = [-0.75, 0, 0.75]; // level-config.ts:202-204
const MUZZLE_Y = 0.8 + 0.04 + 0.156; // = 0.996
const MUZZLE_Z = WALL_CENTER_Z - 0.2; // = -1.5

const ATTACKERS = [
  {
    id: 'pirate-ship',
    label: '海盗船',
    fireLineZ: SHIP_STOP_Z_MIN, // level-wave-system.ts:695 fireLineZ = def.stopZMin
    stopZMin: SHIP_STOP_Z_MIN,
    stopZMax: SHIP_STOP_Z_MAX,
    coreY: 0.66 + 0.38, // SHIP_Y + 包围盒中心偏移
    scale: 1,
  },
  {
    id: 'bombardier',
    label: '轰炸机',
    fireLineZ: FLYER_STOP_Z_MIN,
    stopZMin: FLYER_STOP_Z_MIN,
    stopZMax: FLYER_STOP_Z_MAX,
    coreY: 3.3, // FLYER_Y
    scale: 1,
  },
  {
    id: 'ornithopter',
    label: '扑翼机',
    fireLineZ: ORN_STOP_Z_MIN,
    stopZMin: ORN_STOP_Z_MIN,
    stopZMax: ORN_STOP_Z_MAX,
    coreY: 2.3, // ORNITHOPTER.y
    scale: 1,
  },
];

const BOSS_SCALE = 1.5;
const BOSS_ORIGIN = { y: OCEAN_SURFACE_Y, z: BOSS_TARGET_Z };
const BOSS_CORES = [
  { id: 'gun_t1', x: -0.62, y: 0.66, z: -0.46 },
  { id: 'gun_t2', x: 0.62, y: 0.66, z: -0.46 },
  { id: 'gun_t3', x: 0.6, y: 0.94, z: 0.48 },
  { id: 'gun_t4', x: -0.6, y: 0.94, z: 0.48 },
  { id: 'laser', x: 0, y: 1.32, z: 0.05 },
  { id: 'chief', x: 0, y: 1.16, z: 0.05 },
];

function dist(slotX, x, y, z) {
  return Math.hypot(x - slotX, y - MUZZLE_Y, z - MUZZLE_Z);
}

console.log('=== 敌人「开火线」处的距离（规则 2 触发瞬间，敌人可能仍在航行）===');
console.log('槽位炮口 x =', SLOT_X.join(' / '), ' y =', MUZZLE_Y.toFixed(3), ' z =', MUZZLE_Z.toFixed(2));
console.log('');
for (const a of ATTACKERS) {
  let worst = 0;
  let best = Infinity;
  for (const sx of SLOT_X) {
    for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH; x += 0.05) {
      const d = dist(sx, x, a.coreY, a.fireLineZ);
      worst = Math.max(worst, d);
      best = Math.min(best, d);
    }
  }
  console.log(
    `${a.label.padEnd(6)} fireLineZ=${a.fireLineZ.toFixed(2)}  距离 ${best.toFixed(2)} – ${worst.toFixed(2)} m`,
  );
}

console.log('\n=== 停泊带内「永久不可达」比例（敌人停在这里就能一直开火）===');
const RANGES = [4, 5, 6, 7, 8];
for (const R of RANGES) {
  console.log(`\n射程 R = ${R} m`);
  for (const a of ATTACKERS) {
    let total = 0;
    let out = 0;
    let worstInBand = 0;
    for (const sx of SLOT_X) {
      for (let z = a.stopZMin; z <= a.stopZMax + 1e-9; z += 0.05) {
        for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH; x += 0.05) {
          total++;
          const d = dist(sx, x, a.coreY, z);
          worstInBand = Math.max(worstInBand, d);
          // 该点若对三门炮全部超射程，则为永久不可达
          const reachable = SLOT_X.some((s) => dist(s, x, a.coreY, z) <= R);
          if (!reachable) out++;
        }
      }
    }
    const pct = (out / total) * 100;
    console.log(
      `  ${a.label.padEnd(6)} 带内最远 ${worstInBand.toFixed(2)} m | 三炮全部超射程的泊位 = ${pct.toFixed(1)}%${pct > 0 ? '  ← 永久打不到' : ''}`,
    );
  }
}

console.log('\n=== Boss 六个核心的距离（Boss 固定停在 z=' + BOSS_TARGET_Z.toFixed(2) + '，永不靠近）===');
for (const R of [4, 5, 6, 7, 8]) {
  let reachable = 0;
  const detail = [];
  for (const c of BOSS_CORES) {
    const wx = c.x * BOSS_SCALE;
    const wy = BOSS_ORIGIN.y + c.y * BOSS_SCALE;
    const wz = BOSS_ORIGIN.z + c.z * BOSS_SCALE;
    const ds = SLOT_X.map((s) => dist(s, wx, wy, wz));
    const ok = ds.some((d) => d <= R);
    if (ok) reachable++;
    detail.push(`${c.id}:${Math.min(...ds).toFixed(2)}${ok ? '' : '✗'}`);
  }
  console.log(
    `R = ${R} m  可锁核心 ${reachable}/${BOSS_CORES.length}  [${detail.join('  ')}]${reachable === 0 ? '  ← Boss 战无解' : ''}`,
  );
}

console.log('\n=== 敌人从开火线走到「进入射程」要多久（航速 0.4 m/s）===');
for (const a of ATTACKERS) {
  for (const R of [4, 5, 6]) {
    // 最坏情况：敌人停在带内最远端
    const worstD = Math.max(
      ...SLOT_X.map((s) => dist(s, STOP_HALF_WIDTH, a.coreY, a.stopZMin)),
    );
    if (worstD <= R) {
      console.log(`${a.label.padEnd(6)} R=${R}  开火线即在射程内，无需等待`);
      continue;
    }
    // 沿 z 走近：解出进入射程所需的最短 z 位移
    let need = Infinity;
    for (const sx of SLOT_X) {
      for (let z = a.fireLineZ; z <= a.stopZMax + 1e-9; z += 0.01) {
        if (dist(sx, STOP_HALF_WIDTH, a.coreY, z) <= R) {
          need = Math.min(need, z - a.fireLineZ);
          break;
        }
      }
    }
    if (need === Infinity) {
      console.log(`${a.label.padEnd(6)} R=${R}  永远进不了射程（最远泊位 ${worstD.toFixed(2)} m）`);
    } else {
      console.log(
        `${a.label.padEnd(6)} R=${R}  需再前进 ${need.toFixed(2)} m = ${(need / SHIP_SPEED).toFixed(1)} s 才能被锁`,
      );
    }
  }
}

// ── 守卫断言（独立重算，不复用上方循环的中间状态）──────────────────────

/** 开火线处三门炮的距离区间 [最近, 最远]。 */
function fireLineBand(a) {
  let best = Infinity;
  let worst = 0;
  for (const sx of SLOT_X) {
    for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH; x += 0.05) {
      const d = dist(sx, x, a.coreY, a.fireLineZ);
      best = Math.min(best, d);
      worst = Math.max(worst, d);
    }
  }
  return { best, worst };
}

/** 停泊带内「三门炮全部超射程」的泊位占比（%）。 */
function unreachablePct(a, R) {
  let total = 0;
  let out = 0;
  for (let z = a.stopZMin; z <= a.stopZMax + 1e-9; z += 0.05) {
    for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH; x += 0.05) {
      total++;
      if (!SLOT_X.some((s) => dist(s, x, a.coreY, z) <= R)) out++;
    }
  }
  return (out / total) * 100;
}

/** Boss 六核中「至少一门炮够得着」的个数。 */
function bossReachable(R) {
  let n = 0;
  for (const c of BOSS_CORES) {
    const wx = c.x * BOSS_SCALE;
    const wy = BOSS_ORIGIN.y + c.y * BOSS_SCALE;
    const wz = BOSS_ORIGIN.z + c.z * BOSS_SCALE;
    if (SLOT_X.some((s) => dist(s, wx, wy, wz) <= R)) n++;
  }
  return n;
}

const byId = Object.fromEntries(ATTACKERS.map((a) => [a.id, a]));

// 文档 §3.1「开火线最坏距离」——D4 射程 7.5 m 的直接依据。
const expectedFireLine = {
  'pirate-ship': [6.5, 6.95],
  bombardier: [5.23, 5.78],
  ornithopter: [5.41, 5.94],
};
for (const a of ATTACKERS) {
  const band = fireLineBand(a);
  const [eBest, eWorst] = expectedFireLine[a.id];
  expectValue(`§3.1 开火线最近距离 ${a.id}`, band.best, eBest, 0.02);
  expectValue(`§3.1 开火线最坏距离 ${a.id}`, band.worst, eWorst, 0.02);
}

// 文档 §3.2「永久不可达比例」表。
const expectedPct = {
  4: { 'pirate-ship': 74.3, bombardier: 92.3, ornithopter: 76.0 },
  5: { 'pirate-ship': 45.1, bombardier: 19.6, ornithopter: 23.2 },
  6: { 'pirate-ship': 16.1, bombardier: 0.0, ornithopter: 0.0 },
  7: { 'pirate-ship': 0.0, bombardier: 0.0, ornithopter: 0.0 },
  8: { 'pirate-ship': 0.0, bombardier: 0.0, ornithopter: 0.0 },
};
for (const [R, row] of Object.entries(expectedPct)) {
  for (const [id, expected] of Object.entries(row)) {
    expectValue(`§3.2 R=${R} 永久不可达 ${id}`, unreachablePct(byId[id], Number(R)), expected, 0.06);
  }
}

// 文档 §3.2「Boss 可锁核心」列。
const expectedBoss = { 4: 0, 5: 2, 6: 4, 7: 6, 8: 6 };
for (const [R, expected] of Object.entries(expectedBoss)) {
  expectCount(`§3.2 R=${R} Boss 可锁核心`, bossReachable(Number(R)), expected);
}

// D4 决策（射程 7.5 m）的不变量：任何能开火的敌人必然在射程内，
// Boss 六核全部可锁 —— 这是「规则 2 不需要待锁定队列、不需要脱锁机制」的前提。
for (const a of ATTACKERS) {
  expectInvariant(
    `D4 不变量 R=7.5 ${a.id} 无永久不可达泊位`,
    unreachablePct(a, 7.5) === 0,
    `实际 ${unreachablePct(a, 7.5).toFixed(1)}%`,
  );
}
expectInvariant('D4 不变量 R=7.5 Boss 六核全可锁', bossReachable(7.5) === 6, `实际 ${bossReachable(7.5)}/6`);

// R=7 是 Boss 六核全可锁的下限 —— 若将来改几何把它推到 7 以上，D4 需要重议。
expectInvariant('§3.2 R=7 Boss 六核全可锁（射程下限约束）', bossReachable(7) === 6);

finish('02-range-feasibility');
