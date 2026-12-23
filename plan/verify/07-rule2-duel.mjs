// 规则2 的单目标对决：必中假设下，一门炮 vs 一个敌人
const cannonPeriod = 2.5 + (0.2+0.5)/2;      // 2.85 s
const DM_OUT = { 'pirate-ship':20, 'bombardier':25, 'ornithopter':25, 'islewrath-turret':2 };
const DM_IN  = { 'pirate-ship':9,  'bombardier':6,  'ornithopter':3.6,'islewrath-turret':16 };
const ENEMY_PERIOD = { 'pirate-ship':3.0, 'bombardier':2.0, 'ornithopter':1.2, 'islewrath-turret':3.0 };
console.log('=== 规则2 单炮单目标对决（必中，敌人已在开火线上）===');
console.log('炮台 100 血, 敌人 100 血\n');
for (const k of Object.keys(DM_OUT)) {
  const shotsToKillEnemy = Math.ceil(100 / DM_OUT[k]);
  const tKillEnemy = shotsToKillEnemy * cannonPeriod;
  const enemyShots = Math.floor(tKillEnemy / ENEMY_PERIOD[k]);
  const dmgTaken = enemyShots * DM_IN[k];
  console.log(`${k.padEnd(18)} 炮 ${shotsToKillEnemy} 发 / ${tKillEnemy.toFixed(1)}s 击杀 | 期间挨 ${enemyShots} 发 = ${dmgTaken.toFixed(1)} 伤害 | 炮台剩余 ${(100-dmgTaken).toFixed(1)} | ${dmgTaken>=100?'炮台先死':'炮台赢'}`);
}
console.log('\n=== 敌方目标选择是均匀随机重掷（free-lock-target-system）===');
console.log('3 门炮 / N 个敌人：每门炮被选中的期望概率 = 1/N');
for (const n of [3,5,8,12]) {
  console.log(`N=${String(n).padStart(2)}  单炮被选概率 ${(100/n).toFixed(1)}%  三炮至少一门被打概率 ${(100*(1-Math.pow(1-1/n,3))).toFixed(1)}%`);
}
