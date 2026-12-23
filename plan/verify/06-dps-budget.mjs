// 必中后的确定火力 vs 现行（带命中折扣）
const interval = 2.5, jmin = 0.2, jmax = 0.5;
const avg = interval + (jmin + jmax) / 2;
const DM = { 'pirate-ship': 20, 'bombardier': 25, 'ornithopter': 25, 'islewrath-turret': 2, 'islewrath-chief': 2 };
console.log(`单炮平均射击周期 = ${avg.toFixed(2)} s`);
console.log('\n=== 必中（命中率 100%）下的确定 DPS ===');
for (const [k, dmg] of Object.entries(DM)) {
  const one = dmg / avg;
  console.log(`${k.padEnd(18)} 单炮 ${one.toFixed(2)} DPS | 3 炮集火同目标 ${(one*3).toFixed(2)} DPS | 击杀 100 血耗时 ${(100/(one*3)).toFixed(1)} s`);
}
console.log('\n=== 命中率折扣对照（3 炮集火海盗船）===');
for (const hr of [1.0, 0.8, 0.6, 0.4]) {
  const dps = 3 * 20 / avg * hr;
  console.log(`命中率 ${(hr*100).toFixed(0)}% -> ${dps.toFixed(2)} DPS, 击杀一艘 ${(100/dps).toFixed(1)} s`);
}
console.log('\n=== 敌方单次攻击的伤害交换比（必中后）===');
const enemy = { 'pirate-ship': 9, 'bombardier': 6, 'ornithopter': 3.6, 'islewrath-turret': 16 };
const back = { 'pirate-ship': 20, 'bombardier': 25, 'ornithopter': 25, 'islewrath-turret': 2 };
for (const k of Object.keys(enemy)) {
  console.log(`${k.padEnd(18)} 敌打炮 ${enemy[k]}  vs  炮打敌 ${back[k]}  交换比 ${(back[k]/enemy[k]).toFixed(2)}`);
}
