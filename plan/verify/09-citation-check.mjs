// 计划文档引用守卫：验证 plan/fire-control-refactor.md 里每个 `文件:行号`
// 都真实存在，且关键锚点行的内容与文档的描述一致。
// 用法：node plan/verify/09-citation-check.mjs
import fs from 'node:fs';

// 1) 关键锚点：文档断言「某行是某内容」，逐行核对
const anchors = [
  ['src/level-config.ts', 187, 'DefenseUnitId'],
  ['src/level-config.ts', 208, 'PLACEABLE_UNITS'],
  ['src/level-config.ts', 298, 'unitValues'],
  ['src/level-config.ts', 348, 'knob to turn'],
  ['src/level-config.ts', 358, 'SHIP_STOP_Z_MIN'],
  ['src/level-config.ts', 440, 'endlessLevel'],
  ['src/level-config.ts', 538, 'fireInterval'],
  ['src/level-config.ts', 545, 'fireJitterMin'],
  ['src/level-config.ts', 554, 'gravity'],
  ['src/level-config.ts', 563, 'shellSpeed'],
  ['src/level-config.ts', 571, 'shellDrag'],
  ['src/level-config.ts', 594, 'aimDegreesPerPixel'],
  ['src/level-config.ts', 600, 'aimDegreesPerMeterYaw'],
  ['src/level-config.ts', 631, 'shellHitRadiusScale'],
  ['src/level-config.ts', 843, 'hitHoldSec'],
  ['src/level-config.ts', 881, 'islewrath-turret'],
  ['src/level-config.ts', 938, 'targetZ'],
  ['src/level-config.ts', 1234, 'fixedTarget'],
  ['src/components.ts', 197, 'CannonFire'],
  ['src/components.ts', 231, 'CannonAim'],
  ['src/components.ts', 315, 'ShellFaction'],
  ['src/components.ts', 641, 'LockTarget'],
  ['src/components.ts', 943, 'defineComponents'],
  ['src/battle-setup.ts', 183, 'unit.position.set'],
  ['src/battle-setup.ts', 247, 'never freed'],
  ['src/battle-setup.ts', 652, 'decorateCombatPrototype'],
  ['src/shell-launch.ts', 19, 'solveIntercept'],
  ['src/cannon-fire-system.ts', 132, 'rollInterval'],
  ['src/cannon-fire-system.ts', 242, 'removeComponent'],
  ['src/shell-hit-system.ts', 268, 'removeComponent'],
  ['src/shell-hit-system.ts', 322, 'applyDamage'],
  ['src/laser-cycle-system.ts', 295, 'lock-on guarantee'],
  ['src/laser-cycle-system.ts', 319, 'for (const core'],
  ['src/laser-cycle-system.ts', 340, 'setValue'],
  ['src/chief-death-light-system.ts', 169, 'const max'],
  ['src/chief-death-light-system.ts', 318, 'const max'],
  ['src/free-lock-target-system.ts', 46, 'for (const gun'],
  ['src/pirate-fire-system.ts', 130, 'Re-validate'],
  ['src/ship-movement-system.ts', 103, 'const step'],
];

const cache = new Map();
function linesOf(f) {
  if (!cache.has(f)) {
    try {
      cache.set(f, fs.readFileSync(f, 'utf8').split('\n'));
    } catch {
      cache.set(f, null);
    }
  }
  return cache.get(f);
}

let bad = 0;
for (const [f, ln, needle] of anchors) {
  const lines = linesOf(f);
  if (!lines) {
    bad++;
    console.log(`文件不存在: ${f}`);
    continue;
  }
  const text = lines[ln - 1] ?? '';
  if (!text.includes(needle)) {
    bad++;
    console.log(
      `MISMATCH ${f}:${ln}  期望包含 "${needle}"  实际: ${text.trim().slice(0, 90)}`,
    );
  }
}
console.log(`\n锚点核对 ${anchors.length} 处，错 ${bad} 处`);

// 2) 文档里所有 `文件:行号` / `文件:行-行` 引用：文件存在且行号不越界
const md = fs.readFileSync('plan/fire-control-refactor.md', 'utf8');
const re = /`([a-z0-9-]+\.ts):(\d+)(?:-(\d+))?`/g;
let m;
let refs = 0;
let refBad = 0;
while ((m = re.exec(md))) {
  refs++;
  const f = `src/${m[1]}`;
  const lines = linesOf(f);
  if (!lines) {
    refBad++;
    console.log(`引用文件不存在: ${f}`);
    continue;
  }
  const a = Number(m[2]);
  const b = m[3] ? Number(m[3]) : a;
  if (a < 1 || b > lines.length || a > b) {
    refBad++;
    console.log(`引用越界: ${m[0]}（文件共 ${lines.length} 行）`);
  }
}
console.log(`文档引用 ${refs} 处，异常 ${refBad} 处`);

const total = bad + refBad;
console.log(`\n${total === 0 ? 'PASS' : 'FAIL'} — 计划文档的代码引用全部可核验`);
process.exit(total === 0 ? 0 : 1);
