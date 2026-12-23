// 射程 7.5m 余量验算 + 散蛋炮 5m 可行性
// 几何取自 src/level-config.ts、src/battle-setup.ts（见注释）
//
// 守卫语义见 _guard.mjs。断言块在文件末尾，独立重算关键量。
import { expectInvariant, expectValue, expectCount, finish } from './_guard.mjs';

const WALL_CENTER_Z = -1.3; // level-config.ts:174
const WALL_DEPTH_Z = 0.4; // level-config.ts:177
const WALL_SEA_FACE_Z = WALL_CENTER_Z - WALL_DEPTH_Z / 2; // -1.5
const WALL_WIDTH = 3.4; // level-config.ts:176
const OCEAN_CENTER_Z = -6.5; // level-config.ts:153
const OCEAN_SURFACE_Y = 0.675; // level-config.ts:155
const SHIP_LENGTH = 1.2; // level-config.ts:343
const SHIP_STOP_MARGIN = SHIP_LENGTH + 1.3; // level-config.ts:350 = 2.5
const SHIP_STOP_Z_MIN = OCEAN_CENTER_Z - 1.5; // level-config.ts:358 = -8.0
const SHIP_STOP_Z_MAX = WALL_SEA_FACE_Z - SHIP_LENGTH / 2 - SHIP_STOP_MARGIN; // -4.6
const FLYER_STOP_Z_MIN = -6.2; // level-config.ts:905
const FLYER_STOP_Z_MAX = -4.65; // level-config.ts:906
const ORN_STOP_Z_MIN = -6.75; // level-config.ts:919
const ORN_STOP_Z_MAX = -4.8; // level-config.ts:920
const BOSS_TARGET_Z = OCEAN_CENTER_Z - 0.5; // level-config.ts:938 = -7.0
const STOP_HALF_WIDTH = WALL_WIDTH / 2; // 1.7
const SHIP_SPEED = 0.4; // components.ts:79
const SLOT_X = [-0.75, 0, 0.75]; // level-config.ts:202-204
const MUZZLE_Y = 0.8 + 0.04 + 0.156; // battle-setup.ts:181 + pivotY
const MUZZLE_Z = WALL_CENTER_Z - 0.2; // battle-setup.ts:644

// 守方弹道常数：level-config.ts:563/571 + ballistic-system
const V0 = 16;
const K = 1.0;
const G = 15;
const PITCH_MIN = 0;
const PITCH_MAX = 80;

const ATTACKERS = [
  { id: 'pirate-ship', label: '海盗船', fireLineZ: SHIP_STOP_Z_MIN, stopZMin: SHIP_STOP_Z_MIN, stopZMax: SHIP_STOP_Z_MAX, coreY: 0.66 + 0.38 },
  { id: 'bombardier', label: '轰炸机', fireLineZ: FLYER_STOP_Z_MIN, stopZMin: FLYER_STOP_Z_MIN, stopZMax: FLYER_STOP_Z_MAX, coreY: 3.3 },
  { id: 'ornithopter', label: '扑翼机', fireLineZ: ORN_STOP_Z_MIN, stopZMin: ORN_STOP_Z_MIN, stopZMax: ORN_STOP_Z_MAX, coreY: 2.3 },
];
const BOSS_SCALE = 1.5;
const BOSS_CORES = [
  { id: 'gun_t1', x: -0.62, y: 0.66, z: -0.46 },
  { id: 'gun_t2', x: 0.62, y: 0.66, z: -0.46 },
  { id: 'gun_t3', x: 0.6, y: 0.94, z: 0.48 },
  { id: 'gun_t4', x: -0.6, y: 0.94, z: 0.48 },
  { id: 'laser', x: 0, y: 1.32, z: 0.05 },
  { id: 'chief', x: 0, y: 1.16, z: 0.05 },
];

const d3 = (sx, x, y, z) => Math.hypot(x - sx, y - MUZZLE_Y, z - MUZZLE_Z);

console.log('=== 1. 加农炮 R = 7.5 m 的余量 ===');
const R = 7.5;
for (const a of ATTACKERS) {
  let worst = 0;
  for (const sx of SLOT_X)
    for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH; x += 0.02)
      worst = Math.max(worst, d3(sx, x, a.coreY, a.fireLineZ));
  console.log(
    `${a.label.padEnd(6)} 开火线最坏 ${worst.toFixed(2)} m | 余量 ${(R - worst).toFixed(2)} m (${(((R - worst) / worst) * 100).toFixed(0)}%)`,
  );
}
let bossWorst = 0;
for (const c of BOSS_CORES) {
  const wx = c.x * BOSS_SCALE;
  const wy = OCEAN_SURFACE_Y + c.y * BOSS_SCALE;
  const wz = BOSS_TARGET_Z + c.z * BOSS_SCALE;
  const near = Math.min(...SLOT_X.map((s) => d3(s, wx, wy, wz)));
  bossWorst = Math.max(bossWorst, near);
}
console.log(`Boss    六核最远(最近炮) ${bossWorst.toFixed(2)} m | 余量 ${(R - bossWorst).toFixed(2)} m`);

console.log('\n=== 2. 弹道可达上限 vs 射程 7.5 m ===');
console.log('(v0=16, drag k=1.0, g=15, 俯仰 0-80°)');
function reachAtHeight(h) {
  let best = 0;
  for (let deg = PITCH_MIN; deg <= PITCH_MAX; deg += 0.1) {
    const r = (deg * Math.PI) / 180;
    const vx = V0 * Math.cos(r);
    const vy = V0 * Math.sin(r);
    if (vx <= 0) continue;
    let lastX = -1;
    for (let t = 0; t <= 6; t += 0.002) {
      const e = Math.exp(-K * t);
      const x = (vx / K) * (1 - e);
      const y = ((vy + G / K) / K) * (1 - e) - (G / K) * t;
      if (y >= h) lastX = x;
      else if (lastX >= 0 && t > 0.2) break;
    }
    if (lastX > best) best = lastX;
  }
  return best;
}
const heights = [
  { n: '海盗船核 (y=1.04)', h: 1.04 - MUZZLE_Y },
  { n: '扑翼机核 (y=2.30)', h: 2.3 - MUZZLE_Y },
  { n: '轰炸机核 (y=3.30)', h: 3.3 - MUZZLE_Y },
];
for (const t of heights) {
  const reach = reachAtHeight(t.h);
  const flag = reach < R ? '  ← 弹道够不到 7.5 m！' : '';
  console.log(`${t.n.padEnd(18)} 相对炮口高 ${t.h.toFixed(3)} m | 水平可达 ${reach.toFixed(2)} m | 与 R=7.5 差 ${(reach - R).toFixed(2)} m${flag}`);
}
console.log('对照：停泊带最远水平需求');
for (const a of ATTACKERS) {
  const need = Math.hypot(STOP_HALF_WIDTH + 0.75, a.stopZMin - MUZZLE_Z);
  console.log(`  ${a.label.padEnd(6)} 最远泊位水平距离 ${need.toFixed(2)} m`);
}

console.log('\n=== 3. 散蛋炮 R = 5 m：自动反击还成立吗 ===');
const RS = 5;
for (const a of ATTACKERS) {
  let worst = 0;
  let best = Infinity;
  for (const sx of SLOT_X)
    for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH; x += 0.02) {
      const d = d3(sx, x, a.coreY, a.fireLineZ);
      worst = Math.max(worst, d);
      best = Math.min(best, d);
    }
  // 泊位覆盖率：单炮
  let total = 0;
  let covered = 0;
  let anyCovered = 0;
  for (let z = a.stopZMin; z <= a.stopZMax + 1e-9; z += 0.05)
    for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH; x += 0.05) {
      total++;
      if (SLOT_X.some((s) => d3(s, x, a.coreY, z) <= RS)) anyCovered++;
      if (d3(SLOT_X[1], x, a.coreY, z) <= RS) covered++;
    }
  // 敌人从开火线走到 5 m 内要多久（最坏 x）
  let need = Infinity;
  for (const sx of SLOT_X)
    for (let z = a.fireLineZ; z <= a.stopZMax + 1e-9; z += 0.01)
      if (d3(sx, STOP_HALF_WIDTH, a.coreY, z) <= RS) {
        need = Math.min(need, z - a.fireLineZ);
        break;
      }
  console.log(
    `${a.label.padEnd(6)} 开火线距离 ${best.toFixed(2)}–${worst.toFixed(2)} m | 挨打瞬间 ${worst > RS ? '全部超射程' : '部分在射程内'} | 最坏需再前进 ${need === Infinity ? '永远进不了' : need.toFixed(2) + ' m = ' + (need / SHIP_SPEED).toFixed(1) + ' s'} | 泊位覆盖 单炮 ${((covered / total) * 100).toFixed(1)}% / 三炮任一 ${((anyCovered / total) * 100).toFixed(1)}%`,
  );
}
let bossOk = 0;
const bossDetail = [];
for (const c of BOSS_CORES) {
  const wx = c.x * BOSS_SCALE;
  const wy = OCEAN_SURFACE_Y + c.y * BOSS_SCALE;
  const wz = BOSS_TARGET_Z + c.z * BOSS_SCALE;
  const near = Math.min(...SLOT_X.map((s) => d3(s, wx, wy, wz)));
  if (near <= RS) bossOk++;
  bossDetail.push(`${c.id}:${near.toFixed(2)}${near <= RS ? '' : '✗'}`);
}
console.log(`Boss    可及核心 ${bossOk}/6  [${bossDetail.join('  ')}]`);

console.log('\n=== 4. 散蛋炮 5 m 覆盖的 z 带（中心槽位，x=0）===');
for (const a of ATTACKERS) {
  const dy = a.coreY - MUZZLE_Y;
  const horiz = Math.sqrt(Math.max(0, RS * RS - dy * dy));
  console.log(
    `${a.label.padEnd(6)} 高度差 ${dy.toFixed(2)} m → 水平可达 ${horiz.toFixed(2)} m → 覆盖 z ∈ [${(MUZZLE_Z - horiz).toFixed(2)}, -1.50] | 停泊带 z ∈ [${a.stopZMin.toFixed(2)}, ${a.stopZMax.toFixed(2)}]`,
  );
}

// ── 守卫断言（独立重算）──────────────────────────────────────────────

/** 开火线处三门炮的最远距离。 */
function fireLineWorst(a) {
  let worst = 0;
  for (const sx of SLOT_X)
    for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH; x += 0.02)
      worst = Math.max(worst, d3(sx, x, a.coreY, a.fireLineZ));
  return worst;
}

/** Boss 六核中「最近一门炮」的距离最大值。 */
function bossFarthestNearest() {
  let worst = 0;
  for (const c of BOSS_CORES) {
    const wx = c.x * BOSS_SCALE;
    const wy = OCEAN_SURFACE_Y + c.y * BOSS_SCALE;
    const wz = BOSS_TARGET_Z + c.z * BOSS_SCALE;
    worst = Math.max(worst, Math.min(...SLOT_X.map((s) => d3(s, wx, wy, wz))));
  }
  return worst;
}

// 文档 §3.1「射程 7.5 m 的余量」表 —— D4 的直接依据。
const expectedMargin = {
  'pirate-ship': { worst: 6.95, margin: 0.55 },
  bombardier: { worst: 5.78, margin: 1.72 },
  ornithopter: { worst: 5.94, margin: 1.56 },
};
for (const a of ATTACKERS) {
  const worst = fireLineWorst(a);
  const e = expectedMargin[a.id];
  expectValue(`§3.1 开火线最坏 ${a.id}`, worst, e.worst, 0.02);
  expectValue(`§3.1 R=7.5 余量 ${a.id}`, R - worst, e.margin, 0.02);
  expectInvariant(`D4 不变量 ${a.id} 开火线在 R=7.5 内`, worst < R, `最坏 ${worst.toFixed(2)} m`);
}
const bossWorstCheck = bossFarthestNearest();
expectValue('§3.1 Boss 六核最远(最近炮)', bossWorstCheck, 6.23, 0.02);
expectValue('§3.1 Boss 余量', R - bossWorstCheck, 1.27, 0.02);

// 文档 §3.3「对比现行弹道可达上限」。
// 注意：文档曾写 8.46 / 7.59 / 6.91，与本脚本实算 8.46 / 7.48 / 6.52 不符，
// 已按实算值修正；此断言锁住实算值，防止文档再次静默漂移。
// 按名称索引（不用 t.h 当 key：浮点做对象 key 匹配不上）。
const expectedReach = new Map([
  ['海盗船核 (y=1.04)', 8.46],
  ['扑翼机核 (y=2.30)', 7.48],
  ['轰炸机核 (y=3.30)', 6.52],
]);
for (const t of heights) {
  const reach = reachAtHeight(t.h);
  expectValue(`§3.3 现行弹道可达上限 ${t.n}`, reach, expectedReach.get(t.n), 0.03);
}

// S3-1/S3-3 的前提：轰炸机高度现行弧线填不满 7.5 m 射程球。
// 这是**已知缺口**而非缺陷 —— S3 必须重画弧线。断言它仍然存在，
// 若有人声称已修复却没改弧线，这里会 FAIL。
const bombardierReach = reachAtHeight(2.304);
expectInvariant(
  'S3 前置：轰炸机高度现行弧线仍填不满 7.5 m（待 S3 重画）',
  bombardierReach < R,
  `可达 ${bombardierReach.toFixed(2)} m，缺口 ${(R - bombardierReach).toFixed(2)} m`,
);

// 文档 §3.3「停泊带最远水平需求」。
const expectedNeed = { 'pirate-ship': 6.95, bombardier: 5.3, ornithopter: 5.79 };
for (const a of ATTACKERS) {
  const need = Math.hypot(STOP_HALF_WIDTH + 0.75, a.stopZMin - MUZZLE_Z);
  expectValue(`§3.3 停泊带最远水平需求 ${a.id}`, need, expectedNeed[a.id], 0.02);
}

// 散蛋炮 5 m（D8 未来假设）—— 泊位覆盖率与 Boss 可及核心。
const expectedScatter = {
  'pirate-ship': { single: 52.8, any: 54.9 },
  bombardier: { single: 75.0, any: 80.4 },
  ornithopter: { single: 72.6, any: 76.8 },
};
for (const a of ATTACKERS) {
  let total = 0;
  let covered = 0;
  let anyCovered = 0;
  for (let z = a.stopZMin; z <= a.stopZMax + 1e-9; z += 0.05)
    for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH; x += 0.05) {
      total++;
      if (SLOT_X.some((s) => d3(s, x, a.coreY, z) <= RS)) anyCovered++;
      if (d3(SLOT_X[1], x, a.coreY, z) <= RS) covered++;
    }
  const e = expectedScatter[a.id];
  expectValue(`散蛋炮 5m 单炮覆盖率 ${a.id}`, (covered / total) * 100, e.single, 0.06);
  expectValue(`散蛋炮 5m 三炮任一覆盖率 ${a.id}`, (anyCovered / total) * 100, e.any, 0.06);
}
let bossOkCheck = 0;
for (const c of BOSS_CORES) {
  const wx = c.x * BOSS_SCALE;
  const wy = OCEAN_SURFACE_Y + c.y * BOSS_SCALE;
  const wz = BOSS_TARGET_Z + c.z * BOSS_SCALE;
  if (Math.min(...SLOT_X.map((s) => d3(s, wx, wy, wz))) <= RS) bossOkCheck++;
}
expectCount('散蛋炮 5m Boss 可及核心', bossOkCheck, 2);

finish('03-range-7p5-margin');
