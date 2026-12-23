// 核验 plan/execute-prompt.md 里新引入的行号引用（计划文档之外的）。
// 与 09-citation-check.mjs 互补：09 守 fire-control-refactor.md，本脚本守 execute-prompt.md。
//
// 引用分两类：
//   - 单行锚点 [file, line, needle]：该行必须含 needle。
//   - 区间引用 [file, start, end, needle]：区间内必须有一行含 needle，
//     且区间首尾必须落在代码上（不是空行、不是文件外）。
// 区间终点常常是 `}`，所以不能按单行精确匹配——第一版脚本就因此误报 13 处。

import fs from 'node:fs';

const single = [
  ['src/level-wave-system.ts', 261, 'setActiveLevelList(endlessList)'],
  ['src/level-config.ts', 457, 'setActiveLevelList'],
  ['src/level-wave-system.ts', 56, 'setActiveLevelList'],
  ['src/shell-hit-system.ts', 254, 'removeComponent'],
  ['src/cannon-fire-system.ts', 231, 'removeComponent'],
  ['src/level-config.ts', 440, 'endlessLevel'],
  ['src/components.ts', 315, 'ShellFaction'],
  ['src/free-lock-target-system.ts', 62, 'rollTarget'],
  ['src/pirate-fire-system.ts', 120, 'Re-validate'],
  ['src/laser-cycle-system.ts', 311, 'for (const core'],
  ['src/trajectory-preview-system.ts', 247, 'touching'],
  ['src/cannon-aim-system.ts', 171, 'for (const entity'],
  ['src/shell-hit-system.ts', 291, 'dying'],
  ['src/ship-movement-system.ts', 96, 'step'],
];

const ranges = [
  ['src/cannon-aim-system.ts', 171, 181, 'yawDeg'],
  ['src/ship-movement-system.ts', 96, 99, 'step'],
  ['src/free-lock-target-system.ts', 62, 86, 'Math.random'],
  ['src/free-lock-target-system.ts', 41, 45, 'gun'],
  ['src/pirate-fire-system.ts', 120, 129, 'Re-validate'],
  ['src/level-config.ts', 440, 446, 'endlessLevel'],
  ['src/laser-cycle-system.ts', 311, 338, 'setValue'],
  ['src/shell-hit-system.ts', 291, 297, 'kill'],
  ['src/components.ts', 315, 337, 'damageMul'],
  ['src/trajectory-preview-system.ts', 247, 276, 'hot'],
];

const cache = {};
const read = (f) => (cache[f] ??= fs.readFileSync(f, 'utf8').split('\n'));

let bad = 0;
const fail = (msg) => {
  bad++;
  console.log(msg);
};

for (const [f, ln, needle] of single) {
  const lines = read(f);
  const text = lines[ln - 1] ?? '';
  if (!text.includes(needle)) {
    fail(`MISMATCH ${f}:${ln}  期望含 "${needle}"  实际: ${text.trim().slice(0, 80)}`);
  }
}

for (const [f, a, b, needle] of ranges) {
  const lines = read(f);
  if (b > lines.length) {
    fail(`越界 ${f}:${a}-${b}  文件共 ${lines.length} 行`);
    continue;
  }
  const slice = lines.slice(a - 1, b);
  if (!slice.some((l) => l.includes(needle))) {
    fail(`区间内未找到 "${needle}"  ${f}:${a}-${b}`);
  }
  for (const [label, ln] of [
    ['起点', a],
    ['终点', b],
  ]) {
    const text = (lines[ln - 1] ?? '').trim();
    if (text === '') fail(`${label}是空行  ${f}:${ln}`);
  }
}

const total = single.length + ranges.length;
console.log(`\n核对 ${total} 处（单行 ${single.length} / 区间 ${ranges.length}），错 ${bad} 处`);
process.exit(bad === 0 ? 0 : 1);
