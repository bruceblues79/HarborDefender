// 必中的三条实现路径 —— 数值可行性
const G = 15;
// 停泊带距离范围（炮口 z=-1.3，目标 z -8.0..-4.6，高度 1.04 / 2.3 / 3.3）
const pivotY = 0.996;
const cases = [
  { n:'海盗船近停', d:3.30, h:1.04-pivotY },
  { n:'海盗船远停', d:6.70, h:1.04-pivotY },
  { n:'扑翼机近停', d:3.50, h:2.30-pivotY },
  { n:'扑翼机远停', d:5.45, h:2.30-pivotY },
  { n:'轰炸机近停', d:3.35, h:3.30-pivotY },
  { n:'轰炸机远停', d:4.90, h:3.30-pivotY },
];
console.log('=== 路径A：守方改用敌方同款 solveIntercept（drag 0，水平速度固定）===');
console.log('水平速度 = COMBAT.pirateShellSpeed = 10 m/s\n');
for (const hs of [10]) {
  for (const c of cases) {
    const tau = c.d / hs;
    const vy = c.h / tau + 0.5 * G * tau;
    const v0 = Math.hypot(hs, vy);
    const elev = Math.atan2(vy, hs) * 180 / Math.PI;
    console.log(`${c.n.padEnd(12)} d=${c.d.toFixed(2)} h=${c.h.toFixed(2)} 飞行 ${tau.toFixed(2)}s  vy=${vy.toFixed(2)}  实际初速 ${v0.toFixed(2)} m/s  仰角 ${elev.toFixed(1)}°`);
  }
}
console.log('\n=== 路径B：保持 v0=16 + drag 1.0（现行），改写带阻力解算器 ===');
console.log('现有射程上限（我上一轮验算）：海面 8.45 / 扑翼机高度 7.45 / 轰炸机高度 6.50 m');
console.log('停泊带最远需求：6.70 / 5.45 / 4.90 m —— 全部在上限内，余量 1.75 / 2.00 / 1.60 m');
console.log('\n=== 路径C：判定式必中（开火即结算，弧线纯装饰）===');
console.log('射程必须显式定义 —— 现在没有 maxRange 常量（已 grep 全项目，无 range 字段）');
console.log('现射程是弹道的隐式结果：v0=16, drag=1.0, g=15 + 射界 ±45°/0-80°');
