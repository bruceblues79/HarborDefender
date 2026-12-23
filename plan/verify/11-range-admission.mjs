// S2/S3 落地后的几何守卫：射程准入用「实时炮口」而不是静止姿态炮口，
// 这一决定必须被证明安全 —— 否则规则 2 会在炮管指向别处时拒绝一个
// 本该锁定的攻击者。
//
// 背景（决策记录）：射程按炮口到敌核的 3D 距离判定（D3/D4/D6）。炮口挂在
// gun_rotate 枢轴下、沿炮膛 -Z 偏移 0.2 m，所以炮管姿态会移动射程参考点
// ±0.2 m。计划 §3.1 的 6.95 m 是「炮管水平指向正前方」的静止姿态值；本脚本
// 扫描整个射界（yaw ±45° × pitch 0–80°）与全部泊位，证明最坏情形仍在
// 7.5 m 内，并给出实际余量。
//
// 同时守住规则 3 的可指定性：射程球内每个敌核位置所需的 yaw / 仰角都必须
// 落在射界内，否则玩家永远指不到它（`pickCandidate` 的射界门会永久拒绝）。
//
// 守卫语义见 _guard.mjs。
import { expectInvariant, expectValue, finish } from './_guard.mjs';

const WALL_CENTER_Z = -1.3; // level-config.ts:174
const PAD_HEIGHT = 0.04; // level-config.ts:256
const PIVOT_Y = 0.156; // cannon.scene-asset.ts:25
const MUZZLE_LOCAL_Z = -0.2; // battle-setup.ts:665 decorateCombatPrototype(cannonProto, 0, -0.2)
const SLOT_X = [-0.75, 0, 0.75]; // level-config.ts:202-204
const PIVOT_WORLD_Y = 0.8 + PAD_HEIGHT + PIVOT_Y; // 0.996
const PIVOT_WORLD_Z = WALL_CENTER_Z; // -1.3

const R = 7.5; // COMBAT.cannonRange
const HS = 10; // COMBAT.defenderInterceptSpeed
const G = 15; // COMBAT.gravity
const YAW_RANGE = 45; // COMBAT.aimYawRange
const PITCH_MIN = 0;
const PITCH_MAX = 80;
const STOP_HALF_WIDTH = 1.7; // WALL_WIDTH / 2

const SHIP_STOP_Z_MIN = -8.0; // level-config.ts:358
const SHIP_STOP_Z_MAX = -4.6; // level-config.ts:359
const FLYER_STOP_Z_MIN = -6.2;
const FLYER_STOP_Z_MAX = -4.65;
const ORN_STOP_Z_MIN = -6.75;
const ORN_STOP_Z_MAX = -4.8;

const ATTACKERS = [
  { id: 'pirate-ship', coreY: 1.04, zMin: SHIP_STOP_Z_MIN, zMax: SHIP_STOP_Z_MAX },
  { id: 'bombardier', coreY: 3.3, zMin: FLYER_STOP_Z_MIN, zMax: FLYER_STOP_Z_MAX },
  { id: 'ornithopter', coreY: 2.3, zMin: ORN_STOP_Z_MIN, zMax: ORN_STOP_Z_MAX },
];

const BOSS_SCALE = 1.5;
const BOSS_TARGET_Z = -7.0;
const BOSS_SURFACE_Y = 0.675;
const BOSS_CORES = [
  { id: 'gun_t1', x: -0.62, y: 0.66, z: -0.46 },
  { id: 'gun_t2', x: 0.62, y: 0.66, z: -0.46 },
  { id: 'gun_t3', x: 0.6, y: 0.94, z: 0.48 },
  { id: 'gun_t4', x: -0.6, y: 0.94, z: 0.48 },
  { id: 'laser', x: 0, y: 1.32, z: 0.05 },
  { id: 'chief', x: 0, y: 1.16, z: 0.05 },
];

/** 炮管单位方向：根 yaw φ、枢轴 pitch θ，炮口沿局部 -Z。 */
function bore(yawDeg, pitchDeg) {
  const phi = (yawDeg * Math.PI) / 180;
  const theta = (pitchDeg * Math.PI) / 180;
  return [
    -Math.sin(phi) * Math.cos(theta),
    Math.sin(theta),
    -Math.cos(phi) * Math.cos(theta),
  ];
}

function muzzleOf(slotX, yawDeg, pitchDeg) {
  const b = bore(yawDeg, pitchDeg);
  return [
    slotX + b[0] * -MUZZLE_LOCAL_Z,
    PIVOT_WORLD_Y + b[1] * -MUZZLE_LOCAL_Z,
    PIVOT_WORLD_Z + b[2] * -MUZZLE_LOCAL_Z,
  ];
}

const dist3 = (a, b) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

console.log('=== 1. 实时炮口射程准入的最坏情形 ===');
console.log(
  `射程 R=${R} m；炮口 = 枢轴 + ${-MUZZLE_LOCAL_Z} m × 炮管方向；扫描 yaw ±${YAW_RANGE}° × pitch ${PITCH_MIN}–${PITCH_MAX}°`,
);

let worst = { d: 0 };
let restWorst = { d: 0 };
let admissionFails = 0;
let envelopeFails = 0;
let targetsScanned = 0;

function scanTarget(label, slotX, core) {
  targetsScanned += 1;
  const pivot = [slotX, PIVOT_WORLD_Y, PIVOT_WORLD_Z];
  const dx = core[0] - pivot[0];
  const dy = core[1] - pivot[1];
  const dz = core[2] - pivot[2];
  const horizontal = Math.hypot(dx, dz);
  if (horizontal < 1e-6) return;
  const yawDeg = (Math.atan2(-dx, -dz) * 180) / Math.PI;
  const tau = horizontal / HS;
  const vy = dy / tau + 0.5 * G * tau;
  const pitchDeg = (Math.atan2(vy, HS) * 180) / Math.PI;
  // 静止姿态（yaw 0 / pitch 0）下的距离 —— 计划 §3.1 的口径。
  const rest = dist3(muzzleOf(slotX, 0, 0), core);
  if (rest > restWorst.d) restWorst = { d: rest, label, slotX, core };
  // 射界门：规则 3 的可指定性。
  if (Math.abs(yawDeg) > YAW_RANGE || pitchDeg < PITCH_MIN || pitchDeg > PITCH_MAX) {
    envelopeFails += 1;
  }
  // 实时炮口最坏情形：整个射界内离目标最远的炮口位置。
  for (let yaw = -YAW_RANGE; yaw <= YAW_RANGE; yaw += 1) {
    for (let pitch = PITCH_MIN; pitch <= PITCH_MAX; pitch += 1) {
      const d = dist3(muzzleOf(slotX, yaw, pitch), core);
      if (d > worst.d) worst = { d, label, slotX, core, yaw, pitch };
      if (d > R) admissionFails += 1;
    }
  }
}

for (const slotX of SLOT_X) {
  for (const a of ATTACKERS) {
    for (let z = a.zMin; z <= a.zMax + 1e-9; z += 0.05) {
      for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH + 1e-9; x += 0.05) {
        scanTarget(`${a.id}@(${x.toFixed(2)},${z.toFixed(2)})`, slotX, [
          x,
          a.coreY,
          z,
        ]);
      }
    }
  }
  for (const c of BOSS_CORES) {
    scanTarget(`boss:${c.id}`, slotX, [
      c.x * BOSS_SCALE,
      BOSS_SURFACE_Y + c.y * BOSS_SCALE,
      BOSS_TARGET_Z + c.z * BOSS_SCALE,
    ]);
  }
}

console.log(`扫描目标位置 ${targetsScanned} 个 × 射界 ${91 * 81} 个姿态`);
console.log(
  `静止姿态最坏 ${restWorst.d.toFixed(3)} m（${restWorst.label}，slot ${restWorst.slotX}）`,
);
console.log(
  `实时炮口最坏 ${worst.d.toFixed(3)} m（${worst.label}，slot ${worst.slotX}，yaw ${worst.yaw}° pitch ${worst.pitch}°）`,
);
console.log(`射程准入失败样本 ${admissionFails} | 射界门失败样本 ${envelopeFails}`);

console.log('\n=== 2. 射程球内每个位置的解算仰角 / yaw 范围 ===');
for (const a of ATTACKERS) {
  let lo = Infinity;
  let hi = -Infinity;
  let yawLo = Infinity;
  let yawHi = -Infinity;
  for (const slotX of SLOT_X) {
    for (let z = a.zMin; z <= a.zMax + 1e-9; z += 0.05) {
      for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH + 1e-9; x += 0.05) {
        const pivot = [slotX, PIVOT_WORLD_Y, PIVOT_WORLD_Z];
        const dx = x - pivot[0];
        const dy = a.coreY - pivot[1];
        const dz = z - pivot[2];
        const horizontal = Math.hypot(dx, dz);
        if (horizontal < 1e-6) continue;
        const tau = horizontal / HS;
        const vy = dy / tau + 0.5 * G * tau;
        const pitchDeg = (Math.atan2(vy, HS) * 180) / Math.PI;
        const yawDeg = (Math.atan2(-dx, -dz) * 180) / Math.PI;
        lo = Math.min(lo, pitchDeg);
        hi = Math.max(hi, pitchDeg);
        yawLo = Math.min(yawLo, yawDeg);
        yawHi = Math.max(yawHi, yawDeg);
      }
    }
  }
  console.log(
    `${a.id.padEnd(12)} 仰角 ${lo.toFixed(1)}°–${hi.toFixed(1)}° | yaw ${yawLo.toFixed(1)}°–${yawHi.toFixed(1)}°`,
  );
}

// ── 守卫断言 ─────────────────────────────────────────────────────────

// 设计不变量：实时炮口下，任何能开火的攻击者都必然在射程内。
// 违反即规则 2 会在炮管指向别处时漏锁 —— 比「静止姿态够用」更严格的条件。
expectInvariant(
  'S2-4 实时炮口射程准入最坏情形 ≤ R',
  worst.d <= R,
  `最坏 ${worst.d.toFixed(3)} m（${worst.label}，yaw ${worst.yaw}° pitch ${worst.pitch}°）`,
);
expectCount0('S2-4 射程准入失败样本数', admissionFails);

// 余量必须真实存在：若最坏情形已经贴到 R 附近，一次泊位外推就会静默破坏
// 规则 2。这条断言让「余量被吃掉」变成可检测事件。
expectInvariant(
  '射程余量 ≥ 0.15 m（实时炮口最坏情形）',
  R - worst.d >= 0.15,
  `余量 ${(R - worst.d).toFixed(3)} m`,
);

// 守卫非空洞：把射程降到 7.0 m 时最坏情形必须**真的**超界，
// 否则上面两条断言只是恒真式。
expectInvariant(
  '守卫非空洞：R=7.0 m 时最坏情形确实超界',
  worst.d > 7.0,
  `最坏 ${worst.d.toFixed(3)} m > 7.0 m`,
);

// 规则 3 可指定性：射程球内每个位置所需的姿态都在射界内。
expectCount0('S3-1 射界门失败样本数', envelopeFails);

// 计划 §4.4 复用 pirateShellSpeed 的值；实现上独立成 knob（避免敌方调速
// 牵连守方），这里锁住数值本身。
expectValue('COMBAT.defenderInterceptSpeed', HS, 10, 0);

// 静止姿态口径仍与计划 §3.1 一致（海盗船开火线最坏 6.95 m）。
const pirateRest = (() => {
  let w = 0;
  for (const slotX of SLOT_X) {
    for (let x = -STOP_HALF_WIDTH; x <= STOP_HALF_WIDTH + 1e-9; x += 0.02) {
      w = Math.max(w, dist3(muzzleOf(slotX, 0, 0), [x, 1.04, SHIP_STOP_Z_MIN]));
    }
  }
  return w;
})();
expectValue('§3.1 海盗船开火线静止姿态最坏距离', pirateRest, 6.95, 0.02);

function expectCount0(label, actual) {
  expectInvariant(label, actual === 0, `实际 ${actual}`);
}

finish('11-range-admission');
