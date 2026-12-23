// 射程球近场验算：定位越射界样本是否落在真实可达域内（敌人最近泊位 3.1 m）。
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
