// 射程球近场验算：定位越射界样本是否落在真实可达域内（敌人最近泊位 3.1 m）。
//
// 守卫语义见 _guard.mjs。本脚本的结论是 S3-4「解算不越射界」的唯一依据。
import { expectInvariant, expectValue, expectCount, finish } from './_guard.mjs';

const G = 15;
const HS = 10;
const R = 7.5;
const MUZZLE_Y = 0.996;
const SLOT_X = [-0.75, 0, 0.75];
const HEIGHTS = [
  { n: '海面/船核', y: 1.04 },
  { n: '扑翼机核', y: 2.3 },
  { n: '轰炸机核', y: 3.3 },
  { n: 'Boss激光核', y: 0.675 + 1.32 * 1.5 },
];
// 真实最小水平距离：最近泊位 z=-4.6（SHIP_STOP_Z_MAX），炮口 z=-1.5
const NEAREST = 3.1;

console.log('=== 越射界点定位 ===');
for (const h of HEIGHTS) {
  const dy = h.y - MUZZLE_Y;
  const horizMax = Math.sqrt(Math.max(0, R * R - dy * dy));
  for (const sx of SLOT_X) {
    for (let frac = 0.05; frac <= 1.0001; frac += 0.05) {
      const d = horizMax * frac;
      const tau = d / HS;
      const vy = dy / tau + 0.5 * G * tau;
      const elev = (Math.atan2(vy, HS) * 180) / Math.PI;
      if (elev < 0 || elev > 80) {
        const verdict = d < NEAREST ? '不可达（敌人到不了这么近）' : '真实可达，需处理';
        console.log(
          `${h.n.padEnd(10)} slotX=${sx} 水平 d=${d.toFixed(2)} m 仰角=${elev.toFixed(1)}° 初速=${Math.hypot(HS, vy).toFixed(1)} m/s | 真实最近泊位 ${NEAREST} m → ${verdict}`,
        );
      }
    }
  }
}

console.log('\n=== 只在真实可达域（d >= 3.1 m）内验算 ===');
let fail = 0;
let worst = 0;
for (const h of HEIGHTS) {
  const dy = h.y - MUZZLE_Y;
  const horizMax = Math.sqrt(Math.max(0, R * R - dy * dy));
  let w = -1e9;
  let mn = 1e9;
  for (const sx of SLOT_X) {
    for (let d = NEAREST; d <= horizMax + 1e-9; d += 0.05) {
      const tau = d / HS;
      const vy = dy / tau + 0.5 * G * tau;
      const elev = (Math.atan2(vy, HS) * 180) / Math.PI;
      if (elev > w) w = elev;
      if (elev < mn) mn = elev;
      if (elev < 0 || elev > 80) fail++;
      worst = Math.max(worst, elev);
    }
  }
  console.log(
    `${h.n.padEnd(10)} 水平 ${NEAREST}–${horizMax.toFixed(2)} m | 仰角 ${mn.toFixed(1)}°–${w.toFixed(1)}°`,
  );
}
console.log(`\n真实可达域内越射界样本 = ${fail}  ${fail === 0 ? '→ 全部可解' : '→ 需处理'}`);
console.log(`最陡仰角 ${worst.toFixed(1)}°（上限 80°）`);

// ── 守卫断言（独立重算）──────────────────────────────────────────────

/** 只在真实可达域（d >= NEAREST）内扫描，返回每高度的仰角区间与越界数。 */
function scanReachableDomain() {
  const rows = [];
  let out = 0;
  let steepest = -Infinity;
  for (const h of HEIGHTS) {
    const dy = h.y - MUZZLE_Y;
    const horizMax = Math.sqrt(Math.max(0, R * R - dy * dy));
    let hi = -Infinity;
    let lo = Infinity;
    for (const sx of SLOT_X) {
      for (let d = NEAREST; d <= horizMax + 1e-9; d += 0.05) {
        const tau = d / HS;
        const vy = dy / tau + 0.5 * G * tau;
        const elev = (Math.atan2(vy, HS) * 180) / Math.PI;
        hi = Math.max(hi, elev);
        lo = Math.min(lo, elev);
        steepest = Math.max(steepest, elev);
        if (elev < 0 || elev > 80) out++;
      }
    }
    rows.push({ n: h.n, horizMax, lo, hi });
  }
  return { rows, out, steepest };
}

const scan = scanReachableDomain();

// S3-4 的唯一依据：真实可达域内零越射界。
expectCount('S3-4 真实可达域内越射界样本数', scan.out, 0);
expectInvariant('S3-4 真实可达域内全部可解', scan.out === 0, `越界 ${scan.out} 个`);
expectValue('§3.3 真实可达域最陡仰角', scan.steepest, 44.3, 0.06);
expectInvariant('真实可达域最陡仰角远低于 80° 上限', scan.steepest < 60, `实际 ${scan.steepest.toFixed(1)}°`);

// 文档 §3.3「方案 A 的射程球可解性」表的四行。
const expected = new Map([
  ['海面/船核', { horizMax: 7.5, lo: 13.9, hi: 29.5 }],
  ['扑翼机核', { horizMax: 7.39, lo: 32.0, hi: 36.1 }],
  ['轰炸机核', { horizMax: 7.14, lo: 39.7, hi: 44.3 }],
  ['Boss激光核', { horizMax: 7.31, lo: 35.2, hi: 37.8 }],
]);
for (const row of scan.rows) {
  const e = expected.get(row.n);
  expectValue(`§3.3 ${row.n} 真实可达水平上限`, row.horizMax, e.horizMax, 0.006);
  expectValue(`§3.3 ${row.n} 最小仰角`, row.lo, e.lo, 0.06);
  expectValue(`§3.3 ${row.n} 最大仰角`, row.hi, e.hi, 0.06);
  expectInvariant(`${row.n} 仰角在 0-80° 内`, row.lo >= 0 && row.hi <= 80, `[${row.lo.toFixed(1)}, ${row.hi.toFixed(1)}]`);
}

// 近场常量：敌人最近泊位 3.1 m 是「越射界样本几何不可达」的判据。
expectValue('近场判据 NEAREST', NEAREST, 3.1, 0.001);

finish('05-near-field');
