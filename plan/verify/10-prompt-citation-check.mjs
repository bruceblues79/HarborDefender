// 核验 plan/execute-prompt.md 里新引入的行号引用（计划文档之外的）。
// 与 09-citation-check.mjs 互补：09 守 fire-control-refactor.md，本脚本守 execute-prompt.md。
//
// 引用分两类：
//   - 单行锚点 [file, line, needle]：该行必须含 needle。
//   - 区间引用 [file, start, end, needle]：区间内必须有一行含 needle，
//     且区间首尾必须落在代码上（不是空行、不是文件外）。
// 区间终点常常是 `}`，所以不能按单行精确匹配——第一版脚本就因此误报 13 处。
//
// 另外做一次**全量引用扫描**：execute-prompt.md 里出现的每个 `文件:行号`
// 都必须指向真实存在且不越界的行。手写清单只覆盖文档重点引用的位置，
// 全量扫描负责兜住清单之外的漂移（09 曾因缺少这一层漏掉 20 处引用）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 以脚本位置解析仓库根，不依赖 cwd。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const at = (p) => path.join(ROOT, p);

const single = [
  ['src/level-wave-system.ts', 270, 'setActiveLevelList(endlessList)'],
  ['src/level-config.ts', 457, 'setActiveLevelList'],
  ['src/level-wave-system.ts', 57, 'setActiveLevelList'],
  ['src/shell-hit-system.ts', 261, 'removeComponent'],
  ['src/cannon-fire-system.ts', 356, 'removeComponent'],
  ['src/level-config.ts', 440, 'endlessLevel'],
  ['src/components.ts', 328, 'ShellFaction'],
  ['src/free-lock-target-system.ts', 70, 'rollTarget'],
  ['src/pirate-fire-system.ts', 130, 'Re-validate'],
  ['src/laser-cycle-system.ts', 319, 'for (const core'],
  ['src/trajectory-preview-system.ts', 253, 'pickCandidate'],
  ['src/cannon-aim-system.ts', 182, 'for (const entity'],
  ['src/shell-hit-system.ts', 298, 'dying'],
  ['src/ship-movement-system.ts', 103, 'step'],
];

const ranges = [
  ['src/cannon-aim-system.ts', 182, 192, 'yawDeg'],
  ['src/ship-movement-system.ts', 103, 106, 'step'],
  ['src/free-lock-target-system.ts', 70, 90, 'nextGameRandom'],
  ['src/free-lock-target-system.ts', 46, 53, 'gun'],
  ['src/pirate-fire-system.ts', 130, 139, 'Re-validate'],
  ['src/level-config.ts', 440, 446, 'endlessLevel'],
  ['src/laser-cycle-system.ts', 319, 349, 'setValue'],
  ['src/shell-hit-system.ts', 305, 314, 'kill'],
  ['src/components.ts', 328, 363, 'damageMul'],
  ['src/trajectory-preview-system.ts', 217, 242, 'hot'],
];

const cache = {};
const read = (f) => (cache[f] ??= fs.readFileSync(at(f), 'utf8').split('\n'));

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

// 全量引用扫描：execute-prompt.md 里每个 `文件:行号` 必须存在且不越界。
const promptMd = fs.readFileSync(at('plan/execute-prompt.md'), 'utf8');
const re = /`(?:src\/)?([a-z0-9-]+\.ts):(\d+)(?:-(\d+))?`/g;
let refs = 0;
let refBad = 0;
const refFiles = new Set();
let m;
while ((m = re.exec(promptMd))) {
  refs++;
  const f = `src/${m[1]}`;
  refFiles.add(f);
  let lines;
  try {
    lines = read(f);
  } catch {
    refBad++;
    fail(`引用文件不存在: ${f}`);
    continue;
  }
  const a = Number(m[2]);
  const b = m[3] ? Number(m[3]) : a;
  if (a < 1 || b > lines.length || a > b) {
    refBad++;
    fail(`引用越界: ${m[0]}（文件共 ${lines.length} 行）`);
  }
}

const total = single.length + ranges.length;
console.log(
  `\n手写清单核对 ${total} 处（单行 ${single.length} / 区间 ${ranges.length}），错 ${bad} 处`,
);
console.log(`全量引用扫描 ${refs} 处（涉及 ${refFiles.size} 个文件），异常 ${refBad} 处`);
process.exit(bad + refBad === 0 ? 0 : 1);
