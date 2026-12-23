// 基线差异报告（只读）：把 plan/baseline/ 与 plan/baseline/post-s2/ 下同名
// 基线逐字段对比，列出所有变化的数值字段。
//
// 用途：S2 把守方从「时间驱动」改成「事件驱动火控」，战斗行为必然变化。
// 这个脚本不判断变化好坏，只保证「变了哪些字段」是被如实列出来的，而不是
// 靠一句「基线已重录」糊过去。
//
// 用法：node plan/baseline/diff-baselines.mjs
// 退出码：0 = 全部同名文件都可比对；1 = 有文件缺失。
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OLD_DIR = path.join(ROOT, 'plan', 'baseline');
const NEW_DIR = path.join(OLD_DIR, 'post-s2');

const NAMES = [
  'baseline.json',
  'baseline-bombardier.json',
  'baseline-ornithopter.json',
  'baseline-mixed.json',
  'baseline-boss.json',
];

/** Fields whose change is expected bookkeeping, not behaviour. */
const IGNORED = new Set(['generatedBy']);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const fmt = (v) =>
  v === null || v === undefined
    ? String(v)
    : isNum(v)
      ? Number(v.toFixed(4)).toString()
      : typeof v === 'object'
        ? JSON.stringify(v)
        : String(v);

let missing = 0;
const rows = [];

for (const name of NAMES) {
  const a = path.join(OLD_DIR, name);
  const b = path.join(NEW_DIR, name);
  if (!existsSync(a) || !existsSync(b)) {
    console.log(`MISSING ${name}  old=${existsSync(a)} new=${existsSync(b)}`);
    missing += 1;
    continue;
  }
  const oldJson = JSON.parse(readFileSync(a, 'utf8'));
  const newJson = JSON.parse(readFileSync(b, 'utf8'));

  const flat = (obj, prefix = '') => {
    const out = new Map();
    for (const [k, v] of Object.entries(obj ?? {})) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (IGNORED.has(k)) continue;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [kk, vv] of flat(v, key)) out.set(kk, vv);
      } else if (Array.isArray(v)) {
        out.set(`${key}.length`, v.length);
      } else {
        out.set(key, v);
      }
    }
    return out;
  };

  const oldFlat = flat({
    frames: oldJson.frames,
    gameOverAtFrame: oldJson.gameOverAtFrame,
    director: oldJson.director,
    summary: oldJson.summary,
  });
  const newFlat = flat({
    frames: newJson.frames,
    gameOverAtFrame: newJson.gameOverAtFrame,
    director: newJson.director,
    summary: newJson.summary,
  });

  const keys = [...new Set([...oldFlat.keys(), ...newFlat.keys()])].sort();
  const changed = [];
  for (const key of keys) {
    const ov = oldFlat.get(key);
    const nv = newFlat.get(key);
    const same = isNum(ov) && isNum(nv) ? Math.abs(ov - nv) < 1e-9 : ov === nv;
    if (!same) changed.push({ key, old: ov, new: nv });
  }

  rows.push({ name, changed, oldJson, newJson });
}

for (const { name, changed } of rows) {
  console.log(`\n=== ${name} — ${changed.length} 个字段变化`);
  if (changed.length === 0) {
    console.log('  （无变化）');
    continue;
  }
  const width = Math.max(...changed.map((c) => c.key.length));
  for (const c of changed) {
    console.log(`  ${c.key.padEnd(width)}  ${fmt(c.old)}  ->  ${fmt(c.new)}`);
  }
}

process.exit(missing === 0 ? 0 : 1);
