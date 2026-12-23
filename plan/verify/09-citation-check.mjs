// 计划文档引用守卫：验证 plan/fire-control-refactor.md 里每个 `文件:行号`
// 都真实存在，且关键锚点行的内容与文档的描述一致。
// 用法：node plan/verify/09-citation-check.mjs（任意 cwd 均可）
//
// 修复记录：初版正则在反引号内只匹配 `xxx.ts:N`，漏掉全部 `src/xxx.ts:N`
// 形式（文档里 20 处），实际只校验了 43 处引用中的 23 处却输出「全部可核验」。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 以脚本位置解析仓库根，不依赖 cwd —— 异地运行会因相对路径静默失败。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const at = (p) => path.join(ROOT, p);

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
  ['src/level-config.ts', 677, 'shellHitRadiusScale'],
  ['src/level-config.ts', 889, 'hitHoldSec'],
  ['src/level-config.ts', 927, 'islewrath-turret'],
  ['src/level-config.ts', 984, 'targetZ'],
  ['src/level-config.ts', 1280, 'fixedTarget'],
  ['src/components.ts', 197, 'CannonFire'],
  ['src/components.ts', 244, 'CannonAim'],
  ['src/components.ts', 328, 'ShellFaction'],
  ['src/components.ts', 391, 'DamageAttribution'],
  ['src/components.ts', 397, 'firstAttackerIndex'],
  ['src/components.ts', 407, 'unattributed'],
  ['src/components.ts', 753, 'LockTarget'],
  ['src/components.ts', 1055, 'defineComponents'],
  ['src/battle-setup.ts', 186, 'unit.position.set'],
  ['src/battle-setup.ts', 254, 'never freed'],
  ['src/battle-setup.ts', 665, 'decorateCombatPrototype'],
  ['src/battle-setup.ts', 777, 'resetDamageAttribution'],
  ['src/shell-launch.ts', 19, 'solveIntercept'],
  ['src/cannon-fire-system.ts', 195, 'rollInterval'],
  ['src/cannon-fire-system.ts', 356, 'removeComponent'],
  ['src/shell-hit-system.ts', 261, 'removeComponent'],
  ['src/shell-hit-system.ts', 407, 'applyDamage'],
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
      cache.set(f, fs.readFileSync(at(f), 'utf8').split('\n'));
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

// 2) 文档里所有 `文件:行号` / `文件:行-行` 引用：文件存在且行号不越界。
//    正则允许可选的 `src/` 前缀 —— 文档两种写法混用（`level-config.ts:358` 与
//    `src/level-config.ts:105-109`），初版漏掉了全部带前缀的引用。
const md = fs.readFileSync(at('plan/fire-control-refactor.md'), 'utf8');
const re = /`(?:src\/)?([a-z0-9-]+\.ts):(\d+)(?:-(\d+))?`/g;
let m;
let refs = 0;
let refBad = 0;
const refFiles = new Set();
while ((m = re.exec(md))) {
  refs++;
  const f = `src/${m[1]}`;
  refFiles.add(f);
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
console.log(
  `文档引用 ${refs} 处（涉及 ${refFiles.size} 个文件），异常 ${refBad} 处`,
);

const total = bad + refBad;
console.log(
  `\n${total === 0 ? 'PASS' : 'FAIL'} — 锚点 ${anchors.length} 处 + 引用 ${refs} 处，共 ${anchors.length + refs} 项核对，异常 ${total} 项`,
);
process.exit(total === 0 ? 0 : 1);
